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
// (`npm install` inside third_party/search-engine/ produces one) or at an MCP install.
const root = process.env.SURF_PKG_ROOT
  ?? fileURLToPath(new URL('../third_party/search-engine/', import.meta.url))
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
  check('initialize returns compact search instructions', instructions.length > 1000 && instructions.length <= 1400, `${instructions.length} chars`)
  check('default instructions omit inactive research tools',
    !/project_memory|Auto Ontology|ontology_terms/.test(instructions))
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
  const extractRequired = byName.get('extract').inputSchema.required ?? []
  check('extract schema allows body_handle-only reuse without requiring url',
    !extractRequired.includes('url') && !extractRequired.includes('body_handle'), extractRequired.join(','))
  const staleHandle = await client.callTool({ name: 'extract', arguments: { body_handle: 'transient:stale-probe-handle' } })
  check('handle-only extract passes MCP input validation and reaches the engine cache',
    staleHandle.isError === true && staleHandle.structuredContent?.error?.code === 'INVALID_ARGUMENT'
      && /body_handle expired/.test(staleHandle.structuredContent?.error?.message ?? ''),
    staleHandle.structuredContent?.error?.message ?? String(staleHandle.content?.[0]?.text))

  const resultSchema = JSON.stringify(byName.get('search')?.outputSchema ?? {})
  check('search output schema describes link fields',
    resultSchema.includes('outbound_links') && resultSchema.includes('outbound_link_counts'))
  const extractSchema = JSON.stringify(byName.get('extract')?.outputSchema ?? {})
  check('extract output schema describes link fields', extractSchema.includes('outbound_links'))
  check('output schemas declare bounded-link disclosure + snippet fallback',
    resultSchema.includes('outbound_links_omitted') && resultSchema.includes('summary_source')
    && extractSchema.includes('outbound_links_omitted') && extractSchema.includes('summary_source'))
  check('extract defaults to the bounded summary response',
    byName.get('extract').inputSchema.properties.response_content.default === 'summary')

  const descriptions = Object.fromEntries(tools.map(tool => [tool.name, tool.description ?? '']))
  // Policy prose lives once in server instructions. Each description starts
  // with a self-contained purpose line (the on-demand catalog shows only that
  // line, capped at 160 chars) and stays compact enough for eager clients.
  for (const tool of ['search', 'search_parallel', 'extract']) {
    const firstLine = descriptions[tool].split('\n')[0]
    const purpose = {
      search: /^Search Google for ranked/,
      search_parallel: /^Run 2-12 independent Google searches concurrently/,
      extract: /^Read a known public URL/,
    }[tool]
    check(`${tool} description has a concise catalog purpose`,
      purpose.test(firstLine) && firstLine.length <= 100
      && descriptions[tool].length >= 300 && descriptions[tool].length <= 1200,
      `${descriptions[tool].length} chars; first line ${firstLine.length}`)
  }
  check('inactive research broker prose stays out of default descriptions',
    ['search', 'search_parallel', 'extract', 'scholar_search'].every(tool =>
      !/Auto Ontology|Tree-sitter|ontology_terms|project_memory/.test(descriptions[tool])))
  const catalogLines = Object.entries(descriptions).map(([tool, description]) =>
    description.trim().split('\n')[0].replaceAll(/\s+/g, ' ').trim())
  check('all six on-demand catalog purposes stay at most 100 chars',
    catalogLines.length === 6 && catalogLines.every(line => line.length <= 100),
    catalogLines.map(line => line.length).join(','))
  check('on-demand catalog purpose text stays under 450 chars total',
    catalogLines.reduce((total, line) => total + line.length, 0) <= 450,
    `${catalogLines.reduce((total, line) => total + line.length, 0)} chars`)
  const modelVisible = instructions.length + tools.reduce((total, tool) =>
    total + (tool.description ?? '').length + JSON.stringify(tool.inputSchema ?? {}).length, 0)
  check('default model-visible instructions + descriptions + input schemas stay compact',
    modelVisible <= 13_000, `${modelVisible} chars (instructions ${instructions.length})`)
  // DSH's token meter prices a tool header at ceil(JSON chars / 4) + 4. Price the
  // same canonical entries and names the Harness registers, not just raw MCP text.
  const denseTokens = text => Math.ceil(text.length / 4)
  const canonicalEntries = tools.map(tool => ({
    name: `mcp__search-search-search__${tool.name}`,
    description: tool.description,
    parameters: tool.inputSchema,
  }))
  const serverTokens = Math.ceil(JSON.stringify(canonicalEntries).length / 4) + 4
  check('default server tool entries stay within 3000 DSH tokens',
    serverTokens <= 3000, `${serverTokens} tokens`)
  const sortedCatalogLines = [...tools].sort((a, b) => a.name < b.name ? -1 : 1).map(tool => {
    const first = tool.description.trim().split('\n')[0].replaceAll(/\s+/g, ' ').trim()
    const summary = first.length <= 160 ? first : first.slice(0, 157) + '...'
    return `- ${tool.name}: ${summary}`
  })
  const catalog = [
    '### On-demand tools from MCP server search-search-search',
    'These tools are not in your tool list. Before calling one, load it with mcp__search-search-search__load_tools.',
    sortedCatalogLines.join('\n'),
  ].join('\n\n')
  const loader = {
    name: 'mcp__search-search-search__load_tools',
    description: 'Add tools from MCP server search-search-search to your tool list. The system prompt lists them under "On-demand tools from MCP server search-search-search".',
    parameters: {
      type: 'object',
      properties: { tools: { type: 'array', description: 'Tool names exactly as that list shows them.', items: { type: 'string' } } },
      required: ['tools'],
    },
  }
  const startupTokens = denseTokens(instructions) + denseTokens(catalog) + denseTokens(JSON.stringify(loader))
  check('on-demand instructions + catalog + loader stay within 650 density tokens',
    startupTokens <= 650, `${startupTokens} tokens (instructions ${denseTokens(instructions)}, catalog ${denseTokens(catalog)}, loader ${denseTokens(JSON.stringify(loader))})`)
  check('description documents opt-in full links and summary fallback defaults',
    /response_content=summary is the default/.test(descriptions.extract)
    && /Explicit response_content=full returns up to max_chars/.test(descriptions.extract)
    && /url may be omitted for that reuse/.test(descriptions.extract)
    && /shared per query with search_parallel/.test(descriptions.search))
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
