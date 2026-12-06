// 3-tier cascade: stealth off → stealth on → tier3 (human or fail-fast).
// Stealth plugin is the fallback, not the default: its patterns are detectable.
export const DEFAULT_CASCADE_CONFIG = {
    tier1ToTier2Threshold: 1,
    tier2ToTier3Threshold: 1,
    maxIterations: 5,
};
export function createCascadeState(initialMode = 'off') {
    return {
        mode: initialMode,
        captchaCountInMode: 0,
        captchasByMode: { off: 0, on: 0 },
        totalCaptchas: 0,
        lastTransitionAt: null,
    };
}
export async function executeWithCascade(state, deps, config = DEFAULT_CASCADE_CONFIG) {
    let iterations = 0;
    while (iterations++ < config.maxIterations) {
        try {
            const result = (await deps.runWithMode(state.mode));
            state.captchaCountInMode = 0;
            return result;
        }
        catch (e) {
            if (!deps.isCaptchaError(e))
                throw e;
            state.captchaCountInMode++;
            state.captchasByMode[state.mode]++;
            state.totalCaptchas++;
            if (state.mode === 'off' && state.captchaCountInMode >= config.tier1ToTier2Threshold) {
                deps.onTransition?.('off', 'on', `tier1 threshold (${state.captchaCountInMode})`);
                state.mode = 'on';
                state.captchaCountInMode = 0;
                state.lastTransitionAt = Date.now();
                await deps.resetContext('on');
                continue;
            }
            if (state.mode === 'on') {
                if (state.captchaCountInMode < config.tier2ToTier3Threshold) {
                    deps.onTransition?.('on', 'on', `tier2 retry (${state.captchaCountInMode}/${config.tier2ToTier3Threshold})`);
                    await deps.resetContext('on');
                    continue;
                }
                deps.onTransition?.('on', 'tier3', `tier2 threshold (${state.captchaCountInMode})`);
                await deps.tier3Recovery();
                state.captchaCountInMode = 0;
                await deps.resetContext('on');
                continue;
            }
            throw e;
        }
    }
    throw new Error(`cascade: max iterations (${config.maxIterations}) exceeded`);
}
export function describeCascadeState(state) {
    return `mode=${state.mode} count=${state.captchaCountInMode} total=${state.totalCaptchas}`;
}
