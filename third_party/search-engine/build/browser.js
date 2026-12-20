import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm, cp, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { platform, homedir } from 'node:os';
import { resolve, join, basename } from 'node:path';
import { chromium as chromiumBare } from 'playwright';
import { chromium as chromiumExtra } from 'playwright-extra';
// Local copy of Stealth 2.11.2 without the unused user-preferences/rimraf chain.
import StealthPlugin from '../vendor/puppeteer-extra-plugin-stealth/index.js';
const stealthRequire = createRequire(new URL('../vendor/puppeteer-extra-plugin-stealth/index.js', import.meta.url));
let stealthPluginRegistered = false;
export function ensureStealth() {
    if (!stealthPluginRegistered) {
        const plugin = StealthPlugin();
        for (const evasion of plugin.enabledEvasions) {
            chromiumExtra.plugins.setDependencyResolution(`stealth/evasions/${evasion}`, stealthRequire(`./evasions/${evasion}`));
        }
        // user-agent-override is a nested plugin dependency. Resolve the two
        // vendored launch plugins explicitly too, otherwise playwright-extra
        // tries to require the removed npm user-preferences package.
        chromiumExtra.plugins.setDependencyResolution('user-preferences', stealthRequire('../puppeteer-extra-plugin-user-preferences/index.js'));
        chromiumExtra.plugins.setDependencyResolution('user-data-dir', stealthRequire('../puppeteer-extra-plugin-user-data-dir/index.js'));
        chromiumExtra.use(plugin);
        stealthPluginRegistered = true;
    }
}
const PROFILE_ROOT = process.env.SURF_PROFILE_ROOT || join(homedir(), '.google-surf-mcp');
export const PROFILE_MAIN = resolve(PROFILE_ROOT, 'main');
export const PROFILE_SEED = resolve(PROFILE_ROOT, 'seed');
export const PROFILE_NATIVE = resolve(PROFILE_ROOT, 'native');
export const PROFILE_WORKER = (i) => resolve(PROFILE_ROOT, `w${process.pid}_${i}`);
function configuredChrome() {
    if (process.env.CHROME_PATH) {
        if (existsSync(process.env.CHROME_PATH))
            return process.env.CHROME_PATH;
        throw new Error(`CHROME_PATH set but not found: ${process.env.CHROME_PATH}`);
    }
    return undefined;
}
const SYSTEM_CHROME_CANDIDATES = {
    win32: [
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ],
    darwin: [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    ],
    linux: [
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        '/usr/bin/chromium',
        '/usr/bin/chromium-browser',
        '/snap/bin/chromium',
    ],
};
export function detectSystemChrome() {
    const configured = configuredChrome();
    if (configured)
        return configured;
    for (const p of SYSTEM_CHROME_CANDIDATES[platform()] || [])
        if (existsSync(p))
            return p;
    throw new Error('System Chrome not found. Install Chrome or set CHROME_PATH.');
}
export function detectChrome() {
    const configured = configuredChrome();
    if (configured)
        return configured;
    // Bundled chromium first: system Chrome forwards args via Singleton IPC + exits 21 on Windows.
    try {
        const bundled = chromiumBare.executablePath();
        if (bundled && existsSync(bundled))
            return bundled;
        console.error('[google-surf] bundled chromium path missing, falling back to system Chrome');
    }
    catch (e) {
        console.error('[google-surf] playwright browsers not installed, falling back to system Chrome:', e.message);
    }
    for (const p of SYSTEM_CHROME_CANDIDATES[platform()] || [])
        if (existsSync(p))
            return p;
    throw new Error('Chrome not found. Run `npx playwright install chromium`, install Chrome, or set CHROME_PATH env.');
}
const SYSTEM_TZ = (() => {
    try {
        return Intl.DateTimeFormat().resolvedOptions().timeZone;
    }
    catch {
        return 'UTC';
    }
})();
function readBoolEnv(name, defaultVal) {
    const v = process.env[name];
    if (v === undefined)
        return defaultVal;
    return v.toLowerCase() === 'true';
}
export async function launch(opts) {
    const cloudMode = readBoolEnv('SURF_CLOUD_MODE', false);
    const useStealth = opts.stealth ?? readBoolEnv('SURF_USE_STEALTH', true);
    const insecureTls = opts.insecureTls ?? readBoolEnv('SURF_INSECURE_TLS', cloudMode);
    const noSandbox = opts.noSandbox ?? readBoolEnv('SURF_NO_SANDBOX', cloudMode);
    const remoteDebug = readBoolEnv('SURF_REMOTE_DEBUG', false);
    const effectiveHeadless = opts.headless !== undefined
        ? opts.headless
        : process.env.SURF_HEADLESS === 'false' ? false : true;
    if (useStealth)
        ensureStealth();
    const driver = useStealth ? chromiumExtra : chromiumBare;
    const args = [
        '--no-default-browser-check',
        '--no-first-run',
        ...(insecureTls ? ['--ignore-certificate-errors'] : []),
        ...(cloudMode ? ['--disable-dev-shm-usage'] : []), // cloud /dev/shm too small for Chromium
        // port=0: kernel-assigned, written to <profileDir>/DevToolsActivePort.
        ...(remoteDebug ? ['--remote-debugging-port=0', '--remote-debugging-address=0.0.0.0'] : []),
    ];
    const doLaunch = (defaultExecutable = false) => {
        const profileDir = profileFor(opts.profileDir);
        return driver.launchPersistentContext(profileDir, {
            ...(defaultExecutable ? {} : { executablePath: detectChrome() }),
            headless: effectiveHeadless,
            viewport: { width: 1366, height: 768 },
            locale: process.env.SURF_LOCALE || 'en-US',
            timezoneId: process.env.SURF_TZ || SYSTEM_TZ,
            chromiumSandbox: !noSandbox,
            ignoreDefaultArgs: ['--enable-automation'],
            ignoreHTTPSErrors: insecureTls,
            args,
            // playwright-extra passes the persistent profile as the first
            // argument, outside plugin launch options. Stealth's vendored
            // user-data-dir plugin needs it to write Default/Preferences here
            // instead of creating an unused temporary directory per launch.
            userDataDir: profileDir,
        });
    };
    // Stale lock from a prior Chrome still flushing; wait, clear, retry once.
    let ctx;
    try {
        ctx = await doLaunch();
    }
    catch (e) {
        const msg = e.message;
        if (effectiveHeadless && !process.env.CHROME_PATH && /spawn UNKNOWN/i.test(msg)) {
            ctx = await doLaunch(true);
        }
        else {
            if (!/ProcessSingleton|SingletonLock|Target page, context or browser has been closed/i.test(msg))
                throw e;
            killZombieChromium(opts.profileDir);
            await waitForLockReleased(opts.profileDir, 3_000);
            await clearProfileLocks(opts.profileDir);
            ctx = await doLaunch();
        }
    }
    if (opts.blockResources !== false) {
        await ctx.route('**/*', route => {
            const request = route.request();
            const t = request.resourceType();
            if (t !== 'image' && t !== 'media' && t !== 'font')
                return route.continue();
            // [captcha-images] The image challenge paints every cell from these
            // endpoints; aborting them leaves the grid blank, so readGrid() can
            // never take a usable screenshot.
            if (/\/recaptcha\/(?:api2|enterprise)\//.test(request.url()))
                return route.continue();
            return route.abort();
        });
    }
    return ctx;
}
function profileFor(profileDir) {
    return profileDir;
}
export async function getPage(ctx) {
    return ctx.pages()[0] ?? (await ctx.newPage());
}
const SINGLETON_FILES = ['SingletonLock', 'SingletonCookie', 'SingletonSocket'];
// A leftover lock is always stale here: the server owns the only instance.
export async function clearProfileLocks(profileDir) {
    for (const f of SINGLETON_FILES) {
        const p = resolve(profileDir, f);
        if (existsSync(p))
            await rm(p, { force: true }).catch(() => { });
    }
}
// Windows: zombie chrome.exe from a crashed prior session holds the user-data-dir
// lock; new launches forward args via Singleton IPC then exit 21. Lock files
// alone do not cover this.
export function killZombieChromium(profileDir) {
    if (process.platform !== 'win32')
        return 0;
    const needle = profileDir.toLowerCase();
    try {
        const out = execFileSync('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-Command',
            `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | ` +
                `Where-Object { $_.CommandLine -and $_.CommandLine.ToLower().Contains('${needle.replace(/'/g, "''")}') } | ` +
                `Select-Object -ExpandProperty ProcessId`,
        ], {
            encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
        });
        const pids = out.split(/\r?\n/).map((s) => Number(s.trim())).filter((n) => Number.isFinite(n) && n > 0);
        let killed = 0;
        for (const pid of pids) {
            try {
                process.kill(pid, 'SIGKILL');
                killed++;
            }
            catch { }
        }
        if (killed > 0)
            console.error(`[google-surf-mcp] killed ${killed} zombie chrome.exe holding ${profileDir}`);
        return killed;
    }
    catch {
        return 0;
    }
}
export async function waitForLockReleased(profileDir, maxMs = 3_000) {
    const lock = resolve(profileDir, 'SingletonLock');
    const deadline = Date.now() + maxMs;
    while (existsSync(lock) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
    }
}
// Chromium holds Windows locks on these while main is live; skip to avoid EBUSY.
const LOCKED_BASENAMES = new Set([
    'SingletonLock', 'SingletonCookie', 'SingletonSocket',
    'Cookies', 'Cookies-journal',
    'Login Data', 'Login Data-journal',
    'Login Data For Account', 'Login Data For Account-journal',
    'Web Data', 'Web Data-journal',
    'History', 'History-journal',
    'Top Sites', 'Top Sites-journal',
    'Favicons', 'Favicons-journal',
    'Shortcuts', 'Shortcuts-journal',
    'Network Persistent State', 'TransportSecurity', 'ParentToken',
    'Sessions', 'Session Storage', 'Local Storage', 'IndexedDB', 'Service Worker',
    'GPUCache', 'Code Cache', 'DawnGraphiteCache', 'DawnWebGPUCache',
    'GrShaderCache', 'ShaderCache', 'Crashpad', 'Cache',
]);
const LOCKED_DIR_RE = /(^|.+ )Network$/;
function isSeedSkippable(src) {
    const base = basename(src);
    return LOCKED_BASENAMES.has(base) || LOCKED_DIR_RE.test(base);
}
let seedPromise = null;
export function ensureSeed() {
    if (existsSync(PROFILE_SEED))
        return Promise.resolve();
    if (seedPromise)
        return seedPromise;
    seedPromise = (async () => {
        if (!existsSync(PROFILE_MAIN)) {
            throw new Error('seed: main profile missing; run bootstrap first');
        }
        let lastErr;
        for (let attempt = 0; attempt < 3; attempt++) {
            try {
                await cp(PROFILE_MAIN, PROFILE_SEED, {
                    recursive: true,
                    force: true,
                    filter: (src) => !isSeedSkippable(src),
                });
                await clearProfileLocks(PROFILE_SEED);
                return;
            }
            catch (e) {
                lastErr = e;
                await rm(PROFILE_SEED, { recursive: true, force: true }).catch(() => { });
                await new Promise((r) => setTimeout(r, 500));
            }
        }
        throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    })().catch((e) => {
        seedPromise = null;
        throw e;
    });
    return seedPromise;
}
export async function cloneProfile(workerIndex) {
    const dst = PROFILE_WORKER(workerIndex);
    if (existsSync(dst))
        await rm(dst, { recursive: true, force: true });
    await ensureSeed();
    await cp(PROFILE_SEED, dst, { recursive: true, force: true });
    await clearProfileLocks(dst);
    return dst;
}
export function profileExists() {
    return existsSync(PROFILE_MAIN);
}
const WORKER_DIR_RE = /^w(\d+)_\d+$/;
function pidAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (e) {
        return e.code === 'EPERM';
    }
}
// Worker dirs are per-PID, so a crashed run leaves its clones behind forever.
export async function cleanupOrphanProfiles() {
    let entries;
    try {
        entries = await readdir(PROFILE_ROOT);
    }
    catch {
        return 0;
    }
    let removed = 0;
    for (const name of entries) {
        const m = WORKER_DIR_RE.exec(name);
        if (!m)
            continue;
        const pid = Number(m[1]);
        if (pidAlive(pid))
            continue;
        await rm(resolve(PROFILE_ROOT, name), { recursive: true, force: true }).catch(() => { });
        removed++;
    }
    return removed;
}
const isConsent = (url) => url.includes('consent.google.');
export const isBlocked = (url) => url.includes('/sorry/') || isConsent(url);
// Consent is dismissible; calling it a block charges the cascade a captcha.
export async function detectBlock(page, strict = false) {
    if (isConsent(page.url()))
        return false;
    if (isBlocked(page.url()))
        return true;
    try {
        return await page.evaluate(() => !!document.querySelector('form#captcha-form, iframe[src*="recaptcha"]') ||
            /unusual traffic|systems have detected|are not a robot/i.test(document.body?.innerText ?? ''));
    }
    catch (error) {
        if (strict)
            throw error;
        return false;
    }
}
const CONSENT_BUTTONS = ['#W0wltc', '#L2AGLb'];
export async function dismissConsent(page) {
    for (const frame of page.frames()) {
        for (const sel of CONSENT_BUTTONS) {
            try {
                const btn = frame.locator(sel).first();
                if (await btn.count() === 0)
                    continue;
                await btn.click({ timeout: 1_500 });
                await page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => { });
                return true;
            }
            catch { }
        }
        // [consent-locale] The full-page consent Google serves in DE/other
        // locales has no #W0wltc/#L2AGLb ids, only button labels.
        try {
            const roleBtn = frame.getByRole('button', { name: /accept all|alle akzeptieren|принять всё|aceptar todo/i }).first();
            if (await roleBtn.count() > 0) {
                await roleBtn.click({ timeout: 1_500 });
                await page.waitForLoadState('domcontentloaded', { timeout: 3_000 }).catch(() => { });
                return true;
            }
        }
        catch { }
    }
    return false;
}
