#!/usr/bin/env node
// Progressive search collector and durable job store. No browser or network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { BackgroundJobStore, SearchProgress, backgroundConfigFromEnv } from '../third_party/search-engine/build/background.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
// waitForInitial deliberately unrefs its own timer so a completed partial
// response never keeps a process alive. Node 22's test runner treats an awaited
// promise with no referenced handles as finished and cancels the subtest. Hold
// one referenced timer for the duration of those await calls only; the code
// under test still runs with its timer unref'd.
async function keepAlive(promise) {
  const handle = setTimeout(() => {}, 60_000)
  try { return await promise } finally { clearTimeout(handle) }
}
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
async function until(check, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition')
    await sleep(10)
  }
}
async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sss-bg-test-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }) }
}
const initial = { resolved_results: 1, pending_links: 1, pending_extractions: true, extraction_mode: 'abstract' }
const finalResponse = (text = 'extracted body') => ({
  content: [{ type: 'text', text: JSON.stringify({ results: [{ url: 'https://example.test/a', body: text }] }) }],
  structuredContent: { results: [{ url: 'https://example.test/a', body: text }], meta: { extraction: { mode: 'abstract', succeeded: 1 } } },
  isError: false,
})

test('background environment defaults and bounds', () => {
  assert.deepEqual(backgroundConfigFromEnv({}), { enabled: true, graceMs: 1200, firstResultMs: 5000, rawWaitMs: 8000, jobTimeoutMs: 360000 })
  for (const off of ['0', 'false', 'OFF', 'no']) assert.equal(backgroundConfigFromEnv({ SURF_BACKGROUND_SEARCH: off }).enabled, false)
  const low = backgroundConfigFromEnv({
    SURF_BACKGROUND_GRACE_MS: '-5', SURF_BACKGROUND_FIRST_RESULT_MS: '-5',
    SURF_BACKGROUND_RAW_WAIT_MS: '0', SURF_BACKGROUND_JOB_TIMEOUT_MS: '1',
  })
  assert.deepEqual(low, { enabled: true, graceMs: 0, firstResultMs: 0, rawWaitMs: 1, jobTimeoutMs: 100 })
  const high = backgroundConfigFromEnv({
    SURF_BACKGROUND_GRACE_MS: '999999', SURF_BACKGROUND_FIRST_RESULT_MS: '999999',
    SURF_BACKGROUND_RAW_WAIT_MS: '999999', SURF_BACKGROUND_JOB_TIMEOUT_MS: '99999999',
  })
  assert.deepEqual(high, { enabled: true, graceMs: 30000, firstResultMs: 60000, rawWaitMs: 120000, jobTimeoutMs: 3600000 })
})

test('progress exposes only settled direct URLs, in SERP rank order, with pending previews', () => {
  const progress = new SearchProgress({ tool: 'search_parallel', queries: ['alpha', 'beta'], limit: 2 })
  progress.handle({ type: 'targets', queryIndex: 0, targets: [
    { title: 'A first', url: 'https://www.google.com/url?q=a', description: 'first snippet', rank: 1 },
    { title: 'B fails', url: 'https://www.google.com/url?q=b', description: 'second snippet', rank: 2 },
    { title: 'C third', url: 'https://www.google.com/url?q=c', description: 'third snippet', rank: 3 },
  ] })
  let snap = progress.snapshot()
  assert.equal(snap.resolved_count, 0)
  assert.equal(snap.pending_links, 5, 'three alpha targets plus beta raw work bounded by limit 2')
  assert.equal(snap.groups[0].pending_links, 3)
  assert.equal(snap.pending_previews.length, 3)
  assert.deepEqual(snap.pending_previews[0], { query: 'alpha', title: 'A first', snippet: 'first snippet', google_url: 'https://www.google.com/url?q=a' })
  assert.equal(snap.raw_pending_groups, 1, 'beta still awaits raw targets')
  assert.equal(snap.groups[1].raw_pending, true)

  // Settle the third target before the first: output must still be rank order.
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 2, outcome: { url: 'https://example.test/c' } })
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 0, outcome: { url: 'https://example.test/a' } })
  snap = progress.snapshot()
  assert.deepEqual(snap.groups[0].rows.map(row => row.url), ['https://example.test/a', 'https://example.test/c'])
  assert.deepEqual(snap.groups[0].rows.map(row => row.title), ['A first', 'C third'])
  assert.equal(snap.resolved_count, 2)
  assert.equal(snap.pending_links, 3, 'one alpha redirect plus beta raw work')
  assert.equal(snap.groups[0].pending_links, 1)
  assert.deepEqual(snap.pending_previews.map(p => p.title), ['B fails'])
  assert.equal(snap.pending_previews[0].resolved_url, undefined)
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 1, outcome: { url: null, reason: 'countdown budget' } })
  snap = progress.snapshot()
  assert.equal(snap.settled_failures, 1)
  assert.equal(snap.pending_links, 2)
  assert.equal(snap.groups[0].pending_links, 0)
  assert.deepEqual(snap.pending_previews, [])
})

test('cached groups are seeded and uncached local indexes map back to original query groups', () => {
  const progress = new SearchProgress({ tool: 'search_parallel', queries: ['cached', 'missing', 'other'], limit: 1 })
  progress.seed(0, [{ title: 'Cached title', url: 'https://example.test/cached', description: 'cached snippet' }, { title: 'Second cached', url: 'https://example.test/second' }])
  assert.equal(progress.snapshot().resolved_count, 1, 'seeded rows respect the requested limit')
  assert.equal(progress.snapshot().groups[0].rows[0].url, 'https://example.test/cached')
  assert.equal(progress.snapshot().seeded_groups, 1)
  progress.bindMisses([2])
  progress.handle({ type: 'targets', queryIndex: 0, targets: [
    { title: 'Other one', url: 'https://www.google.com/url?q=slow', description: 'other preview' },
    { title: 'Other two', url: 'https://www.google.com/url?q=slow2', description: 'second preview' },
  ] })
  let snap = progress.snapshot()
  assert.equal(snap.groups[2].query, 'other')
  assert.equal(snap.groups[1].raw_pending, true)
  assert.deepEqual(snap.pending_previews.map(p => [p.query, p.title]), [['other', 'Other one'], ['other', 'Other two']])
  assert.equal(snap.groups[0].rows[0].url, 'https://example.test/cached')
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 1, outcome: { url: 'https://example.test/other-two' } })
  snap = progress.snapshot()
  assert.equal(snap.groups[2].rows.length, 1)
  assert.equal(snap.groups[2].rows[0].url, 'https://example.test/other-two')
  assert.equal(snap.groups[1].rows.length, 0)
  progress.seed(0, [{ title: 'Duplicate seed ignored', url: 'https://example.test/ignored' }])
  assert.equal(progress.snapshot().groups[0].rows[0].title, 'Cached title')
})

test('waitForInitial: completed response wins before grace without a partial', async () => {
  const progress = new SearchProgress({ tool: 'search', queries: ['fast'], limit: 5 })
  const full = deferred()
  setTimeout(() => full.resolve(finalResponse()), 15)
  const result = await progress.waitForInitial(full.promise, { enabled: true, graceMs: 5000, firstResultMs: 6000, rawWaitMs: 6000 })
  assert.equal(result.kind, 'full')
  assert.equal(result.response.structuredContent.results[0].body, 'extracted body')
  assert.equal((await progress.waitForInitial(Promise.resolve('x'), { enabled: false })).kind, 'full')
})

test('waitForInitial: returns ready rows at grace while the in-flight full response keeps running', async () => {
  const progress = new SearchProgress({ tool: 'search', queries: ['progressive'], limit: 5 })
  const full = deferred()
  progress.handle({ type: 'targets', queryIndex: 0, targets: [
    { title: 'Ready', url: 'https://www.google.com/url?q=ready', description: 'ready snippet' },
    { title: 'Slow', url: 'https://www.google.com/url?q=slow', description: 'slow snippet' },
  ] })
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 0, outcome: { url: 'https://example.test/ready' } })
  const started = Date.now()
  const result = await keepAlive(progress.waitForInitial(full.promise, { enabled: true, graceMs: 35, firstResultMs: 500, rawWaitMs: 500 }))
  const elapsed = Date.now() - started
  assert.equal(result.kind, 'partial')
  assert.ok(elapsed >= 25 && elapsed < 300, `partial came after grace (${elapsed}ms)`)
  assert.deepEqual(result.snapshot.groups[0].rows.map(row => row.url), ['https://example.test/ready'])
  assert.equal(result.snapshot.pending_links, 1)
  assert.equal(result.snapshot.pending_previews[0].title, 'Slow')
  // The collector did not consume or cancel the original promise. Its later
  // events remain visible and its final value is still recoverable.
  assert.equal(progress.snapshot().pending_links, 1)
  progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 1, outcome: { url: 'https://example.test/slow' } })
  assert.equal(progress.snapshot().resolved_count, 2)
  full.resolve(finalResponse('both bodies'))
  assert.equal((await full.promise).structuredContent.results[0].body, 'both bodies')
})

test('waitForInitial: no ready rows waits firstResultMs, and all-settled failures return at grace', async () => {
  const pending = new SearchProgress({ tool: 'search', queries: ['only slow'], limit: 5 })
  pending.handle({ type: 'targets', queryIndex: 0, targets: [
    { title: 'Failed', url: 'https://www.google.com/url?q=failed' },
    { title: 'Still pending', url: 'https://www.google.com/url?q=slow' },
  ] })
  pending.handle({ type: 'settled', queryIndex: 0, targetIndex: 0, outcome: { url: null } })
  const a = Date.now()
  const failed = await keepAlive(pending.waitForInitial(new Promise(() => {}), { enabled: true, graceMs: 15, firstResultMs: 70, rawWaitMs: 500 }))
  const elapsed = Date.now() - a
  assert.equal(failed.kind, 'partial')
  assert.ok(elapsed >= 50 && elapsed < 350, `zero rows waited for first result (${elapsed}ms)`)
  assert.equal(failed.snapshot.resolved_count, 0)
  assert.equal(failed.snapshot.pending_links, 1)
  assert.equal(failed.snapshot.settled_failures, 1)

  const allFailed = new SearchProgress({ tool: 'search', queries: ['all failed'], limit: 5 })
  allFailed.handle({ type: 'targets', queryIndex: 0, targets: [{ title: 'Failed', url: 'https://www.google.com/url?q=failed' }] })
  allFailed.handle({ type: 'settled', queryIndex: 0, targetIndex: 0, outcome: { url: null } })
  const c = Date.now()
  const failedEarly = await keepAlive(allFailed.waitForInitial(new Promise(() => {}), { enabled: true, graceMs: 15, firstResultMs: 400, rawWaitMs: 500 }))
  const failedEarlyElapsed = Date.now() - c
  assert.equal(failedEarly.kind, 'partial')
  assert.ok(failedEarlyElapsed >= 8 && failedEarlyElapsed < 250, `all-settled failures did not wait for firstResultMs (${failedEarlyElapsed}ms)`)
  assert.equal(failedEarly.snapshot.pending_links, 0)
  assert.equal(failedEarly.snapshot.settled_failures, 1)

  const none = new SearchProgress({ tool: 'search', queries: ['raw slow'], limit: 5 })
  const b = Date.now()
  const raw = await keepAlive(none.waitForInitial(new Promise(() => {}), { enabled: true, graceMs: 15, firstResultMs: 300, rawWaitMs: 35 }))
  const rawElapsed = Date.now() - b
  assert.equal(raw.kind, 'partial')
  assert.ok(rawElapsed >= 25 && rawElapsed < 250, `raw wait fired independently (${rawElapsed}ms)`)
  assert.equal(raw.snapshot.raw_pending_groups, 1)
  assert.equal(raw.snapshot.pending_links, 5)
  assert.equal(raw.snapshot.pending_previews.length, 0)
})

test('durable job: running state, final response, extraction payload and atomic acknowledgement', async () => {
  await withDir(async dir => {
    const store = new BackgroundJobStore({ dir, timeoutMs: 5000 })
    try {
      const progress = new SearchProgress({ tool: 'search_parallel', queries: ['alpha'], limit: 5 })
      progress.handle({ type: 'targets', queryIndex: 0, targets: [{ title: 'Ready', url: 'https://www.google.com/url?q=a', description: 'snippet' }] })
      progress.handle({ type: 'settled', queryIndex: 0, targetIndex: 0, outcome: { url: 'https://example.test/a' } })
      const request = { queries: ['alpha'], extract_mode: 'abstract', extract_limit: 5 }
      const job = await store.create({ tool: 'search_parallel', request, progress, initial })
      assert.match(job.id, /^sssb_[a-z0-9]+_[a-f0-9]{12}$/)
      assert.equal(job.status, 'running')
      let disk = JSON.parse(await readFile(store.path(job.id), 'utf8'))
      assert.equal(disk.status, 'running')
      assert.equal(disk.tool, 'search_parallel')
      assert.deepEqual(disk.request, request)
      assert.equal(disk.progress.tool, 'search_parallel')
      assert.equal(disk.progress.groups[0].outcomes['0'].url, 'https://example.test/a', 'Map outcomes are persisted as an object')
      let view = await store.view(job.id)
      assert.equal(view.status, 'running')
      assert.equal(view.progress.resolved_results, 1)
      assert.equal(view.progress.pending_links, 0)
      assert.equal(view.acknowledged, false)
      assert.equal(view.response, undefined, 'running status peek never exposes a final payload')

      const full = deferred()
      job.attach(full.promise)
      const final = finalResponse('fresh extracted text')
      full.resolve(final)
      await store.waitFor([job.id], 1000)
      assert.equal(job.status, 'complete')
      await until(async () => JSON.parse(await readFile(store.path(job.id), 'utf8')).status === 'complete')
      disk = JSON.parse(await readFile(store.path(job.id), 'utf8'))
      assert.deepEqual(disk.result.structuredContent, final.structuredContent)
      assert.equal(disk.result.structuredContent.results[0].body, 'fresh extracted text')
      await until(async () => { view = await store.view(job.id, { includeResult: true }); return view.response !== undefined })
      assert.deepEqual(view.response.structuredContent, final.structuredContent)
      assert.equal(view.response.isError, false)
      assert.equal((await store.list())[0].job_id, job.id)

      const claims = await Promise.all([store.acknowledge(job.id), store.acknowledge(job.id), store.acknowledge(job.id)])
      assert.equal(claims.filter(Boolean).length, 1, 'exactly one collector wins the exclusive ack')
      assert.equal(await store.acknowledge(job.id), false)
      assert.equal(await store.acknowledged(job.id), true)
      assert.match((await readFile(store.path(job.id, '.ack'), 'utf8')), /"pid"/)
      view = await store.view(job.id, { includeResult: true })
      assert.equal(view.acknowledged, true)
      assert.equal(view.response.structuredContent.results[0].body, 'fresh extracted text')
    } finally { await store.close() }
  })
})

test('durable job: tool error, thrown failure, timeout and restart recovery are explicit', async () => {
  await withDir(async dir => {
    const store = new BackgroundJobStore({ dir, timeoutMs: 5000 })
    try {
      const running = () => new SearchProgress({ tool: 'search', queries: ['failure case'], limit: 5 })
      const errored = await store.create({ tool: 'search', request: { query: 'error response' }, progress: running(), initial })
      errored.attach(Promise.resolve({ isError: true, content: [{ type: 'text', text: 'rate limited' }], structuredContent: { error: { code: 'RATE_LIMITED', message: 'slow down', retryable: true } } }))
      await until(() => errored.status === 'failed')
      let view = await store.view(errored.id, { includeResult: true })
      assert.equal(view.error.code, 'RATE_LIMITED')
      assert.equal(view.response.structuredContent.error.message, 'slow down')

      const thrown = await store.create({ tool: 'search', request: { query: 'throws' }, progress: running(), initial })
      thrown.attach(Promise.reject(new Error('pipeline exploded')))
      await until(() => thrown.status === 'failed')
      assert.equal(thrown.error.code, 'INTERNAL')
      assert.match(thrown.error.message, /pipeline exploded/)
      view = await store.view(thrown.id, { includeResult: true })
      assert.equal(view.response.isError, true)
      assert.equal(view.response.structuredContent.error.code, 'INTERNAL')

      const interrupted = await store.create({ tool: 'search', request: { query: 'restart' }, progress: running(), initial })
      await store.close()
      const restarted = new BackgroundJobStore({ dir, timeoutMs: 5000 })
      await restarted.recover()
      view = await restarted.view(interrupted.id, { includeResult: true })
      assert.equal(view.status, 'failed')
      assert.equal(view.error.code, 'BACKGROUND_INTERRUPTED')
      assert.equal(view.error.retryable, undefined)
      assert.equal(view.response.isError, true)
      assert.equal(view.response.structuredContent.error.code, 'BACKGROUND_INTERRUPTED')
      assert.equal(view.progress.resolved_results, initial.resolved_results, 'terminal fallback keeps the initial counts after reload')
      const recoveredDisk = JSON.parse(await readFile(restarted.path(interrupted.id), 'utf8'))
      assert.equal(recoveredDisk.status, 'failed')
      assert.equal(recoveredDisk.error.code, 'BACKGROUND_INTERRUPTED')
      // Already-terminal jobs are left untouched by a later recovery.
      await restarted.recover()
      assert.equal(restarted.jobs.get(errored.id).status, 'failed')
      await restarted.close()
    } finally { await store.close() }
  })
  await withDir(async dir => {
    const store = new BackgroundJobStore({ dir, timeoutMs: 30 })
    try {
      const job = await store.create({ tool: 'search', request: { query: 'never resolves' }, progress: new SearchProgress({ tool: 'search', queries: ['never resolves'], limit: 5 }), initial })
      job.attach(new Promise(() => {}))
      await until(() => job.status === 'failed', 1000)
      assert.equal(job.error.code, 'BACKGROUND_TIMEOUT')
      const view = await store.view(job.id, { includeResult: true })
      assert.equal(view.status, 'failed')
      assert.equal(view.response.structuredContent.error.code, 'BACKGROUND_TIMEOUT')
      assert.equal(view.response.structuredContent.error.retryable, true)
      // A late success must not overwrite the timeout verdict.
      await sleep(20)
      assert.equal(job.status, 'failed')
      assert.equal((await store.view(job.id)).error.code, 'BACKGROUND_TIMEOUT')
    } finally { await store.close() }
  })
})

test('durable job: waitFor wakeups, abort, unknown ids, owner sidecars and pruning', async () => {
  await withDir(async dir => {
    const store = new BackgroundJobStore({ dir, timeoutMs: 5000, maxEntries: 2 })
    try {
      const ids = []
      for (let i = 0; i < 3; i++) {
        const job = await store.create({ tool: 'search', request: { query: `prune ${i}` }, progress: new SearchProgress({ tool: 'search', queries: [`prune ${i}`], limit: 5 }), initial })
        ids.push(job.id)
        if (i === 0) {
          await store.acknowledge(job.id)
          await writeFile(store.path(job.id, '.owner'), JSON.stringify({ session_id: 'session-1' }))
        }
        job.attach(Promise.resolve(finalResponse()))
      }
      await until(() => store.jobs.size === 2)
      assert.ok(store.jobs.has(ids[1]) && store.jobs.has(ids[2]))
      assert.equal(store.jobs.has(ids[0]), false)
      assert.equal(existsSync(store.path(ids[0])), false)
      assert.equal(existsSync(store.path(ids[0], '.ack')), false)
      assert.equal(existsSync(store.path(ids[0], '.owner')), false)
      assert.deepEqual((await store.list()).map(j => j.job_id).sort(), [ids[1], ids[2]].sort())

      assert.equal((await store.view('not-an-id')).status, 'unknown')
      assert.match((await store.view('sssb_abc_0123456789ab')).error, /No background search/)
      assert.equal(await store.get('not-an-id'), undefined)
      assert.deepEqual(await readdir(dir).then(names => names.filter(n => n.endsWith('.tmp'))), [])

      // A running job is additional to the bounded terminal history. waitFor
      // releases on completion, deadline or abort without claiming the job.
      const runningJob = await store.create({ tool: 'search', request: { query: 'wait' }, progress: new SearchProgress({ tool: 'search', queries: ['wait'], limit: 5 }), initial })
      const a = Date.now()
      await store.waitFor([runningJob.id], 40)
      const waited = Date.now() - a
      assert.ok(waited >= 25 && waited < 300, `short wait polled until deadline (${waited}ms)`)
      assert.equal(runningJob.status, 'running')
      const controller = new AbortController()
      setTimeout(() => controller.abort(), 20)
      const b = Date.now()
      await store.waitFor([runningJob.id], 5000, controller.signal)
      assert.ok(Date.now() - b < 500)
      let resolved = false
      const wait = store.waitFor([runningJob.id], 5000).then(() => { resolved = true })
      await sleep(20)
      assert.equal(resolved, false)
      runningJob.attach(Promise.resolve(finalResponse()))
      await wait
      assert.equal(resolved, true)
      assert.equal(runningJob.status, 'complete')
      const unknownStarted = Date.now()
      await store.waitFor(['sssb_abc_0123456789ab'], 1000)
      assert.ok(Date.now() - unknownStarted < 200, 'unknown ids never stall waitFor')
    } finally { await store.close() }
  })
})
