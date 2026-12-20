# Upstream provenance and local changes

Search Search Search MCP is a **new project** that vendors one upstream package
and patches it in place. It is not a GitHub fork: there is no upstream branch to
merge, no `src/` TypeScript tree, and no separate npm package to install. Credits
for the people, models and datasets this build relies on are in
[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md).

| | |
|---|---|
| Vendored package | `google-surf-mcp` |
| Upstream version | `1.1.8` (npm tarball `google-surf-mcp-1.1.8.tgz`, published build output) |
| Upstream repository | https://github.com/HarimxChoi/google-surf-mcp |
| Upstream license | MIT (`third_party/search-engine/LICENSE`) |
| Vendored location | `third_party/search-engine/` |
| Patching model | prebuilt `build/*.js` patched as text, in place |

The vendored tree is byte-identical to the build that was verified live (SHA-256
of all 121 build files), so what a checkout contains is what actually runs.

## How to reproduce the upstream baseline

```powershell
mkdir baseline; cd baseline
npm pack google-surf-mcp@1.1.8
tar -xzf google-surf-mcp-1.1.8.tgz
# baseline build: package/build (117 files)
```

Diffing it against `third_party/search-engine/build`, after normalizing line
endings on both sides (`git -c core.autocrlf=false diff --no-index --numstat`),
gives exactly the table below.

## Delta against upstream 1.1.8

Modified files: **13**, `+1045` / `−100` lines, **no upstream file removed**.
Files added: **4** (`+1021` lines of JavaScript and a binary model, plus the new
`googleVerify.js` helper below).

| File | + | − | What changed |
|---|---:|---:|---|
| `build/search.js` | 557 | 26 | `[notice-unwrap]` redirect-notice unwrapping, `[resolve-poll]` / `[resolve-poll-early]` / `[resolve-timing]` session-bound link resolution, `[resolve-cookies]` cookie-carrying fetch attempt, `[resolve-gate]` / `[verify-breaker]` / `[resolve-budget]` paced and bounded resolution, `[verify-fastfail]`, `[resolution-fanout]` bounded resolution parallelism, `[resolution-summary]` / `[search-timing]` latency attribution, `[debug-log]` opt-in trace, `[serp-pages]` opt-in multi-page SERP walking, `[meta-accurate]` truthful session token accounting, `[google-verify]` localized verification countdown wait and Continue click on SERP and redirect hops, with a longer resolution budget |
| `build/captchaRecover.js` | 207 | 14 | `[captcha-auto]` solver loop inside the recovery window (off unless `SURF_CAPTCHA_AUTO=on`), `[captcha-human]` third tier, `[captcha-hard-block]` detection, `[captcha-hidden]`, `[captcha-seed-url]`, `[recovery-success]` |
| `build/agent.js` | 67 | 9 | `[serp-pages]` agent-level depth parameter, `[cross-query-dedupe]`, `[degraded-ttl]`, `[empty-cache]`, `[scholar-empty-cache]`, `[search-timing]` phase attribution, limiter wait budget wiring and its `health` field |
| `build/config.js` | 5 | 1 | `[rate-wait]` configurable limiter wait budget (`SURF_RATE_LIMIT_WAIT_MS`, zero restores reject-only behaviour), `[research-off]` project memory off unless `SURF_RESEARCH=true` instead of upstream's default-on |
| `build/index.js` | 58 | 12 | `[captcha-wait]`, `[captcha-single-recovery]`, `[link-discovery]`, `[name]` server identity and instruction line use the project name |
| `build/extract.js` | 38 | 8 | outbound-link extraction (anchor text plus typed link classification) in the PDF and native-browser branches |
| `build/bootstrap-auto.js` | 34 | 15 | `[bootstrap-captcha]` first-run profile bootstrap |
| `build/nativeBrowser.js` | 27 | 1 | `[serp-pages]` depth on the native-browser path, shared `canonicalUrl` |
| `build/browser.js` | 23 | 5 | `[captcha-images]` challenge tile capture, `[consent-locale]` regional consent page |
| `build/researchRequirements.js` | 17 | 6 | missing-vs-degraded requirement assessment (a failed or empty retrieval is reported as degraded, never silently missing) |
| `build/parse.js` | 9 | 0 | extra anchor selectors for result-page parsing |
| `build/nativeBrowserBroker.js` | 2 | 2 | shared `canonicalUrl` |
| `build/version.js` | 1 | 1 | package identity and version |

New files added by this project (**+1103 lines** of JavaScript, plus the model):

| File | Lines | Purpose |
|---|---:|---|
| `build/captchaAuto.js` | 613 | free local CAPTCHA solver: challenge detection, tile-grid extraction, cascade over stealth → local classifier → optional LAN vision endpoint → human tier |
| `build/linkDiscovery.js` | 225 | typed outbound-link discovery used by `extract` |
| `build/captchaClassify.js` | 183 | ONNX classifier wrapper (3x3 grid → tile classes) |
| `build/googleVerify.js` | 82 | `[google-verify]` locale-independent detection of Google's countdown interstitial and bounded waiting/clicking of its enabled Continue button |
| `build/models/recaptcha_classifier.onnx` | 20,402,226 bytes | yolov8s-cls classifier, AGPL-3.0 (trained with the Ultralytics toolkit), from `cateyelow/recaptcha_ia_solver` |

## Behavior changes that matter to callers

- **CAPTCHA handling is opt-in and in-process.** Upstream fails the call with
  `CaptchaError`. The patched build keeps the free solver in the package but
  leaves it off unless `SURF_CAPTCHA_AUTO=on`; with it on, the solver runs while
  the call waits and only hands the window to a person when every free tier
  fails (`SURF_CAPTCHA_HUMAN_MS=0` opts out of the human wait).
- **Search depth is an explicit parameter.** `pages` (1–5) is chosen per call by
  the agent; the default remains one SERP page. Depth is never inferred from
  `limit` behind the caller's back.
- **Results report what actually resolved.** A link that could not be resolved
  is marked as such instead of being counted as a resolved source, and caches
  keep degraded sets for a shorter time.
- **Extraction returns link discovery.** `extract` reports outbound links with
  anchor text and a link type (repository, pull request, issue, paper,
  documentation, benchmark, discussion forum).

## Upgrading upstream

There is no merge path by design, so an upstream bump is a re-patch:

1. `npm pack google-surf-mcp@<next>` and unpack it next to the current tree.
2. Diff `package/build` against `third_party/search-engine/build` after line
   ending normalization; the table above is the complete change inventory.
3. Re-apply each change to the new build. The `[...]` markers in the table are
   literal strings in the source and are the fastest way to locate every hunk:
   `grep -rn '\[serp-pages\]' build`.
4. Copy the new `package-lock.json`, run `npm run install-deps`, then
   `npm test`.
5. Re-verify the CAPTCHA path (`npm run test:captcha`) before trusting the bump.

## v0.2.2 addendum: vendored Stealth and its nested launch plugins

In addition to the upstream patch above, `build/browser.js` imports
`vendor/puppeteer-extra-plugin-stealth/index.js` (Stealth 2.11.2, unchanged
from npm, including its manifest) and supplies the enabled evasions to
playwright-extra through `setDependencyResolution`.

Release 0.2.1 wrongly removed Stealth's `user-preferences` dependency as
unused. Its `user-agent-override` evasion really declares that dependency, and
playwright-extra resolves it recursively at browser launch; the missing module
caused `Error: Plugin dependency not found`. The repository smoke had resolved
the dependency from stale root `node_modules`, hiding the packaging bug.
Release 0.2.2 vendors `puppeteer-extra-plugin-user-preferences@2.4.1`
(unchanged) and `puppeteer-extra-plugin-user-data-dir@2.4.1` (local built-in-fs
patch replacing `rimraf` and `fs-extra`) under
`third_party/search-engine/vendor/`, and explicitly registers both modules.

The launcher also gives the nested `user-data-dir` plugin the actual persistent
profile path. Without it, playwright-extra's first positional argument is
outside the plugin options: the plugin writes preferences to an unused
temporary directory and leaves it behind on each launch. The npm dependencies
pin `puppeteer-extra-plugin@3.2.3`, `debug@4.4.3` and `deepmerge@4.3.1`
directly. Details and licenses are in
`third_party/search-engine/vendor/PATCHES.md` and `THIRD_PARTY_NOTICES.md`.
