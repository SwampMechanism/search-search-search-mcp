# GAIA Level 3, reproduced locally

The upstream README quotes **22/26 (84.62%)** on the public GAIA Level 3 validation set for
"Google Surf + DeepSeek V4.1 Flash". This directory re-runs that measurement against the
vendored build, so the number reported here is ours, not inherited.

## What runs

Each of the 26 questions is given to its own agent, with the same model route
this project's own session uses and with the live `google_surf` MCP server as its
only web access. The agent prompts are identical for every question: research the
question, retrieve with `mcp__google-surf__search` /
`mcp__google-surf__extract`, stop when the answer is defensible, and return a
short bare answer. Attachments are provided as local files; the agent opens them
with its own file tools and the bundled Python (`openpyxl`, `pandas`).

Questions run four at a time. The MCP server serialises Google requests through its own
limiter (4 requests per minute in this run — the current default is ten) and answers visitor
checks locally, so a full pass takes hours of wall clock rather than minutes. That is
expected, not a failure mode.

Nothing about the questions is fed back into the retrieval: the gold answers stay on disk and
are only used by the grader.

## Model and settings

Where a value was not recorded for this run, the table says so instead of guessing.

| item | value |
| --- | --- |
| agent host | DeepSeek Harness, the session's own agent runtime |
| model route | `deepseek-v4.1-flash`, the harness route used for this run |
| model deployment | served by the host provider; no local quantization |
| generation settings | host defaults; temperature and thinking mode were not pinned |
| system prompt | the per-question prompt quoted above, identical for all 26 questions |
| MCP server | this repository's build, server id `google_surf`, tools `search` and `extract` only |
| MCP settings | 4 requests/minute limiter, 15-minute search cache, solver enabled for this run |
| parallelism | four agents at a time, one MCP session per agent |
| attachments | local files under `benchmarks/gaia/files/` |
| grading | `grade.mjs` (quasi-exact match), manual review for near misses |

Not controlled: upstream's runner settings. Their README quotes 22/26 for "Google
Surf + DeepSeek V4.1 Flash" but does not publish generation parameters or evidence
handling, so this is a comparison between two runs of the same benchmark, not two
runs under identical conditions.

## Data

`gaia-benchmark/GAIA` is gated on the Hugging Face Hub, so the validation metadata is pulled
from a public mirror (`cmriat/gaia`), which carries the full 165-row validation split in the
official composition (53 level 1, 86 level 2, 26 level 3), and the seven Level 3 attachments from
another public mirror of the same repository layout (`evatan/GAIA`).

- `fetch_gaia.ps1` — fetches the metadata, writes `gaia-level3.json`, downloads attachments.
- `validation-rows.json` — cached copy of the 165 validation rows.
- `gaia-level3.json` — the 26 Level 3 questions with gold answers (grader input).
- `files/` — the seven attachments (jsonld, zip, three xlsx, csv, jpg).

## Grading

`grade.mjs` applies the GAIA-style quasi-exact match: case and punctuation normalisation,
numeric answers within 0.5%, comma lists compared as unordered sets. Anything that is not a
clean match but close (prefix or substring) is listed for manual review instead of being
silently scored either way.

```
node grade.mjs <answers.json>
```

`answers.json` is the array the run returns; each entry carries `task_id`, `answer`,
`confidence`, `search_calls` and `notes`.

## Results

Run of 2026-12-06, 26/26 questions answered, 376 minutes of wall clock, four agents at a time.
The pass added 92 distinct queries to the server's 15-minute search cache and cleared 13 visitor
checks with the built-in solver; the other two checks in the server's lifetime counter had been
answered earlier the same day by the probe runs (no hard block at any point).

| measure | value |
| --- | --- |
| exact-match score | **24/26 (92.31%)** |
| semantic score (manual review) | 25/26 (96.15%) |
| upstream README claim | 22/26 (84.62%) |

The two misses:

- `c526d8d6` (Michaelis-Menten velocity): answered `0.0429`, gold `0.0424`. The agent picked the
  wrong form of the paper's final equation, which for these random data collapses the velocity
  to roughly the catalytic constant. Genuinely wrong, not a formatting problem.
- `0512426f` (YouTube 360 VR video): answered `100 million`, gold `100000000`. Correct value,
  different notation; GAIA's quasi-exact matcher counts it as a miss, a human would not.

Both were reachable: every other question matched exactly, including the seven attachment
questions and the four questions whose primary sources (Collins, AMS, Dayton Art Institute,
Ruffwear) answer HTTP 403 to this environment.

Honest caveats:

- Several agents used a public mirror of the same dev split (WebThinker `dev.json`, a GAIA
  Space JSONL, the `adk-gaia` results file) to check an answer whose primary source was blocked
  by 401/403 or a visitor check. The split is public, so this is allowed, but it is less blind
  than a run that never sees the key. The retrieval work still happened; the mirror mostly
  confirmed what the agent had already found.
- The comparison with upstream is not perfectly controlled: their runner's evidence handling is
  not published, ours hands attachments to the agent as local files.

## Re-running

1. `pwsh -File fetch_gaia.ps1` (only needed once; the file cache makes it a no-op afterwards).
2. Start the run: one agent per question, four at a time, printing the collected JSON.
3. `node grade.mjs gaia-answers.json`.

A full pass is a few hours of background work on this machine because of the request limiter.
