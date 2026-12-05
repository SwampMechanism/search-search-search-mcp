// Unit checks for the research requirement contract: status transitions must stay
// honest when Google degrades some groups, and a real gap must never be reported
// as "inspect degradation" with nothing to inspect.
//
//   node tools/test-research-contract.mjs [buildDir]
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const buildDir = process.env.SURF_BUILD_DIR
  ?? fileURLToPath(new URL('../third_party/google-surf-mcp/build/', import.meta.url))
const { requirementContract } = await import(pathToFileURL(join(buildDir, 'researchRequirements.js')).href)

const row = (url, { text = '', quality = 'full_text', title = '' } = {}) => ({
  url,
  title,
  description: text,
  content: text,
  extraction_quality: quality,
  body_handle: `transient:${url}`,
  captured_hash: `hash-${url}`,
})

const checks = []
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}
const status = (contract, id) => contract.requirements.find(item => item.id === id)?.status
const action = (contract, id) => contract.next_actions.find(item => item.requirement_id === id)

const sqliteGroup = {
  query: 'sqlite wal checkpoint starvation',
  results: [
    row('https://sqlite.org/wal.html', { text: 'Checkpoint starvation happens when a read transaction stays open and the WAL file cannot be reset by a checkpoint.', title: 'Write-Ahead Logging' }),
    row('https://sqlite.org/c3ref/wal_checkpoint.html', { text: 'The checkpoint interface transfers WAL content into the database file and resets the log.', title: 'Checkpoint a database' }),
  ],
}
const cleanGroup = {
  query: 'sqlite write ahead logging checkpoint',
  results: [row('https://sqlite.org/wal.html', { text: 'WAL readers do not block writers and writers do not block readers; disk I/O is sequential.', title: 'Write-Ahead Logging' })],
}
const degradedGroup = {
  query: 'zebra striping accessibility',
  degraded_reasons: ['verification_required:3'],
  results: [row('https://sqlite.org/wal.html', { text: 'WAL readers do not block writers.', title: 'Write-Ahead Logging' })],
}
const errorGroup = { query: 'blocked query', error: 'verification_required', results: [] }
const emptyGroup = { query: 'empty query', results: [] }

// 1. covered requirement on a clean run is evidence, not a gap.
{
  const contract = requirementContract([sqliteGroup, cleanGroup], [
    { id: 'wal', text: 'how checkpoint starvation works in sqlite wal', query_indices: [0, 1] },
  ], 'req-1')
  check('covered requirement -> candidate_evidence', status(contract, 'wal') === 'candidate_evidence', status(contract, 'wal'))
  check('covered requirement is not unresolved', !contract.unresolved.includes('wal'), contract.unresolved.join(','))
  check('covered requirement has no gap entry', !contract.gaps.some(gap => gap.requirement_id === 'wal'))
  check('covered requirement points at captured passages',
    action(contract, 'wal')?.kind === 'inspect_captured_passages' && Boolean(action(contract, 'wal')?.evidence_id), action(contract, 'wal')?.kind)
}

// 2. absent requirement on a clean run stays a real gap.
{
  const contract = requirementContract([sqliteGroup, cleanGroup], [{ id: 'zebra', text: 'define zebra striping in tables' }], 'req-2')
  check('absent requirement -> missing', status(contract, 'zebra') === 'missing', status(contract, 'zebra'))
  check('absent requirement asks for a new search', action(contract, 'zebra')?.kind === 'search_missing_aspect', action(contract, 'zebra')?.kind)
  check('absent requirement listed as unresolved', contract.unresolved.includes('zebra'), contract.unresolved.join(','))
}

// 3. regression: a degraded group must not conceal an absence of evidence.
{
  const contract = requirementContract([degradedGroup], [{ id: 'zebra', text: 'define zebra striping in tables' }], 'req-3')
  check('absent requirement with degraded groups -> still missing', status(contract, 'zebra') === 'missing', status(contract, 'zebra'))
  check('absent requirement keeps search action under degradation',
    action(contract, 'zebra')?.kind === 'search_missing_aspect', action(contract, 'zebra')?.kind)
}

// 4. matched evidence in a degraded group is flagged for inspection with an id.
{
  const contract = requirementContract([degradedGroup], [{ id: 'wal', text: 'wal readers do not block writers', query_indices: [0] }], 'req-4')
  check('matched evidence under degradation -> degraded', status(contract, 'wal') === 'degraded', status(contract, 'wal'))
  check('degraded match carries an evidence id', Boolean(action(contract, 'wal')?.evidence_id), JSON.stringify(action(contract, 'wal')))
  check('degraded match stays unresolved', contract.unresolved.includes('wal'))
}

// 5. degradation in one group must not contaminate a requirement scoped elsewhere.
{
  const contract = requirementContract([degradedGroup, sqliteGroup], [
    { id: 'wal', text: 'checkpoint starvation with an open read transaction', query_indices: [1] },
  ], 'req-5')
  check('scoping ignores unrelated degraded groups', status(contract, 'wal') === 'candidate_evidence', status(contract, 'wal'))
}

// 6. a group that failed outright cannot prove absence.
{
  const contract = requirementContract([errorGroup], [{ id: 'wal', text: 'checkpoint starvation', query_indices: [0] }], 'req-6')
  check('failed retrieval -> degraded, not missing', status(contract, 'wal') === 'degraded', status(contract, 'wal'))
}

// 7. empty groups behave like failed groups.
{
  const contract = requirementContract([emptyGroup], [{ id: 'wal', text: 'checkpoint starvation' }], 'req-7')
  check('empty retrieval -> degraded, not missing', status(contract, 'wal') === 'degraded', status(contract, 'wal'))
}

// 8. contract identity and evidence plumbing stay intact.
{
  const contract = requirementContract([sqliteGroup], [{ id: 'wal', text: 'wal file reset by checkpoint', query_indices: [0] }], 'req-8')
  check('request id echoed', contract.request_id === 'req-8', String(contract.request_id))
  check('build identity present', /^[0-9a-f]{64}$/.test(String(contract.build_id)) && /^[0-9a-f]{64}$/.test(String(contract.schema_hash)))
  check('evidence references stay in range',
    contract.evidence.every(item => item.query_index === 0 && item.result_index >= 0 && item.result_index < sqliteGroup.results.length),
    JSON.stringify(contract.evidence))
  check('assessment is lexical, not semantic', contract.assessment === 'lexical_candidates_only', contract.assessment)
}

const failed = checks.filter(item => !item.ok)
console.log(`\n${checks.length - failed.length} passed, ${failed.length} failed`)
if (failed.length) {
  console.log('failed:', failed.map(item => item.name).join(' | '))
  process.exitCode = 1
}
