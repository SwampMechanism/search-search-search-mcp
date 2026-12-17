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

const packageRoot = path.dirname(fileURLToPath(import.meta.url))
const cliPath = path.join(packageRoot, 'third_party', 'search-engine', 'build', 'cli.js')

export const name = 'search-search-search-mcp'
export const inject = ['mcpManager']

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

function hasBrowser() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) return true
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
function ensureBrowser() {
  if (hasBrowser()) return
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
  const profileRoot = config.profileRoot
    ?? path.join(os.homedir(), '.dsh', 'search-search-search-profile')

  const env = {
    SURF_PROFILE_ROOT: profileRoot,
    SURF_LOCALE: config.locale ?? 'en-US',
    SURF_SEARCH_PROVIDER: 'browser',
    SURF_SCHOLAR_PROVIDER: 'browser',
    SURF_TELEMETRY: 'false',
    // The extraction guard refuses loopback and private ranges; a fake-IP
    // resolver maps every public host into 198.18.0.0/15, so extraction has to
    // skip the address check here. Set allowPrivate: false to keep the guard.
    SURF_ALLOW_PRIVATE: String(config.allowPrivate ?? true),
    SURF_IDLE_CLOSE_MS: String(config.idleCloseMs ?? 300_000),
  }

  if (config.captchaAuto === true) {
    env.SURF_CAPTCHA_AUTO = 'on'
    if (config.captchaVisionUrl) {
      env.SURF_CAPTCHA_VISION_URL = config.captchaVisionUrl
      env.SURF_CAPTCHA_VISION_MODEL = config.captchaVisionModel ?? ''
      env.SURF_CAPTCHA_VISION_KEY = config.captchaVisionKey ?? 'local'
    }
  }

  Object.assign(env, config.env ?? {})
  if (config.chromePath) env.CHROME_PATH = config.chromePath

  // The debug capture writes screenshots without creating its directory.
  if (env.SURF_CAPTCHA_DEBUG_DIR) {
    mkdirSync(env.SURF_CAPTCHA_DEBUG_DIR, { recursive: true })
  }

  ensureBrowser()

  ctx.effect(() => ctx.mcpManager.register('search-search-search', {
    transport: 'stdio',
    command: config.command ?? 'node',
    args: [cliPath],
    cwd: packageRoot,
    env,
    startupTimeoutMs: config.startupTimeoutMs ?? 30_000,
    toolCallTimeoutMs: config.toolCallTimeoutMs ?? 320_000,
  }))

  announceBundleRefresh(ctx)
}
