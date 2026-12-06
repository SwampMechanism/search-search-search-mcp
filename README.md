# Search Search Search MCP

![tests](https://github.com/SwampMechanism/search-search-search-mcp/actions/workflows/ci.yml/badge.svg)

A search-and-read MCP server that opens a real browser session, reads the pages
it is given, answers the occasional visitor check locally when you ask it to, and
reports what it actually read instead of what it hoped to read.

## What it is

- A stdio MCP server exposing `search`, `search_parallel`, `scholar_search`,
  `extract` and `health`, plus the upstream research-memory tools.
- A browser client, not an HTTP client. Results come from a real Google results
  page rendered in Chromium with its own profile.
- An explicit-depth client: `pages` (1–5) is a per-call parameter the caller
  chooses. No hidden page walks.
- A reader that reports its own work: `extract` returns bounded text plus the
  links it found (anchor text and a link type), and searches mark the URLs they
  could not resolve instead of counting them as read.
- A project that needs no database and no API key. Research memory is optional
  and off unless configured.

### How it works with Google

It opens a browser, enters a query, reads the results page, and follows the links
it was given. There is no search API key, no proxy fleet, and no second search
engine.

That choice sets the constraints the build follows:

- **Spaced on purpose.** Requests pass our own limiter (ten per minute by default,
  which is upstream's own ceiling), so an over-budget call waits its turn instead
  of failing.
- **One persistent session.** The browser keeps its profile, so a repeated query
  arrives with the same cookies and history instead of from a blank session.
- **Visitor checks are reported, not forced.** By default the solver is off, so a
  challenged call stops and says so instead of clicking through the check.
- **A notice page ends the call.** A page carrying no challenge at all means
  Google asked to pause; the call reports that instead of retrying until
  something breaks.
- **Depth is explicit.** Extra result pages are read only when the caller asks
  for them, one page at a time.
- **The ranking is Google's.** It reads the page it was served; it does not
  re-rank the results.

## The CAPTCHA solver: included, working, off by default

Google occasionally asks a visitor check. This repository includes a small, free,
fully local solver for it, and it works: the live runs recorded further down
cleared real challenges with it, including image grids. The solver is a research
component, not the point of the project, and it is **disabled by default**.

What "off by default" means:

- `SURF_CAPTCHA_AUTO` defaults to `off`. A challenged call clicks nothing. The
  recovery window is shown to the person at the screen, and if nobody answers
  within `SURF_CAPTCHA_TIMEOUT_MS` the call reports the block instead of retrying
  until the budget ends.
- With `SURF_CAPTCHA_HEADLESS=on` the window stays hidden, which is what a
  headless server needs; a challenge then simply ends the call.
- Turning it on (`SURF_CAPTCHA_AUTO=on`) enables the local cascade described
  below, in the same tab, on the same query.
- Nothing leaves the machine unless you point the optional vision tier at an
  endpoint you control.

Why off by default: a stock search should stop and tell you when Google asks
something, instead of clicking on your behalf. The solver is also the part of the
project that necessarily has opinions about how a challenge should be answered,
so it stays opt-in. Turn it on when you would rather keep a research session
moving than wait at a checkbox.

Status: experimental and opt-in. It ships as a research convenience for personal
use, is disabled unless enabled, and may be changed or withdrawn between
versions. The search contract does not depend on it: with the solver disabled, a
search is still a search — it stops at the visitor check and reports it.

The tiers, all local:

| Tier | Setting | What it does |
|---|---|---|
| persistent profile | always on | a warm profile that is challenged less often than a fresh one |
| tile classifier | `SURF_CAPTCHA_CLASSIFY=on` | labels 3x3 image-grid tiles with the bundled ONNX model, no network |
| vision endpoint | `SURF_CAPTCHA_VISION_URL` | optional; asks any OpenAI-compatible image model about grids the 14 classes cannot name |
| person | `SURF_CAPTCHA_HEADLESS=off`, `SURF_CAPTCHA_HUMAN_MS` | keeps a real window open for a person, then continues in the same tab |

A hard block — a notice page with no challenge widget at all — is detected and
reported as such rather than waited out. Budgets for all of this are in the
reference environment.

## Install

```powershell
git clone <this repo> search-search-search-mcp
cd search-search-search-mcp
npm run install-deps          # npm ci --ignore-scripts in third_party (deps pinned by package-lock.json)
npm run install-browser       # the Chromium build matching the pinned playwright
```

`--ignore-scripts` is required: the upstream package's `prepare` hook runs `tsc`,
but the published tarball ships build output only and no `src/`. Skipping scripts
also keeps optional dependencies intact, which `sharp` (classifier
preprocessing) needs.

If you already have a Chromium/Chrome you trust, skip `install-browser` and set
`CHROME_PATH` to that executable.

Disk: ~900 MB for dependencies, ~150 MB for Chromium, 20 MB for the classifier.
GPU: not needed. API keys: none.

## Configure

This is a plain stdio server: any client that can spawn a process and pass it
environment variables can run it. The entry point is:

```powershell
node third_party/google-surf-mcp/build/cli.js
```

[`config/search-search-search.env.example`](config/search-search-search.env.example)
lists the settings with their defaults and the values measured for this project,
without assuming any particular host. The server reads the process environment
only; it does not load that file itself, so pass it to your host, point
`node --env-file=` at it, or export the values. Nothing is required to start: an
empty environment runs on the defaults.
[`config/dsh-profile.example.yml`](config/dsh-profile.example.yml) carries the
same values in DeepSeek Harness profile shape, if that is your host.

The reference environment pins `SURF_LOCALE=en-US`, because SERP markers and the
challenge phrases the solver understands are English-tuned.

### Client configurations

Claude Desktop (`claude_desktop_config.json`, forward slashes):

```json
{
  "mcpServers": {
    "search-search-search": {
      "command": "node",
      "args": ["<REPO>/third_party/google-surf-mcp/build/cli.js"],
      "env": {
        "SURF_PROFILE_ROOT": "<HOME>/search-search-search-profile",
        "SURF_LOCALE": "en-US"
      }
    }
  }
}
```

Generic stdio, the same command any other host would run:

```powershell
$env:SURF_PROFILE_ROOT='<HOME>/search-search-search-profile'; node third_party/google-surf-mcp/build/cli.js
```

The key in your client configuration is the name that client shows, so the
examples use `search-search-search`. The paths stay `google-surf-mcp` because that
directory is the vendored upstream package this build pins — upstream's own
identity, kept visible on purpose.

The server speaks JSON-RPC over stdio. The tools are `search`, `search_parallel`,
`scholar_search`, `extract` and `health`; the process announces itself internally
as `google-surf-mcp`, the upstream package identity.

## Tests

```powershell
npm test              # offline: link typing, research contract, MCP surface
npm run test:live     # live Google: three scenarios, including a real challenge
npm run test:captcha  # solver on a cold profile, plus forced-challenge behaviour
```

The offline suite runs in CI on every push
([`.github/workflows/ci.yml`](.github/workflows/ci.yml)). The live suites open a
throwaway profile, so Google usually challenges them on purpose — that is the
point: they exercise the visitor check, not a warm cache.

Probe exit codes: `0` cleared, `2` a page with no challenge widget on it at all
(nothing to solve — a hard block reported as such), `1` a challenge that stayed
unsolved.

## Measured results

From a clean checkout, on 2026-12-06. Offline suites:

| Check | Result |
|---|---|
| `tests/test-link-discovery.mjs` | 22 passed, 0 failed |
| `tests/test-research-contract.mjs` | 19 passed, 0 failed |
| `tests/probe-mcp-surface.mjs` | 18 passed, 0 failed |

Live suites, twice on the same machine and network, differing only in which
challenge tiers were enabled:

| Tiers enabled | Result |
|---|---|
| local classifier only | `simple` FAIL — challenge not cleared within 170 s / 10 rounds; `deep` passed, 8/8 links resolved in 33 s; `extract` passed (5 links, 3 documentation). Verdict: 2 passed, 1 failed |
| + LAN vision tier | `simple` passed: challenge cleared in 76 s / 3 rounds (one round escalated to vision on a 4x4 grid), 4 results, 4/4 resolved, 102 s total; `deep` passed, 8/8 resolved in 33 s (second page parsed in 11 s); `extract` passed in 2.7 s. Verdict: 3 passed, 0 failed |

Challenge probes, same day:

| Check | Result |
|---|---|
| `tests/probe-captcha-solver.mjs`, cold profile | challenge served (`a fire hydrant`, 3x3), cleared locally, 10 result headings, exit `0` |
| `tests/probe-forced-captcha.mjs` | exit `2` — `/sorry` notice with no challenge widget after 12 s, detected as a hard block instead of spinning out the budget |

The second row above is the limit of the offline tier: it clears ordinary
3x3 challenges unaided (it did that earlier the same day in ~103 s / 6 rounds),
but a dynamic 4x4 chain can outlast it. That is what the vision tier and the human
tier exist for.

### GAIA Level 3

The 26 public Level 3 validation questions were re-run against this build, one agent per
question with the server as its only web access: **24/26 exact matches (92.31%)**, plus one
answer that is right in substance and written differently (`100 million` for `100000000`),
so 25/26 by human judgement. The upstream README quotes 22/26 for the same benchmark and the
same model. The pass took 376 minutes with four agents in parallel, added 92 distinct Google
queries to the server's 15-minute cache, and cleared 13 visitor checks — with the solver
enabled, because that run predates the off-by-default change.

Method, model settings, caveats and the two misses are in
[benchmarks/gaia/README.md](benchmarks/gaia/README.md).

## Limits, stated plainly

- **Google only, by choice.** No fallback provider and no proxy pool. If Google is
  not ready to answer, the call says so.
- **Result links are session-bound.** Opaque SERP tokens resolve inside the browser
  context that performed the search; a result set that cannot be resolved is
  reported as degraded, not as success.
- **Quality is Google's quality.** If a SERP is weak, the output is weak. What is
  guaranteed is bookkeeping: an unresolved link is never counted as a read source.
- **The cache is short.** 15 minutes for search results, 5 for a degraded set —
  not 24 hours, so a repeated query does not return a stale result.
- **Extraction is text extraction.** PDFs arrive as plain text; Markdown
  reconstruction can lose complex table layout. Verify exact values against the
  plain-text pass when a number matters.
- **A visitor check costs time.** Budgets are in the reference environment; a
  call that waits is working as designed, not hanging.
- **Speed depends on settings.** `SURF_HUMANLIKE_MODE`,
  `SURF_RESOLVE_CONCURRENCY`, `SURF_RESOLVE_GATE_MS`, `SURF_RESOLVE_BUDGET_MS`,
  `SURF_RATE_LIMIT_PER_MIN` and `SURF_RATE_LIMIT_WAIT_MS` set typed-query cadence,
  link-resolution parallelism, redirect spacing, the time one search may spend
  resolving, and the limiter budget. The reference environment carries the
  measured values; upstream's defaults are more conservative. In our runs a
  search that resolves links took 8.7–9.3 s at `limit` 5–10 after this work, and
  a link Google answers with its notice page is reported as deferred rather than
  waited for.

## Intended use & responsible usage

Search Search Search MCP is a personal research tool: one person, one agent, one
question at a time. It is built to look something up, read a few pages properly,
and come back with sources — not to be the search backend of an entire company.

**Made for**

- Individual research with a personal AI agent, where a person starts the work.
- Hands-on exploration: following one result, opening a PDF, checking a claim.
- Occasional, task-shaped lookups of publicly accessible pages.
- Seeing how a search actually resolved, down to which link refused to open.

**Not made for**

- Bulk harvesting, crawling whole sites, or building a dataset off its back.
- Continuous unattended querying: no human, no question, only a loop.
- Being a guaranteed-uptime search API for a team, a CI job, or a nightly cron.
- Winning arguments with websites: it reads what the site published.

**What the build does to keep traffic low**

- Ten requests a minute by default, from our own limiter — not Google's. Over
  budget a call waits for its slot instead of failing.
- Extra result pages only when a call explicitly asks (`pages`), one page at a
  time, five at most.
- A warm browser profile (the same session reused), never a proxy fleet.
- Results cached for 15 minutes, so a repeated question does not become a
  repeated request.
- No fallback provider that multiplies traffic.

**About the visitor checks**

Google occasionally asks a visitor check, and the default answer is to stop:
the solver is off unless you enable it. With the solver enabled, the challenge is
answered in the same tab, locally, and the same query continues; if Google replies
with a plain notice instead, the call reports that and stops. Either way the
check is Google's question, answered rather than argued with — and the honest
reading is that this is a convenience for personal research, not a claim that
Google's terms allow everything.

**What we ask of you**

- Respect the terms of the sites it reads, and of any provider you put in
  front of it.
- Keep a person in the loop where it matters: a search result is a lead, not a
  verdict.
- Run it with your own profile and your own responsibility, as yourself.
- If your workload is thousands of queries an hour, use an official API. This is
  one client, not a fleet.

Search Search Search MCP is independent and unaffiliated with Google. It cannot
promise that every individual use is permitted by every provider or website; it
reads what that provider served and reports the result honestly.

## Layout

```
.github/workflows/    CI: the offline test suite
ACKNOWLEDGEMENTS.md   who made what, and what is still uncertain
THIRD_PARTY_NOTICES.md license record for vendored code, model, and data
UPSTREAM.md           provenance and the exact delta against upstream
benchmarks/gaia/      the GAIA Level 3 reproduction: data, harness, graded score
config/               reference environment, plus one host integration example
tests/                offline checks, live probes, challenge probes
third_party/
  google-surf-mcp/    vendored upstream build (patched in place)
```

## License

**AGPL-3.0-only.** The full license text is in [LICENSE](LICENSE), and it applies
to this project's own files.

Copyright (c) 2026 Search Search Search MCP contributors.

Vendored components keep their own licenses and are not relicensed: the upstream
engine is MIT, the Transformers.js runtime is Apache-2.0, and the bundled
classifier export comes from an MIT project built with the AGPL-3.0 Ultralytics
toolkit — which is why this repository takes the stricter AGPL reading rather
than claiming MIT for the weights. [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)
records each component and its license text.

If the AGPL network clause matters for how you deploy: running this server for
yourself, or for services you do not modify, is unaffected; offering a modified
version as a network service is where section 13 applies.

## Acknowledgements

Almost none of the hard parts are ours; this build stands on the work below.

### Software and engines

1. **[HarimxChoi](https://github.com/HarimxChoi) — [Google Surf MCP](https://github.com/HarimxChoi/google-surf-mcp)** (MIT).
   The engine this project is built on: browser architecture, SERP handling,
   extraction, auto ontology, the research contract. Vendored at
   [`third_party/google-surf-mcp`](third_party/google-surf-mcp) and patched in
   place — see [UPSTREAM.md](UPSTREAM.md) for every change.
2. **[Vincent Kaufmann](https://github.com/engram-ae) — [NoAPI Google Search MCP](https://github.com/engram-ae/noapi-google-search-mcp)**.
   The reference that browser-first Google search can be both simple and honest,
   and the source of several ideas about content handling (media, feeds) that we
   intend to grow into. Not vendored — credited as design input.
3. **[YIJUN KIM (cateyelow)](https://github.com/cateyelow) — [reCAPTCHA IA Solver](https://github.com/cateyelow/recaptcha_ia_solver)** (MIT).
   The 14-class tile classifier behind the optional solver. The ONNX export ships
   in this repository and is driven by our own
   [`captchaClassify.js`](third_party/google-surf-mcp/build/captchaClassify.js).
   The repository is MIT; the trained weights follow the terms of the toolkit
   that produced them (next entry).
4. **[Ultralytics](https://github.com/ultralytics/ultralytics) — YOLO** (AGPL-3.0).
   The architecture and training toolkit behind that classifier. Ultralytics
   licenses trained YOLO models under AGPL-3.0 by default, which is why this
   repository is AGPL-3.0-only.

### Training data and model provenance

5. **[DannyLuna](https://huggingface.co/DannyLuna) — [recaptcha-57k-images-dataset](https://huggingface.co/datasets/DannyLuna/recaptcha-57k-images-dataset)**.
   One of the two image sets the classifier learned from.
6. **[verytuffcat](https://huggingface.co/verytuffcat) — [recaptcha-dataset](https://huggingface.co/datasets/verytuffcat/recaptcha-dataset)**.
   The second image set.
7. **Brian (deathlyface) — [recaptcha-dataset](https://github.com/AdityaJain1030/recaptcha-dataset)**.
   An earlier CAPTCHA image collection, plausibly an ancestor of the verytuffcat
   set.
8. **[Google](https://storage.googleapis.com/openimages/web/index.html) — Open Images V7**.
   The corpus behind the `yolov8x-oiv7` detector the upstream solver uses as a
   fallback for challenge words outside its 14 classes.

Thank you. What we use, what is vendored, and what is still uncertain (including
the licensing of the verytuffcat images and the two readings of the YOLO terms)
is written out in [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md); the file-by-file
license record is in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Upstream provenance

The engine is a vendored, patched build of `google-surf-mcp` 1.1.8 (MIT), not a
GitHub fork: there is no upstream branch to merge and no `src/` tree. Every
modified file, with added/removed line counts against the published package, is
recorded in [UPSTREAM.md](UPSTREAM.md).

Google and reCAPTCHA are trademarks of Google LLC. This project is not affiliated
with, sponsored by, or endorsed by Google.
