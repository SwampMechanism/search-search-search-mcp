import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
// Long enough that a restart does not repay the captcha, short enough that the
// cheaper bare-playwright tier is retried once a day.
export const CASCADE_TTL_MS = 24 * 60 * 60_000;
export function cascadeStatePath(profileRoot) {
    return join(profileRoot, '.heal', 'cascade.json');
}
export function loadCascadeMode(file, fallback, now = Date.now()) {
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (parsed?.schema !== 1)
            return fallback;
        if (parsed.mode !== 'on' && parsed.mode !== 'off')
            return fallback;
        const at = Date.parse(parsed.updatedAt ?? '');
        if (!Number.isFinite(at) || now - at > CASCADE_TTL_MS)
            return fallback;
        return parsed.mode;
    }
    catch {
        return fallback;
    }
}
export function saveCascadeMode(file, mode, now = Date.now()) {
    const payload = { schema: 1, mode, updatedAt: new Date(now).toISOString() };
    const tmp = `${file}.tmp`;
    try {
        const dir = dirname(file);
        if (!existsSync(dir))
            mkdirSync(dir, { recursive: true });
        writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
        renameSync(tmp, file);
    }
    catch { }
}
