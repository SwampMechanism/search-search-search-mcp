import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CHECKSUM_ASSET, RELEASE_ASSET, compareVersions, ensurePnpmOverrides, markProfileForRecomposition, parseVersion, pnpmOverridesFor, selectReleaseAsset, sha256File, syncPackageTree,
} from '../scripts/github-updater.mjs'
import { announceBundleRefresh } from '../index.js'

let passed = 0
function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok ${passed} - ${name}`)
  } catch (error) {
    console.error(`  FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

check('release versions parse with or without a tag prefix', () => {
  assert.deepEqual(parseVersion('v0.1.4').core, [0, 1, 4])
  assert.deepEqual(parseVersion('2.3.1-rc.2').prerelease, ['rc', '2'])
  assert.throws(() => parseVersion('latest'), /Unsupported version/)
})
check('newer patch and minor releases compare greater', () => {
  assert.equal(compareVersions('v0.1.4', '0.1.3'), 1)
  assert.equal(compareVersions('0.2.0', '0.1.99'), 1)
  assert.equal(compareVersions('1.0.0', '0.9.9'), 1)
})
check('same release is equal and older is lower', () => {
  assert.equal(compareVersions('0.1.4', 'v0.1.4'), 0)
  assert.equal(compareVersions('0.1.3', '0.1.4'), -1)
})
check('stable release sorts above its prerelease', () => {
  assert.equal(compareVersions('0.1.4', '0.1.4-rc.1'), 1)
  assert.equal(compareVersions('0.1.4-rc.2', '0.1.4-rc.10'), -1)
  assert.equal(compareVersions('0.1.4-beta.1', '0.1.4-alpha.9'), 1)
})
check('stable-named asset is selected from a real-shaped release', () => {
  const asset = { name: RELEASE_ASSET, digest: 'sha256:abc', browser_download_url: 'https://example.invalid/asset' }
  const release = { tag_name: 'v0.1.4', assets: [{ name: CHECKSUM_ASSET }, asset, { name: 'versioned.tgz' }] }
  assert.equal(selectReleaseAsset(release), asset)
})
check('release without the stable asset is rejected', () => {
  assert.throws(() => selectReleaseAsset({ tag_name: 'v0.1.4', assets: [{ name: 'other.tgz' }] }), /has no search-search-search-mcp\.tgz/)
  assert.throws(() => selectReleaseAsset(null), /no release/)
})

check('SHA-256 matches an independent digest', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sss-updater-digest-'))
  try {
    const file = path.join(root, 'asset.tgz')
    const bytes = Buffer.from('search-search-search release bytes\n')
    writeFileSync(file, bytes)
    assert.equal(sha256File(file), createHash('sha256').update(bytes).digest('hex'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
check('package sync replaces changed files, adds nested files and removes stale files', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sss-updater-sync-'))
  try {
    const source = path.join(root, 'release')
    const target = path.join(root, 'installed')
    mkdirSync(path.join(source, 'build', 'new'), { recursive: true })
    mkdirSync(path.join(target, 'build', 'old'), { recursive: true })
    writeFileSync(path.join(source, 'package.json'), '{"version":"0.2.0"}\n')
    writeFileSync(path.join(source, 'build', 'search.js'), 'export const fixed = true\n')
    writeFileSync(path.join(source, 'build', 'new', 'googleVerify.js'), 'export const verify = true\n')
    writeFileSync(path.join(target, 'build', 'search.js'), 'old\n')
    writeFileSync(path.join(target, 'build', 'old', 'stale.js'), 'stale\n')
    syncPackageTree(source, target)
    assert.equal(readFileSync(path.join(target, 'build', 'search.js'), 'utf8'), 'export const fixed = true\n')
    assert.equal(readFileSync(path.join(target, 'build', 'new', 'googleVerify.js'), 'utf8'), 'export const verify = true\n')
    assert.equal(existsSync(path.join(target, 'build', 'old')), false)
    assert.equal(JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')).version, '0.2.0')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
check('package sync preserves installed node_modules owned by pnpm', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sss-updater-deps-'))
  try {
    const source = path.join(root, 'release')
    const target = path.join(root, 'installed')
    mkdirSync(source, { recursive: true })
    mkdirSync(path.join(target, 'node_modules', 'undici'), { recursive: true })
    writeFileSync(path.join(source, 'package.json'), '{"version":"0.2.0"}\n')
    writeFileSync(path.join(target, 'node_modules', 'undici', 'index.js'), 'dependency\n')
    syncPackageTree(source, target)
    assert.equal(readFileSync(path.join(target, 'node_modules', 'undici', 'index.js'), 'utf8'), 'dependency\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
check('package sync unlinks hardlinks instead of mutating the pnpm store', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sss-updater-hardlink-'))
  try {
    const source = path.join(root, 'release')
    const target = path.join(root, 'installed')
    const store = path.join(root, 'store.js')
    mkdirSync(source, { recursive: true })
    mkdirSync(target, { recursive: true })
    writeFileSync(store, 'original store content\n')
    linkSync(store, path.join(target, 'search.js'))
    writeFileSync(path.join(source, 'search.js'), 'new release content\n')
    syncPackageTree(source, target)
    assert.equal(readFileSync(path.join(target, 'search.js'), 'utf8'), 'new release content\n')
    assert.equal(readFileSync(store, 'utf8'), 'original store content\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
check('bundle activation announces the inventory change that refreshes Plugins', () => {
  const events = []
  announceBundleRefresh({ emit(name, payload) { events.push([name, payload]) } })
  assert.deepEqual(events, [['plugin-manager/changed', { reason: 'install' }]])
})
check('profile patch marker triggers recomposition once without changing YAML', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'sss-updater-patch-'))
  try {
    const patch = path.join(root, 'cordis.patch.yml')
    const original = '- insert:\n    - id: example\n      name: example-plugin\n'
    writeFileSync(patch, original)
    assert.equal(markProfileForRecomposition(patch, '9.8.7'), true)
    const marked = readFileSync(patch, 'utf8')
    assert.ok(marked.startsWith(original))
    assert.equal(marked.trimEnd().split('\n').at(-1), '# search-search-search-mcp GitHub update 9.8.7')
    assert.equal(markProfileForRecomposition(patch, '9.8.7'), false)
    assert.equal(readFileSync(patch, 'utf8'), marked)
    assert.equal(markProfileForRecomposition(path.join(root, 'missing.yml'), '9.8.7'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
check('release overrides map to pnpm selectors scoped to the Stealth cleanup chain', () => {
  assert.deepEqual(pnpmOverridesFor({ overrides: { rimraf: '4.4.1', glob: '15.0.9' } }), {
    'puppeteer-extra-plugin-user-data-dir>rimraf': '4.4.1',
    'rimraf>glob': '15.0.9',
  })
  assert.deepEqual(pnpmOverridesFor({}), {})
  assert.deepEqual(pnpmOverridesFor(null), {})
})
check('workspace override merge preserves settings and is idempotent', () => {
  const original = 'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nallowBuilds:\n  sharp: true\n'
  const expected = {
    'puppeteer-extra-plugin-user-data-dir>rimraf': '4.4.1',
    'rimraf>glob': '15.0.9',
  }
  const once = ensurePnpmOverrides(original, expected)
  assert.ok(once.startsWith(original))
  assert.ok(once.includes("overrides:\n  'puppeteer-extra-plugin-user-data-dir>rimraf': '4.4.1'\n  'rimraf>glob': '15.0.9'\n"))
  assert.equal(ensurePnpmOverrides(once, expected), once)
  const existing = "packages:\n  - .\noverrides:\n  glob: 7.2.3 # other plugin\n  'rimraf>glob': 9.3.5\nsettings:\n  autoInstallPeers: false\n"
  const merged = ensurePnpmOverrides(existing, expected)
  assert.ok(merged.includes('  glob: 7.2.3 # other plugin\n'))
  assert.ok(merged.includes("  'puppeteer-extra-plugin-user-data-dir>rimraf': '4.4.1'\n"))
  assert.ok(merged.includes("  'rimraf>glob': '15.0.9'\n"))
  assert.ok(merged.endsWith('settings:\n  autoInstallPeers: false\n'))
  assert.equal(ensurePnpmOverrides(merged, expected), merged)
  assert.equal(ensurePnpmOverrides('packages:\r\n  - .\r\n', expected).includes('\r\n'), true)
})

if (process.exitCode) {
  console.error(`github updater: ${passed}/14 checks passed`)
} else {
  console.log(`github updater: ${passed}/14 checks passed`)
}
