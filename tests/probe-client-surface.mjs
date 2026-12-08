import assert from 'node:assert/strict'

let factory

globalThis.window = {
  __ModuleLoader__: {
    load(options) {
      factory = options.factory
    },
  },
}

globalThis.document = {
  getElementById() {
    return null
  },
  createElement() {
    return {
      id: '',
      textContent: '',
      remove() {},
    }
  },
  head: {
    appendChild() {},
  },
}

await import('../client.js')

assert.equal(typeof factory, 'function', 'client module must register a factory')

const React = {
  createElement() {
    return {}
  },
  useState() {
    return [false, () => {}]
  },
}

const plugin = factory((id) => {
  assert.equal(id, 'react')
  return React
})

assert.deepEqual(plugin.inject, ['slots'])
assert.equal(typeof plugin.apply, 'function')

const keys = []
const ctx = {
  effect(run) {
    const cleanup = run()
    assert.equal(typeof cleanup, 'function', 'style effect must return cleanup')
  },
  slots: {
    inject(name, register) {
      assert.equal(name, 'tool.call.toolview')
      register()
    },
    register(options) {
      assert.equal(options.name, 'tool.call.toolview')
      keys.push(options.key)
      return {}
    },
  },
}

plugin.apply(ctx)

assert.equal(keys.length, 10, 'five tools must register for both naming forms')
for (const tool of ['search', 'search_parallel', 'extract', 'scholar_search', 'health']) {
  assert.ok(keys.includes(`mcp__search-search-search__${tool}`), `missing double-underscore key for ${tool}`)
  assert.ok(keys.includes(`mcp_search-search-search_${tool}`), `missing single-underscore key for ${tool}`)
}

console.log(`client surface: ${keys.length} toolview keys registered`)
