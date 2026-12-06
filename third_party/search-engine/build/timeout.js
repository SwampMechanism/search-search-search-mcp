// On timeout, optionally invoke cleanup() so the underlying long-running op
// cannot leak into the next request sharing the same ctx/page.
export async function withTimeout(p, ms, label, cleanup) {
    let timeoutId = null;
    let timedOut = false;
    const timeoutPromise = new Promise((_, reject) => {
        timeoutId = setTimeout(() => {
            timedOut = true;
            reject(new Error(`${label} timeout after ${ms}ms`));
        }, ms);
    });
    try {
        return await Promise.race([p, timeoutPromise]);
    }
    catch (e) {
        if (timedOut && cleanup)
            await cleanup().catch(() => { });
        throw e;
    }
    finally {
        if (timeoutId)
            clearTimeout(timeoutId);
    }
}
