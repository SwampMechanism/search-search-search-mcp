/**
 * DeepSeek Harness bundle entry for Search Search Search MCP.
 *
 * The server is the vendored build in this repository, started over stdio by
 * the profile's MCP manager. The command path is derived from this file, so the
 * package works from any checkout or npm install location and no absolute path
 * lives in the configuration.
 */

import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'
import { BackgroundDelivery } from './background-delivery.js'

const packageRoot = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.join(packageRoot, 'third_party', 'search-engine', 'build', 'cli.js')

export const name = 'search-search-search-mcp'
// `agents` is the Host registry used by BackgroundDelivery to wake the live
// session. Declaring it is required: Cordis only exposes injected services on
// the plugin context, even though `ctx.on('tools/result')` works without it.
export const inject = ['mcpManager', 'agents']

const DEFAULT_PROFILE_ROOT = path.join(os.homedir(), '.dsh', 'search-search-search-profile')

/**
 * Defaults are also the fallback for a plain config object, outside the
 * Harness schema. They deliberately match the settings measured in
 * config/dsh-profile.example.yml, so installing this version does not silently
 * change the browser or CAPTCHA behaviour of an existing profile.
 */
export const DEFAULTS = Object.freeze({
  profileRoot: DEFAULT_PROFILE_ROOT,
  locale: 'en-US',
  browserHeadless: false,
  chromePath: '',
  allowPrivate: true,
  idleCloseMs: 300_000,
  navTimeoutMs: 24_000,
  cacheTtlSearchMs: 900_000,

  captchaAuto: false,
  captchaClassifier: true,
  captchaMinConfidence: 0.5,
  captchaVisionUrl: '',
  captchaVisionModel: '',
  captchaVisionKey: 'local',
  captchaVisionTimeoutMs: 12_000,
  captchaHeadless: false,
  captchaTimeoutMs: 80_000,
  captchaHumanMs: 120_000,

  humanlikeMode: 'off',
  usePool: false,
  llmHeal: false,
  rateLimitPerMin: 10,
  rateLimitWaitMs: 90_000,
  resolveConcurrency: 3,
  resolveGateMs: 300,
  resolveBudgetMs: 90_000,
  verifyWaitMs: 45_000,
  siteChallengeMs: 30_000,

  // DSH sends the compacted schemas up front so the first search/extract call
  // is immediately callable. 'on-demand' remains selectable for profiles that
  // prefer a short catalog stub and explicitly load_tools before first use.
  toolLoading: 'eager',
  // Wake the originating agent when a progressive Google search finishes.
  // The MCP server still exposes durable jobs for manual collection when off.
  backgroundDelivery: true,
  command: 'node',
  startupTimeoutMs: 30_000,
  toolCallTimeoutMs: 320_000,
})

const field = (fallback) => {
  const base = typeof fallback === 'boolean'
    ? Schema.boolean()
    : typeof fallback === 'number'
      ? Schema.number()
      : Schema.string()
  return base.default(fallback).volatile()
}

/**
 * Harness projects every volatile field into its settings forms. An edit is
 * persisted by the Host into this plugin's profile patch and updates the live
 * references in place; apply() observes them without reloading the bundle.
 *
 * `env` stays an ordinary field for uncommon engine overrides. Settings for
 * the common knobs below take precedence over a legacy env entry once changed.
 */
export const Config = Schema.object({
  profileRoot: field(DEFAULTS.profileRoot),
  locale: field(DEFAULTS.locale),
  browserHeadless: field(DEFAULTS.browserHeadless),
  chromePath: field(DEFAULTS.chromePath),
  allowPrivate: field(DEFAULTS.allowPrivate),
  idleCloseMs: field(DEFAULTS.idleCloseMs),
  navTimeoutMs: field(DEFAULTS.navTimeoutMs),
  cacheTtlSearchMs: field(DEFAULTS.cacheTtlSearchMs),

  captchaAuto: field(DEFAULTS.captchaAuto),
  captchaClassifier: field(DEFAULTS.captchaClassifier),
  captchaMinConfidence: field(DEFAULTS.captchaMinConfidence),
  captchaVisionUrl: field(DEFAULTS.captchaVisionUrl),
  captchaVisionModel: field(DEFAULTS.captchaVisionModel),
  captchaVisionKey: field(DEFAULTS.captchaVisionKey),
  captchaVisionTimeoutMs: field(DEFAULTS.captchaVisionTimeoutMs),
  captchaHeadless: field(DEFAULTS.captchaHeadless),
  captchaTimeoutMs: field(DEFAULTS.captchaTimeoutMs),
  captchaHumanMs: field(DEFAULTS.captchaHumanMs),

  humanlikeMode: Schema.union(['off', 'inline', 'background']).default(DEFAULTS.humanlikeMode).volatile(),
  usePool: field(DEFAULTS.usePool),
  llmHeal: field(DEFAULTS.llmHeal),
  rateLimitPerMin: field(DEFAULTS.rateLimitPerMin),
  rateLimitWaitMs: field(DEFAULTS.rateLimitWaitMs),
  resolveConcurrency: field(DEFAULTS.resolveConcurrency),
  resolveGateMs: field(DEFAULTS.resolveGateMs),
  resolveBudgetMs: field(DEFAULTS.resolveBudgetMs),
  verifyWaitMs: field(DEFAULTS.verifyWaitMs),
  siteChallengeMs: field(DEFAULTS.siteChallengeMs),

  toolLoading: Schema.union(['eager', 'on-demand']).default(DEFAULTS.toolLoading).volatile(),
  backgroundDelivery: field(DEFAULTS.backgroundDelivery),
  command: field(DEFAULTS.command),
  startupTimeoutMs: field(DEFAULTS.startupTimeoutMs),
  toolCallTimeoutMs: field(DEFAULTS.toolCallTimeoutMs),
  env: Schema.any().default({}),
})

/**
 * Read a resolved schema config, a plain config object, or a mix of both.
 * Volatile fields are references with get(); ordinary fields are values.
 */
export function readConfig(config = {}) {
  const values = {}
  for (const [key, fallback] of Object.entries(DEFAULTS)) {
    const raw = config[key]
    const value = raw !== null && typeof raw === 'object' && typeof raw.get === 'function' ? raw.get() : raw
    values[key] = value === undefined || value === null ? fallback : value
  }
  values.env = config.env !== null && typeof config.env === 'object' ? config.env : {}
  return values
}

const flag = (value) => value ? 'true' : 'false'
const onOff = (value) => value ? 'on' : 'off'

/**
 * Translate typed settings to the environment read by the vendored server.
 * Legacy env overrides are applied first. A typed field replaces its legacy
 * entry when the user changed it from the schema default; when still at the
 * default, an existing legacy override is preserved.
 */
export function buildMcpEnv(config) {
  const cfg = readConfig(config)
  const env = {
    SURF_PROFILE_ROOT: cfg.profileRoot,
    SURF_LOCALE: cfg.locale,
    SURF_SEARCH_PROVIDER: 'browser',
    SURF_SCHOLAR_PROVIDER: 'browser',
    SURF_TELEMETRY: 'false',
  }
  Object.assign(env, cfg.env)
  // The MCP server creates progressive jobs under its cache root. Pin one
  // absolute directory shared with this Host plugin's automatic delivery.
  const cacheRoot = env.SURF_CACHE_ROOT || path.join(env.SURF_PROFILE_ROOT, 'cache')
  env.SURF_BACKGROUND_JOBS_DIR = path.resolve(packageRoot, env.SURF_BACKGROUND_JOBS_DIR || path.join(cacheRoot, 'background-jobs'))

  const put = (key, value, atDefault) => {
    if (!atDefault || env[key] === undefined) env[key] = value
  }
  const typed = (key, name, value) => put(key, value, cfg[name] === DEFAULTS[name])

  // Values which were already top-level options in earlier releases.
  typed('SURF_PROFILE_ROOT', 'profileRoot', cfg.profileRoot)
  typed('SURF_LOCALE', 'locale', cfg.locale)
  typed('SURF_ALLOW_PRIVATE', 'allowPrivate', flag(cfg.allowPrivate))
  typed('SURF_IDLE_CLOSE_MS', 'idleCloseMs', String(cfg.idleCloseMs))

  // Browser and search behaviour.
  typed('SURF_HEADLESS', 'browserHeadless', flag(cfg.browserHeadless))
  typed('SURF_HUMANLIKE_MODE', 'humanlikeMode', cfg.humanlikeMode)
  typed('SURF_USE_POOL', 'usePool', flag(cfg.usePool))
  typed('SURF_LLM_HEAL', 'llmHeal', flag(cfg.llmHeal))
  typed('SURF_NAV_TIMEOUT_MS', 'navTimeoutMs', String(cfg.navTimeoutMs))
  typed('SURF_CACHE_TTL_SEARCH_MS', 'cacheTtlSearchMs', String(cfg.cacheTtlSearchMs))
  typed('SURF_RATE_LIMIT_PER_MIN', 'rateLimitPerMin', String(cfg.rateLimitPerMin))
  typed('SURF_RATE_LIMIT_WAIT_MS', 'rateLimitWaitMs', String(cfg.rateLimitWaitMs))
  typed('SURF_RESOLVE_CONCURRENCY', 'resolveConcurrency', String(cfg.resolveConcurrency))
  typed('SURF_RESOLVE_GATE_MS', 'resolveGateMs', String(cfg.resolveGateMs))
  typed('SURF_RESOLVE_BUDGET_MS', 'resolveBudgetMs', String(cfg.resolveBudgetMs))
  typed('SURF_VERIFY_WAIT_MS', 'verifyWaitMs', String(cfg.verifyWaitMs))
  typed('SURF_SITE_CHALLENGE_MS', 'siteChallengeMs', String(cfg.siteChallengeMs))

  // Visitor checks. SURF_CAPTCHA_AUTO is always explicit, so turning the
  // switch off cannot leave a stale "on" value in the spawned environment.
  put('SURF_CAPTCHA_AUTO', onOff(cfg.captchaAuto), cfg.captchaAuto === DEFAULTS.captchaAuto)
  typed('SURF_CAPTCHA_CLASSIFY', 'captchaClassifier', onOff(cfg.captchaClassifier))
  typed('SURF_CAPTCHA_MIN_CONF', 'captchaMinConfidence', String(cfg.captchaMinConfidence))
  typed('SURF_CAPTCHA_HEADLESS', 'captchaHeadless', onOff(cfg.captchaHeadless))
  typed('SURF_CAPTCHA_TIMEOUT_MS', 'captchaTimeoutMs', String(cfg.captchaTimeoutMs))
  typed('SURF_CAPTCHA_HUMAN_MS', 'captchaHumanMs', String(cfg.captchaHumanMs))

  if (cfg.captchaAuto) {
    typed('SURF_CAPTCHA_VISION_URL', 'captchaVisionUrl', cfg.captchaVisionUrl)
    typed('SURF_CAPTCHA_VISION_MODEL', 'captchaVisionModel', cfg.captchaVisionModel)
    typed('SURF_CAPTCHA_VISION_KEY', 'captchaVisionKey', cfg.captchaVisionKey || 'local')
    typed('SURF_CAPTCHA_VISION_TIMEOUT_MS', 'captchaVisionTimeoutMs', String(cfg.captchaVisionTimeoutMs))
  }

  if (cfg.chromePath) env.CHROME_PATH = cfg.chromePath
  return env
}

/**
 * Tell connected Harness clients that the installed bundle inventory changed.
 *
 * The updater replaces package files outside the plugin manager's own install
 * action, so no `plugin-manager/changed` event is emitted by that action. The
 * Plugins page otherwise keeps showing its cached package version and source.
 * This bundle is reloaded by Harness when its files change; announcing here
 * makes that reload refresh the page without a manual Refresh click.
 */
export function announceBundleRefresh(ctx) {
  ctx.emit('plugin-manager/changed', { reason: 'install' })
}

const SYSTEM_CHROME = {
  win32: [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ],
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/snap/bin/chromium',
  ],
}

function hasBrowser(preferredChromePath) {
  for (const candidate of [preferredChromePath, process.env.CHROME_PATH]) {
    if (candidate && existsSync(candidate)) return true
  }
  if ((SYSTEM_CHROME[process.platform] ?? []).some((file) => existsSync(file))) return true
  try {
    const require = createRequire(cliPath)
    const { chromium } = require('playwright')
    const bundled = chromium.executablePath()
    return Boolean(bundled && existsSync(bundled))
  } catch {
    return false
  }
}

/**
 * A browser is the only install-time extra the server cannot declare as a
 * dependency. A system Chrome is used as is; otherwise Playwright's Chromium is
 * downloaded once. The server itself falls back to system Chrome as well.
 */
function ensureBrowser(preferredChromePath) {
  if (hasBrowser(preferredChromePath)) return
  if (process.env.SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL === '1') return
  try {
    const require = createRequire(cliPath)
    const playwrightDir = path.dirname(require.resolve('playwright'))
    console.log('[search-search-search-mcp] no Chrome found, downloading the bundled Chromium')
    spawnSync(process.execPath, [path.join(playwrightDir, 'cli.js'), 'install', 'chromium'], {
      stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
  } catch (error) {
    console.error(`[search-search-search-mcp] Chromium install failed: ${error.message}`)
  }
}

/**
 * Register one stdio server with the profile's MCP manager.
 * @param ctx - Cordis context of this plugin.
 * @param config - row from cordis.patch.yml, see docs/DETAIL.md.
 */
export function apply(ctx, config = {}) {
  let disposeServer
  let fingerprint
  let browserChecked = false

  /**
   * Build the launch options from the current volatile references and
   * re-register only when they actually changed. Disposing the registration
   * stops the old stdio process; registering starts a fresh one with the new
   * environment, so the CAPTCHA switch is effective without a Harness reload.
   */
  const syncServer = (source = config) => {
    const cfg = readConfig(source)
    const env = buildMcpEnv(cfg)
    const launch = {
      transport: 'stdio',
      command: cfg.command || DEFAULTS.command,
      args: [cliPath],
      cwd: packageRoot,
      env,
      startupTimeoutMs: cfg.startupTimeoutMs,
      toolCallTimeoutMs: cfg.toolCallTimeoutMs,
      toolLoading: cfg.toolLoading,
    }
    const nextFingerprint = JSON.stringify(launch)
    if (nextFingerprint === fingerprint) return false

    // The debug capture writes screenshots without creating its directory.
    if (env.SURF_CAPTCHA_DEBUG_DIR) {
      mkdirSync(env.SURF_CAPTCHA_DEBUG_DIR, { recursive: true })
    }
    if (!browserChecked) {
      ensureBrowser(cfg.chromePath || env.CHROME_PATH)
      browserChecked = true
    }

    const previous = disposeServer
    disposeServer = undefined
    try {
      previous?.()
    } catch (error) {
      console.error(`[search-search-search-mcp] could not dispose the previous MCP registration: ${error.message}`)
    }
    disposeServer = ctx.mcpManager.register('search-search-search', launch)
    fingerprint = nextFingerprint
    return true
  }

  ctx.effect(() => {
    syncServer()
    // Volatile edits update the references in place. The Cordis update event
    // takes effect immediately; the slow unref'd check is a compatibility
    // fallback for hosts whose loader does not surface volatile updates there.
    const offUpdate = ctx.on?.('internal/update', async (candidate, next) => {
      const result = await next()
      try {
        syncServer(candidate)
      } catch (error) {
        console.error(`[search-search-search-mcp] could not apply updated settings: ${error.message}`)
      }
      return result
    })
    const timer = setInterval(() => {
      try {
        syncServer()
      } catch (error) {
        console.error(`[search-search-search-mcp] could not apply updated settings: ${error.message}`)
      }
    }, 250)
    timer.unref?.()
    return () => {
      clearInterval(timer)
      offUpdate?.()
      const dispose = disposeServer
      disposeServer = undefined
      fingerprint = undefined
      dispose?.()
    }
  }, 'search-search-search-mcp: live MCP server registration')

  ctx.effect(() => {
    const delivery = new BackgroundDelivery(ctx, {
      resolveDir: () => buildMcpEnv(readConfig(config)).SURF_BACKGROUND_JOBS_DIR,
      isEnabled: () => readConfig(config).backgroundDelivery !== false,
    })
    return delivery.start()
  }, 'search-search-search-mcp: background result delivery')

  announceBundleRefresh(ctx)
}
