// Reproducible quality probes for the Google Surf build. Small on purpose:
// three scenarios, fixed queries, JSON metrics. Run against this repo's build
// (default) or a baseline copy via BUILD_DIR.
//
//   node tests/test-surf-quality.mjs
//   BUILD_DIR=/path/to/baseline-build node tests/test-surf-quality.mjs
//
// A throwaway browser profile has no history, so Google often challenges the
// first search. The probe therefore drives the local CAPTCHA solver in the same
// tab and retries once: that doubles as a live test of the solver tier.
import { pathToFileURL, fileURLToPath } from 'node:url';
import { existsSync as exists } from 'node:fs';
import { join, resolve } from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';

const buildDir = process.env.BUILD_DIR
  ? resolve(process.env.BUILD_DIR)
  : fileURLToPath(new URL('../third_party/google-surf-mcp/build/', import.meta.url));
for (const required of ['browser.js', 'search.js', 'extract.js', 'captchaAuto.js']) {
    if (!exists(join(buildDir, required)))
        throw new Error(`missing ${required} in ${buildDir}; set BUILD_DIR`);
}
// A throwaway profile keeps the probe from touching a signed-in browser profile.
const profileDir = process.env.QUALITY_PROFILE ?? await mkdtemp(join(tmpdir(), 'surf-quality-'));
const solveBudget = Number(process.env.QUALITY_SOLVE_SECONDS ?? 150);
const solveEnabled = process.env.QUALITY_SOLVE_CAPTCHA !== 'false';
const load = (name) => import(pathToFileURL(join(buildDir, name)).href);
const { launch, getPage, isBlocked } = await load('browser.js');
const { search, CaptchaError } = await load('search.js');
const { extract } = await load('extract.js');
const { autoStep } = await load('captchaAuto.js');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Drive the same auto-solver the server uses, in the same tab, and report how
// long it took so a regression in the solver shows up as a metric.
async function solveCaptcha(page) {
    const started = Date.now();
    let rounds = 0;
    while (Date.now() - started < solveBudget * 1000) {
        if (!isBlocked(page.url()))
            return { cleared: true, seconds: Math.round((Date.now() - started) / 1000), rounds };
        if (await autoStep(page).catch(() => false))
            rounds++;
        await sleep(900);
    }
    return { cleared: false, seconds: Math.round((Date.now() - started) / 1000), rounds };
}

const ctx = await launch({ profileDir, headless: process.env.QUALITY_HEADLESS !== 'false' });
const metrics = [];
function summarize(label, started, results, extra = {}) {
    const rows = results ?? [];
    const urls = rows.map((r) => r.url);
    const unique = new Set(urls).size;
    const opaque = urls.filter((u) => /^https?:\/\/(www\.)?google\.com\/(goto|url)/.test(u)).length;
    metrics.push({
        label,
        elapsed_ms: Date.now() - started,
        results: rows.length,
        unique_urls: unique,
        resolved: rows.length - opaque,
        opaque_urls: opaque,
        ...extra,
    });
    console.log(JSON.stringify(metrics.at(-1)));
}
try {
    const page = await getPage(ctx);
    const run = async (label, query, limit, opts) => {
        const started = Date.now();
        let solved = null;
        let attempt = 1;
        try {
            let out;
            try {
                out = await search(page, query, limit, opts);
            }
            catch (error) {
                const blocked = error instanceof CaptchaError || /captcha/i.test(String(error.message ?? ''));
                if (!blocked || !solveEnabled)
                    throw error;
                solved = await solveCaptcha(page);
                if (!solved.cleared)
                    throw error;
                attempt = 2;
                out = await search(page, query, limit, opts);
            }
            summarize(label, started, out.results, { attempt, captcha: solved, degraded: out.degraded_reasons ?? [] });
            return out;
        }
        catch (error) {
            summarize(label, started, [], { attempt, captcha: solved, error: String(error.message ?? error).slice(0, 160) });
            return null;
        }
    };
    // 1. simple lookup
    await run('simple', 'sqlite wal checkpoint threshold', 5, { extractMode: 'none' });
    // 2. depth: second SERP page
    await run('deep', 'sqlite wal checkpoint starvation prevention', 12, { extractMode: 'none', pages: 2 });
    // 3. read one page fully and inspect discovered links
    const readStarted = Date.now();
    let extracted = null;
    try {
        extracted = await extract(() => ctx, 'https://sqlite.org/wal.html', { mode: 'full', maxChars: 12_000 });
        metrics.push({
            label: 'extract_links',
            elapsed_ms: Date.now() - readStarted,
            extraction_quality: extracted.extraction_quality,
            length: extracted.length,
            outbound_links: (extracted.outbound_links ?? []).length,
            link_types: extracted.outbound_link_counts ?? {},
            error: extracted.error,
        });
        console.log(JSON.stringify(metrics.at(-1)));
    }
    catch (error) {
        metrics.push({ label: 'extract_links', elapsed_ms: Date.now() - readStarted, error: String(error.message ?? error).slice(0, 160) });
        console.log(JSON.stringify(metrics.at(-1)));
    }
}
finally {
    console.log('SUMMARY', JSON.stringify({ buildDir, metrics }));
    await ctx.close().catch(() => { });
}

// Verdict: each scenario must return results and resolve every URL it reports.
// Degraded reasons are allowed (Google refuses part of the redirects) as long as
// no URL is left opaque; a zero result set or an opaque URL fails the run.
const verdicts = metrics.map((row) => {
    if (row.label === 'extract_links') {
        const ok = row.error === undefined && (row.outbound_links ?? 0) > 0 && (row.length ?? 0) > 0;
        return { label: row.label, ok, reason: ok ? '' : (row.error ?? 'no links extracted') };
    }
    const ok = row.error === undefined && row.results > 0 && row.opaque_urls === 0;
    const reason = row.error !== undefined ? row.error
        : row.results === 0 ? 'no results'
        : row.opaque_urls > 0 ? `${row.opaque_urls} unresolved Google URL(s)`
        : '';
    return { label: row.label, ok, reason };
});
for (const verdict of verdicts)
    console.log(`${verdict.ok ? 'PASS' : 'FAIL'} ${verdict.label}${verdict.reason ? ` :: ${verdict.reason}` : ''}`);
const failed = verdicts.filter((verdict) => !verdict.ok);
console.log(`\n${verdicts.length - failed.length} passed, ${failed.length} failed`);
if (failed.length)
    process.exitCode = 1;
