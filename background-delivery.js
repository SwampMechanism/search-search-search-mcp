/**
 * Automatic delivery of completed progressive Google searches in DeepSeek
 * Harness.
 *
 * The MCP server finishes the original in-flight search and writes the shaped
 * final response to a durable job file. This Host-side companion only watches
 * jobs that originated in a live agent session, then delivers the final result
 * back to that SAME agent as model-facing background-job context, not as a new
 * user prompt. A busy agent receives it in its next step; an idle agent is
 * woken without presenting a user-authored bubble. It never calls a search tool
 * or starts a second MCP process. A small `.ack` sidecar claimed atomically
 * makes automatic delivery and manual `search_background(action=collect)`
 * mutually exclusive.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { open, readdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const JOB_ID = /^sssb_[a-z0-9]+_[a-f0-9]+$/
const SEARCH_TOOLS = new Set(['search', 'search_parallel'])
const TERMINAL = new Set(['complete', 'failed', 'interrupted'])

function shortToolName(name) {
  return String(name ?? '').split('__').pop()
}

/** Return structuredContent from a Harness tool outcome or raw MCP response. */
export function structuredContentOf(result) {
  if (!result || typeof result !== 'object') return undefined
  const value = result.value && typeof result.value === 'object' ? result.value : result
  return value.structuredContent ?? result.structuredContent
}

/**
 * Extract running search jobs from a final tools/result event. Only the two
 * search tools with a live agent and a successful response carry jobs.
 */
export function runningJobsFromResult(exec, result) {
  const tool = shortToolName(exec?.name ?? exec?.tool)
  if (!SEARCH_TOOLS.has(tool)) return []
  const value = result?.value && typeof result.value === 'object' ? result.value : result
  if (result?.isError || value?.isError) return []
  const data = structuredContentOf(result)
  const jobs = Array.isArray(data?.background?.jobs) ? data.background.jobs : []
  const agentId = exec?.agent?.id
  if (agentId === undefined || agentId === null || String(agentId) === '') return []
  return jobs
    .filter((job) => job && JOB_ID.test(String(job.job_id)) && job.status === 'running')
    .map((job) => ({ job_id: String(job.job_id), tool, session_id: String(agentId) }))
}

function jsonBlock(value) {
  return '```json\n' + JSON.stringify(value, null, 2) + '\n```'
}

function requestSummary(job) {
  const request = job.request && typeof job.request === 'object' ? job.request : {}
  return request.queries ?? request.query ?? request
}

/**
 * Build the hidden context message for a terminal job. Its transport role is
 * `user` (the model-facing channel used by DSH for injected context), while
 * its source is a background-job notice rather than user-authored input. The
 * final payload is a complete shaped MCP response (not a delta): it also
 * contains extraction for rows already visible in the early partial answer.
 */
function backgroundNoticeSummary(job) {
  const id = String(job.id ?? job.job_id ?? 'unknown')
  return job.status === 'complete'
    ? `Google background search ${id} completed with the full result`
    : `Google background search ${id} ended with status ${job.status}`
}

export function formatBackgroundNotification(job) {
  const id = String(job.id ?? job.job_id ?? 'unknown')
  const result = job.result
  const data = structuredContentOf(result)
  const failed = job.status !== 'complete' || result?.isError === true
  const error = job.error ?? data?.error
  const initial = job.initial && typeof job.initial === 'object' ? job.initial : {}
  const initialLine = `The early partial answer already gave ${initial.resolved_results ?? 'some'} ready direct result(s)` +
    ` and reported ${initial.pending_links ?? 'some'} pending link(s)` +
    (initial.pending_extractions ? `; extraction (${initial.extraction_mode ?? 'requested'}) was still pending.` : '.')
  const requestBlock = jsonBlock(requestSummary(job))
  if (failed) {
    const errorLine = error ? `${error.code ?? 'BACKGROUND_ERROR'}: ${error.message ?? ''}` : 'the background search returned an error response'
    return [
      '[AUTOMATIC BACKGROUND SEARCH FAILURE — not a new user request]',
      '',
      `The Google search job ${id} you started earlier (tool: ${job.tool ?? 'search'}) ended with status ${job.status}.`,
      `Error: ${errorLine}`,
      initialLine,
      'The already returned rows remain usable, but the pending redirects/extraction in this job were not completed. Do not repeat the search blindly and do not claim this job completed; continue with what you have or use the error to decide the next step.',
      '',
      'Original request:',
      requestBlock,
      '',
      'Background job error payload:',
      jsonBlock(data ?? result ?? { error }),
    ].join('\n')
  }
  return [
    '[AUTOMATIC BACKGROUND SEARCH RESULT — continuation, not a new user request]',
    '',
    `The Google search job ${id} you started earlier (tool: ${job.tool ?? 'search'}) has completed in the same MCP process.`,
    'This is the remaining information from that same search. Do not repeat the Google query. Use the finished payload to continue your earlier work and give the user an updated answer when appropriate.',
    initialLine,
    'The final payload below is complete for this job. It contains ALL result groups and rows for the original request, including extracted page text for the early rows when extraction was requested. Check meta.extraction for what was actually extracted; snippets remain discovery hints. Prefer reading the extracted content already provided, and state any remaining extraction failures or truncation accurately.',
    '',
    'Original request:',
    requestBlock,
    '',
    'Finished structured MCP payload:',
    jsonBlock(data ?? result ?? { error: 'background job completed without a payload' }),
  ].join('\n')
}

/**
 * A non-user background notice understood by the DSH Chat projection. The
 * durable role is `user` because that is the model-facing context channel;
 * `source.kind !== "user"` keeps it out of the user's own message bubbles.
 */
export function backgroundFollowupMessage(job) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: formatBackgroundNotification(job) }],
    source: { kind: 'tool-jobs', form: 'notice', summary: backgroundNoticeSummary(job) },
  }
}

export class BackgroundDelivery {
  constructor(ctx, { resolveDir, isEnabled = () => true, intervalMs = 300, logger = console } = {}) {
    this.ctx = ctx
    this.resolveDir = resolveDir
    this.isEnabled = isEnabled
    this.intervalMs = intervalMs
    this.logger = logger
    this.tracked = new Map()
    this.scannedDir = undefined
    this.timer = undefined
    this.busy = false
    this.offResult = undefined
  }

  start() {
    this.timer = setInterval(() => { void this.tick() }, this.intervalMs)
    this.timer.unref?.()
    this.offResult = this.ctx.on?.('tools/result', (exec, result) => {
      void this.observe(exec, result).catch((error) => this.report('could not track background job', error))
    })
    void this.tick()
    return () => this.stop()
  }

  stop() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    try {
      this.offResult?.()
    } catch { /* disposal is best-effort */ }
    this.offResult = undefined
  }

  report(prefix, error) {
    const message = error instanceof Error ? error.message : String(error)
    ;(this.logger.error ?? this.logger.log ?? (() => {}))(`[search-search-search-mcp background] ${prefix}: ${message}`)
  }

  /** Record the originating agent and persist its owner sidecar for reloads. */
  async observe(exec, result) {
    const dir = this.resolveDir()
    if (!dir) return
    for (const job of runningJobsFromResult(exec, result)) {
      if (!this.tracked.has(job.job_id)) {
        this.tracked.set(job.job_id, {
          id: job.job_id, dir, sessionId: job.session_id, tool: job.tool, failures: 0, delivering: false,
        })
      }
      await this.writeOwner(dir, job)
    }
  }

  async writeOwner(dir, job) {
    mkdirSync(dir, { recursive: true })
    const target = path.join(dir, `${job.job_id}.owner`)
    try {
      await writeFile(target, JSON.stringify({
        session_id: job.session_id, tool: job.tool, created_at: new Date().toISOString(), host_pid: process.pid,
      }), { encoding: 'utf8', flag: 'wx' })
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }

  async scanOwnerFiles(dir) {
    let names
    try {
      names = await readdir(dir)
    } catch (error) {
      if (error.code !== 'ENOENT') this.report(`could not scan ${dir}`, error)
      return
    }
    for (const name of names) {
      if (!name.endsWith('.owner')) continue
      const id = name.slice(0, -'.owner'.length)
      if (!JOB_ID.test(id) || this.tracked.has(id) || existsSync(path.join(dir, `${id}.ack`))) continue
      try {
        const owner = JSON.parse(await readFile(path.join(dir, name), 'utf8'))
        if (owner.session_id === undefined || owner.session_id === null || String(owner.session_id) === '') continue
        this.tracked.set(id, {
          id, dir, sessionId: String(owner.session_id), tool: shortToolName(owner.tool), failures: 0, delivering: false,
        })
      } catch (error) {
        this.report(`could not read owner for ${id}`, error)
      }
    }
  }

  async tick() {
    if (this.busy) return
    this.busy = true
    try {
      const dir = this.resolveDir()
      if (dir && dir !== this.scannedDir) {
        this.scannedDir = dir
        await this.scanOwnerFiles(dir)
      }
      if (!this.isEnabled()) return
      for (const entry of [...this.tracked.values()]) {
        if (!this.tracked.has(entry.id) || entry.delivering) continue
        let job
        try {
          job = JSON.parse(await readFile(path.join(entry.dir, `${entry.id}.job.json`), 'utf8'))
        } catch (error) {
          if (error.code === 'ENOENT') this.tracked.delete(entry.id)
          else this.report(`could not read job ${entry.id}`, error)
          continue
        }
        if (!TERMINAL.has(job.status)) continue
        await this.deliver(entry, job)
      }
    } finally {
      this.busy = false
    }
  }

  async claim(entry) {
    mkdirSync(entry.dir, { recursive: true })
    const target = path.join(entry.dir, `${entry.id}.ack`)
    let handle
    try {
      handle = await open(target, 'wx')
      await handle.writeFile(JSON.stringify({
        at: new Date().toISOString(), pid: process.pid, via: 'host-followup', session_id: entry.sessionId,
      }))
      return true
    } catch (error) {
      if (error.code === 'EEXIST') return false
      await unlink(target).catch(() => {})
      throw error
    } finally {
      await handle?.close().catch(() => {})
    }
  }

  async rollback(entry, error) {
    await unlink(path.join(entry.dir, `${entry.id}.ack`)).catch(() => {})
    entry.delivering = false
    entry.failures = (entry.failures ?? 0) + 1
    if (!this.tracked.has(entry.id)) this.tracked.set(entry.id, entry)
    if (entry.failures === 1 || entry.failures % 20 === 0) {
      this.report(`follow-up for ${entry.id} failed (attempt ${entry.failures}); will retry`, error)
    }
  }

  async deliver(entry, job) {
    let agent
    try {
      agent = await this.ctx.agents?.get(entry.sessionId)
    } catch (error) {
      this.report(`could not resolve agent ${entry.sessionId} for ${entry.id}`, error)
      return
    }
    // Session may be resumed later. Leave the job tracked and unacknowledged.
    if (!agent) return
    let claimed
    try {
      claimed = await this.claim(entry)
    } catch (error) {
      this.report(`could not claim ${entry.id}`, error)
      return
    }
    if (!claimed) {
      this.tracked.delete(entry.id)
      return
    }
    const message = backgroundFollowupMessage(job)
    // DSH's native completion-notice policy: a busy owner receives context in
    // its next step without a wake; an idle owner needs a wake, but the notice
    // source keeps it rendered as a job trigger rather than a user message.
    const method = agent.status === 'running' ? 'inject' : 'followup'
    let pending
    try {
      if (typeof agent[method] !== 'function') throw new Error(`live agent has no ${method}(message) method`)
      pending = agent[method](message)
    } catch (error) {
      await this.rollback(entry, error)
      return
    }
    if (pending && typeof pending.then === 'function') {
      entry.delivering = true
      pending.then((accepted) => {
        if (accepted === false) {
          void this.rollback(entry, new Error(`agent.${method} rejected the background notice`))
          return
        }
        entry.delivering = false
        this.tracked.delete(entry.id)
        ;(this.logger.log ?? (() => {}))(`[search-search-search-mcp background] delivered ${entry.id} (${job.status}) to session ${entry.sessionId} via ${method}`)
      }, (error) => { void this.rollback(entry, error) })
    } else {
      this.tracked.delete(entry.id)
      ;(this.logger.log ?? (() => {}))(`[search-search-search-mcp background] delivered ${entry.id} (${job.status}) to session ${entry.sessionId} via ${method}`)
    }
  }
}
