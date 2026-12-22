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
  createElement(type, props, ...children) {
    return { type, props: { ...props, children } }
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
const components = []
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
    register(options, component) {
      assert.equal(options.name, 'tool.call.toolview')
      assert.equal(typeof component, 'function', 'each row must have a component')
      keys.push(options.key)
      components.push(component)
      return {}
    },
  },
}

plugin.apply(ctx)

    assert.equal(keys.length, 12, 'six tools must register for both naming forms')
    for (const tool of ['search', 'search_parallel', 'search_background', 'extract', 'scholar_search', 'health']) {
  assert.ok(keys.includes(`mcp__search-search-search__${tool}`), `missing double-underscore key for ${tool}`)
  assert.ok(keys.includes(`mcp_search-search-search_${tool}`), `missing single-underscore key for ${tool}`)
}

const row = components[0]({
  block: { argsRaw: '{"query":"DeepSeek Harness plugin market"}' },
  toolName: 'mcp__search-search-search__search',
})
assert.equal(typeof row, 'object', 'the row component must render')
assert.equal(row.type, 'div')
assert.equal(row.props.className, 'sss-card')

console.log(`client surface: ${keys.length} toolview keys registered, row renders`)
