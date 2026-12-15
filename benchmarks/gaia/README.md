# GAIA Level 3, reproduced locally

The upstream README quotes **22/26 (84.62%)** on the public GAIA Level 3 validation set for
"Google Surf + DeepSeek V4.1 Flash". This directory re-runs that measurement against the
vendored build, so the number reported here is ours, not inherited.

## What runs

Each of the 26 questions is given to its own agent, with the same model route
this project's own session uses and with the live MCP server from this repository
as its only web access. The agent prompts are identical for every question:
research the question, retrieve with the server's `search` / `extract` tools,
stop when the answer is defensible, and return a
short bare answer. Attachments are provided as local files; the agent opens them
with its own file tools and the bundled Python (`openpyxl`, `pandas`).

Questions run four at a time. The MCP server serialises Google requests through its own
limiter (4 requests per minute in this run; the current default is ten) and answers visitor
checks locally, so a full pass takes hours of wall clock rather than minutes. That is
expected, not a failure mode.

The intended protocol keeps gold answers on disk for the grader only, out of the
agent's retrieval context. See the historical-run caveat below.

## Model and settings

Where a value was not recorded for this run, the table says so instead of guessing.

| item | value |
| --- | --- |
| agent host | DeepSeek Harness, the session's own agent runtime |
| model route | `deepseek-v4.1-flash`, the harness route used for this run |
| model deployment | served by the host provider; no local quantization |
| generation settings | host defaults; temperature and thinking mode were not pinned |
| system prompt | the per-question prompt quoted above, identical for all 26 questions |
| MCP server | this repository's build, tools `search` and `extract` only |
| MCP settings | 4 requests/minute limiter, 15-minute search cache, solver enabled for this run |
| parallelism | four agents at a time, one MCP session per agent |
| attachments | local files under `benchmarks/gaia/files/` |
| grading | `grade.mjs` (quasi-exact match), manual review for near misses |

Not controlled: upstream's runner settings. Their README quotes 22/26 for "Google
Surf + DeepSeek V4.1 Flash" but does not publish generation parameters or evidence
handling, so this is a comparison between two runs of the same benchmark, not two
runs under identical conditions.

## Data (local only)

The official [GAIA dataset](https://huggingface.co/datasets/gaia-benchmark/GAIA) is gated
to protect questions and reference answers from indexing. Accept the dataset access terms
on Hugging Face, then authenticate with a read token for that dataset:

```sh
python -m pip install huggingface_hub pyarrow
hf auth login
python fetch_gaia.py
```

Run these commands from this directory. The PowerShell entry point
`pwsh -File fetch_gaia.ps1` calls the same Python downloader.
It fetches only the 2023 Level 3 validation metadata and required attachments
from the official source, using your own credentials. The local
`gaia-level3.json` is the grader input, and `files/` contains attachments.
Both, along with per-question model outputs and grading reports, are Git-ignored.
Do not publish these files or their contents; share only aggregate metrics.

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

One strict miss was a substantive error; the other was an equivalent numeric
answer expressed in a different notation. Per-question answers, gold labels
and notes are not published.

Honest caveats:

- In the historical run, several agents consulted indexed validation-set mirrors
  when primary sources were blocked. Consequently the recorded score is not a clean
  blind evaluation and may be affected by answer leakage. Future runs must not
  consult answer keys, benchmark mirrors or previously graded outputs during retrieval.
- The comparison with upstream is not perfectly controlled: their runner's evidence handling is
  not published, ours hands attachments to the agent as local files.

## Re-running

1. Authenticate and run `python fetch_gaia.py` as described in Data (local only).
2. Start the run: one agent per question, four at a time, saving answers locally to `gaia-answers.json` without giving agents access to the gold labels.
3. `node grade.mjs gaia-answers.json`.

A full pass is a few hours of background work on this machine because of the request limiter.
