import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';
import { launch, getPage, PROFILE_MAIN, profileExists, isBlocked, dismissConsent, ensureSeed } from './browser.js';
import { recoverFromCaptcha } from './captchaRecover.js';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let inFlight = null;
export function autoBootstrap(opts = {}) {
    if (inFlight)
        return inFlight;
    if (profileExists())
        return Promise.resolve();
    inFlight = runOnce(opts).finally(() => { inFlight = null; });
    return inFlight;
}
async function runOnce(opts) {
    const headless = opts.headless ?? (process.env.SURF_HEADLESS !== 'false');
    const log = opts.log ?? ((m) => console.error(m));
    log(`[bootstrap] profile: ${PROFILE_MAIN}`);
    log(`[bootstrap] no profile found, auto-warming (headless=${headless}, ~30s)...`);
    const ctx = await launch({ profileDir: PROFILE_MAIN, headless });
    let blocked = false;
    try {
        const page = await getPage(ctx);
        await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 30_000 });
        await dismissConsent(page);
        if (isBlocked(page.url())) {
            blocked = true;
        }
        else {
            await sleep(800);
            const sb = page.locator('textarea[name="q"], input[name="q"]').first();
            await sb.click();
            await sleep(200);
            await page.keyboard.type('hello world', { delay: 60 });
            await sleep(300);
            await page.keyboard.press('Enter');
            await page.waitForURL(/\/search\?/, { timeout: 15_000 });
            await page.waitForLoadState('domcontentloaded', { timeout: 10_000 });
            blocked = isBlocked(page.url());
        }
        if (!blocked) {
            await sleep(2000);
            log('[bootstrap] profile warmed successfully');
        }
    }
    finally {
        await ctx.close().catch(() => { });
        await ensureSeed().catch((e) => log(`[bootstrap] seed snapshot failed: ${e.message}`));
    }
    // [bootstrap-captcha] A brand-new profile has no cookies, so Google answers
    // its very first page with /sorry. Throwing there made a fresh install
    // unusable (PROFILE_MISSING on the first search). The recovery chain warms
    // the profile itself, so run it and accept the profile afterwards.
    if (blocked) {
        log('[bootstrap] Google challenged the fresh profile; running the CAPTCHA recovery');
        await recoverFromCaptcha({ mode: 'notify_spawn', seedQuery: 'hello world' })
            .catch((error) => {
            throw new Error(`blocked by Google during bootstrap: ${error.message}`);
        });
        await ensureSeed().catch(() => { });
        log('[bootstrap] profile warmed through the CAPTCHA recovery');
    }
}
function isInvokedDirectly() {
    if (typeof process.argv[1] !== 'string')
        return false;
    try {
        return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(process.argv[1]);
    }
    catch {
        return false;
    }
}
if (isInvokedDirectly()) {
    autoBootstrap({ headless: true })
        .then(() => process.exit(0))
        .catch((e) => { console.error('[bootstrap] failed:', e.message); process.exit(1); });
}
