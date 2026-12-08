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
- `search_parallel`: 2 to 12 independent queries with duplicate marking.
- `scholar_search`: paper metadata from Google Scholar.
- `extract`: bounded page text, typed outbound links and a reusable capture.
- `health`: limiter, cache, selector and CAPTCHA diagnostics.

Searching happens in a real browser session with a persistent profile under the
DSH home directory. The server does not keep its own internet index; Google does
the indexing and the server does the reading afterwards.

## Tool rows

Each call in the Harness conversation carries a search glyph and the actual query
or URL in its collapsed row. Expanding the row shows the request and the returned
result. The row is registered by the bundle's browser half.

## Configuration

The registered row has no configuration of its own, so the server runs with its
documented defaults. To change anything, override the row id
`search-search-search-mcp` from the profile patch; that replacement applies to
the whole `config` object. Settings does not edit registered servers.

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

The repository README documents the server settings themselves.

## Limits

The solver is a research component for personal use. It is off in the server
unless `captchaAuto` turns it on, it may change between versions, and a dynamic
4x4 chain can outlast it without the vision endpoint.

The server is built for one person asking one question at a time, not for bulk
crawling. It applies its own ten-per-minute limiter and caches results for 15
minutes. Project memory stays off: this bundle does not set `SURF_RESEARCH`.

The bundle talks to Google through the browser only. It does not use a search API
key, and it is not affiliated with Google.

## Removing it

Disable or remove the bundle in Plugins. The registration belongs to the bundle's
lifetime, so the server process and its tools are withdrawn with it.
