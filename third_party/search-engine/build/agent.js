import { loadConfig } from './config.js';
import { redactKey, resolveCredential } from './orcarouter/credentials.js';
import { resolveEndpoints } from './orcarouter/endpoints.js';
import { getCache } from './cache.js';
import { RateLimiter, RateLimitedError } from './limiter.js';
import { HumanlikeBehavior, generateBehaviorParams } from './humanlike.js';
import { search as legacySearch, CaptchaError, logDebug } from './search.js';
import { canonicalUrl } from './linkDiscovery.js';
import { boundSummaryLinks, compactSearchMeta, preferSearchSnippet } from './metadataBudget.js';
import { scholarSearch, ScholarRateLimitError, } from './scholar.js';
import { SearchApiClient, SearchApiConfigError, SearchApiError, } from './searchApi.js';
import { formatToolResponse, toErrorInfo } from './response.js';
import { enforceSearchSiteScope } from './searchScope.js';
import { runtimeIdentity } from './runtimeIdentity.js';
import { cleanCapturedText, evidenceBodiesFor, selectEvidence } from './evidence.js';
import { documentSourceRefs, readDocumentSourceMap } from './documentSourceMap.js';
import { selectDocumentEvidence } from './documentEvidence.js';
import { boundDocumentCatalog } from './documentCatalogBudget.js';
import { MAX_PARALLEL_RESPONSE_RESULTS, MAX_REMAINING_URLS, SEARCH_RESPONSE_TEXT_BUDGET, } from './responseLimits.js';
import { createCascadeState, executeWithCascade, } from './cascade.js';
import { loadCascadeMode, saveCascadeMode } from './cascadeStore.js';
import { getTelemetry } from './telemetry.js';
import { getStrategyHealing } from './strategyHealing.js';
import { STRATEGIES } from './parse.js';
import { VERSION } from './version.js';
import { MAX_RESEARCH_CAPTURE_CHARS, SUMMARY_RESPONSE_CHARS, parseSearchExtractLimit, } from './searchLimits.js';
export function readCachedExtraction(input, deps) {
    if (input.refresh && input.body_handle)
        return formatToolResponse(null, {
            code: 'INVALID_ARGUMENT', message: 'refresh cannot be combined with body_handle', retryable: false,
        });
    if (input.refresh)
        return undefined;
    const url = typeof input.url === 'string' ? input.url.trim() : '';
    if (!url && !input.body_handle)
        return formatToolResponse(null, {
            code: 'INVALID_ARGUMENT', message: 'extract requires url or body_handle', retryable: false,
        });
    const cache = evidenceBodiesFor(deps.config);
    // Without a URL the handle identifies one capture. If mode was omitted,
    // reuse the mode that produced that snapshot instead of forcing full text.
    const result = url
        ? cache.get(extractionUrlKey(url), input.mode ?? 'full', input.body_handle)
        : cache.getByHandle(input.body_handle, input.mode);
    if (result) {
        const needsDeeper = input.deep_read && (input.mode ?? 'full') === 'full' && result.truncated === true
            && String(result.content ?? '').length < MAX_RESEARCH_CAPTURE_CHARS;
        if (needsDeeper && input.body_handle)
            return formatToolResponse(null, {
                code: 'INVALID_ARGUMENT', message: 'body_handle points to a clipped snapshot; deep_read needs a new capture',
                retryable: false, user_action: 'Use the known URL with deep_read=true and refresh=true, without body_handle; do not repeat web search.',
            });
        if (!needsDeeper)
            return formatToolResponse({ ...result, meta: { ...asObject(result.meta), body_cache: 'hit' }, elapsed_ms: 0 });
        return undefined;
    }
    if (input.body_handle)
        return formatToolResponse(null, {
            code: 'INVALID_ARGUMENT',
            message: url
                ? 'body_handle expired, was evicted, or does not match this URL and mode'
                : 'body_handle expired, was evicted, or does not match the requested mode',
            retryable: false, user_action: 'Use the known URL without body_handle to capture a new snapshot; do not repeat the stale handle.',
        });
    return undefined;
}
function retainExtraction(url, result, mode, deps) {
    const captured_at = new Date().toISOString();
    const body_handle = !['blocked', 'consent_required'].includes(String(result.extraction_quality))
        ? evidenceBodiesFor(deps.config).put(extractionUrlKey(url), { ...result, captured_at }, mode)
        : undefined;
    return { ...result, captured_at, ...(body_handle ? {
            body_handle, body_expires_at: evidenceBodiesFor(deps.config).get(extractionUrlKey(url), mode, body_handle)?.body_expires_at,
        } : {}) };
}
export function retainSourceResponse(result, mode, deps) {
    if (result.isError || !result.structuredContent)
        return result;
    const retain = (value) => {
        const row = asObject(value);
        if (Array.isArray(row.results))
            return { ...row, results: row.results.map(retain) };
        if (typeof row.content !== 'string' || typeof row.url !== 'string' || !/^https?:\/\//i.test(row.url)
            || row.document_id || (row.source_family && row.source_family !== 'live'))
            return row;
        const content = cleanCapturedText(row.content);
        const cached = evidenceBodiesFor(deps.config).get(extractionUrlKey(row.url), mode, typeof row.body_handle === 'string' ? row.body_handle : undefined);
        if (cached && cleanCapturedText(String(cached.content)) === content)
            return { ...row,
                body_handle: cached.body_handle, body_expires_at: cached.body_expires_at };
        const { body_handle: _handle, body_expires_at: _expires, captured_at: _at, captured_hash: _hash, captured_length: _length, evidence_spans: _spans, evidence_ranges: _ranges, ...source } = row;
        return retainExtraction(row.url, { ...source, content }, mode, deps);
    };
    return formatToolResponse(retain(result.structuredContent));
}
export function initDeps(env = process.env) {
    const config = loadConfig(env);
    const cache = getCache(config.cacheRoot, config.cacheMaxEntries);
    // Without this, every process restart repays the captcha that taught us the mode.
    const cascade = createCascadeState(loadCascadeMode(config.cascadeStateFile, 'off'));
    const limiter = new RateLimiter(config.rateLimitPerMin, config.rateLimitWaitMs);
    const tel = getTelemetry(config.telemetryRoot, config.telemetryEnabled);
    const healing = getStrategyHealing(config.selfHealingFile, config.selfHealingEnabled, STRATEGIES.map((s) => s.id));
    healing.load().catch(() => { });
    return { config, cache, cascade, limiter, tel, healing };
}
function makeHumanlike(deps) {
    if (deps.config.humanlikeMode === 'off')
        return undefined;
    return new HumanlikeBehavior(generateBehaviorParams(), deps.config.humanlikeMode);
}
function tier3Recovery(deps, seedQuery) {
    return async () => {
        if (deps.config.cloudMode) {
            throw new CaptchaError('cloud-mode: tier-3 unavailable');
        }
        await deps.recoverHuman(seedQuery);
    };
}
async function executeSeqWithCascade(deps, op, seedQuery) {
    if (deps.config.searchProvider === 'fallback') {
        const ctx = await deps.acquireSeqCtx(deps.cascade.mode);
        return await op(ctx);
    }
    if (deps.config.cascadeDisabled) {
        const ctx = await deps.acquireSeqCtx(deps.config.useStealth ? 'on' : 'off');
        return await op(ctx);
    }
    return await executeWithCascade(deps.cascade, {
        runWithMode: async (mode) => {
            const ctx = await deps.acquireSeqCtx(mode);
            return await op(ctx);
        },
        resetContext: async () => { await deps.closeSeq(); },
        tier3Recovery: tier3Recovery(deps, seedQuery),
        isCaptchaError: (e) => e instanceof CaptchaError,
        onTransition: (from, to, reason) => {
            console.error(`[cascade] ${from} -> ${to}: ${reason}`);
            persistCascadeMode(deps, to);
        },
    });
}
function persistCascadeMode(deps, to) {
    if (to === 'tier3')
        return;
    saveCascadeMode(deps.config.cascadeStateFile, to);
}
async function executePoolWithCascade(deps, op, seedQuery) {
    if (deps.config.searchProvider === 'fallback') {
        const pool = await deps.acquirePool(deps.cascade.mode);
        return await op(pool);
    }
    if (deps.config.cascadeDisabled) {
        const initialMode = deps.config.useStealth ? 'on' : 'off';
        const pool = await deps.acquirePool(initialMode);
        return await op(pool);
    }
    return await executeWithCascade(deps.cascade, {
        runWithMode: async (mode) => {
            const pool = await deps.acquirePool(mode);
            return await op(pool);
        },
        resetContext: async () => {
            await Promise.all([
                deps.resetPool().catch(() => { }),
                deps.closeSeq().catch(() => { }),
            ]);
        },
        tier3Recovery: tier3Recovery(deps, seedQuery),
        isCaptchaError: (e) => e instanceof CaptchaError,
        onTransition: (from, to, reason) => {
            console.error(`[cascade pool] ${from} -> ${to}: ${reason}`);
            persistCascadeMode(deps, to);
        },
    });
}
export async function searchTool(input, deps, options = {}) {
    return enforceSearchSiteScope(await runSearchTool(input, deps, options));
}
async function runSearchTool(input, deps, options = {}) {
    const t0 = Date.now();
    const query = input.query.trim();
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
    // [serp-pages] how many SERP pages this call may walk; the agent decides per
    // query, the profile can lower/raise the default through SURF_SEARCH_PAGES.
    const pages = Math.min(5, Math.max(1, Number(input.pages ?? process.env.SURF_SEARCH_PAGES ?? 1) || 1));
    const mode = deps.config.searchProvider;
    if (!query) {
        return formatToolResponse(null, {
            code: 'INTERNAL', message: 'query required', retryable: false,
        });
    }
    const configError = providerConfigError(mode, deps);
    if (configError)
        return configError;
    const cacheKey = providerCacheKey(deps, query, limit, mode, pages);
    const cached = await deps.cache.get('search', cacheKey);
    if (cached) {
        deps.tel.record('cache.hit', { tool: 'search', namespace: 'search' }).catch(() => { });
        options.progress?.seed(0, Array.isArray(cached.results) ? cached.results : []);
        return formatToolResponse({ query, results: cached.results, elapsed_ms: Date.now() - t0 }, undefined, { ...cached.meta, provider: cached.meta.provider ?? 'browser', cache: 'hit' });
    }
    deps.tel.record('cache.miss', { tool: 'search', namespace: 'search' }).catch(() => { });
    if (mode === 'searchapi' || options.browserUnavailable) {
        try {
            return await runSearchApiGoogle(query, limit, cacheKey, deps, t0, options.browserUnavailable ? 'PROFILE_MISSING' : undefined);
        }
        catch (e) {
            recordToolError(deps, 'search', e);
            return searchApiErrorResponse(e) ?? handleError(e, deps);
        }
    }
    try {
        await deps.limiter.acquire();
        const limiterDone = Date.now();
        const outcome = deps.nativeBrowser
            ? await deps.nativeBrowser.search(query, limit, {
                locale: deps.config.locale,
                healing: deps.healing,
                pages,
                onProgress: options.progress ? (event) => options.progress.handle(event) : undefined,
            })
            : await executeSeqWithCascade(deps, async (ctx) => {
                const page = (await ctx.pages())[0] ?? (await ctx.newPage());
                const ctxDone = Date.now();
                const humanlike = makeHumanlike(deps);
                const result = await legacySearch(page, query, limit, {
                    locale: deps.config.locale,
                    healing: deps.healing,
                    humanlike,
                    pages,
                    progressQueryIndex: 0,
                    onProgress: options.progress ? (event) => options.progress.handle(event) : undefined,
                });
                await humanlike?.simulateBrowsing(page, []).catch(() => { });
                // [search-timing] Split the tool call into the limiter wait, browser
                // context acquisition (a cold session pays a launch here) and the
                // search body, so a slow search is attributable end to end.
                logDebug(`[search-timing] limiter=${limiterDone - t0}ms ctx=${ctxDone - limiterDone}ms body=${Date.now() - ctxDone}ms limit=${limit}`);
                return result;
            }, query);
        if (outcome.degraded_reasons?.length) {
            console.error(`[google-surf-mcp] parser degraded: ${outcome.degraded_reasons.join(', ')}`);
            deps.tel.record('parse.degraded', {
                tool: 'search',
                reasons: outcome.degraded_reasons,
                resultsLen: outcome.results.length,
            }).catch(() => { });
        }
        if (mode === 'fallback' && outcome.degraded_reasons?.length) {
            return await runSearchApiGoogle(query, limit, cacheKey, deps, t0, 'PARSER_STALE');
        }
        const meta = {
            strategy: deps.nativeBrowser ? 'native-chrome-v1' : 'legacy-v0.4',
            provider: 'browser',
            browser_engine: deps.nativeBrowser ? 'native' : 'playwright',
            ...(!deps.nativeBrowser ? { stealth_mode: deps.cascade.mode } : {}),
            dropped: outcome.dropped,
            dropped_reasons: outcome.dropped_reasons,
            ...(outcome.degraded_reasons?.length ? { degraded_reasons: outcome.degraded_reasons } : {}),
        };
        // [degraded-ttl] A set with unresolved redirect tokens goes stale fast and
        // is rebuilt cheaply, so it keeps a short TTL instead of the profile's.
        const degradedTtlMs = Array.isArray(outcome.degraded_reasons) && outcome.degraded_reasons.length > 0
            ? Math.min(deps.config.cacheTtlSearchMs, 300_000)
            : deps.config.cacheTtlSearchMs;
        // [empty-cache] An empty set is a symptom, not a result: keep it out of the
        // cache so the next request really asks Google again.
        if (outcome.results.length > 0)
            await deps.cache.set('search', cacheKey, { results: outcome.results, meta }, degradedTtlMs);
        deps.tel.record('search.outcome', {
            tool: 'search',
            resultsLen: outcome.results.length,
            droppedCount: outcome.dropped,
            elapsedMs: Date.now() - t0,
            stealthMode: deps.cascade.mode,
        }).catch(() => { });
        return formatToolResponse({ query, results: outcome.results, elapsed_ms: Date.now() - t0 }, undefined, { ...meta, cache: 'miss' });
    }
    catch (e) {
        recordToolError(deps, 'search', e);
        if (mode === 'fallback') {
            try {
                const reason = toErrorInfo(e, { cloudMode: deps.config.cloudMode }).code;
                return await runSearchApiGoogle(query, limit, cacheKey, deps, t0, reason);
            }
            catch (apiError) {
                recordToolError(deps, 'search', apiError);
                return searchApiErrorResponse(apiError) ?? handleError(apiError, deps);
            }
        }
        return rateLimitResponse(e) ?? handleError(e, deps);
    }
}
async function runSearchApiGoogle(query, limit, cacheKey, deps, t0, fallbackReason) {
    const results = await searchApi(deps).searchGoogle(query, limit, deps.config.locale);
    const meta = providerMeta('searchapi-google-v1', fallbackReason);
    await deps.cache.set('search', cacheKey, { results, meta }, deps.config.cacheTtlSearchMs);
    deps.tel.record('search.outcome', {
        tool: 'search',
        provider: 'searchapi',
        resultsLen: results.length,
        droppedCount: 0,
        elapsedMs: Date.now() - t0,
    }).catch(() => { });
    return formatToolResponse({ query, results, elapsed_ms: Date.now() - t0 }, undefined, { ...meta, cache: 'miss' });
}
function searchApi(deps) {
    return deps.searchApi ?? new SearchApiClient(deps.config.searchApiKey);
}
function providerConfigError(mode, deps) {
    if (mode === 'browser' || deps.searchApi || deps.config.searchApiKey)
        return null;
    return formatToolResponse(null, {
        code: 'API_KEY_MISSING',
        message: 'SEARCH_API is required for SearchApi provider modes.',
        retryable: false,
        user_action: 'Set SEARCH_API to a valid SearchApi API key.',
    });
}
function searchApiErrorResponse(e) {
    if (e instanceof SearchApiConfigError) {
        return formatToolResponse(null, {
            code: 'API_KEY_MISSING',
            message: e.message,
            retryable: false,
            user_action: 'Set SEARCH_API to a valid SearchApi API key.',
        });
    }
    if (!(e instanceof SearchApiError))
        return null;
    if (e.status === 429) {
        return formatToolResponse(null, {
            code: 'RATE_LIMITED',
            message: e.message,
            retryable: true,
            retry_after_ms: e.retryAfterMs ?? 60_000,
        });
    }
    return formatToolResponse(null, {
        code: 'SEARCH_API_ERROR',
        message: e.message,
        retryable: e.status === undefined || e.status >= 500,
        ...(e.status === 401 || e.status === 403
            ? { user_action: 'Check SEARCH_API and SearchApi account access.' }
            : {}),
    });
}
function providerCacheKey(deps, query, limit, mode, pages = 1) {
    const engine = deps.nativeBrowser ? 'native' : 'playwright';
    const scopedQuery = mode === 'browser' && engine === 'playwright'
        ? query
        : `${query}\nprovider:${mode}\nbrowser_engine:${engine}`;
    // A deeper walk returns a different set for the same query, so it must not
    // reuse the one-page cache entry.
    const scopedForPages = pages > 1 ? `${scopedQuery}\nserp_pages:${pages}` : scopedQuery;
    return deps.cache.searchKey(scopedForPages, deps.config.locale, limit);
}
function providerMeta(strategy, fallbackReason) {
    return {
        strategy,
        provider: 'searchapi',
        ...(fallbackReason ? { fallback_from: 'browser', fallback_reason: fallbackReason } : {}),
    };
}
export async function scholarSearchTool(input, deps, options = {}) {
    const t0 = Date.now();
    const query = input.query.trim();
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 10);
    const mode = deps.config.scholarProvider;
    if (!query) {
        return formatToolResponse(null, {
            code: 'INTERNAL', message: 'query required', retryable: false,
        });
    }
    const configError = providerConfigError(mode, deps);
    if (configError)
        return configError;
    const cacheKey = providerCacheKey(deps, query, limit, mode);
    const cached = await deps.cache.get('scholar', cacheKey);
    if (cached) {
        deps.tel.record('cache.hit', { tool: 'scholar_search', namespace: 'scholar' }).catch(() => { });
        return formatToolResponse({ query, results: cached.results, elapsed_ms: Date.now() - t0 }, undefined, { ...cached.meta, provider: cached.meta.provider ?? 'browser', cache: 'hit' });
    }
    deps.tel.record('cache.miss', { tool: 'scholar_search', namespace: 'scholar' }).catch(() => { });
    if (mode === 'searchapi' || options.browserUnavailable) {
        try {
            return await runSearchApiScholar(query, limit, cacheKey, deps, t0, options.browserUnavailable ? 'PROFILE_MISSING' : undefined);
        }
        catch (e) {
            recordToolError(deps, 'scholar_search', e);
            return searchApiErrorResponse(e) ?? handleError(e, deps);
        }
    }
    const cooldownKey = deps.cache.searchKey('__scholar_rate_limit__', deps.config.locale, 0);
    const cooldown = await deps.cache.get('scholar', cooldownKey);
    if (cooldown && cooldown.until > Date.now()) {
        if (mode === 'fallback') {
            try {
                return await runSearchApiScholar(query, limit, cacheKey, deps, t0, cooldown.reason ?? 'RATE_LIMITED');
            }
            catch (e) {
                recordToolError(deps, 'scholar_search', e);
                return searchApiErrorResponse(e) ?? handleError(e, deps);
            }
        }
        return rateLimitResponse(new ScholarRateLimitError(cooldown.until - Date.now()));
    }
    try {
        await deps.limiter.acquire();
        const stealthMode = deps.config.cascadeDisabled
            ? (deps.config.useStealth ? 'on' : 'off')
            : deps.cascade.mode;
        const results = deps.nativeBrowser
            ? await deps.nativeBrowser.scholar(query, limit, deps.config.locale)
            : await (async () => {
                const ctx = await deps.acquireSeqCtx(stealthMode);
                const page = (await ctx.pages())[0] ?? (await ctx.newPage());
                const humanlike = makeHumanlike(deps);
                const rows = await scholarSearch(page, query, limit, {
                    humanlike,
                    locale: deps.config.locale,
                });
                await humanlike?.simulateBrowsing(page, []).catch(() => { });
                return rows;
            })();
        const meta = {
            strategy: deps.nativeBrowser ? 'native-scholar-v1' : 'scholar-v1',
            provider: 'browser',
            browser_engine: deps.nativeBrowser ? 'native' : 'playwright',
            ...(!deps.nativeBrowser ? { stealth_mode: stealthMode } : {}),
        };
        // [scholar-empty-cache] A "no results" page is a symptom too, not a result.
        if (results.length > 0)
            await deps.cache.set('scholar', cacheKey, { results, meta }, deps.config.cacheTtlSearchMs);
        deps.tel.record('search.outcome', {
            tool: 'scholar_search',
            resultsLen: results.length,
            droppedCount: 0,
            elapsedMs: Date.now() - t0,
            stealthMode: deps.cascade.mode,
        }).catch(() => { });
        return formatToolResponse({ query, results, elapsed_ms: Date.now() - t0 }, undefined, { ...meta, cache: 'miss' });
    }
    catch (e) {
        // [scholar-captcha] Scholar answers /sorry too; run the same solver once
        // instead of parking the tool for the whole cooldown.
        if (e instanceof CaptchaError && !options.captchaRetried && !deps.config.cloudMode) {
            try {
                await deps.recoverHuman(query);
                return await scholarSearchTool(input, deps, { ...options, captchaRetried: true });
            }
            catch { /* fall through to the regular handling */ }
        }
        if (e instanceof ScholarRateLimitError || e instanceof CaptchaError) {
            const retryAfterMs = e instanceof ScholarRateLimitError ? e.retryAfterMs : 15 * 60_000;
            await deps.cache.set('scholar', cooldownKey, {
                until: Date.now() + retryAfterMs,
                reason: e instanceof CaptchaError ? 'CAPTCHA_RECOVER_FAIL' : 'RATE_LIMITED',
            }, retryAfterMs).catch(() => { });
        }
        recordToolError(deps, 'scholar_search', e);
        if (mode === 'fallback') {
            try {
                const reason = toErrorInfo(e, { cloudMode: deps.config.cloudMode }).code;
                return await runSearchApiScholar(query, limit, cacheKey, deps, t0, reason);
            }
            catch (apiError) {
                recordToolError(deps, 'scholar_search', apiError);
                return searchApiErrorResponse(apiError) ?? handleError(apiError, deps);
            }
        }
        return rateLimitResponse(e) ?? handleError(e, deps);
    }
}
async function runSearchApiScholar(query, limit, cacheKey, deps, t0, fallbackReason) {
    const results = await searchApi(deps).searchScholar(query, limit, deps.config.locale);
    const meta = providerMeta('searchapi-scholar-v1', fallbackReason);
    await deps.cache.set('scholar', cacheKey, { results, meta }, deps.config.cacheTtlSearchMs);
    deps.tel.record('search.outcome', {
        tool: 'scholar_search',
        provider: 'searchapi',
        resultsLen: results.length,
        droppedCount: 0,
        elapsedMs: Date.now() - t0,
    }).catch(() => { });
    return formatToolResponse({ query, results, elapsed_ms: Date.now() - t0 }, undefined, { ...meta, cache: 'miss' });
}
export async function searchParallelTool(input, deps, options = {}) {
    return enforceSearchSiteScope(await runSearchParallelTool(input, deps, options));
}
async function runSearchParallelTool(input, deps, options = {}) {
    const t0 = Date.now();
    const queries = input.queries.map(q => String(q).trim()).filter(Boolean);
    const limit = Math.min(Math.max(input.limit ?? 10, 1), 20);
    const pages = Math.min(5, Math.max(1, Number(input.pages ?? process.env.SURF_SEARCH_PAGES ?? 1) || 1));
    const mode = deps.config.searchProvider;
    if (queries.length === 0) {
        return formatToolResponse(null, {
            code: 'INTERNAL', message: 'queries required', retryable: false,
        });
    }
    if (queries.length > 12) {
        return formatToolResponse(null, {
            code: 'INTERNAL', message: 'queries must contain at most 12 items', retryable: false,
        });
    }
    const configError = providerConfigError(mode, deps);
    if (configError)
        return configError;
    // [per-query-cache] Parallel groups share the same raw search cache as
    // single search. Look every query up before touching the limiter or browser,
    // then fetch and persist only the misses under their own provider keys.
    const cacheKeys = queries.map(query => providerCacheKey(deps, query, limit, mode, pages));
    const cachedEntries = await Promise.all(cacheKeys.map(key => deps.cache.get('search', key)));
    const mergedRows = new Array(queries.length);
    const misses = [];
    let cacheHits = 0;
    for (let i = 0; i < queries.length; i++) {
        const entry = cachedEntries[i];
        if (entry && Array.isArray(entry.results) && entry.results.length > 0) {
            mergedRows[i] = cachedParallelRow(entry, queries[i]);
            cacheHits++;
        }
        else {
            misses.push(i);
        }
    }
    const cacheStats = { hits: cacheHits, misses: misses.length };
    const progress = options.progress;
    if (progress) {
        // Native and pooled workers number the uncached queries from zero;
        // map those local indexes back to the caller's original groups.
        progress.bindMisses(misses);
        for (const index of Array.from({ length: queries.length }, (_, i) => i)) {
            if (cachedEntries[index] && Array.isArray(cachedEntries[index].results) && cachedEntries[index].results.length > 0)
                progress.seed(index, cachedParallelRow(cachedEntries[index], queries[index]).results);
        }
    }
    if (cacheHits)
        deps.tel.record('cache.hit', { tool: 'search_parallel', namespace: 'search', hits: cacheHits }).catch(() => { });
    if (misses.length)
        deps.tel.record('cache.miss', { tool: 'search_parallel', namespace: 'search', misses: misses.length }).catch(() => { });
    const missedQueries = misses.map(index => queries[index]);
    const mergeMissRows = (rows) => {
        misses.forEach((queryIndex, rowIndex) => {
            mergedRows[queryIndex] = rows[rowIndex];
        });
        return mergedRows;
    };
    const persistMissRows = async (rows) => {
        for (let i = 0; i < rows.length; i++)
            await cacheParallelRow(cacheKeys[misses[i]], rows[i], deps);
    };
    if (mode === 'searchapi' || options.browserUnavailable || (mode === 'fallback' && deps.config.cloudMode)) {
        try {
            const fallbackReason = options.browserUnavailable
                ? 'PROFILE_MISSING'
                : mode === 'fallback' && deps.config.cloudMode ? 'CLOUD_MODE' : undefined;
            const missRows = missedQueries.length
                ? await runSearchApiParallel(missedQueries, limit, deps, fallbackReason) : [];
            await persistMissRows(missRows);
            const results = mergeMissRows(missRows);
            return parallelResponse(results, t0, deps, overallProvider(results, 'searchapi'), cacheStats);
        }
        catch (e) {
            recordToolError(deps, 'search_parallel', e);
            return searchApiErrorResponse(e) ?? handleError(e, deps);
        }
    }
    if (deps.config.cloudMode && misses.length) {
        return formatToolResponse(null, {
            code: 'INTERNAL',
            message: 'search_parallel disabled in cloud mode (worker pool incompatible). Use search instead.',
            retryable: false,
        });
    }
    try {
        for (let i = 0; i < missedQueries.length; i++)
            await deps.limiter.acquire();
        let missRows = missedQueries.length === 0 ? [] : deps.nativeBrowser
            ? await runNativeParallel(missedQueries, limit, deps, pages, progress)
            : await executePoolWithCascade(deps, async (pool) => {
                return await pool.runMany(missedQueries, limit, {
                    locale: deps.config.locale,
                    healing: deps.healing,
                    humanlike: makeHumanlike(deps),
                    pages,
                    onProgress: progress ? (event) => progress.handle(event) : undefined,
                });
            }, queries[0]);
        missRows = missRows.map((row) => ({ ...row, provider: 'browser' }));
        if (mode === 'fallback') {
            const fallbackRows = missRows.filter((row) => row.error || row.degraded_reasons?.length);
            if (fallbackRows.length) {
                const apiRows = (await Promise.all(fallbackRows.map((row) => runSearchApiParallel([row.query], limit, deps, row.degraded_reasons?.length ? 'PARSER_STALE' : 'BROWSER_ERROR')))).flat();
                const replacements = new Map(apiRows.map((row) => [row.query, row]));
                missRows = missRows.map((row) => {
                    const replacement = replacements.get(row.query);
                    return replacement && !replacement.error ? replacement : {
                        ...row, provider: 'browser',
                        ...(replacement?.error ? { degraded_reasons: [...(row.degraded_reasons ?? []), 'fallback_failed'] } : {}),
                    };
                });
            }
        }
        // Persist raw per-query results before cross-query dedupe adds
        // duplicate_of/evidence_ref markers to the returned rows.
        await persistMissRows(missRows);
        const results = mergeMissRows(missRows);
        return parallelResponse(results, t0, deps, overallProvider(results, 'browser'), cacheStats);
    }
    catch (e) {
        recordToolError(deps, 'search_parallel', e);
        if (mode === 'fallback') {
            try {
                const reason = toErrorInfo(e, { cloudMode: deps.config.cloudMode }).code;
                const missRows = missedQueries.length
                    ? await runSearchApiParallel(missedQueries, limit, deps, reason) : [];
                await persistMissRows(missRows);
                const results = mergeMissRows(missRows);
                return parallelResponse(results, t0, deps, overallProvider(results, 'searchapi'), cacheStats);
            }
            catch (apiError) {
                recordToolError(deps, 'search_parallel', apiError);
                return searchApiErrorResponse(apiError) ?? handleError(apiError, deps);
            }
        }
        return rateLimitResponse(e) ?? handleError(e, deps);
    }
}
function cachedParallelRow(entry, query) {
    const meta = asObject(entry.meta);
    return {
        query,
        results: entry.results,
        provider: typeof meta.provider === 'string' ? meta.provider : 'browser',
        ...(Number.isFinite(meta.dropped) ? { dropped: meta.dropped } : {}),
        ...(Array.isArray(meta.dropped_reasons) ? { dropped_reasons: meta.dropped_reasons } : {}),
        ...(Array.isArray(meta.degraded_reasons) ? { degraded_reasons: meta.degraded_reasons } : {}),
        ...(typeof meta.fallback_reason === 'string' ? { fallback_reason: meta.fallback_reason } : {}),
    };
}
function overallProvider(rows, fallback) {
    const providers = new Set(rows.map(row => row?.provider ?? fallback));
    return providers.size === 1 ? [...providers][0] : 'mixed';
}
async function cacheParallelRow(key, row, deps) {
    if (!row || row.error || !Array.isArray(row.results) || row.results.length === 0)
        return;
    const provider = row.provider ?? 'browser';
    const meta = provider === 'searchapi'
        ? providerMeta('searchapi-google-v1', row.fallback_reason)
        : {
            strategy: deps.nativeBrowser ? 'native-chrome-v1' : 'legacy-v0.4',
            provider: 'browser',
            browser_engine: deps.nativeBrowser ? 'native' : 'playwright',
            ...(!deps.nativeBrowser ? { stealth_mode: deps.cascade.mode } : {}),
            ...(Number.isFinite(row.dropped) ? { dropped: row.dropped } : {}),
            ...(Array.isArray(row.dropped_reasons) ? { dropped_reasons: row.dropped_reasons } : {}),
        };
    if (Array.isArray(row.degraded_reasons) && row.degraded_reasons.length)
        meta.degraded_reasons = row.degraded_reasons;
    const ttl = Array.isArray(row.degraded_reasons) && row.degraded_reasons.length > 0
        ? Math.min(deps.config.cacheTtlSearchMs, 300_000)
        : deps.config.cacheTtlSearchMs;
    await deps.cache.set('search', key, { results: row.results, meta }, ttl);
}
async function runNativeParallel(queries, limit, deps, pages = 1, progress) {
    const rows = await deps.nativeBrowser.searchMany(queries, limit, {
        locale: deps.config.locale,
        healing: deps.healing,
        pages,
        onProgress: progress ? (event) => progress.handle(event) : undefined,
    });
    return rows.map(({ query, outcome, error }) => outcome ? {
        query,
        results: outcome.results,
        dropped: outcome.dropped,
        dropped_reasons: outcome.dropped_reasons,
        degraded_reasons: outcome.degraded_reasons,
    } : { query, results: [], error });
}
async function runSearchApiParallel(queries, limit, deps, fallbackReason) {
    return await Promise.all(queries.map(async (query) => {
        try {
            return {
                query, results: await searchApi(deps).searchGoogle(query, limit, deps.config.locale),
                provider: 'searchapi',
                ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
            };
        }
        catch (error) {
            recordToolError(deps, 'search_parallel', error);
            return {
                query, results: [], provider: 'searchapi',
                error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
                ...(fallbackReason ? { fallback_reason: fallbackReason } : {}),
            };
        }
    }));
}
function parallelResponse(results, t0, deps, provider, cacheStats) {
    const elapsed = Date.now() - t0;
    // [cross-query-dedupe] The same page often ranks for several independent
    // queries. Mark the repeat instead of dropping it, so every group keeps the
    // original Google ordering and the model can see where sources overlap.
    const firstSeen = new Map();
    let duplicates = 0;
    for (const row of results) {
        for (const item of (row.results ?? [])) {
            const key = canonicalUrl(item.url);
            const first = firstSeen.get(key);
            if (first) {
                item.duplicate_of = first;
                duplicates++;
            }
            else {
                firstSeen.set(key, item.url);
            }
        }
    }
    for (const row of results) {
        deps.tel.record('search.outcome', {
            tool: 'search_parallel',
            provider: row.provider ?? provider,
            resultsLen: row.results.length,
            droppedCount: row.dropped ?? 0,
            elapsedMs: elapsed,
            stealthMode: deps.cascade.mode,
        }).catch(() => { });
    }
    const cache = !cacheStats || cacheStats.hits === 0 ? 'miss' : cacheStats.misses === 0 ? 'hit' : 'mixed';
    return formatToolResponse({ results, elapsed_ms: elapsed }, undefined, {
        provider,
        browser_engine: deps.nativeBrowser ? 'native' : 'playwright',
        ...(!deps.nativeBrowser ? { stealth_mode: deps.cascade.mode } : {}),
        cache,
        ...(cacheStats?.hits ? { cache_hits: cacheStats.hits, cache_misses: cacheStats.misses } : {}),
        ...(duplicates ? { duplicate_results: duplicates } : {}),
    });
}
export async function extractTool(input, deps) {
    const t0 = Date.now();
    const url = typeof input.url === 'string' ? input.url.trim() : '';
    const cached = readCachedExtraction(input, deps);
    if (cached)
        return cached;
    const mode = input.mode ?? 'full';
    const defaultMax = mode === 'abstract' ? 1_500 : deps.config.extractMaxChars;
    const responseMaxChars = Math.min(Math.max(input.max_chars ?? defaultMax, 200), 50_000);
    const maxChars = mode === 'metadata' ? 6_000 : mode === 'full'
        ? deps.config.researchEnabled || input.deep_read ? MAX_RESEARCH_CAPTURE_CHARS : 50_000
        : responseMaxChars;
    if (!url) {
        return formatToolResponse(null, {
            code: 'INTERNAL', message: 'url required', retryable: false,
        });
    }
    try {
        const initialMode = deps.cascade.mode;
        const result = deps.readSource
            ? await deps.readSource(url, maxChars, mode)
            : await (await deps.acquirePool(initialMode)).extractOne(url, maxChars, mode);
        const failed = !!result.error && !result.content;
        if (failed) {
            deps.tel.record('tool.error', {
                tool: 'extract',
                errorCode: 'EXTRACT_FAILED',
                retryable: true,
            }).catch(() => { });
            const failedResponse = formatToolResponse(null, {
                code: 'EXTRACT_FAILED',
                message: typeof result.error === 'string' ? result.error : 'unknown extract failure',
                retryable: true,
                retry_after_ms: 1000,
            });
            return { ...failedResponse, structuredContent: { ...failedResponse.structuredContent,
                    url, extraction_quality: result.extraction_quality, quality_reason: result.quality_reason,
                } };
        }
        return formatToolResponse({ ...retainExtraction(url, result, mode, deps), elapsed_ms: Date.now() - t0 });
    }
    catch (e) {
        recordToolError(deps, 'extract', e);
        return handleError(e, deps);
    }
}
function asObject(value) {
    return value && typeof value === 'object' ? value : {};
}
function extractionError(result) {
    const error = result.structuredContent?.error;
    if (typeof error === 'string')
        return error;
    const message = asObject(error).message;
    return typeof message === 'string' ? message : result.isError ? 'extraction failed' : undefined;
}
function extractionPatch(result) {
    const error = extractionError(result);
    if (error)
        return { extract_error: error, extraction_quality: result.structuredContent?.extraction_quality,
            quality_reason: result.structuredContent?.quality_reason };
    const data = asObject(result.structuredContent);
    return Object.fromEntries([
        'content', 'excerpt', 'length', 'source_length', 'truncated', 'is_pdf', 'page_count', 'extraction_quality',
        'authors', 'publication', 'published_at', 'year', 'doi', 'description',
        'keywords', 'canonical_url', 'language', 'subject', 'creator', 'producer',
        'created_at', 'modified_at',
        'quality_reason', 'content_format', 'is_image', 'image_width', 'image_height', 'extraction_method', 'extraction_provenance', 'document_format', 'source_map',
        'body_handle', 'body_expires_at', 'captured_at',
        'outbound_links', 'outbound_link_counts',
    ].flatMap((key) => data[key] === undefined ? [] : [[key, data[key]]]));
}
function extractionUrlKey(url) {
    try {
        const parsed = new URL(url);
        parsed.hash = '';
        return parsed.toString();
    }
    catch {
        return url;
    }
}
function selectUniqueUrls(rows, limit) {
    const urls = [];
    const seen = new Set();
    for (const row of rows) {
        if (typeof row.url !== 'string')
            continue;
        const key = extractionUrlKey(row.url);
        if (seen.has(key))
            continue;
        seen.add(key);
        urls.push(row.url);
    }
    return { selected: urls.slice(0, limit), remaining: urls.slice(limit) };
}
async function extractUrls(urls, requested, remaining, mode, maxChars, deps) {
    const patches = new Map();
    if (urls.length) {
        try {
            const pool = deps.readSource ? undefined : await deps.acquirePool(deps.cascade.mode);
            await Promise.all(urls.map(async (url) => {
                try {
                    const snapshot = evidenceBodiesFor(deps.config).get(extractionUrlKey(url), mode);
                    const cached = snapshot?.truncated === true && String(snapshot.content ?? '').length < maxChars ? undefined : snapshot;
                    const result = cached ?? (deps.readSource
                        ? await deps.readSource(url, maxChars, mode) : await pool.extractOne(url, maxChars, mode));
                    patches.set(extractionUrlKey(url), result.error && !result.content
                        ? { extract_error: result.error, extraction_quality: result.extraction_quality, quality_reason: result.quality_reason }
                        : extractionPatch(formatToolResponse(cached ?? retainExtraction(url, result, mode, deps))));
                }
                catch (error) {
                    patches.set(extractionUrlKey(url), {
                        extract_error: error instanceof Error ? error.message : String(error),
                    });
                }
            }));
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            for (const url of urls)
                patches.set(extractionUrlKey(url), { extract_error: message });
        }
    }
    const failed = [...patches.values()].filter((patch) => 'extract_error' in patch).length;
    const totalChars = [...patches.values()].reduce((total, patch) => (total + (typeof patch.content === 'string' ? patch.content.length : 0)), 0);
    const contentTruncated = [...patches.values()].some((patch) => patch.truncated === true);
    return {
        patches,
        summary: {
            mode,
            requested,
            applied: urls.length,
            succeeded: urls.length - failed,
            failed,
            skipped: remaining.length,
            truncated: remaining.length > 0 || contentTruncated,
            total_chars: totalChars,
            remaining_urls: remaining,
        },
    };
}
function withExtraction(result, results, summary, elapsedMs) {
    const data = asObject(result.structuredContent);
    const meta = asObject(data.meta);
    return formatToolResponse({
        ...data,
        results,
        elapsed_ms: elapsedMs,
        meta: { ...meta, extraction: summary },
    });
}
function extractionSettings(input, deps, scope) {
    const mode = input.extract_mode ?? 'none';
    const limit = parseSearchExtractLimit(input.extract_limit, scope, mode);
    const defaultMax = mode === 'abstract' ? 1_500 : deps.config.extractMaxChars;
    const responseMaxChars = Math.min(Math.max(input.max_chars ?? defaultMax, 200), 50_000);
    const extractMaxChars = mode === 'full'
        ? deps.config.researchEnabled || input.deep_read ? MAX_RESEARCH_CAPTURE_CHARS : 50_000
        : responseMaxChars;
    return { mode, limit, extractMaxChars };
}
function mergeExtractionPatch(row, patch) {
    const original = typeof row.description === 'string' ? row.description : '';
    const merged = { ...row, ...patch };
    // Keep the query-selected Google snippet privately through shaping so a
    // generic extracted meta description can be compared with it. Shapers
    // remove this field from the returned row.
    if (patch.extraction_quality === 'meta_abstract' && original.trim() && typeof row.search_snippet !== 'string')
        merged.search_snippet = original;
    return merged;
}
export async function applySearchExtraction(result, input, deps) {
    const settings = extractionSettings(input, deps, 'search');
    if (settings.mode === 'none' || result.isError || !result.structuredContent)
        return result;
    const started = Date.now();
    const rows = Array.isArray(result.structuredContent.results)
        ? result.structuredContent.results.map((row) => asObject(row))
        : [];
    const urls = selectUniqueUrls(rows, settings.limit);
    const extracted = await extractUrls(urls.selected, settings.limit, urls.remaining, settings.mode, settings.extractMaxChars, deps);
    const results = rows.map((row) => typeof row.url === 'string'
        && extracted.patches.has(extractionUrlKey(row.url))
        ? mergeExtractionPatch(row, extracted.patches.get(extractionUrlKey(row.url)))
        : row);
    const elapsed = Number(result.structuredContent.elapsed_ms ?? 0) + Date.now() - started;
    return withExtraction(result, results, extracted.summary, elapsed);
}
export async function applyParallelSearchExtraction(result, input, deps) {
    const settings = extractionSettings(input, deps, 'parallel');
    if (settings.mode === 'none' || result.isError || !result.structuredContent)
        return result;
    const started = Date.now();
    const groups = Array.isArray(result.structuredContent.results)
        ? result.structuredContent.results.map((group) => {
            const data = asObject(group);
            return {
                ...data,
                results: Array.isArray(data.results) ? data.results.map((row) => asObject(row)) : [],
            };
        })
        : [];
    const candidates = [];
    const maxRank = Math.max(0, ...groups.map((group) => group.results.length));
    for (let rank = 0; rank < maxRank; rank++) {
        for (const group of groups) {
            if (group.results[rank])
                candidates.push(group.results[rank]);
        }
    }
    const urls = selectUniqueUrls(candidates, settings.limit);
    const extracted = await extractUrls(urls.selected, settings.limit, urls.remaining, settings.mode, settings.extractMaxChars, deps);
    const results = groups.map((group) => ({
        ...group,
        results: group.results.map((row) => typeof row.url === 'string'
            && extracted.patches.has(extractionUrlKey(row.url))
            ? mergeExtractionPatch(row, extracted.patches.get(extractionUrlKey(row.url)))
            : row),
    }));
    const elapsed = Number(result.structuredContent.elapsed_ms ?? 0) + Date.now() - started;
    return withExtraction(result, results, extracted.summary, elapsed);
}
function shapeRowContent(row, maxChars, query = '', excluded = [], mode = 'balanced') {
    const { document_catalog: catalog, search_snippet: _searchSnippet, ...source } = row;
    const bounded = catalog ? boundDocumentCatalog(catalog, maxChars) : undefined;
    const catalogTruncated = Boolean(catalog && (!bounded || bounded.details_truncated));
    const catalogFields = bounded ? { document_catalog: bounded } : {};
    if (typeof row.content !== 'string') {
        const { source_map: _map, ...metadata } = source;
        const truncated = Boolean(row.truncated || catalogTruncated);
        return { row: { ...metadata, ...catalogFields,
                ...(truncated ? { truncated: true } : {}) }, truncated };
    }
    const raw = cleanCapturedText(row.content);
    const bodyBudget = Math.max(0, maxChars - (bounded ? JSON.stringify(bounded).length : 0));
    const referenceBudget = readDocumentSourceMap(row.source_map, raw) ? Math.min(300, Math.floor(bodyBudget / 5)) : 0;
    const textBudget = bodyBudget - referenceBudget;
    const selected = query || excluded.length || mode === 'compact'
        ? selectDocumentEvidence(raw, query, textBudget, excluded, mode, row.source_map)
        : { ...selectEvidence(raw, '', 0), text: raw.slice(0, textBudget),
            spans: raw ? [{ start: 0, end: Math.min(raw.length, textBudget) }] : [],
            truncated: raw.length > textBudget };
    const { excerpt: _excerpt, evidence_ranges: _ranges, source_map: map, source_refs: _refs, ...metadata } = source;
    const refs = referenceBudget ? documentSourceRefs(map, raw, selected.spans, referenceBudget) : undefined;
    return {
        row: { ...metadata, ...catalogFields, content: selected.text, length: selected.text.length,
            captured_hash: selected.captured_hash, captured_length: selected.captured_length,
            evidence_spans: selected.spans,
            ...(refs ? { source_refs: refs } : {}),
            ...(selected.truncated || row.truncated || catalogTruncated ? { truncated: true } : {}),
            ...(excluded.length && !selected.text ? { no_additional_passages: true } : {}),
        },
        truncated: Boolean(selected.truncated || row.truncated || catalogTruncated),
    };
}
function shapeSearchResultRow(value, contentMaxChars, rowTextBudget, query, responseContent, evidenceMode) {
    const original = asObject(value);
    const row = responseContent === 'summary' ? boundSummaryLinks(original, query) : original;
    const { document_catalog: _catalog, search_snippet: _searchSnippet, ...metadataSource } = row;
    const visibleRow = responseContent === 'summary' ? metadataSource : row;
    const description = typeof row.description === 'string' ? row.description : '';
    const content = typeof row.content === 'string' ? row.content : '';
    if (responseContent === 'summary') {
        let raw = cleanCapturedText(content || description);
        let summarySource;
        if (preferSearchSnippet(query, row.search_snippet, raw, row.extraction_quality)) {
            raw = cleanCapturedText(row.search_snippet);
            summarySource = 'search_snippet';
        }
        const referenceBudget = readDocumentSourceMap(row.source_map, raw)
            ? Math.min(300, Math.floor(rowTextBudget / 4)) : 0;
        const selected = selectDocumentEvidence(raw, query, Math.min(contentMaxChars, rowTextBudget) - referenceBudget, [], evidenceMode, row.source_map);
        const { content: _content, excerpt: _excerpt, captured_at: _at, body_expires_at: _expires,
            captured_hash: _hash, captured_length: _capturedLength, evidence_spans: _spans,
            evidence_ranges: _ranges, source_map: map, source_refs: _refs, ...metadata } = visibleRow;
        // Summary rows already identify reusable captures by body_handle and
        // verbatim source URLs. Hashes, byte ranges and equal canonical URLs are
        // verification/debugging metadata; explicit full responses keep them.
        delete metadata.captured_hash;
        delete metadata.captured_length;
        delete metadata.evidence_ranges;
        if (metadata.canonical_url === metadata.url)
            delete metadata.canonical_url;
        const refs = referenceBudget ? documentSourceRefs(map, raw, selected.spans, referenceBudget) : undefined;
        if (metadata.length === selected.captured_length)
            delete metadata.length;
        if (metadata.source_length === selected.captured_length)
            delete metadata.source_length;
        return { row: { ...metadata, title: String(row.title ?? '').slice(0, 300), url: String(row.url ?? '').slice(0, 2048),
                description: selected.text,
                ...(summarySource ? { summary_source: summarySource } : {}),
                ...(refs ? { source_refs: refs } : {}),
                ...(selected.truncated || row.truncated ? { truncated: true } : {}),
            }, truncated: selected.truncated };
    }
    const descriptionLimit = content
        ? Math.min(240, Math.max(80, Math.floor(rowTextBudget / 4)))
        : rowTextBudget;
    const nextDescription = description.slice(0, descriptionLimit);
    const contentLimit = Math.min(contentMaxChars, Math.max(0, rowTextBudget - nextDescription.length));
    const shaped = shapeRowContent(row, contentLimit, query, [], evidenceMode);
    const nextContent = typeof shaped.row.content === 'string' ? shaped.row.content : '';
    const truncated = nextDescription.length < description.length || shaped.truncated;
    return {
        row: {
            ...shaped.row,
            title: typeof row.title === 'string' ? row.title.slice(0, 300) : row.title,
            url: typeof row.url === 'string' ? row.url.slice(0, 2_048) : row.url,
            description: nextDescription,
            ...(content ? { content: nextContent } : {}),
            ...(truncated ? { truncated: true } : {}),
        },
        truncated,
    };
}
function boundedParallelGroups(groups) {
    const originalCount = groups.reduce((count, group) => count + (Array.isArray(group.results) ? group.results.length : 0), 0);
    const base = groups.length ? Math.floor(MAX_PARALLEL_RESPONSE_RESULTS / groups.length) : 0;
    let extras = groups.length ? MAX_PARALLEL_RESPONSE_RESULTS % groups.length : 0;
    const bounded = groups.map((group) => {
        const rows = Array.isArray(group.results) ? group.results : [];
        const quota = Math.max(1, base + (extras-- > 0 ? 1 : 0));
        return { ...group, results: rows.slice(0, quota) };
    });
    const returnedCount = bounded.reduce((count, group) => count + (Array.isArray(group.results) ? group.results.length : 0), 0);
    return { groups: bounded, originalCount, returnedCount };
}
export function shapeExtractionResponse(result, input, defaultResponse) {
    if (result.isError || !result.structuredContent)
        return result;
    const responseContent = input.response_content ?? defaultResponse;
    const evidenceMode = input.evidence_mode ?? 'balanced';
    const fullMax = Math.min(Math.max(input.max_chars ?? 50_000, 200), 50_000);
    const responseMax = responseContent === 'summary' ? SUMMARY_RESPONSE_CHARS : fullMax;
    let responseTruncated = false;
    const excluded = [...input.exclude_spans ?? [], ...(input.exclude_ranges ?? []).map(([start, end]) => ({ start, end }))];
    const shape = (row) => {
        const source = asObject(row);
        const shaped = shapeRowContent(
            responseContent === 'summary' ? boundSummaryLinks(source, input.query ?? '') : source,
            responseMax, input.query, excluded, evidenceMode);
        responseTruncated ||= shaped.truncated;
        return shaped.row;
    };
    const data = result.structuredContent;
    let shapedData;
    if (Array.isArray(data.results)) {
        const parallel = data.results.some((entry) => Array.isArray(asObject(entry).results));
        const sourceGroups = parallel
            ? boundedParallelGroups(data.results.map(asObject))
            : undefined;
        const resultCount = parallel
            ? sourceGroups.returnedCount
            : data.results.length;
        const originalCount = parallel
            ? sourceGroups.originalCount
            : data.results.length;
        const rowTextBudget = Math.max(200, Math.floor(SEARCH_RESPONSE_TEXT_BUDGET / Math.max(resultCount, 1)));
        const seen = new Map();
        let duplicateChars = 0;
        const shapeResult = (row, query) => {
            const shaped = shapeSearchResultRow(row, responseMax, rowTextBudget, query, responseContent, evidenceMode);
            responseTruncated ||= shaped.truncated;
            if (responseContent === 'summary') {
                const key = `${shaped.row.url}\0${shaped.row.captured_hash}\0${shaped.row.description}`;
                const reference = seen.get(key), text = String(shaped.row.description ?? '');
                if (reference) {
                    duplicateChars += text.length;
                    const { evidence_ranges: _ranges, ...metadata } = shaped.row;
                    return { ...metadata, description: '', evidence_ref: reference };
                }
                seen.set(key, String(shaped.row.url));
            }
            return shaped.row;
        };
        shapedData = {
            ...data,
            results: parallel
                ? sourceGroups.groups.map((group) => {
                    const value = asObject(group);
                    return {
                        ...value,
                        results: Array.isArray(value.results) ? value.results.map((row) => shapeResult(row, [input.research_goal, value.query].filter(Boolean).join('\n'))) : [],
                    };
                })
                : data.results.map((row) => shapeResult(row, input.query ?? String(data.query ?? ''))),
            meta: {
                ...asObject(data.meta),
                response_format: responseContent === 'summary' ? 'ranked_summaries' : 'ranked_passages',
                response: {
                    format: 'bounded_ranked_results',
                    returned_results: resultCount,
                    omitted_results: originalCount - resultCount,
                    text_budget_chars: SEARCH_RESPONSE_TEXT_BUDGET,
                    response_content: responseContent,
                    selector: 'query_passages_v1',
                    evidence_mode: evidenceMode,
                    range_unit: 'utf16',
                    ...(duplicateChars ? { omitted_duplicate_chars: duplicateChars } : {}),
                },
            },
        };
    }
    else {
        shapedData = shape(data);
        if (input.evidence_mode)
            shapedData.meta = { ...asObject(shapedData.meta), evidence_mode: evidenceMode };
    }
    const meta = asObject(shapedData.meta);
    const extraction = asObject(meta.extraction);
    return formatToolResponse({
        ...shapedData,
        meta: compactSearchMeta({
            ...meta,
            ...(Object.keys(extraction).length ? {
                extraction: {
                    ...extraction,
                    ...(Array.isArray(extraction.remaining_urls) ? {
                        remaining_url_count: extraction.remaining_urls.length,
                        remaining_urls: extraction.remaining_urls.slice(0, MAX_REMAINING_URLS),
                    } : {}),
                    response_content: responseContent,
                    truncated: extraction.truncated === true || responseTruncated,
                },
            } : {}),
        }),
    });
}
export function shapeScholarResponse(result) {
    if (result.isError || !result.structuredContent || !Array.isArray(result.structuredContent.results)) {
        return result;
    }
    const rows = result.structuredContent.results.slice(0, 10).map((value) => {
        const row = asObject(value);
        return {
            ...row,
            title: String(row.title ?? '').slice(0, 300),
            url: typeof row.url === 'string' ? row.url.slice(0, 2_048) : row.url,
            authors: typeof row.authors === 'string' ? row.authors.slice(0, 500) : row.authors,
            publication: typeof row.publication === 'string' ? row.publication.slice(0, 500) : row.publication,
            snippet: String(row.snippet ?? '').slice(0, 700),
            metadata: String(row.metadata ?? '').slice(0, 400),
        };
    });
    const meta = asObject(result.structuredContent.meta);
    return formatToolResponse({
        ...result.structuredContent,
        results: rows,
        meta: {
            ...meta,
            response: {
                format: 'bounded_ranked_results',
                returned_results: rows.length,
                omitted_results: result.structuredContent.results.length - rows.length,
            },
        },
    });
}
export async function healthTool(deps) {
    const cacheStats = {
        search: await deps.cache.size('search'),
        scholar: await deps.cache.size('scholar'),
        extract: await deps.cache.size('extract'),
    };
    return formatToolResponse({
        version: VERSION,
        runtime_identity: runtimeIdentity(),
        cascade: {
            mode: deps.cascade.mode,
            captchaCountInMode: deps.cascade.captchaCountInMode,
            captchasByMode: deps.cascade.captchasByMode,
            totalCaptchas: deps.cascade.totalCaptchas,
            lastTransitionAt: deps.cascade.lastTransitionAt,
            disabled: deps.config.cascadeDisabled,
        },
        rateLimiter: {
            perMin: deps.config.rateLimitPerMin,
            waitMs: deps.config.rateLimitWaitMs,
            recentCount: deps.limiter.recentCount,
            queueSize: deps.limiter.queueSize,
        },
        cache: cacheStats,
        evidence_cache: evidenceBodiesFor(deps.config).stats(),
        extraction_reader: deps.getReaderHealth?.() ?? {},
        pool: deps.getPoolHealth(),
        telemetry: {
            enabled: deps.config.telemetryEnabled,
            ...(deps.config.telemetryEnabled ? await deps.tel.size() : { files: 0, events: 0 }),
        },
        selfHealing: {
            enabled: deps.config.selfHealingEnabled,
            order: deps.healing.getOrderedStrategyIds(STRATEGIES.map((s) => s.id)),
            stats: deps.healing.getStats(),
            baselineResults: deps.healing.baselineResults() ?? null,
        },
        config: {
            cloudMode: deps.config.cloudMode,
            humanlikeMode: deps.config.humanlikeMode,
            searchProvider: deps.config.searchProvider,
            scholarProvider: deps.config.scholarProvider,
            browserEngine: deps.config.browserEngine,
            effectiveBrowserEngine: deps.nativeBrowser ? 'native' : 'playwright',
            searchApiConfigured: Boolean(deps.config.searchApiKey),
            researchEnabled: deps.config.researchEnabled,
            researchRetrievalMode: deps.config.researchRetrievalMode,
            useStealth: deps.config.useStealth,
            insecureTls: deps.config.insecureTls,
            noSandbox: deps.config.noSandbox,
        },
        orcarouter: await orcaRouterHealth(),
    });
}
/**
 * OrcaRouter status for `health`. Reports which credential entry point is
 * active and where both origins resolve, without ever echoing the key.
 */
async function orcaRouterHealth() {
    const endpoints = resolveEndpoints();
    const credential = await resolveCredential();
    return {
        configured: credential !== null,
        // "api-key" (pasted sk-orca-…) or "pkce" (issued by the connect flow).
        source: credential?.source ?? null,
        scope: credential?.scope ?? null,
        key: credential ? redactKey(credential.key) : null,
        generation: credential?.generation ?? null,
        needsReauth: credential?.needsReauth ?? false,
        authOrigin: endpoints.authBase,
        apiOrigin: endpoints.apiBase,
    };
}
function rateLimitResponse(e) {
    if (e instanceof ScholarRateLimitError) {
        return formatToolResponse(null, {
            code: 'RATE_LIMITED',
            message: e.message,
            retryable: true,
            retry_after_ms: e.retryAfterMs,
        });
    }
    if (!(e instanceof RateLimitedError))
        return null;
    return formatToolResponse(null, {
        code: 'RATE_LIMITED',
        message: 'internal rate limit; retry shortly',
        retryable: true,
        retry_after_ms: e.retryAfterMs,
    });
}
function handleError(e, deps) {
    console.error('[google-surf-mcp] tool error:', e);
    return formatToolResponse(null, toErrorInfo(e, { cloudMode: deps.config.cloudMode }));
}
// Records both the generic tool.error event and, when the error message
// matches the parser-stale signature thrown by search.ts, an additional
// parse.stale event for self-healing trigger detection.
function recordToolError(deps, tool, e) {
    const info = toErrorInfo(e, { cloudMode: deps.config.cloudMode });
    deps.tel.record('tool.error', {
        tool,
        errorCode: info.code,
        retryable: info.retryable,
    }).catch(() => { });
    if (info.code === 'PARSER_STALE') {
        const message = e instanceof Error ? e.message : String(e);
        // Best-effort h3 count extraction; structured signal will follow when
        // search.ts gains structured error throwing.
        const h3Match = message.match(/(\d+)\s*h3/i);
        deps.tel.record('parse.stale', {
            tool,
            reason: 'h3_but_no_results',
            h3Count: h3Match ? Number(h3Match[1]) : null,
        }).catch(() => { });
    }
}
