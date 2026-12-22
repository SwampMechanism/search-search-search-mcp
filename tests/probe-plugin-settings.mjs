// Offline proof for the native plugin settings: Host schema and environment
// translation, live MCP re-registration on volatile edits, and the browser
// section's registration and controls. No Harness installation is required.
import assert from 'node:assert/strict'
import { DEFAULTS, Config, announceBundleRefresh, apply, buildMcpEnv, readConfig } from '../index.js'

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

const profile = {
  captchaAuto: true,
  captchaVisionUrl: 'http://127.0.0.1:11435/v1/chat/completions',
  captchaVisionModel: 'vision-test',
  captchaVisionKey: 'local',
  env: {
    SURF_HUMANLIKE_MODE: 'off',
    SURF_LLM_HEAL: 'false',
    SURF_CAPTCHA_CLASSIFY: 'on',
    SURF_CAPTCHA_MIN_CONF: '0.5',
    SURF_CAPTCHA_HEADLESS: 'off',
    SURF_CAPTCHA_TIMEOUT_MS: '80000',
    SURF_CAPTCHA_HUMAN_MS: '120000',
    SURF_CAPTCHA_VISION_TIMEOUT_MS: '12000',
    SURF_USE_POOL: 'false',
    SURF_NAV_TIMEOUT_MS: '24000',
    SURF_IDLE_CLOSE_MS: '300000',
    SURF_CACHE_TTL_SEARCH_MS: '900000',
    SURF_RATE_LIMIT_PER_MIN: '10',
    SURF_RATE_LIMIT_WAIT_MS: '90000',
    SURF_RESOLVE_CONCURRENCY: '3',
    SURF_RESOLVE_GATE_MS: '300',
    SURF_RESOLVE_BUDGET_MS: '90000',
    SURF_VERIFY_WAIT_MS: '45000',
    SURF_HEADLESS: 'false',
    SURF_ALLOW_PRIVATE: 'true',
    SURF_SITE_CHALLENGE_MS: '30000',
    SURF_CUSTOM_OVERRIDE: 'kept',
  },
}

const volatileFields = Object.keys(DEFAULTS)

await check('Config exposes every user-facing knob as a live schema field', () => {
  assert.equal(typeof Config, 'function')
  assert.equal(typeof Config.volatile, 'function')
  for (const field of volatileFields) {
    assert.equal(Config.dict[field]?.meta?.volatile, true, `${field} must be volatile`)
  }
  assert.equal(Config.dict.env.meta.volatile, undefined, 'legacy env map stays ordinary')
  const resolved = Config({})
  for (const field of volatileFields) assert.equal(resolved[field].get(), DEFAULTS[field], `${field} default`)
})

await check('existing profile resolves to the same effective server environment', () => {
  const cfg = Config(profile)
  const env = buildMcpEnv(cfg)
  assert.equal(env.SURF_CAPTCHA_AUTO, 'on')
  assert.equal(env.SURF_CAPTCHA_VISION_URL, profile.captchaVisionUrl)
  assert.equal(env.SURF_CAPTCHA_VISION_MODEL, 'vision-test')
  assert.equal(env.SURF_CAPTCHA_VISION_KEY, 'local')
  assert.equal(env.SURF_CAPTCHA_VISION_TIMEOUT_MS, '12000')
  assert.equal(env.SURF_CAPTCHA_CLASSIFY, 'on')
  assert.equal(env.SURF_CAPTCHA_MIN_CONF, '0.5')
  assert.equal(env.SURF_CAPTCHA_HEADLESS, 'off')
  assert.equal(env.SURF_CAPTCHA_TIMEOUT_MS, '80000')
  assert.equal(env.SURF_CAPTCHA_HUMAN_MS, '120000')
  assert.equal(env.SURF_HUMANLIKE_MODE, 'off')
  assert.equal(env.SURF_LLM_HEAL, 'false')
  assert.equal(env.SURF_USE_POOL, 'false')
  assert.equal(env.SURF_HEADLESS, 'false')
  assert.equal(env.SURF_ALLOW_PRIVATE, 'true')
  assert.equal(env.SURF_IDLE_CLOSE_MS, '300000')
  assert.equal(env.SURF_NAV_TIMEOUT_MS, '24000')
  assert.equal(env.SURF_RATE_LIMIT_PER_MIN, '10')
  assert.equal(env.SURF_RESOLVE_CONCURRENCY, '3')
  assert.equal(env.SURF_SITE_CHALLENGE_MS, '30000')
  assert.equal(env.SURF_CUSTOM_OVERRIDE, 'kept')
  assert.equal(env.SURF_SEARCH_PROVIDER, 'browser')
  assert.equal(env.SURF_SCHOLAR_PROVIDER, 'browser')
})

await check('a fresh profile keeps automatic CAPTCHA off and sends no vision endpoint', () => {
  const env = buildMcpEnv(Config({}))
  assert.equal(env.SURF_CAPTCHA_AUTO, 'off')
  assert.equal(env.SURF_CAPTCHA_VISION_URL, undefined)
  assert.equal(env.SURF_HEADLESS, 'false')
  assert.equal(env.SURF_ALLOW_PRIVATE, 'true')
  assert.equal(env.SURF_CACHE_TTL_SEARCH_MS, '900000')
  assert.equal(env.SURF_CAPTCHA_CLASSIFY, 'on')
  assert.equal(env.SURF_CAPTCHA_MIN_CONF, '0.5')
})

await check('typed settings override legacy env values when changed from their defaults', () => {
  const cfg = Config({
    captchaAuto: false,
    captchaClassifier: false,
    captchaMinConfidence: 0.7,
    captchaHeadless: true,
    captchaTimeoutMs: 45000,
    captchaHumanMs: 90000,
    browserHeadless: true,
    humanlikeMode: 'inline',
    usePool: true,
    llmHeal: true,
    allowPrivate: false,
    idleCloseMs: 5000,
    navTimeoutMs: 31000,
    cacheTtlSearchMs: 120000,
    rateLimitPerMin: 4,
    rateLimitWaitMs: 1000,
    resolveConcurrency: 6,
    resolveGateMs: 150,
    resolveBudgetMs: 60000,
    verifyWaitMs: 20000,
    siteChallengeMs: 12000,
    locale: 'ru-RU',
    profileRoot: 'D:\\surf-profile',
    chromePath: 'C:\\Chrome\\chrome.exe',
    env: {
      SURF_CAPTCHA_CLASSIFY: 'on',
      SURF_CAPTCHA_MIN_CONF: '0.5',
      SURF_CAPTCHA_HEADLESS: 'off',
      SURF_CAPTCHA_TIMEOUT_MS: '80000',
      SURF_CAPTCHA_HUMAN_MS: '120000',
      SURF_CAPTCHA_VISION_TIMEOUT_MS: '12000',
      SURF_HEADLESS: 'false',
      SURF_HUMANLIKE_MODE: 'off',
      SURF_USE_POOL: 'false',
      SURF_LLM_HEAL: 'false',
      SURF_ALLOW_PRIVATE: 'true',
      SURF_IDLE_CLOSE_MS: '300000',
      SURF_NAV_TIMEOUT_MS: '24000',
      SURF_CACHE_TTL_SEARCH_MS: '900000',
      SURF_RATE_LIMIT_PER_MIN: '10',
      SURF_RATE_LIMIT_WAIT_MS: '90000',
      SURF_RESOLVE_CONCURRENCY: '3',
      SURF_RESOLVE_GATE_MS: '300',
      SURF_RESOLVE_BUDGET_MS: '90000',
      SURF_VERIFY_WAIT_MS: '45000',
      SURF_SITE_CHALLENGE_MS: '30000',
      SURF_LOCALE: 'en-US',
      SURF_PROFILE_ROOT: 'C:\\old-profile',
    },
  })
  const env = buildMcpEnv(cfg)
  const expected = {
    SURF_CAPTCHA_AUTO: 'off',
    SURF_CAPTCHA_CLASSIFY: 'off',
    SURF_CAPTCHA_MIN_CONF: '0.7',
    SURF_CAPTCHA_HEADLESS: 'on',
    SURF_CAPTCHA_TIMEOUT_MS: '45000',
    SURF_CAPTCHA_HUMAN_MS: '90000',
    SURF_HEADLESS: 'true',
    SURF_HUMANLIKE_MODE: 'inline',
    SURF_USE_POOL: 'true',
    SURF_LLM_HEAL: 'true',
    SURF_ALLOW_PRIVATE: 'false',
    SURF_IDLE_CLOSE_MS: '5000',
    SURF_NAV_TIMEOUT_MS: '31000',
    SURF_CACHE_TTL_SEARCH_MS: '120000',
    SURF_RATE_LIMIT_PER_MIN: '4',
    SURF_RATE_LIMIT_WAIT_MS: '1000',
    SURF_RESOLVE_CONCURRENCY: '6',
    SURF_RESOLVE_GATE_MS: '150',
    SURF_RESOLVE_BUDGET_MS: '60000',
    SURF_VERIFY_WAIT_MS: '20000',
    SURF_SITE_CHALLENGE_MS: '12000',
    SURF_LOCALE: 'ru-RU',
    SURF_PROFILE_ROOT: 'D:\\surf-profile',
    CHROME_PATH: 'C:\\Chrome\\chrome.exe',
  }
  for (const [key, value] of Object.entries(expected)) assert.equal(env[key], value, key)
  assert.equal(env.SURF_CAPTCHA_VISION_URL, undefined, 'vision is only sent while CAPTCHA automation is on')
})

await check('a resolved plain config is accepted by readConfig for embedders', () => {
  const values = readConfig({ captchaAuto: true, captchaHumanMs: 42000 })
  assert.equal(values.captchaAuto, true)
  assert.equal(values.captchaHumanMs, 42000)
  assert.equal(values.captchaClassifier, true)
  assert.deepEqual(values.env, {})
})

await check('live CAPTCHA edit disposes the old server registration and starts one with the new env', async () => {
  const previousSkip = process.env.SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL
  process.env.SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL = '1'
  try {
    const cfg = Config(profile)
    const launches = []
    const cleanups = []
    const listeners = []
    const emitted = []
    let serial = 0
    const ctx = {
      effect(run) {
        const cleanup = run()
        assert.equal(typeof cleanup, 'function')
        cleanups.push(cleanup)
        return cleanup
      },
      on(name, handler) {
        if (name === 'internal/update') listeners.push(handler)
        return () => {
          const index = listeners.indexOf(handler)
          if (index >= 0) listeners.splice(index, 1)
        }
      },
      emit(name, payload) {
        emitted.push([name, payload])
      },
      mcpManager: {
        register(id, launch) {
          const record = { id, serial: ++serial, launch, active: true }
          launches.push(record)
          return () => {
            if (record.active) record.active = false
          }
        },
      },
    }

    apply(ctx, cfg)
    assert.equal(listeners.length, 1, 'internal/update listener installed')
    assert.deepEqual(emitted, [['plugin-manager/changed', { reason: 'install' }]])
    assert.equal(launches.length, 1)
    assert.equal(launches[0].id, 'search-search-search')
    assert.equal(launches[0].launch.transport, 'stdio')
    assert.equal(launches[0].launch.env.SURF_CAPTCHA_AUTO, 'on')
    assert.equal(launches[0].launch.env.SURF_CAPTCHA_VISION_URL, profile.captchaVisionUrl)
    assert.equal(launches[0].launch.command, 'node')
    assert.equal(launches[0].launch.toolCallTimeoutMs, 320000)
    assert.equal(DEFAULTS.toolLoading, 'on-demand')
    assert.equal(launches[0].launch.toolLoading, 'on-demand')

    const writeSymbol = Object.getOwnPropertySymbols(cfg.captchaAuto).find(symbol => String(symbol).includes('volatile.write'))
    assert.ok(writeSymbol, 'volatile reference exposes the loader write protocol')
    const updateLiveRefs = (candidate) => {
      for (const field of volatileFields) cfg[field][writeSymbol](candidate[field].get())
    }

    // OFF: the switch must reach the environment and replace the running process.
    const next = Config({ ...profile, captchaAuto: false, captchaClassifier: false, rateLimitPerMin: 4, toolLoading: 'eager' })
    await listeners[0](next, async () => { updateLiveRefs(next) })
    assert.equal(launches.length, 2, 'one replacement registration')
    assert.equal(launches[0].active, false, 'old registration was disposed')
    assert.equal(launches[1].active, true)
    assert.equal(launches[1].launch.env.SURF_CAPTCHA_AUTO, 'off')
    assert.equal(launches[1].launch.env.SURF_CAPTCHA_CLASSIFY, 'off')
    assert.equal(launches[1].launch.env.SURF_RATE_LIMIT_PER_MIN, '4')
    assert.equal(launches[1].launch.env.SURF_CAPTCHA_VISION_URL, undefined)
    assert.equal(launches[1].launch.toolLoading, 'eager')
    assert.equal(cfg.captchaAuto.get(), false)

    // A repeated notification with an identical resolved launch is a no-op.
    await listeners[0](next, async () => { updateLiveRefs(next) })
    assert.equal(launches.length, 2, 'unchanged environment does not restart MCP')

    // The polling fallback also observes a reference changed by a loader hook
    // that did not call our update listener.
    const on = Config(profile)
    updateLiveRefs(on)
    await new Promise(resolve => setTimeout(resolve, 420))
    assert.equal(launches.length, 3, 'fallback detected the live reference change')
    assert.equal(launches[1].active, false)
    assert.equal(launches[2].active, true)
    assert.equal(launches[2].launch.env.SURF_CAPTCHA_AUTO, 'on')
    assert.equal(launches[2].launch.env.SURF_CAPTCHA_VISION_URL, profile.captchaVisionUrl)
    assert.equal(launches[2].launch.env.SURF_RATE_LIMIT_PER_MIN, '10')
    assert.equal(launches[2].launch.toolLoading, 'on-demand')

    for (const cleanup of cleanups) cleanup()
    assert.equal(launches[2].active, false, 'disposal unregisters the server')
  } finally {
    if (previousSkip === undefined) delete process.env.SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL
    else process.env.SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL = previousSkip
  }
})

// ---- Browser half: registration, localized labels, and live control handlers ----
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
    return { id: '', textContent: '', remove() {} }
  },
  head: { appendChild() {} },
}
await import('../client.js')
assert.equal(typeof factory, 'function')

const reactEffects = []
const React = {
  Fragment: 'Fragment',
  createElement(type, props, ...children) {
    return { type, props: { ...(props ?? {}), children } }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect(fn) {
    reactEffects.push(fn)
  },
}
const browserPlugin = factory(id => {
  assert.equal(id, 'react')
  return React
})
assert.deepEqual(browserPlugin.inject, ['slots'])

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit)
  } else if (node !== null && typeof node === 'object') {
    if (typeof node.type !== 'undefined') visit(node)
    walk(node.props?.children, visit)
  }
}

await check('browser bundle registers one native Settings section and its icon while served', async () => {
  const dictionaries = {}
  let language = 'en'
  const observedCalls = []
  const snapshot = {
    status: 'ready',
    value: readConfig(Config(profile)),
    user: { captchaAuto: true, captchaVisionUrl: profile.captchaVisionUrl },
    base: { ...DEFAULTS },
    revision: 1,
    writable: true,
  }
  const form = {
    getSnapshot() { return snapshot },
    subscribe() { return () => {} },
    async set(field, value) {
      observedCalls.push(['set', field, value])
      snapshot.value = { ...snapshot.value, [field]: value }
      return true
    },
    async unset(field) {
      observedCalls.push(['unset', field])
      snapshot.value = { ...snapshot.value, [field]: DEFAULTS[field] }
      return true
    },
  }
  const options = []
  const icons = []
  const cleanups = []
  const slots = {
    inject(name, register) {
      assert.ok(name === 'tool.call.toolview' || name === 'settings.section' || name === 'settings.section.icon')
      return register()
    },
    register(descriptor, component) {
      if (descriptor.name === 'settings.section') {
        options.push({ descriptor, component })
      } else if (descriptor.name === 'settings.section.icon') {
        icons.push({ descriptor, component })
      } else {
        assert.equal(descriptor.name, 'tool.call.toolview')
        assert.equal(typeof component, 'function')
      }
      return () => {}
    },
  }
  const ctx = {
    slots,
    effect(run) {
      const cleanup = run()
      assert.equal(typeof cleanup, 'function')
      cleanups.push(cleanup)
      return cleanup
    },
    inject(names, callback) {
      assert.deepEqual(names, ['configForms', 'locale'])
      callback({
        slots,
        effect(run) {
          const cleanup = run()
          assert.equal(typeof cleanup, 'function')
          cleanups.push(cleanup)
          return cleanup
        },
        locale: {
          bind(namespace) {
            return key => dictionaries[namespace]?.[language]?.[key] ?? key
          },
          register(namespace, copy) {
            dictionaries[namespace] = copy
            return () => {}
          },
        },
        configForms: {
          get(namespace) {
            assert.equal(namespace, 'search-search-search-mcp')
            return form
          },
          whileServed(namespaces, register) {
            assert.deepEqual(namespaces, ['search-search-search-mcp'])
            return register(new Set(namespaces))
          },
        },
      })
    },
  }

  browserPlugin.apply(ctx)
  assert.equal(options.length, 1, 'one Settings navigation entry')
  assert.equal(options[0].descriptor.id, 'search-search-search-mcp')
  assert.equal(options[0].descriptor.order, 45)
  assert.equal(options[0].descriptor.label(), 'Search Search Search')
  assert.equal(icons.length, 1)
  assert.equal(icons[0].descriptor.id, 'search-search-search-mcp')
  assert.deepEqual(Object.keys(dictionaries['search-search-search-mcp.settings']).sort(), ['en', 'ru'])
  assert.equal(Object.keys(dictionaries['search-search-search-mcp.settings'].en).length, Object.keys(dictionaries['search-search-search-mcp.settings'].ru).length, 'both locales cover the same keys')

  const renderSettings = () => {
    const element = options[0].component({ id: 'search-search-search-mcp' })
    return typeof element.type === 'function' ? element.type(element.props) : element
  }
  const english = renderSettings()
  const englishNodes = []
  walk(english, node => englishNodes.push(node))
  const englishSwitches = englishNodes.filter(node => node.props?.role === 'switch')
  assert.ok(englishSwitches.length >= 7)
  const autoEn = englishSwitches.find(node => node.props['data-field'] === 'captchaAuto')
  assert.ok(autoEn, 'automatic CAPTCHA switch exists')
  assert.equal(autoEn.type, 'button')
  assert.equal(autoEn.props['aria-checked'], true)
  assert.equal(autoEn.props['aria-label'], 'Automatically recognize and solve CAPTCHA')
  assert.equal(autoEn.props.disabled, false)
  const hero = englishNodes.find(node => node.props?.className === 'sss-st-hero')
  assert.ok(hero, 'CAPTCHA switch sits in the highlighted primary row')
  assert.ok(hero.props.children.some(child => child?.props?.className?.includes('switch')))

  const interactive = new Set(englishNodes.filter(node => ['input', 'select'].includes(node.type) || node.props?.role === 'switch').map(node => node.props['data-field']).filter(Boolean))
  assert.equal(interactive.size, volatileFields.length, 'every non-environment setting is interactive')
  const resets = englishNodes.filter(node => node.props?.className === 'sss-st-reset')
  assert.ok(resets.some(node => node.props['aria-label'] === 'Reset: Automatically recognize and solve CAPTCHA'))
  assert.ok(englishNodes.some(node => node.type === 'details' && node.props?.className === 'sss-st-advanced'), 'secondary limits are in an expandable group')

  // Real Russian locale copy is selected through the locale service binding.
  language = 'ru'
  const russian = renderSettings()
  const russianNodes = []
  walk(russian, node => russianNodes.push(node))
  const autoRu = russianNodes.find(node => node.props?.role === 'switch' && node.props['data-field'] === 'captchaAuto')
  assert.equal(autoRu.props['aria-label'], 'Автоматически распознавать и решать капчу')
  assert.ok(russianNodes.some(node => node.props?.className === 'sss-st-subtitle' && node.props.children.join(' ').includes('сразу сохраняются')))

  // The ON switch writes boolean false, not an "off" string; Host persists it.
  autoEn.props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(observedCalls[0], ['set', 'captchaAuto', false])
  const resetAuto = resets.find(node => node.props['aria-label'] === 'Reset: Automatically recognize and solve CAPTCHA')
  resetAuto.props.onClick()
  await Promise.resolve()
  await Promise.resolve()
  assert.deepEqual(observedCalls[1], ['unset', 'captchaAuto'])

  for (const cleanup of cleanups) cleanup()
})

if (process.exitCode) console.error(`plugin settings: ${passed}/7 checks passed`)
else console.log(`plugin settings: ${passed}/7 checks passed`)
