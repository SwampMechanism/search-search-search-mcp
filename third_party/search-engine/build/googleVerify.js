import { createHash } from 'node:crypto';

// [google-verify] Google's new "Verifying your request" interstitial is a
// countdown, not a CAPTCHA. It shows a disabled Continue button for a random
// delay, then enables it; some responses also navigate on their own a few
// seconds later. The page is localized, but its inline counter script is not:
// button_id, spinner_id, delayMillis and autoContinueMillis identify it in every
// language. A zero autoContinueMillis means the enabled button must be clicked.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function parseGoogleVerificationScript(scripts) {
    const readString = (name) => {
        const match = scripts.match(new RegExp('var\\s+' + name + '\\s*=\\s*([\'"])([^\'"]*)\\1'));
        return match === null ? null : match[2];
    };
    const buttonId = readString('button_id');
    const spinnerId = readString('spinner_id');
    const redirectUrl = readString('redirectUrl');
    const eid = readString('eid');
    const challengeString = readString('challengeString');
    const delay = scripts.match(/var\s+delayMillis\s*=\s*(\d+)/);
    const autoContinue = scripts.match(/var\s+autoContinueMillis\s*=\s*(\d+)/);
    if (buttonId === null || spinnerId === null || redirectUrl === null || eid === null || challengeString === null || delay === null || autoContinue === null)
        return null;
    return {
        buttonId,
        spinnerId,
        redirectUrl,
        eid,
        challengeString,
        delayMs: Number(delay[1]),
        autoContinueMs: Number(autoContinue[1]),
    };
}

export function readGoogleVerificationInBrowser() {
    const scripts = [...document.scripts].map((script) => script.textContent || '').join('\n');
    const parsed = parseGoogleVerificationScript(scripts);
    if (parsed === null)
        return null;
    const { buttonId, spinnerId } = parsed;
    const button = document.getElementById(buttonId);
    if (button === null)
        return null;
    return {
        ...parsed,
        buttonEnabled: !button.hasAttribute('disabled'),
    };
}

// Script strings carry JS escapes such as the \x3d between "url" and the token
// in Google's redirectUrl. Decode them before handing the URL back to Chromium.
function decodeScriptString(value) {
    return value.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|.)/g, (_, escape) => {
        if (escape[0] === 'x' || escape[0] === 'u')
            return String.fromCharCode(parseInt(escape.slice(1), 16));
        return escape === 'n' ? '\n' : escape === 'r' ? '\r' : escape === 't' ? '\t' : escape;
    });
}

// Some countdown responses also require a proof of work. Google's inline script
// publishes the 1024-bit modulus, seed, low-64-bit target and SHA-256 digest;
// repeated squaring modulo the modulus finds the proof, usually in milliseconds.
export function solveGoogleChallenge(challengeString) {
    const parts = String(challengeString || '').split('.');
    if (parts.length !== 4 || !/^[0-9a-f]+$/.test(parts[0]) || !/^[0-9a-f]+$/.test(parts[1]) || !/^[0-9a-f]{1,16}$/.test(parts[2]) || !/^[0-9a-f]{64}$/.test(parts[3]))
        return null;
    const modulus = BigInt('0x' + parts[0]);
    const seed = BigInt('0x' + parts[1]);
    if (modulus <= 1n || seed <= 1n || seed >= modulus)
        return null;
    const target = BigInt('0x' + parts[2]);
    const mask = (1n << 64n) - 1n;
    const expected = Buffer.from(parts[3], 'hex');
    const startedAt = performance.now();
    let current = seed;
    for (let iteration = 0; iteration < 2_147_483_647; iteration++) {
        current = current * current % modulus;
        if ((current & mask) === target) {
            const hex = current.toString(16);
            const bytes = Buffer.from(hex.length % 2 ? '0' + hex : hex, 'hex');
            if (createHash('sha256').update(bytes).digest().equals(expected))
                return { proof: hex, iterations: iteration + 1, elapsedMs: Math.max(1, Math.round(performance.now() - startedAt)) };
        }
        if (current === 0n || current === 1n)
            return null;
    }
    return null;
}

export function verificationNavigationTarget(state, currentUrl, solved = null) {
    try {
        const relative = state.redirectUrl ? decodeScriptString(state.redirectUrl) : currentUrl;
        const target = new URL(relative, currentUrl);
        if (target.protocol !== 'http:' && target.protocol !== 'https:')
            return null;
        if (!state.redirectUrl) {
            // Same parameters Google's inline script adds when it resumes the SERP.
            if (state.eid)
                target.searchParams.set('sei', state.eid);
            target.searchParams.set('sg_hc', '1');
            target.searchParams.set('zx', String(Date.now()));
        }
        else if (state.challengeString && solved?.proof) {
            // The inline script appends these only after computing the proof.
            target.searchParams.set('pows', solved.proof);
            target.searchParams.set('powl', String(solved.elapsedMs));
        }
        return target.href;
    }
    catch {
        return null;
    }
}

async function clickContinue(page, buttonId) {
    return await page.evaluate((id) => {
        const button = document.getElementById(id);
        if (button === null || button.hasAttribute('disabled'))
            return false;
        button.click();
        return true;
    }, buttonId).catch(() => false);
}

/**
 * Clear Google's verification interstitial, wherever it appears: a SERP
 * navigation or an opaque /goto redirect. Wait until Continue is enabled, click
 * it, and click again if Google serves another interstitial for the same token.
 * Redirect tokens are normally handled earlier by resolveGoogleResult over HTTP.
 */
export async function continueGoogleVerification(page, options = {}) {
    // Observed delayMillis values range from ~1 s to ~30 s; allow headroom for
    // the click and navigation to commit before the caller's landing poll.
    const timeoutMs = Math.min(Math.max(Number(options.timeoutMs ?? 45_000) || 45_000, 1_000), 120_000);
    const pollMs = Math.max(Math.min(Number(options.pollMs ?? 150) || 150, 1_000), 25);
    const startedAt = Date.now();
    let info = null;
    let clicked = false;
    let clicks = 0;
    let lastClickAt = 0;
    let active = false;
    while (Date.now() - startedAt < timeoutMs) {
        const state = await page.evaluate(readGoogleVerificationInBrowser).catch(() => null);
        active = state !== null;
        if (!active)
            break;
        if (info === null)
            info = state;
        // A new interstitial served after an earlier click needs its own click.
        // Treat a still-enabled button as due again after one second as well:
        // location.replace can be challenged repeatedly for the same token.
        if (state.buttonEnabled && (!clicked || Date.now() - lastClickAt >= 1_000)) {
            clicked = await clickContinue(page, state.buttonId);
            if (clicked) {
                clicks++;
                lastClickAt = Date.now();
                info = { ...info, clickedAtMs: Date.now() - startedAt };
            }
        }
        await sleep(pollMs);
    }
    return {
        seen: info !== null,
        clicked,
        clicks,
        active,
        delayMs: info?.delayMs ?? null,
        autoContinueMs: info?.autoContinueMs ?? null,
        elapsedMs: info === null ? 0 : Date.now() - startedAt,
    };
}
