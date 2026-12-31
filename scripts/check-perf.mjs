#!/usr/bin/env node
// Static performance budget gate over the built site (issue #60).
//
// Guards the catalog/site payload sizes that caused the original audit
// findings: the grammars catalog is paginated (<= PAGE_SIZE cards in SSR HTML),
// the theme catalog and playground stay within budget, and JS/CSS bundles do
// not grow unbounded. Legacy public/playground/{languages,themes} assets are
// reported for visibility only (retained by policy pending owner approval).
//
// Usage: node scripts/check-perf.mjs [--site-dir dist]

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

function parseArgs(argv) {
  const options = { siteDir: 'dist' }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--site-dir') options.siteDir = argv[++index]
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: check-perf.mjs [--site-dir dist]')
      process.exit(0)
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

const KB = 1024
const BUDGETS = {
  'grammars/index.html': 300 * KB,
  'themes/index.html': 450 * KB,
  'playground/index.html': 350 * KB,
  'index.html': 200 * KB,
  'status/index.html': 200 * KB,
  'benchmarks/index.html': 260 * KB,
  'case-studies/index.html': 260 * KB,
  'adoption/index.html': 200 * KB,
  'blog/2026-12-16-introducing-semalume/index.html': 150 * KB,
  maxHtml: 500 * KB,
  totalJs: 200 * KB,
  totalCss: 150 * KB,
}
const GRAMMAR_PAGE_SIZE = 60

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function formatBytes(bytes) {
  return bytes >= KB ? `${(bytes / KB).toFixed(1)} KB` : `${bytes} B`
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const siteDir = resolve(options.siteDir)
  if (!existsSync(join(siteDir, 'index.html'))) {
    console.error(`check-perf: built site not found at ${siteDir} (run npm run build)`)
    return 2
  }
  const results = []
  const check = (name, ok, detail = '') => results.push({ name, ok, detail })

  for (const [relPath, budget] of Object.entries(BUDGETS)) {
    if (relPath === 'maxHtml' || relPath === 'totalJs' || relPath === 'totalCss') continue
    const file = join(siteDir, relPath)
    if (!existsSync(file)) {
      check(`${relPath} exists`, false)
      continue
    }
    const size = statSync(file).size
    check(`${relPath} <= ${formatBytes(budget)}`, size <= budget, formatBytes(size))
  }

  const htmlFiles = walk(siteDir).filter(
    (file) => file.endsWith('.html') && relative(siteDir, file) !== 'demo.html',
  )
  const oversized = htmlFiles
    .map((file) => ({ file: relative(siteDir, file), size: statSync(file).size }))
    .filter((entry) => entry.size > BUDGETS.maxHtml)
  check(`every page <= ${formatBytes(BUDGETS.maxHtml)}`, oversized.length === 0,
    oversized.length ? oversized.map((entry) => `${entry.file}=${formatBytes(entry.size)}`).join(', ') : `${htmlFiles.length} pages`)

  const astroDir = join(siteDir, '_astro')
  const astroFiles = existsSync(astroDir) ? readdirSync(astroDir) : []
  const totalJs = astroFiles.filter((f) => f.endsWith('.js')).reduce((sum, f) => sum + statSync(join(astroDir, f)).size, 0)
  const totalCss = astroFiles.filter((f) => f.endsWith('.css')).reduce((sum, f) => sum + statSync(join(astroDir, f)).size, 0)
  check(`JS bundle <= ${formatBytes(BUDGETS.totalJs)}`, totalJs <= BUDGETS.totalJs, formatBytes(totalJs))
  check(`CSS bundle <= ${formatBytes(BUDGETS.totalCss)}`, totalCss <= BUDGETS.totalCss, formatBytes(totalCss))

  const grammarsHtml = readFileSync(join(siteDir, 'grammars/index.html'), 'utf8')
  const grammarCards = (grammarsHtml.match(/class="grammar-card/g) || []).length
  check(
    `grammars catalog paginated (<= ${GRAMMAR_PAGE_SIZE} SSR cards)`,
    grammarCards > 0 && grammarCards <= GRAMMAR_PAGE_SIZE,
    `${grammarCards} cards, ${formatBytes(statSync(join(siteDir, 'grammars/index.html')).size)}`,
  )
  check('grammars embeds catalog data for client filtering/pagination', grammarsHtml.includes('id="grammar-data"'))

  const themesHtml = readFileSync(join(siteDir, 'themes/index.html'), 'utf8')
  const themeCards = (themesHtml.match(/class="theme-card/g) || []).length
  check('themes renders full registry catalog', themeCards >= 70, `${themeCards} cards`)

  const playgroundHtml = readFileSync(join(siteDir, 'playground/index.html'), 'utf8')
  const themeChips = (playgroundHtml.match(/class="theme-chip/g) || []).length
  check('playground SSR theme rail present', themeChips >= 70, `${themeChips} chips`)
  const languageOptions = (playgroundHtml.match(/class="pg-combo-option/g) || []).length
  check('playground SSR language options present', languageOptions >= 500, `${languageOptions} options`)

  // Legacy assets retained by policy: report size, never fail on their presence.
  let legacyFiles = 0
  let legacyBytes = 0
  for (const dir of ['playground/languages', 'playground/themes']) {
    const full = join(siteDir, dir)
    if (!existsSync(full)) continue
    const files = walk(full)
    legacyFiles += files.length
    legacyBytes += files.reduce((sum, file) => sum + statSync(file).size, 0)
  }

  const failed = results.filter((result) => !result.ok)
  for (const result of results) {
    console.log(`  ${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}${result.detail ? ` — ${result.detail}` : ''}`)
  }
  console.log(
    `  info  legacy public/playground/{languages,themes} assets retained by policy: ${legacyFiles} files, ${formatBytes(legacyBytes)}`,
  )
  console.log(`\ncheck-perf: ${results.length - failed.length} passed, ${failed.length} failed`)
  return failed.length === 0 ? 0 : 1
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`check-perf: error: ${error.message}`)
  process.exitCode = 1
}
