#!/usr/bin/env node
/**
 * Update the pinned Harness installation from the latest GitHub Release.
 *
 * The package is not downloaded from npm here. The release workflow attaches
 * `search-search-search-mcp.tgz` to every version, and this script verifies
 * its digest, updates the profile's local tarball, manifest and lockfile,
 * refreshes the runtime dependencies with Harness's bundled pnpm, replaces the
 * installed package files, and restarts the MCP child process.
 *
 * Uses Node.js built-ins only, so updating this package needs no npm install.
 */

import { createHash } from 'node:crypto'
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const REPOSITORY = 'SwampMechanism/search-search-search-mcp'
export const PACKAGE_NAME = 'search-search-search-mcp'
export const RELEASE_ASSET = 'search-search-search-mcp.tgz'
export const CHECKSUM_ASSET = `${RELEASE_ASSET}.sha256`

const here = path.dirname(fileURLToPath(import.meta.url))
const USAGE = `Usage: node scripts/github-updater.mjs [options]

Checks ${REPOSITORY} for the latest GitHub Release and updates the pinned
Harness profile package. The package comes from GitHub; refreshed runtime
dependencies are installed by Harness's bundled pnpm from its store/registry.

Options:
  --profile <name>       Harness profile (default: desktop)
  --profile-dir <path>   Explicit profile directory
  --check                Report availability only; change nothing
  --no-restart           Update files without restarting the MCP child
  --json                 Print one machine-readable result object
  --refresh-dependencies Reinstall pinned dependencies even if the version is current
  --pnpm <path>          pnpm.mjs bundled with Harness (normally auto-detected)
  -h, --help             Show this help
`

/** Parse a strict release version such as 0.1.4 or 1.0.0-rc.1. */
export function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value).trim())
  if (!match) throw new Error(`Unsupported version: ${value}`)
  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] ? match[4].split('.') : [],
  }
}

/** Compare two release versions; returns -1, 0 or 1. */
export function compareVersions(left, right) {
  const a = typeof left === 'string' ? parseVersion(left) : left
  const b = typeof right === 'string' ? parseVersion(right) : right
  for (let index = 0; index < 3; index += 1) {
    if (a.core[index] !== b.core[index]) return a.core[index] < b.core[index] ? -1 : 1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y)
    if (numeric) return Number(x) < Number(y) ? -1 : 1
    return x < y ? -1 : 1
  }
  return 0
}

/** SHA-256 of a file as lowercase hexadecimal. */
export function sha256File(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

/** Return the stable release asset, rejecting releases that lack it. */
export function selectReleaseAsset(release) {
  if (!release || typeof release !== 'object') throw new Error('GitHub returned no release')
  if (!Array.isArray(release.assets)) throw new Error('GitHub release has no asset list')
  const asset = release.assets.find(entry => entry.name === RELEASE_ASSET)
  if (!asset) throw new Error(`Release ${release.tag_name ?? '(unknown tag)'} has no ${RELEASE_ASSET}`)
  return asset
}

/**
 * Replace installed package files with extracted release files.
 *
 * Existing files are unlinked before copying so a pnpm hardlink cannot mutate
 * the content-addressed store used by another version. The installed package's
 * `node_modules` belongs to the package manager and is preserved.
 */
export function syncPackageTree(source, target) {
  if (!statSync(source).isDirectory()) throw new Error(`Release package directory missing: ${source}`)
  mkdirSync(target, { recursive: true })

  function syncDirectory(from, to, relative = '') {
    const entries = readdirSync(from, { withFileTypes: true })
    const names = new Set(entries.map(entry => entry.name))
    for (const entry of entries) {
      const rel = relative ? path.join(relative, entry.name) : entry.name
      if (rel === 'node_modules' || rel.startsWith(`node_modules${path.sep}`)) continue
      const src = path.join(from, entry.name)
      const dst = path.join(to, entry.name)
      if (entry.isDirectory()) {
        if (existsSync(dst) && !lstatSync(dst).isDirectory()) rmSync(dst, { recursive: true, force: true })
        mkdirSync(dst, { recursive: true })
        syncDirectory(src, dst, rel)
      } else {
        if (existsSync(dst)) rmSync(dst, { recursive: true, force: true })
        copyFileSync(src, dst)
        try { chmodSync(dst, statSync(src).mode) } catch { /* Windows mode bits are best effort. */ }
      }
    }
    for (const entry of readdirSync(to, { withFileTypes: true })) {
      const rel = relative ? path.join(relative, entry.name) : entry.name
      if (rel === 'node_modules' || rel.startsWith(`node_modules${path.sep}`)) continue
      if (!names.has(entry.name)) rmSync(path.join(to, entry.name), { recursive: true, force: true })
    }
  }

  syncDirectory(source, target)
}

/**
 * Translate the release's npm-style overrides to narrow pnpm selectors.
 *
 * npm already applies the engine's overrides. pnpm ignores `overrides` inside
 * installed dependencies, so the profile workspace needs these selectors.
 * `rimraf>glob` only pins glob below rimraf; the first selector only affects
 * Stealth's profile-cleanup plugin rather than unrelated profile plugins.
 */
export function pnpmOverridesFor(manifest) {
  const overrides = manifest?.overrides
  if (!overrides || typeof overrides !== 'object') return {}
  const result = {}
  if (typeof overrides.rimraf === 'string') result['puppeteer-extra-plugin-user-data-dir>rimraf'] = overrides.rimraf
  if (typeof overrides.glob === 'string') result['rimraf>glob'] = overrides.glob
  return result
}

/**
 * Merge pnpm overrides into a workspace YAML without rewriting other settings.
 * Existing matching entries are left intact; changed versions are updated in
 * place and missing entries are appended to the overrides mapping.
 */
export function ensurePnpmOverrides(text, overrides) {
  const entries = Object.entries(overrides ?? {})
  if (entries.length === 0) return text
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const trailingNewline = /\r?\n$/.test(text)
  const lines = text.split(/\r?\n/)
  if (trailingNewline) lines.pop()
  const yamlQuoted = value => `'${String(value).replaceAll("'", "''")}'`
  const setting = (key, value) => `  ${yamlQuoted(key)}: ${yamlQuoted(value)}`

  let start = lines.findIndex(line => /^overrides\s*:\s*(?:#.*)?$/.test(line))
  const inlineEmpty = lines.findIndex(line => /^overrides\s*:\s*\{\s*\}\s*(?:#.*)?$/.test(line))
  let changed = false
  if (start < 0 && inlineEmpty >= 0) {
    lines[inlineEmpty] = 'overrides:'
    start = inlineEmpty
    changed = true
  }
  if (start < 0) {
    while (lines.length > 0 && lines.at(-1).trim() === '') lines.pop()
    lines.push('overrides:')
    for (const [key, value] of entries) lines.push(setting(key, value))
    changed = true
  } else {
    let end = start + 1
    while (end < lines.length && (lines[end].trim() === '' || /^\s/.test(lines[end]) || lines[end].startsWith('#'))) end += 1
    for (const [key, value] of entries) {
      let found = false
      for (let index = start + 1; index < end; index += 1) {
        const trimmed = lines[index].trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const colon = trimmed.indexOf(':')
        if (colon < 1) continue
        let existingKey = trimmed.slice(0, colon).trim()
        if (existingKey.length >= 2 && ((existingKey.startsWith("'") && existingKey.endsWith("'"))
          || (existingKey.startsWith('"') && existingKey.endsWith('"')))) {
          const quote = existingKey[0]
          existingKey = existingKey.slice(1, -1).replaceAll(quote === "'" ? "''" : '\\"', quote)
        }
        if (existingKey !== key) continue
        const replacement = setting(key, value)
        if (lines[index] !== replacement) {
          lines[index] = replacement
          changed = true
        }
        found = true
        break
      }
      if (!found) {
        lines.splice(end, 0, setting(key, value))
        end += 1
        changed = true
      }
    }
  }
  return changed ? `${lines.join(eol)}${eol}` : text
}

/**
 * Append a version marker to the profile patch so HMR recomposes the profile.
 *
 * HMR watches patch files by content and then reloads changed bundle modules.
 * Without recomposition the Host keeps the old bundle module loaded, and the
 * Plugins page never receives the `plugin-manager/changed` notification that
 * the new bundle emits on activation. The line is a YAML comment and changes
 * no configuration. It is idempotent for a given version.
 */
export function markProfileForRecomposition(patchPath, version) {
  if (!existsSync(patchPath)) return false
  const text = readFileSync(patchPath, 'utf8')
  const marker = `# ${PACKAGE_NAME} GitHub update ${version}`
  if (text.split(/\r?\n/).includes(marker)) return false
  const separator = text.length === 0 || text.endsWith('\n') ? '' : '\n'
  writeFileSync(patchPath, `${text}${separator}${marker}\n`, 'utf8')
  return true
}

function parseArguments(argv) {
  const options = {
    profile: 'desktop', profileDir: undefined, check: false, restart: true, refreshDependencies: false, json: false, pnpm: undefined, help: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const take = () => {
      index += 1
      if (index >= argv.length) throw new Error(`Missing value for ${arg}`)
      return argv[index]
    }
    if (arg === '--profile') options.profile = take()
    else if (arg === '--profile-dir') options.profileDir = take()
    else if (arg === '--pnpm') options.pnpm = take()
    else if (arg === '--check') options.check = true
    else if (arg === '--refresh-dependencies') options.refreshDependencies = true
    else if (arg === '--no-restart') options.restart = false
    else if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`Unknown option: ${arg}`)
  }
  return options
}

function profileDirectory(options) {
  if (options.profileDir) return path.resolve(options.profileDir)
  if (process.env.DSH_PROFILE_DIR && (!process.env.DSH_PROFILE || process.env.DSH_PROFILE === options.profile)) {
    return path.resolve(process.env.DSH_PROFILE_DIR)
  }
  return path.join(os.homedir(), '.dsh', 'profiles', options.profile)
}

function findPnpm(options) {
  const candidates = [
    options.pnpm,
    process.env.DSH_PNPM,
    path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.mjs'),
  ].filter(Boolean)
  const found = candidates.find(candidate => existsSync(candidate))
  if (!found) throw new Error('Harness bundled pnpm.mjs not found; pass --pnpm <path>')
  return found
}

function githubHeaders(token, accept = 'application/vnd.github+json') {
  return {
    Accept: accept,
    'User-Agent': `${PACKAGE_NAME}-github-updater`,
    'X-GitHub-Api-Version': '2022-11-28',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function githubRelease(token) {
  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/releases/latest`, {
    headers: githubHeaders(token),
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) throw new Error(`GitHub Releases API returned HTTP ${response.status}`)
  return response.json()
}

async function downloadRelease(url, destination, token) {
  const response = await fetch(url, {
    headers: githubHeaders(token, 'application/octet-stream'),
    redirect: 'follow',
    signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new Error(`Release download returned HTTP ${response.status}`)
  writeFileSync(destination, Buffer.from(await response.arrayBuffer()))
}

async function checksumFor(release, asset, token) {
  if (typeof asset.digest === 'string' && asset.digest.startsWith('sha256:')) return asset.digest.slice(7).toLowerCase()
  const sidecar = (release.assets ?? []).find(entry => entry.name === CHECKSUM_ASSET)
  if (sidecar) {
    const response = await fetch(sidecar.browser_download_url ?? sidecar.url, { headers: githubHeaders(token), redirect: 'follow', signal: AbortSignal.timeout(30_000) })
    if (response.ok) {
      const match = /^([0-9a-fA-F]{64})\b/.exec((await response.text()).trim())
      if (match) return match[1].toLowerCase()
    }
  }
  return null
}

function searchProcessIds(installedDirectory) {
  if (process.platform !== 'win32') return []
  const cli = path.join(installedDirectory, 'third_party', 'search-engine', 'build', 'cli.js')
  const escaped = cli.replace(/'/g, "''")
  const script = `$ErrorActionPreference='SilentlyContinue'; @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.IndexOf('${escaped}',[StringComparison]::OrdinalIgnoreCase) -ge 0 } | ForEach-Object { [int]$_.ProcessId }) | ConvertTo-Json -Compress`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15_000,
  })
  if (result.status !== 0) return []
  const parsed = JSON.parse((result.stdout || '').trim() || '[]')
  return (Array.isArray(parsed) ? parsed : [parsed]).map(Number).filter(Number.isFinite)
}

function restartSearchProcess(installedDirectory) {
  if (process.platform !== 'win32') return { previousPids: [], newPids: [], confirmed: null, reason: 'restart hook is Windows-specific' }
  const query = () => searchProcessIds(installedDirectory)
  const previousPids = query()
  for (const pid of previousPids) {
    try { process.kill(pid, 'SIGTERM') } catch { /* It may have exited between query and kill. */ }
  }
  const until = Date.now() + 20_000
  while (Date.now() < until) {
    const active = query()
    const newPids = active.filter(pid => !previousPids.includes(pid))
    if (newPids.length > 0) {
      return {
        previousPids, newPids, confirmed: true,
        reason: previousPids.length ? 'Harness respawned the MCP child' : 'Harness started the MCP child after recomposition',
      }
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
  }
  return { previousPids, newPids: [], confirmed: false, reason: 'no running MCP child appeared within 20 seconds' }
}

function appendLog(message) {
  try {
    const directory = path.join(os.homedir(), '.dsh')
    mkdirSync(directory, { recursive: true })
    writeFileSync(path.join(directory, 'search-search-search-updater.log'), `${new Date().toISOString()} ${message}\n`, { flag: 'a' })
  } catch { /* Logging must not break an update. */ }
}

async function main(argv) {
  const options = parseArguments(argv)
  if (options.help) {
    process.stdout.write(USAGE)
    return 0
  }
  const profile = profileDirectory(options)
  const manifestPath = path.join(profile, 'package.json')
  const lockPath = path.join(profile, 'pnpm-lock.yaml')
  const installedDirectory = path.join(profile, 'node_modules', PACKAGE_NAME)
  const result = { checkedAt: new Date().toISOString(), profile, outcome: 'checking' }
  let exitCode = 0
  let staging
  try {
    const manifestText = readFileSync(manifestPath, 'utf8')
    const lockText = readFileSync(lockPath, 'utf8')
    const manifest = JSON.parse(manifestText)
    if (!manifest.dependencies || !(PACKAGE_NAME in manifest.dependencies)) throw new Error(`${PACKAGE_NAME} is not a dependency of ${manifestPath}`)
    const installedManifest = JSON.parse(readFileSync(path.join(installedDirectory, 'package.json'), 'utf8'))
    result.currentVersion = installedManifest.version
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || ''
    const release = await githubRelease(token)
    const remoteVersion = String(release.tag_name ?? '').replace(/^v/, '')
    parseVersion(remoteVersion)
    result.latestVersion = remoteVersion
    result.releaseUrl = release.html_url
    const comparison = compareVersions(remoteVersion, result.currentVersion)
    if (comparison < 0 || (comparison === 0 && !options.refreshDependencies)) {
      result.outcome = 'up-to-date'
      return finish()
    }
    if (options.check) {
      result.outcome = 'update-available'
      return finish()
    }

    const asset = selectReleaseAsset(release)
    staging = mkdtempSync(path.join(os.tmpdir(), `${PACKAGE_NAME}-github-update-`))
    const archive = path.join(staging, RELEASE_ASSET)
    await downloadRelease(asset.browser_download_url ?? asset.url, archive, token)
    const digest = await checksumFor(release, asset, token)
    if (digest && sha256File(archive) !== digest) throw new Error('Downloaded release asset SHA-256 does not match GitHub digest')
    result.sha256 = sha256File(archive)
    const extracted = path.join(staging, 'extracted')
    mkdirSync(extracted)
    const tar = spawnSync('tar', ['-xzf', archive, '-C', extracted], { encoding: 'utf8', windowsHide: true, timeout: 60_000 })
    if (tar.status !== 0) throw new Error(`Could not extract release asset: ${tar.stderr || tar.error?.message || 'tar failed'}`)
    const releasePackage = path.join(extracted, 'package')
    const releaseManifest = JSON.parse(readFileSync(path.join(releasePackage, 'package.json'), 'utf8'))
    if (releaseManifest.name !== PACKAGE_NAME || releaseManifest.version !== remoteVersion) {
      throw new Error(`Release asset contains ${releaseManifest.name}@${releaseManifest.version}, expected ${PACKAGE_NAME}@${remoteVersion}`)
    }

    const vendor = path.join(profile, 'vendor')
    mkdirSync(vendor, { recursive: true })
    const filename = `${PACKAGE_NAME}-${remoteVersion}.tgz`
    const vendorArchive = path.join(vendor, filename)
    const partial = `${vendorArchive}.partial-${process.pid}`
    copyFileSync(archive, partial)
    renameSync(partial, vendorArchive)
    result.archive = vendorArchive

    manifest.dependencies[PACKAGE_NAME] = `file:vendor/${filename}`
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    const pnpm = findPnpm(options)
    const workspacePath = path.join(profile, 'pnpm-workspace.yaml')
    const originalWorkspace = existsSync(workspacePath) ? readFileSync(workspacePath, 'utf8') : ''
    const overrides = pnpmOverridesFor(releaseManifest)
    const nextWorkspace = ensurePnpmOverrides(originalWorkspace, overrides)
    if (nextWorkspace !== originalWorkspace) writeFileSync(workspacePath, nextWorkspace, 'utf8')
    const rollbackFiles = () => {
      writeFileSync(manifestPath, manifestText, 'utf8')
      writeFileSync(lockPath, lockText, 'utf8')
      if (nextWorkspace !== originalWorkspace) writeFileSync(workspacePath, originalWorkspace, 'utf8')
    }
    // pnpm imports a changed file: dependency by renaming its directory. On
    // Windows Harness's running MCP child holds that directory open, so stop
    // the child and park the old tree outside node_modules while pnpm works.
    // The Host respawns the MCP child once the new release files are present.
    let parkedDirectory = null
    try {
      if (process.platform === 'win32' && existsSync(installedDirectory)) {
        const owners = searchProcessIds(installedDirectory)
        for (const pid of owners) {
          try { process.kill(pid, 'SIGTERM') } catch { /* It may already have exited. */ }
        }
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline && searchProcessIds(installedDirectory).length > 0) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
        }
        parkedDirectory = path.join(profile, 'vendor', `${PACKAGE_NAME}-update-backup-${process.pid}`)
        renameSync(installedDirectory, parkedDirectory)
        result.stoppedProcessIds = owners
      }
      const installResult = spawnSync(process.execPath, [
        pnpm, 'install', '--dir', profile, '--no-frozen-lockfile', '--ignore-scripts', '--reporter', 'append-only',
      ], { encoding: 'utf8', windowsHide: true, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, CI: '1' } })
      if (installResult.status !== 0) {
        const detail = (installResult.stderr || installResult.stdout || installResult.error?.message || '').trim().slice(-800)
        throw new Error(`pnpm dependency install failed: ${detail}`)
      }
    } catch (error) {
      rollbackFiles()
      if (parkedDirectory && existsSync(parkedDirectory)) {
        try {
          if (existsSync(installedDirectory)) rmSync(installedDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
          renameSync(parkedDirectory, installedDirectory)
        } catch (restoreError) {
          error.message += `; restoring the parked installation failed: ${restoreError.message}`
        }
      }
      throw error
    }
    if (parkedDirectory) rmSync(parkedDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
    if (!readFileSync(lockPath, 'utf8').includes(filename)) throw new Error('pnpm lockfile does not reference the downloaded release')
    result.dependencyOverrides = overrides
    result.workspaceOverridesUpdated = nextWorkspace !== originalWorkspace
    syncPackageTree(releasePackage, installedDirectory)
    const patchScript = path.join(installedDirectory, 'scripts', 'patch-dependencies.mjs')
    if (existsSync(patchScript)) {
      const patchResult = spawnSync(process.execPath, [patchScript], { encoding: 'utf8', windowsHide: true, timeout: 30_000 })
      if (patchResult.status !== 0) throw new Error(`dependency compatibility patch failed: ${(patchResult.stderr || patchResult.stdout || patchResult.error?.message || '').trim().slice(-800)}`)
      result.compatibilityPatched = true
    }
    const resultingVersion = JSON.parse(readFileSync(path.join(installedDirectory, 'package.json'), 'utf8')).version
    if (resultingVersion !== remoteVersion) throw new Error(`Installed package reports ${resultingVersion}, expected ${remoteVersion}`)
    result.installedVersion = resultingVersion
    // Changing the patch content makes the Host's HMR watcher recompose the
    // bundle. The new index.js then announces the inventory change to clients.
    result.profileRecomposeMarker = markProfileForRecomposition(path.join(profile, 'cordis.patch.yml'), remoteVersion)
    if (options.restart) {
      result.restart = restartSearchProcess(installedDirectory)
      if (result.restart.confirmed === false && result.restart.previousPids.length > 0) {
        result.outcome = 'updated-restart-unconfirmed'
        exitCode = 2
        return finish()
      }
    }
    result.outcome = 'updated'
    return finish()
  } catch (error) {
    result.outcome = 'error'
    result.error = error.message
    exitCode = 1
    return finish()
  } finally {
    if (staging) rmSync(staging, { recursive: true, force: true })
  }

  function finish() {
    const stateFile = path.join(profile, 'vendor', `${PACKAGE_NAME}-update.json`)
    try {
      mkdirSync(path.dirname(stateFile), { recursive: true })
      writeFileSync(stateFile, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    } catch { /* State is informational only. */ }
    appendLog(result.outcome === 'error' ? `ERROR ${result.error}` : `${result.outcome} current=${result.currentVersion ?? '?'} latest=${result.latestVersion ?? '?'}`)
    if (options.json) process.stdout.write(`${JSON.stringify(result)}\n`)
    else if (result.outcome === 'up-to-date') process.stdout.write(`${PACKAGE_NAME} ${result.currentVersion} is current (GitHub latest ${result.latestVersion}).\n`)
    else if (result.outcome === 'update-available') process.stdout.write(`${PACKAGE_NAME} ${result.latestVersion} is available on GitHub (installed ${result.currentVersion}).\n`)
    else if (result.outcome === 'updated') process.stdout.write(`${PACKAGE_NAME} updated ${result.currentVersion} -> ${result.installedVersion} from GitHub; MCP restart confirmed: ${result.restart?.confirmed ?? 'not requested'}.\n`)
    else if (result.outcome === 'updated-restart-unconfirmed') process.stdout.write(`${PACKAGE_NAME} files updated to ${result.installedVersion}, but MCP restart was not confirmed: ${result.restart.reason}.\n`)
    else process.stderr.write(`${PACKAGE_NAME} GitHub update failed: ${result.error}\n`)
    return exitCode
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  try {
    process.exitCode = await main(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(`${error.message}\n\n${USAGE}`)
    process.exitCode = 1
  }
}
