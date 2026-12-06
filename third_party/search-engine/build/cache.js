import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, writeFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'EEXIST']);
async function renameWithRetry(from, to, attempts = 5) {
    for (let i = 0;; i++) {
        try {
            await rename(from, to);
            return;
        }
        catch (e) {
            const code = e.code ?? '';
            if (i >= attempts - 1 || !TRANSIENT_RENAME_CODES.has(code))
                throw e;
            await new Promise((r) => setTimeout(r, 10 * (i + 1)));
        }
    }
}
export class UnifiedCache {
    root;
    maxEntries;
    constructor(root, maxEntries = 1000) {
        this.root = root;
        this.maxEntries = maxEntries;
        if (!existsSync(root)) {
            mkdirSync(root, { recursive: true });
        }
    }
    nsDir(namespace) {
        const dir = join(this.root, namespace);
        if (!existsSync(dir))
            mkdirSync(dir, { recursive: true });
        return dir;
    }
    filePath(namespace, key) {
        const hash = createHash('sha256').update(key).digest('hex').slice(0, 16);
        return join(this.nsDir(namespace), `${hash}.json`);
    }
    async get(namespace, key) {
        const path = this.filePath(namespace, key);
        try {
            const raw = await readFile(path, 'utf-8');
            const entry = JSON.parse(raw);
            if (entry.expiresAt !== null && entry.expiresAt < Date.now()) {
                await unlink(path).catch(() => { });
                return null;
            }
            // Hash-prefix collision guard.
            if (entry.key !== key)
                return null;
            return entry.value;
        }
        catch {
            return null;
        }
    }
    async set(namespace, key, value, ttlMs = 3600_000) {
        const path = this.filePath(namespace, key);
        const unique = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 10)}`;
        const tmpPath = `${path}.tmp.${unique}`;
        const entry = {
            value,
            storedAt: Date.now(),
            expiresAt: ttlMs === null ? null : Date.now() + ttlMs,
            key,
        };
        try {
            await writeFile(tmpPath, JSON.stringify(entry), 'utf-8');
            await renameWithRetry(tmpPath, path);
        }
        catch (e) {
            await unlink(tmpPath).catch(() => { });
            const code = e.code ?? '';
            if (code !== 'ENOENT' && !TRANSIENT_RENAME_CODES.has(code))
                throw e;
        }
        await this.evictIfOverCap(namespace);
    }
    // LRU eviction by mtime keeps the on-disk cache bounded.
    async evictIfOverCap(namespace) {
        const dir = this.nsDir(namespace);
        let files;
        try {
            files = await readdir(dir);
        }
        catch {
            return;
        }
        if (files.length <= this.maxEntries)
            return;
        const stats = await Promise.all(files.map(async (f) => {
            const p = join(dir, f);
            try {
                return { p, mtime: (await stat(p)).mtimeMs };
            }
            catch {
                return null;
            }
        }));
        const live = stats.filter((s) => s !== null);
        live.sort((a, b) => a.mtime - b.mtime);
        const excess = live.length - this.maxEntries;
        await Promise.all(live.slice(0, excess).map((s) => unlink(s.p).catch(() => { })));
    }
    async delete(namespace, key) {
        const path = this.filePath(namespace, key);
        await unlink(path).catch(() => { });
    }
    async clear(namespace) {
        const dir = this.nsDir(namespace);
        let count = 0;
        try {
            const files = await readdir(dir);
            await Promise.all(files.map(async (f) => {
                await unlink(join(dir, f)).catch(() => { });
                count++;
            }));
        }
        catch { /* dir not exist */ }
        return count;
    }
    async size(namespace) {
        try {
            const files = await readdir(this.nsDir(namespace));
            return files.length;
        }
        catch {
            return 0;
        }
    }
    searchKey(query, locale, limit) {
        return `${query}|${locale}|${limit}`;
    }
    selectorKey(layoutSig) {
        return layoutSig;
    }
}
let _cacheInstance = null;
export function getCache(cacheRoot, maxEntries) {
    if (!_cacheInstance) {
        _cacheInstance = new UnifiedCache(resolve(cacheRoot), maxEntries);
    }
    return _cacheInstance;
}
export function _resetCache() {
    _cacheInstance = null;
}
