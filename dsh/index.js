/**
 * DSH bundle for Search Search Search MCP.
 *
 * The server is the vendored build in this repository, started over stdio by
 * the profile's MCP manager. The command path is derived from this file, so the
 * bundle works from any checkout location and no absolute path lives in the
 * configuration.
 */

import os from 'node:os'
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const bundleDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.dirname(bundleDir)
const cliPath = path.join(repoRoot, 'third_party', 'search-engine', 'build', 'cli.js')

export const name = 'search-search-search-mcp'
export const inject = ['mcpManager']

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

  // The debug capture writes screenshots without creating its directory.
  if (env.SURF_CAPTCHA_DEBUG_DIR) {
    mkdirSync(env.SURF_CAPTCHA_DEBUG_DIR, { recursive: true })
  }

  ctx.effect(() => ctx.mcpManager.register('search-search-search', {
    transport: 'stdio',
    command: config.command ?? 'node',
    args: [cliPath],
    cwd: repoRoot,
    env,
    startupTimeoutMs: config.startupTimeoutMs ?? 30_000,
    toolCallTimeoutMs: config.toolCallTimeoutMs ?? 320_000,
  }))
}
