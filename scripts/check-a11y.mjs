#!/usr/bin/env node
// Static accessibility gate over the built site (issue #60).
//
// Checks landmarks/headings/lang, labels on form controls, accessible names on
// buttons, trailing-slash internal links, canonical/social metadata, roving
// tabindex on the theme rail, focus-visible rings, reduced-motion rules, 16px
// mobile inputs, unloaded font claims, and WCAG AA contrast of the site
// palette (light + dark) and token colors.
//
// Usage: node scripts/check-a11y.mjs [--site-dir dist] [--source-dir .]

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

function parseArgs(argv) {
  const options = { siteDir: 'dist', sourceDir: '.' }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--site-dir') options.siteDir = argv[++index]
    else if (arg === '--source-dir') options.sourceDir = argv[++index]
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: check-a11y.mjs [--site-dir dist] [--source-dir .]')
      process.exit(0)
    } else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, out)
    else out.push(full)
  }
  return out
}

function stripTags(html) {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function extractCss(html) {
  const styles = []
  for (const match of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) styles.push(match[1])
  return styles.join('\n')
}

function luminance(hex) {
  const value = String(hex).replace('#', '')
  if (value.length !== 6) return null
  const channels = [0, 2, 4].map((index) => {
    const channel = Number.parseInt(value.slice(index, index + 2), 16) / 255
    return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function contrastRatio(foreground, background) {
  const a = luminance(foreground)
  const b = luminance(background)
  if (a === null || b === null) return null
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

function parsePalette(globalCss) {
  const theme = {}
  const themeBlock = globalCss.match(/@theme\s*\{([\s\S]*?)\n\}/)
  if (themeBlock) {
    for (const match of themeBlock[1].matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
      theme[match[1]] = match[2]
    }
  }
  const light = { ...theme }
  const lightBlock = globalCss.match(/html\.light\s*\{([^}]*)\}/)
  if (lightBlock) {
    for (const match of lightBlock[1].matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) {
      light[match[1]] = match[2]
    }
  }
  const tokens = { dark: {}, light: {} }
  for (const match of globalCss.matchAll(/(?:^|\n)\.tok-([a-z-]+)\s*\{\s*color:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens.dark[match[1]] = match[2]
  }
  for (const match of globalCss.matchAll(/html\.light\s+\.tok-([a-z-]+)\s*\{\s*color:\s*(#[0-9a-fA-F]{6})\s*;/g)) {
    tokens.light[match[1]] = match[2]
  }
  return { dark: theme, light, tokens }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const siteDir = resolve(options.siteDir)
  const sourceDir = resolve(options.sourceDir)
  if (!existsSync(join(siteDir, 'index.html'))) {
    console.error(`check-a11y: built site not found at ${siteDir} (run npm run build)`)
    return 2
  }

  const htmlFiles = walk(siteDir).filter(
    (file) => file.endsWith('.html') && relative(siteDir, file) !== 'demo.html',
  )
  if (htmlFiles.length === 0) {
    check('built site contains HTML pages', false, 'no .html files found')
  }

  const astroCssDir = join(siteDir, '_astro')
  const bundleCss = existsSync(astroCssDir)
    ? readdirSync(astroCssDir)
        .filter((file) => file.endsWith('.css'))
        .map((file) => readFileSync(join(astroCssDir, file), 'utf8'))
        .join('\n')
    : ''
  const inlineCss = htmlFiles.map((file) => extractCss(readFileSync(file, 'utf8'))).join('\n')
  const allCss = `${bundleCss}\n${inlineCss}`

  // --- structural checks per page ---
  const pageProblems = new Map()
  const addProblem = (file, message) => {
    const list = pageProblems.get(file) || []
    list.push(message)
    pageProblems.set(file, list)
  }
  let internalLinksChecked = 0
  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8')
    const rel = relative(siteDir, file)
    const is404 = rel === '404.html'
    if (!/<html[^>]*\blang="en"/.test(html)) addProblem(rel, 'missing <html lang="en">')
    if (!/<meta name="viewport"[^>]*width=device-width/.test(html)) addProblem(rel, 'missing responsive viewport')
    const mainCount = (html.match(/<main\b/g) || []).length
    if (mainCount !== 1) addProblem(rel, `expected 1 <main>, found ${mainCount}`)
    if (!/\bid="main"/.test(html)) addProblem(rel, 'missing #main landmark target')
    if (!/href="#main"/.test(html)) addProblem(rel, 'missing skip link to #main')
    const h1Count = (html.match(/<h1\b/g) || []).length
    if (h1Count !== 1) addProblem(rel, `expected 1 <h1>, found ${h1Count}`)
    if (!/<meta name="description" content="[^"]+"/.test(html)) addProblem(rel, 'missing meta description')

    if (is404) {
      if (!/<meta name="robots" content="noindex"/.test(html)) addProblem(rel, '404 missing noindex')
    } else {
      const canonicalMatch = html.match(/<link rel="canonical" href="([^"]+)"/)
      if (!canonicalMatch) addProblem(rel, 'missing canonical link')
      else {
        const pathname = new URL(canonicalMatch[1]).pathname
        if (!pathname.endsWith('/')) addProblem(rel, `canonical lacks trailing slash: ${pathname}`)
        const expected =
          '/' + (rel === 'index.html' ? '' : rel.replace(/(?:index)?\.html$/, '').replace(/\/?$/, '/'))
        if (expected !== '/' && pathname !== expected) {
          addProblem(rel, `canonical ${pathname} != expected ${expected}`)
        }
        if (expected === '/' && pathname !== '/') addProblem(rel, `canonical ${pathname} != /`)
      }
      if (!/<meta property="og:title" content="[^"]+"/.test(html)) addProblem(rel, 'missing og:title')
      if (!/<meta property="og:image" content="https?:\/\/[^"]+\/og-image\.png"/.test(html)) addProblem(rel, 'missing og:image')
      if (!/<meta name="twitter:card" content="summary_large_image"/.test(html)) addProblem(rel, 'missing twitter:card')
      if (!/<script type="application\/ld\+json"[^>]*>/.test(html)) addProblem(rel, 'missing JSON-LD')
    }

    // Form controls need an accessible name.
    for (const match of html.matchAll(/<input\b([^>]*)>/g)) {
      const attrs = match[1]
      if (/type="hidden"/.test(attrs)) continue
      const idMatch = attrs.match(/\bid="([^"]+)"/)
      const hasLabel =
        /\baria-label(?:ledby)?="[^"]+"/.test(attrs) ||
        (idMatch && new RegExp(`<label[^>]*\\bfor="${idMatch[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(html))
      if (!hasLabel) addProblem(rel, `input without label/aria-label: ${attrs.slice(0, 80)}`)
    }
    // Buttons need visible text or an aria-label/title.
    for (const match of html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)) {
      const attrs = match[1]
      const text = stripTags(match[2])
      if (!text && !/\b(?:aria-label|title)="[^"]+"/.test(attrs)) {
        addProblem(rel, `button without accessible name: ${attrs.slice(0, 80)}`)
      }
    }
    for (const match of html.matchAll(/<img\b([^>]*)>/gi)) {
      if (!/\balt="[^"]*"/.test(match[1])) addProblem(rel, `img without alt: ${match[1].slice(0, 60)}`)
    }

    // Internal links use trailing slashes (avoid redirects / duplicate URLs).
    for (const match of html.matchAll(/\bhref="([^"]+)"/g)) {
      const href = match[1].replace(/&amp;/g, '&')
      if (!href.startsWith('/') || href.startsWith('//')) continue
      const pathPart = href.split(/[?#]/)[0]
      if (pathPart.includes('.')) continue // assets/files (favicon.svg, /data/index.json, ...)
      internalLinksChecked += 1
      if (pathPart !== '/' && !pathPart.endsWith('/')) {
        addProblem(rel, `internal link without trailing slash: ${href}`)
      }
    }
  }
  const pagesWithProblems = [...pageProblems.entries()]
  check(
    `accessibility/SEO structure across ${htmlFiles.length} pages`,
    pagesWithProblems.length === 0,
    pagesWithProblems.length === 0
      ? `0 problems, ${internalLinksChecked} internal links checked`
      : pagesWithProblems
          .slice(0, 12)
          .map(([file, list]) => `${file}: ${list.join('; ')}`)
          .join(' | '),
  )

  // --- CSS gates ---
  check('focus-visible rings defined', /:focus-visible/.test(bundleCss) && /outline:\s*2px/.test(bundleCss))
  check(
    'global reduced-motion rules disable animation/transition/smooth scroll',
    /prefers-reduced-motion:reduce/.test(allCss) &&
      /animation-duration:\.?0?\.01ms|animation-duration:0\.01ms/.test(allCss) &&
      /scroll-behavior:auto/.test(allCss),
  )
  check(
    'mobile inputs are >=16px (no iOS zoom)',
    /640px/.test(allCss) && /font-size:16px/.test(allCss) && /\.pg-combo-input/.test(allCss) && /\.pg-combo-input[^}]*font-size:1rem/.test(allCss),
  )
  check(
    'no unloaded font name claims',
    !/["']?(?:Inter|JetBrains Mono)["']?/.test(bundleCss),
    /"Inter"|"JetBrains Mono"/.test(bundleCss) ? 'font names still present in CSS' : '',
  )
  check(
    'smooth scrolling is opt-in only under no-preference',
    !/class="scroll-smooth"|class="[^"]*\bscroll-smooth\b/.test(htmlFiles.map((f) => readFileSync(f, 'utf8')).join('\n')) &&
      /prefers-reduced-motion:no-preference/.test(allCss),
  )

  // --- theme rail roving tabindex on the playground ---
  const playgroundHtml = existsSync(join(siteDir, 'playground', 'index.html'))
    ? readFileSync(join(siteDir, 'playground', 'index.html'), 'utf8')
    : ''
  const themeButtons = [...playgroundHtml.matchAll(/<button\b[^>]*class="[^"]*\btheme-chip\b[^"]*"[^>]*>/g)].map((m) => m[0])
  const tabbable = themeButtons.filter((tag) => /\btabindex="0"/.test(tag)).length
  const notTabbable = themeButtons.filter((tag) => /\btabindex="-1"/.test(tag)).length
  check(
    'theme rail uses roving tabindex (one tab stop)',
    themeButtons.length >= 70 && tabbable === 1 && notTabbable === themeButtons.length - 1,
    `${themeButtons.length} chips, ${tabbable} tabindex=0, ${notTabbable} tabindex=-1`,
  )
  check(
    'playground declares diagnostics + share/export controls',
    ['pg-diagnostics', 'pg-diagnostics-retry', 'pg-share', 'pg-export', 'pg-copy-html', 'pg-copy-tokens'].every(
      (id) => playgroundHtml.includes(`id="${id}"`),
    ),
  )

  // --- new proof pages: tables, copy buttons, and privacy statement ---
  const readPage = (rel) => (existsSync(join(siteDir, rel)) ? readFileSync(join(siteDir, rel), 'utf8') : null)
  const proofPages = ['benchmarks/index.html', 'case-studies/index.html', 'adoption/index.html']
  const proofProblems = []
  for (const rel of proofPages) {
    const html = readPage(rel)
    if (!html) {
      proofProblems.push(`${rel}: missing`)
      continue
    }
    const tableCount = (html.match(/<table\b/g) || []).length
    const captionCount = (html.match(/<caption\b/g) || []).length
    if (tableCount !== captionCount) proofProblems.push(`${rel}: ${tableCount} tables, ${captionCount} captions`)
    const thTags = html.match(/<th\b[^>]*>/g) || []
    const unscoped = thTags.filter((tag) => !/\bscope="(?:col|row)"/.test(tag)).length
    if (unscoped > 0) proofProblems.push(`${rel}: ${unscoped} <th> without scope`)
  }
  check(
    'new proof pages: every table has a caption and scoped headers',
    proofProblems.length === 0,
    proofProblems.slice(0, 6).join('; '),
  )

  const caseStudiesHtml = readPage('case-studies/index.html') || ''
  const copyButtons = [...caseStudiesHtml.matchAll(/<button\b[^>]*data-copy-code[^>]*>/g)].map((match) => match[0])
  const copyLabeled = copyButtons.filter((tag) => /\baria-label="Copy [^"]+"/.test(tag)).length
  const copyStatus = (caseStudiesHtml.match(/role="status"[^>]*aria-live="polite"/g) || []).length
  check(
    'case studies quickstarts expose labelled copy buttons and live status',
    copyButtons.length > 0 && copyLabeled === copyButtons.length && copyStatus >= copyButtons.length,
    `${copyButtons.length} copy buttons, ${copyLabeled} labelled, ${copyStatus} status regions`,
  )

  const adoptionHtml = readPage('adoption/index.html') || ''
  check(
    'adoption page states the privacy-friendly measurement policy',
    /no analytics scripts/i.test(adoptionHtml) && /no cookies/i.test(adoptionHtml) && /no IP/i.test(adoptionHtml),
  )

  const benchmarksHtml = readPage('benchmarks/index.html') || ''
  check(
    'benchmark hub publishes Dataset and FAQPage JSON-LD',
    /"@type":"Dataset"/.test(benchmarksHtml) && /"@type":"FAQPage"/.test(benchmarksHtml),
  )

  // --- contrast ---
  const globalCssPath = join(sourceDir, 'src', 'styles', 'global.css')
  if (!existsSync(globalCssPath)) {
    check('global palette contrast', false, `missing ${globalCssPath}`)
  } else {
    const { dark, light, tokens } = parsePalette(readFileSync(globalCssPath, 'utf8'))
    const failures = []
    const pairs = []
    for (const [scheme, palette] of [['dark', dark], ['light', light]]) {
      for (const fg of ['mist-100', 'mist-300', 'mist-500', 'beam-cyan', 'beam-violet', 'beam-pink']) {
        pairs.push({ scheme, name: fg, fg: palette[fg], bg: palette['ink-950'] })
      }
    }
    for (const scheme of ['dark', 'light']) {
      const bg = scheme === 'dark' ? dark['ink-950'] : light['ink-950']
      for (const [name, color] of Object.entries(tokens[scheme])) {
        pairs.push({ scheme, name: `tok-${name}`, fg: color, bg })
      }
    }
    let minRatio = Infinity
    for (const pair of pairs) {
      const ratio = contrastRatio(pair.fg, pair.bg)
      if (ratio === null) {
        failures.push(`${pair.scheme} ${pair.name}: unparseable palette color`)
        continue
      }
      if (ratio < 4.5) failures.push(`${pair.scheme} ${pair.name}: ${ratio.toFixed(2)} < 4.5 (${pair.fg} on ${pair.bg})`)
      minRatio = Math.min(minRatio, ratio)
    }
    check(
      'WCAG AA contrast (light + dark site palette and token colors)',
      failures.length === 0 && pairs.length > 0,
      failures.length ? failures.slice(0, 6).join('; ') : `${pairs.length} pairs, min ${minRatio.toFixed(2)}:1`,
    )
  }

  const failed = results.filter((result) => !result.ok)
  for (const result of results) {
    console.log(`  ${result.ok ? 'ok  ' : 'FAIL'}  ${result.name}${result.detail ? ` — ${result.detail}` : ''}`)
  }
  console.log(`\ncheck-a11y: ${results.length - failed.length} passed, ${failed.length} failed`)
  return failed.length === 0 ? 0 : 1
}

try {
  process.exitCode = main()
} catch (error) {
  console.error(`check-a11y: error: ${error.message}`)
  process.exitCode = 1
}
