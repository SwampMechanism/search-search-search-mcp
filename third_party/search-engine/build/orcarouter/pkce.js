// OAuth 2.0 + PKCE against OrcaRouter.
//
// Flow A (loopback redirect) is the default: the connect command is a local
// process that can bind 127.0.0.1, so the code comes back on its own. Flow B
// (out-of-band) is offered for sessions with a browser but no reachable
// loopback listener. Both always send S256 — a user can pick "Show me a code"
// on the consent screen even in Flow A, so `plain` is never safe here.
//
// The exchanged value is a durable OrcaRouter API key, not an OAuth access
// token. There is no refresh grant: the key is reused until revoked.
import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { AUTH_PATHS, resolveEndpoints } from './endpoints.js';
import { randomUrlSafe, savePkceCredential } from './credentials.js';
const CALLBACK_PATH = '/cb';
const DEFAULT_SCOPE = 'api';
const EXCHANGE_TIMEOUT_MS = 30_000;
export class OrcaAuthError extends Error {
    code;
    status;
    constructor(code, message, status) {
        super(message);
        this.name = 'OrcaAuthError';
        this.code = code;
        this.status = status;
    }
}
function base64url(raw) {
    return raw.toString('base64url');
}
/** `base64url(sha256(verifier))`, unpadded. */
export function codeChallenge(verifier) {
    return base64url(createHash('sha256').update(verifier).digest());
}
/**
 * Build a fresh attempt. The verifier and state come from the cryptographic RNG
 * on every call — never a timestamp, a username, or a fixed salt.
 */
export function createPkceAttempt(endpoints, options) {
    const verifier = randomUrlSafe(32);
    const challenge = codeChallenge(verifier);
    const state = randomUrlSafe(16);
    const url = new URL(endpoints.authorizeUrl);
    url.searchParams.set('callback_url', options.callbackUrl);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('app_name', options.appName);
    url.searchParams.set('scope', options.scope ?? DEFAULT_SCOPE);
    if (options.loginHint)
        url.searchParams.set('login_hint', options.loginHint);
    if (options.workspaceHint)
        url.searchParams.set('workspace_hint', options.workspaceHint);
    if (options.prompt)
        url.searchParams.set('prompt', options.prompt);
    return { verifier, challenge, state, callbackUrl: options.callbackUrl, authorizeUrl: url.toString() };
}
/** Constant-time comparison that does not leak length through timing. */
export function safeEqual(a, b) {
    const left = createHash('sha256').update(a).digest();
    const right = createHash('sha256').update(b).digest();
    return timingSafeEqual(left, right);
}
/**
 * Exchange an auth code for a durable key. Form encoding is accepted by the
 * endpoint but JSON is what the flow documents, so JSON is what is sent.
 */
export async function exchangeCode(endpoints, code, verifier, fetchImpl = fetch) {
    let response;
    try {
        response = await fetchImpl(endpoints.keysUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
                code,
                code_verifier: verifier,
                code_challenge_method: 'S256',
            }),
            signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
        });
    }
    catch (error) {
        // Transport failures must never echo the verifier or the code.
        throw new OrcaAuthError('network_error', `OrcaRouter exchange unreachable: ${errorName(error)}`);
    }
    if (!response.ok) {
        const body = await safeText(response, verifier, code);
        if (response.status === 400) {
            throw new OrcaAuthError('challenge_method_rejected', `OrcaRouter rejected the PKCE method (400): ${body}`, 400);
        }
        if (response.status === 403) {
            throw new OrcaAuthError('code_rejected', `OrcaRouter rejected the authorization code (403) — it may be unknown, expired, or already used: ${body}`, 403);
        }
        if (response.status === 429) {
            throw new OrcaAuthError('rate_limited', 'OrcaRouter rate-limited this authorization (429). Ten PKCE keys per user per 24 hours; reuse the stored key instead of reconnecting.', 429);
        }
        throw new OrcaAuthError('exchange_failed', `OrcaRouter exchange failed (${response.status}): ${body}`, response.status);
    }
    const payload = (await response.json().catch(() => null));
    const key = typeof payload?.key === 'string' ? payload.key.trim() : '';
    if (!key)
        throw new OrcaAuthError('malformed_response', 'OrcaRouter exchange returned no key');
    return {
        key,
        // The response states what was granted, not what was requested.
        scope: typeof payload?.scope === 'string' ? payload.scope : '',
        userId: typeof payload?.user_id === 'string' ? payload.user_id : undefined,
    };
}
async function safeText(response, ...secrets) {
    let body = '';
    try {
        body = await response.text();
    }
    catch {
        return '';
    }
    let out = body;
    for (const secret of secrets) {
        if (secret)
            out = out.replaceAll(secret, '[redacted]');
    }
    return out.slice(0, 500);
}
function errorName(error) {
    if (error instanceof Error)
        return error.name === 'TimeoutError' ? 'timeout' : error.name;
    return 'unknown error';
}
/**
 * Persist the exchanged key. Called only after a successful, scope-checked
 * exchange: an earlier secret is never deleted before its replacement exists.
 */
export function persistConnectResult(result, requestedScope, env = process.env) {
    const granted = result.scope || requestedScope;
    savePkceCredential(result.key, granted, result.userId, env);
    return { ...result, scope: granted, scopeDowngraded: granted !== requestedScope };
}
/**
 * Flow A — bind loopback first so the port is known before the browser opens,
 * compare `state` before touching the code, then exchange and persist.
 */
export async function connectLoopback(options, endpoints = resolveEndpoints(options.env ?? process.env)) {
    const env = options.env ?? process.env;
    const scope = options.scope ?? DEFAULT_SCOPE;
    const timeoutMs = options.timeoutMs ?? 5 * 60_000;
    const { port, waitForCode, close } = await startCallbackListener();
    let attempt;
    try {
        attempt = createPkceAttempt(endpoints, {
            appName: options.appName,
            callbackUrl: `http://127.0.0.1:${port}${CALLBACK_PATH}`,
            scope,
            loginHint: options.loginHint,
        });
        options.onAuthorizeUrl(attempt.authorizeUrl);
        const callback = await withTimeout(waitForCode(), timeoutMs, close);
        // Compare state before doing anything else with the payload.
        if (callback.error) {
            throw new OrcaAuthError('access_denied', `OrcaRouter authorization was refused: ${callback.error}`);
        }
        if (!callback.state || !safeEqual(callback.state, attempt.state)) {
            throw new OrcaAuthError('state_mismatch', 'OrcaRouter callback state did not match; refusing the code');
        }
        if (!callback.code) {
            throw new OrcaAuthError('missing_code', 'OrcaRouter callback carried no authorization code');
        }
        const exchanged = await exchangeCode(endpoints, callback.code, attempt.verifier, options.fetchImpl ?? fetch);
        return persistConnectResult(exchanged, scope, env);
    }
    finally {
        close();
    }
}
async function withTimeout(promise, ms, onTimeout) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_resolve, reject) => {
                timer = setTimeout(() => {
                    onTimeout();
                    reject(new OrcaAuthError('timeout', `OrcaRouter authorization timed out after ${Math.round(ms / 1000)}s`));
                }, ms);
                timer.unref?.();
            }),
        ]);
    }
    finally {
        if (timer)
            clearTimeout(timer);
    }
}
async function startCallbackListener() {
    let settle;
    const codePromise = new Promise((resolve) => {
        settle = resolve;
    });
    const server = createServer((req, res) => {
        let url;
        try {
            const target = req.url ?? '/';
            if (!target.startsWith('/') || target.startsWith('//'))
                throw new Error('invalid request target');
            url = new URL(target, 'http://127.0.0.1');
            if (url.origin !== 'http://127.0.0.1')
                throw new Error('invalid request origin');
        }
        catch {
            res.writeHead(400).end();
            return;
        }
        if (url.pathname !== CALLBACK_PATH) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<p>Connected. You can close this tab.</p>');
        settle({
            code: url.searchParams.get('code') ?? undefined,
            state: url.searchParams.get('state') ?? undefined,
            error: url.searchParams.get('error') ?? undefined,
        });
    });
    const port = await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve(server.address().port));
    });
    return {
        port,
        waitForCode: () => codePromise,
        close: () => {
            try {
                server.close();
            }
            catch {
                // already closed
            }
        },
    };
}
/** Flow B — for a session with a browser but no reachable loopback listener. */
export async function connectOutOfBand(options, endpoints = resolveEndpoints(options.env ?? process.env)) {
    const env = options.env ?? process.env;
    const scope = options.scope ?? DEFAULT_SCOPE;
    const attempt = createPkceAttempt(endpoints, {
        // The literal three letters: the mode is asked for, not guessed at.
        callbackUrl: 'oob',
        appName: options.appName,
        scope,
        loginHint: options.loginHint,
    });
    options.onAuthorizeUrl(attempt.authorizeUrl);
    const code = (await options.readCode()).trim();
    if (!code)
        throw new OrcaAuthError('missing_code', 'no authorization code was entered');
    const exchanged = await exchangeCode(endpoints, code, attempt.verifier, options.fetchImpl ?? fetch);
    return persistConnectResult(exchanged, scope, env);
}
/** Discovery document URL for deployments that prefer to read the endpoints. */
export function discoveryUrl(endpoints) {
    return `${endpoints.authBase}${AUTH_PATHS.discovery}`;
}
