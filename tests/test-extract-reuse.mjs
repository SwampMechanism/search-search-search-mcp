// Offline proof that extract can reuse an in-memory capture by body_handle
// alone. Synthetic capture; no browser, network or filesystem.
import assert from 'node:assert/strict'
import {
  extractTool,
  readCachedExtraction,
  retainSourceResponse,
  shapeExtractionResponse,
} from '../third_party/search-engine/build/agent.js'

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

const marker = 'ROLLBACK keeps the previous loader image available after an interrupted update.'
const rawContent = `Loader update guide. ${marker} ${'Additional troubleshooting details for the previous image and interrupted update. '.repeat(150)}`
const raw = {
  url: 'https://docs.example.test/loader/update',
  title: 'Loader update guide',
  content: rawContent,
  extraction_quality: 'full_text',
  truncated: false,
}
// One config object owns one EvidenceBodyCache; no other dependency is needed.
const deps = { config: {} }
const retained = retainSourceResponse({ structuredContent: raw }, 'full', deps)
const handle = retained.structuredContent.body_handle
assert.match(handle, /^transient:/, 'fixture produced a reusable handle')

await check('a retained capture exposes a handle and keeps the lossless snapshot', () => {
  assert.equal(retained.structuredContent.content, rawContent)
  assert.ok(retained.structuredContent.content.length > 10000)
  assert.equal(retained.structuredContent.body_cache, undefined, 'the first read is a capture, not a cache hit')
})

await check('body_handle alone hits the cached capture without url or browser work', () => {
  const hit = readCachedExtraction({ body_handle: handle }, deps)
  assert.equal(hit.isError, undefined)
  assert.equal(hit.structuredContent.url, raw.url)
  assert.equal(hit.structuredContent.content, retained.structuredContent.content)
  assert.equal(hit.structuredContent.meta.body_cache, 'hit')
  assert.equal(hit.structuredContent.elapsed_ms, 0)
})

await check('omitted mode reuses the mode that produced the handle', () => {
  const abstractUrl = 'https://docs.example.test/loader/abstract'
  const abstract = retainSourceResponse({
    structuredContent: { url: abstractUrl, title: 'Abstract', content: 'Short abstract for triage.', extraction_quality: 'meta_abstract' },
  }, 'abstract', deps)
  const abstractHandle = abstract.structuredContent.body_handle
  const inferred = readCachedExtraction({ body_handle: abstractHandle }, deps)
  assert.equal(inferred.isError, undefined)
  assert.equal(inferred.structuredContent.url, abstractUrl)
  assert.equal(inferred.structuredContent.content, 'Short abstract for triage.')
  assert.equal(inferred.structuredContent.meta.body_cache, 'hit')
  const explicitWrong = readCachedExtraction({ body_handle: abstractHandle, mode: 'full' }, deps)
  assert.equal(explicitWrong.isError, true)
})

await check('handle-only reuse can return a bounded summary or a larger requested passage', () => {
  const hit = readCachedExtraction({ body_handle: handle, mode: 'full' }, deps)
  const summary = shapeExtractionResponse(hit, {
    body_handle: handle, mode: 'full', query: 'rollback previous loader image interrupted update', response_content: 'summary',
  }, 'summary')
  assert.equal(summary.isError, undefined)
  assert.equal(summary.structuredContent.body_handle, handle)
  assert.equal(summary.structuredContent.meta.body_cache, 'hit')
  assert.ok(summary.structuredContent.content.includes(marker), 'query-focused summary contains the relevant sentence')
  assert.ok(summary.structuredContent.content.length <= 1500)
  const full = shapeExtractionResponse(hit, {
    body_handle: handle, mode: 'full', response_content: 'full', max_chars: 5000,
  }, 'summary')
  assert.equal(full.isError, undefined)
  assert.ok(full.structuredContent.content.length > summary.structuredContent.content.length)
  assert.ok(full.structuredContent.content.length <= 5000)
})

await check('url plus body_handle still validates both and hits the same capture', () => {
  const hit = readCachedExtraction({ url: `${raw.url}#section`, body_handle: handle, mode: 'full' }, deps)
  assert.equal(hit.isError, undefined)
  assert.equal(hit.structuredContent.meta.body_cache, 'hit')
  assert.equal(hit.structuredContent.body_handle, handle)
})

await check('a handle does not alias a different URL or a different extraction mode', () => {
  const wrongUrl = readCachedExtraction({ url: 'https://docs.example.test/other', body_handle: handle, mode: 'full' }, deps)
  assert.equal(wrongUrl.isError, true)
  assert.equal(wrongUrl.structuredContent.error.code, 'INVALID_ARGUMENT')
  const wrongMode = readCachedExtraction({ body_handle: handle, mode: 'abstract' }, deps)
  assert.equal(wrongMode.isError, true)
  assert.equal(wrongMode.structuredContent.error.code, 'INVALID_ARGUMENT')
})

await check('stale handles and refresh conflicts return structured INVALID_ARGUMENT errors', () => {
  const stale = readCachedExtraction({ body_handle: 'transient:missing-handle', mode: 'full' }, deps)
  assert.equal(stale.isError, true)
  assert.equal(stale.structuredContent.error.code, 'INVALID_ARGUMENT')
  assert.match(stale.structuredContent.error.message, /body_handle expired/)
  const conflict = readCachedExtraction({ body_handle: handle, refresh: true }, deps)
  assert.equal(conflict.isError, true)
  assert.equal(conflict.structuredContent.error.code, 'INVALID_ARGUMENT')
  assert.match(conflict.structuredContent.error.message, /refresh cannot be combined/)
})

await check('extract without url or body_handle returns a clear argument error, not a TypeError', async () => {
  const missing = await extractTool({}, deps)
  assert.equal(missing.isError, true)
  assert.equal(missing.structuredContent.error.code, 'INVALID_ARGUMENT')
  assert.equal(missing.structuredContent.error.message, 'extract requires url or body_handle')
  const fresh = readCachedExtraction({ url: raw.url, refresh: true, mode: 'full' }, deps)
  assert.equal(fresh, undefined, 'refresh with url bypasses the cache for a new read')
})

console.log(`\n${passed} passed, ${process.exitCode ? 1 : 0} failed`)
