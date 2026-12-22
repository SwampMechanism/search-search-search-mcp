import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
// v2 adds ordered, id-tagged progress frames (search progress is advisory and
// the final response remains unchanged). A separate endpoint/ownership name
// lets an upgraded MCP process coexist with an older detached broker until it
// idles out instead of sending it frames it does not understand.
export const NATIVE_BROWSER_BROKER_PROTOCOL = 2;
export function normalizeNativeBrowserBrokerConfig(config) {
    return {
        ...config,
        executablePath: resolve(config.executablePath),
        profileDir: resolve(config.profileDir),
        selfHealingFile: resolve(config.selfHealingFile),
        idleMs: Math.max(0, Math.floor(config.idleMs)),
    };
}
function profileHash(profileDir) {
    const normalized = process.platform === 'win32'
        ? resolve(profileDir).toLowerCase()
        : resolve(profileDir);
    return createHash('sha256').update(normalized).digest('hex').slice(0, 20);
}
export function nativeBrowserBrokerConfigHash(config) {
    return createHash('sha256')
        .update(JSON.stringify(normalizeNativeBrowserBrokerConfig(config)))
        .digest('hex');
}
export function nativeBrowserBrokerEndpoint(profileDir) {
    const name = `google-surf-browser-v2-${profileHash(profileDir)}`;
    if (process.platform === 'win32')
        return `\\\\.\\pipe\\${name}`;
    if (process.platform === 'linux')
        return `\0${name}`;
    return resolve(tmpdir(), `${name}.sock`);
}
export function nativeBrowserBrokerDirectory(profileDir) {
    return resolve(`${profileDir}.broker-v2`);
}
export function nativeBrowserBrokerTokenPath(profileDir) {
    return resolve(nativeBrowserBrokerDirectory(profileDir), 'token');
}
