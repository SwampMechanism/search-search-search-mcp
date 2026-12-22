import { detectBlock, dismissConsent } from './browser.js';
import { canonicalUrl } from './linkDiscovery.js';
import { continueGoogleVerification, parseGoogleVerificationScript, solveGoogleChallenge, verificationNavigationTarget } from './googleVerify.js';
import { appendFileSync } from 'node:fs';
export function logDebug(message) {
    // [debug-log] The resolver trace is opt-in: without SURF_DEBUG_LOG nothing is
    // written, so a fresh checkout never creates files behind the user's back.
    const target = process.env.SURF_DEBUG_LOG?.trim();
    if (!target)
        return;
    try {
        appendFileSync(target, `${new Date().toISOString()} ${message}\n`);
    }
    catch { /* debug logging must never break a search */ }
}
logDebug('search.js loaded');
import { STRATEGIES, parseResultsInBrowser } from './parse.js';
import { verifyResultsGeometricInBrowser, aggregateConfidence } from './verify.js';
import { scoreResult, markerLocaleFor } from './score.js';
import { degradationVotes } from './triage.js';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const SELECT_ALL = process.platform === 'darwin' ? 'Meta+A' : 'Control+A';
const GOOGLE_VERIFY_WAIT_MS = Math.min(Math.max(Number(process.env.SURF_VERIFY_WAIT_MS ?? 45_000) || 45_000, 1_000), 120_000);
function logVerification(stage, outcome) {
    if (!outcome.seen)
        return;
    logDebug(`[google-verify] ${stage} delay=${outcome.delayMs}ms auto=${outcome.autoContinueMs}ms clicks=${outcome.clicks ?? (outcome.clicked ? 1 : 0)} waited=${outcome.elapsedMs}ms stillShowing=${outcome.active}`);
}
export class CaptchaError extends Error {
    userAction;
    constructor(stage, userAction) {
        super(`Google CAPTCHA at ${stage}`);
        this.name = 'CaptchaError';
        this.userAction = userAction;
    }
}
const DROP_CLASSIFICATIONS = new Set([
    'sponsored', 'knowledge_panel', 'related',
]);
const EARLY_EXIT_MIN_RESULTS = 5;
const EARLY_EXIT_MIN_CONFIDENCE = 0.7;
function externalHttpUrl(value, base) {
    try {
        const url = new URL(value, base);
        if (url.protocol !== 'http:' && url.protocol !== 'https:')
            return undefined;
        if (url.hostname === 'www.google.com' || url.hostname === 'accounts.google.com')
            return undefined;
        return url.href;
    }
    catch {
        return undefined;
    }
}
function googleRedirect(value, base) {
    try {
        const url = new URL(value, base);
        return url.origin === 'https://www.google.com' && !url.username && !url.password
            && (url.pathname === '/goto' || url.pathname === '/url') ? url : undefined;
    }
    catch {
        return undefined;
    }
}
// [notice-unwrap] A redirect-notice page carries its destination in a plain
// /url?q=<target> anchor. Treating that anchor as "still on Google" made the
// resolver wait out the whole poll timeout and then guess; /goto tokens keep no
// printable target, so they still need the click path.
function googleDestination(value, base) {
    const redirect = googleRedirect(value, base);
    if (redirect === undefined)
        return undefined;
    const target = redirect.searchParams.get('q') ?? redirect.searchParams.get('url') ?? redirect.searchParams.get('u');
    return target === null ? undefined : externalHttpUrl(target);
}
function delayedRedirect(html) {
    // Parse only Google's declarative refresh; never execute redirect-page scripts.
    for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
        const attributes = new Map([...tag.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
            .map((match) => [match[1].toLowerCase(), match[2] ?? match[3]]));
        if (attributes.get('http-equiv')?.toLowerCase() !== 'refresh')
            continue;
        const refresh = attributes.get('content')?.match(/^\s*(\d+(?:\.\d+)?)\s*;\s*url\s*=\s*(.+?)\s*$/i);
        if (refresh)
            return { delay: Number(refresh[1]) * 1000, target: refresh[2].replace(/&amp;/g, '&') };
    }
    return undefined;
}
export async function resolveGoogleResult(value, fetchFn = fetch, wait = sleep) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return { reason: 'invalid_url' };
    }
    if (url.hostname !== 'www.google.com')
        return { url: externalHttpUrl(value) };
    if (!googleRedirect(value))
        return { reason: 'unsupported_google_url' };
    const visited = new Set();
    // The HTTP gate spaces requests globally; budget for a queue of concurrent
    // query resolvers rather than cancelling requests while they wait their turn.
    let deadline = Date.now() + 60_000;
    let allowSameHop = false;
    let referer = null;
    for (let hop = 0; hop < 5; hop++) {
        if (visited.has(url.href) && !allowSameHop)
            return { reason: 'redirect_loop' };
        visited.add(url.href);
        allowSameHop = false;
        const direct = url.searchParams.get('q') || url.searchParams.get('url');
        const directUrl = direct ? externalHttpUrl(direct) : undefined;
        if (directUrl)
            return { url: directUrl };
        try {
            const remaining = deadline - Date.now();
            if (remaining <= 0)
                return { reason: 'redirect_deadline' };
            const response = await fetchFn(url, {
                redirect: 'manual', signal: AbortSignal.timeout(Math.min(20_000, remaining)),
                ...(referer ? { headers: { referer } } : {}),
            });
            const debugHttp = Boolean(process.env.SURF_DEBUG_FETCH);
            if (debugHttp)
                logDebug(`[http-resolve] hop=${hop} status=${response.status} location=${response.headers.get('location')}`);
            referer = null;
            if (response.status >= 300 && response.status < 400) {
                const location = response.headers.get('location');
                await response.body?.cancel();
                if (!location)
                    return { reason: 'missing_location' };
                const external = externalHttpUrl(location, url.href);
                if (external)
                    return { url: external };
                const next = googleRedirect(location, url.href);
                if (!next)
                    return { reason: 'unsupported_google_redirect' };
                url = next;
                continue;
            }
            if (response.status !== 200 || !response.headers.get('content-type')?.includes('text/html')) {
                await response.body?.cancel();
                return { reason: `redirect_http_${response.status}` };
            }
            const reader = response.body?.getReader();
            let html = '';
            if (reader) {
                const decoder = new TextDecoder();
                try {
                    while (html.length < 65_536 && !/<\/html>/i.test(html)) {
                        const part = await reader.read();
                        if (part.done)
                            break;
                        html += decoder.decode(part.value, { stream: true });
                    }
                    html += decoder.decode();
                }
                finally {
                    await reader.cancel();
                }
            }
            const verification = parseGoogleVerificationScript(html);
            if (verification !== null) {
                // Plain HTTP gets the same countdown interstitial as the browser:
                // wait out its client timer, then redeem its redirect token over
                // HTTP instead of occupying a browser page for 0.6-30 seconds.
                if (verification.delayMs > 45_000)
                    return { reason: 'verification_required' };
                const solved = verification.challengeString === '' ? null : solveGoogleChallenge(verification.challengeString);
                if (verification.challengeString !== '' && solved === null)
                    return { reason: 'verification_required' };
                const nextUrl = verificationNavigationTarget(verification, url.href, solved);
                if (!nextUrl)
                    return { reason: 'verification_required' };
                if (debugHttp)
                    logDebug(`[http-resolve] verification delay=${verification.delayMs}ms auto=${verification.autoContinueMs}ms challenge=${verification.challengeString.length} redeem=${nextUrl}`);
                const readyAt = Date.now() + verification.delayMs + 100;
                deadline = Math.max(deadline, readyAt + 30_000);
                if (hop >= 4)
                    return { reason: 'verification_required' };
                await wait(Math.max(0, readyAt - Date.now()));
                referer = url.href;
                url = new URL(nextUrl);
                allowSameHop = true;
                continue;
            }
            const refresh = delayedRedirect(html.slice(0, 32_768));
            if (refresh) {
                const external = externalHttpUrl(refresh.target, url.href);
                if (external)
                    return { url: external };
            }
            if (!refresh) {
                // Google's /url endpoint answers 200 with a JS "redirect notice" page that
                // carries the next hop as a plain anchor (often an opaque /goto token) and no
                // meta refresh, so follow that anchor instead of giving up.
                const anchors = [...html.matchAll(/<a\s[^>]*href="([^"]+)"/gi)];
                let followed = false;
                for (const match of anchors) {
                    const external = externalHttpUrl(match[1], url.href);
                    if (external)
                        return { url: external };
                    const redirect = googleRedirect(match[1], url.href);
                    if (redirect) {
                        url = redirect;
                        followed = true;
                        break;
                    }
                }
                if (followed)
                    continue;
                // The same notice page prints the destination as plain text.
                const printed = html.match(/https?:\/\/[^\s"'<>]+/);
                const external = printed && externalHttpUrl(printed[0]);
                if (external)
                    return { url: external };
                return { reason: 'verification_required' };
            }
            const next = googleRedirect(refresh.target, url.href);
            if (!next)
                return { reason: 'verification_required' };
            if (refresh.delay > 8_000 || Date.now() + refresh.delay >= deadline || hop === 2) {
                return { reason: 'verification_pending' };
            }
            await wait(refresh.delay);
            url = next;
        }
        catch (error) {
            if (process.env.SURF_DEBUG_FETCH)
                logDebug(`[http-resolve] error=${error?.message ?? error}`);
            return { reason: 'redirect_request_failed' };
        }
    }
    return { reason: 'redirect_hop_limit' };
}
export async function resolveGoogleResultUrl(value, fetchFn = fetch) {
    return (await resolveGoogleResult(value, fetchFn)).url;
}
// Google's opaque redirect links (/url?, /goto?) need the search page's cookies and
// browser network stack; Node fetch gets a 200 "redirect notice" page or 400 instead.
// Resolve those by navigating the live page and reading where it actually landed.
const GOOGLE_HOST = /^https:\/\/www\.google\.com(\/|$)/;
export async function resolveGoogleResultViaPage(page, value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return { reason: 'invalid_url' };
    }
    if (url.hostname !== 'www.google.com')
        return { url: externalHttpUrl(value) };
    // Clicking the result link on the live SERP keeps the referer and session cookies,
    // which is what Google's opaque /goto token expects; a bare navigation often 400s.
    const clickedOnSerp = await page.evaluate((target) => {
        const link = [...document.querySelectorAll('a[href]')]
            .find(candidate => candidate.href === target || candidate.getAttribute('href') === target);
        if (!link)
            return false;
        link.click();
        return true;
    }).catch(() => false);
    if (clickedOnSerp) {
        for (let wait = 0; wait < 10; wait++) {
            await sleep(wait === 0 ? 250 : 300);
            let clickedUrl = '';
            try {
                clickedUrl = page.url();
            }
            catch { /* closed page */ }
            const clickedExternal = clickedUrl && externalHttpUrl(clickedUrl);
            if (clickedExternal)
                return { url: clickedExternal };
            if (clickedUrl && /\/goto\?|\/url\?/.test(clickedUrl))
                break;
        }
    }
    for (let hop = 0; hop < 3; hop++) {
        const gotoStarted = Date.now();
        try {
            await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 8_000 }).catch(() => { });
        }
        catch { /* navigation failure still leaves the page usable */ }
        const gotoMs = Date.now() - gotoStarted;
        // [google-verify] The opaque token now commonly lands on a localized
        // "Verifying your request" countdown instead of a redirect notice. The
        // button enables after delayMillis and resumes the hop; wait for it and
        // click when it is enabled. With autoContinueMillis > 0 the page may
        // navigate by itself first; either way the marker disappearing ends this.
        const verification = await continueGoogleVerification(page, { timeoutMs: GOOGLE_VERIFY_WAIT_MS });
        logVerification('redirect', verification);
        // The notice page redirects through script when it cannot answer a plain 302.
        // A fixed wait dominated link resolution: the notice page usually shows its
        // destination anchor at once, so poll for either outcome and stop as soon as
        // one appears instead of always paying the 2.5 s redirect timeout.
        // [resolve-poll]
        const pollStart = Date.now();
        const pollDeadline = pollStart + 2_500;
        let inspected = { anchors: [], printed: '', notice: false };
        let polledExternal = '';
        while (Date.now() < pollDeadline) {
            await sleep(150);
            let landed = '';
            try {
                landed = page.url();
            }
            catch { /* closed page */ }
            polledExternal = landed && externalHttpUrl(landed);
            if (polledExternal)
                break;
            inspected = await page.evaluate(() => {
                const anchors = [...document.querySelectorAll('a[href]')].slice(0, 60).map(a => a.href);
                const text = document.body ? document.body.innerText : '';
                const printed = (text.match(/https?:\/\/[^\s"'<>]+/) || [])[0] || '';
                const notice = /redirect notice|verifying your request|unusual traffic|before you continue/i.test(text.slice(0, 400));
                return { anchors, printed, notice };
            }).catch(() => ({ anchors: [], printed: '', notice: false }));
            const candidate = inspected.anchors.map(anchor => externalHttpUrl(anchor) ?? googleDestination(anchor)).find(Boolean)
                ?? externalHttpUrl(inspected.printed);
            if (candidate) {
                polledExternal = candidate;
                break;
            }
            // [resolve-poll-early] A notice page that has already printed its text,
            // or a page that stayed blank, will not grow a destination later: Google
            // answered this token with nothing and only the click path can help.
            if (Date.now() - pollStart >= 700 && (inspected.notice || inspected.anchors.length === 0))
                break;
        }
        logDebug(`[resolve-phases] goto=${gotoMs}ms poll=${Date.now() - pollStart}ms anchors=${inspected.anchors.length} notice=${inspected.notice} landed=${polledExternal ? 'external' : 'google'}`);
        if (polledExternal)
            return { url: polledExternal };
        for (const candidate of inspected.anchors) {
            const external = externalHttpUrl(candidate) ?? googleDestination(candidate);
            if (external)
                return { url: external };
        }
        const printedUrl = externalHttpUrl(inspected.printed);
        if (printedUrl)
            return { url: printedUrl };
        // Google keeps the hop behind an opaque /goto token that answers 400 to a bare
        // navigation; clicking the link inside the page carries cookies and the referer,
        // which is what makes the redirect resolve.
        const clicked = await page.evaluate(() => {
            const link = [...document.querySelectorAll('a[href]')]
                .find(candidate => /\/goto\?|\/url\?/.test(candidate.getAttribute('href') || ''));
            if (!link)
                return false;
            link.click();
            return true;
        }).catch(() => false);
        if (!clicked)
            return { reason: 'verification_required' };
        await sleep(600);
        await page.waitForLoadState('domcontentloaded', { timeout: 8_000 }).catch(() => { });
        let afterClick = '';
        try {
            afterClick = page.url();
        }
        catch { /* closed page */ }
        const afterExternal = afterClick && externalHttpUrl(afterClick);
        if (afterExternal)
            return { url: afterExternal };
        if (!afterClick || afterClick === url.href)
            return { reason: 'verification_required' };
        url = new URL(afterClick);
    }
    return { reason: 'redirect_hop_limit' };
}
// Optional automatic CAPTCHA solving through an external service (2captcha / rucaptcha).
// Enabled by SURF_CAPTCHA_SOLVER=2captcha|rucaptcha plus SURF_CAPTCHA_SOLVER_KEY.
// Without a key the previous behaviour is unchanged: the headed window waits for a human.
const GOOGLE_CAPTCHA_SITEKEY = '6LdLLIMbAAAAAIl-KLj9p1ePhM-4LCCDbjtJLqRO';
async function solveCaptchaViaService(page) {
    const service = (process.env.SURF_CAPTCHA_SOLVER || '').toLowerCase();
    const key = process.env.SURF_CAPTCHA_SOLVER_KEY;
    if (!service || !key)
        return false;
    const base = service === 'rucaptcha' ? 'https://rucaptcha.com' : 'https://2captcha.com';
    const pageUrl = page.url();
    const sitekey = (await page.evaluate(() => {
        const el = document.querySelector('[data-sitekey]');
        return el ? el.getAttribute('data-sitekey') : '';
    }).catch(() => '')) || GOOGLE_CAPTCHA_SITEKEY;
    const ask = async (path) => {
        try {
            const response = await fetch(base + path, { signal: AbortSignal.timeout(15_000) });
            return await response.json();
        }
        catch {
            return null;
        }
    };
    const created = await ask(`/in.php?key=${key}&method=userrecaptcha&googlekey=${sitekey}&pageurl=${encodeURIComponent(pageUrl)}&json=1`);
    if (!created || created.status !== 1)
        return false;
    for (let attempt = 0; attempt < 40; attempt++) {
        await sleep(3_000);
        const polled = await ask(`/res.php?key=${key}&action=get&id=${created.request}&json=1`);
        if (polled && polled.status === 1) {
            await page.evaluate((token) => {
                const area = document.querySelector('[name="g-recaptcha-response"]');
                if (area)
                    area.value = token;
                const form = document.querySelector('form#captcha-form') || document.forms[0];
                if (form && typeof form.submit === 'function')
                    form.submit();
            }, polled.request).catch(() => { });
            await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => { });
            return true;
        }
        if (polled && polled.request === 'ERROR_CAPTCHA_UNSOLVABLE')
            return false;
    }
    return false;
}
async function ensureUnblocked(page, reason) {
    if (!(await detectBlock(page).catch(() => false)))
        return;
    if (await solveCaptchaViaService(page))
        return;
    throw new CaptchaError(reason);
}
// Google throttles redirect hits that arrive too close together, answering with a notice
// page instead of a 302. Space every resolution request out globally, even across parallel
// search calls, and retry the same token a couple of times before falling back.
// [resolve-gate] The spacing is the politeness dial for that: 600 ms is the default, a
// warm session can often take 300 ms hits without provoking the notice page.
const RESOLVE_GATE_MS = (() => {
    const raw = Number(process.env.SURF_RESOLVE_GATE_MS);
    if (!Number.isFinite(raw))
        return 600;
    return Math.min(Math.max(Math.round(raw), 0), 5_000);
})();
let resolutionGate = Promise.resolve();
function withResolutionGate(task) {
    const run = resolutionGate.then(task, task);
    resolutionGate = run.then(() => sleep(RESOLVE_GATE_MS), () => sleep(RESOLVE_GATE_MS));
    return run;
}
async function evaluateStrategy(page, strategy, parseMax) {
    const out = await page.evaluate(parseResultsInBrowser, {
        strategy: {
            blockSelector: strategy.blockSelector,
            linkSelector: strategy.linkSelector,
            snippetSelector: strategy.snippetSelector,
            adFilter: strategy.adFilter,
        },
        max: parseMax,
    });
    if (out.results.length === 0) {
        return { strategy, results: [], blockIndices: [], h3Count: out.signals.h3Count, lang: out.signals.lang, verify: [], conf: 0 };
    }
    const verify = await page.evaluate(verifyResultsGeometricInBrowser, {
        blockSelector: strategy.blockSelector,
    });
    return {
        strategy,
        results: out.results,
        blockIndices: out.blockIndices,
        h3Count: out.signals.h3Count,
        lang: out.signals.lang,
        verify,
        conf: aggregateConfidence(verify),
    };
}
export async function search(page, query, limit = 10, opts = {}) {
    // [search-timing] A search spends its seconds in a few fixed phases. Each one
    // is recorded so a slow search can be attributed from the trace instead of
    // guessed at from wall-clock numbers alone.
    const phasesStart = Date.now();
    const phases = [];
    let phaseFrom = phasesStart;
    const mark = (name) => {
        phases.push(`${name}=${Date.now() - phaseFrom}ms`);
        phaseFrom = Date.now();
    };
    const url = page.url();
    const onResultsPage = url.includes('/search?');
    const onHome = url === 'https://www.google.com/' ||
        url === 'https://www.google.com';
    if (!onResultsPage && !onHome) {
        await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 10_000 });
        await sleep(rand(80, 160));
    }
    await dismissConsent(page);
    await ensureUnblocked(page, 'home');
    mark('home');
    const sb = page.locator('textarea[name="q"], input[name="q"]').first();
    await sb.focus({ timeout: 6_000 });
    await sleep(rand(30, 70));
    if (onResultsPage) {
        await page.keyboard.press(SELECT_ALL);
        await page.keyboard.press('Delete');
    }
    if (opts.humanlike) {
        await opts.humanlike.typeQuery(page, query);
    }
    else {
        for (const ch of query) {
            await page.keyboard.type(ch, { delay: rand(8, 20) });
        }
    }
    mark('type');
    await sleep(rand(250, 600));
    const beforeUrl = page.url();
    await page.keyboard.press('Enter');
    let waitErr = null;
    const navTimeout = Number(process.env.SURF_NAV_TIMEOUT_MS) || 12_000;
    try {
        await page.waitForURL(u => u.href !== beforeUrl, { timeout: navTimeout });
    }
    catch (e) {
        waitErr = e;
    }
    await page.waitForLoadState('domcontentloaded', { timeout: 5_000 }).catch(() => { });
    // [google-verify] A throttled SERP navigation can open with the localized
    // verification countdown. Resume it before waiting for result selectors;
    // otherwise those selectors time out and the parse sees an empty page.
    const verification = await continueGoogleVerification(page, { timeoutMs: GOOGLE_VERIFY_WAIT_MS });
    logVerification('serp', verification);
    await page.waitForSelector('h3, #search, [id="rso"]', { timeout: 8_000 }).catch(() => { });
    mark('enter');
    await ensureUnblocked(page, 'after-search');
    mark('serp-ready');
    // [serp-pages] Depth is opt-in: one SERP page holds about ten organic results,
    // so a caller that wants more has to ask for more pages. Every extra page is
    // another request to Google and another chance to meet a challenge, so the
    // default stays at one page and the agent decides per query.
    const envPages = Number(process.env.SURF_SEARCH_PAGES ?? 1);
    const requestedPages = Number(opts.pages ?? envPages);
    const maxPages = Math.min(5, Math.max(1, Number.isFinite(requestedPages) ? requestedPages : 1));
    // Parsing resolves opaque Google links by navigating the live page to the
    // result site, so the SERP URL has to be captured before any parsing
    // happens; deriving it from page.url() later produced "start=10" on fly.io.
    const serpUrl = page.url().includes('/search?') ? page.url() : null;
    logDebug(`[serp-pages] request pages=${maxPages} limit=${limit} serp=${serpUrl?.slice(0, 100) ?? 'none'}`);
    let aggregate = null;
    try {
        for (let pageNo = 0; pageNo < maxPages; pageNo++) {
            if (pageNo > 0) {
                const next = serpUrl !== null
                    ? new URL(serpUrl)
                    : new URL(`https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en`);
                next.searchParams.set('start', String(pageNo * 10));
                await page.goto(next.href, { waitUntil: 'domcontentloaded', timeout: navTimeout }).catch(() => { });
                logVerification(`serp-page-${pageNo + 1}`, await continueGoogleVerification(page, { timeoutMs: GOOGLE_VERIFY_WAIT_MS }));
                await page.waitForSelector('h3, #rso', { timeout: 8_000 }).catch(() => { });
                await ensureUnblocked(page, 'after-search');
                await sleep(rand(250, 800));
                const landed = page.url();
                const headingCount = await page.evaluate(() => document.querySelectorAll('h3').length).catch(() => 0);
                console.error(`[google-surf-mcp] [serp-pages] page ${pageNo + 1} landed at ${landed.slice(0, 130)} h3=${headingCount}`);
            }
            let parsed = null;
            const pageStarted = Date.now();
            try {
                parsed = await pickAndScoreResults(page, Math.max(1, limit - (aggregate?.results.length ?? 0)), {
                    locale: opts.locale,
                    waitErr: pageNo === 0 ? waitErr : null,
                    healing: opts.healing,
                    query,
                    queryIndex: opts.progressQueryIndex ?? 0,
                    onProgress: opts.onProgress,
                });
            }
            catch (error) {
                // A later page may legitimately be empty or unparsable; only the
                // first page decides whether the whole search failed.
                if (pageNo === 0)
                    throw error;
                console.error(`[google-surf-mcp] [serp-pages] page ${pageNo + 1} stopped: ${error.message.slice(0, 100)}`);
                break;
            }
            if (pageNo === 0) {
                aggregate = parsed;
            }
            else {
                const seen = new Set(aggregate.results.map((r) => canonicalUrl(r.url)));
                const fresh = parsed.results.filter((r) => !seen.has(canonicalUrl(r.url)));
                aggregate.results = aggregate.results.concat(fresh);
                console.error(`[google-surf-mcp] [serp-pages] page ${pageNo + 1} parsed in ${Date.now() - pageStarted}ms, added ${fresh.length} url(s), total ${aggregate.results.length}/${limit}`);
                aggregate.dropped = (aggregate.dropped ?? 0) + (parsed.dropped ?? 0);
                aggregate.dropped_reasons = [...(aggregate.dropped_reasons ?? []), ...(parsed.dropped_reasons ?? [])];
                if (parsed.degraded_reasons?.length)
                    aggregate.degraded_reasons = [...(aggregate.degraded_reasons ?? []), ...parsed.degraded_reasons];
                if (fresh.length === 0)
                    break;
            }
            if (aggregate.results.length >= limit)
                break;
        }
        logDebug(`[search-phases] ${phases.join(' ')} parse+resolve=${Date.now() - phaseFrom}ms total=${Date.now() - phasesStart}ms limit=${limit} pages=${maxPages}`);
        return aggregate;
    }
    catch (e) {
        await ensureUnblocked(page, 'after-search');
        throw e;
    }
}
export async function pickAndScoreResults(page, limit, opts = {}) {
    const parseMax = Math.max(limit * 2, limit + 5);
    const orderedIds = opts.healing
        ? opts.healing.getOrderedStrategyIds(STRATEGIES.map((s) => s.id))
        : STRATEGIES.map((s) => s.id);
    const orderedStrategies = orderedIds
        .map((id) => STRATEGIES.find((s) => s.id === id))
        .filter((s) => !!s);
    // defensive: a corrupt persisted order must not silently drop strategies
    for (const s of STRATEGIES) {
        if (!orderedStrategies.find((x) => x.id === s.id))
            orderedStrategies.push(s);
    }
    const candidates = [];
    for (const strategy of orderedStrategies) {
        const cand = await evaluateStrategy(page, strategy, parseMax);
        candidates.push(cand);
        if (cand.results.length >= EARLY_EXIT_MIN_RESULTS && cand.conf >= EARLY_EXIT_MIN_CONFIDENCE) {
            break;
        }
    }
    const best = candidates.reduce((a, b) => {
        const score = (c) => c.results.length * (1 + c.conf);
        return score(b) > score(a) ? b : a;
    }, candidates[0]);
    if (opts.healing) {
        for (const c of candidates) {
            if (c.results.length === 0)
                opts.healing.recordOutcome(c.strategy.id, 'zero');
            else if (c === best)
                opts.healing.recordOutcome(c.strategy.id, 'win');
            else
                opts.healing.recordOutcome(c.strategy.id, 'loss');
        }
    }
    // A peer rescuing the search hides that the leader broke. Early exit means no peer ran.
    const leader = candidates[0];
    const peerResults = candidates.length > 1
        ? Math.max(...candidates.slice(1).map((c) => c.results.length))
        : undefined;
    const degraded = degradationVotes({
        resultsLen: leader.results.length,
        h3Count: leader.h3Count,
        geometricConfidence: leader.results.length ? leader.conf : undefined,
        peerResults,
        baselineResults: opts.healing?.baselineResults(),
    });
    // A degraded count would drag the baseline down toward the broken value.
    if (opts.healing && leader.results.length > 0 && degraded.length === 0) {
        opts.healing.recordResultCount(leader.results.length);
    }
    if (best.results.length === 0) {
        if (opts.waitErr) {
            throw new Error(`search wait failed and no results: ${opts.waitErr.message.slice(0, 120)}`);
        }
        const maxH3 = candidates.reduce((m, c) => Math.max(m, c.h3Count), 0);
        if (maxH3 >= 5) {
            throw new Error(`parser stale: ${maxH3} h3 elements but 0 results extracted by any strategy`);
        }
        // [empty-serp] A page with almost no headings is usually not a SERP yet:
        // Google is still swapping in a challenge page, a consent gate or a
        // redirect stub. Retry the parse once after a pause before answering empty.
        if (!opts.__emptyRetried) {
            // [serp-verify-poll] Catch an interstitial that appeared after the
            // post-navigation check. It is identified by its script, not by an
            // English phrase: Google localizes the visible countdown. Once it
            // clears, give the real SERP a normal render window before retrying.
            const verification = await continueGoogleVerification(page, { timeoutMs: GOOGLE_VERIFY_WAIT_MS });
            logVerification('serp-late', verification);
            const waitMs = verification.seen ? 8_000 : 1_600;
            const startedAt = Date.now();
            while (Date.now() - startedAt < waitMs) {
                await sleep(300);
                const headings = await page.evaluate(() => document.querySelectorAll('h3').length).catch(() => 0);
                if (headings > 0)
                    break;
            }
            return await pickAndScoreResults(page, limit, { ...opts, __emptyRetried: true });
        }
        const dumpDir = process.env.SURF_CAPTCHA_DEBUG_DIR?.trim();
        if (dumpDir) {
            const { writeFileSync } = await import('node:fs');
            const stamp = Date.now();
            const html = await page.content().catch(() => '');
            if (html)
                writeFileSync(`${dumpDir}/serp-empty-${stamp}.html`, html);
            const png = await page.screenshot({ type: 'png' }).catch(() => null);
            if (png !== null)
                writeFileSync(`${dumpDir}/serp-empty-${stamp}.png`, png);
            console.error('[google-surf-mcp] [empty-serp] no headings after retry, evidence in', dumpDir);
        }
        return { results: [], dropped: 0, dropped_reasons: [], degraded_reasons: [`serp_without_results:${maxH3}h3`] };
    }
    // Google picks SERP language by IP, so the page's lang beats our config.
    const locale = markerLocaleFor(best.lang, opts.locale ?? 'en-US');
    const results = [];
    const accepted = [];
    const droppedSet = new Set();
    let droppedCount = 0;
    for (let i = 0; i < best.results.length; i++) {
        const r = best.results[i];
        const score = scoreResult(r, best.verify[best.blockIndices[i]], { locale });
        if (DROP_CLASSIFICATIONS.has(score.classification)) {
            droppedCount++;
            droppedSet.add(score.classification);
            continue;
        }
        accepted.push(r);
    }
    // [background-progress] Publish the parsed targets and each settled link
    // while this same search keeps resolving. The MCP handler can therefore
    // return the ready prefix without restarting the query or cancelling these
    // workers; the native broker forwards the same events over its socket.
    const reportProgress = (event) => {
        try {
            opts.onProgress?.({ ...event, query: opts.query, queryIndex: opts.queryIndex ?? 0 });
        }
        catch {
            // A consumer losing interest must never break the search itself.
        }
    };
    reportProgress({ type: 'targets', targets: accepted.map((row) => ({ ...row })) });
    // [resolution-fanout] Resolving result links one at a time dominated a search:
    // every opaque /goto or /url token ended in a page navigation of several
    // seconds, and a ten-link SERP multiplied that by ten. Independent links now
    // resolve on their own tabs in parallel; the cheap fetch path stays behind the
    // same global gate so Google still sees its redirect hits spaced out.
    // [resolution-fanout] Resolving one link at a time dominated a search, but
    // fanning out also made Google answer /goto with "Verifying your request" and
    // lose URLs. The default is therefore one worker (the old sequential
    // behaviour); SURF_RESOLVE_CONCURRENCY=2-4 trades some yield for speed.
    const CONCURRENCY = Math.min(Math.max(Number(process.env.SURF_RESOLVE_CONCURRENCY ?? 1) || 1, 1), 6);
    let unresolved = 0;
    const resolutionFailures = new Map();
    const outcomeById = new Array(accepted.length);
    const browserContext = (() => {
        try {
            return page.context();
        }
        catch {
            return null;
        }
    })();
    let nextTarget = 0;
    let resolvedCount = 0;
    // [resolve-cookies] The cheap fetch path asked Google without the warm profile's
    // cookies, so every /goto token came back as "verifying your request" and had to
    // be resolved again by a page navigation. Hand the fetch the same cookie header
    // and referer the browser would send: a token that answers 302 here costs one
    // round trip instead of a navigation.
    const googleCookieJar = await (async () => {
        if (browserContext === null)
            return new Map();
        try {
            const cookies = await browserContext.cookies('https://www.google.com');
            return new Map(cookies.map((cookie) => [cookie.name, cookie.value]));
        }
        catch {
            return new Map();
        }
    })();
    const googleCookieHeader = () => [...googleCookieJar].map(([name, value]) => `${name}=${value}`).join('; ');
    const googleFetch = async (url, opts = {}) => {
        const headers = { referer: 'https://www.google.com/', ...(opts.headers ?? {}) };
        const cookieHeader = googleCookieHeader();
        if (cookieHeader)
            headers.cookie = cookieHeader;
        const response = await withResolutionGate(() => fetch(url, { ...opts, headers }));
        // Countdown responses rotate Google's short-lived cookies. Retain them for
        // the HTTP redemption request; unlike a browser, fetch has no cookie jar.
        for (const setCookie of response.headers.getSetCookie?.() ?? []) {
            const pair = setCookie.split(';', 1)[0];
            const separator = pair.indexOf('=');
            if (separator > 0)
                googleCookieJar.set(pair.slice(0, separator), pair.slice(separator + 1));
        }
        if (process.env.SURF_DEBUG_FETCH) {
            const body = await response.clone().text().catch(() => '');
            logDebug(`[http-debug] status=${response.status} location=${response.headers.get('location')} type=${response.headers.get('content-type')} bytes=${body.length} body=${JSON.stringify(body.slice(0, process.env.SURF_DEBUG_FETCH === 'full' ? 50_000 : 1_500))}`);
        }
        return response;
    };
    const resolveOne = async (target, getTab) => {
        // [resolve-timing] Resolution is the whole cost of a search; keep a per-link
        // duration so the slow path can be attributed instead of guessed at.
        const started = Date.now();
        // [fast-path] Google answers /url? tokens with a notice page instead of a
        // redirect, so a bare fetch there only costs the gate delay; /goto? tokens
        // do resolve over plain HTTP often enough to keep the cheap attempt first.
        const tokenPath = (() => {
            try {
                return new URL(target.url).pathname;
            }
            catch {
                return '';
            }
        })();
        let outcome = { reason: 'page_required' };
        if (tokenPath !== '/url') {
            outcome = await resolveGoogleResult(target.url, googleFetch)
                .catch(() => ({ reason: 'redirect_request_failed' }));
            // [verify-fastfail] A notice page without a redirect target is Google
            // saying "not now, ask the browser". Re-asking over HTTP 0.9 s later
            // returns the same notice, and the page pass that follows resolves it
            // anyway, so the retry only adds a second per opaque link.
            if (!outcome.url && outcome.reason !== 'verification_required') {
                await sleep(900);
                outcome = await resolveGoogleResult(target.url, googleFetch)
                    .catch(() => ({ reason: 'redirect_request_failed' }));
            }
            if (outcome.url)
                outcome.via = 'fetch';
            logDebug(`[fast-path] ${Date.now() - started}ms path=${tokenPath} via=${outcome.url ? 'fetch' : 'miss'} reason=${outcome.reason ?? 'none'}`);
        }
        if (!outcome.url) {
            const tab = await getTab();
            outcome = await resolveGoogleResultViaPage(tab, target.url).catch(() => ({ reason: 'page_resolution_failed' }));
            if (outcome.url)
                outcome.via = 'page';
        }
        const via = outcome.url ? (outcome.via ?? 'page') : (outcome.reason ?? 'page');
        logDebug(`resolution ${outcome.url ? 'ok' : 'fail'} ${Date.now() - started}ms (${via}) : ${outcome.url || outcome.reason} <- ${target.url}`);
        return outcome;
    };
    const resolutionStartedAt = Date.now();
    // [verify-breaker] Google answers opaque tokens with its "verifying your request"
    // notice once it starts throttling, and from then on every remaining token of the
    // same SERP gets the same answer. Paying a page navigation per token only adds
    // seconds, so three misses in a row stop the fanout and the skipped targets are
    // reported honestly instead of being asked and lost.
    // [resolve-budget] The fanout is also capped by wall clock: a session that keeps
    // meeting the notice page must not turn one search into a twenty-second call, so
    // whatever is left over is reported as deferred rather than waited for.
    const VERIFY_STREAK_STOP = 3;
    // [google-verify] A verification countdown can run for ~12 s before its
    // Continue button enables, and several redirected links can queue behind
    // one another at the configured concurrency. Keep enough budget to wait
    // them out instead of deferring links the moment a countdown appears.
    const RESOLVE_BUDGET_MS = Math.min(Math.max(Number(process.env.SURF_RESOLVE_BUDGET_MS ?? 90_000) || 90_000, 1_000), 120_000);
    let verificationStreak = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, accepted.length) }, async (_, workerIndex) => {
        let tab = page;
        let ownsTab = false;
        const getTab = async () => {
            if (tab === page && workerIndex > 0 && browserContext !== null) {
                const ownTab = await browserContext.newPage().catch(() => null);
                if (ownTab !== null) {
                    tab = ownTab;
                    ownsTab = true;
                }
            }
            return tab;
        };
        try {
            while (resolvedCount < limit) {
                if (verificationStreak >= VERIFY_STREAK_STOP)
                    return;
                if (Date.now() - resolutionStartedAt >= RESOLVE_BUDGET_MS)
                    return;
                const index = nextTarget++;
                if (index >= accepted.length)
                    return;
                const outcome = await resolveOne(accepted[index], getTab);
                outcomeById[index] = outcome;
                reportProgress({ type: 'settled', targetIndex: index, outcome: { ...outcome } });
                if (outcome.url) {
                    resolvedCount++;
                    verificationStreak = 0;
                }
                else if ((outcome.reason ?? '') === 'verification_required') {
                    verificationStreak++;
                }
                else {
                    verificationStreak = 0;
                }
            }
        }
        finally {
            if (ownsTab)
                await tab.close().catch(() => { });
        }
    });
    await Promise.all(workers);
    const attemptedTargets = outcomeById.filter((outcome) => outcome !== undefined).length;
    const skippedTargets = accepted.length - attemptedTargets;
    for (let index = 0; index < accepted.length && results.length < limit; index++) {
        const outcome = outcomeById[index];
        if (outcome === undefined)
            continue;
        if (!outcome.url) {
            unresolved++;
            const reason = outcome.reason ?? 'invalid_target';
            resolutionFailures.set(reason, (resolutionFailures.get(reason) ?? 0) + 1);
            continue;
        }
        results.push({ ...accepted[index], url: outcome.url });
    }
    // Workers stop as soon as enough targets resolved. The untouched tail is only
    // deferred work when the result set is still short of the requested limit;
    // counting it as failed made a complete search report itself degraded.
    if (skippedTargets > 0 && results.length < limit) {
        const deferred = Math.min(skippedTargets, limit - results.length);
        unresolved += deferred;
        resolutionFailures.set('resolution_deferred', (resolutionFailures.get('resolution_deferred') ?? 0) + deferred);
    }
    if (accepted.length > 0 && results.length === 0) {
        throw new Error(`parser stale: ${accepted.length} result targets could not be resolved`);
    }
    // [meta-accurate] A session-bound token that the tab pass resolved is work
    // done, not degradation: say so, and count only entries that kept a raw href.
    const stillOpaque = results.filter((r) => {
        try {
            const u = new URL(r.url);
            return u.hostname === 'www.google.com' && (u.pathname === '/goto' || u.pathname === '/url');
        }
        catch {
            return false;
        }
    }).length;
    const degradedReasons = [
        ...degraded,
        ...(unresolved > 0 ? [`redirect_resolution_failed:${unresolved}`] : []),
        ...(stillOpaque > 0 ? [`redirect_resolution_failed:${stillOpaque}`] : []),
        ...[...resolutionFailures].map(([reason, count]) => (reason === 'session_bound_redirect' && stillOpaque === 0
            ? `session_bound_redirect_resolved:${count}`
            : `${reason}:${count}`)),
    ];
    // [resolution-summary] One line per search answers "why was this slow":
    // how many targets needed a resolution, how many ended up unresolved, and how
    // long the whole fanout took at the configured concurrency.
    logDebug(`[resolution-summary] targets=${accepted.length} attempted=${attemptedTargets} resolved=${results.length} unresolved=${unresolved} concurrency=${CONCURRENCY} span=${Date.now() - resolutionStartedAt}ms reasons=${[...resolutionFailures].map(([reason, count]) => `${reason}:${count}`).join(',') || 'none'}`);
    return {
        results,
        dropped: droppedCount,
        dropped_reasons: Array.from(droppedSet),
        ...(degradedReasons.length ? { degraded_reasons: degradedReasons } : {}),
    };
}
