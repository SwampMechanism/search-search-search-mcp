import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { NATIVE_BROWSER_BROKER_PROTOCOL, nativeBrowserBrokerConfigHash, nativeBrowserBrokerDirectory, nativeBrowserBrokerEndpoint, nativeBrowserBrokerTokenPath, normalizeNativeBrowserBrokerConfig, } from './nativeBrowserBrokerProtocol.js';
function processAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch (error) {
        return error.code === 'EPERM';
    }
}
async function acquireOwner(profileDir) {
    const brokerDirectory = nativeBrowserBrokerDirectory(profileDir);
    const directory = resolve(brokerDirectory, 'owner');
    await mkdir(brokerDirectory, { recursive: true });
    for (let attempt = 0; attempt < 4; attempt++) {
        const owner = {
            owner_id: randomUUID(),
            pid: process.pid,
            started_at: new Date().toISOString(),
        };
        const candidate = `${directory}.candidate-${owner.owner_id}`;
        try {
            await mkdir(candidate);
            await writeFile(resolve(candidate, 'owner.json'), JSON.stringify(owner), {
                encoding: 'utf8',
                mode: 0o600,
            });
            try {
                await rename(candidate, directory);
                return { owner, directory };
            }
            catch (error) {
                if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code ?? ''))
                    throw error;
            }
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
        finally {
            await rm(candidate, { recursive: true, force: true }).catch(() => { });
        }
        try {
            const current = JSON.parse(await readFile(resolve(directory, 'owner.json'), 'utf8'));
            if (Number.isInteger(current.pid) && processAlive(current.pid))
                return undefined;
        }
        catch { }
        const stale = `${directory}.stale-${randomUUID()}`;
        try {
            await rename(directory, stale);
            await rm(stale, { recursive: true, force: true });
        }
        catch { }
    }
    return undefined;
}
async function releaseOwner(directory, owner) {
    try {
        const current = JSON.parse(await readFile(resolve(directory, 'owner.json'), 'utf8'));
        if (current.owner_id === owner.owner_id)
            await rm(directory, { recursive: true, force: true });
    }
    catch { }
}
function parseConfig() {
    const encoded = process.env.SURF_NATIVE_BROWSER_BROKER_CONFIG;
    delete process.env.SURF_NATIVE_BROWSER_BROKER_CONFIG;
    if (!encoded)
        throw new Error('SURF_NATIVE_BROWSER_BROKER_CONFIG required');
    const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!value.executablePath || !value.profileDir || !value.selfHealingFile
        || !Number.isFinite(value.idleMs))
        throw new Error('invalid native browser broker config');
    return normalizeNativeBrowserBrokerConfig(value);
}
function serializeError(error) {
    if (!(error instanceof Error))
        return { name: 'Error', message: String(error) };
    const value = error;
    return {
        name: error.name,
        message: error.message,
        ...(value.userAction ? { userAction: value.userAction } : {}),
        ...(value.retryAfterMs ? { retryAfterMs: value.retryAfterMs } : {}),
    };
}
const config = parseConfig();
process.title = 'google-surf-browser-broker';
const acquiredOwnership = await acquireOwner(config.profileDir);
if (!acquiredOwnership)
    process.exit(0);
const ownership = acquiredOwnership;
const token = (await readFile(nativeBrowserBrokerTokenPath(config.profileDir), 'utf8')).trim();
const configHash = nativeBrowserBrokerConfigHash(config);
let runtimePromise;
function getRuntime() {
    if (!runtimePromise) {
        runtimePromise = Promise.all([
            import('./nativeBrowser.js'),
            import('./parse.js'),
            import('./strategyHealing.js'),
        ]).then(async ([nativeModule, parseModule, healingModule]) => {
            const healing = new healingModule.StrategyHealing(config.selfHealingFile, config.selfHealingEnabled, parseModule.STRATEGIES.map((strategy) => strategy.id));
            await healing.load();
            return {
                browser: new nativeModule.NativeChromeBrowser({
                    executablePath: config.executablePath,
                    profileDir: config.profileDir,
                }),
                healing,
            };
        });
    }
    return runtimePromise;
}
const endpoint = nativeBrowserBrokerEndpoint(config.profileDir);
const clients = new Set();
let requestTail = Promise.resolve();
let activeRequests = 0;
let idleTimer;
let stopping = false;
if (process.platform !== 'win32' && process.platform !== 'linux') {
    await rm(endpoint, { force: true });
}
function response(socket, value) {
    socket.write(`${JSON.stringify({ ...value, brokerPid: process.pid })}\n`);
}
async function invoke(request, socket) {
    if (request.method === '$status')
        return { state: 'connected', pid: process.pid };
    const { browser, healing } = await getRuntime();
    if (request.method === 'search') {
        const [query, limit, options] = request.args;
        return await browser.search(query, limit, { ...options, healing, onProgress: (event) => response(socket, { id: request.id, progress: event }) });
    }
    if (request.method === 'searchMany') {
        const [queries, limit, options] = request.args;
        return await browser.searchMany(queries, limit, { ...options, healing, onProgress: (event) => response(socket, { id: request.id, progress: event }) });
    }
    if (request.method === 'scholar') {
        const [query, limit, locale] = request.args;
        return await browser.scholar(query, limit, locale);
    }
    throw new Error('invalid native browser broker method');
}
async function handle(socket, line) {
    let request;
    activeRequests++;
    try {
        request = JSON.parse(line);
        if (request.protocol !== NATIVE_BROWSER_BROKER_PROTOCOL)
            throw new Error('native browser broker protocol mismatch');
        if (request.configHash !== configHash)
            throw new Error('native browser broker configuration mismatch');
        if (request.token !== token)
            throw new Error('native browser broker authentication failed');
        if (!request.id || !Array.isArray(request.args))
            throw new Error('invalid native browser broker request');
        const operation = () => invoke(request, socket);
        const current = requestTail.then(operation, operation);
        requestTail = current.then(() => undefined, () => undefined);
        const result = await current;
        response(socket, { id: request.id, ok: true, result });
    }
    catch (error) {
        response(socket, {
            id: request?.id ?? '',
            ok: false,
            error: serializeError(error),
        });
    }
    finally {
        activeRequests--;
        scheduleIdle();
    }
}
function scheduleIdle() {
    if (clients.size || activeRequests || stopping || config.idleMs === 0)
        return;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => void stop(), config.idleMs);
}
async function stop() {
    if (stopping)
        return;
    stopping = true;
    clearTimeout(idleTimer);
    for (const client of clients)
        client.destroy();
    await new Promise((resolveClose) => server.close(() => resolveClose()));
    if (runtimePromise) {
        const runtime = await runtimePromise.catch(() => undefined);
        await runtime?.browser.close().catch(() => { });
        await runtime?.healing.flush().catch(() => { });
        runtime?.healing.shutdown();
    }
    if (process.platform !== 'win32' && process.platform !== 'linux') {
        await rm(endpoint, { force: true }).catch(() => { });
    }
    await releaseOwner(ownership.directory, ownership.owner);
    process.exit(0);
}
const server = createServer((socket) => {
    clients.add(socket);
    clearTimeout(idleTimer);
    let buffer = '';
    socket.setNoDelay(true);
    socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.length > 16 * 1024 * 1024) {
            socket.destroy(new Error('native browser broker request exceeded 16 MiB'));
            return;
        }
        for (;;) {
            const newline = buffer.indexOf('\n');
            if (newline < 0)
                return;
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line)
                void handle(socket, line);
        }
    });
    socket.on('close', () => {
        clients.delete(socket);
        scheduleIdle();
    });
    socket.on('error', () => { });
});
server.on('error', async () => {
    await releaseOwner(ownership.directory, ownership.owner);
    process.exit(1);
});
server.listen(endpoint, () => {
    if (config.idleMs !== 0) {
        idleTimer = setTimeout(() => void stop(), Math.max(config.idleMs, 10_000));
    }
});
process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
process.once('SIGHUP', () => void stop());
