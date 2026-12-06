// Link Discovery: outbound links found inside fully extracted pages.
// The model decides which link to open next; this module only collects, classifies,
// deduplicates and filters what the page already points at. No crawling.
const TRACKING_PARAMS = new Set([
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'fbclid', 'gclid', 'dclid', 'msclkid', 'mc_cid', 'mc_eid', 'ref', 'ref_src',
    'referrer', 'source', 'src', 'ito', 'spm', 'yclid',
]);
const JUNK_PATHS = /^(?:\/(?:login|signin|signup|register|account|accounts|auth|oauth|terms|privacy|legal|cookies?|careers?|jobs|contact|about|pricing|plans|faq|help|support|newsletter|subscribe|download|search|tags?|categories|archive|sitemap|rss|feed)\/?)+$/i;
const JUNK_HOSTS = /(?:^|\.)(?:doubleclick\.net|googletagmanager\.com|google-analytics\.com|gstatic\.com|fonts\.googleapis\.com|cdn\.jsdelivr\.net|unpkg\.com|amazon-adsystem\.com|hotjar\.com|segment\.com|sentry\.io|intercom\.io|zendesk\.com)$/i;
// Documentation hosts and path shapes that usually carry the primary technical text.
const DOCS_HOSTS = /(?:^|\.)(?:docs?\.|developer\.|developers\.|devdocs\.|readthedocs\.io|rtfd\.io|k8s\.io|rust-lang\.org|python\.org|nodejs\.org|go\.dev|golang\.org|mozilla\.org|w3\.org|ietf\.org|rfc-editor\.org|kernel\.org|sqlite\.org|postgresql\.org|mysql\.com|redis\.io|docker\.com|kubernetes\.io|terraform\.io|openai\.com|anthropic\.com|huggingface\.co|pytorch\.org|tensorflow\.org|nvidia\.com)$/i;
const PAPER_HOSTS = /(?:^|\.)(?:arxiv\.org|biorxiv\.org|medrxiv\.org|openreview\.net|jmlr\.org|papers\.nips\.cc|proceedings\.mlr\.press|aclanthology\.org|dl\.acm\.org|ieeexplore\.ieee\.org|springer\.com|nature\.com|sciencemag\.org|pubmed\.ncbi\.nlm\.nih\.gov|semanticscholar\.org|doi\.org)$/i;
const BENCH_HOSTS = /(?:^|\.)(?:benchmarks\.|benchmark\.|mlperf\.org|phoronix\.com|techpowerup\.com|anandtech\.com|tomshardware\.com)$/i;
const FORUM_HOSTS = /(?:^|\.)(?:news\.ycombinator\.com|reddit\.com|stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com|discourse\.|forum\.|community\.|discuss\.|lobste\.rs)$/i;
const VIDEO_HOSTS = /(?:^|\.)(?:youtube\.com|youtu\.be|vimeo\.com|twitch\.tv)$/i;
const CODE_HOSTS = /(?:^|\.)(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|sourceforge\.net|sr\.ht)$/i;
function stripTracking(url) {
    for (const key of [...url.searchParams.keys()])
        if (TRACKING_PARAMS.has(key.toLowerCase()))
            url.searchParams.delete(key);
    url.hash = '';
    if (url.pathname.length > 1)
        url.pathname = url.pathname.replace(/\/+$/, '');
    return url;
}
export function canonicalUrl(raw) {
    try {
        const url = new URL(raw);
        url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
        if ((url.protocol === 'https:' && url.port === '443') || (url.protocol === 'http:' && url.port === '80'))
            url.port = '';
        return stripTracking(url).href;
    }
    catch {
        return raw;
    }
}
function classify(url, anchor) {
    const host = url.hostname.replace(/^www\./, '');
    const path = url.pathname;
    const label = `${anchor} ${path}`.toLowerCase();
    // Host prefixes such as docs.* or forum.* never end with the pattern itself,
    // so they need their own check; the suffix regexes below stay as they are.
    if (/^(?:docs?|developer|developers|devdocs)\./.test(host))
        return 'documentation';
    if (/^(?:discuss|forum|community|discourse|talk)\./.test(host))
        return 'discussion_forum';
    if (/^(?:benchmarks?|perf)\./.test(host))
        return 'benchmark';
    if (CODE_HOSTS.test(host)) {
        if (/\/(?:pull|merge_requests)\/\d+/.test(path))
            return 'pull_request';
        if (/\/issues\/\d+/.test(path))
            return 'issue';
        if (/\/discussions?\/\d+/.test(path))
            return 'discussion';
        if (/\/releases?(?:\/|$)|\/tags?\//.test(path))
            return 'release';
        if (/\/blob\/|\/tree\/|\.md$/.test(path))
            return 'repository_file';
        return /^\/[^/]+\/[^/]+\/?$/.test(path) ? 'repository' : 'repository_path';
    }
    if (PAPER_HOSTS.test(host))
        return 'paper';
    if (/\.pdf(?:$|\?)/i.test(path) || /paper|preprint|publication|whitepaper/i.test(label))
        return 'paper';
    if (/benchmark|perf(?:ormance)?|latency|throughput/i.test(label))
        return 'benchmark';
    if (/spec(?:ification)?|rfc\/|\.rfc|\/rfc\d+/.test(label) || /rfc-editor|w3\.org\/TR/i.test(url.href))
        return 'specification';
    if (DOCS_HOSTS.test(host) || /\/(?:docs?|documentation|reference|manual|guide|api)\//.test(path))
        return 'documentation';
    if (/dataset|data\s*card|\/data\//i.test(label))
        return 'dataset';
    if (VIDEO_HOSTS.test(host))
        return 'video';
    if (FORUM_HOSTS.test(host) || /discussion|comments?/i.test(label))
        return 'discussion_forum';
    if (/blog|news|article|post/i.test(label))
        return 'article';
    return 'other';
}
function decodeEntities(value) {
    return value
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#x2F;|&#47;/g, '/')
        .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
        .replace(/&nbsp;/g, ' ');
}
function plainAnchor(html) {
    return decodeEntities(html.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}
function accept(url, anchor, baseUrl) {
    if (!/^https?:$/.test(url.protocol))
        return false;
    if (url.hostname === new URL(baseUrl).hostname && url.pathname === new URL(baseUrl).pathname && !url.search)
        return false;
    if (JUNK_HOSTS.test(url.hostname))
        return false;
    if (JUNK_PATHS.test(url.pathname) && !url.search)
        return false;
    if (anchor.length < 2 && url.pathname === '/')
        return false;
    return true;
}
/**
 * Collect outbound links from raw HTML. Returns { links, counts } where every
 * link carries url, anchor and a coarse type. Order = first appearance, which
 * usually matches the page's own emphasis.
 */
export function linksFromHtml(html, baseUrl, opts = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 60);
    const perHost = Math.min(Math.max(opts.perHost ?? 3, 1), 10);
    const anchorRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
    const seen = new Set();
    const hostCount = new Map();
    const links = [];
    let match;
    while ((match = anchorRe.exec(html)) !== null && links.length < limit * 4) {
        const raw = decodeEntities(match[1] ?? match[2] ?? match[3] ?? '').trim();
        if (!raw || raw.startsWith('#') || /^(?:javascript:|mailto:|tel:|data:)/i.test(raw))
            continue;
        let url;
        try {
            url = new URL(raw, baseUrl);
        }
        catch {
            continue;
        }
        const anchor = plainAnchor(match[4] ?? '').slice(0, 120);
        if (!accept(url, anchor, baseUrl))
            continue;
        const canonical = canonicalUrl(url.href);
        if (seen.has(canonical))
            continue;
        const host = new URL(canonical).hostname;
        const used = hostCount.get(host) ?? 0;
        if (used >= perHost)
            continue;
        seen.add(canonical);
        hostCount.set(host, used + 1);
        links.push({ url: canonical, anchor: anchor || undefined, type: classify(url, anchor) });
        if (links.length >= limit)
            break;
    }
    const counts = {};
    for (const link of links)
        counts[link.type] = (counts[link.type] ?? 0) + 1;
    return { links, counts };
}
/**
 * Same contract for anchors collected in the browser during Readability
 * extraction, where the DOM already resolved nothing but hrefs are available.
 */
export function linksFromAnchors(anchors, baseUrl, opts = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 60);
    const perHost = Math.min(Math.max(opts.perHost ?? 3, 1), 10);
    const seen = new Set();
    const hostCount = new Map();
    const links = [];
    for (const entry of anchors ?? []) {
        if (links.length >= limit)
            break;
        const raw = String(entry?.href ?? '').trim();
        if (!raw || raw.startsWith('#') || /^(?:javascript:|mailto:|tel:|data:)/i.test(raw))
            continue;
        let url;
        try {
            url = new URL(raw, baseUrl);
        }
        catch {
            continue;
        }
        const anchor = String(entry?.text ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (!accept(url, anchor, baseUrl))
            continue;
        const canonical = canonicalUrl(url.href);
        if (seen.has(canonical))
            continue;
        const host = new URL(canonical).hostname;
        const used = hostCount.get(host) ?? 0;
        if (used >= perHost)
            continue;
        seen.add(canonical);
        hostCount.set(host, used + 1);
        links.push({ url: canonical, anchor: anchor || undefined, type: classify(url, anchor) });
    }
    const counts = {};
    for (const link of links)
        counts[link.type] = (counts[link.type] ?? 0) + 1;
    return { links, counts };
}
/**
 * Same contract for already-extracted plain text or markdown (PDF bodies,
 * readme files). Only explicit http(s) URLs are considered.
 */
export function linksFromText(text, baseUrl, opts = {}) {
    const limit = Math.min(Math.max(opts.limit ?? 20, 1), 60);
    const urlRe = /https?:\/\/[^\s"'<>()\[\]{}]+/gi;
    const seen = new Set([canonicalUrl(baseUrl)]);
    const links = [];
    let match;
    while ((match = urlRe.exec(text)) !== null && links.length < limit) {
        const raw = match[0].replace(/[.,;:]+$/, '');
        let url;
        try {
            url = new URL(raw);
        }
        catch {
            continue;
        }
        if (!accept(url, raw, baseUrl))
            continue;
        const canonical = canonicalUrl(url.href);
        if (seen.has(canonical))
            continue;
        seen.add(canonical);
        links.push({ url: canonical, type: classify(url, raw) });
    }
    const counts = {};
    for (const link of links)
        counts[link.type] = (counts[link.type] ?? 0) + 1;
    return { links, counts };
}
