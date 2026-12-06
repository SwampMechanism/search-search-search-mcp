/**
 * google-surf-mcp add-on: behave like a human at Google's CAPTCHA.
 *
 * Google's "unusual traffic" page only ever waits for a person: the recovery
 * flow opens a headed Chrome window and polls until the URL stops being a
 * CAPTCHA page. This module turns that wait into work:
 *
 *   1. click the reCAPTCHA checkbox with a jittered mouse path,
 *   2. if an image challenge appears, crop its grid and decide which cells to
 *      click. The primary engine is a local ONNX classifier trained on real
 *      reCAPTCHA tiles (14 classes, ~125 ms for a 3x3 grid, no network). A
 *      local vision model is the fallback for challenge words the classifier
 *      does not know (taxi, truck, boat, stop sign, tower, ...),
 *   3. press Verify when nothing is left to select.
 *
 * Vision is optional: it needs SURF_CAPTCHA_VISION_URL pointing at an
 * OpenAI-compatible endpoint. Without it the checkbox click and the classifier
 * still run, and an unknown challenge word falls back to the human waiting in
 * the window.
 *
 * Installed into build/ by tools/patch-surf-captcha.mjs.
 */
import { solveGridWithModel, phraseToClass } from './captchaClassify.js'

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const rand = (min, max) => min + Math.random() * (max - min)
const ANCHOR_FRAME = /recaptcha\/(?:api2|enterprise)\/anchor/i
const CHALLENGE_FRAME = /recaptcha\/(?:api2|enterprise)\/bframe/i
const TAG = '[captcha-auto]'

function log(message) {
  console.error(`[google-surf-mcp] ${TAG} ${message}`)
}

/**
 * Bound a page call. A frame that Google replaces mid-round can leave an
 * evaluate pending forever, which stalls the recovery loop until its whole
 * timeout expires; every cross-frame call the solver makes goes through this.
 */
function bounded(promise, ms, fallback) {
  return Promise.race([promise.catch(() => fallback), sleep(ms).then(() => fallback)])
}

let sharpModule
async function loadSharp() {
  if (sharpModule === undefined) {
    sharpModule = await import('sharp').then(module => module.default, () => null)
    if (sharpModule === null) log('sharp unavailable; image challenges keep waiting for a human')
  }
  return sharpModule
}

function anchorFrame(page) {
  return page?.frames?.().find(frame => ANCHOR_FRAME.test(frame.url()))
}

function challengeFrame(page) {
  return page?.frames?.().find(frame => CHALLENGE_FRAME.test(frame.url()))
}

/** Click an element after moving the real mouse there, like a person would. */
async function humanClick(page, handle) {
  await page.mouse.move(rand(60, 400), rand(60, 300)).catch(() => {})
  await sleep(rand(90, 220))
  try {
    await handle.click({ timeout: 4000, delay: rand(40, 110) })
    return true
  } catch {
    const box = await bounded(handle.boundingBox(), 2500, null)
    if (box === null) return false
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2).catch(() => {})
    return false
  }
}

/** True when the checkbox token is already issued for this page. */
export async function checkboxChecked(page) {
  const frame = anchorFrame(page)
  if (frame === undefined) return false
  return bounded(frame.evaluate(
    () => document.querySelector('#recaptcha-anchor')?.getAttribute('aria-checked') === 'true',
  ), 4000, false).then(result => result === true)
}

/** The target object named by a challenge instruction, without the trailing hint. */
export function extractTarget(instruction) {
  const raw = String(instruction ?? '').replace(/\s+/gu, ' ').trim()
  const match = raw.match(/Select all (?:images|squares|tiles) (?:with|that contain) (.+)/iu)
  let target = match?.[1] ?? raw
  target = target.split(/Click verify|If there are none|Click skip|Once there are none/iu)[0] ?? target
  return target.replace(/[\s,.;:]+$/u, '').trim()
}

/** Locate the visible challenge table (Google can leave a hidden template around). */
async function visibleTable(frame) {
  const tables = await frame.$$('.rc-imageselect-table-33, .rc-imageselect-table-44')
  let best = null
  let bestArea = 0
  for (const table of tables) {
    const box = await table.boundingBox().catch(() => null)
    if (box === null) continue
    const area = box.width * box.height
    if (area > bestArea) { best = table; bestArea = area }
  }
  return best
}

/** True when the screenshot is essentially one flat colour (challenge not painted). */
async function looksBlank(sharp, png) {
  const stats = await sharp(png).stats().catch(() => null)
  if (stats === null) return true
  const stdev = Math.max(...stats.channels.map(channel => channel.stdev))
  return stdev < 4
}

/** Screenshot the challenge grid and slice it into one image per cell. */
async function readGrid(frame) {
  // The challenge paints its cells one by one; reading early yields page
  // pixels instead of photos, which makes the vision model answer nonsense.
  await frame.waitForFunction(
    () => {
      const images = [...document.querySelectorAll('.rc-imageselect-table-33 td img, .rc-imageselect-table-44 td img')]
      return images.length > 0
        && images.every(image => image.complete && image.naturalWidth > 0 && (image.getAttribute('src') ?? '').length > 0)
    },
    { timeout: 8000 },
  ).catch(() => {})
  const description = await frame.evaluate(() => {
    const table = document.querySelector('.rc-imageselect-table-33, .rc-imageselect-table-44')
    const rows = table === null ? [] : [...table.querySelectorAll('tr')].map(row => row.querySelectorAll('td').length)
    return {
      text: document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent?.trim() ?? '',
      rows: rows.length,
      cols: rows[0] ?? 0,
    }
  })
  if (description.rows === 0 || description.cols === 0) return null
  const sharp = await loadSharp()
  if (sharp === null) return null
  const table = await visibleTable(frame)
  if (table === null) return null
  // Element screenshots inside the scaled CAPTCHA iframe return the whole
  // table, so capture it once and cut the cells out ourselves. A clicked cell
  // blanks out while its replacement photo loads, so a frame is only usable
  // when every cell carries actual pixels.
  let tablePng = null
  let cells = []
  for (let attempt = 0; attempt < 12; attempt++) {
    await sleep(attempt === 0 ? 700 : 900)
    const shot = await bounded(table.screenshot({ type: 'png' }), 6000, null)
    if (shot === null || shot.length < 20000) {
      log(`readGrid ${attempt}: no frame (${shot === null ? 'null' : `${shot.length} bytes`})`)
      continue
    }
    if (await looksBlank(sharp, shot)) {
      log(`readGrid ${attempt}: table still unpainted`)
      continue
    }
    // A click makes Google repaint the whole grid; a frame taken during that
    // transition holds half-rendered tiles and every score after it is noise.
    // [captcha-carousel] On carousel challenges Google keeps repainting, so byte
    // equality never holds and the solver rejected every frame, spinning out the
    // whole timeout. Require a stable frame only for the first attempts, then
    // accept what is on screen.
    if (attempt < 3) {
      await sleep(500)
      const confirm = await bounded(table.screenshot({ type: 'png' }), 6000, null)
      if (confirm === null || !confirm.equals(shot)) continue
    }
    const meta = await sharp(shot).metadata()
    const cellWidth = Math.floor(meta.width / description.cols)
    const cellHeight = Math.floor(meta.height / description.rows)
    const handles = await frame.$$('.rc-imageselect-table-33 td, .rc-imageselect-table-44 td')
    const sliced = []
    let missing = 0
    for (let row = 0; row < description.rows; row++) {
      for (let col = 0; col < description.cols; col++) {
        const index = row * description.cols + col + 1
        const handle = handles[index - 1]
        const cellPng = await sharp(shot)
          .extract({ left: col * cellWidth, top: row * cellHeight, width: cellWidth, height: cellHeight })
          .png()
          .toBuffer()
          .catch(() => null)
        // [captcha-blank-cell] A clicked cell blanks out until Google paints its
        // replacement photo. Vetoing the whole frame on one blank cell made every
        // read fail while that repaint was slow, so keep the slot and skip it.
        if (cellPng === null || await looksBlank(sharp, cellPng)) {
          missing++
          sliced.push(null)
          continue
        }
        const src = handle === undefined
          ? ''
          : await handle.evaluate(td => td.querySelector('img')?.getAttribute('src') ?? '').catch(() => '')
        sliced.push({ index, src, png: cellPng.toString('base64'), buffer: cellPng, cell: handle })
      }
    }
    if (missing === description.rows * description.cols) {
      log(`readGrid ${attempt}: every cell is blank`)
      continue
    }
    tablePng = shot
    cells = sliced
    break
  }
  if (tablePng === null) return null
  return { ...description, tablePng: tablePng.toString('base64'), shots: cells }
}

/** Every cell image source, used to tell a refilling grid from a static one. */
async function cellSources(frame) {
  return frame.$$eval(
    '.rc-imageselect-table-33 td img, .rc-imageselect-table-44 td img',
    images => images.map(image => image.getAttribute('src') ?? ''),
  ).catch(() => [])
}

/** Absolute path of the bundled tile classifier, or null when it is missing. */
async function classifierPath() {
  const override = process.env.SURF_CAPTCHA_MODEL?.trim()
  let path = override
  if (!path) {
    const { fileURLToPath } = await import('node:url')
    path = fileURLToPath(new URL('./models/recaptcha_classifier.onnx', import.meta.url))
  }
  const fs = await import('node:fs')
  return fs.existsSync(path) ? path : null
}

/** Ask the local tile classifier which cells contain the target. */
async function askClassifier(grid, sharp) {
  if (process.env.SURF_CAPTCHA_CLASSIFY?.trim() === 'off') return null
  const target = extractTarget(grid.text)
  if (phraseToClass(target) === null) {
    log(`classifier has no class for "${target}"; using the vision model`)
    return null
  }
  const modelPath = await classifierPath()
  if (modelPath === null) {
    log('tile classifier model missing; using the vision model')
    return null
  }
  const minConf = Number.parseFloat(process.env.SURF_CAPTCHA_MIN_CONF?.trim() ?? '') || 0.5
  const cells = grid.shots.filter(Boolean).map(shot => ({ index: shot.index, png: shot.buffer }))
  try {
    const started = Date.now()
    const result = await solveGridWithModel(sharp, cells, target, { modelPath, minConf })
    if (result === null) return null
    grid.classifier = { class: result.class, minConf, cells: result.cells }
    log(`classifier "${target}" -> ${result.class}: ${result.cells.map(cell => `#${cell.index}=${cell.score.toFixed(2)}`).join(' ')} (${Date.now() - started} ms)`)
    return result.picks
  } catch (error) {
    log(`classifier failed (${error.message}); using the vision model`)
    return null
  }
}

/** Ask the configured vision model which cells contain the target. */
async function askVision(grid) {
  const url = process.env.SURF_CAPTCHA_VISION_URL?.trim()
  if (!url) return null
  const model = process.env.SURF_CAPTCHA_VISION_MODEL?.trim() || 'deepseek-v4.1-flash'
  const apiKey = process.env.SURF_CAPTCHA_VISION_KEY?.trim() || 'local'
  const target = extractTarget(grid.text)
  const content = [{
    type: 'text',
    text: `These are ${grid.shots.filter(Boolean).length} cropped cells of one image grid, each labelled Cell N. `
      + `Google's rule is inclusive: a cell counts when ${target} is visible in it even partially (a corner, a wheel, an edge). `
      + `Mark every cell where ${target} appears, even cut off or in the background.\n`
      + 'Reply with JSON only: {"tiles":[<cell numbers to select>]}, or {"tiles":[]} if none do.',
  }]
  for (const shot of grid.shots.filter(Boolean)) {
    content.push({ type: 'text', text: `Cell ${shot.index}:` })
    content.push({ type: 'image_url', image_url: { url: `data:image/png;base64,${shot.png}` } })
  }
  // Never let a stalled endpoint eat the whole recovery budget.
  const timeoutMs = Number.parseInt(process.env.SURF_CAPTCHA_VISION_TIMEOUT_MS ?? '', 10) || 20000
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }], temperature: 0, max_tokens: 300 }),
      signal: abort.signal,
    })
    if (!response.ok) {
      log(`vision endpoint returned ${response.status}; leaving the challenge to the window`)
      return null
    }
    const body = await response.json()
    const text = body?.choices?.[0]?.message?.content ?? ''
    const list = text.match(/\[[\s\d,]*\]/u)
    if (list === null) return []
    return JSON.parse(list[0]).filter(number => Number.isInteger(number) && number >= 1 && number <= grid.shots.length && grid.shots[number - 1] !== null && grid.shots[number - 1] !== undefined)
  } catch (error) {
    const reason = abort.signal.aborted ? `timed out after ${timeoutMs} ms` : error.message
    log(`vision request failed (${reason}); leaving the challenge to the window`)
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Solve the challenge currently shown in the challenge frame, one selection
 * round at a time. A grid that refills after a click is followed until nothing
 * matches; a static grid is submitted as soon as the model's picks are clicked.
 * @param frame - the reCAPTCHA challenge frame.
 * @param rounds - maximum selection rounds before giving the window back.
 * @returns whether every round was answered (the caller still checks the token).
 */
/** Write a screenshot plus the challenge text/verdict for offline inspection. */
async function dumpDebug(frame, dir, label) {
  const fs = await import('node:fs')
  const stamp = `${Date.now()}-${label}`
  const table = await frame.$('.rc-imageselect-table-33, .rc-imageselect-table-44').catch(() => null)
  if (table !== null) {
    const png = await bounded(table.screenshot({ type: 'png' }), 6000, null)
    if (png !== null) fs.writeFileSync(`${dir}/state-${stamp}.png`, png)
  }
  const info = await bounded(frame.evaluate(() => {
    const wrong = document.querySelector('.rc-imageselect-incorrect-response')
    const box = wrong?.getBoundingClientRect()
    const shown = wrong !== null && box.width > 0 && box.height > 0 && getComputedStyle(wrong).display !== 'none'
    return {
      wrongShown: shown,
      wrongText: shown ? (wrong.textContent ?? '').trim() : '',
      verifyDisabled: document.querySelector('#recaptcha-verify-button')?.disabled ?? null,
      selected: document.querySelectorAll('[class*="selected"]').length,
      classes: [...document.querySelectorAll('.rc-imageselect-table-33 td, .rc-imageselect-table-44 td')].map(td => td.className),
      text: document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent?.trim() ?? '',
    }
  }), 4000, {})
  fs.writeFileSync(`${dir}/state-${stamp}.json`, JSON.stringify(info, null, 2))
}

/** Google's rejection text for the current challenge, or null when it accepted. */
async function verifyRejected(frame) {
  return bounded(frame.evaluate(() => {
    const wrong = document.querySelector('.rc-imageselect-incorrect-response')
    // Google ships this element with the challenge and merely hides it, so its
    // presence proves nothing — only a laid-out box means the error is shown.
    if (wrong === null) return null
    const box = wrong.getBoundingClientRect()
    const style = getComputedStyle(wrong)
    if (style.display === 'none' || style.visibility === 'hidden' || box.width === 0 || box.height === 0) return null
    return (wrong.textContent ?? '').trim() || 'please try again'
  }), 4000, null)
}

/**
 * Wait for what Google does after Verify and report it: `checked` (the token is
 * issued), `continued` (a different challenge was served), `rejected` (the
 * same challenge got an error), or `open` (still the same challenge, no answer).
 * Without this the solver cannot tell an accepted round from a silently
 * replaced challenge.
 */
async function awaitVerifyOutcome(page, frame, previousText, timeoutMs = 9000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    await sleep(500)
    if (await checkboxChecked(page)) return { kind: 'checked' }
    const marker = await verifyRejected(frame)
    const text = await bounded(frame.evaluate(
      () => document.querySelector('.rc-imageselect-desc-no-canonical, .rc-imageselect-desc')?.textContent?.trim() ?? '',
    ), 4000, null)
    if (text === null) continue
    if (text === 'closed') return await checkboxChecked(page) ? { kind: 'checked' } : { kind: 'closed' }
    if (marker !== null) return { kind: 'rejected', marker }
    if (text !== previousText) return { kind: 'continued', text }
  }
  return { kind: 'open' }
}

/**
 * Google serves two shapes of this challenge: unrelated photos per tile, and
 * the harder variant where every tile is a crop of one photo. The page text is
 * identical for both ("Click verify once there are none left"), so the solver
 * does not guess the shape: it answers with the classifier, and a rejection
 * escalates the next round to the vision model, which judges each crop in one
 * request. A miss and a false pick both cost a round, so a second opinion is
 * the only cheap move.
 */
const MAX_REJECTIONS = 3

/** The skip control Google shows on carousel challenges; null when absent. */
async function skipControl(frame) {
    const buttons = await frame.$$('button').catch(() => []);
    for (const button of buttons) {
        const text = await button.evaluate(element => (element.textContent ?? '').trim()).catch(() => '');
        if (/^skip$/iu.test(text))
            return button;
    }
    return null;
}

async function solveChallenge(page, frame, rounds = 10) {
  let rejections = 0
  let preferVision = false
  // [captcha-refill-empty] After a click round Google refills the grid with new
  // photos. When the refill holds no target any more the classifier returns an
  // empty pick set, and that is the moment a person presses Verify; guessing a
  // tile there keeps the grid alive for another ten rounds and never gets a
  // verdict. The first round keeps the guessing fallback: a miss there costs a
  // whole challenge.
  let previousRoundClicked = 0
  for (let round = 0; round < rounds; round++) {
    const grid = await readGrid(frame)
    if (grid === null) return false
    const sharp = await loadSharp()
    let tiles = null
    let engine = 'vision-escalated'
    if (preferVision) {
      // [captcha-escalation-once] The second opinion is one round, not a mode
      // switch: a vision model that keeps guessing (or repeats an already
      // selected tile) turns every later round into a wasted submit, while the
      // tile classifier stays the better calibrated of the two.
      tiles = await askVision(grid)
      preferVision = false
    }
    if (tiles === null) {
      tiles = await askClassifier(grid, sharp)
      engine = 'classifier'
    }
    if (tiles === null) tiles = await askVision(grid)
    if (tiles === null) return false
    if (tiles.length === 0 && previousRoundClicked === 0) {
      // [captcha-empty-pick] An empty pick set on a fresh grid is a low-confidence
      // miss, not "no tile matches": the classifier's best cell is still the best
      // guess. Click it above a floor and keep the vision model for grids where
      // even that is hopeless.
      const cells = grid.classifier?.cells ?? []
      const best = cells.reduce((a, b) => (b.score > (a?.score ?? -1) ? b : a), null)
      if (best !== null && best.score >= 0.2) {
        tiles = [best.index]
        engine = `${engine}-top1`
      }
      else {
        const visionPicks = await askVision(grid)
        if (visionPicks !== null && visionPicks.length > 0) {
          tiles = visionPicks
          engine = 'vision-empty-escalated'
        }
      }
    }
    if (tiles.length === 0 && previousRoundClicked > 0)
      engine = `${engine}-refill-empty`
    log(`challenge "${extractTarget(grid.text)}" ${grid.rows}x${grid.cols}: cells ${tiles.length === 0 ? 'none' : tiles.join(',')} (${engine})`)
    const debugDir = process.env.SURF_CAPTCHA_DEBUG_DIR?.trim()
    if (debugDir) {
      const fs = await import('node:fs')
      const stamp = `${Date.now()}-r${round}`
      fs.writeFileSync(`${debugDir}/grid-${stamp}.png`, Buffer.from(grid.tablePng, 'base64'))
      fs.writeFileSync(`${debugDir}/picks-${stamp}.json`, JSON.stringify({ text: grid.text, target: extractTarget(grid.text), engine, tiles, classifier: grid.classifier ?? null }, null, 2))
    }
    // Clicking a tile makes Google refill the remaining tiles with new photos,
    // so a position may legitimately be clicked again on the next round. The
    // page marks a selected tile with `rc-imageselect-dynamic-selected`; that
    // class is the only guard against clicking the same photo twice and
    // toggling it back off.
    let clicked = 0
    for (const number of tiles) {
      const cell = grid.shots[number - 1]?.cell
      if (cell === undefined || cell === null) continue
      const selected = await bounded(cell.evaluate(
        td => td.className.includes('dynamic-selected')
          || td.className.includes('tileselected')
          || td.querySelector('[class*="selected"]') !== null,
      ), 2500, false)
      if (selected) continue
      await humanClick(page, cell)
      clicked++
      // Google repaints a tile right after the click; clicking the next one
      // while that happens lands on stale pixels. A human pause between tiles
      // costs a couple of seconds and avoids both the repaint and the "too
      // fast to be a person" look.
      await sleep(rand(550, 950))
    }
    previousRoundClicked = clicked
    if (clicked === 0) {
      // [captcha-skip] On carousel grids Google expects Skip when no tile matches;
      // pressing Verify with nothing selected is a guaranteed "Please try again".
      if (tiles.length === 0) {
        const skip = await skipControl(frame)
        if (skip !== null) {
          log('no matching tiles; pressing skip')
          await humanClick(page, skip)
          await sleep(rand(1400, 2000))
          continue
        }
      }
      // A repaint can leave Verify disabled for a moment; a click then is a no-op
      // and the round is wasted.
      for (let wait = 0; wait < 6; wait++) {
        const disabled = await frame.evaluate(
          () => document.querySelector('#recaptcha-verify-button')?.disabled ?? false,
        ).catch(() => false)
        if (disabled !== true) break
        await sleep(400)
      }
      const submit = await frame.$('#recaptcha-verify-button').catch(() => null)
      if (submit !== null) await humanClick(page, submit)
      let outcome = await awaitVerifyOutcome(page, frame, grid.text)
      // [captcha-verify-retry] A submit can land while Google is still switching
      // the button on; pressing again a moment later is what a person does and
      // turns a wasted round into a verdict.
      if (outcome.kind === 'open') {
        await sleep(1_800)
        const again = await frame.$('#recaptcha-verify-button').catch(() => null)
        if (again !== null) await humanClick(page, again)
        outcome = await awaitVerifyOutcome(page, frame, grid.text, 7_000)
        log(`verify retry outcome: ${outcome.kind}`)
      }
      if (debugDir) await dumpDebug(frame, debugDir, `verify-r${round}`)
      log(`verify outcome: ${outcome.kind}${outcome.marker === undefined ? '' : ` ("${outcome.marker}")`} after ${clicked} click(s)`)
      if (outcome.kind === 'rejected') {
        rejections++
        preferVision = true
        if (rejections >= MAX_REJECTIONS) {
          log(`${rejections} rejection(s); handing the challenge back`)
          return true
        }
        continue
      }
      return true
    }
    await sleep(rand(1400, 2000))
    log(`clicked ${clicked} cell(s) of ${grid.rows * grid.cols}`)
    if (debugDir) await dumpDebug(frame, debugDir, `clicked-r${round}`)
  }
  log(`round limit reached (${rounds}), ${rejections} rejection(s); submitting`)
  const submit = await frame.$('#recaptcha-verify-button').catch(() => null)
  if (submit !== null) await humanClick(page, submit)
  const outcome = await awaitVerifyOutcome(page, frame, '', 6000)
  log(`final verify outcome: ${outcome.kind}`)
  return true
}

/**
 * Advance the CAPTCHA like a person would: click the checkbox, and if an image
 * challenge appears, answer it. Safe to call from a polling loop; it is a no-op
 * when there is nothing to do.
 * @param page - the Playwright page already on a Google CAPTCHA page.
 * @returns whether this call did something.
 */
let lastCheckboxClick = 0

/**
 * Google counts its cookie-consent interstitial as a CAPTCHA page (`isBlocked`
 * matches `consent.google.`), so a hidden recovery browser that never clicks it
 * waits forever on a page that has no CAPTCHA at all. Accept all cookies, which
 * is also what a person does before getting on with the search.
 */
async function dismissConsent(page) {
  const clicked = await bounded(page.evaluate(() => {
    const wanted = ['accept all', 'alle akzeptieren', 'принять все', 'tout accepter', 'aceptar todo',
      'accetta tutto', 'alles accepteren', 'aceitar tudo', 'すべて同意', '接受全部']
    const buttons = [...document.querySelectorAll('button')]
    const accept = buttons.find(button => wanted.some(word => (button.textContent ?? '').trim().toLowerCase().startsWith(word)))
    if (accept === undefined) return false
    accept.click()
    return true
  }), 5000, null)
  if (clicked === true) log('cookie consent dismissed')
  return clicked === true
}

export async function autoStep(page) {
  if (process.env.SURF_CAPTCHA_AUTO?.trim() === 'off') return false
  if (page === undefined || page.isClosed?.() === true) return false
  if (await dismissConsent(page)) return true
  // A grid on screen always wins: the checkbox is disabled while it is open,
  // and after an expired challenge the anchor keeps its error text while the
  // next grid is already up, so clicking the checkbox first would never solve.
  const challenge = challengeFrame(page)
  if (challenge !== undefined && await challenge.$('#recaptcha-verify-button').catch(() => null) !== null) {
    return solveChallenge(page, challenge)
  }
  const anchor = anchorFrame(page)
  if (anchor === undefined) return false
  // A challenge that sat unanswered expires and Google then ignores Verify:
  // "Verification challenge expired. Check the checkbox again." With no grid
  // left, the checkbox is the only way to a fresh challenge.
  const expired = await bounded(anchor.evaluate(
    () => document.querySelector('.rc-anchor-error-msg')?.textContent?.trim() ?? '',
  ), 3000, '')
  if (/expired/iu.test(expired)) {
    if (Date.now() - lastCheckboxClick < 3000) return false
    const checkbox = await anchor.$('#recaptcha-anchor').catch(() => null)
    if (checkbox === null) return false
    log('challenge expired; clicking the checkbox for a fresh one')
    lastCheckboxClick = Date.now()
    await humanClick(page, checkbox)
    return true
  }
  if (!await checkboxChecked(page)) {
    // Google needs a moment to answer the click; clicking faster only adds noise.
    if (Date.now() - lastCheckboxClick < 3000) return false
    const checkbox = await anchor.$('#recaptcha-anchor').catch(() => null)
    if (checkbox !== null) {
      log('clicking the checkbox')
      lastCheckboxClick = Date.now()
      await humanClick(page, checkbox)
      return true
    }
  }
  return false
}



