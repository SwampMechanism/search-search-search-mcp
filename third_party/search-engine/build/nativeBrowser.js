import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { clearProfileLocks, detectBlock, dismissConsent, killZombieChromium, } from './browser.js';
import { canonicalUrl } from './linkDiscovery.js';
import { CaptchaError, pickAndScoreResults, } from './search.js';
import { readScholarResultsPage } from './scholar.js';
const GOOGLE_HOST = 'www.google.com';
const SCHOLAR_HOST = 'scholar.google.com';
const NATIVE_MAX_PAGES = 4;
const NATIVE_NAVIGATION_GAP_MS = 750;
const NATIVE_CAPTCHA_ACTION = 'Solve the CAPTCHA in the maximized native Chrome window, then retry.';
const WINDOWS_SET_WINDOW_STATE = String.raw `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SurfNativeWindowState {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr extraData);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] private static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hWnd);
  public static void SetState(int processId, int command) {
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hWnd, out owner);
      if (owner == (uint)processId && GetWindowTextLength(hWnd) > 0) {
        ShowWindowAsync(hWnd, command);
        if (command == 3) SetForegroundWindow(hWnd);
      }
      return true;
    }, IntPtr.Zero);
  }
}
'@
[SurfNativeWindowState]::SetState(__PID__, __COMMAND__)
`;
const WINDOWS_WINDOW_GUARD = String.raw `
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SurfNativeWindow {
  private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] private static extern bool EnumWindows(EnumWindowsProc callback, IntPtr extraData);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
  [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  public static void Hide(int processId) {
    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {
      uint owner;
      GetWindowThreadProcessId(hWnd, out owner);
      if (owner == (uint)processId && IsWindowVisible(hWnd)) {
        ShowWindowAsync(hWnd, 0);
      }
      return true;
    }, IntPtr.Zero);
  }
}
'@
[Console]::Out.WriteLine('ready')
$line = [Console]::In.ReadLine()
$targetProcessId = 0
if (-not [int]::TryParse($line, [ref]$targetProcessId)) { exit 0 }
while ($true) {
  try { [System.Diagnostics.Process]::GetProcessById($targetProcessId) | Out-Null } catch { break }
  [SurfNativeWindow]::Hide($targetProcessId)
  Start-Sleep -Milliseconds 25
}
`;
export function buildGoogleSearchUrl(query, limit, locale) {
    const url = new URL('https://www.google.com/search');
    url.searchParams.set('q', query);
    url.searchParams.set('num', String(limit));
    const language = locale?.split(/[-_]/)[0];
    if (language)
        url.searchParams.set('hl', language);
    return url.toString();
}
export function buildScholarSearchUrl(query, limit, locale) {
    const url = new URL('https://scholar.google.com/scholar');
    url.searchParams.set('q', query);
    url.searchParams.set('num', String(limit));
    const language = locale?.split(/[-_]/)[0];
    if (language)
        url.searchParams.set('hl', language);
    return url.toString();
}
export function buildNativeChromeArgs(profileDir, port, targetUrl) {
    if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        throw new Error('Chrome debugging port must be a fixed non-zero port');
    }
    return [
        '--start-minimized',
        '--window-position=-32000,-32000',
        '--window-size=1366,768',
        '--no-first-run',
        '--no-default-browser-check',
        `--user-data-dir=${profileDir}`,
        `--remote-debugging-port=${port}`,
        '--remote-debugging-address=127.0.0.1',
        targetUrl,
    ];
}
async function reservePort() {
    const server = createServer();
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    if (port === 0)
        throw new Error('failed to reserve Chrome debugging port');
    return port;
}
async function startWindowsWindowGuard() {
    if (process.platform !== 'win32')
        return undefined;
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const child = spawn(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WINDOWS_WINDOW_GUARD], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    const ready = await new Promise((resolve) => {
        const finish = (value) => {
            clearTimeout(timer);
            child.removeListener('error', failed);
            child.removeListener('exit', failed);
            child.stdout?.removeListener('data', onData);
            resolve(value);
        };
        const failed = () => finish(false);
        const onData = (chunk) => {
            if (!chunk.toString().includes('ready'))
                return;
            finish(true);
        };
        const timer = setTimeout(failed, 10_000);
        child.once('error', failed);
        child.once('exit', failed);
        child.stdout?.on('data', onData);
    });
    if (ready)
        return child;
    child.kill();
    return undefined;
}
async function setWindowsWindowState(pid, command) {
    if (process.platform !== 'win32')
        return;
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const script = WINDOWS_SET_WINDOW_STATE
        .replace('__PID__', String(pid))
        .replace('__COMMAND__', String(command));
    const child = spawn(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoLogo', '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script], { stdio: 'ignore', windowsHide: true });
    await new Promise((resolve) => {
        const timer = setTimeout(() => {
            child.kill();
            resolve();
        }, 10_000);
        child.once('error', () => {
            clearTimeout(timer);
            resolve();
        });
        child.once('exit', () => {
            clearTimeout(timer);
            resolve();
        });
    });
}
async function waitForTarget(port, hostnames, child) {
    const deadline = Date.now() + 12_000;
    let launchError;
    child.once('error', (error) => { launchError = error; });
    while (Date.now() < deadline) {
        if (launchError)
            throw launchError;
        if (child.exitCode !== null)
            throw new Error(`Chrome exited before search loaded (${child.exitCode})`);
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
                signal: AbortSignal.timeout(500),
            });
            const targets = await response.json();
            if (targets.some((target) => target.type === 'page' && target.url
                && hostnames.includes(new URL(target.url).hostname)))
                return;
        }
        catch { }
        await new Promise((resolve) => setTimeout(resolve, 150));
    }
    throw new Error(`Chrome did not load ${hostnames[0]} before timeout`);
}
function matchesRequestedPage(currentUrl, targetUrl) {
    try {
        const current = new URL(currentUrl), target = new URL(targetUrl);
        return current.origin === target.origin && current.pathname === target.pathname
            && [...target.searchParams].every(([name, value]) => current.searchParams.get(name) === value);
    }
    catch {
        return false;
    }
}
function isSearchGate(url) {
    try {
        const current = new URL(url);
        return current.hostname === 'consent.google.com'
            || /(^|\.)google\.com$/.test(current.hostname) && /^\/sorry(?:\/|$)/.test(current.pathname);
    }
    catch {
        return false;
    }
}
async function targetPage(browser, hostnames, targetUrl) {
    const pages = browser.contexts().flatMap((context) => context.pages());
    const candidates = pages.filter((candidate) => {
        try {
            return hostnames.includes(new URL(candidate.url()).hostname);
        }
        catch {
            return false;
        }
    });
    const page = candidates.find(candidate => matchesRequestedPage(candidate.url(), targetUrl))
        ?? candidates.find(candidate => isSearchGate(candidate.url())) ?? candidates[0];
    if (!page)
        throw new Error(`Chrome target page missing for ${hostnames[0]}`);
    return page;
}
export class NativeChromeBrowser {
    executablePath;
    profileDir;
    settleMs;
    startWindowGuard;
    setWindowState;
    queue = Promise.resolve();
    navigationQueue = Promise.resolve();
    nextNavigationAt = 0;
    active = new Set();
    session;
    sessionPromise;
    constructor(options) {
        this.executablePath = options.executablePath;
        this.profileDir = options.profileDir;
        this.settleMs = options.settleMs ?? 2_500;
        this.startWindowGuard = options.startWindowGuard ?? startWindowsWindowGuard;
        this.setWindowState = options.setWindowState ?? setWindowsWindowState;
    }
    async search(query, limit, opts = {}) {
        return await this.exclusive(async () => {
            await this.prepareForSearch();
            return await this.searchOnPage(query, limit, opts, 0);
        });
    }
    async searchMany(queries, limit, opts = {}) {
        return await this.exclusive(async () => {
            await this.prepareForSearch();
            const rows = new Array(queries.length);
            const workerCount = Math.min(NATIVE_MAX_PAGES, queries.length);
            let cursor = 0;
            let fatal;
            await Promise.all(Array.from({ length: workerCount }, async (_, lane) => {
                while (!fatal) {
                    const index = cursor++;
                    if (index >= queries.length)
                        return;
                    const query = queries[index];
                    try {
                        rows[index] = { query, outcome: await this.searchOnPage(query, limit, { ...opts, progressQueryIndex: index }, lane) };
                    }
                    catch (error) {
                        if (error instanceof CaptchaError) {
                            fatal = error;
                            return;
                        }
                        rows[index] = { query, error: error.message };
                        if (!this.session) {
                            fatal = error;
                            return;
                        }
                    }
                }
            }));
            if (fatal)
                throw fatal;
            return rows;
        });
    }
    async scholar(query, limit, locale) {
        return await this.exclusive(async () => {
            await this.prepareForSearch();
            const url = buildScholarSearchUrl(query, limit, locale);
            return await this.withPage(url, SCHOLAR_HOST, 0, async (page) => {
                await dismissConsent(page);
                try {
                    return await readScholarResultsPage(page, limit);
                }
                catch (error) {
                    if (error instanceof CaptchaError) {
                        throw new CaptchaError('native-scholar', NATIVE_CAPTCHA_ACTION);
                    }
                    throw error;
                }
            });
        });
    }
    async close() {
        await this.disposeSession();
        for (const child of this.active) {
            if (child.exitCode === null)
                child.kill();
        }
        this.active.clear();
        await this.terminateProfileProcesses();
        await clearProfileLocks(this.profileDir);
    }
    async exclusive(op) {
        const previous = this.queue;
        let release;
        this.queue = new Promise((resolve) => { release = resolve; });
        await previous;
        try {
            return await op();
        }
        finally {
            release();
        }
    }
    async searchOnPage(query, limit, opts, lane) {
        const url = buildGoogleSearchUrl(query, limit, opts.locale);
        const pages = Math.min(5, Math.max(1, Number(opts.pages ?? process.env.SURF_SEARCH_PAGES ?? 1) || 1));
        return await this.withPage(url, GOOGLE_HOST, lane, async (page) => {
            await dismissConsent(page);
            await page.waitForSelector('h3, #search, [id="rso"]', { timeout: 8_000 }).catch(() => { });
            if (await detectBlock(page)) {
                throw new CaptchaError('native-after-search', NATIVE_CAPTCHA_ACTION);
            }
            let aggregate = await pickAndScoreResults(page, limit, {
                locale: opts.locale,
                healing: opts.healing,
                query,
                queryIndex: opts.progressQueryIndex ?? 0,
                onProgress: opts.onProgress,
            });
            // [serp-pages] same opt-in depth as the Playwright path: follow the
            // start=10/20 pages only when the caller asked for more than one.
            for (let pageNo = 1; pageNo < pages && aggregate.results.length < limit; pageNo++) {
                const next = new URL(page.url());
                next.searchParams.set('start', String(pageNo * 10));
                await page.goto(next.href, { waitUntil: 'domcontentloaded', timeout: 12_000 }).catch(() => { });
                await page.waitForSelector('h3, #search, [id="rso"]', { timeout: 8_000 }).catch(() => { });
                if (await detectBlock(page))
                    break;
                const parsed = await pickAndScoreResults(page, Math.max(1, limit - aggregate.results.length), {
                    locale: opts.locale,
                    healing: opts.healing,
                }).catch(() => null);
                if (parsed === null)
                    break;
                const seen = new Set(aggregate.results.map((r) => canonicalUrl(r.url)));
                const fresh = parsed.results.filter((r) => !seen.has(canonicalUrl(r.url)));
                aggregate.results = aggregate.results.concat(fresh);
                aggregate.dropped = (aggregate.dropped ?? 0) + (parsed.dropped ?? 0);
                aggregate.dropped_reasons = [...(aggregate.dropped_reasons ?? []), ...(parsed.dropped_reasons ?? [])];
                if (fresh.length === 0)
                    break;
            }
            return aggregate;
        });
    }
    async withPage(targetUrl, hostname, lane, read) {
        const { session, created } = await this.ensureSession(targetUrl, hostname);
        let page;
        try {
            page = await this.pageForLane(session, lane);
            if (!created || lane !== 0
                || !matchesRequestedPage(page.url(), targetUrl) && !isSearchGate(page.url())) {
                await this.waitForNavigationSlot();
                await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 12_000 });
            }
            return await read(page);
        }
        catch (error) {
            if (error instanceof CaptchaError) {
                if (page)
                    await this.exposeCaptcha(session, page);
            }
            else if (!this.sessionAlive(session)) {
                await this.disposeSession(session);
            }
            else if (page?.isClosed()) {
                session.pages[lane] = undefined;
            }
            throw error;
        }
    }
    sessionAlive(session) {
        return !session.dead
            && session.child.exitCode === null
            && session.browser.isConnected();
    }
    async exposeCaptcha(session, page) {
        if (session.captchaPage && session.captchaPage !== page && !session.captchaPage.isClosed())
            return;
        session.captchaPage = page;
        session.windowGuard?.kill();
        session.windowGuard = undefined;
        await page.bringToFront().catch(() => { });
        if (session.child.pid)
            await this.setWindowState(session.child.pid, 3);
    }
    async prepareForSearch() {
        const session = this.session;
        const page = session?.captchaPage;
        if (!session || !page)
            return;
        if (this.sessionAlive(session) && !page.isClosed()) {
            let blocked;
            try {
                blocked = await detectBlock(page, true);
            }
            catch {
                await this.exposeCaptcha(session, page);
                throw new CaptchaError('native-captcha-check-unavailable', NATIVE_CAPTCHA_ACTION);
            }
            if (blocked) {
                await this.exposeCaptcha(session, page);
                throw new CaptchaError('native-awaiting-user', NATIVE_CAPTCHA_ACTION);
            }
        }
        session.captchaPage = undefined;
        await this.restoreBackgroundWindow(session);
    }
    async restoreBackgroundWindow(session) {
        const pid = session.child.pid;
        if (!pid)
            return;
        session.windowGuard?.kill();
        const guard = await this.startWindowGuard();
        session.windowGuard = guard;
        if (process.platform === 'win32' && !guard) {
            await this.setWindowState(pid, 0);
            await this.disposeSession(session);
            throw new Error('native Chrome window guard failed to restart');
        }
        guard?.stdin?.end(`${pid}\n`);
        await this.setWindowState(pid, 0);
    }
    async ensureSession(targetUrl, hostname) {
        if (this.session && this.sessionAlive(this.session)) {
            return { session: this.session, created: false };
        }
        if (this.sessionPromise) {
            return { session: await this.sessionPromise, created: false };
        }
        if (this.session)
            await this.disposeSession(this.session);
        const pending = this.startSession(targetUrl, hostname);
        this.sessionPromise = pending;
        try {
            const session = await pending;
            this.session = session;
            return { session, created: true };
        }
        finally {
            if (this.sessionPromise === pending)
                this.sessionPromise = undefined;
        }
    }
    async startSession(targetUrl, hostname) {
        await mkdir(this.profileDir, { recursive: true });
        killZombieChromium(this.profileDir);
        await clearProfileLocks(this.profileDir);
        const port = await reservePort();
        const windowGuard = await this.startWindowGuard();
        if (process.platform === 'win32' && !windowGuard) {
            throw new Error('native Chrome window guard failed to start');
        }
        await this.waitForNavigationSlot();
        const child = spawn(this.executablePath, buildNativeChromeArgs(this.profileDir, port, 'about:blank'), { stdio: 'ignore', windowsHide: true });
        if (child.pid)
            windowGuard?.stdin?.end(`${child.pid}\n`);
        this.active.add(child);
        let browser;
        try {
            // Commit a local document before CDP attaches; an in-flight first navigation can stall attachment.
            const hostnames = [''];
            await waitForTarget(port, hostnames, child);
            await new Promise((resolve) => setTimeout(resolve, this.settleMs));
            browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 7_500 });
            const page = await targetPage(browser, hostnames, 'about:blank');
            await this.verifyPageAutomationState(page);
            const session = { child, browser, pages: [page], windowGuard, dead: false };
            child.once('exit', () => { session.dead = true; });
            browser.once('disconnected', () => { session.dead = true; });
            return session;
        }
        catch (error) {
            await browser?.close().catch(() => { });
            if (child.exitCode === null)
                child.kill();
            this.active.delete(child);
            killZombieChromium(this.profileDir);
            await clearProfileLocks(this.profileDir);
            windowGuard?.kill();
            throw error;
        }
    }
    async verifyPageAutomationState(page) {
        const deadline = Date.now() + 7_500;
        for (let attempt = 0;; attempt++) {
            try {
                if (await page.evaluate(() => navigator.webdriver))
                    throw new Error('native Chrome exposed navigator.webdriver');
                return;
            }
            catch (error) {
                // A navigation invalidates the execution context, not the automation flag.
                if (attempt >= 2 || Date.now() >= deadline || page.isClosed()
                    || !/Execution context was destroyed/.test(error instanceof Error ? error.message : String(error)))
                    throw error;
                await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1, deadline - Date.now()) });
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        }
    }
    async pageForLane(session, lane) {
        const current = session.pages[lane];
        if (current && !current.isClosed())
            return current;
        const context = session.browser.contexts()[0];
        if (!context)
            throw new Error('native Chrome context missing');
        const page = await context.newPage();
        session.pages[lane] = page;
        return page;
    }
    async waitForNavigationSlot() {
        const previous = this.navigationQueue;
        let release;
        this.navigationQueue = new Promise((resolve) => { release = resolve; });
        await previous;
        try {
            const delay = Math.max(0, this.nextNavigationAt - Date.now());
            if (delay > 0)
                await new Promise((resolve) => setTimeout(resolve, delay));
            this.nextNavigationAt = Date.now() + NATIVE_NAVIGATION_GAP_MS;
        }
        finally {
            release();
        }
    }
    async disposeSession(session = this.session) {
        if (!session)
            return;
        if (this.session === session)
            this.session = undefined;
        session.dead = true;
        await session.browser.close().catch(() => { });
        if (session.child.exitCode === null)
            session.child.kill();
        this.active.delete(session.child);
        await this.terminateProfileProcesses();
        await clearProfileLocks(this.profileDir);
        session.windowGuard?.kill();
    }
    async terminateProfileProcesses() {
        for (let attempt = 0; attempt < 3; attempt++) {
            const killed = killZombieChromium(this.profileDir);
            if (killed === 0 && attempt > 0)
                return;
            await new Promise((resolve) => setTimeout(resolve, 150));
        }
    }
}
