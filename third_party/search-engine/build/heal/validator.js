export function runGateA(blockCount, verifications) {
    if (blockCount < 5) {
        return { passed: false, blockCount, organicRatio: 0, meanConfidence: 0 };
    }
    const organic = verifications.filter((v) => v.signals.inOrganicRegion).length;
    const organicRatio = verifications.length > 0 ? organic / verifications.length : 0;
    const meanConfidence = verifications.length > 0
        ? verifications.reduce((s, v) => s + v.confidence, 0) / verifications.length
        : 0;
    return {
        passed: blockCount >= 5 && organicRatio >= 0.6 && meanConfidence >= 0.5,
        blockCount,
        organicRatio,
        meanConfidence,
    };
}
export function runGateB(candidate) {
    const sel = candidate.blockSelector;
    if (!sel || sel.length < 3) {
        return { passed: false, selector: sel, reason: 'selector too short or empty' };
    }
    if (/\#tads|\#tadsb|\[data-text-ad\]/i.test(sel)) {
        return { passed: false, selector: sel, reason: 'matches ad selectors' };
    }
    // Reject pure class-name fallbacks; class names rotate frequently.
    const hasStableAttr = /\[(data-ved|jscontroller|data-hveid)\]/.test(sel);
    if (!hasStableAttr && candidate.source === 'class-fallback') {
        return { passed: false, selector: sel, reason: 'class-only fallback (less stable)' };
    }
    return { passed: true, selector: sel, reason: 'stable attribute or acceptable fallback' };
}
export function runGateC(llm) {
    return {
        passed: llm.confidence !== 'low' && (llm.decision === 'approve_candidate' || llm.decision === 'propose_new'),
        llmConfidence: llm.confidence,
        decision: llm.decision,
    };
}
export function runTripleGate(blockCount, verifications, candidate, llm) {
    const gateA = runGateA(blockCount, verifications);
    const gateB = runGateB(candidate);
    const gateC = runGateC(llm);
    return {
        gateA,
        gateB,
        gateC,
        passed: gateA.passed && gateB.passed && gateC.passed,
    };
}
export function evaluateEmpirical(results) {
    const passed = results.filter((r) => r.passed).length;
    const total = results.length;
    let verdict;
    if (passed === total && total >= 3)
        verdict = 'apply';
    else if (passed >= 2)
        verdict = 'caution_flag';
    else
        verdict = 'escalate';
    return { queries: results, passedCount: passed, totalCount: total, verdict };
}
export function evaluateQuery(query, resultsCount, verifications, minResults = 3) {
    const geometricMean = verifications.length > 0
        ? verifications.reduce((s, v) => s + v.confidence, 0) / verifications.length
        : 0;
    if (resultsCount < minResults) {
        return {
            query, passed: false, resultsCount, geometricMean,
            reason: `results count ${resultsCount} < min ${minResults}`,
        };
    }
    if (geometricMean < 0.5) {
        return {
            query, passed: false, resultsCount, geometricMean,
            reason: `geometric mean ${geometricMean.toFixed(2)} < 0.5`,
        };
    }
    return { query, passed: true, resultsCount, geometricMean };
}
export function decideFix(candidate, tripleGate, empirical) {
    if (!tripleGate.passed) {
        return {
            shouldOpenPR: false,
            caution: false,
            selector: candidate.blockSelector,
            evidence: { tripleGate, empirical },
        };
    }
    if (empirical.verdict === 'escalate') {
        return {
            shouldOpenPR: false,
            caution: false,
            selector: candidate.blockSelector,
            evidence: { tripleGate, empirical },
        };
    }
    return {
        shouldOpenPR: true,
        caution: empirical.verdict === 'caution_flag',
        selector: candidate.blockSelector,
        evidence: { tripleGate, empirical },
    };
}
