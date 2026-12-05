// Static surface check for the google-surf MCP server: research instructions,
// tool schemas, and policy text in tool descriptions. No search is performed.
//
//   node tools/probe-mcp-surface.mjs
import { mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

// Point SURF_PKG_ROOT at an installed package root that has node_modules
// (`npm install` inside third_party/google-surf-mcp/ produces one) or at an MCP install.
const root = process.env.SURF_PKG_ROOT
  ?? fileURLToPath(new URL('../third_party/google-surf-mcp/', import.meta.url))
const sdkBase = path.join(root, 'node_modules', '@modelcontextprotocol', 'sdk', 'dist', 'esm', 'client')
// The repo root holds build/; a host MCP install nests the package under node_modules/.
const cliPath = [
  path.join(root, 'build', 'cli.js'),
  path.join(root, 'node_modules', 'google-surf-mcp', 'build', 'cli.js'),
].find(candidate => existsSync(candidate))
if (cliPath === undefined)
  throw new Error(`no build/cli.js under ${root}; set SURF_PKG_ROOT`)
const { Client } = await import(pathToFileURL(path.join(sdkBase, 'index.js')).href)
const { StdioClientTransport } = await import(pathToFileURL(path.join(sdkBase, 'stdio.js')).href)

const profileDir = await mkdtemp(path.join(tmpdir(), 'mcp-surface-'))
const transport = new StdioClientTransport({
  command: process.execPath,
  args: [cliPath],
  cwd: profileDir,
  stderr: 'ignore',
  env: {
    ...process.env,
    SURF_PROFILE_ROOT: profileDir,
    SURF_RESEARCH: 'false',
    SURF_SEARCH_PROVIDER: 'browser',
    SURF_SCHOLAR_PROVIDER: 'browser',
  },
})
const client = new Client({ name: 'surface-probe', version: '1.0.0' }, { capabilities: {} })

const checks = []
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}

try {
  await client.connect(transport)
  const instructions = client.getInstructions() ?? ''
  check('initialize returns research instructions', instructions.length > 1000, `${instructions.length} chars`)
  for (const [label, needle] of [
    ['Google-only policy', /one live provider only: Google|Google only|only Google/i],
    ['depth planning', /pages|crawl deeper|SERP page/i],
    ['evidence rules', /snippets are discovery hints|not verified evidence/i],
    ['link discovery', /outbound_links|link discovery/i],
    ['requirements contract', /requirements|research_contract/i],
    ['stopping rule', /stop when|stopping/i],
  ]) {
    check(`instructions: ${label}`, needle.test(instructions))
  }

  const { tools } = await client.listTools()
  const byName = new Map(tools.map(tool => [tool.name, tool]))
  check('tools/list has search + search_parallel + extract',
    ['search', 'search_parallel', 'extract'].every(name => byName.has(name)),
    tools.map(tool => tool.name).join(','))

  const schemaProps = (name) => Object.keys(byName.get(name)?.inputSchema?.properties ?? {})
  const searchProps = schemaProps('search')
  check('search exposes pages 1-5', searchProps.includes('pages')
    && byName.get('search').inputSchema.properties.pages.minimum === 1
    && byName.get('search').inputSchema.properties.pages.maximum === 5, searchProps.join(','))
  check('search exposes extract_mode', searchProps.includes('extract_mode'))
  check('search exposes requirements', searchProps.includes('requirements'))
  const parallelProps = schemaProps('search_parallel')
  check('search_parallel exposes queries + requirements + research_goal',
    ['queries', 'requirements', 'research_goal'].every(key => parallelProps.includes(key)), parallelProps.join(','))
  const extractProps = schemaProps('extract')
  check('extract exposes body_handle + exclude_spans + query',
    ['body_handle', 'exclude_spans', 'query'].every(key => extractProps.includes(key)), extractProps.join(','))

  const resultSchema = JSON.stringify(byName.get('search')?.outputSchema ?? {})
  check('search output schema describes link fields',
    resultSchema.includes('outbound_links') && resultSchema.includes('outbound_link_counts'))
  const extractSchema = JSON.stringify(byName.get('extract')?.outputSchema ?? {})
  check('extract output schema describes link fields', extractSchema.includes('outbound_links'))

  const descriptions = Object.fromEntries(tools.map(tool => [tool.name, tool.description ?? '']))
  for (const tool of ['search', 'search_parallel', 'extract']) {
    check(`${tool} description carries the research policy`,
      /Research policy/i.test(descriptions[tool]) && descriptions[tool].length > 1200,
      `${descriptions[tool].length} chars`)
  }
}
finally {
  await client.close()
  await rm(profileDir, { recursive: true, force: true })
}

const failed = checks.filter(item => !item.ok)
console.log(`\n${checks.length - failed.length} passed, ${failed.length} failed`)
if (failed.length) {
  console.log('failed:', failed.map(item => item.name).join(' | '))
  process.exitCode = 1
}
