// Standalone probe: does the local CAPTCHA solver actually clear a real Google
// challenge? Launches the same browser stack the MCP server uses, opens a search,
// and drives autoStep() until the page is no longer blocked. Every step is logged
// so the verdict is observable rather than assumed.
//
//   node tests/probe-captcha-solver.mjs
//   PROBE_HEADLESS=false node tests/probe-captcha-solver.mjs   # watch it work
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'

const buildDir = process.env.SURF_BUILD_DIR
    ?? fileURLToPath(new URL('../third_party/google-surf-mcp/build/', import.meta.url))
const load = async (name) => import(pathToFileURL(join(buildDir, name)).href)
const { launch, getPage, isBlocked, dismissConsent } = await load('browser.js')
const { autoStep } = await load('captchaAuto.js')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const profileDir = process.env.PROBE_PROFILE?.trim() || fileURLToPath(new URL('../.probe-profile/', import.meta.url))
const headless = (process.env.PROBE_HEADLESS ?? 'true') !== 'false'
const query = process.env.PROBE_QUERY?.trim() || 'surrealql DEFINE ANALYZER tokenizer'
const budgetMs = Number(process.env.PROBE_BUDGET_MS ?? 120000)

async function challengeState(page) {
    const challenge = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/bframe/i.test(frame.url()))
    if (challenge !== undefined) {
        const grid = await challenge.evaluate(() => {
            const table = document.querySelector('.rc-imageselect-table-33, .rc-imageselect-table-44')
            const leaves = [...document.querySelectorAll('*')]
                .filter(element => element.children.length === 0 && /skip/iu.test(element.textContent ?? ''))
                .map(element => `${element.tagName.toLowerCase()}.${String(element.className).replace(/\s+/gu, '.')}|${(element.textContent ?? '').trim().slice(0, 20)}`)
            return {
                grid: table !== null,
                text: (document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent ?? '').trim().slice(0, 70),
                verifyDisabled: document.querySelector('#recaptcha-verify-button')?.disabled ?? null,
                skips: leaves.slice(0, 4),
            }
        }).catch(() => null)
        if (grid !== null)
            return grid
    }
    const anchor = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/anchor/i.test(frame.url()))
    if (anchor !== undefined) {
        const info = await anchor.evaluate(() => ({
            checked: document.querySelector('#recaptcha-anchor')?.getAttribute('aria-checked') ?? null,
            expired: (document.querySelector('.rc-anchor-error-msg')?.textContent ?? '').trim(),
        })).catch(() => null)
        if (info !== null)
            return { grid: false, ...info }
    }
    return null
}

console.log(`probe profile=${profileDir} headless=${headless} query="${query}"`)
const ctx = await launch({ profileDir, headless, blockResources: false })
try {
    const page = await getPage(ctx)
    const url = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en`
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => { })
    if (await dismissConsent(page).catch(() => false))
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => { })
    const started = Date.now()
    let steps = 0
    let cleared = false
    let challengeSeen = false
    while (Date.now() - started < budgetMs) {
        const current = page.url()
        const blocked = isBlocked(current)
        const state = await challengeState(page)
        if (state !== null)
            challengeSeen = true
        console.log(`${((Date.now() - started) / 1000).toFixed(1)}s url=${current.slice(0, 80)} blocked=${blocked} checked=${state?.checked ?? '-'} grid=${state?.grid ?? '-'} text=${JSON.stringify(state?.text ?? state?.expired ?? '')} skips=${JSON.stringify(state?.skips ?? [])}`)
        if (!blocked) {
            const headings = await page.evaluate(() => document.querySelectorAll('h3').length).catch(() => 0)
            if (headings > 0) {
                cleared = true
                console.log(`CLEARED after ${Math.round((Date.now() - started) / 1000)}s, ${headings} result headings`)
                break
            }
        }
        const stepped = await autoStep(page).catch((error) => { console.error('autoStep error:', error.message); return false })
        if (stepped)
            steps++
        await sleep(1200)
    }
    // A cleared challenge returns the tab to /search, but the SERP DOM lands a
    // moment later. The loop above can therefore end with a solved challenge and
    // zero headings; settle first so the verdict describes the final page, not
    // the instant the challenge disappeared.
    const headings = () => page.evaluate(() => document.querySelectorAll('h3').length).catch(() => 0)
    if (!cleared) {
        for (let settle = 0; settle < 15; settle++) {
            const blocked = isBlocked(page.url())
            const found = await headings()
            if (!blocked && found > 0) {
                cleared = true
                break
            }
            if (blocked)
                steps += await autoStep(page).catch(() => false) ? 1 : 0
            await sleep(1000)
        }
    }
    const finalBlocked = isBlocked(page.url())
    const finalHeadings = await headings()
    // A /sorry page with no reCAPTCHA frame at all is an IP-level rate limit, not
    // a solver failure: there is nothing to click, so report it separately and
    // let the caller distinguish "my solver is broken" from "Google is resting me".
    const hardBlock = finalBlocked && !challengeSeen && !cleared
    const notice = hardBlock
        ? (await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')).replace(/\s+/gu, ' ').slice(0, 160)
        : ''
    const verdict = cleared
        ? `PASS cleared the challenge (${finalHeadings} result headings, ${steps} autoStep hits)`
        : hardBlock
            ? `HARD BLOCK: no reCAPTCHA frame for the whole budget; page says ${JSON.stringify(notice)}`
            : finalBlocked
                ? 'FAIL still blocked at the end of the budget'
                : 'FAIL challenge cleared but no results rendered'
    console.log(`RESULT cleared=${cleared} blocked=${finalBlocked} challengeSeen=${challengeSeen} headings=${finalHeadings} autoStepHits=${steps} finalUrl=${page.url().slice(0, 110)}`)
    console.log(`VERDICT ${verdict}`)
    // 0 = cleared, 2 = IP hard-block (nothing to solve), 1 = challenge present but unsolved
    process.exitCode = cleared ? 0 : hardBlock ? 2 : 1
}
finally {
    await ctx.close().catch(() => { })
}
