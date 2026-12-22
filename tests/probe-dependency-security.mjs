// Offline regression checks for the v0.2.2 dependency security refresh.
// The document fixtures are tiny valid OOXML/PDF files generated in memory.
//
//   node tests/probe-dependency-security.mjs
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.join(here, '..')
const engineRoot = path.join(pkgRoot, 'third_party', 'search-engine')
const require = createRequire(import.meta.url)
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const rootPackage = readJson(path.join(pkgRoot, 'package.json'))
const enginePackage = readJson(path.join(engineRoot, 'package.json'))
const lock = readJson(path.join(engineRoot, 'package-lock.json'))
const installed = name => readJson(require.resolve(`../third_party/search-engine/node_modules/${name}/package.json`))

const checks = []
const check = (name, ok, detail = '') => {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` :: ${detail}` : ''}`)
}

const { parseNativeDocument } = await import('../third_party/search-engine/build/documentParse.js')
const { extractPdfTiered } = await import('../third_party/search-engine/build/extract-pdf.js')
const { zipSync, strToU8 } = require('../third_party/search-engine/node_modules/fflate')
const { PDFDocument, StandardFonts } = require('../third_party/search-engine/node_modules/pdf-lib')
const yauzl = require('../third_party/search-engine/node_modules/yauzl')
const xml = value => strToU8(value)
const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const p = 'http://schemas.openxmlformats.org/presentationml/2006/main'
const a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pack = 'http://schemas.openxmlformats.org/package/2006'

const docx = zipSync({
  '[Content_Types].xml': xml(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`),
  '_rels/.rels': xml(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`),
  'word/document.xml': xml(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Dependency security probe DOCX</w:t></w:r></w:p></w:body></w:document>`),
})
const pptx = zipSync({
  '[Content_Types].xml': xml(`<?xml version="1.0" encoding="UTF-8"?><Types xmlns="${pack}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`),
  '_rels/.rels': xml(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${r}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`),
  'ppt/presentation.xml': xml(`<?xml version="1.0" encoding="UTF-8"?><p:presentation xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`),
  'ppt/_rels/presentation.xml.rels': xml(`<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${pack}/relationships"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/></Relationships>`),
  'ppt/slides/slide1.xml': xml(`<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="${p}" xmlns:a="${a}" xmlns:r="${r}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Dependency security probe PPTX</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`),
})
const pdf = await PDFDocument.create()
const page = pdf.addPage([400, 144])
const font = await pdf.embedFont(StandardFonts.Helvetica)
page.drawText('Dependency security probe PDF', { x: 24, y: 72, size: 16, font })
const pdfBytes = await pdf.save()

const originalEnv = Object.fromEntries(['SURF_EXTRACT_OFFICE_PARSER', 'SURF_EXTRACT_OCR', 'SURF_EXTRACT_PDF_FORMAT', 'SURF_EXTRACT_OCR_LANGUAGE']
  .map(name => [name, process.env[name]]))

try {
  const requiredNode = '>=22.23.4 <23 || >=24.22.1 <25 || >=26.12.1'
  const pins = [rootPackage, enginePackage]
  check('release manifests pin OfficeParser 8.9.1 and yauzl 3.4.0',
    rootPackage.version === '0.3.0'
      && pins.every(item => item.dependencies.officeparser === '8.9.1' && item.dependencies.yauzl === '3.4.0' && item.engines.node === requiredNode),
    `${rootPackage.version}; engine Node ${enginePackage.engines.node}`)
  const stealthVendor = path.join(engineRoot, 'vendor', 'puppeteer-extra-plugin-stealth')
  const vendorPackage = readJson(path.join(stealthVendor, 'package.json'))
  const preferencesVendor = path.join(engineRoot, 'vendor', 'puppeteer-extra-plugin-user-preferences')
  const dataDirVendor = path.join(engineRoot, 'vendor', 'puppeteer-extra-plugin-user-data-dir')
  check('both manifests pin the prerequisites of vendored Stealth 2.11.2 and its nested preference plugins',
    pins.every(item => item.dependencies['puppeteer-extra-plugin'] === '3.2.3' && item.dependencies.debug === '4.4.3'
      && item.dependencies.deepmerge === '4.3.1'
      && item.dependencies['puppeteer-extra-plugin-stealth'] === undefined && item.overrides === undefined)
      && vendorPackage.version === '2.11.2'
      && vendorPackage.dependencies['puppeteer-extra-plugin-user-preferences'] === '^2.4.1'
      && readJson(path.join(preferencesVendor, 'package.json')).version === '2.4.1'
      && readJson(path.join(dataDirVendor, 'package.json')).version === '2.4.1'
      && readJson(path.join(dataDirVendor, 'package.json')).dependencies.rimraf === undefined
      && existsSync(path.join(preferencesVendor, 'LICENSE')) && existsSync(path.join(dataDirVendor, 'LICENSE'))
      && existsSync(path.join(stealthVendor, 'LICENSE')) && existsSync(path.join(stealthVendor, 'evasions')),
    `Stealth ${vendorPackage.version}; user-preferences 2.4.1; user-data-dir 2.4.1; deepmerge ${rootPackage.dependencies.deepmerge}`)

  const office = installed('officeparser')
  const pdfjs = installed('pdfjs-dist')
  const yauzlPackage = installed('yauzl')
  check('installed OfficeParser is 8.9.1', office.version === '8.9.1', office.version)
  check('installed PDF.js is at or above the CVE-2026-16633 fix (6.2.108)',
    pdfjs.version === '6.5.438', pdfjs.version)
  check('installed yauzl is at or above the ZIP timestamp fix (3.2.1)',
    yauzlPackage.version === '3.4.0', yauzlPackage.version)
  const legacyChain = Object.keys(lock.packages).filter(key => /\/(rimraf|glob)$/.test(key))
  check('the vulnerable rimraf/glob chain is absent from the installed tree and lockfile',
    legacyChain.length === 0 && !existsSync(path.join(engineRoot, 'node_modules', 'rimraf'))
      && !existsSync(path.join(engineRoot, 'node_modules', 'glob')),
    legacyChain.length ? legacyChain.join(', ') : 'no rimraf or glob packages')

  const pinned = [['officeparser', 'node_modules/officeparser'], ['pdfjs-dist', 'node_modules/pdfjs-dist'],
    ['yauzl', 'node_modules/yauzl'], ['puppeteer-extra-plugin', 'node_modules/puppeteer-extra-plugin'], ['debug', 'node_modules/debug'],
    ['deepmerge', 'node_modules/deepmerge']]
  const drift = pinned.filter(([name, key]) => {
    const row = lock.packages[key]
    return !row || row.version !== installed(name).version || !/^sha512-/.test(row.integrity ?? '')
  })
  check('lockfile pins the installed versions with sha512 integrity', drift.length === 0, drift.map(item => item[0]).join(','))
  check('primary native parsers remain present',
    installed('@xberg-io/xberg').version === '1.3.10' && installed('@llamaindex/liteparse').version === '2.22.0',
    'xberg 1.3.10, liteparse 2.22.0')

  process.env.SURF_EXTRACT_OCR = 'off'
  process.env.SURF_EXTRACT_OCR_LANGUAGE = 'eng'
  process.env.SURF_EXTRACT_PDF_FORMAT = 'text'
  for (const [format, bytes, expected] of [['DOCX', docx, 'Dependency security probe DOCX'], ['PPTX', pptx, 'Dependency security probe PPTX']]) {
    process.env.SURF_EXTRACT_OFFICE_PARSER = 'auto'
    const primary = await parseNativeDocument(bytes, 'full', 50_000)
    check(`${format} primary Xberg extraction still works`,
      primary.extraction_provenance?.parser === 'xberg' && primary.content?.trim() === expected,
      `${primary.extraction_provenance?.parser}: ${primary.content}`)
    process.env.SURF_EXTRACT_OFFICE_PARSER = 'officeparser'
    const fallback = await parseNativeDocument(bytes, 'full', 50_000)
    check(`${format} fallback through updated OfficeParser still works`,
      fallback.extraction_provenance?.parser === 'officeparser' && fallback.content?.trim() === expected,
      `${fallback.extraction_provenance?.parser}: ${fallback.content}`)
  }

  const primaryPdf = await extractPdfTiered(pdfBytes, 'full', 50_000)
  check('primary LiteParse/PDFium extraction still works with OCR off',
    primaryPdf.extraction_provenance?.parser === 'liteparse' && primaryPdf.extraction_quality === 'full_text'
      && primaryPdf.content?.trim() === 'Dependency security probe PDF',
    `${primaryPdf.extraction_provenance?.parser}: ${primaryPdf.content}`)

  const { OfficeParser } = require('../third_party/search-engine/node_modules/officeparser')
  const ast = await OfficeParser.parseOffice(Buffer.from(pdfBytes), {
    ocr: false, extractAttachments: false, ignoreNotes: false,
    decompressionLimits: { maxUncompressedBytes: 64 * 1024 * 1024, maxZipEntries: 4096, maxTableCells: 100_000 },
  })
  const fallbackPdfText = String((await ast.to('text', {
    includeImages: false, renderMetadata: false, textConfig: { preserveLayout: true, renderNotes: true },
  })).value)
  check('updated PDF.js loads and extracts through OfficeParser',
    fallbackPdfText.includes('Dependency security probe PDF'), fallbackPdfText.trim())

  const entries = await new Promise((resolve, reject) => {
    yauzl.fromBuffer(Buffer.from(docx), { lazyEntries: true, validateEntrySizes: true }, (error, zip) => {
      if (error) return reject(error)
      const found = []
      zip.on('error', reject)
      zip.on('entry', entry => {
        found.push({ name: entry.fileName, date: entry.getLastModDate() })
        zip.readEntry()
      })
      zip.on('end', () => resolve(found))
      zip.readEntry()
    })
  })
  check('updated yauzl reads ZIP entries and NTFS/date metadata without throwing',
    entries.length === 3 && entries.every(entry => entry.date instanceof Date && !Number.isNaN(entry.date.getTime())),
    `${entries.length} entries`)

  const stealthRequire = createRequire(path.join(stealthVendor, 'index.js'))
  const stealthPlugin = stealthRequire('./index.js')()
  const evasions = [...stealthPlugin.enabledEvasions]
  const unloaded = evasions.filter(name => typeof stealthRequire(`./evasions/${name}`) !== 'function')
  const browserModule = await import('../third_party/search-engine/build/browser.js')
  check('vendored Stealth loads every enabled evasion through the browser module',
    typeof browserModule.launch === 'function' && evasions.length === 16 && unloaded.length === 0,
    `${evasions.length} enabled evasions; ${unloaded.length} failed to load`)
  browserModule.ensureStealth()
  const { chromium: chromiumExtra } = await import('../third_party/search-engine/node_modules/playwright-extra/dist/index.cjs.js')
  chromiumExtra.plugins.prepare()
  const pluginNames = chromiumExtra.plugins.names
  const expectedPlugins = ['stealth', 'user-preferences', 'user-data-dir', ...evasions.map(name => `stealth/evasions/${name}`)]
  const missingPlugins = expectedPlugins.filter(name => !pluginNames.includes(name))
  check('playwright-extra recursively resolves every Stealth evasion and both nested preference plugins',
    missingPlugins.length === 0 && pluginNames.length === expectedPlugins.length,
    `${pluginNames.length} prepared plugins; missing: ${missingPlugins.join(', ') || 'none'}`)
  const preferenceData = chromiumExtra.plugins.getData('userPreferences')
  check('nested user-agent-override supplies preferences to the user-preferences plugin',
    preferenceData.length === 1 && preferenceData[0].name === 'userPreferences'
      && preferenceData[0].value?.intl?.accept_languages === 'en-US,en',
    JSON.stringify(preferenceData))
}
finally {
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
}

const failed = checks.filter(item => !item.ok)
console.log(`\n${checks.length - failed.length} passed, ${failed.length} failed`)
if (failed.length) {
  console.log('failed:', failed.map(item => item.name).join(' | '))
  process.exitCode = 1
}
