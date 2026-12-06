/**
 * google-surf-mcp add-on: tile classifier for reCAPTCHA image challenges.
 *
 * Model: cateyelow/recaptcha_ia_solver "recaptcha_classifier" (yolov8s-cls,
 * MIT, ~57k real reCAPTCHA tiles). Verified against the local export:
 *   input  "images"  [1,3,128,128] float32, RGB, 0..1, letterboxed on 114 grey
 *   output "output0" [1,14] softmax
 * The 14 classes are the alphabetical folder order used when the model was
 * trained, which is what YOLO exports:
 *
 * Installed next to captchaAuto.js by tools/patch-surf-captcha.mjs.
 */

export const CLASSES = [
  'bicycle', 'bridge', 'bus', 'car', 'chimney', 'crosswalk', 'hydrant',
  'motorcycle', 'mountain', 'other', 'palm', 'stair', 'tractor', 'traffic light',
]

/** reCAPTCHA phrase -> classifier class, or null when the model lacks it. */
const PHRASES = [
  ['bicycles', 'bicycle'], ['bicycle', 'bicycle'], ['bikes', 'bicycle'], ['bike', 'bicycle'],
  ['bridges', 'bridge'], ['bridge', 'bridge'],
  ['buses', 'bus'], ['bus', 'bus'],
  ['cars', 'car'], ['car', 'car'],
  ['chimneys', 'chimney'], ['chimney', 'chimney'],
  ['crosswalks', 'crosswalk'], ['crosswalk', 'crosswalk'],
  ['fire hydrants', 'hydrant'], ['fire hydrant', 'hydrant'], ['hydrants', 'hydrant'], ['hydrant', 'hydrant'],
  ['motorcycles', 'motorcycle'], ['motorcycle', 'motorcycle'],
  ['mountains', 'mountain'], ['mountain', 'mountain'],
  ['palm trees', 'palm'], ['palm tree', 'palm'], ['palms', 'palm'], ['palm', 'palm'],
  ['staircases', 'stair'], ['staircase', 'stair'], ['stairs', 'stair'], ['stair', 'stair'],
  ['tractors', 'tractor'], ['tractor', 'tractor'],
  ['traffic lights', 'traffic light'], ['traffic light', 'traffic light'],
]

export function phraseToClass(text) {
  const lower = String(text ?? '').toLowerCase()
  for (const [phrase, cls] of PHRASES) {
    if (new RegExp(`(^|\\W)${phrase.replace(/ /g, '\\s+')}(\\W|$)`).test(lower)) return cls
  }
  return null
}

let session = null
let sessionPath = ''
let ortModule

async function loadOrt() {
  if (ortModule !== undefined) return ortModule
  try {
    ortModule = await import('onnxruntime-node')
  } catch {
    // The installed package resolves it from its own parent node_modules; a dev
    // copy in the workspace has to point at the npx cache explicitly.
    const base = process.env.SURF_PKG_DIR
      ?? `${process.env.LOCALAPPDATA}\\npm-cache\\_npx\\5da2a8921b477ec6\\node_modules\\google-surf-mcp`
    const path = `${base}\\..\\..\\node_modules\\onnxruntime-node\\dist\\index.js`
    ortModule = await import(new URL(`file:///${path.replace(/\\/g, '/')}`).href)
  }
  return ortModule.default ?? ortModule
}

/** Input tensor: letterbox to 128x128 on 114 grey, then scale to 0..1. */
async function toInput(sharp, png, size = 128) {
  const meta = await sharp(png).metadata()
  const scale = Math.min(size / meta.width, size / meta.height)
  const width = Math.max(1, Math.round(meta.width * scale))
  const height = Math.max(1, Math.round(meta.height * scale))
  const inset = await sharp(png).resize(width, height, { fit: 'fill' }).png().toBuffer()
  const canvas = await sharp({
    create: { width: size, height: size, channels: 3, background: { r: 114, g: 114, b: 114 } },
  })
    .composite([{ input: inset, left: Math.floor((size - width) / 2), top: Math.floor((size - height) / 2) }])
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const pixels = size * size
  const data = new Float32Array(pixels * 3)
  for (let index = 0; index < pixels; index++) {
    data[index] = canvas.data[index * canvas.info.channels] / 255
    data[pixels + index] = canvas.data[index * canvas.info.channels + 1] / 255
    data[2 * pixels + index] = canvas.data[index * canvas.info.channels + 2] / 255
  }
  return data
}

export async function loadModel(modelPath) {
  if (session !== null && sessionPath === modelPath) return session
  const ort = await loadOrt()
  session = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] })
  sessionPath = modelPath
  return session
}

/** Classify one cell; returns the full 14-way score vector. */
export async function classifyCell(sharp, png, modelPath) {
  const ort = await loadOrt()
  const active = await loadModel(modelPath)
  const tensor = new ort.Tensor('float32', await toInput(sharp, png), [1, 3, 128, 128])
  const result = await active.run({ [active.inputNames[0]]: tensor })
  const scores = Array.from(result[active.outputNames[0]].data)
  const ranked = scores
    .map((score, index) => ({ class: CLASSES[index] ?? `#${index}`, score }))
    .sort((left, right) => right.score - left.score)
  return { scores, ranked }
}

/**
 * Re-frame a tile before classification. reCAPTCHA tiles are crops of a wider
 * scene, so the same object can sit at the edge on one tile and fill another;
 * a model trained on whole tiles scores the two very differently. Averaging the
 * plain frame with a tighter crop and a padded frame (test-time augmentation)
 * keeps recall for the cut-off cases without a second model.
 * @param mode - plain | zoom-in | zoom-out
 */
async function reframe(sharp, png, mode) {
  if (mode === 'plain') return png
  const meta = await sharp(png).metadata()
  if (mode === 'zoom-in') {
    const width = Math.max(8, Math.floor(meta.width * 0.86))
    const height = Math.max(8, Math.floor(meta.height * 0.86))
    const left = Math.floor((meta.width - width) / 2)
    const top = Math.floor((meta.height - height) / 2)
    return sharp(png).extract({ left, top, width, height }).png().toBuffer()
  }
  const padX = Math.round(meta.width * 0.14)
  const padY = Math.round(meta.height * 0.14)
  return sharp({
    create: { width: meta.width + padX * 2, height: meta.height + padY * 2, channels: 3, background: { r: 114, g: 114, b: 114 } },
  })
    .composite([{ input: png, left: padX, top: padY }])
    .png()
    .toBuffer()
}

/** Average score vector over the plain, zoomed-in and padded frames. */
export async function classifyCellAugmented(sharp, png, modelPath) {
  const modes = ['plain', 'zoom-in', 'zoom-out']
  const vectors = []
  for (const mode of modes) {
    const frame = await reframe(sharp, png, mode)
    const { scores } = await classifyCell(sharp, frame, modelPath)
    vectors.push(scores)
  }
  const scores = vectors[0].map((_, index) => vectors.reduce((sum, vector) => sum + vector[index], 0) / vectors.length)
  const ranked = scores
    .map((score, index) => ({ class: CLASSES[index] ?? `#${index}`, score }))
    .sort((left, right) => right.score - left.score)
  return { scores, ranked, variants: modes.length }
}

/**
 * Classify every cell of a grid and return the cells that carry the target.
 * @param cells - [{index, png}] cropped cells in row-major order.
 * @param target - phrase from the challenge, e.g. "a bus" or "crosswalks".
 * @param options - {modelPath, minConf}: cells below minConf are not clicked,
 *                  because a false click costs more than a miss.
 * @returns {class, picks, cells} or null when the model has no such class.
 */
export async function solveGridWithModel(sharp, cells, target, options) {
  const cls = phraseToClass(target)
  if (cls === null) return null
  const index = CLASSES.indexOf(cls)
  const minConf = options.minConf ?? 0.5
  // [captcha-tta] One crop per tile misses the cut-off half-objects Google still
  // counts as a match; averaging the plain, zoomed-in and padded frames lifted
  // those scores without a second model. Off only for debugging.
  const augmented = (process.env.SURF_CAPTCHA_TTA ?? 'on').trim().toLowerCase() !== 'off'
  const scored = []
  for (const cell of cells) {
    const { scores, ranked } = augmented
      ? await classifyCellAugmented(sharp, cell.png, options.modelPath)
      : await classifyCell(sharp, cell.png, options.modelPath)
    scored.push({ index: cell.index, score: scores[index], top: ranked[0] })
  }
  scored.sort((left, right) => right.score - left.score)
  return {
    class: cls,
    minConf,
    picks: scored.filter(item => item.score >= minConf).map(item => item.index),
    cells: scored,
  }
}
