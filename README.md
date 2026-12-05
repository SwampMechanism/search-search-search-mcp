# surf-mcp

A Google-only research MCP server that runs a real browser, survives Google's
CAPTCHA pages by solving them locally for free, and reports what it actually
read instead of what it hoped to read.

This is a **new project**, not a fork. It vendors one upstream package
(`google-surf-mcp` 1.1.8, MIT) under [`third_party/google-surf-mcp`](third_party/google-surf-mcp)
and patches that build in place. See [UPSTREAM.md](UPSTREAM.md) for the exact
change inventory and [NOTICE.md](NOTICE.md) for third-party attribution.

## What it is

- MCP server over stdio: `search`, `search_parallel`, `scholar_search`,
  `extract`, `health`, plus the upstream research-memory tools.
- Every result comes from a real Google SERP in a headed or headless Chromium
  session that keeps its own profile.
- Search depth is an explicit per-call parameter (`pages`, 1–5). The agent picks
  it deliberately; a call never walks extra SERP pages behind the caller's back.
- `extract` reads a page, returns bounded text, and reports outbound links with
  anchor text and a link type (repository, pull request, issue, paper,
  documentation, benchmark, discussion forum).
- Requirements (`requirements[]` in `search`/`search_parallel`) report per-item
  evidence and never present an unverified item as answered: a failed or empty
  retrieval is `degraded`, not silently `missing`.
- No persistent database is required. Research memory is optional and off unless
  configured.

## What it is not

- Not Google-only-by-fallback: there is **no** second search provider wired in.
  If Google refuses, the call reports that; it does not quietly switch sources.
- Not an LLM wrapper: no internal model is queried to rank, summarize, or
  "improve" results. Ranking stays lexical/provider order and is reported as
  such.
- Not a crawler: it reads the pages the caller asked for, plus nothing.

## CAPTCHA solving

Google challenges a fresh profile regularly, so the build solves challenges
itself while the request is waiting. Tiers, in order, all free:

1. **Stealth + real profile.** A warm session reused across requests; most
   challenges never appear.
2. **Local ONNX classifier.** `third_party/google-surf-mcp/build/models/recaptcha_classifier.onnx`
   (yolov8s-cls, MIT, `cateyelow/recaptcha_ia_solver`, 20.4 MB) classifies the
   3x3/4x4 image grid into tile classes and clicks the matching cells. CPU-only,
   no network, no API key. Preprocessing needs `sharp`, which is a normal
   dependency of the vendored package; if it is missing the tier is skipped
   instead of hanging.
3. **Optional LAN vision endpoint.** Any OpenAI-compatible chat endpoint can be
   given the challenge tiles as a fallback tier.
4. **Human.** If every free tier fails, a real window stays open and the caller
   waits (`SURF_CAPTCHA_HUMAN_MS`, default 120 s); the same tab continues once a
   person clears the challenge. Set `0` to fail fast.

A plain `/sorry` page with no reCAPTCHA widget is reported as a hard block: there
is nothing to click, so the build backs off instead of waiting for a human that
cannot help.

## Requirements

- Node.js >= 22.13
- ~900 MB for the dependency tree, ~150 MB for Chromium, 20 MB for the classifier
- No API keys, no paid services

## Install

```powershell
git clone <this repo> surf-mcp
cd surf-mcp
npm run install-deps          # npm ci --ignore-scripts in third_party (357 pinned packages)
npm run install-browser       # playwright chromium matching the pinned version
```

`--ignore-scripts` is required: the upstream package's `prepare` hook runs
`tsc`, but the published tarball ships only build output and no `src/`. Skipping
scripts also keeps optional dependencies intact, which `sharp` needs.

If you already have a Chromium/Chrome you trust, skip `install-browser` and set
`CHROME_PATH` to its executable instead.

## Configure

Copy [`config/dsh-profile.example.yml`](config/dsh-profile.example.yml) into your
host profile and replace the placeholders (`<REPO>`, `<HOME>`, LAN vision host).
The server is a normal stdio MCP server, so any client that can spawn a process
works:

```powershell
node third_party/google-surf-mcp/build/cli.js
```

The example pins `SURF_LOCALE=en-US` because SERP marker parsing and the
challenge phrases the solver understands are English-tuned.

## Tests

```powershell
npm test              # offline: link typing, research contract, MCP surface
npm run test:live     # live Google: 3 scenarios, including a real challenge
npm run test:captcha  # solver on a forced challenge + hard-block detection
```

The live suites launch a throwaway browser profile, so Google usually challenges
them on purpose; that is the point: they exercise the solver, not a warm cache.

`tests/probe-captcha-solver.mjs` exits `0` when the challenge is cleared and the
SERP renders, `2` when the page never shows a reCAPTCHA widget at all (an IP-level
hard block, nothing to solve), and `1` when a challenge was present but stayed
unsolved. `tests/probe-forced-captcha.mjs` uses the same convention.

## Measured results

From a clean checkout of this repository, on 2026-12-06. Offline suites:

| Check | Result |
|---|---|
| `tests/test-link-discovery.mjs` | 22 passed, 0 failed |
| `tests/test-research-contract.mjs` | 19 passed, 0 failed |
| `tests/probe-mcp-surface.mjs` | 18 passed, 0 failed |

Live suites, twice on the same machine and IP, differing only in which CAPTCHA
tiers were enabled:

| Tiers enabled | Result |
|---|---|
| stealth + local classifier only | `simple` FAIL — challenge not cleared within 170 s / 10 rounds; `deep` passed 8/8 resolved in 33 s; `extract` passed (5 links, 3 documentation). Verdict: 2 passed, 1 failed |
| + LAN vision tier | `simple` passed: challenge cleared in 76 s / 3 rounds (one round escalated to vision on a 4x4 grid), 4 results, 4/4 resolved, 102 s total; `deep` passed 8/8 resolved in 33 s (page 2 parsed in 11 s); `extract` passed in 2.7 s. Verdict: 3 passed, 0 failed |

The first search of a throwaway profile spends its time in CAPTCHA recovery;
warm searches and multi-page walks stay in the tens of seconds. The difference
between the two rows is the honest limit of the offline tier: it clears ordinary
3x3 challenges unaided (it did so earlier the same day in ~103 s / 6 rounds), but
a dynamic 4x4 chain can outlast it, which is exactly what the vision tier and the
human tier exist for.

CAPTCHA probes, same day:

| Check | Result |
|---|---|
| `tests/probe-captcha-solver.mjs`, cold profile | challenge served (`a fire hydrant`, 3x3), cleared by the solver, 10 result headings, exit `0`; the classifier did the work, one submit needed a verify retry |
| `tests/probe-forced-captcha.mjs` | exit `2` — `/sorry` with the "unusual traffic" notice and no reCAPTCHA widget after 12 s, detected as a hard block instead of spinning out the budget |

## Limits, stated plainly

- **Google only.** There is no fallback provider. If Google hard-blocks your IP
  (`Our systems have detected unusual traffic`), a call costs one backoff and
  reports it; a human in a real window is the only cure.
- **SERP links are session-bound.** Signed `/goto` tokens only resolve inside the
  same browser context that searched, which is why the cloned-profile pool is off
  by default. Cross-context link following lands on "Verifying your request".
- **Quality is Google's quality.** The build does not re-rank results. If a query
  has bad SERP results, the output has bad results; what it does guarantee is
  that unresolved links are not counted as resolved ones.
- **Cache is short on purpose.** Search results are cached 15 minutes (5 minutes
  when anything in the set failed to resolve), not 24 hours, so a repeated query
  does not return a stale picture.
- **Extraction is text extraction.** PDFs land as plain text; Markdown
  reconstruction can lose complex table layout, so verify values against the
  plain-text pass if a number matters.
- **A CAPTCHA is not a failure to report.** Waiting here is the design, not a
  bug; the budgets are in the config example if you want different ones.

## Layout

```
config/            host configuration example
tests/             offline + live verification scripts
third_party/
  google-surf-mcp/ vendored upstream build (patched in place, see UPSTREAM.md)
```

## License

MIT for this project's own files (see [LICENSE](LICENSE)). The vendored upstream
is MIT as well; the bundled classifier model and Transformers.js runtime keep
their own licenses, listed in [NOTICE.md](NOTICE.md).
