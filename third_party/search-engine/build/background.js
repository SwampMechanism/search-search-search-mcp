/**
 * Progressive Google search: ready rows are returned immediately while the
 * same in-flight search finishes its unresolved redirects and page extraction.
 *
 * The collector is deliberately transport agnostic. Legacy Playwright calls
 * deliver progress directly; the native Chrome broker forwards the same small
 * JSON events over its socket. Jobs are persisted so the Host can follow a
 * completion without owning the search and so a manual collect still works
 * after an MCP process replacement.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { open, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { formatToolResponse } from './response.js';

function boolEnv(value, fallback) {
    if (value === undefined || value === null || value === '')
        return fallback;
    return !['0', 'false', 'off', 'no'].includes(String(value).trim().toLowerCase());
}
function intEnv(value, fallback, min, max) {
    const n = Number(value);
    return Number.isFinite(n) ? Math.min(Math.max(Math.round(n), min), max) : fallback;
}
export function backgroundConfigFromEnv(env = process.env) {
    const graceMs = intEnv(env.SURF_BACKGROUND_GRACE_MS, 1_200, 0, 30_000);
    return {
        enabled: boolEnv(env.SURF_BACKGROUND_SEARCH, true),
        graceMs,
        firstResultMs: Math.max(graceMs, intEnv(env.SURF_BACKGROUND_FIRST_RESULT_MS, 5_000, graceMs, 60_000)),
        rawWaitMs: intEnv(env.SURF_BACKGROUND_RAW_WAIT_MS, 8_000, 1, 120_000),
        jobTimeoutMs: intEnv(env.SURF_BACKGROUND_JOB_TIMEOUT_MS, 360_000, 100, 3_600_000),
    };
}

/**
 * Live view of one search/parallel request. Events identify the original
 * request group through `queryIndex`; cached groups are seeded separately.
 */
export class SearchProgress {
    constructor({ tool, queries, limit }) {
        this.tool = tool;
        this.limit = limit ?? 10;
        this.createdAt = Date.now();
        this.firstTargetsAt = null;
        this.groups = queries.map((query, index) => ({
            index, query, seededRows: null, targets: null, outcomes: new Map(), targetsAt: null,
        }));
        this.localToGroup = new Map();
        this.waiter = null;
    }
    bindMisses(originalIndexes) {
        this.localToGroup.clear();
        originalIndexes.forEach((original, local) => this.localToGroup.set(local, original));
    }
    seed(originalIndex, rows) {
        const group = this.groups[originalIndex];
        if (!group || group.seededRows !== null)
            return;
        group.seededRows = rows.map((row) => ({ ...row }));
        group.targets = [];
        group.targetsAt = Date.now();
        if (this.firstTargetsAt === null)
            this.firstTargetsAt = group.targetsAt;
        this.waiter?.();
    }
    handle(event) {
        if (!event || typeof event !== 'object')
            return;
        const local = Number.isInteger(event.queryIndex) ? event.queryIndex : 0;
        const original = this.localToGroup.has(local) ? this.localToGroup.get(local) : local;
        const group = this.groups[original];
        if (!group)
            return;
        if (event.type === 'targets' && Array.isArray(event.targets)) {
            group.targets = event.targets.map((row) => ({ ...row }));
            group.targetsAt = Date.now();
            if (this.firstTargetsAt === null)
                this.firstTargetsAt = group.targetsAt;
        }
        else if (event.type === 'settled' && Number.isInteger(event.targetIndex) && event.outcome) {
            if (group.targets === null)
                return;
            group.outcomes.set(event.targetIndex, { ...event.outcome });
        }
        this.waiter?.();
    }
    snapshot() {
        let resolved = 0, pending = 0, failed = 0, rawPendingGroups = 0, seededGroups = 0, browserGroups = 0;
        const previews = [];
        const groups = this.groups.map((group) => {
            let rows = [];
            let groupPending = 0, groupFailed = 0, rawPending = false;
            if (group.seededRows !== null) {
                rows = group.seededRows.slice(0, this.limit);
                seededGroups++;
            }
            else if (group.targets === null) {
                browserGroups++;
                rawPending = true;
                rawPendingGroups++;
                groupPending = this.limit;
            }
            else {
                browserGroups++;
                for (let index = 0; index < group.targets.length; index++) {
                    const outcome = group.outcomes.get(index);
                    if (outcome === undefined) {
                        groupPending++;
                        const target = group.targets[index];
                        if (previews.length < 12) {
                            previews.push({
                                query: group.query,
                                title: String(target.title ?? '').slice(0, 300),
                                snippet: String(target.description ?? '').slice(0, 400),
                                google_url: typeof target.url === 'string' ? target.url.slice(0, 2048) : undefined,
                            });
                        }
                    }
                    else if (outcome.url) {
                        rows.push({ ...group.targets[index], url: outcome.url });
                    }
                    else {
                        groupFailed++;
                    }
                }
                rows = rows.slice(0, this.limit);
            }
            resolved += rows.length;
            pending += groupPending;
            failed += groupFailed;
            return {
                index: group.index, query: group.query, rows,
                resolved_count: rows.length, pending_links: groupPending,
                settled_failures: groupFailed, raw_pending: rawPending,
            };
        });
        return {
            groups, resolved_count: resolved, pending_links: pending,
            settled_failures: failed, raw_pending_groups: rawPendingGroups,
            seeded_groups: seededGroups, browser_groups: browserGroups,
            pending_previews: previews, elapsed_ms: Date.now() - this.createdAt,
        };
    }
    summary() {
        const snap = this.snapshot();
        return {
            resolved_results: snap.resolved_count,
            pending_links: snap.pending_links,
            raw_pending_groups: snap.raw_pending_groups,
            elapsed_ms: snap.elapsed_ms,
            groups: snap.groups.map((group) => ({
                query: group.query, resolved_results: group.resolved_count,
                pending_links: group.pending_links, raw_pending: group.raw_pending,
            })),
        };
    }
    /** Persist outcomes as a plain object; JSON.stringify(Map) would lose them. */
    toJSON() {
        return {
            tool: this.tool, limit: this.limit, createdAt: this.createdAt,
            firstTargetsAt: this.firstTargetsAt,
            groups: this.groups.map((group) => ({
                ...group, outcomes: Object.fromEntries(group.outcomes),
            })),
        };
    }
    /**
     * Return the finished response if it wins the race; otherwise return the
     * ready rows after the grace window without cancelling the in-flight work.
     */
    async waitForInitial(fullPromise, options) {
        let settled = false;
        let fullResponse;
        fullPromise.then((response) => {
            settled = true;
            fullResponse = response;
            this.waiter?.();
        }, () => {
            settled = true;
            this.waiter?.();
        });
        if (!options.enabled || options.graceMs === undefined)
            return { kind: 'full', response: await fullPromise };
        return await new Promise((resolve) => {
            let finished = false;
            let timer = null;
            const finish = (value) => {
                if (finished)
                    return;
                finished = true;
                clearTimeout(timer);
                this.waiter = null;
                resolve(value);
            };
            const arm = (millis) => {
                if (finished)
                    return;
                clearTimeout(timer);
                timer = setTimeout(check, Math.max(1, millis));
                timer.unref?.();
            };
            const check = () => {
                if (finished)
                    return;
                if (settled) {
                    finish({ kind: 'full', response: fullResponse });
                    return;
                }
                const now = Date.now();
                if (this.firstTargetsAt === null) {
                    const rawDeadline = this.createdAt + options.rawWaitMs;
                    if (now >= rawDeadline) {
                        finish({ kind: 'partial', snapshot: this.snapshot() });
                        return;
                    }
                    arm(rawDeadline - now);
                    return;
                }
                const since = now - this.firstTargetsAt;
                if (since >= options.graceMs) {
                    const snapshot = this.snapshot();
                    const noPendingLinks = snapshot.pending_links === 0 && snapshot.raw_pending_groups === 0;
                    if (snapshot.resolved_count > 0 || noPendingLinks || since >= options.firstResultMs) {
                        finish({ kind: 'partial', snapshot });
                        return;
                    }
                    arm(options.firstResultMs - since);
                    return;
                }
                arm(options.graceMs - since);
            };
            this.waiter = check;
            check();
        });
    }
}

async function renameRetry(from, to) {
    for (let attempt = 0;; attempt++) {
        try {
            await rename(from, to);
            return;
        }
        catch (error) {
            if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(error.code))
                throw error;
            await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
        }
    }
}
const TERMINAL = new Set(['complete', 'failed']);
const JOB_ID = /^sssb_[a-z0-9]+_[a-f0-9]+$/;
function errorResult(code, message, extra = {}) {
    return formatToolResponse(null, { code, message, retryable: code === 'BACKGROUND_TIMEOUT', ...extra });
}
function iso(at) {
    return new Date(at).toISOString();
}

export class BackgroundJobStore {
    constructor({ dir, timeoutMs, maxEntries = 100 }) {
        this.dir = dir;
        this.timeoutMs = timeoutMs;
        this.maxEntries = maxEntries;
        this.jobs = new Map();
        this.timers = new Map();
        mkdirSync(dir, { recursive: true });
    }
    path(id, suffix = '.job.json') {
        if (!JOB_ID.test(id))
            throw new Error('invalid background job id');
        return join(this.dir, `${id}${suffix}`);
    }
    async persist(job) {
        const target = this.path(job.id);
        const temp = `${target}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
        await writeFile(temp, JSON.stringify(job), 'utf8');
        await renameRetry(temp, target);
    }
    async recover() {
        let names;
        try {
            names = await readdir(this.dir);
        }
        catch {
            return;
        }
        for (const name of names) {
            if (!name.startsWith('sssb_') || !name.endsWith('.job.json'))
                continue;
            try {
                const job = JSON.parse(await readFile(join(this.dir, name), 'utf8'));
                this.jobs.set(job.id, job);
                if (job.status === 'running') {
                    job.status = 'failed';
                    job.updated_at = iso(Date.now());
                    job.error = { code: 'BACKGROUND_INTERRUPTED', message: 'The MCP process restarted while this search was still running. The partial results already returned remain valid; unresolved links were not recovered.' };
                    job.result = errorResult(job.error.code, job.error.message);
                    await this.persist(job);
                }
            }
            catch {
                // A damaged old job must not prevent the MCP server from starting.
            }
        }
    }
    async create({ tool, request, progress, initial }) {
        const at = Date.now();
        const job = {
            version: 1,
            id: `sssb_${at.toString(36)}_${randomUUID().replaceAll('-', '').slice(0, 12)}`,
            tool,
            status: 'running',
            created_at: iso(at),
            updated_at: iso(at),
            request,
            progress,
            initial,
        };
        // Reserve the id before starting the completion callback. The initial
        // response may race a very fast cached extraction.
        this.jobs.set(job.id, job);
        try {
            await this.persist(job);
        }
        catch (error) {
            this.jobs.delete(job.id);
            throw error;
        }
        const finish = (response, error) => {
            if (job.status !== 'running')
                return;
            const timer = this.timers.get(job.id);
            if (timer)
                clearTimeout(timer);
            this.timers.delete(job.id);
            let finalResponse = response;
            if (error || !finalResponse) {
                const message = error instanceof Error ? error.message : String(error ?? 'background search ended without a response');
                job.error = { code: 'INTERNAL', message: message.slice(0, 500) };
                finalResponse = errorResult('INTERNAL', message);
            }
            else if (finalResponse.isError) {
                job.error = finalResponse.structuredContent?.error ?? { code: 'INTERNAL', message: 'background search failed' };
            }
            job.status = finalResponse.isError ? 'failed' : 'complete';
            job.updated_at = iso(Date.now());
            job.result = finalResponse;
            this.persist(job).catch((persistError) => {
                console.error(`[background] could not persist completed job ${job.id}: ${persistError.message}`);
            }).finally(() => {
                this.prune().catch(() => { });
            });
        };
        job.attach = (promise) => {
            const timer = setTimeout(() => {
                if (job.status !== 'running')
                    return;
                const message = `background search did not finish within ${this.timeoutMs}ms`;
                job.error = { code: 'BACKGROUND_TIMEOUT', message };
                const response = errorResult('BACKGROUND_TIMEOUT', message);
                job.status = 'failed';
                job.updated_at = iso(Date.now());
                job.result = response;
                this.timers.delete(job.id);
                this.persist(job).catch(() => { });
            }, this.timeoutMs);
            timer.unref?.();
            this.timers.set(job.id, timer);
            Promise.resolve(promise).then((response) => finish(response), (error) => finish(undefined, error));
            return job;
        };
        return job;
    }
    async prune() {
        const terminal = [...this.jobs.values()].filter((job) => TERMINAL.has(job.status))
            .sort((a, b) => Date.parse(a.updated_at) - Date.parse(b.updated_at));
        while (terminal.length > this.maxEntries) {
            const job = terminal.shift();
            this.jobs.delete(job.id);
            for (const suffix of ['.job.json', '.ack', '.owner']) {
                await unlink(this.path(job.id, suffix)).catch(() => { });
            }
        }
    }
    async get(id) {
        if (typeof id !== 'string' || !JOB_ID.test(id))
            return undefined;
        if (this.jobs.has(id))
            return this.jobs.get(id);
        try {
            const job = JSON.parse(await readFile(this.path(id), 'utf8'));
            this.jobs.set(id, job);
            return job;
        }
        catch {
            return undefined;
        }
    }
    async acknowledged(id) {
        return existsSync(this.path(id, '.ack'));
    }
    async acknowledge(id) {
        let handle;
        try {
            handle = await open(this.path(id, '.ack'), 'wx');
            await handle.writeFile(JSON.stringify({ at: iso(Date.now()), pid: process.pid }));
            return true;
        }
        catch (error) {
            if (error.code === 'EEXIST')
                return false;
            throw error;
        }
        finally {
            await handle?.close().catch(() => { });
        }
    }
    async view(id, { includeResult = false } = {}) {
        const job = await this.get(id);
        if (!job)
            return { job_id: id, status: 'unknown', error: 'No background search with this id is stored.' };
        const view = {
            job_id: job.id, tool: job.tool, status: job.status,
            created_at: job.created_at, updated_at: job.updated_at,
            elapsed_ms: Math.max(0, Date.parse(job.updated_at) - Date.parse(job.created_at)),
            request: job.request,
            initial: job.initial,
            progress: job.progress?.summary?.() ?? job.initial,
            acknowledged: await this.acknowledged(job.id),
        };
        if (job.error)
            view.error = job.error;
        if (includeResult && TERMINAL.has(job.status) && job.result)
            view.response = job.result;
        return view;
    }
    async list() {
        const jobs = [...this.jobs.values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
        return await Promise.all(jobs.map((job) => this.view(job.id)));
    }
    async waitFor(ids, waitMs, signal) {
        const deadline = Date.now() + waitMs;
        for (;;) {
            if (signal?.aborted)
                return;
            const jobs = await Promise.all(ids.map((id) => this.get(id)));
            if (jobs.every((job) => job === undefined || TERMINAL.has(job.status)) || Date.now() >= deadline)
                return;
            await new Promise((resolve) => {
                const done = () => { signal?.removeEventListener('abort', onAbort); resolve(); };
                const timer = setTimeout(done, Math.min(75, Math.max(1, deadline - Date.now())));
                const onAbort = () => { clearTimeout(timer); done(); };
                signal?.addEventListener('abort', onAbort, { once: true });
            });
        }
    }
    async close() {
        for (const timer of this.timers.values())
            clearTimeout(timer);
        this.timers.clear();
    }
}
