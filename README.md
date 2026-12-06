# Search Search Search MCP

**Research over Google, at a visitor's pace.**

A search-and-read MCP server that opens a real browser session, reads the pages
it is given, answers the occasional visitor check locally, and reports what it
actually read instead of what it hoped to read.

> The name is the method: search, search, search — then read what came back. A
> call here looks, reads, and stops with sources instead of a pile of links.

---

## Acknowledgements

The project is new, and almost none of the hard parts are ours. It stands on the
work of the people below, and the least we can do is name them at the top of the
page.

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
   The 14-class tile classifier that answers image challenges without a network
   call. The ONNX export ships in this repository and is driven by our own
   [`captchaClassify.js`](third_party/google-surf-mcp/build/captchaClassify.js).
4. **[Ultralytics](https://github.com/ultralytics/ultralytics) — YOLO**.
   The architecture and training toolkit behind that classifier.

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
the licensing of the verytuffcat images) is written out in
[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md); the file-by-file license record is in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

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
- A project that needs no database. Research memory is optional and off unless
  configured.

### How it works with Google

It talks to Google the way an ordinary visitor does: it opens a browser,
enters a query, reads the results page, and follows the links it was given. There
is no search API key, no proxy fleet, and no second search engine hiding behind
the first.

That choice comes with responsibilities, and the build takes them seriously:

- **Spaced on purpose.** Requests pass our own limiter (ten per minute by default,
  which is upstream's own ceiling). A burst is what makes a polite visitor look
  like a hurried one, so an over-budget call waits its turn instead of failing.
- **A warm session, not a new identity per request.** The browser keeps its
  profile, so a repeated query looks like the same visitor returning, not a crowd
  of strangers arriving together.
- **Answers, not detours.** When Google asks a visitor check — a checkbox, or an
  image grid — it answers it in the same tab, locally, and continues the same
  query. The check is answered rather than avoided.
- **"Later" is an answer.** A notice page carrying no challenge at all means
  Google wants a pause. The call reports that plainly instead of retrying until
  something breaks.
- **Depth is requested, not assumed.** Extra result pages are read only when the
  caller asks for them, one page at a time.
- **The ranking is Google's.** It reads the page it was served; it does not
  re-rank the results behind the caller's back.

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

## Tests

```powershell
npm test              # offline: link typing, research contract, MCP surface
npm run test:live     # live Google: three scenarios, including a real challenge
npm run test:captcha  # solver on a cold profile, plus forced-challenge behaviour
```

The live suites open a throwaway profile, so Google usually challenges them on
purpose — that is the point: they exercise the visitor check, not a warm cache.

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

The second row above is the honest limit of the offline tier: it clears ordinary
3x3 challenges unaided (it did that earlier the same day in ~103 s / 6 rounds),
but a dynamic 4x4 chain can outlast it. That is what the vision tier and the human
tier exist for.

### GAIA Level 3

The 26 public Level 3 validation questions were re-run against this build, one agent per
question with the server as its only web access: **24/26 exact matches (92.31%)**, plus one
answer that is right in substance and written differently (`100 million` for `100000000`),
so 25/26 by human judgement. The upstream README quotes 22/26 for the same benchmark and the
same model. The pass took 376 minutes with four agents in parallel, added 92 distinct Google
queries to the server's 15-minute cache, and cleared 13 visitor checks with no hard block.

Method, caveats and the two misses are in
[benchmarks/gaia/README.md](benchmarks/gaia/README.md).

## Limits, stated plainly

- **Google only, by choice.** No fallback provider and no proxy pool. If Google is
  not ready to answer, the call says so.
- **Result links are session-bound.** Opaque SERP tokens resolve inside the browser
  context that performed the search; a result set that cannot be resolved is
  reported as degraded, not as success.
- **Quality is Google's quality.** If a SERP is weak, the output is weak. What is
  guaranteed is bookkeeping: an unresolved link is never counted as a read source.
- **The cache is short on purpose.** 15 minutes for search results, 5 for a
  degraded set — not 24 hours, so a repeated query does not return a stale picture.
- **Extraction is text extraction.** PDFs arrive as plain text; Markdown
  reconstruction can lose complex table layout. Verify exact values against the
  plain-text pass when a number matters.
- **A visitor check costs time.** Budgets are in the reference environment; a
  call that waits is working as designed, not hanging.
- **Speed is a dial, not a promise.** `SURF_HUMANLIKE_MODE`,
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
- Winning arguments with websites. It reads what is publicly offered.

**What the build does to stay modest**

- Ten requests a minute by default, from our own limiter — not Google's. Over
  budget a call waits for its slot instead of failing.
- Extra result pages only when a call explicitly asks (`pages`), one page at a
  time, five at most.
- A warm browser profile (the same visitor coming back), never a proxy fleet.
- Results cached for 15 minutes, so a repeated question does not become a
  repeated request.
- No fallback provider quietly multiplying traffic behind your back.

**About the visitor checks**

Google occasionally asks a visitor check. It answers it in the same tab,
locally, and continues the same query: the check is answered, not dodged. If
Google replies with a plain notice instead — no challenge to solve at all — the
call says so and backs off. A check that takes a while is the software being
polite, not stuck.

**What we ask of you**

- Respect the terms of the sites it reads, and of any provider you put in
  front of it.
- Keep a person in the loop where it matters: a search result is a lead, not a
  verdict.
- Run it with your own profile and your own responsibility, as yourself.
- If your workload is thousands of queries an hour, use an official API. This is
  a visitor, not a fleet.

Search Search Search MCP is independent and unaffiliated with Google. It cannot
promise that every individual use is permitted by every provider or website — it
can only promise to ask nicely, read only what it was given, and stop when the
answer is "not now".

When in doubt: fewer queries, better questions.

## Layout

```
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

MIT for the project's own files — see [LICENSE](LICENSE). The vendored upstream is MIT
too; the bundled classifier and the Transformers.js runtime keep their own
licenses, recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Google and reCAPTCHA are trademarks of Google LLC. This project is not affiliated
with, sponsored by, or endorsed by Google.
