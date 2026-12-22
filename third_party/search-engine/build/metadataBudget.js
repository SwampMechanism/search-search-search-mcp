// Context budgets for derived response metadata. Captures stay lossless: these
// helpers only shape what a summary returns, never what the snapshot stores.

/** Default cap for classified links shown in response_content=summary. */
export const SUMMARY_OUTBOUND_LINK_LIMIT = 6;

const LINK_TYPE_PRIORITY = Object.freeze({
    documentation: 9,
    specification: 9,
    paper: 9,
    repository: 8,
    repository_file: 8,
    release: 8,
    benchmark: 7,
    pull_request: 6,
    issue: 6,
    dataset: 6,
    repository_path: 5,
    discussion: 4,
    discussion_forum: 4,
    article: 3,
    video: 2,
    other: 1,
});

const STOPWORDS = new Set([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'into',
    'is', 'it', 'of', 'on', 'or', 'the', 'this', 'to', 'what', 'when', 'where', 'which',
    'who', 'why', 'with', 'vs', 'via',
    'в', 'во', 'для', 'до', 'и', 'или', 'как', 'на', 'но', 'о', 'об', 'от', 'по', 'при',
    'про', 'с', 'со', 'у', 'что', 'это', 'этой', 'этот',
]);

function queryTerms(value) {
    if (typeof value !== 'string')
        return [];
    const tokens = value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._+-]*/gu) ?? [];
    return [...new Set(tokens)].filter(token => token.length >= 2 && !STOPWORDS.has(token));
}

function decodedUrl(value) {
    try {
        return decodeURIComponent(value);
    }
    catch {
        return String(value ?? '');
    }
}

/**
 * Keep the most promising classified links for a compact response. Query
 * overlap comes first, then the usefulness of the link type, then extraction
 * order. Counts always describe the complete captured link set.
 */
export function boundSummaryLinks(row, query = '', maxLinks = SUMMARY_OUTBOUND_LINK_LIMIT) {
    const value = row && typeof row === 'object' ? row : {};
    const links = Array.isArray(value.outbound_links) ? value.outbound_links : [];
    const limit = Math.max(1, Math.floor(Number(maxLinks) || SUMMARY_OUTBOUND_LINK_LIMIT));
    if (links.length <= limit)
        return value;
    const terms = queryTerms(query);
    const ranked = links.map((link, index) => {
        const item = link && typeof link === 'object' ? link : {};
        const label = `${item.anchor ?? ''} ${decodedUrl(item.url)}`.normalize('NFKC').toLowerCase();
        const matches = terms.reduce((count, term) => count + (label.includes(term) ? 1 : 0), 0);
        const priority = LINK_TYPE_PRIORITY[item.type] ?? 0;
        return { link, index, score: matches * 32 + priority };
    });
    ranked.sort((left, right) => right.score - left.score || left.index - right.index);
    const selected = ranked.slice(0, limit).map(entry => entry.link);
    return {
        ...value,
        outbound_links: selected,
        outbound_links_omitted: links.length - selected.length,
    };
}

/**
 * A search summary replaces the provider snippet with extracted evidence. A
 * generic site-level meta description can be less informative than the snippet
 * Google selected for the query. Keep the original snippet for that case.
 */
export function preferSearchSnippet(query, originalSnippet, extractedText, quality) {
    if (quality !== 'meta_abstract')
        return false;
    const original = typeof originalSnippet === 'string' ? originalSnippet.trim() : '';
    if (!original)
        return false;
    const extracted = typeof extractedText === 'string' ? extractedText.trim() : '';
    if (!extracted)
        return true;
    const terms = queryTerms(query);
    if (!terms.length)
        return true;
    const lowerOriginal = original.toLowerCase();
    const lowerExtracted = extracted.toLowerCase();
    const originalMatches = terms.reduce((count, term) => count + (lowerOriginal.includes(term) ? 1 : 0), 0);
    const extractedMatches = terms.reduce((count, term) => count + (lowerExtracted.includes(term) ? 1 : 0), 0);
    // A site boilerplate must beat the provider snippet on query coverage to
    // replace it. Ties favor the snippet that Google already matched.
    return extractedMatches <= originalMatches;
}

function compactExtraction(value) {
    const extraction = value && typeof value === 'object' ? value : {};
    return {
        mode: extraction.mode,
        requested: extraction.requested,
        succeeded: extraction.succeeded,
        ...(Number(extraction.failed) > 0 ? { failed: extraction.failed } : {}),
        ...(Number(extraction.skipped) > 0 ? { skipped: extraction.skipped } : {}),
        // Progressive responses have parsed targets but extraction has not
        // started yet. Keep the distinction from a final zero-extract result.
        ...(extraction.pending === true ? { pending: true } : {}),
        ...(extraction.truncated === true ? { truncated: true } : {}),
        total_chars: extraction.total_chars,
        ...(Array.isArray(extraction.remaining_urls) && extraction.remaining_urls.length
            ? { remaining_urls: extraction.remaining_urls } : {}),
    };
}

function compactEvidence(value) {
    const evidence = value && typeof value === 'object' ? value : {};
    const { goal: _goal, answerability: _answerability, semantic_assessment: _assessment, questions, ...rest } = evidence;
    if (!Array.isArray(questions))
        return rest;
    return {
        ...rest,
        questions: questions.map((value, index) => {
            const question = value && typeof value === 'object' ? value : {};
            const {
                query_index: _index, status, source_count, extracted_count,
                lexical_matches: _matches, lexical_terms: _terms, next_step, ...details
            } = question;
            return {
                ...(questions.length > 1 ? { query_index: index } : {}),
                status,
                source_count,
                ...(Number(extracted_count) > 0 ? { extracted_count } : {}),
                ...details,
                ...(next_step ? { next_step } : {}),
            };
        }),
    };
}

/**
 * Keep the model-visible metadata that affects how evidence is used: cache
 * state, extraction failures/limits, omitted rows, research contracts and
 * evidence next steps. Provider wiring, ranking internals and constant flags
 * are diagnostics and remain in cached/provider data rather than every reply.
 */
export function compactSearchMeta(value) {
    const meta = value && typeof value === 'object' ? value : {};
    const compact = {};
    for (const [key, entry] of Object.entries(meta)) {
        if (['strategy', 'browser_engine', 'stealth_mode', 'reranker', 'response_format'].includes(key))
            continue;
        if (key === 'dropped' && entry === 0)
            continue;
        if (key === 'dropped_reasons' && Array.isArray(entry) && entry.length === 0)
            continue;
        if (key === 'response' && entry && typeof entry === 'object') {
            if (Number(entry.omitted_results) > 0)
                compact.omitted_results = entry.omitted_results;
            continue;
        }
        if (key === 'extraction' && entry && typeof entry === 'object' && typeof entry.mode === 'string') {
            compact.extraction = compactExtraction(entry);
            continue;
        }
        if (key === 'evidence' && entry && typeof entry === 'object') {
            compact.evidence = compactEvidence(entry);
            continue;
        }
        compact[key] = entry;
    }
    return compact;
}
