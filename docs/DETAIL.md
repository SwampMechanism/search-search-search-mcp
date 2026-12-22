# Search Search Search MCP

Connects the MCP server in this package to DeepSeek Harness. The server is
started over stdio by the profile's MCP manager and its tools appear as
`mcp__search-search-search__<tool>`. The same package also runs as a plain stdio
MCP server for other hosts; this page covers the Harness bundle.

## Before installing

From a checkout, the vendored engine needs its dependencies and a Chromium build:

```powershell
npm run install-deps
npm run install-browser
```

Run both in the package root. The bundle derives the server path from its own
location, so a checkout can be installed from any directory.

From npm the dependencies arrive with the package. A system Chrome is used as is;
without one, the bundle downloads Playwright's Chromium once during activation.
Set `SEARCH_SEARCH_SEARCH_SKIP_BROWSER_INSTALL=1` to skip that download and point
`CHROME_PATH` at a browser yourself.

## What it provides

- `search`: one Google query, ranked results, resolved links and a research
  contract.
- `search_parallel`: 2 to 12 independent queries with duplicate marking; each query shares the raw cache entry used by `search`.
- `search_background`: list, peek at, or collect durable progressive-search jobs by `job_id`; optional `wait_ms` waits for completion. Terminal collection acknowledges the job.
- `scholar_search`: paper metadata from Google Scholar.
- `extract`: bounded query-focused summary by default, typed outbound links and a reusable lossless capture. Explicit `response_content="full"` returns the larger original read.
- `health`: limiter, cache, selector and CAPTCHA diagnostics.

Searching happens in a real browser session with a persistent profile under the
DSH home directory. The server does not keep its own internet index; Google does
the indexing and the server does the reading afterwards.

## Tool rows

Each call in the Harness conversation carries a search glyph and the actual query
or URL in its collapsed row. Expanding the row shows the request and the returned
result. The row is registered by the bundle's browser half.

## Configuration

The bundle registers the engine through the profile's MCP manager. Its native
Settings section edits the volatile launch fields live and restarts only the server
registration when the resolved launch changes. The table lists the launch options;
the standalone engine reads the equivalent `SURF_*` environment variables.

| Key | Default | Meaning |
|---|---|---|
| `profileRoot` | `~/.dsh/search-search-search-profile` | Browser profile directory. One server per directory, a second server on the same directory waits or fails. |
| `command` | `node` | Node executable used to start the server. |
| `locale` | `en-US` | SERP language and challenge wording. Keep it English. |
| `allowPrivate` | `true` | Skip the private-range guard on extraction. Needed behind a fake-IP resolver; set `false` to keep the guard. |
| `idleCloseMs` | `300000` | How long a warm browser stays open between requests. |
| `captchaAuto` | `false` | Enable the bundled solver. |
| `captchaVisionUrl` | none | OpenAI-compatible vision endpoint for grids the classifier cannot name. |
| `captchaVisionModel` | none | Model name sent to that endpoint. |
| `captchaVisionKey` | `local` | Key sent to that endpoint. A local server usually ignores it. |
| `env` | none | Extra environment variables, merged last. |
| `startupTimeoutMs` | `30000` | Budget for the initial connection and tool list. |
| `toolCallTimeoutMs` | `320000` | Per-call budget. A solved challenge plus a full search needs more than the 60 second default. |
| `toolLoading` | `eager` | DSH sends the compacted tool schemas up front so the first search/extract call is immediately callable. `on-demand` exposes only each tool's short purpose line until the agent loads it with `load_tools`; it saves context but requires that extra first step. Standalone MCP hosts are always eager. |
| `backgroundDelivery` | `true` | Deliver finished progressive Google results to the originating agent as non-user background-job context: quiet next-step injection when busy, a job-trigger wake when idle. Off keeps jobs durable and manually collectable with `search_background`, without automatic delivery. |

The repository README documents the server settings themselves.

## Progressive searches and hidden automatic delivery

Fresh Google `search`/`search_parallel` calls may return an early partial with
`structuredContent.background.jobs`. Ready rows are direct URLs; unresolved
redirects remain previews. The original call continues in the same MCP server
process and saves its complete final response as a job. The Host plugin watches
jobs owned by a live agent session and delivers the finished payload back to
that same agent as model-facing background context. The notice has
`source.kind: "tool-jobs"`, `form: "notice"` and a short summary, not
`source.kind: "user"`, so DSH does not render a user-authored message bubble.
A running agent receives it with `inject(message)` at its next step without a
new wake turn; an idle agent receives it with `followup(message)` so it wakes,
and DSH presents the non-user source as a collapsed internal turn trigger.
The model still receives the complete payload in both cases. A session that is
not live stays pending, and owner sidecars are rescanned after a plugin reload.
No second search is launched and no search API is used.

The shared job directory is passed explicitly as `SURF_BACKGROUND_JOBS_DIR`; by
default it is `cacheRoot/background-jobs` under `profileRoot`. An exclusive `.ack`
sidecar claimed by the Host or by `search_background(action:"collect")` prevents
duplicate delivery. Terminal jobs persist across a server restart. A job still
`running` when the server stopped is reported `failed` with
`BACKGROUND_INTERRUPTED` on the next start; the rows already returned in its
partial remain valid, but unresolved work is not resumed. A running job is not
resumable by a background daemon: its work belongs to the MCP process that
started it.

`backgroundDelivery: false` turns off only Host delivery. The MCP server still
returns progressive partials and keeps jobs; use `search_background` to collect
them. Use `env: { SURF_BACKGROUND_SEARCH: "false" }` for fully synchronous
searches. The environment-only timing knobs are documented in the repository
README.

## Limits

The solver is a research component for personal use. It is off in the server
unless `captchaAuto` turns it on, it may change between versions, and a dynamic
4x4 chain can outlast it without the vision endpoint.

The server is built for one person asking one question at a time, not for bulk
crawling. It applies its own ten-per-minute limiter and caches results for 15
minutes per query; `search_parallel` reuses those entries and fetches only misses.
Project memory stays off: this bundle does not set `SURF_RESEARCH`.

The bundle talks to Google through the browser only. It does not use a search API
key, and it is not affiliated with Google.

## Removing it

Disable or remove the bundle in Plugins. The registration belongs to the bundle's
lifetime, so the server process and its tools are withdrawn with it.
