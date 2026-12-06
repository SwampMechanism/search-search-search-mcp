# Search Search Search MCP

![tests](https://github.com/SwampMechanism/search-search-search-mcp/actions/workflows/ci.yml/badge.svg)

A stdio MCP server that searches Google in a real browser, reads the pages it finds
and returns the text with the links it resolved.

## What it is

- MCP tools: `search`, `search_parallel`, `scholar_search`, `extract`, `health`,
  plus two optional project-memory tools.
- Browser results: a Google results page rendered in Chromium with its own
  persistent profile.
- Explicit depth: `pages` (1 to 5) is chosen per call, with no hidden page walks.
- `extract` returns bounded page text and the outbound links it found, each with a
  link type.
- No database and no API key. Research memory is optional and off unless
  configured.

## What the tools do

- `search`: one Google query in a browser tab. Returns ranked results with title,
  URL and snippet, and a research contract that states what was asked, what was
  found and what is still missing.
- `search_parallel`: 2 to 12 independent queries in one call, one result group per
  query, with the same contract per group.
- `scholar_search`: Google Scholar metadata for papers: authors, venue, year and
  citation count, plus a full-text link when one is available.
- `extract`: reads one URL, returns bounded page text and the outbound links it
  found, each typed (repository, pull request, paper, documentation and so on), and
  keeps the capture for follow-up reads through `body_handle` and `exclude_spans`.
- `health`: server state, including limiter, cache, build id and CAPTCHA cascade
  counters.
- `project_memory_search` and `project_memory`: local retrieval over indexed
  sources with exact, keyword, vector and graph lanes, and the durable records
  behind them. They never open Google, and both are off unless `SURF_RESEARCH=true`.

## How it works

It opens a browser with its own profile, enters a query, reads the results page
and follows the links it was given. There is no search API key, no proxy fleet and
no second search engine.

Result links carry session tokens, so they are resolved inside the browser session
that ran the search; a plain HTTP fetch of the same URL is not guaranteed to work.
Links that fail to resolve are reported as unresolved and are not counted as read
sources. Requests pass a local limiter, ten per minute by default, so a burst
waits instead of failing. Search results are cached for 15 minutes. Ranking is
Google's, and the server does not re-rank.

If Google asks a visitor check, the call stops and reports it. The CAPTCHA solver
below is optional.

## Install

```powershell
git clone <this repo> search-search-search-mcp
cd search-search-search-mcp
npm run install-deps          # npm ci --ignore-scripts in third_party (deps pinned by package-lock.json)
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

This is a plain stdio server. Any client that can spawn a process and pass it
environment variables can run it. The entry point is:

```powershell
node third_party/google-surf-mcp/build/cli.js
```

[`config/search-search-search.env.example`](config/search-search-search.env.example)
lists the settings with their defaults and the values measured for this project,
without assuming any particular host. The server reads the process environment
only and does not load that file itself, so pass it to your host, point
`node --env-file=` at it, or export the values. An empty environment runs on the
defaults. [`config/dsh-profile.example.yml`](config/dsh-profile.example.yml)
carries the same values in DeepSeek Harness profile shape.

The reference environment pins `SURF_LOCALE=en-US`, because the page markers and
the solver's challenge wording are English.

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
directory is the vendored upstream package this build pins, and the process
announces itself internally as `google-surf-mcp`.

The tools are `search`, `search_parallel`, `scholar_search`, `extract` and
`health`.

## Tests

```powershell
npm test              # offline: link typing, research contract, MCP surface
npm run test:live     # live Google, including a possible visitor check
npm run test:captcha  # the solver against a cold profile
```

`npm test` passes locally with 22, 19 and 18 checks and runs in CI. The live
probes open a throwaway profile, so Google often challenges them on purpose, which
is what they test.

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

## Intended use

One person, one agent, one question at a time: look something up, read a few pages,
come back with sources.

Made for:

- individual research with a personal AI agent, where a person starts the work;
- following a result, opening a PDF, checking a claim;
- occasional lookups of publicly accessible pages.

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
benchmarks/gaia/      the GAIA Level 3 reproduction: data, harness, graded score
config/               reference environment, plus one host integration example
tests/                offline checks, live probes, challenge probes
third_party/
  google-surf-mcp/    vendored upstream build (patched in place)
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
   [`third_party/google-surf-mcp`](third_party/google-surf-mcp) and patched in
   place. See [UPSTREAM.md](UPSTREAM.md) for every change.
2. **[Vincent Kaufmann](https://github.com/engram-ae), [NoAPI Google Search MCP](https://github.com/engram-ae/noapi-google-search-mcp)**.
   A reference implementation of browser-first Google search and content tooling
   (page fetching, media and feed handling). Not vendored, credited as design
   input.
3. **[YIJUN KIM (cateyelow)](https://github.com/cateyelow), [reCAPTCHA IA Solver](https://github.com/cateyelow/recaptcha_ia_solver)** (MIT).
   The 14-class tile classifier behind the optional solver. The ONNX export ships
   in this repository and is driven by our own
   [`captchaClassify.js`](third_party/google-surf-mcp/build/captchaClassify.js).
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

The engine is a vendored, patched build of `google-surf-mcp` 1.1.8 (MIT), not a
GitHub fork: there is no upstream branch to merge and no `src/` tree. Every
modified file, with added and removed line counts against the published package,
is recorded in [UPSTREAM.md](UPSTREAM.md).

Google and reCAPTCHA are trademarks of Google LLC. This project is not affiliated
with, sponsored by, or endorsed by Google.
