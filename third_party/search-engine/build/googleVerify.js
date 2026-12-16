// [google-verify] Google's new "Verifying your request" interstitial is a
// countdown, not a CAPTCHA. It shows a disabled Continue button for a random
// delay, then enables it; some responses also navigate on their own a few
// seconds later. The page is localized, but its inline counter script is not:
// button_id, spinner_id, delayMillis and autoContinueMillis identify it in every
// language. A zero autoContinueMillis means the enabled button must be clicked.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function readGoogleVerificationInBrowser() {
    const scripts = [...document.scripts].map((script) => script.textContent || '').join('\n');
    const readString = (name) => {
        const match = scripts.match(new RegExp('var\\s+' + name + '\\s*=\\s*([\'"])([^\'"]*)\\1'));
        return match === null ? null : match[2];
    };
    const buttonId = readString('button_id');
    const spinnerId = readString('spinner_id');
    const redirectUrl = readString('redirectUrl');
    const delay = scripts.match(/var\s+delayMillis\s*=\s*(\d+)/);
    const autoContinue = scripts.match(/var\s+autoContinueMillis\s*=\s*(\d+)/);
    if (buttonId === null || spinnerId === null || redirectUrl === null || delay === null || autoContinue === null)
        return null;
    const button = document.getElementById(buttonId);
    if (button === null)
        return null;
    return {
        buttonId,
        spinnerId,
        redirectUrl,
        delayMs: Number(delay[1]),
        autoContinueMs: Number(autoContinue[1]),
        buttonEnabled: !button.hasAttribute('disabled'),
    };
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
 * Wait out Google's verification interstitial, wherever it appears: a SERP
 * navigation or an opaque /goto redirect. Clicking the enabled Continue button
 * resumes at the earliest allowed moment; if the page navigates on its own the
 * marker disappears and the caller's normal landing poll takes over.
 */
export async function continueGoogleVerification(page, options = {}) {
    // Observed delayMillis values range from ~1 s to ~30 s; allow headroom for
    // the click and navigation to commit before the caller's landing poll.
    const timeoutMs = Math.min(Math.max(Number(options.timeoutMs ?? 45_000) || 45_000, 1_000), 120_000);
    const pollMs = Math.max(Math.min(Number(options.pollMs ?? 150) || 150, 1_000), 25);
    const startedAt = Date.now();
    let info = null;
    let clicked = false;
    let active = false;
    while (Date.now() - startedAt < timeoutMs) {
        const state = await page.evaluate(readGoogleVerificationInBrowser).catch(() => null);
        active = state !== null;
        if (!active)
            break;
        if (info === null)
            info = state;
        if (!clicked && state.buttonEnabled) {
            clicked = await clickContinue(page, state.buttonId);
            if (clicked)
                info = { ...info, clickedAtMs: Date.now() - startedAt };
        }
        await sleep(pollMs);
    }
    return {
        seen: info !== null,
        clicked,
        active,
        delayMs: info?.delayMs ?? null,
        autoContinueMs: info?.autoContinueMs ?? null,
        elapsedMs: info === null ? 0 : Date.now() - startedAt,
    };
}
