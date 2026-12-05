import { createRequire } from 'node:module';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import TurndownService from 'turndown';
import { Agent } from 'undici';
import { fenceUntrustedContent } from './response.js';
import { classifyExtractedText } from './extractionQuality.js';
import { isPdfMagic, isPdfContentType, extractPdfTiered, } from './extract-pdf.js';
import { isImageMagic, extractImage } from './extract-image.js';
import { isNativeDocumentCandidate } from './documentFormats.js';
import { readBinaryDocument } from './documentReader.js';
import { findCitationPdfUrl, findAbstractFromMeta, domainPdfTransform, findDocumentMetadata, findPmcUrlFromPubmed, } from './extract-meta.js';
import { linksFromAnchors, linksFromHtml, linksFromText } from './linkDiscovery.js';
const require = createRequire(import.meta.url);
const READABILITY_PATH = require.resolve('@mozilla/readability/Readability.js');
const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    hr: '---',
    bulletListMarker: '-',
});
turndown.remove(['script', 'style', 'iframe', 'noscript']);
const NAV_SELECTORS = [
    'script', 'style', 'nav', 'header', 'footer', 'aside',
    'iframe', 'noscript', 'form',
    '[role="banner"]', '[role="navigation"]', '[role="contentinfo"]', '[role="complementary"]',
];
const PRIVATE_PATTERNS = [
    /^https?:\/\/127\./i,
    /^https?:\/\/10\./,
    /^https?:\/\/169\.254\./,
    /^https?:\/\/192\.168\./,
    /^https?:\/\/172\.(1[6-9]|2\d|3[01])\./,
    /^https?:\/\/0\./,
    /^https?:\/\/\[?::1\]?/i,
    /^https?:\/\/\[?(fc|fd|fe80)/i,
];
const PRIVATE_HOSTS = new Set(['localhost', '0.0.0.0', '::1']);
const blockedAddresses = new BlockList();
for (const [address, prefix] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.168.0.0', 16], ['100.64.0.0', 10], ['192.0.0.0', 24], ['192.0.2.0', 24],
    ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]])
    blockedAddresses.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
    ['2001:db8::', 32], ['2001::', 32], ['2002::', 16], ['64:ff9b::', 96]])
    blockedAddresses.addSubnet(address, prefix, 'ipv6');
export function checkUrl(url) {
    let u;
    try {
        u = new URL(url);
    }
    catch {
        return 'invalid url';
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        return `unsupported protocol: ${u.protocol}`;
    }
    if (u.username || u.password)
        return 'credentialed URLs are not supported';
    if (process.env.SURF_ALLOW_PRIVATE === 'true')
        return null;
    if (PRIVATE_HOSTS.has(u.hostname.toLowerCase())) {
        return 'private/internal address blocked';
    }
    if (PRIVATE_PATTERNS.some((r) => r.test(u.href)) || isPrivateAddress(u.hostname)) {
        return 'private/internal address blocked';
    }
    return null;
}
function isPrivateAddress(addr) {
    const normalized = addr.toLowerCase().replace(/^\[|\]$/g, '');
    const family = isIP(normalized);
    if (family && blockedAddresses.check(normalized, family === 4 ? 'ipv4' : 'ipv6'))
        return true;
    if (normalized.startsWith('::ffff:'))
        return isPrivateAddress(normalized.slice(7));
    if (normalized === '::' || normalized === '::1')
        return true;
    if (/^(?:fc|fd|fe[89ab])/.test(normalized))
        return true;
    const fakeUrl = `http://${normalized}`;
    if (PRIVATE_PATTERNS.some((r) => r.test(fakeUrl)))
        return true;
    if (PRIVATE_HOSTS.has(normalized))
        return true;
    return false;
}
async function resolvePublicAddress(url) {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (isIP(host)) {
        if (isPrivateAddress(host))
            throw new Error('resolved to private address');
        return { address: host, family: isIP(host) };
    }
    const addresses = await lookup(host, { all: true, verbatim: true });
    if (!addresses.length)
        throw new Error('dns resolution returned no addresses');
    if (addresses.some((entry) => isPrivateAddress(entry.address))) {
        throw new Error('resolved to private address');
    }
    return addresses[0];
}
export async function checkUrlAsync(url) {
    const sync = checkUrl(url);
    if (sync)
        return sync;
    if (process.env.SURF_ALLOW_PRIVATE === 'true')
        return null;
    try {
        await resolvePublicAddress(url);
        return null;
    }
    catch {
        return 'dns resolution failed or returned a private address';
    }
}
const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const MAX_FETCH_BYTES = 25 * 1024 * 1024;
const UA = 'Mozilla/5.0 (compatible; google-surf-mcp)';
class SourceSizeError extends Error {
}
async function readBounded(r) {
    if (Number(r.headers.get('content-length')) > MAX_FETCH_BYTES) {
        await r.body?.cancel();
        throw new SourceSizeError('source resource exceeds 25 MiB');
    }
    if (!r.body) {
        const bytes = Buffer.from(await r.arrayBuffer());
        if (bytes.length > MAX_FETCH_BYTES)
            throw new SourceSizeError('source resource exceeds 25 MiB');
        return bytes;
    }
    const reader = r.body.getReader();
    const chunks = [];
    let total = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done)
            break;
        if (!value)
            continue;
        chunks.push(value);
        total += value.byteLength;
        if (total > MAX_FETCH_BYTES) {
            try {
                await reader.cancel();
            }
            catch { }
            throw new SourceSizeError('source resource exceeds 25 MiB');
        }
    }
    return Buffer.concat(chunks);
}
class SsrfBlockedError extends Error {
    target;
    constructor(reason, target) {
        super(`${reason}: ${target}`);
        this.target = target;
        this.name = 'SsrfBlockedError';
    }
}
export async function fetchBrowserResource(url, headers, method = 'GET') {
    const reason = checkUrl(url);
    if (reason)
        throw new SsrfBlockedError(reason, url);
    if (method !== 'GET' && method !== 'HEAD')
        throw new Error('source reader allows GET and HEAD only');
    const resolved = process.env.SURF_ALLOW_PRIVATE === 'true' ? undefined : await resolvePublicAddress(url);
    const dispatcher = resolved ? new Agent({ connect: { lookup: (_host, options, callback) => {
                if (options.all)
                    callback(null, [resolved]);
                else
                    callback(null, resolved.address, resolved.family);
            } } }) : undefined;
    const safeHeaders = Object.fromEntries(Object.entries(headers).filter(([name]) => !['host', 'cookie', 'authorization', 'proxy-authorization', 'content-length'].includes(name.toLowerCase())));
    try {
        const response = await fetch(url, { method, headers: safeHeaders, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            ...(dispatcher ? { dispatcher } : {}) });
        const body = await readBounded(response);
        const responseHeaders = Object.fromEntries([...response.headers].filter(([name]) => !['content-encoding', 'content-length', 'transfer-encoding', 'set-cookie'].includes(name)));
        return { status: response.status, headers: responseHeaders, body };
    }
    finally {
        await dispatcher?.close().catch(() => { });
    }
}
async function plainFetch(url, timeoutMs = FETCH_TIMEOUT_MS) {
    const ctrl = new AbortController();
    const handle = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        let currentUrl = url;
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
            const ssrfErr = await checkUrlAsync(currentUrl);
            if (ssrfErr)
                throw new SsrfBlockedError(ssrfErr, currentUrl);
            const resolved = process.env.SURF_ALLOW_PRIVATE === 'true'
                ? undefined
                : await resolvePublicAddress(currentUrl);
            const dispatcher = resolved ? new Agent({
                connect: {
                    lookup: (_hostname, _options, callback) => {
                        if (_options.all)
                            callback(null, [resolved]);
                        else
                            callback(null, resolved.address, resolved.family);
                    },
                },
            }) : undefined;
            let r;
            try {
                r = await fetch(currentUrl, {
                    redirect: 'manual',
                    headers: { 'user-agent': UA },
                    signal: ctrl.signal,
                    ...(dispatcher ? { dispatcher } : {}),
                });
            }
            catch {
                await dispatcher?.close().catch(() => { });
                return null;
            }
            if (r.status >= 300 && r.status < 400) {
                const loc = r.headers.get('location');
                if (loc) {
                    await r.body?.cancel().catch(() => { });
                    await dispatcher?.close().catch(() => { });
                    try {
                        currentUrl = new URL(loc, currentUrl).href;
                    }
                    catch {
                        return null;
                    }
                    continue;
                }
            }
            let buf;
            try {
                buf = await readBounded(r);
            }
            catch (error) {
                if (error instanceof SourceSizeError)
                    throw error;
                return null;
            }
            finally {
                await dispatcher?.close().catch(() => { });
            }
            return {
                status: r.status,
                ct: r.headers.get('content-type') || '',
                buf,
                finalUrl: currentUrl,
            };
        }
        return null;
    }
    finally {
        clearTimeout(handle);
    }
}
async function fetchPdfBuf(url) {
    const r = await plainFetch(url);
    if (!r || r.status >= 400)
        return null;
    if (!isPdfMagic(r.buf))
        return null;
    return { buf: new Uint8Array(r.buf), finalUrl: r.finalUrl };
}
function attachTextLinks(result, mode) {
    if (mode !== 'full' || !result || typeof result.content !== 'string')
        return result;
    const scan = linksFromText(result.content, String(result.url ?? ''));
    if (!scan.links.length)
        return result;
    return { ...result, outbound_links: scan.links, outbound_link_counts: scan.counts };
}
async function discoverViaFetch(url, mode, maxChars) {
    const r = await plainFetch(url);
    if (!r)
        return { result: null };
    if (r.status >= 400)
        return mode === 'metadata'
            ? { result: { url: r.finalUrl, error: `http ${r.status}`, extraction_quality: 'blocked', quality_reason: `http_${r.status}` } }
            : { result: null, finalUrl: r.finalUrl };
    if (isPdfContentType(r.ct) || isPdfMagic(r.buf)) {
        try {
            const out = await extractPdfTiered(new Uint8Array(r.buf), mode, maxChars);
            // A PDF opened directly is the common case, and its body carries the
            // same explicit URLs as a plain-text body; without this the citation_pdf
            // branches below were the only PDFs that ever reported links.
            return { result: attachTextLinks({ url: r.finalUrl, ...out }, mode) };
        }
        catch (e) {
            return { result: { url: r.finalUrl, error: `pdf parse failed: ${e.message.slice(0, 120)}` } };
        }
    }
    if (isImageMagic(r.buf) || r.ct.toLowerCase().startsWith('image/')) {
        if (!isImageMagic(r.buf))
            return { result: { url: r.finalUrl, error: 'unsupported image format',
                    extraction_quality: 'metadata_only', quality_reason: 'unsupported_image_format' } };
        try {
            return { result: await extractImage(new Uint8Array(r.buf), r.finalUrl, mode, maxChars) };
        }
        catch (error) {
            return { result: { url: r.finalUrl, error: `image parse failed: ${error.message.slice(0, 120)}`,
                    extraction_quality: 'metadata_only', quality_reason: 'image_parse_failed' } };
        }
    }
    if (isNativeDocumentCandidate(r.buf, r.ct, r.finalUrl)) {
        const document = await readBinaryDocument(r.buf, 'native', mode, maxChars);
        return { result: attachTextLinks({ ...document, url: r.finalUrl }, mode) };
    }
    const mime = r.ct.split(';', 1)[0].trim().toLowerCase();
    const charset = r.ct.match(/charset\s*=\s*"?([^;"\s]+)/i)?.[1]?.toLowerCase();
    if (['text/plain', 'text/markdown', 'application/json', 'application/x-ndjson', 'application/xml', 'text/xml'].includes(mime)
        && (!charset || ['utf-8', 'utf8', 'us-ascii'].includes(charset))) {
        if (mode === 'metadata')
            return { result: { url: r.finalUrl, extraction_quality: 'metadata_only' } };
        let text;
        try {
            text = new TextDecoder('utf-8', { fatal: true }).decode(r.buf);
        }
        catch {
            return { result: { url: r.finalUrl, error: 'plain text is not valid UTF-8',
                    extraction_quality: 'metadata_only', quality_reason: 'invalid_text_encoding' } };
        }
        const limit = mode === 'abstract' ? Math.min(2000, maxChars) : maxChars;
        let end = Math.max(0, Math.min(limit, text.length));
        if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end]))
            end--;
        const content = text.slice(0, end);
        return { result: attachTextLinks({ url: r.finalUrl, content, excerpt: content.slice(0, 200), length: content.length,
                source_length: text.length, truncated: end < text.length,
                content_format: mime === 'text/markdown' ? 'markdown' : 'text',
                ...classifyExtractedText('', text), ...(mode === 'abstract' && text.trim() ? { extraction_quality: 'abstract' } : {}) }, mode) };
    }
    const html = r.buf.toString('utf-8');
    const metadata = findDocumentMetadata(html, r.finalUrl);
    const metaAbstract = mode === 'abstract' ? findAbstractFromMeta(html) : null;
    const pdfCandidates = [
        findCitationPdfUrl(html, r.finalUrl),
        domainPdfTransform(r.finalUrl),
    ];
    for (const candidate of pdfCandidates) {
        if (!candidate)
            continue;
        const pdf = await fetchPdfBuf(candidate);
        if (!pdf)
            continue;
        try {
            const out = await extractPdfTiered(pdf.buf, mode, maxChars);
            return { result: attachTextLinks({ url: pdf.finalUrl, ...out, ...metadata }, mode) };
        }
        catch {
            continue;
        }
    }
    const pmcUrl = findPmcUrlFromPubmed(html);
    if (pmcUrl) {
        const pmcR = await plainFetch(pmcUrl);
        if (pmcR && pmcR.status < 400) {
            const pmcHtml = pmcR.buf.toString('utf-8');
            const pmcPdfUrl = findCitationPdfUrl(pmcHtml, pmcR.finalUrl);
            if (pmcPdfUrl) {
                const pdf = await fetchPdfBuf(pmcPdfUrl);
                if (pdf) {
                    try {
                        const out = await extractPdfTiered(pdf.buf, mode, maxChars);
                        const pmcMetadata = findDocumentMetadata(pmcHtml, pmcR.finalUrl);
                        return { result: attachTextLinks({ url: pdf.finalUrl, ...out, ...metadata, ...pmcMetadata }, mode) };
                    }
                    catch { }
                }
            }
        }
    }
    if (metaAbstract) {
        const quality = classifyExtractedText(metadata.title ?? '', metaAbstract.content);
        if (quality.extraction_quality === 'blocked' || quality.extraction_quality === 'consent_required') {
            return { result: { url: r.finalUrl, ...metadata, ...quality, error: quality.quality_reason } };
        }
        const content = metaAbstract.content.slice(0, maxChars);
        return { result: {
                url: r.finalUrl,
                ...metadata,
                content,
                excerpt: content.slice(0, 200),
                length: content.length,
                source_length: metaAbstract.content.length,
                truncated: metaAbstract.content.length > maxChars,
                extraction_quality: 'meta_abstract',
            } };
    }
    if (mode === 'metadata') {
        return { result: {
                url: r.finalUrl,
                ...metadata,
                excerpt: metadata.description?.slice(0, 200),
                is_pdf: false,
                extraction_quality: 'metadata_only',
            } };
    }
    return { result: null, metadata, finalUrl: r.finalUrl };
}
export async function extract(ctx, url, optsOrMaxChars = 50_000, legacyNavTimeoutMs) {
    const opts = typeof optsOrMaxChars === 'number'
        ? { maxChars: optsOrMaxChars, navTimeoutMs: legacyNavTimeoutMs }
        : optsOrMaxChars;
    const maxChars = opts.maxChars ?? 50_000;
    const navTimeoutMs = opts.navTimeoutMs ?? 10_000;
    const fence = opts.fence ?? false;
    const mode = opts.mode ?? 'full';
    const checkErr = await checkUrlAsync(url);
    if (checkErr)
        return { url, error: checkErr };
    let discovery;
    try {
        discovery = await discoverViaFetch(url, mode, maxChars);
    }
    catch (e) {
        if (e instanceof SsrfBlockedError)
            return { url, error: e.message };
        if (e instanceof SourceSizeError)
            return { url, error: e.message, extraction_quality: 'metadata_only', quality_reason: 'source_size_limit' };
        throw e;
    }
    const discovered = discovery.result;
    if (discovered) {
        if (fence && discovered.content) {
            discovered.content = fenceUntrustedContent(discovered.content);
        }
        return discovered;
    }
    if (mode === 'metadata')
        return { url, extraction_quality: 'metadata_only' };
    let page = null;
    try {
        const context = typeof ctx === 'function' ? await ctx() : ctx;
        page = await context.newPage();
        const resp = await page.goto(discovery.finalUrl ?? url, { waitUntil: 'domcontentloaded', timeout: navTimeoutMs });
        // page.goto follows server-side redirects unchecked; a public URL can 30x
        // into a private address (e.g. cloud metadata). Re-verify the landed URL.
        const landedUrl = resp?.url() ?? page.url();
        if (landedUrl !== url) {
            const redirectErr = await checkUrlAsync(landedUrl);
            if (redirectErr)
                return { url, error: `${redirectErr} (redirected)` };
        }
        if (resp && resp.status() >= 400) {
            return { url, error: `http ${resp.status()}`, extraction_quality: 'blocked', quality_reason: `http_${resp.status()}` };
        }
        await page.waitForTimeout(500);
        await page.addScriptTag({ path: READABILITY_PATH }).catch(() => { });
        const article = await page.evaluate(() => {
            try {
                const W = window;
                if (!W.Readability)
                    return null;
                const cloned = document.cloneNode(true);
                const reader = new W.Readability(cloned);
                const output = reader.parse();
                if (!output)
                    return output;
                const node = new DOMParser().parseFromString(output.content, 'text/html');
                const linkLength = [...node.querySelectorAll('a')].reduce((sum, link) => sum + (link.textContent?.length ?? 0), 0);
                const anchors = [...node.querySelectorAll('a[href]')].slice(0, 160)
                    .map(a => ({ href: a.getAttribute('href'), text: (a.textContent ?? '').trim() }));
                return { ...output, anchors, linkRatio: linkLength / Math.max(1, output.textContent.length) };
            }
            catch {
                return null;
            }
        });
        if (article && article.content) {
            const raw = turndown.turndown(article.content);
            const quality = classifyExtractedText(article.title || '', raw, article.linkRatio);
            if (quality.extraction_quality === 'blocked' || quality.extraction_quality === 'consent_required') {
                return { url, title: article.title, ...quality, error: quality.quality_reason };
            }
            const md = raw.slice(0, maxChars);
            // Link Discovery: a fully read page also yields the sources it points
            // at (repositories, papers, docs); the model chooses what to open.
            const articleUrl = (() => {
                try {
                    return page.url();
                }
                catch {
                    return url;
                }
            })();
            const outbound = mode === 'full' ? linksFromAnchors(article.anchors, articleUrl) : null;
            return {
                url,
                ...discovery.metadata,
                title: discovery.metadata?.title || article.title || undefined,
                authors: discovery.metadata?.authors || article.byline || undefined,
                publication: discovery.metadata?.publication || article.siteName || undefined,
                content: fence ? fenceUntrustedContent(md) : md,
                excerpt: (article.excerpt || article.textContent || '').slice(0, 200).trim() || undefined,
                length: md.length,
                source_length: raw.length,
                truncated: raw.length > maxChars,
                ...quality,
                ...(outbound?.links.length ? { outbound_links: outbound.links, outbound_link_counts: outbound.counts } : {}),
            };
        }
        const fallback = await page.evaluate((sel) => {
            sel.forEach(s => document.querySelectorAll(s).forEach(e => e.remove()));
            const main = document.querySelector('main, article, [role="main"]') || document.body;
            const text = main.innerText || '';
            const title = document.title;
            const linkLength = [...main.querySelectorAll('a')].reduce((sum, link) => sum + (link.innerText?.length ?? 0), 0);
            const anchors = [...main.querySelectorAll('a[href]')].slice(0, 160)
                .map(a => ({ href: a.getAttribute('href'), text: (a.innerText ?? '').trim() }));
            return { title, text: text.replace(/\n{3,}/g, '\n\n').trim(), anchors, linkRatio: linkLength / Math.max(1, text.length) };
        }, NAV_SELECTORS);
        if (!fallback.text) {
            return { url, title: fallback.title || undefined, error: 'no extractable content' };
        }
        const text = fallback.text.slice(0, maxChars);
        const quality = classifyExtractedText(fallback.title, fallback.text, fallback.linkRatio);
        if (quality.extraction_quality === 'blocked' || quality.extraction_quality === 'consent_required') {
            return { url, title: fallback.title, ...quality, error: quality.quality_reason };
        }
        const fallbackOutbound = mode === 'full' ? linksFromAnchors(fallback.anchors, url) : null;
        return {
            url,
            ...discovery.metadata,
            title: discovery.metadata?.title || fallback.title || undefined,
            content: fence ? fenceUntrustedContent(text) : text,
            excerpt: text.slice(0, 200),
            length: text.length,
            source_length: fallback.text.length,
            truncated: fallback.text.length > maxChars,
            ...quality,
            ...(fallbackOutbound?.links.length ? { outbound_links: fallbackOutbound.links, outbound_link_counts: fallbackOutbound.counts } : {}),
        };
    }
    catch (e) {
        return { url, error: e.message.slice(0, 200) };
    }
    finally {
        await page?.close().catch(() => { });
    }
}
