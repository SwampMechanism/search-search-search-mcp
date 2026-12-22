// Google verification interstitial unit test: no network, deterministic.
//   node tests/test-google-verification.mjs
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'

let pass = 0, fail = 0;
const buildDir = process.env.SURF_BUILD_DIR
    ?? fileURLToPath(new URL('../third_party/search-engine/build/', import.meta.url));
const { readGoogleVerificationInBrowser, continueGoogleVerification, parseGoogleVerificationScript, verificationNavigationTarget, solveGoogleChallenge } = await import(
    pathToFileURL(join(buildDir, 'googleVerify.js')).href);
const { resolveGoogleResult } = await import(pathToFileURL(join(buildDir, 'search.js')).href);
function check(name, condition, detail = '') {
    if (condition) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${detail}`); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The visible countdown is localized (ru/nl/en); this is the invariant inline script.
const russianPageScript = `(function(){var eid='Jzcfa6f5F7j2hbIP8OKfyQc';var button_id='GfYR0';var spinner_id='RXmIJc';var delayMillis=12062;var redirectUrl='';var autoContinueMillis=0;var challengeString='';var fallbackUrl='';(function(){/* countdown */})();})();`;
const dutchPageScript = `(function(){var eid='';var button_id='GfYR0';var spinner_id='RXmIJc';var delayMillis=10000;var redirectUrl='';var autoContinueMillis=3000;var challengeString='';(function(){/* countdown */})();})();`;

function installPage(script, enabledAt, activeUntil = Infinity) {
    const pageState = { clicks: 0, clickedAt: null };
    const button = {
        hasAttribute(name) { return name === 'disabled' && Date.now() < enabledAt; },
        click() { pageState.clicks++; pageState.clickedAt = Date.now(); pageState.navigated = true; },
    };
    globalThis.document = {
        scripts: script === null ? [{ textContent: 'var other = 1;' }] : [{ textContent: script }],
        getElementById(id) {
            if (Date.now() >= activeUntil) return null;
            if (id === 'GfYR0') return button;
            if (id === 'RXmIJc') return {};
            return null;
        },
    };
    return {
        get clicks() { return pageState.clicks; },
        get clickedAt() { return pageState.clickedAt; },
        async evaluate(fn, arg) {
            if (fn === readGoogleVerificationInBrowser) {
                if (Date.now() >= activeUntil) return null;
                return fn();
            }
            // The click helper runs in the browser with an element id argument.
            const found = globalThis.document.getElementById(arg);
            if (found === null || found.hasAttribute('disabled')) return false;
            found.click();
            return true;
        },
    };
}

let begun = Date.now();
let page = installPage(russianPageScript, begun + 60);
let state = await page.evaluate(readGoogleVerificationInBrowser);
check('localized page recognized from inline counter', state !== null, JSON.stringify(state));
check('countdown and auto-continue timings read', state?.delayMs === 12062 && state?.autoContinueMs === 0, JSON.stringify(state));
check('button starts disabled', state?.buttonEnabled === false, JSON.stringify(state));

page = installPage(dutchPageScript, Date.now());
state = await page.evaluate(readGoogleVerificationInBrowser);
check('enabled button with auto-continue is recognized', state?.buttonEnabled === true && state?.autoContinueMs === 3000, JSON.stringify(state));

page = installPage(null, Infinity);
state = await page.evaluate(readGoogleVerificationInBrowser);
check('ordinary Google page is not an interstitial', state === null, JSON.stringify(state));

page = installPage(`var delayMillis=1000;var button_id='x';`, Infinity);
state = await page.evaluate(readGoogleVerificationInBrowser);
check('incomplete counter script is not an interstitial', state === null, JSON.stringify(state));

// autoContinueMillis=0: the enabled button must be clicked to leave the countdown.
const clickStarted = Date.now();
page = installPage(russianPageScript.replace('delayMillis=12062', 'delayMillis=90'), clickStarted + 90, clickStarted + 400);
let outcome = await continueGoogleVerification(page, { timeoutMs: 1000, pollMs: 25 });
check('countdown was waited out, not skipped', outcome.seen && outcome.delayMs === 90 && outcome.elapsedMs >= 80, JSON.stringify(outcome));
check('enabled Continue button was clicked', outcome.clicked && page.clicks === 1, JSON.stringify({ outcome, clicks: page.clicks }));
check('click happened only after enabling', page.clickedAt !== null && page.clickedAt - clickStarted >= 85, String(page.clickedAt - clickStarted));
check('helper ends once the interstitial navigates away', outcome.active === false, JSON.stringify(outcome));

// A variant that navigates by itself before the button is usable needs no click.
const autoStarted = Date.now();
page = installPage(dutchPageScript, Infinity, autoStarted + 90);
outcome = await continueGoogleVerification(page, { timeoutMs: 1000, pollMs: 25 });
check('self-navigation is observed without a click', outcome.seen && !outcome.clicked && !outcome.active && page.clicks === 0, JSON.stringify(outcome));

// A stuck countdown is bounded by the caller's budget.
page = installPage(russianPageScript, Infinity, Infinity);
const timeoutStarted = Date.now();
outcome = await continueGoogleVerification(page, { timeoutMs: 1000, pollMs: 25 });
check('stuck countdown times out within its budget', outcome.seen && outcome.active && outcome.elapsedMs >= 1000 && Date.now() - timeoutStarted < 1800, JSON.stringify(outcome));

// A second interstitial can be issued for the same token after the first click.
let secondClicks = 0;
const secondPage = {
    async evaluate(fn, arg) {
        if (fn === readGoogleVerificationInBrowser) {
            if (secondClicks >= 1 && Date.now() - secondStarted >= 1100) return null;
            return { ...parseGoogleVerificationScript(dutchPageScript), buttonEnabled: true };
        }
        secondClicks++;
        return true;
    },
};
const secondStarted = Date.now();
outcome = await continueGoogleVerification(secondPage, { timeoutMs: 3000, pollMs: 25 });
check('a renewed interstitial receives another click', outcome.clicks === 2 && secondClicks === 2 && outcome.active === false, JSON.stringify(outcome));

// Plain HTTP receives the same interstitial. Its inline redirectUrl is JS-escaped.
const httpScript = (delayMs, challengeString = '') => `(function(){var eid='';var button_id='GfYR0';var spinner_id='RXmIJc';var delayMillis=${delayMs};var redirectUrl='/goto?url\\x3dCAESabc';var autoContinueMillis=3000;var challengeString='${challengeString}';var fallbackUrl='';})();`;
const parsedHttp = parseGoogleVerificationScript(httpScript(657));
const decodedTarget = verificationNavigationTarget(parsedHttp, 'https://www.google.com/goto?url=CAESabc');
check('HTTP counter script and escaped redirect target are parsed', parsedHttp?.delayMs === 657 && parsedHttp?.challengeString === '' && decodedTarget === 'https://www.google.com/goto?url=CAESabc', JSON.stringify({ parsedHttp, decodedTarget }));
const serpState = parseGoogleVerificationScript(russianPageScript);
const resumed = new URL(verificationNavigationTarget(serpState, 'https://www.google.com/search?q=test'));
check('SERP resume keeps Google query parameters', resumed.searchParams.get('sei') === 'Jzcfa6f5F7j2hbIP8OKfyQc' && resumed.searchParams.get('sg_hc') === '1' && /^\d+$/.test(resumed.searchParams.get('zx') ?? ''), resumed.href);

// Real 595-character challenge captured from Google's HTTP countdown response.
const capturedChallenge = '84181c50ed78dbf9bbb097ac1f936e31334818a690c91f8c1f6e182ceec00ba844eb0ae28fffb021519a70d61aba9c571a2b2ee7123e7f7b7863d18c448b47654bd25e355d655e4f32dd669162b58efbd397f97af2cb8e5a9cddaa0f970e6c30b2254b4e73689c661f4e4c30fc34b9bb3d31ce8b0684ca2eb8a34692050d21b7.2d81cef54fd40f893a01a33f01197b7054c1df1e2054c7091cf155d1061a2126534732ac71a81079d1796405f8d52c5d279c9cfb6da58bb9c16f7661953a746d94185f07e266f9453ae5d4da2b194a7a95dd4a92ffeba6aa2df9ce417781426e6030077253586025086c0754c5b0c9d0fb8cd2107ee2f20c57d370e0bab152aa.990c046223af2691.d942cdd18b2d363539aec282ad0cba183395b38baf3459af6e7b684c2f883b0c';
const solved = solveGoogleChallenge(capturedChallenge);
const expectedProof = '25f27b05e119c43c9956c11cebc56a7587c6e9ce60ed001831aa885655cb6e7fe5cbefd8d34e6ab8b771fa60a0c12f6697eb6473af2fb46a72fea01da1303d01838f4c369e0c30e4094e8cf3b3eae29248409d301c2f9a77c3c5aa4bf15d684b669dd348eca9c8cdf9b1e20ba0159a8f24a0f3e944c99c6e990c046223af2691';
check('real Google proof-of-work challenge solves to the expected 1024-bit proof', solved?.proof === expectedProof && solved?.iterations === 7515, JSON.stringify({ proof: solved?.proof, iterations: solved?.iterations, elapsedMs: solved?.elapsedMs }));
check('invalid proof-of-work challenge is rejected', solveGoogleChallenge('1.2.3') === null);
const proofState = parseGoogleVerificationScript(httpScript(657, capturedChallenge));
const proofTarget = new URL(verificationNavigationTarget(proofState, 'https://www.google.com/goto?url=CAESabc', solved));
check('redemption carries the proof and solve time', proofTarget.searchParams.get('pows') === expectedProof && proofTarget.searchParams.get('powl') === String(solved?.elapsedMs) && proofTarget.searchParams.get('url') === 'CAESabc', proofTarget.href.slice(-100));

// Offline HTTP resolver: 302 -> countdown -> wait -> redeem -> final destination.
const waits = [];
const requests = [];
const fakeWait = async (ms) => { waits.push(ms); };
const htmlResponse = (body) => new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const redirectResponse = (location) => new Response(null, { status: 302, headers: { location } });
const fetchSequence = (responses) => async (url, options) => {
    requests.push({ url: String(url), referer: options.headers?.referer });
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra HTTP request');
    return next;
};
const token = 'https://www.google.com/goto?url=CAESabc';
let resolved = await resolveGoogleResult(token, fetchSequence([htmlResponse(httpScript(657)), redirectResponse('https://example.org/final')]), fakeWait);
check('HTTP countdown resolves to the external destination', resolved.url === 'https://example.org/final' && requests.length === 2, JSON.stringify({ resolved, requests }));
check('HTTP countdown waits its timer then redeems with the interstitial as referer', waits.length === 1 && waits[0] >= 657 && waits[0] <= 800 && requests[1].url === token && requests[1].referer === token, JSON.stringify({ waits, requests }));

requests.length = 0; waits.length = 0;
resolved = await resolveGoogleResult(token, fetchSequence([htmlResponse(httpScript(5, capturedChallenge)), redirectResponse('https://example.org/proof-ok')]), fakeWait);
const proofRequest = new URL(requests[1]?.url ?? 'https://invalid');
check('HTTP proof-of-work countdown is solved and redeemed over HTTP', resolved.url === 'https://example.org/proof-ok' && proofRequest.searchParams.get('pows') === expectedProof && Number(proofRequest.searchParams.get('powl')) >= 1 && waits.length === 1, JSON.stringify({ resolved, requests }));
check('HTTP countdown above the browser budget falls back instead of waiting', (await resolveGoogleResult(token, fetchSequence([htmlResponse(httpScript(45001))]), fakeWait)).reason === 'verification_required');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
