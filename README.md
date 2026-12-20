# Search Search Search MCP

![tests](https://github.com/SwampMechanism/search-search-search-mcp/actions/workflows/ci.yml/badge.svg)
[![GitHub release](https://img.shields.io/github/v/release/SwampMechanism/search-search-search-mcp)](https://github.com/SwampMechanism/search-search-search-mcp/releases/latest)

A stdio MCP server for AI agents that searches Google in a real browser, reads the
pages it finds and returns the text with the links it resolved.

It can run as a plain stdio MCP server for any MCP-capable host or harness, and the
same package is an installable DeepSeek Harness bundle.

It is not a search index. Google does the indexing; this server does the work that
comes after a results page: resolving Google's redirect tokens, reading the pages,
extracting their content and reporting what was actually obtained.

## What it is

- MCP tools: `search`, `search_parallel`, `scholar_search`, `extract`, `health`.
- A browser client with a persistent profile, not an HTTP client.
- No API key, no proxy fleet, no second search engine.
- An optional local project memory, off unless `SURF_RESEARCH=true`.

## What it does

### Search

- runs the query in Chromium and reads the rendered results page.
- the SERP parser keeps several candidate selectors, verifies the result block
  geometrically and records which strategies work. A Google markup change drops one
  strategy instead of breaking the parse, and `health` shows the win and loss
  counts per strategy.
- ad blocks are filtered out of the result set.
- `pages` (1 to 5) walks further SERP pages only when the call asks, one page at a
  time, and stops early when the requested number of results is reached. Results
  repeated across pages are dropped.
- `search_parallel` runs 2 to 12 independent queries in one call, keeps a separate
  result group per query and marks a page that already appeared as `duplicate_of`
  instead of repeating it. Google's original order is preserved.
- `scholar_search` returns paper metadata: authors, venue, year, citation count and
  a full-text link when one exists.

### Link resolution

Google returns `/url` and `/goto` tokens rather than direct addresses.

- tokens are resolved inside the browser session that ran the search, with its
  cookies, bounded concurrency and a time budget.
- redirect notice pages are unwrapped to their destination.
- a localized Google verification countdown is waited out and its Continue button is
  clicked once enabled, then the same link is resolved instead of being dropped.
- a link that does not resolve is reported as unresolved, and the totals count only
  what was actually read.

### Reading pages

- `extract` reads one URL: main content through Mozilla Readability, HTML converted
  to Markdown, and a fallback text extractor when Readability fails.
- search calls can set `extract_mode` to `none`, `abstract` or `full`, so snippets
  or page text arrive without a second request. `extract` has matching `metadata`,
  `abstract` and `full` modes.
- PDF text, native DOCX, PPTX and HWP reading, image metadata and optional OCR.
  Bibliographic metadata is merged when a PDF carries it.
- GitHub repositories are read as README plus sparse code indexing.
- every capture reports `extraction_quality`, `source_length` and `truncated`, so a
  stub page is not passed off as a full read.
- captures are kept for 5 minutes; `body_handle` with `query` and `exclude_spans`
  reads more of the same capture without another fetch, and `deep_read` raises the
  capture ceiling for large sources.

### Links inside pages

- a fully read page yields the links inside its content, each with anchor text, a
  canonical URL and a type: repository, repository file, pull request, issue,
  paper, documentation, benchmark, dataset, specification, video, discussion forum
  or article.
- tracking parameters are stripped, junk hosts and paths are dropped, duplicates
  are removed, and the result is capped at 20 links per page and 3 per host by
  default.
- the agent chooses which links to open. Nothing is followed automatically.

### Reports and caching

- responses carry a research contract that marks each requirement as met, partial or
  missing, lists evidence candidates and suggests the next action.
- a failed or empty retrieval is reported as degraded, never as answered.
- caches: search results for 15 minutes, degraded and empty answers for 5, extraction
  captures for 5 minutes or 16 MB.
- the limiter holds traffic at ten requests per minute by default and waits for a
  slot within its budget instead of failing the call.
- the debug log attributes time per phase when `SURF_DEBUG_LOG` is set.

### Diagnostics

- `health` reports the limiter, cache contents, selector statistics, browser pool
  state, CAPTCHA counters and the build identity.

### Project memory (optional)

- exact, keyword, vector and graph retrieval over indexed local sources, fused with
  RRF, plus durable records, snapshots and exports, on an embedded database.
- off unless `SURF_RESEARCH=true`.

## The CAPTCHA solver

The repository includes a CAPTCHA solver that answers checkbox and image-grid
challenges in the same tab. It is disabled by default: a challenged search stops
and reports the block, and the recovery window goes to a person.

The solver works. The probe behind `npm run test:captcha` clears a real 3x3
challenge on a cold profile in about 100 seconds, and the GAIA run in Results
cleared 13 checks. It is a research component for personal use, not the point of
the product, and it can change between versions.

Enable it with `SURF_CAPTCHA_AUTO=on`. It can then use:

- a bundled 14-class ONNX classifier, offline, no key. On by default when the
  solver is on (`SURF_CAPTCHA_CLASSIFY=on`).
- an optional vision endpoint for grids the classifier cannot name
  (`SURF_CAPTCHA_VISION_URL`, any OpenAI-compatible image model).
- a person: a headed window with a `SURF_CAPTCHA_HUMAN_MS` budget, which is also
  the only option when the solver is off.

A notice page with no challenge widget at all is treated as a hard block and
reported, not waited out. On a headless host set `SURF_CAPTCHA_HEADLESS=on`; a
challenge then ends the call. The classifier clears ordinary 3x3 grids. A dynamic
4x4 chain can outlast it and needs the vision endpoint or a person.

The separate "Verifying your request" countdown on a SERP or a Google redirect is
not a CAPTCHA. Its text is localized, but it enables a Continue button after a
pause and resumes the request. Search waits for that button and clicks it, up to
`SURF_VERIFY_WAIT_MS` (45 seconds by default) per page, so slow verification does
not turn into an empty answer or an unresolved link.

## Install

### GitHub Releases (DeepSeek Harness)

GitHub Releases are the bundled update channel. Every published release runs the
`github-release` workflow: it tests the tagged source, attaches
`search-search-search-mcp.tgz` plus its SHA-256 checksum and publishes the same
version to npm as a public package with provenance. The workflow requests GitHub
OIDC (`id-token: write`) and authenticates the npm publish with the encrypted
repository secret `NPM_TOKEN`; no token is stored in the repository files.

An installed Harness profile updates itself from the latest release without an
npm registry request:

```powershell
node scripts/github-updater.mjs --profile desktop --check   # report only
node scripts/github-updater.mjs --profile desktop           # update and restart search MCP
```

The updater verifies the GitHub asset digest, saves the versioned tarball under
the profile's `vendor/`, pins `file:vendor/...tgz` in its `package.json` and lockfile,
replaces the installed package files without touching pnpm-owned `node_modules`,
waits for Harness to respawn the search MCP child, and reloads its bundle so the
Plugins page replaces the cached version and source with the new release. The reload
is triggered by a versioned YAML comment appended to the profile patch, which makes
Harness HMR recompose the changed bundle. It uses Node.js built-ins;
the pnpm bundle shipped with Harness only rewrites the lockfile offline. This keeps
the installed runtime dependencies while future package updates come from GitHub.
On Windows the included `DSH Search GitHub Update` scheduled task checks at logon
and every six hours, and logs to `~/.dsh/search-search-search-updater.log`.

### npm

The npm registry carries the current release alongside GitHub Releases, so the
same server can be run through `npx` or installed globally:

```powershell
npx -y search-search-search-mcp --version
npx -y search-search-search-mcp
```

The second command is the stdio server, so connect it to a host or keep it in a
terminal. `npm install -g search-search-search-mcp` puts the same command on PATH.
The package carries the server and its dependencies.

A system Chrome or Chromium is used as is. The DeepSeek Harness bundle downloads
Playwright's Chromium during activation when no browser is found; the plain server
uses `CHROME_PATH` or fails with the install command it needs.

### From a checkout

```powershell
git clone <this repo> search-search-search-mcp
cd search-search-search-mcp
npm run install-deps          # engine deps from package-lock.json, plus the package-root runtime deps (Host schema is one of them)
npm run install-browser       # the Chromium build matching the pinned playwright
```

`--ignore-scripts` is required: the upstream package's `prepare` hook runs `tsc`,
but the published tarball ships build output only and no `src/`. Skipping scripts
also keeps optional dependencies intact, which `sharp` needs for classifier
preprocessing.

If you already have a Chromium or Chrome you trust, skip `install-browser` and set
`CHROME_PATH` to that executable. Disk use is about 900 MB for dependencies, 150 MB
for Chromium and 20 MB for the classifier.

## Configure

This is a plain stdio server. Any host that can spawn a process and pass it
environment variables can run it. For the npm registry install, the command is:

```powershell
npx -y search-search-search-mcp
```

From a checkout, use `node third_party/search-engine/build/cli.js` in the same
place.

[`config/search-search-search.env.example`](config/search-search-search.env.example)
lists the settings with their defaults and the values measured for this project,
without assuming any particular host. The server reads the process environment
only and does not load that file itself, so pass it to your host, point
`node --env-file=` at it, or export the values. An empty environment runs on the
defaults. [`config/dsh-profile.example.yml`](config/dsh-profile.example.yml)
carries the same values in DeepSeek Harness profile shape.

The reference environment pins `SURF_LOCALE=en-US`, because the page markers and
the solver's challenge wording are English.

### Host configuration

A host needs the command, a working directory and the environment. The exact
configuration file depends on the host; this is the common shape:

```json
{
  "mcpServers": {
    "search-search-search": {
      "command": "npx",
      "args": ["-y", "search-search-search-mcp"],
      "env": {
        "SURF_PROFILE_ROOT": "<HOME>/search-search-search-profile",
        "SURF_LOCALE": "en-US"
      }
    }
  }
}
```

From a checkout, use `node` and `<REPO>/third_party/search-engine/build/cli.js`
instead. The key is the name that host will show. The tools are `search`,
`search_parallel`, `scholar_search`, `extract` and `health`.

### DeepSeek Harness

The package is also an installable DSH bundle: `package.json` declares
`dsh.bundle` and [`cordis.patch.yml`](cordis.patch.yml) registers the server
through the profile's MCP manager. The command path is derived from
[`index.js`](index.js), so the same package works from a checkout or from npm.
Add it from **Plugins** > **Add plugin** with `search-search-search-mcp`; for a
checkout point Add plugin at the repository. The CLI route is
`dsh plugin add search-search-search-mcp --profile <name>`, which installs the
package for a profile. The repository carries the `dsh-plugin` and
`deepseek-harness` topics, so community catalogs can find it; in a profile with
the plugin market, install it from **Plugins** > **Plugin Market** > **Discover**.
[`docs/DETAIL.md`](docs/DETAIL.md) lists the options and limits. The profile
fragment above is the manual equivalent.

#### Native settings in Harness

Open **More → Settings → Search Search Search**. It is a plugin section in the
same settings rail as Archived sessions, with English and Russian copy. Edits are
saved to the current profile immediately and passed to the MCP server without
reloading the plugin; the server is restarted with the new environment when the
launch configuration actually changes.

The first switch is **Automatically recognize and solve CAPTCHA** (`captchaAuto`).
It is off for a fresh installation, so a challenged search waits for a person.
Switch it on to let the built-in classifier or your vision endpoint solve
checkbox and image-grid challenges. The rest of the CAPTCHA section controls the
classifier, minimum confidence, vision endpoint URL/model/key and timeout,
headless challenge mode, and the solver and human-wait budgets.

| Section | Settings |
| --- | --- |
| CAPTCHA | `captchaAuto`, `captchaClassifier`, `captchaMinConfidence`, `captchaVisionUrl`, `captchaVisionModel`, `captchaVisionKey`, `captchaVisionTimeoutMs`, `captchaHeadless`, `captchaTimeoutMs`, `captchaHumanMs` |
| Search and browser | `browserHeadless`, `locale`, `allowPrivate`, `humanlikeMode` (`off`, `inline`, `background`), `idleCloseMs`, `usePool` |
| Advanced: limits and timeouts | `llmHeal`, `navTimeoutMs`, `cacheTtlSearchMs`, `rateLimitPerMin`, `rateLimitWaitMs`, `resolveConcurrency`, `resolveGateMs`, `resolveBudgetMs`, `verifyWaitMs`, `siteChallengeMs` |
| Advanced: MCP server | `chromePath`, `profileRoot`, `command`, `startupTimeoutMs`, `toolCallTimeoutMs` |

Typed values are stored in the plugin's `config` in `cordis.patch.yml`. Existing
plain `env` entries remain supported: the plugin applies them first, typed
fields win once changed from their defaults, and entries with no typed
equivalent (for example `SURF_DEBUG_LOG` and `SURF_CAPTCHA_DEBUG_DIR`) are kept.
The standalone stdio server has no settings page and continues to read only the
environment variables in [`config/search-search-search.env.example`](config/search-search-search.env.example).

## Tests

```powershell
npm test              # offline: search engine contracts, MCP/client surface, native settings
npm run test:live     # live Google, including a possible visitor check
npm run test:captcha  # the solver against a cold profile
```

`npm test` passes locally with 12, 22, 19, 14, 18, 10, 7 and 18 checks (120 total)
and runs in CI. The settings probe checks the Host's volatile schema and
environment translation, live MCP re-registration after an edit, and the native
page's registration, localization and control handlers. The dependency probe
checks the patched pins and generates small OOXML/PDF fixtures in memory to
exercise Xberg, OfficeParser/PDF.js, LiteParse/PDFium, yauzl, Stealth loading and
playwright-extra's recursive resolution of every Stealth plugin dependency.
The live probes open a throwaway profile, so Google often challenges them on
purpose, which is what they test.

## Security and dependencies

Release **0.2.2** fixes a runtime regression in 0.2.1: the vendored Stealth
plugin omitted its actually required nested `user-preferences` chain, so the
first browser launch with Stealth enabled failed with
`Plugin dependency not found`. The dependency refresh from 0.2.1 remains:

| Component | v0.2.1 | What changed |
| --- | --- | --- |
| `officeparser` | `8.9.1` (was `7.8.0`) | Brings `pdfjs-dist 6.5.438` (was `6.1.200`), above the `6.2.108` fix for PDF scripting / arbitrary JavaScript in [CVE-2026-16633](https://github.com/advisories/GHSA-hq66-cqwq-w95j). OfficeParser remains the DOCX/PPTX fallback; the primary PDF path is LiteParse/PDFium. |
| `yauzl` | `3.4.0` (was `3.2.0`) | The ZIP reader calls `getLastModDate()` in its compatibility probe; `3.4.0` is above the `3.2.1` fix for the malformed NTFS timestamp off-by-one in [GHSA-gmq8-994r-jv83](https://github.com/advisories/GHSA-gmq8-994r-jv83). |
| Stealth runtime | vendored Stealth `2.11.2` + `user-preferences`/`user-data-dir` `2.4.1` | Stealth's `user-agent-override` evasion depends on `user-preferences`, which depends on `user-data-dir`. All three packages are loaded from [`vendor/`](third_party/search-engine/vendor). The local `user-data-dir` uses Node's built-in `fs.rm`, `fs.mkdir` and `fs.writeFile` instead of `rimraf 3.0.2` and `fs-extra`; `deepmerge 4.3.1` is pinned directly. Evasions and licenses are unchanged, and `rimraf`/`glob` are no longer installed at all. The browser launcher passes the real persistent profile to the nested plugin so preferences are written there, without an extra temporary directory per launch. |

`npm run audit:deps` runs `npm audit --omit=dev` against the engine lockfile.
At the v0.2.2 release it reports **0 vulnerabilities** across all severities
(the v0.2.0 baseline was 8: 2 high, 6 moderate). The audit uses the live npm
advisory database, so rerun it after new advisories; the offline dependency
probe checks the pins and compatibility, not future advisories.

OfficeParser 8.9.1 requires Node `>=22.23.4 <23`, `>=24.22.1 <25` or
`>=26.12.1`; both package manifests declare that range. The GitHub updater
refreshes the profile's runtime dependencies with Harness's bundled pnpm when it
installs a release, rather than replacing only the top-level files.

The isolation model is layered, not a guarantee:

- Page JavaScript runs in bundled Chromium with its renderer sandbox enabled.
  The main search browser uses a dedicated persistent profile. `extract` uses
  its own fresh headless context with service workers and downloads disabled,
  WebSockets closed, and bounded GET/HEAD resources. Page markup is returned
  as text; Node does not execute it.
- PDF/image/OOXML parsers run in a child Node process with a 256 MiB heap,
  input/expansion limits and a timeout. Native modules (PDFium, Sharp/libvips,
  Xberg, ONNX Runtime) are allowed there, so a memory-corruption exploit could
  in principle cross the Node permission boundary. The MCP process itself runs
  with the host user's OS rights.
- Page text is untrusted input to the model. The markers are not a deterministic
  defense against prompt injection. Use a restricted research agent/tool policy
  when browsing untrusted pages with a shell-capable host.
- `SURF_ALLOW_PRIVATE=false` (or **Allow private network addresses** off) keeps
  the DNS-pinned public-address checks active. Setting it to `true` deliberately
  permits extraction readers to reach loopback and LAN addresses.

## Results

- live run with the solver enabled: visitor check cleared in 76 seconds, 4 results
  returned, every link resolved. A deep search resolved 8 of 8 links in 33
  seconds, and `extract` returned 5 typed links in 2.7 seconds.
- the classifier alone cleared ordinary 3x3 grids in about 100 seconds. It did not
  clear a dynamic 4x4 chain within one budget; the vision endpoint and a person are
  the fallbacks.
- GAIA Level 3, 26 questions: 24 exact matches and 25 by human judgement. Method,
  model settings and caveats are in
  [benchmarks/gaia/README.md](benchmarks/gaia/README.md).

## Intended use

One person, one agent, one question at a time: look something up, read a few pages,
come back with sources.

Made for:

- individual research with a personal AI agent, where a person starts the work;
- following a result, opening a PDF, checking a claim;
- occasional lookups of publicly accessible pages;
- following a link found inside a page to its original source.

Not made for:

- bulk harvesting or crawling whole sites;
- unattended loops with no human and no question;
- being the guaranteed search backend of a team or a nightly job.

The solver stays off unless you enable it. With it on, a challenge is answered in
the same tab and the query continues; if Google replies with a plain notice, the
call reports that and stops. That remains a convenience for personal research,
not a claim about Google's terms.

The server is independent and not affiliated with Google.

## Layout

```
.github/workflows/    CI: the offline test suite
ACKNOWLEDGEMENTS.md   who made what, and what is still uncertain
THIRD_PARTY_NOTICES.md license record for vendored code, model, and data
UPSTREAM.md           provenance and the exact delta against upstream
benchmarks/gaia/      the GAIA Level 3 reproduction: local data loader, grader, aggregate score
config/               reference environment, plus one host integration example
cordis.patch.yml      DSH bundle patch
docs/DETAIL.md        DSH plugin page
icon.svg, locale/     DSH plugin metadata
index.js              DSH bundle entry
tests/                offline checks, live probes, challenge probes
third_party/
  search-engine/      vendored upstream build (patched in place)
```

## License

**AGPL-3.0-only.** The full text is in [LICENSE](LICENSE), and it applies to this
project's own files.

Copyright (c) 2026 Search Search Search MCP contributors.

Vendored components keep their own licenses and are not relicensed: the upstream
engine is MIT, the Transformers.js runtime is Apache-2.0, and the bundled
classifier is an MIT project's export of weights trained with the AGPL-3.0
Ultralytics toolkit. That is why this repository is AGPL-3.0-only.
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) records each component.

Running the server for yourself, or offering unmodified services, is unaffected by
the AGPL network clause. Section 13 applies when a modified version is offered as
a network service.

## Acknowledgements

Almost none of the hard parts are ours. What this build uses is credited below.

### Software and engines

1. **[HarimxChoi](https://github.com/HarimxChoi), [Google Surf MCP](https://github.com/HarimxChoi/google-surf-mcp)** (MIT).
   The engine this project is built on: browser architecture, SERP handling,
   extraction, auto ontology, the research contract. Vendored at
   [`third_party/search-engine`](third_party/search-engine) and patched in place.
   See [UPSTREAM.md](UPSTREAM.md) for every change.
2. **[Vincent Kaufmann](https://github.com/engram-ae), [NoAPI Google Search MCP](https://github.com/engram-ae/noapi-google-search-mcp)**.
   A reference implementation of browser-first Google search and content tooling
   (page fetching, media and feed handling). Not vendored, credited as design
   input.
3. **[YIJUN KIM (cateyelow)](https://github.com/cateyelow), [reCAPTCHA IA Solver](https://github.com/cateyelow/recaptcha_ia_solver)** (MIT).
   The 14-class tile classifier behind the optional solver. The ONNX export ships
   in this repository and is driven by our own
   [`captchaClassify.js`](third_party/search-engine/build/captchaClassify.js).
   The repository is MIT, and the trained weights follow the terms of the toolkit
   that produced them (next entry).
4. **[Ultralytics](https://github.com/ultralytics/ultralytics), YOLO** (AGPL-3.0).
   The architecture and training toolkit behind that classifier. Ultralytics
   licenses trained YOLO models under AGPL-3.0 by default, which is why this
   repository is AGPL-3.0-only.

### Training data and model provenance

5. **[DannyLuna](https://huggingface.co/DannyLuna), [recaptcha-57k-images-dataset](https://huggingface.co/datasets/DannyLuna/recaptcha-57k-images-dataset)**.
   One of the two image sets the classifier learned from.
6. **[verytuffcat](https://huggingface.co/verytuffcat), [recaptcha-dataset](https://huggingface.co/datasets/verytuffcat/recaptcha-dataset)**.
   The second image set.
7. **Brian (deathlyface), [recaptcha-dataset](https://github.com/AdityaJain1030/recaptcha-dataset)**.
   An earlier CAPTCHA image collection, plausibly an ancestor of the verytuffcat
   set.
8. **[Google](https://storage.googleapis.com/openimages/web/index.html), Open Images V7**.
   The corpus behind the `yolov8x-oiv7` detector the upstream solver uses as a
   fallback for challenge words outside its 14 classes.

What is vendored, what is used and what is still uncertain (including the
licensing of the verytuffcat images and the two readings of the YOLO terms) is in
[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md). The file-by-file license record is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Upstream provenance

The engine is a vendored, patched build of `google-surf-mcp` 1.1.8 (MIT), kept in
`third_party/search-engine`. It is not a GitHub fork: there is no upstream branch
to merge and no `src/` tree. Every modified file, with added and removed line
counts against the published package, is recorded in [UPSTREAM.md](UPSTREAM.md).
The server identifies itself as `search-search-search-mcp`.

Google and reCAPTCHA are trademarks of Google LLC. This project is not affiliated
with, sponsored by, or endorsed by Google.
