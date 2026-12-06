import { AsyncLocalStorage } from 'node:async_hooks';
export class RetrievalReadCache {
    maxBytes;
    maxEntries;
    scopes = new AsyncLocalStorage();
    constructor(maxBytes = 4 * 1024 * 1024, maxEntries = 512) {
        this.maxBytes = maxBytes;
        this.maxEntries = maxEntries;
    }
    run(operation) {
        return this.scopes.getStore() ? operation() : this.scopes.run({ entries: new Map(), bytes: 0 }, operation);
    }
    async read(namespace, keys, load, weight) {
        const unique = [...new Set(keys)];
        if (!unique.length)
            return new Map();
        const scope = this.scopes.getStore();
        if (!scope)
            return await load(unique);
        const cacheKey = (key) => JSON.stringify([namespace, key]);
        const missing = unique.filter(key => !scope.entries.has(cacheKey(key)));
        const requested = new Map();
        if (missing.length) {
            const work = load(missing);
            for (const key of missing) {
                const id = cacheKey(key);
                const keep = scope.entries.size < this.maxEntries;
                const pending = work.then(rows => {
                    const value = rows.get(key);
                    if (keep) {
                        const bytes = value === undefined ? Infinity : weight(value) + id.length * 2;
                        if (bytes <= this.maxBytes - scope.bytes)
                            scope.bytes += bytes;
                        else
                            scope.entries.delete(id);
                    }
                    return value;
                }, error => {
                    if (keep)
                        scope.entries.delete(id);
                    throw error;
                });
                requested.set(key, pending);
                if (keep)
                    scope.entries.set(id, pending);
            }
        }
        const values = await Promise.all(unique.map(async (key) => {
            const value = await (requested.get(key) ?? scope.entries.get(cacheKey(key)));
            return value === undefined ? undefined : [key, value];
        }));
        const output = new Map();
        for (const row of values)
            if (row)
                output.set(row[0], row[1]);
        return output;
    }
}
export function retrievalBodyBytes(text, sourceMap) {
    const metadata = sourceMap === undefined ? '' : JSON.stringify(sourceMap);
    return Math.max(text.length * 2, Buffer.byteLength(text))
        + Math.max(metadata.length * 2, Buffer.byteLength(metadata)) + 256;
}
