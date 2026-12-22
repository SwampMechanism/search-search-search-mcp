#!/usr/bin/env node
// Host-side automatic delivery of background notes: no Harness process or real agent is needed.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  BackgroundDelivery, backgroundFollowupMessage, formatBackgroundNotification,
  runningJobsFromResult, structuredContentOf,
} from '../background-delivery.js'
import { inject } from '../index.js'

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() >= deadline) throw new Error('timed out waiting for delivery condition')
    await sleep(10)
  }
}
async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sss-delivery-test-'))
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 }) }
}
class FakeCtx extends EventEmitter {
  constructor() {
    super()
    this.agents = new Map()
  }
  on(event, listener) {
    super.on(event, listener)
    return () => this.off(event, listener)
  }
  emitToolResult(exec, result) { this.emit('tools/result', exec, result) }
}
function fakeAgent(id, status = 'idle') {
  const agent = { id, status, calls: [], methods: [] }
  agent.followup = async (message) => { agent.methods.push('followup'); agent.calls.push(message); return true }
  agent.inject = (message) => { agent.methods.push('inject'); agent.calls.push(message) }
  return agent
}
function capture() {
  const entries = { log: [], error: [], logger: undefined }
  entries.logger = { log: message => entries.log.push(String(message)), error: message => entries.error.push(String(message)) }
  return entries
}
const ID_A = 'sssb_abc_1234567890ab'
const ID_B = 'sssb_def_abcdef012345'
const fullResult = (body = 'EARLY PAGE FULL EXTRACT', completeExtraction = true) => ({
  content: [{ type: 'text', text: 'human-readable fallback' }],
  structuredContent: {
    results: [
      { query: 'progressive google', results: [
        { title: 'Already shown early', url: 'https://example.test/early', extracted_text: body },
        { title: 'Resolved in background', url: 'https://example.test/late', extracted_text: 'LATE PAGE BODY' },
      ] },
    ],
    meta: { extraction: { mode: 'abstract', requested: 2, succeeded: completeExtraction ? 2 : 1, total_chars: 2500 } },
  },
  isError: false,
})
function jobRecord(id, status = 'running', result) {
  return {
    version: 1, id, tool: 'search_parallel', status,
    created_at: '2026-12-22T12:00:00.000Z', updated_at: status === 'running' ? '2026-12-22T12:00:00.000Z' : '2026-12-22T12:00:04.000Z',
    request: { queries: ['progressive google'], extract_mode: 'abstract', extract_limit: 5, response_content: 'summary' },
    progress: {}, initial: { resolved_results: 1, pending_links: 1, pending_extractions: true, extraction_mode: 'abstract' },
    ...(result ? { result } : {}),
  }
}
const writeJob = (dir, job) => writeFile(path.join(dir, `${job.id}.job.json`), JSON.stringify(job), 'utf8')
const runningEvent = (id) => ({
  name: 'mcp__search-search-search__search_parallel',
  arguments: { queries: ['progressive google'], extract_mode: 'abstract' },
  agent: { id: 'session-origin' },
})
const canonicalRunning = (id) => ({
  value: {
    content: [{ type: 'text', text: 'partial' }],
    structuredContent: { results: [], background: { jobs: [{ job_id: id, status: 'running', pending_links: 1 }] } },
    isError: false,
  },
})

test('tool result extraction accepts only successful live-agent searches with running jobs', () => {
  const data = canonicalRunning(ID_A).value
  data.structuredContent.background.jobs.push({ job_id: ID_B, status: 'complete' }, { job_id: 'bad', status: 'running' })
  assert.deepEqual(runningJobsFromResult(runningEvent(ID_A), canonicalRunning(ID_A)), [
    { job_id: ID_A, tool: 'search_parallel', session_id: 'session-origin' },
  ])
  assert.deepEqual(structuredContentOf(canonicalRunning(ID_A)), canonicalRunning(ID_A).value.structuredContent)
  assert.deepEqual(runningJobsFromResult({ name: 'mcp__search-search-search__search_background', agent: { id: 's' } }, canonicalRunning(ID_A)), [])
  assert.deepEqual(runningJobsFromResult({ name: 'mcp__search-search-search__search', agent: { id: 's' } }, { value: { ...canonicalRunning(ID_A).value, isError: true } }), [])
  assert.deepEqual(runningJobsFromResult(runningEvent(ID_A), { value: { structuredContent: { error: { code: 'X' } }, isError: true } }), [])
  assert.deepEqual(runningJobsFromResult({ name: 'mcp__search-search-search__search' }, canonicalRunning(ID_A)), [], 'no live agent means no one to wake')
  assert.deepEqual(runningJobsFromResult({ name: 'plain_search', agent: { id: 's' } }, canonicalRunning(ID_A)), [])
})

test('bundle declares the Host agents service that automatic delivery looks up', () => {
  // Cordis exposes only injected services on the plugin context. In the live
  // Host an omitted `agents` here made the watcher observe the owner and then
  // silently find no agent for every terminal job.
  assert.ok(inject.includes('mcpManager'))
  assert.ok(inject.includes('agents'))
})

test('background notice is non-user context and carries the complete final payload', () => {
  const job = jobRecord(ID_A, 'complete', fullResult())
  const text = formatBackgroundNotification(job)
  assert.match(text, /AUTOMATIC BACKGROUND SEARCH RESULT/)
  assert.match(text, /continuation, not a new user request/)
  assert.match(text, /already gave 1 ready direct result/)
  assert.match(text, /1 pending link/)
  assert.match(text, /extraction \(abstract\) was still pending/)
  assert.match(text, /Do not repeat the Google query/)
  assert.match(text, /contains ALL result groups and rows/)
  assert.match(text, new RegExp(ID_A))
  assert.match(text, /"extracted_text": "EARLY PAGE FULL EXTRACT"/)
  assert.match(text, /"extracted_text": "LATE PAGE BODY"/)
  assert.match(text, /"succeeded": 2/)
  assert.doesNotMatch(text, /FAILURE/)
  const message = backgroundFollowupMessage(job)
  assert.match(message.id, /^[0-9a-f-]{36}$/)
  assert.equal(message.role, 'user')
  assert.deepEqual(message.source, {
    kind: 'tool-jobs', form: 'notice', summary: `Google background search ${ID_A} completed with the full result`,
  })
  assert.notEqual(message.source.kind, 'user', 'DSH must not render this as a user-authored bubble')
  assert.deepEqual(message.content, [{ type: 'text', text }])
  assert.notEqual(backgroundFollowupMessage(job).id, message.id)
  const failed = backgroundFollowupMessage(jobRecord(ID_A, 'failed', { isError: true }))
  assert.deepEqual(failed.source, {
    kind: 'tool-jobs', form: 'notice', summary: `Google background search ${ID_A} ended with status failed`,
  })
})

test('failure notification is explicit that pending work did not complete', () => {
  const failed = {
    ...jobRecord(ID_A, 'failed', { isError: true, content: [], structuredContent: { error: { code: 'BACKGROUND_TIMEOUT', message: 'job exceeded budget', retryable: true } } }),
    error: { code: 'BACKGROUND_TIMEOUT', message: 'job exceeded budget' },
  }
  const text = formatBackgroundNotification(failed)
  assert.match(text, /AUTOMATIC BACKGROUND SEARCH FAILURE/)
  assert.match(text, /status failed/)
  assert.match(text, /BACKGROUND_TIMEOUT: job exceeded budget/)
  assert.match(text, /pending redirects\/extraction in this job were not completed/)
  assert.match(text, /do not claim this job completed/)
  assert.doesNotMatch(text, /has completed/)
  assert.match(formatBackgroundNotification({ ...jobRecord(ID_A, 'interrupted'), result: { isError: true, structuredContent: { error: { code: 'BACKGROUND_INTERRUPTED', message: 'restart' } } } }), /BACKGROUND_INTERRUPTED: restart/)
})

test('tracks the originating idle agent, waits for completion, then wakes it with hidden context once and acknowledges', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin')
    ctx.agents.set(agent.id, agent)
    const log = capture()
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: log.logger })
    const stop = delivery.start()
    try {
      await writeJob(dir, jobRecord(ID_A, 'running'))
      ctx.emitToolResult(runningEvent(ID_A), canonicalRunning(ID_A))
      await until(() => existsSync(path.join(dir, `${ID_A}.owner`)))
      assert.equal(delivery.tracked.get(ID_A)?.sessionId, 'session-origin')
      assert.deepEqual(JSON.parse(await readFile(path.join(dir, `${ID_A}.owner`), 'utf8')).session_id, 'session-origin')
      assert.match(JSON.parse(await readFile(path.join(dir, `${ID_A}.owner`), 'utf8')).tool, /search_parallel$/)
      await sleep(50)
      assert.equal(agent.calls.length, 0, 'running job is not delivered')
      assert.equal(existsSync(path.join(dir, `${ID_A}.ack`)), false)

      await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
      await until(() => agent.calls.length === 1 && existsSync(path.join(dir, `${ID_A}.ack`)) && !delivery.tracked.has(ID_A))
      const call = agent.calls[0]
      assert.equal(call.role, 'user')
      assert.equal(call.source.kind, 'tool-jobs')
      assert.equal(call.source.form, 'notice')
      assert.deepEqual(agent.methods, ['followup'], 'an idle owner needs a follow-up wake')
      assert.match(call.content[0].text, /EARLY PAGE FULL EXTRACT/)
      assert.match(call.content[0].text, new RegExp(`job ${ID_A}`))
      const ack = JSON.parse(await readFile(path.join(dir, `${ID_A}.ack`), 'utf8'))
      assert.equal(ack.via, 'host-followup')
      assert.equal(ack.session_id, 'session-origin')
      await sleep(70)
      assert.equal(agent.calls.length, 1, 'ack suppresses duplicate follow-ups')
      assert.deepEqual(log.error, [])
      assert.ok(log.log.some(line => line.includes(`delivered ${ID_A}`)))
    } finally { stop() }
  })
})

test('a busy owner receives quiet next-step injection without a new wake turn', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin', 'running')
    ctx.agents.set(agent.id, agent)
    const log = capture()
    await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
    await writeFile(path.join(dir, `${ID_A}.owner`), JSON.stringify({ session_id: 'session-origin', tool: 'search_parallel' }))
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: log.logger })
    const stop = delivery.start()
    try {
      await until(() => agent.calls.length === 1 && existsSync(path.join(dir, `${ID_A}.ack`)) && !delivery.tracked.has(ID_A))
      assert.deepEqual(agent.methods, ['inject'], 'busy owner must be injected, never followed up')
      const call = agent.calls[0]
      assert.equal(call.role, 'user')
      assert.deepEqual(call.source, {
        kind: 'tool-jobs', form: 'notice', summary: `Google background search ${ID_A} completed with the full result`,
      })
      assert.notEqual(call.source.kind, 'user')
      assert.match(call.content[0].text, /EARLY PAGE FULL EXTRACT/)
      assert.match(call.content[0].text, /LATE PAGE BODY/)
      assert.ok(log.log.some(line => line.includes(`delivered ${ID_A}`) && line.includes('via inject')))
      assert.deepEqual(log.error, [])
    } finally { stop() }
  })
})

test('startup scans owner sidecars so a plugin reload still delivers the same session', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin')
    ctx.agents.set(agent.id, agent)
    const firstLog = capture()
    const first = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: firstLog.logger })
    const stopFirst = first.start()
    await writeJob(dir, jobRecord(ID_A, 'running'))
    ctx.emitToolResult(runningEvent(ID_A), canonicalRunning(ID_A))
    await until(() => existsSync(path.join(dir, `${ID_A}.owner`)))
    stopFirst()
    assert.equal(agent.calls.length, 0)
    await writeJob(dir, jobRecord(ID_A, 'complete', fullResult('BODY FROM ORIGINAL JOB')))

    const secondLog = capture()
    const second = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: secondLog.logger })
    const stopSecond = second.start()
    try {
      await until(() => agent.calls.length === 1 && !second.tracked.has(ID_A))
      assert.match(agent.calls[0].content[0].text, /BODY FROM ORIGINAL JOB/)
      assert.ok(existsSync(path.join(dir, `${ID_A}.ack`)))
      assert.deepEqual(secondLog.error, [])
    } finally { stopSecond() }
  })
})

test('a manually acknowledged job is not delivered again', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin')
    ctx.agents.set(agent.id, agent)
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: capture().logger })
    const stop = delivery.start()
    try {
      await writeJob(dir, jobRecord(ID_A, 'running'))
      ctx.emitToolResult(runningEvent(ID_A), canonicalRunning(ID_A))
      await until(() => delivery.tracked.has(ID_A))
      await writeFile(path.join(dir, `${ID_A}.ack`), JSON.stringify({ via: 'manual-collect' }))
      await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
      await until(() => !delivery.tracked.has(ID_A))
      await sleep(60)
      assert.equal(agent.calls.length, 0)
      assert.equal(JSON.parse(await readFile(path.join(dir, `${ID_A}.ack`), 'utf8')).via, 'manual-collect')
    } finally { stop() }
  })
})

test('missing agent keeps the job pending; resume wakes it later', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: capture().logger })
    await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
    await writeFile(path.join(dir, `${ID_A}.owner`), JSON.stringify({ session_id: 'not-yet-resumed', tool: 'search_parallel' }))
    const stop = delivery.start()
    try {
      await until(() => delivery.tracked.has(ID_A))
      await sleep(55)
      assert.ok(delivery.tracked.has(ID_A))
      assert.equal(existsSync(path.join(dir, `${ID_A}.ack`)), false, 'no ack is burned while the session is absent')
      const agent = fakeAgent('not-yet-resumed')
      ctx.agents.set(agent.id, agent)
      await until(() => agent.calls.length === 1 && !delivery.tracked.has(ID_A))
      assert.match(agent.calls[0].content[0].text, /EARLY PAGE FULL EXTRACT/)
    } finally { stop() }
  })
})

test('two Host instances racing for one owner result in exactly one follow-up', async () => {
  await withDir(async dir => {
    const ctxA = new FakeCtx()
    const ctxB = new FakeCtx()
    const agentA = fakeAgent('session-origin')
    const agentB = fakeAgent('session-origin')
    ctxA.agents.set(agentA.id, agentA)
    ctxB.agents.set(agentB.id, agentB)
    await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
    await writeFile(path.join(dir, `${ID_A}.owner`), JSON.stringify({ session_id: 'session-origin', tool: 'search_parallel' }))
    const a = new BackgroundDelivery(ctxA, { resolveDir: () => dir, intervalMs: 12, logger: capture().logger })
    const b = new BackgroundDelivery(ctxB, { resolveDir: () => dir, intervalMs: 12, logger: capture().logger })
    const stopA = a.start()
    const stopB = b.start()
    try {
      await until(() => agentA.calls.length + agentB.calls.length === 1)
      await sleep(75)
      assert.equal(agentA.calls.length + agentB.calls.length, 1)
      assert.equal(a.tracked.size + b.tracked.size, 0)
      assert.equal(JSON.parse(await readFile(path.join(dir, `${ID_A}.ack`), 'utf8')).via, 'host-followup')
    } finally { stopA(); stopB() }
  })
})

test('rejected follow-up rolls back its ack and is retried without duplicating a delivery', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin')
    let attempts = 0
    agent.followup = (message) => {
      attempts++
      if (attempts === 1) return new Promise((_, reject) => setTimeout(() => reject(new Error('agent busy')), 15))
      agent.calls.push(message)
      return Promise.resolve(true)
    }
    ctx.agents.set(agent.id, agent)
    const log = capture()
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, logger: log.logger })
    const stop = delivery.start()
    try {
      await writeJob(dir, jobRecord(ID_A, 'running'))
      ctx.emitToolResult(runningEvent(ID_A), canonicalRunning(ID_A))
      await until(() => existsSync(path.join(dir, `${ID_A}.owner`)))
      await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
      await until(() => attempts === 2 && agent.calls.length === 1 && !delivery.tracked.has(ID_A) && existsSync(path.join(dir, `${ID_A}.ack`)))
      assert.equal(attempts, 2)
      assert.ok(log.error.some(line => line.includes('follow-up for') && line.includes('agent busy')), 'first rejection was reported for retry')
      assert.equal(JSON.parse(await readFile(path.join(dir, `${ID_A}.ack`), 'utf8')).via, 'host-followup')
      await sleep(60)
      assert.equal(attempts, 2)
      assert.equal(agent.calls.length, 1)
    } finally { stop() }
  })
})

test('backgroundDelivery=false defers wake-up until enabled, while still remembering the owner', async () => {
  await withDir(async dir => {
    const ctx = new FakeCtx()
    const agent = fakeAgent('session-origin')
    ctx.agents.set(agent.id, agent)
    let enabled = false
    const delivery = new BackgroundDelivery(ctx, { resolveDir: () => dir, intervalMs: 12, isEnabled: () => enabled, logger: capture().logger })
    const stop = delivery.start()
    try {
      await writeJob(dir, jobRecord(ID_A, 'running'))
      ctx.emitToolResult(runningEvent(ID_A), canonicalRunning(ID_A))
      await until(() => existsSync(path.join(dir, `${ID_A}.owner`)))
      await writeJob(dir, jobRecord(ID_A, 'complete', fullResult()))
      await sleep(65)
      assert.equal(agent.calls.length, 0)
      assert.equal(existsSync(path.join(dir, `${ID_A}.ack`)), false)
      assert.equal(delivery.tracked.has(ID_A), true)
      enabled = true
      await until(() => agent.calls.length === 1 && !delivery.tracked.has(ID_A))
      assert.ok(existsSync(path.join(dir, `${ID_A}.ack`)))
    } finally { stop() }
  })
})
