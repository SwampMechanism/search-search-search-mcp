# Local Runtime Patch

The vendored Transformers.js 4.2.0 runtime receives a six-replacement patch for
pinned tokenizer discovery. Pipeline preflight and tokenizer metadata discovery
must forward `revision`, `cache_dir`, and `local_files_only`; otherwise a
revision-only offline cache can produce a pipeline with a null tokenizer.

The patch changes option propagation, not model weights, pooling, normalization,
or inference precision. It does not enable remote fallback.

- Original SHA-256: `1dc55b57189c1e800d6a83e001d1a7fd999145b117805a686e16f327eb0eb177`
- Patched SHA-256: `be9d5de42e2084c843d589d76e83e77a7e603cbbbdb5308d3c7affffea168b17`
- Reproduction: `node scripts/patch-transformers-revision.mjs`
- Regression test: `test/transformers.revision.test.ts`

The patch script is idempotent for this runtime and rejects unreviewed runtime
updates. Existing embedding fingerprints change so derived vectors can be
rebuilt without deleting source records. Startup build identity includes the
vendored runtime bytes.

## Stealth runtime and nested launch plugins (v0.2.2)

`vendor/puppeteer-extra-plugin-stealth/` is npm release 2.11.2 unchanged:
`index.js`, `index.d.ts`, all `evasions/`, `LICENSE` and the upstream manifest
are copied.
Stealth's `user-agent-override` evasion declares `user-preferences` as a
playwright-extra plugin dependency. That dependency is required, not optional:
removing it in v0.2.1 made every real Stealth launch throw
`Error: Plugin dependency not found`.

Two more upstream npm releases are copied under `vendor/`:

- `puppeteer-extra-plugin-user-preferences@2.4.1`: `index.js`, `LICENSE` and the
  original manifest are unchanged. It collects `userPreferences` data from
  `user-agent-override` (the `intl.accept_languages` override) and depends on
  `user-data-dir` and `deepmerge@4.3.1`.
- `puppeteer-extra-plugin-user-data-dir@2.4.1`: `LICENSE` and version are
  unchanged; its manifest drops `fs-extra` and `rimraf`. `index.js` has two
  local substitutions only: preference file creation uses
  `fs.promises.mkdir(..., { recursive: true })` followed by
  `fs.promises.writeFile` instead of `fs-extra.outputFile`; temporary-directory
  cleanup uses `fs.rm(path, { recursive: true, force: true, maxRetries: 4 },
  callback)` instead of `rimraf(path, { maxBusyTries: 4 }, callback)`. This
  preserves recursive creation, retry-on-busy and debug-only error reporting
  with Node >=22.23.4, without the `rimraf 3.0.2` → `glob 7.2.3` advisory chain.

`build/browser.js` loads the local packages and registers every enabled
`stealth/evasions/*` module plus the nested `user-preferences` and
`user-data-dir` factories through `setDependencyResolution`. It also passes
the real persistent profile as `userDataDir` in the plugin options:
playwright-extra supplies that first argument to vanilla Playwright separately,
so without this upstream `user-data-dir` would create and leak an unused
temporary directory instead of writing the profile's `Default/Preferences`.
`puppeteer-extra-plugin@3.2.3`, `debug@4.4.3` and `deepmerge@4.3.1` are exact
runtime dependencies in both manifests. `rimraf` and `glob` remain absent.

`tests/probe-dependency-security.mjs` prepares the real playwright-extra
plugin list, requires all 19 resolved plugins and checks the preference data.
It runs without a browser or any dependency from stale repository-root
`node_modules`; the release consumer smoke and live update additionally launch
Chromium and execute a real search through the installed MCP.
