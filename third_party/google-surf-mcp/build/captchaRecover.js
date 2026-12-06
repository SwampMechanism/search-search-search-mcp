import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, getPage, PROFILE_MAIN, isBlocked, dismissConsent } from './browser.js';
import { CaptchaError } from './search.js';
import { osNotify } from './notify.js';
import { HumanlikeBehavior, generateBehaviorParams } from './humanlike.js';
import { autoStep } from './captchaAuto.js';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => a + Math.floor(Math.random() * (b - a + 1));
const NOTIFY_TITLE = 'google-surf-mcp: CAPTCHA';
const NOTIFY_BODY = 'Google CAPTCHA detected. Solve it in the opened browser, then retry.';

/** Trace the recovery loop to a file: a stuck recovery leaves no other evidence. */
function recoveryLog(line) {
    const dir = process.env.SURF_CAPTCHA_DEBUG_DIR?.trim();
    if (!dir)
        return;
    try {
        appendFileSync(`${dir}/recovery.log`, `${new Date().toISOString()} ${line}\n`);
    }
    catch { }
}

/** Where the challenge stands right now, from the browser's point of view. */
async function probeState(page) {
    try {
        const anchor = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/anchor/i.test(frame.url()));
        const challenge = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/bframe/i.test(frame.url()));
        const anchorState = anchor === undefined ? null : await anchor.evaluate(() => ({
            checked: document.querySelector('#recaptcha-anchor')?.getAttribute('aria-checked') ?? null,
            disabled: document.querySelector('#recaptcha-anchor')?.getAttribute('aria-disabled') ?? null,
            expired: (document.querySelector('.rc-anchor-error-msg')?.textContent ?? '').trim(),
        })).catch(() => null);
        let grid = null;
        if (challenge !== undefined) {
            grid = await challenge.evaluate(() => {
                const table = document.querySelector('.rc-imageselect-table-33, .rc-imageselect-table-44');
                return table === null ? null : {
                    text: (document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent ?? '').trim().slice(0, 60),
                    verify: document.querySelector('#recaptcha-verify-button')?.disabled ?? null,
                };
            }).catch(() => null);
        }
        return { anchor: anchorState, grid };
    }
    catch {
        return { anchor: null, grid: null };
    }
}
function readDevToolsPort(profileDir) {
    const p = join(profileDir, 'DevToolsActivePort');
    if (!existsSync(p))
        return null;
    try {
        const first = readFileSync(p, 'utf8').split('\n')[0]?.trim();
        return first || null;
    }
    catch {
        return null;
    }
}
function remoteDebugGuidance() {
    const port = readDevToolsPort(PROFILE_MAIN);
    const portHint = port
        ? `port ${port} (from ${PROFILE_MAIN}/DevToolsActivePort)`
        : `read <profileDir>/DevToolsActivePort for the port`;
    return `CAPTCHA on headless server. Forward ${portHint} (e.g. ssh -L 9222:localhost:<port> host) and open chrome://inspect in your local Chrome to solve, then retry.`;
}
let recoveryInFlight = null;
export function isCaptchaRecoveryActive() {
    return recoveryInFlight !== null;
}
export function beginCaptchaRecovery(opts = {}) {
    recoverFromCaptcha(opts).then(() => console.error('[google-surf-mcp] captcha cleared; retry the request'), (error) => console.error(`[google-surf-mcp] captcha recovery ended: ${error.message}`));
}
function parseMs(v, fallback) {
    if (!v)
        return fallback;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}
export async function recoverFromCaptcha(opts = {}) {
    const o = typeof opts === 'number' ? { timeoutMs: opts } : opts;
    const mode = o.mode ?? 'notify_spawn';
    const timeoutMs = o.timeoutMs ?? parseMs(process.env.SURF_CAPTCHA_TIMEOUT_MS, 180_000);
    const seedQuery = (o.seedQuery ?? '').trim() || 'hello world';
    if (mode === 'cloud_fail_fast') {
        throw new CaptchaError('cloud-mode: tier-3 unavailable');
    }
    if (mode === 'remote_debug') {
        const guidance = remoteDebugGuidance();
        console.error(`[google-surf-mcp] ${guidance}`);
        throw new CaptchaError('remote-debug: human action required via DevTools', guidance);
    }
    if (recoveryInFlight)
        return recoveryInFlight;
    recoveryInFlight = (async () => {
        // [captcha-hidden] auto-solving needs no eyes: keep the recovery window hidden
        const hiddenEnv = (process.env.SURF_CAPTCHA_HEADLESS ?? '').trim().toLowerCase();
        const autoOff = !['on', 'true', '1', 'yes'].includes((process.env.SURF_CAPTCHA_AUTO ?? 'off').trim().toLowerCase());
        const hidden = hiddenEnv === '' ? !autoOff : ['on', 'true', '1', 'yes'].includes(hiddenEnv);
        if (mode === 'notify_spawn') {
            const body = hidden
                ? 'Google CAPTCHA detected. Solving it in the background (no window opened); retry in a moment.'
                : NOTIFY_BODY;
            await osNotify(NOTIFY_TITLE, body).catch(() => { });
        }
        console.error(`[google-surf-mcp] captcha recovery window: ${hidden ? 'hidden' : 'headed'}${autoOff ? ', auto-clicker off' : ''}`);
        const ctx = await launch({ profileDir: PROFILE_MAIN, headless: hidden, blockResources: false });
        const behavior = new HumanlikeBehavior(generateBehaviorParams(), 'inline');
        try {
            const page = await getPage(ctx);
            // [captcha-seed-url] Debug/demo entry: open a specific page instead of
            // the home page, e.g. Google's own /sorry interstitial, so the human
            // tier can be exercised on a real challenge without waiting for the
            // IP reputation to run out.
            const seedUrl = (process.env.SURF_CAPTCHA_SEED_URL ?? '').trim() || 'https://www.google.com/';
            await page.goto(seedUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => { });
            try {
                await page.bringToFront?.();
            }
            catch { }
            // headed often isn't served /sorry/ even when headless was; seed the real query to reach /search?
            if (!isBlocked(page.url())) {
                // [captcha-seed] A fresh profile lands on Google's cookie consent
                // (DE locale shows a full-page "Bevor Sie zu Google weitergehen")
                // and the search box click can be swallowed by that overlay; the
                // recovery window then sat on google.com/ forever with no query
                // submitted and reported "no challenge" instead of solving one.
                const consentDismissed = await dismissConsent(page).catch(() => false);
                if (consentDismissed)
                    recoveryLog('dismissed the cookie consent before seeding');
                try {
                    await sleep(rand(600, 1400));
                    const sb = page.locator('textarea[name="q"], input[name="q"]').first();
                    await sb.click({ timeout: 5_000 });
                    await sleep(rand(150, 450));
                    await behavior.typeQuery(page, seedQuery);
                    await behavior.submitQuery(page);
                }
                catch (error) {
                    recoveryLog(`seed typing failed: ${error.message}`);
                }
                // [captcha-seed-nav] Typing can still be lost to a focus race or
                // an overlay, and a window that never leaves google.com/ can never
                // be challenged. Navigate to the query URL instead: deterministic,
                // and this is exactly the request Google answers with /sorry.
                if (!page.url().includes('/search?')) {
                    await page.goto(`https://www.google.com/search?q=${encodeURIComponent(seedQuery)}&hl=en`, {
                        waitUntil: 'domcontentloaded', timeout: 30_000,
                    }).catch((error) => recoveryLog(`seed navigation failed: ${error.message}`));
                }
                recoveryLog(`seeded at ${page.url().slice(0, 120)}`);
            }
            const start = Date.now();
            let browsed = false;
            let lastDirectClick = 0;
            while (Date.now() - start < timeoutMs) {
                const u = page.url();
                recoveryLog(`tick blocked=${isBlocked(u)} browsed=${browsed} url=${u.slice(0, 110)}`);
                if (isBlocked(u)) {
                    browsed = false;
                    // [captcha-auto] click the checkbox / solve the grid while waiting
                    const before = await probeState(page);
                    const stepped = autoOff ? false : await autoStep(page).catch(() => false);
                    const after = await probeState(page);
                    recoveryLog(`blocked url=${u.slice(0, 110)} stepped=${stepped} anchor=${JSON.stringify(before.anchor)} grid=${JSON.stringify(before.grid)}`);
                    // [captcha-direct] The expired-challenge dialog keeps its checkbox
                    // unchecked while autoStep waits for a grid; click it directly.
                    if (!autoOff && !stepped && after.grid === null && after.anchor !== null && after.anchor.checked !== 'true'
                        && Date.now() - lastDirectClick > 2_500) {
                        const anchor = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/anchor/i.test(frame.url()));
                        const checkbox = anchor === undefined ? null : await anchor.$('#recaptcha-anchor').catch(() => null);
                        if (checkbox !== null) {
                            lastDirectClick = Date.now();
                            await checkbox.click({ force: true }).catch(() => { });
                            recoveryLog('direct anchor click');
                        }
                    }
                    await sleep(stepped ? 700 : 1_500);
                    continue;
                }
                if (u.includes('/search?')) {
                    // [recovery-success] The challenge is cleared the moment the page
                    // left /sorry, and browsing a result navigates away from /search
                    // for good: waiting for /search? again kept the recovery alive
                    // until the timeout and reported a failure that had not happened.
                    browsed = true;
                    console.error('[google-surf-mcp] captcha cleared; running humanlike browse before close');
                    await behavior.visitRandomResults(page, randInt(1, 3)).catch(() => { });
                    return;
                }
                // [recovery-left-google] A page that is no longer on google.com is a
                // real site the browsing step opened: the challenge is gone there.
                if (!u.includes('google.')) {
                    recoveryLog(`left google for ${u.slice(0, 90)}; challenge cleared`);
                    return;
                }
                await sleep(1500);
            }
            // [captcha-human] Third tier: neither the cascade nor the auto solver
            // cleared the challenge, so hand it to the person at the screen. The
            // recovery window is a real browser window; it stays open (and on top)
            // until they solve it or the human budget runs out.
            const humanMs = parseMs(process.env.SURF_CAPTCHA_HUMAN_MS, 120_000);
            if (humanMs > 0 && !hidden) {
                // [captcha-hard-block] Google also answers with a plain /sorry page
                // that carries no reCAPTCHA at all ("Please try your request again
                // later"): there is nothing for a person to click. Poll briefly for
                // the anchor/bframe frames; when they never show up, back off
                // instead of spending the whole human budget on an unsolvable page.
                let hasFrames = false;
                for (let i = 0; i < 4 && !hasFrames; i++) {
                    hasFrames = page.frames().some((frame) => /recaptcha\/(?:api2|enterprise)\/(?:anchor|bframe)/i.test(frame.url()));
                    if (!hasFrames)
                        await sleep(800);
                }
                if (!hasFrames) {
                    recoveryLog(`blocked page carries no reCAPTCHA frames (rate-limit block) at ${page.url().slice(0, 110)}`);
                    console.error('[google-surf-mcp] [captcha-human] blocked page has no checkbox (rate-limit block); backing off instead of the human wait');
                    const backoffEnd = Date.now() + Math.min(humanMs, 12_000);
                    while (Date.now() < backoffEnd) {
                        await sleep(1_500);
                        if (!isBlocked(page.url())) {
                            recoveryLog('hard block released after backoff');
                            return;
                        }
                    }
                    // Still blocked and there was never a checkbox: waiting for a
                    // human changes nothing, so let the caller retry the request.
                    recoveryLog('hard rate-limit block did not lift; caller will retry');
                    throw new Error(`hard rate-limit block at ${page.url().slice(0, 80)}`);
                }
                await page.bringToFront?.().catch(() => { });
                await page.evaluate(() => {
                    document.title = 'Google asks: solve the CAPTCHA, then this window closes itself';
                }).catch(() => { });
                console.error(`[google-surf-mcp] [captcha-human] auto solver stopped at ${page.url().slice(0, 90)}; solve the challenge in the open window (waiting up to ${Math.round(humanMs / 1000)}s)`);
                const humanStart = Date.now();
                let lastNudge = humanStart;
                let calmSince = 0;
                const GRACE_MS = 5_000;
                while (Date.now() - humanStart < humanMs) {
                    const humanUrl = page.url();
                    const blockedNow = isBlocked(humanUrl);
                    const onSorry = humanUrl.includes('/sorry');
                    recoveryLog(`human tick blocked=${blockedNow} url=${humanUrl.slice(0, 110)}`);
                    // [captcha-human] "Not blocked" alone is not proof: the window
                    // may sit on the Google home page before the query even runs.
                    // A search page, the account chooser Google bounces fresh
                    // profiles to, or a page off google.com means the person got
                    // through and nothing is asking for tiles any more.
                    const onSearch = humanUrl.includes('/search?');
                    const onAccountChooser = humanUrl.includes('accounts.google.com');
                    if (!blockedNow && (onSearch || onAccountChooser || !humanUrl.includes('google.'))) {
                        if (onSearch) {
                            await behavior.visitRandomResults(page, randInt(1, 3)).catch(() => { });
                        }
                        recoveryLog(`human cleared at ${humanUrl.slice(0, 90)}`);
                        console.error('[google-surf-mcp] [captcha-human] challenge cleared in the window; continuing');
                        return;
                    }
                    // [captcha-human] A page that is neither blocked nor on /sorry
                    // has nothing for the person to click, but the challenge may
                    // still be in flight: wait a short grace period, then accept
                    // the window instead of burning the whole human budget.
                    if (!blockedNow && !onSorry) {
                        if (calmSince === 0) calmSince = Date.now();
                        else if (Date.now() - calmSince > GRACE_MS) {
                            recoveryLog(`human: no challenge appeared at ${humanUrl.slice(0, 90)}`);
                            console.error('[google-surf-mcp] [captcha-human] no challenge on screen; continuing');
                            return;
                        }
                    } else {
                        calmSince = 0;
                    }
                    if (!blockedNow && Date.now() - lastNudge > 6_000) {
                        // The person may already have passed the challenge while the
                        // window stayed on the home page: push the query through so
                        // the caller can be told the search really works.
                        lastNudge = Date.now();
                        await behavior.typeQuery(page, seedQuery).catch(() => { });
                        await behavior.submitQuery(page).catch(() => { });
                    }
                    await sleep(1200);
                }
            }
            // [captcha-shot] the window is hidden, so leave evidence behind
            const { writeFileSync: writeShot } = await import('node:fs');
            const shotDir = process.env.SURF_CAPTCHA_DEBUG_DIR?.trim();
            if (shotDir) {
                console.error(`[google-surf-mcp] [captcha-auto] recovery stuck at ${page.url()}`);
                const png = await page.screenshot({ type: 'png' }).catch(() => null);
                if (png !== null) writeShot(`${shotDir}/recovery-stuck-${Date.now()}.png`, png);
            }
            throw new Error(`captcha not solved within ${Math.round(timeoutMs / 1000)}s`);
        }
        finally {
            await ctx.close().catch(() => { });
        }
    })();
    try {
        await recoveryInFlight;
    }
    finally {
        recoveryInFlight = null;
    }
}
export async function withCaptchaFallback(op, beforeRecover, mode = 'notify_spawn') {
    try {
        return await op();
    }
    catch (e) {
        if (!(e instanceof CaptchaError))
            throw e;
        console.error('[google-surf-mcp] captcha detected, recovering...');
        if (beforeRecover)
            await beforeRecover();
        await recoverFromCaptcha({ mode });
        console.error('[google-surf-mcp] captcha cleared, retrying...');
        return await op();
    }
}
