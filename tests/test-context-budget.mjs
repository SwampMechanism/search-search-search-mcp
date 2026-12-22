// Offline proof for context budgets and per-query parallel caching. Uses
// synthetic captures and fake browser/cache dependencies; no network or browser.
import assert from 'node:assert/strict'
import {
  applySearchExtraction,
  searchParallelTool,
  searchTool,
  shapeExtractionResponse,
} from '../third_party/search-engine/build/agent.js'
import {
  compactSearchMeta,
  SUMMARY_OUTBOUND_LINK_LIMIT,
  boundSummaryLinks,
  preferSearchSnippet,
} from '../third_party/search-engine/build/metadataBudget.js'
import { attachSearchEvidence } from '../third_party/search-engine/build/searchEvidence.js'

let passed = 0
async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok ${passed} - ${name}`)
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}
const shaped = (result, input, fallback) => shapeExtractionResponse(result, input, fallback).structuredContent
const hash = (letter) => letter.repeat(64)

function linksFixture() {
  return Array.from({ length: 20 }, (_, i) => ({
    url: `https://example.test/${i}`,
    anchor: i === 15 ? 'official LTS release schedule' : `misc reference ${i}`,
    type: i === 15 ? 'documentation' : 'other',
  }))
}

await check('summary links keep query-relevant primary material and disclose the omitted count', () => {
  const links = linksFixture()
  const counts = { other: 19, documentation: 1 }
  const row = { outbound_links: links, outbound_link_counts: counts }
  const bounded = boundSummaryLinks(row, 'official Node.js release schedule')
  assert.equal(bounded.outbound_links.length, SUMMARY_OUTBOUND_LINK_LIMIT)
  assert.equal(bounded.outbound_links[0].anchor, 'official LTS release schedule')
  assert.equal(bounded.outbound_links_omitted, 14)
  assert.deepEqual(bounded.outbound_link_counts, counts)
  assert.equal(row.outbound_links.length, 20, 'capture is not mutated')
  assert.equal(row.outbound_links_omitted, undefined)
})

await check('a long captured page returns a bounded summary but explicit full keeps text and all links', () => {
  const long = `Node.js annual release schedule and LTS support policy. ${'Detailed maintenance notes. '.repeat(220)}`
  const links = linksFixture()
  const raw = {
    url: 'https://nodejs.org/en/about/previous-releases',
    title: 'Node Releases',
    content: long,
    captured_hash: hash('a'),
    captured_length: long.length,
    outbound_links: links,
    outbound_link_counts: { other: 19, documentation: 1 },
    body_handle: 'b'.repeat(48),
    extraction_quality: 'full_text',
  }
  const result = { structuredContent: raw }
  const summary = shaped(result, { query: 'Node.js release schedule LTS' }, 'summary')
  assert.ok(summary.content.length <= 1500, `summary content ${summary.content.length}`)
  assert.equal(summary.outbound_links.length, 6)
  assert.equal(summary.outbound_links[0].anchor, 'official LTS release schedule')
  assert.equal(summary.outbound_links_omitted, 14)
  assert.equal(summary.body_handle, raw.body_handle)
  assert.equal(summary.truncated, true)
  assert.equal(raw.outbound_links.length, 20, 'snapshot-shaped input keeps every link')
  const full = shaped(result, {
    response_content: 'full',
    max_chars: 5000,
  }, 'summary')
  assert.ok(full.content.length > summary.content.length, 'explicit full returns more source text')
  assert.equal(full.outbound_links.length, 20)
  assert.equal(full.outbound_links_omitted, undefined)
})

await check('summary omits capture hashes, lengths and ranges; explicit full retains provenance', () => {
  const snippet = {
    title: 'Snippet result', url: 'https://snippet.test/',
    description: 'A provider snippet about release schedules.',
    captured_hash: hash('b'), captured_length: 43, evidence_ranges: [[0, 43]],
  }
  const extracted = {
    title: 'Extracted result', url: 'https://extracted.test/',
    description: 'Extracted release schedule text.',
    content: 'Extracted release schedule text.', extraction_quality: 'full_text',
    captured_hash: hash('c'), captured_length: 31, evidence_ranges: [[0, 31]], body_handle: 'h'.repeat(48),
  }
  const result = { structuredContent: { query: 'release schedule', results: [snippet, extracted], meta: {} } }
  const summary = shaped(result, { query: 'release schedule' }, 'summary')
  assert.equal(summary.results[0].captured_hash, undefined)
  assert.equal(summary.results[0].captured_length, undefined)
  assert.equal(summary.results[0].evidence_ranges, undefined)
  assert.equal(summary.results[1].captured_hash, undefined)
  assert.equal(summary.results[1].captured_length, undefined)
  assert.equal(summary.results[1].evidence_ranges, undefined)
  assert.equal(summary.results[1].body_handle, extracted.body_handle)
  const full = shaped(result, { query: 'release schedule', response_content: 'full', max_chars: 2000 }, 'summary')
  assert.equal(full.results[0].captured_hash, hash('b'))
  assert.deepEqual(full.results[0].evidence_ranges, [[0, 43]])
})

await check('identical summary rows reference the first instead of repeating text', () => {
  const shared = {
    title: 'Shared page', url: 'https://shared.test/guide',
    description: 'One complete sentence about the shared guide.',
    content: 'One complete sentence about the shared guide.', extraction_quality: 'full_text',
    captured_hash: hash('d'), captured_length: 47,
  }
  const result = { structuredContent: { results: [
    { query: 'same query', results: [{ ...shared }] },
    { query: 'same query', results: [{ ...shared }] },
  ], meta: {} } }
  const output = shaped(result, {}, 'summary')
  assert.ok(output.results[0].results[0].description.length > 0)
  assert.equal(output.results[1].results[0].description, '')
  assert.equal(output.results[1].results[0].evidence_ref, shared.url)
})

await check('generic meta abstract falls back to the query-specific provider snippet in summary only', async () => {
  const generic = 'Node.js is a free, open-source, cross-platform JavaScript runtime environment.'
  const snippet = 'Starting with Node.js 27, the annual release cycle changes the LTS schedule.'
  const api = 'https://nodejs.org/en/about/previous-releases'
  const deps = {
    config: { extractMaxChars: 50_000, researchEnabled: false },
    readSource: async () => ({
      url: api, title: 'Node Releases', content: generic, description: generic,
      length: generic.length, extraction_quality: 'meta_abstract', quality_reason: 'site meta description',
    }),
  }
  const raw = { structuredContent: { query: 'Node.js release schedule LTS', results: [
    { title: 'Node Releases', url: api, description: snippet },
  ], meta: {} } }
  const extracted = await applySearchExtraction(raw, { extract_mode: 'abstract', extract_limit: 1 }, deps)
  assert.equal(extracted.structuredContent.results[0].description, generic)
  assert.equal(extracted.structuredContent.results[0].search_snippet, snippet, 'provider snippet is retained internally')
  const question = { query: 'official Node.js release schedule current LTS' }
  const summary = shaped(extracted, question, 'summary').results[0]
  assert.equal(summary.description, snippet)
  assert.equal(summary.summary_source, 'search_snippet')
  const full = shaped(extracted, { ...question, response_content: 'full', max_chars: 3000 }, 'summary')
  assert.equal(full.results[0].description, generic, 'explicit full still shows the extracted abstract')
  assert.equal(full.results[0].search_snippet, undefined, 'internal field never leaks to the response')
  assert.equal(full.results[0].summary_source, undefined)
  assert.equal(preferSearchSnippet('node lts schedule', 'Node.js downloads', 'Node.js LTS schedule and supported versions', 'meta_abstract'), false)
  assert.equal(preferSearchSnippet('node lts schedule', 'Node.js downloads', 'Something else', 'abstract'), false)
})

function cacheFixture() {
  const store = new Map()
  const sets = []
  const events = []
  const cache = {
    searchKey(query, locale, limit) { return JSON.stringify({ query, locale, limit }) },
    async get(namespace, key) {
      const value = store.get(`${namespace}\0${key}`)
      return value === undefined ? undefined : JSON.parse(value)
    },
    async set(namespace, key, value, ttl) {
      // Record the serialized bytes the real disk cache would keep; callers
      // may still mutate the objects they passed after set() resolves.
      const stored = JSON.stringify(value)
      sets.push({ namespace, key, value: JSON.parse(stored), ttl })
      store.set(`${namespace}\0${key}`, stored)
    },
  }
  const outcome = (query) => ({
    results: [{
      title: `Title for ${query}`, url: 'https://example.test/shared',
      description: `Provider snippet for ${query}`,
    }],
    dropped: 0, dropped_reasons: [],
    ...(query.includes('degraded') ? { degraded_reasons: ['opaque_links'] } : {}),
  })
  const nativeBrowser = {
    singleCalls: [], manyCalls: [],
    async search(query) { this.singleCalls.push(query); return outcome(query) },
    async searchMany(queries) {
      this.manyCalls.push([...queries])
      return queries.map(query => ({ query, outcome: outcome(query) }))
    },
  }
  const limiter = { acquires: 0, async acquire() { this.acquires += 1 } }
  const deps = {
    config: {
      searchProvider: 'browser', locale: 'en-US', cacheTtlSearchMs: 900_000,
      cloudMode: false, extractMaxChars: 50_000, researchEnabled: false,
    },
    nativeBrowser, cache, limiter, cascade: { mode: 'off' }, healing: undefined,
    tel: { async record(name, data) { events.push({ name, data }) } },
  }
  return { deps, sets, events }
}

await check('parallel misses populate per-query raw cache and exact repeats avoid browser and limiter', async () => {
  const { deps, sets } = cacheFixture()
  const input = { queries: ['alpha', 'beta'], limit: 3 }
  const first = (await searchParallelTool(input, deps)).structuredContent
  assert.equal(first.meta.cache, 'miss')
  assert.deepEqual(deps.nativeBrowser.manyCalls, [['alpha', 'beta']])
  assert.equal(deps.limiter.acquires, 2)
  assert.equal(sets.length, 2)
  assert.ok(sets.every(set => set.namespace === 'search' && set.ttl === 900_000))
  assert.equal(first.results[1].results[0].duplicate_of, 'https://example.test/shared')
  assert.equal(sets[1].value.results[0].duplicate_of, undefined, 'dedupe markers are not persisted')
  assert.equal(deps.nativeBrowser.singleCalls.length, 0)

  // The single-search tool reads the entry a parallel call wrote.
  const single = (await searchTool({ query: 'alpha', limit: 3 }, deps)).structuredContent
  assert.equal(single.meta.cache, 'hit')
  assert.equal(single.results[0].title, 'Title for alpha')
  assert.equal(deps.nativeBrowser.singleCalls.length, 0)
  assert.equal(deps.limiter.acquires, 2)

  const second = (await searchParallelTool(input, deps)).structuredContent
  assert.equal(second.meta.cache, 'hit')
  assert.equal(second.meta.cache_hits, 2)
  assert.equal(second.meta.cache_misses, 0)
  assert.equal(deps.nativeBrowser.manyCalls.length, 1)
  assert.equal(deps.limiter.acquires, 2)
  assert.equal(second.results[0].query, 'alpha')
  assert.equal(second.results[1].query, 'beta')
  assert.equal(second.results[1].results[0].duplicate_of, 'https://example.test/shared', 'dedupe is rebuilt for cached rows')
})

await check('a mixed parallel call fetches only the uncached query and reports hit/miss counts', async () => {
  const { deps, sets } = cacheFixture()
  await searchParallelTool({ queries: ['alpha', 'beta'], limit: 3 }, deps)
  const mixed = (await searchParallelTool({ queries: ['alpha', 'gamma'], limit: 3 }, deps)).structuredContent
  assert.equal(mixed.meta.cache, 'mixed')
  assert.equal(mixed.meta.cache_hits, 1)
  assert.equal(mixed.meta.cache_misses, 1)
  assert.deepEqual(deps.nativeBrowser.manyCalls, [['alpha', 'beta'], ['gamma']])
  assert.equal(deps.limiter.acquires, 3)
  assert.equal(sets.length, 3)
  assert.deepEqual(mixed.results.map(group => group.query), ['alpha', 'gamma'])
  assert.equal(mixed.results[0].results[0].title, 'Title for alpha')
  assert.equal(mixed.results[1].results[0].title, 'Title for gamma')
})

await check('degraded parallel results keep the short cache TTL and cache entries are reusable by single search', async () => {
  const { deps, sets } = cacheFixture()
  await searchParallelTool({ queries: ['degraded-a', 'fresh-b'], limit: 3 }, deps)
  assert.deepEqual(sets.map(set => set.ttl), [300_000, 900_000])
  const single = (await searchTool({ query: 'fresh-b', limit: 3 }, deps)).structuredContent
  assert.equal(single.meta.cache, 'hit')
  assert.equal(single.meta.provider, 'browser')
  assert.equal(single.results[0].title, 'Title for fresh-b')
  assert.equal(deps.nativeBrowser.singleCalls.length, 0)

  // A single-search miss is in turn reused as one hit in a parallel call.
  await searchTool({ query: 'zeta', limit: 3 }, deps)
  assert.deepEqual(deps.nativeBrowser.singleCalls, ['zeta'])
  const before = deps.limiter.acquires
  const mixed = (await searchParallelTool({ queries: ['zeta', 'eta'], limit: 3 }, deps)).structuredContent
  assert.equal(mixed.meta.cache_hits, 1)
  assert.equal(mixed.meta.cache_misses, 1)
  assert.deepEqual(deps.nativeBrowser.manyCalls, [['degraded-a', 'fresh-b'], ['eta']])
  assert.equal(deps.limiter.acquires, before + 1)
})

await check('reply metadata retains semantic signals and drops repeated diagnostics without mutating input', () => {
  const original = {
    strategy: 'legacy-v0.4', provider: 'browser', browser_engine: 'playwright', stealth_mode: 'off',
    dropped: 0, dropped_reasons: [], cache: 'mixed', cache_hits: 1, cache_misses: 1,
    reranker: 'provider_bm25_rrf', response_format: 'ranked_summaries',
    response: { format: 'bounded_ranked_results', returned_results: 10, omitted_results: 2,
      text_budget_chars: 12000, response_content: 'summary', selector: 'query_passages_v1',
      evidence_mode: 'balanced', range_unit: 'utf16' },
    extraction: { mode: 'abstract', requested: 3, applied: 3, succeeded: 2, failed: 1,
      skipped: 2, truncated: true, total_chars: 1234, remaining_urls: ['https://example.test/next'],
      remaining_url_count: 1, response_content: 'summary' },
    evidence: {
      goal: 'original question', answerability: 'not_assessed', semantic_assessment: 'host_required',
      questions: [
        { query_index: 0, status: 'degraded', source_count: 5, extracted_count: 2,
          lexical_matches: 4, lexical_terms: 7, quality_issues: ['partial'],
          extraction_failed_count: 1, next_step: 'inspect_evidence' },
        { query_index: 1, status: 'sources_found', source_count: 3, extracted_count: 0,
          lexical_matches: 1, lexical_terms: 6, next_step: 'read_sources' },
      ],
    },
    research_contract: { assessment: 'lexical_candidates_only', unresolved: ['zebra'] },
    fusion: 'family_rrf', retrieval_lanes: ['live', 'bm25'],
  }
  const before = JSON.stringify(original)
  const compact = compactSearchMeta(original)
  assert.equal(JSON.stringify(original), before, 'diagnostic inputs remain intact')
  assert.equal(compact.provider, 'browser')
  assert.equal(compact.cache, 'mixed')
  assert.equal(compact.cache_hits, 1)
  assert.equal(compact.cache_misses, 1)
  assert.equal(compact.strategy, undefined)
  assert.equal(compact.browser_engine, undefined)
  assert.equal(compact.reranker, undefined)
  assert.equal(compact.response_format, undefined)
  assert.equal(compact.dropped, undefined)
  assert.equal(compact.dropped_reasons, undefined)
  assert.equal(compact.response, undefined)
  assert.equal(compact.omitted_results, 2)
  assert.deepEqual(compact.extraction, {
    mode: 'abstract', requested: 3, succeeded: 2, failed: 1, skipped: 2,
    truncated: true, total_chars: 1234, remaining_urls: ['https://example.test/next'],
  })
  assert.deepEqual(compact.evidence, { questions: [
    { query_index: 0, status: 'degraded', source_count: 5, extracted_count: 2,
      quality_issues: ['partial'], extraction_failed_count: 1, next_step: 'inspect_evidence' },
    { query_index: 1, status: 'sources_found', source_count: 3, next_step: 'read_sources' },
  ] })
  assert.deepEqual(compact.research_contract, original.research_contract)
  assert.deepEqual(compact.retrieval_lanes, ['live', 'bm25'])
  const clean = compactSearchMeta({
    dropped: 0, dropped_reasons: [],
    response: { returned_results: 5, omitted_results: 0 },
    extraction: { mode: 'abstract', requested: 3, applied: 3, succeeded: 3, failed: 0,
      skipped: 0, truncated: false, total_chars: 100, remaining_urls: [],
      remaining_url_count: 0, response_content: 'summary' },
  })
  assert.deepEqual(clean, { extraction: { mode: 'abstract', requested: 3, succeeded: 3, total_chars: 100 } })
})

await check('final shaped search response compacts evidence and extraction metadata', () => {
  const result = {
    structuredContent: {
      query: 'release schedule', results: [{ title: 'Release', url: 'https://example.test/release',
        description: 'Annual release schedule.' }],
      meta: {
        strategy: 'legacy-v0.4', provider: 'browser', cache: 'hit', reranker: 'provider_bm25_rrf',
        response: { format: 'bounded_ranked_results', returned_results: 1, omitted_results: 0,
          text_budget_chars: 12000, response_content: 'summary' },
        extraction: { mode: 'abstract', requested: 1, applied: 1, succeeded: 0, failed: 1,
          skipped: 0, truncated: false, total_chars: 0, remaining_urls: [], remaining_url_count: 0,
          response_content: 'summary' },
      },
    },
  }
  const final = attachSearchEvidence(
    shapeExtractionResponse(result, {}, 'summary'), undefined, false,
    [{ id: 'schedule', text: 'annual release schedule' }], 'req-compact',
  )
  const meta = final.structuredContent.meta
  assert.equal(meta.strategy, undefined)
  assert.equal(meta.response, undefined)
  assert.equal(meta.provider, 'browser')
  assert.equal(meta.cache, 'hit')
  assert.deepEqual(meta.extraction, { mode: 'abstract', requested: 1, succeeded: 0, failed: 1, total_chars: 0 })
  assert.deepEqual(meta.evidence, { questions: [{ status: 'sources_found', source_count: 1, next_step: 'read_sources' }] })
  assert.equal(meta.research_contract.request_id, 'req-compact')
  assert.equal(meta.research_contract.requirements[0].id, 'schedule')
})

if (process.exitCode) console.error(`context budget: ${passed}/10 checks passed`)
else console.log(`context budget: ${passed}/10 checks passed`)
