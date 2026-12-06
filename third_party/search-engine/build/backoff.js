const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function withBackoff(op, opts) {
    const { initialMs, maxAttempts, factor, isRetryable, onRetry } = opts;
    const sleep = opts.sleep ?? defaultSleep;
    let lastErr;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
            return await op();
        }
        catch (e) {
            lastErr = e;
            if (isRetryable && !isRetryable(e))
                throw e;
            if (attempt === maxAttempts - 1)
                throw e;
            const delayMs = initialMs * Math.pow(factor, attempt);
            onRetry?.(attempt + 1, delayMs, e);
            await sleep(delayMs);
        }
    }
    throw lastErr;
}
