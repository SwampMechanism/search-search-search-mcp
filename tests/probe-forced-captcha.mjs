// Force a real Google CAPTCHA and watch the automatic solver clear it.
// Google only challenges when it feels like it, so this navigates straight to
// /sorry/index with a continue target, which always serves a reCAPTCHA, then
// drives autoStep() until the page is no longer blocked.
//
//   node tests/probe-forced-captcha.mjs [budgetSeconds]
//
// Needs the package build. Defaults to ../third_party/google-surf-mcp relative to this file;
// override with SURF_PKG_DIR=/path/to/third_party/google-surf-mcp if the build lives elsewhere.
import fs from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const fromHere = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const pkgDir = process.env.SURF_PKG_DIR ?? fromHere('../third_party/google-surf-mcp')
const buildDir = process.env.SURF_BUILD_DIR ?? `${pkgDir.replace(/[\\/]+$/, '')}/build`
const toUrl = (path) => new URL(`file:///${path.replaceAll('\\', '/')}`).href
const profileDir = process.env.PROBE_PROFILE ?? fromHere('../.probe-profile/')
const headless = (process.env.PROBE_HEADLESS ?? 'true') !== 'false'
const budget = Number(process.argv[2] ?? 120)
const query = process.env.PROBE_QUERY ?? 'sqlite wal checkpoint'

if (!fs.existsSync(`${buildDir}/captchaAuto.js`))
    throw new Error(`build not found at ${buildDir}; set SURF_BUILD_DIR`)

process.env.SURF_CAPTCHA_AUTO = 'on'
process.env.SURF_CAPTCHA_HEADLESS = headless ? 'on' : 'off'
process.env.SURF_CAPTCHA_DEBUG_DIR ??= fromHere('../.probe-profile/captcha-debug')

const { launch, getPage, isBlocked, dismissConsent } = await import(toUrl(`${buildDir}/browser.js`))
const { autoStep, checkboxChecked } = await import(toUrl(`${buildDir}/captchaAuto.js`))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const continueUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}&hl=en`
const sorryUrl = `https://www.google.com/sorry/index?continue=${encodeURIComponent(continueUrl)}&q=${encodeURIComponent(query)}&hl=en`

async function describe(page) {
    const anchor = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/anchor/i.test(frame.url()))
    const challenge = page.frames().find((frame) => /recaptcha\/(?:api2|enterprise)\/bframe/i.test(frame.url()))
    const checked = await checkboxChecked(page).catch(() => null)
    const text = challenge === undefined ? null
        : await challenge.evaluate(() => {
            const grid = document.querySelector('.rc-imageselect-table-33, .rc-imageselect-table-44')
            const selected = document.querySelectorAll('[class*="selected"]').length
            const desc = document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent?.trim() ?? ''
            const wrong = document.querySelector('.rc-imageselect-incorrect-response')?.textContent?.trim() ?? ''
            return { grid: grid !== null, selected, desc: desc.slice(0, 60), wrong }
        }).catch(() => null)
    return { blocked: isBlocked(page.url()), anchor: anchor !== undefined, checkbox: checked, challenge: text }
}

const ctx = await launch({ profileDir, headless, blockResources: false })
let cleared = false
let hardBlock = false
let rounds = 0
try {
    const page = await getPage(ctx)
    await page.goto(sorryUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
    if (await dismissConsent(page).catch(() => false))
        await page.goto(sorryUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 }).catch(() => {})
    console.log(`forced url: ${page.url().slice(0, 120)}`)
    const started = Date.now()
    let anchorSeen = false
    while (Date.now() - started < budget * 1000) {
        const state = await describe(page)
        anchorSeen ||= state.anchor
        const elapsed = (Date.now() - started) / 1000
        console.log(`${elapsed.toFixed(1)}s blocked=${state.blocked} anchor=${state.anchor} checkbox=${state.checkbox} grid=${state.challenge?.grid ?? '-'} selected=${state.challenge?.selected ?? '-'} desc=${JSON.stringify(state.challenge?.desc ?? '')} wrong=${JSON.stringify(state.challenge?.wrong ?? '')}`)
        if (!state.blocked) {
            const headings = await page.evaluate(() => document.querySelectorAll('h3').length).catch(() => 0)
            if (headings > 0) {
                cleared = true
                console.log(`CLEARED after ${Math.round((Date.now() - started) / 1000)}s, ${headings} result heading(s), url=${page.url().slice(0, 100)}`)
                break
            }
        }
        // [captcha-hard-block] Google sometimes serves /sorry with a plain
        // "unusual traffic" notice and no reCAPTCHA widget at all: nothing can be
        // clicked, only time (or a warm profile) clears it. Report that instead of
        // spinning until the budget runs out.
        if (state.blocked && !anchorSeen && elapsed > 12) {
            const notice = await page.evaluate(() => document.body?.innerText ?? '').catch(() => '')
            hardBlock = true
            console.log(`HARD BLOCK after ${Math.round(elapsed)}s: no reCAPTCHA frame; page says ${JSON.stringify(notice.replace(/\s+/g, ' ').slice(0, 160))}`)
            break
        }
        const stepped = await autoStep(page).catch((error) => { console.log('autoStep error:', error.message); return false })
        if (stepped) rounds++
        await sleep(900)
    }
    console.log(`RESULT cleared=${cleared} hardBlock=${hardBlock} autoStepRounds=${rounds} finalUrl=${page.url().slice(0, 110)}`)
    if (!cleared) {
        const shotDir = fromHere('../.probe-profile/')
        fs.mkdirSync(shotDir, { recursive: true })
        fs.writeFileSync(join(shotDir, 'captcha-forced-after.png'), await page.screenshot().catch(() => Buffer.alloc(0)))
    }
}
finally {
    await ctx.close().catch(() => { })
}
// 0 = solver cleared it, 2 = IP hard-blocked (no challenge to solve), 1 = solved-but-stuck
process.exitCode = cleared ? 0 : hardBlock ? 2 : 1
