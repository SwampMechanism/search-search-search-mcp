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

The vendored tree began as the published build verified live and is patched in
place. The complete local delta is inventoried below; the build now contains 122
JavaScript files, including the new budget helper.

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

Modified files: **15**, `+1383` / `−240` lines, **no upstream file removed**.
Files added: **5** (`+1369` lines of JavaScript, plus a binary model).

| File | + | − | What changed |
|---|---:|---:|---|
| `build/search.js` | 627 | 32 | `[notice-unwrap]` redirect-notice unwrapping, `[resolve-poll]` / `[resolve-poll-early]` / `[resolve-timing]` session-bound link resolution, `[resolve-cookies]` cookie-carrying fetch attempt, `[resolve-gate]` / `[verify-breaker]` / `[resolve-budget]` paced and bounded resolution, `[verify-fastfail]`, `[resolution-fanout]` bounded resolution parallelism, `[resolution-summary]` / `[search-timing]` latency attribution, `[debug-log]` opt-in trace, `[serp-pages]` opt-in multi-page SERP walking, `[meta-accurate]` truthful session token accounting, `[google-verify]` localized verification countdown wait and Continue click on SERP and redirect hops, with a longer resolution budget; HTTP countdown redemption with response cookies, referer and inline proof-of-work, plus lazy browser fallback tabs |
| `build/captchaRecover.js` | 207 | 14 | `[captcha-auto]` solver loop inside the recovery window (off unless `SURF_CAPTCHA_AUTO=on`), `[captcha-human]` third tier, `[captcha-hard-block]` detection, `[captcha-hidden]`, `[captcha-seed-url]`, `[recovery-success]` |
| `build/agent.js` | 208 | 36 | `[serp-pages]` agent-level depth parameter, `[cross-query-dedupe]`, `[degraded-ttl]`, `[empty-cache]`, `[scholar-empty-cache]`, `[search-timing]` phase attribution, limiter wait budget wiring and its `health` field; `[per-query-cache]` shared raw entries for parallel search; summary-only metadata and provenance trimming, compact reply metadata, bounded links and query-snippet fallback |
| `build/config.js` | 5 | 1 | `[rate-wait]` configurable limiter wait budget (`SURF_RATE_LIMIT_WAIT_MS`, zero restores reject-only behaviour), `[research-off]` project memory off unless `SURF_RESEARCH=true` instead of upstream's default-on |
| `build/index.js` | 147 | 102 | `[captcha-wait]`, `[captcha-single-recovery]`, `[link-discovery]`, `[name]` server identity and instruction line use the project name; `extract` summary default, tightly budgeted model-visible instructions/schemas/descriptions and bounded-summary output fields; `search_parallel` queries run on separate pages with bounded concurrency (`SURF_PARALLEL_QUERY_CONCURRENCY`, default 5) |
| `build/extract.js` | 38 | 8 | outbound-link extraction (anchor text plus typed link classification) in the PDF and native-browser branches |
| `build/bootstrap-auto.js` | 34 | 15 | `[bootstrap-captcha]` first-run profile bootstrap |
| `build/nativeBrowser.js` | 27 | 1 | `[serp-pages]` depth on the native-browser path, shared `canonicalUrl` |
| `build/browser.js` | 57 | 19 | `[captcha-images]` challenge tile capture, `[consent-locale]` regional consent page |
| `build/researchRequirements.js` | 17 | 6 | missing-vs-degraded requirement assessment (a failed or empty retrieval is reported as degraded, never silently missing) |
| `build/searchEvidence.js` | 3 | 2 | apply the shared reply-metadata budget after attaching evidence and the requirement contract |
| `build/parse.js` | 9 | 0 | extra anchor selectors for result-page parsing |
| `build/nativeBrowserBroker.js` | 2 | 2 | shared `canonicalUrl` |
| `build/version.js` | 1 | 1 | package identity and version |
| `guides/tools.md` | 1 | 1 | describe the compact evidence summary instead of removed lexical counters |

New files added by this project (**+1369 lines** of JavaScript, plus the model):

| File | Lines | Purpose |
|---|---:|---|
| `build/captchaAuto.js` | 613 | free local CAPTCHA solver: challenge detection, tile-grid extraction, cascade over stealth → local classifier → optional LAN vision endpoint → human tier |
| `build/linkDiscovery.js` | 225 | typed outbound-link discovery used by `extract` |
| `build/captchaClassify.js` | 183 | ONNX classifier wrapper (3x3 grid → tile classes) |
| `build/googleVerify.js` | 172 | `[google-verify]` locale-independent parsing of Google's countdown interstitial, inline proof-of-work solver, redirect target construction, and bounded waiting/clicking of enabled Continue through renewed interstitials |
| `build/metadataBudget.js` | 176 | relevance-ranked summary link budget, generic-meta/query-snippet comparison, compact reply metadata, and shared summary context policy |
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
- **Extraction is context-safe by default.** `extract` returns a bounded
  query-focused summary and at most six relevance-ranked links unless the caller
  explicitly requests `response_content="full"`. The in-memory snapshot remains
  lossless. Summaries omit raw-snippet hashes/ranges, disclose omitted links, and
  keep the query-specific Google snippet when a generic `meta_abstract` adds no
  query coverage.
- **Parallel queries reuse the shared cache.** `search_parallel` looks up each
  query in the same raw `search` namespace/key as single search, runs and caches
  only misses, and reports per-query reuse counts. Cache hits consume neither a
  limiter slot nor a browser request; degraded rows keep the short TTL.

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

## v0.3.1 addendum: handle-only reuse and eager first-call discovery

`extract` now accepts a live `body_handle` without a URL. `EvidenceBodyCache`
resolves the handle directly in the shared in-memory capture cache; the stored
snapshot identifies its URL and mode. Omitting `mode` with handle-only reuse uses
that stored mode. URL plus handle still checks both, and expired or mismatched
handles return structured `INVALID_ARGUMENT`. Response budgets, span exclusion and
lossless capture are unchanged. Eight synthetic checks in
`tests/test-extract-reuse.mjs` cover the path, and the MCP surface probe invokes
`extract` with only a stale handle to prove SDK input validation accepts it.

The root DSH wrapper now defaults `toolLoading` to `eager`, with the compacted
descriptions and six schemas present in the initial header. `on-demand` stays
selectable and still requires `load_tools` before the first call. The v0.3.1
surface probe measures 12,764 chars of eager instructions, descriptions and input
schemas; its density estimate is 2,970 tokens for the canonical six-tool server
entries, versus 621 tokens for the on-demand instructions, catalog and loader
before loading a tool. The v0.3.0 addenda below describe the earlier default.

## v0.3.0 addendum: context budgets and parallel reuse

The vendored engine changes are in `build/agent.js`, `build/index.js` and the new
`build/metadataBudget.js`. Capture and extraction remain lossless; budgets apply
only while shaping returned summaries. `build/index.js` also compacts shared
parameter descriptions, primary tool descriptions and `extract` defaults. Server
instructions are 1,304 chars with research off (1,455 with it on); the five default
eager definitions plus instructions total 10,848 chars. DSH's on-demand loader,
catalog and instructions total 2,246 chars before a tool is loaded.
Under the installed Harness's fixed-density tool-header meter, the five default
entries price at 2,492 tokens; on-demand instructions, catalog and loader start at
approximately 579 tokens.

Reply shaping now budgets derived metadata as well. Constant diagnostics are
removed while cache/extraction/omission counts, evidence next steps, fusion and
research contracts remain. Extracted summary rows drop capture hashes, lengths,
ranges and equal canonical URLs but keep URLs and body handles; explicit full
responses retain every provenance field. On identical captured replies this cut
model-visible JSON by 542–1,259 chars across the measured snippet, extraction and
parallel cases. Capture and extraction text are unchanged.

The root DSH wrapper passes `toolLoading` to `mcpManager.register` (default
`on-demand`, selectable as `eager` in native Settings) and the client adds the
English/Russian control. Plain stdio MCP clients ignore this DSH-only launch
option and receive the smaller eager definitions directly.

## v0.3.0 addendum: HTTP countdown redemption and concurrent query pages

Google throttles opaque `/goto` clicks with a "Verifying your request" page.
`resolveGoogleResult` now recognizes the inline counter in ordinary HTTP 200
responses, waits its published delay outside the request gate, and redeems the
redirect token with the response's rotated cookies and the interstitial as
referer. If `challengeString` is present, `solveGoogleChallenge` performs the
same repeated squaring modulo the published modulus and SHA-256 proof check as
Google's inline script, then appends `pows` and `powl` to the redemption URL.
This takes milliseconds of CPU; the countdown wait remains real and concurrent.
The browser fallback keeps waiting and clicking for other challenge shapes.

`search_parallel` runs browser-backed queries on separate pages of the same
warm profile (default five at once, `SURF_PARALLEL_QUERY_CONCURRENCY=1..12`).
Browser fallback pages for redirect workers are allocated lazily; most links
never need one. Live fresh five-query batch, `limit=10`, 2026-12-22: **54.1 s**
wall, all five `sources_found`, **45/45 links resolved**, no degraded reasons.
Its 20 HTTP countdowns included 16 with non-empty proof-of-work challenges;
none needed browser verification. The installed 0.2.2 trace earlier took
**301 s** for a different five-query batch and exposed 149 countdown waits over
one 21-minute span. Different queries and Google's variable delays make this an
observed before/after, not a fixed speed guarantee.

## v0.3.0 addendum: progressive Google search and hidden background delivery

The vendored engine gains `build/background.js` with two units:

- `SearchProgress` collects the accepted targets already discovered by
  `pickAndScoreResults` and their settled HTTP/browser redirect outcomes. A
  snapshot emits only settled direct URLs in SERP rank order, plus bounded
  pending previews (title, snippet, opaque Google URL). Cached rows are seeded
  separately; a local miss index maps back to its original parallel group.
  `waitForInitial` returns the original full promise if it finishes inside the
  grace/first-result/raw-wait windows, otherwise returns a partial snapshot
  without cancelling that promise.
- `BackgroundJobStore` persists a running job before its completion callback is
  attached, then atomically replaces the JSON with the terminal shaped MCP
  response or an explicit `BACKGROUND_TIMEOUT`/`INTERNAL` error. A later server
  start recovers unfinished jobs as `failed` with `BACKGROUND_INTERRUPTED`.
  Acknowledgment is an exclusive `wx` creation of a `.ack` sidecar; `.owner`
  sidecars associate a job with the originating Harness session. Jobs retain
  bounded terminal history and are removed with their sidecars when pruned.

Progress hooks were added to `build/search.js` (`reportProgress` for targets and
settled outcomes), `build/agent.js` (single and parallel cached seeding, both
provider paths), `build/nativeBrowser.js`, `build/nativeBrowserBroker.js`,
`build/nativeBrowserBrokerProcess.js` and `build/pool.js`. The native broker's
protocol version is 2 and its endpoint/profile directory suffix is `broker-v2`,
so a new client never attaches to an older broker that lacks progress frames.
`build/metadataBudget.js` preserves `pending: true` on early extraction metadata;
final extraction metadata and all existing budgets are unchanged.

`build/index.js` races fresh browser `search` and `search_parallel` through
`executeProgressively`, publishes an early shaped partial with `background.jobs`
and retains the original full extraction/re-ranking pipeline inside the job. It
exposes durable `search_background` (`list`, `status`, `collect`, `wait_ms`) and
recovers jobs before connecting stdio. The standalone server has no Host-side
wake-up; it exposes partial responses and manual collection.

The root `background-delivery.js` is the DeepSeek Harness companion. It extracts
running job ids from successful `tools/result` events, writes owner sidecars,
polls terminal job JSON, and atomically claims `.ack` before delivering the
result to the originating live agent as model-facing background context. The
message uses the durable non-user source `{kind:"tool-jobs", form:"notice",
summary}` understood by the DSH Chat projection; its `role:"user"` is only the
model-facing channel. A busy agent receives quiet `inject(message)` for its
next step; an idle agent receives `followup(message)` to wake it, rendered as a
collapsed internal job trigger rather than a user-authored bubble. Owner files
are rescanned after plugin reload, absent sessions remain pending, rejected
deliveries roll back their claim for retry, and manual collection suppresses
automatic delivery. The notification is a complete final payload, not a delta,
so extracted text for rows already shown as snippets is included. Root
`index.js` pins one shared absolute `SURF_BACKGROUND_JOBS_DIR`, adds the typed
`backgroundDelivery` switch (default on), and registers the watcher through
`ctx.effect`; `client.js` adds English/Russian settings copy and a tool card for
`search_background`.

No DuckDuckGo or paid API is involved. Tests added for this release cover the
collector, timing races, persistence/recovery/acknowledgment and Host delivery
against fake agents, including busy injection and idle non-user wake-up;
prompt-surface budgets were adjusted for the sixth tool. This release is still
`0.3.0`: the earlier unreleased `0.3.0` work is folded into the same version.
