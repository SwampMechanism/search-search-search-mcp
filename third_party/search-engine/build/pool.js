import { launch, cloneProfile, getPage, cleanupOrphanProfiles, PROFILE_MAIN } from './browser.js';
import { search, CaptchaError } from './search.js';
import { extract } from './extract.js';
// Worker becomes dead when its BrowserContext fires 'close' (graceful close or
// external process kill). Probing via ctx.pages() is unreliable: pages() returns
// a locally-cached list and succeeds even after the underlying browser is dead.
export function wireWorkerDeadOnClose(w) {
    w.ctx.once('close', () => { w.dead = true; });
}
export class SearchPool {
    // Bound rebuild attempts and waiter wait time so a fully-dead pool cannot
    // hang acquires indefinitely.
    static MAX_REBUILD_FAILURES = 5;
    static WAITER_TIMEOUT_MS = 60_000;
    workers = [];
    waiters = [];
    size;
    warmed = false;
    closing = false;
    rebuildFailureCount = 0;
    seedCookies = null;
    constructor(size = 4) {
        this.size = Math.max(1, size);
    }
    async warm() {
        if (this.warmed)
            return;
        await cleanupOrphanProfiles().catch(() => { });
        const cookies = await this.getSeedCookies();
        const dirs = await Promise.all(Array.from({ length: this.size }, (_, i) => cloneProfile(i)));
        const settled = await Promise.allSettled(dirs.map(async (d) => {
            const ctx = await launch({ profileDir: d });
            if (cookies.length)
                await ctx.addCookies(cookies).catch(() => { });
            const page = await getPage(ctx);
            await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 20_000 });
            const w = { ctx, busy: false, dead: false };
            wireWorkerDeadOnClose(w);
            return w;
        }));
        const ok = settled
            .filter((r) => r.status === 'fulfilled')
            .map((r) => r.value);
        const failed = settled.filter((r) => r.status === 'rejected');
        if (failed.length > 0) {
            // partial failure: close successful chrome to avoid leaks, then throw
            await Promise.all(ok.map((w) => w.ctx.close().catch(() => { })));
            const reason = failed[0].reason;
            throw new Error(`pool warm failed: ${reason instanceof Error ? reason.message : String(reason)}`);
        }
        this.workers = ok;
        this.warmed = true;
    }
    async runMany(queries, limit = 10, opts) {
        if (!this.warmed)
            await this.warm();
        return Promise.all(queries.map((q, index) => this.searchOne(q, limit, opts?.onProgress ? { ...opts, progressQueryIndex: index } : opts)));
    }
    async searchOne(query, limit, opts) {
        if (!this.warmed)
            await this.warm();
        const w = await this.acquire();
        try {
            const page = await getPage(w.ctx);
            const outcome = await search(page, query, limit, opts);
            return {
                query,
                results: outcome.results,
                dropped: outcome.dropped,
                dropped_reasons: outcome.dropped_reasons,
                degraded_reasons: outcome.degraded_reasons,
            };
        }
        catch (e) {
            if (e instanceof CaptchaError)
                throw e;
            return { query, results: [], error: e.message };
        }
        finally {
            this.release(w);
        }
    }
    async extractOne(url, maxChars, mode, navTimeoutMs) {
        if (!this.warmed)
            await this.warm();
        const w = await this.acquire();
        try {
            return await extract(w.ctx, url, { maxChars, mode, navTimeoutMs });
        }
        finally {
            this.release(w);
        }
    }
    // Workers clone a cookie-stripped seed; without Google cookies the first search hits /sorry/.
    async getSeedCookies() {
        if (this.seedCookies)
            return this.seedCookies;
        let ctx;
        try {
            ctx = await launch({ profileDir: PROFILE_MAIN });
            this.seedCookies = await ctx.cookies();
        }
        catch {
            this.seedCookies = [];
        }
        finally {
            await ctx?.close().catch(() => { });
        }
        return this.seedCookies;
    }
    async rebuildWorker(idx) {
        const dir = await cloneProfile(idx);
        const ctx = await launch({ profileDir: dir });
        const cookies = await this.getSeedCookies();
        if (cookies.length)
            await ctx.addCookies(cookies).catch(() => { });
        const page = await getPage(ctx);
        await page.goto('https://www.google.com/', { waitUntil: 'domcontentloaded', timeout: 20_000 });
        const w = { ctx, busy: false, dead: false };
        wireWorkerDeadOnClose(w);
        return w;
    }
    async acquire() {
        if (this.closing)
            throw new Error('pool closing');
        if (this.rebuildFailureCount >= SearchPool.MAX_REBUILD_FAILURES) {
            throw new Error(`pool: rebuild failure limit (${SearchPool.MAX_REBUILD_FAILURES}) reached, all workers may be dead`);
        }
        // try size+1 times to find a live free worker, rebuild dead ones inline
        let attempts = 0;
        while (attempts++ < this.size + 1) {
            const free = this.workers.find((w) => !w.busy);
            if (!free)
                break;
            free.busy = true;
            if (!free.dead)
                return free;
            const idx = this.workers.indexOf(free);
            try {
                const fresh = await this.rebuildWorker(idx);
                fresh.busy = true;
                this.workers[idx] = fresh;
                this.rebuildFailureCount = 0; // success → reset
                return fresh;
            }
            catch {
                free.busy = false;
                this.rebuildFailureCount++;
                if (this.rebuildFailureCount >= SearchPool.MAX_REBUILD_FAILURES) {
                    throw new Error('pool: rebuild failure limit reached during acquire');
                }
                // dead and unrebuildable, try next free worker
            }
        }
        return new Promise((resolve, reject) => {
            let timeoutHandle = setTimeout(() => {
                timeoutHandle = null;
                // remove from waiters array
                const idx = this.waiters.findIndex(w => w.reject === wrappedReject);
                if (idx >= 0)
                    this.waiters.splice(idx, 1);
                reject(new Error(`pool: waiter timeout after ${SearchPool.WAITER_TIMEOUT_MS}ms`));
            }, SearchPool.WAITER_TIMEOUT_MS);
            const wrappedResolve = (w) => {
                if (timeoutHandle) {
                    clearTimeout(timeoutHandle);
                    timeoutHandle = null;
                }
                resolve(w);
            };
            const wrappedReject = (e) => {
                if (timeoutHandle) {
                    clearTimeout(timeoutHandle);
                    timeoutHandle = null;
                }
                reject(e);
            };
            this.waiters.push({ resolve: wrappedResolve, reject: wrappedReject });
        });
    }
    release(w) {
        if (this.closing) {
            w.busy = false;
            return;
        }
        const next = this.waiters.shift();
        if (!next) {
            w.busy = false;
            return;
        }
        if (!w.dead) {
            next.resolve(w);
            return;
        }
        // dead worker, rebuild before handing off
        const idx = this.workers.indexOf(w);
        this.rebuildWorker(idx)
            .then((fresh) => {
            fresh.busy = true;
            this.workers[idx] = fresh;
            next.resolve(fresh);
        })
            .catch((e) => {
            w.busy = false;
            next.reject(e instanceof Error ? e : new Error(String(e)));
        });
    }
    async close() {
        this.closing = true;
        const pending = this.waiters;
        this.waiters = [];
        pending.forEach(({ reject }) => reject(new Error('pool closed')));
        await Promise.all(this.workers.map((w) => w.ctx.close().catch(() => { })));
        this.workers = [];
        this.warmed = false;
        // closing stays true: closed pool is final
    }
}
