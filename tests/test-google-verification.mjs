// Google verification interstitial unit test: no network, deterministic.
//   node tests/test-google-verification.mjs
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'

let pass = 0, fail = 0;
const buildDir = process.env.SURF_BUILD_DIR
    ?? fileURLToPath(new URL('../third_party/search-engine/build/', import.meta.url));
const { readGoogleVerificationInBrowser, continueGoogleVerification } = await import(
    pathToFileURL(join(buildDir, 'googleVerify.js')).href);
function check(name, condition, detail = '') {
    if (condition) { pass++; console.log(`PASS ${name}`); }
    else { fail++; console.log(`FAIL ${name} ${detail}`); }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The visible countdown is localized (ru/nl/en); this is the invariant inline script.
const russianPageScript = `(function(){var eid='Jzcfa6f5F7j2hbIP8OKfyQc';var button_id='GfYR0';var spinner_id='RXmIJc';var delayMillis=12062;var redirectUrl='';var autoContinueMillis=0;var challengeString='';var fallbackUrl='';(function(){/* countdown */})();})();`;
const dutchPageScript = `(function(){var button_id='GfYR0';var spinner_id='RXmIJc';var delayMillis=10000;var redirectUrl='';var autoContinueMillis=3000;(function(){/* countdown */})();})();`;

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
