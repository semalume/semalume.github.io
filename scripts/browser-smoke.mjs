#!/usr/bin/env node
// Real-browser smoke test for the built site (issue #60).
//
// Serves `dist/` over localhost and drives headless Chrome to verify that the
// wasm playground actually boots and renders tokens, that diagnostics and
// share links work end-to-end, that /themes previews 78 themes, /grammars is
// paginated, and that SEO metadata is present. No browser automation
// dependency: plain Chrome CLI (--dump-dom / --screenshot).
//
// Usage:
//   node scripts/browser-smoke.mjs [--site-dir dist] [--screenshots DIR]
//                                  [--require-chrome] [--timeout 60000]
//
// A missing Chrome binary is a skip (exit 0) unless --require-chrome is given.
// Screenshots are written to --screenshots DIR (for CI artifacts) and checked
// for non-trivial PNG dimensions.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { findChrome, runProcess, startServer } from './lib/browser-harness.mjs'

function parseArgs(argv) {
  const options = {
    siteDir: 'dist',
    screenshots: null,
    requireChrome: false,
    timeout: 60000,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--site-dir') options.siteDir = argv[++index]
    else if (arg === '--screenshots') options.screenshots = resolve(argv[++index])
    else if (arg === '--require-chrome') options.requireChrome = true
    else if (arg === '--timeout') options.timeout = Number.parseInt(argv[++index], 10)
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: browser-smoke.mjs [--site-dir dist] [--screenshots DIR] [--require-chrome] [--timeout MS]')
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

async function dumpDom(chrome, profileDir, url, timeout) {
  const result = await runProcess(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-extensions',
      `--user-data-dir=${profileDir}`,
      '--virtual-time-budget=20000',
      '--dump-dom',
      url,
    ],
    timeout,
  )
  if (result.status !== 0 || !result.stdout || result.stdout.length < 100) {
    throw new Error(
      `chrome failed for ${url} (status ${result.status}, ${result.stdout.length} bytes): ${result.stderr.slice(0, 800)}`,
    )
  }
  return { dom: result.stdout, stderr: result.stderr }
}

async function screenshot(chrome, profileDir, url, outPath, timeout) {
  mkdirSync(join(outPath, '..'), { recursive: true })
  const result = await runProcess(
    chrome,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--hide-scrollbars',
      '--no-first-run',
      '--disable-extensions',
      `--user-data-dir=${profileDir}`,
      '--window-size=1280,900',
      '--virtual-time-budget=20000',
      `--screenshot=${outPath}`,
      url,
    ],
    timeout,
  )
  if (result.status !== 0) {
    throw new Error(`screenshot failed for ${url}: ${result.stderr.slice(0, 500)}`)
  }
  if (!existsSync(outPath)) throw new Error(`screenshot file missing: ${outPath}`)
  const bytes = readFileSync(outPath)
  if (bytes.length < 5000) throw new Error(`screenshot looks empty: ${outPath} (${bytes.length} bytes)`)
  const pngSignature = bytes.subarray(0, 8).toString('hex')
  if (pngSignature !== '89504e470d0a1a0a') throw new Error(`not a PNG: ${outPath}`)
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (width < 1200 || height < 600) throw new Error(`screenshot too small: ${width}x${height}`)
  return { width, height, bytes: bytes.length }
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function attributeOf(dom, id, attribute) {
  const tagMatch = dom.match(new RegExp(`<[a-zA-Z0-9-]+[^>]*\\bid="${escapeRegExp(id)}"[^>]*>`))
  if (!tagMatch) return null
  const attr = tagMatch[0].match(new RegExp(`\\b${escapeRegExp(attribute)}="([^"]*)"`))
  return attr ? attr[1] : null
}

function hasId(dom, id) {
  return new RegExp(`\\bid="${escapeRegExp(id)}"`).test(dom)
}

function textById(dom, id) {
  const match = dom.match(new RegExp(`\\bid="${escapeRegExp(id)}"[^>]*>([^<]*)<`))
  return match ? match[1] : ''
}

function encodeShareToken(state) {
  return `u${Buffer.from(JSON.stringify(state), 'utf8').toString('base64url')}`
}

function countMatches(dom, pattern) {
  return (dom.match(pattern) || []).length
}

const results = []
function record(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`  ${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const siteDir = resolve(options.siteDir)
  if (!existsSync(join(siteDir, 'index.html'))) {
    console.error(`browser-smoke: built site not found at ${siteDir} (run npm run build)`)
    return 2
  }
  const chrome = findChrome()
  if (!chrome) {
    if (options.requireChrome) {
      console.error('browser-smoke: Chrome not found and --require-chrome was given')
      return 1
    }
    console.log('browser-smoke: Chrome not found; skipping browser checks (install Chrome or set CHROME_PATH)')
    return 0
  }
  console.log(`browser-smoke: ${chrome}`)
  const profileRoot = mkdtempSync(join(tmpdir(), 'semalume-chrome-'))
  const { server, origin } = await startServer(siteDir)
  let exitCode = 0
  try {
    const pages = [
      { path: '/', name: 'home' },
      { path: '/playground/?lang=json', name: 'playground' },
      { path: '/themes/', name: 'themes' },
      { path: '/grammars/', name: 'grammars' },
      { path: '/status/', name: 'status' },
      { path: '/benchmarks/', name: 'benchmarks' },
      { path: '/case-studies/', name: 'case-studies' },
      { path: '/adoption/', name: 'adoption' },
      { path: '/blog/2026-12-16-introducing-semalume/', name: 'blog-post' },
    ]
    const doms = {}
    for (const page of pages) {
      const { dom } = await dumpDom(chrome, join(profileRoot, page.name), `${origin}${page.path}`, options.timeout)
      doms[page.name] = dom
    }

    // --- playground boot ---
    const pg = doms.playground
    record('playground boots to ready', /data-state="ready"/.test(pg))
    record('playground renders wasm tokens', /class="sl-/.test(pg), `${countMatches(pg, /class="sl-/g)} spans`)
    record('playground status reports token stats', /tokens/.test(textById(pg, 'pg-status')), textById(pg, 'pg-status').slice(0, 80))
    const chipCount = countMatches(pg, /class="theme-chip/g)
    record('playground reuses SSR theme chips', chipCount >= 70, `${chipCount} chips`)
    record('theme rail has a filter input', hasId(pg, 'pg-theme-filter'))
    record('diagnostics panel exists', hasId(pg, 'pg-diagnostics'))
    record(
      'playground has share/copy/export controls',
      ['pg-copy-html', 'pg-copy-tokens', 'pg-share', 'pg-export'].every((id) => hasId(pg, id)),
    )
    record('playground has dirty indicator + theme filter', hasId(pg, 'pg-dirty') && hasId(pg, 'pg-theme-empty'))
    const syntaxHref = decodeURIComponent(attributeOf(pg, 'pg-issue-syntax', 'href') || '')
    record(
      'issue CTA prefilled with current language/theme',
      /issues\/new\?title=/.test(syntaxHref) && syntaxHref.includes('lang=json') && syntaxHref.includes('theme=github.dark'),
      syntaxHref.slice(0, 120),
    )
    const themeHref = decodeURIComponent(attributeOf(pg, 'pg-issue-theme', 'href') || '')
    record('theme issue CTA prefilled with current theme', themeHref.includes('theme=github.dark'))

    // --- share link + diagnostics end-to-end ---
    const badSource = '{"a": 1, bad'
    const token = encodeShareToken({ v: 1, lang: 'json', theme: 'github.dark', source: badSource })
    const shareUrl = `${origin}/playground/?lang=json#s=${token}`
    const { dom: shareDom } = await dumpDom(chrome, join(profileRoot, 'share'), shareUrl, options.timeout)
    record('share link restores shared source', shareDom.includes('bad') && /data-dirty="true"/.test(shareDom))
    record(
      'wasm diagnostics rendered',
      /class="pg-diag"/.test(shareDom) && /parse-recovery|recovered/.test(shareDom),
      `${countMatches(shareDom, /class="pg-diag"/g)} diagnostics`,
    )
    const diagnosticsTag = shareDom.match(/<div[^>]*id="pg-diagnostics"[^>]*>/)
    record('diagnostics panel shown (not hidden)', !!diagnosticsTag && !/\bhidden\b/.test(diagnosticsTag[0]))

    // --- themes ---
    const themes = doms.themes
    const themeCards = countMatches(themes, /class="theme-card/g)
    record('themes page renders registry cards', themeCards >= 70, `${themeCards} cards`)
    record('themes deep-link into the playground', /href="\/playground\/\?theme=github\.dark"/.test(themes))
    record('themes show real previews + swatches', /theme-preview/.test(themes))

    // --- grammars pagination ---
    const grammars = doms.grammars
    const grammarCards = countMatches(grammars, /class="grammar-card/g)
    record('grammars catalog is paginated', grammarCards > 0 && grammarCards <= 60, `${grammarCards} cards on page 1`)
    record(
      'grammars pagination + embedded catalog present',
      hasId(grammars, 'grammar-pagination') && hasId(grammars, 'grammar-data') && hasId(grammars, 'grammar-next'),
    )

    // --- status / home / blog metadata ---
    const status = doms.status
    record(
      'status page publishes receipts',
      /all local receipts pass|receipt checks failed/.test(status) && /published_bundles_locked/.test(status),
    )
    const home = doms.home
    record(
      'home has JSON-LD + social metadata',
      /application\/ld\+json/.test(home) && /name="twitter:card"/.test(home) && /property="og:image"/.test(home),
    )
    record('home renders live token spans', /greeting\.rb/.test(home))
    const blog = doms['blog-post']
    record(
      'blog post has article metadata',
      /property="og:type" content="article"/.test(blog) &&
        /property="article:published_time"/.test(blog) &&
        /application\/ld\+json/.test(blog),
    )

    // --- benchmark hub, case studies, adoption ---
    const benchmarks = doms.benchmarks
    record(
      'benchmark hub publishes provenance + downloadable receipts',
      hasId(benchmarks, 'benchmark-provenance') &&
        hasId(benchmarks, 'benchmark-downloads') &&
        /href="\/receipts\/benchmark-competitive\.json"/.test(benchmarks) &&
        /href="\/receipts\/index\.json"/.test(benchmarks),
    )
    record(
      'benchmark hub publishes measured agent workloads',
      hasId(benchmarks, 'benchmark-agent') &&
        /Agent queries and budgeted context vs a grep-style baseline/.test(benchmarks) &&
        /Agent workloads/.test(benchmarks),
    )
    record(
      'benchmark hub carries Dataset + FAQPage JSON-LD',
      /"@type":"Dataset"/.test(benchmarks) && /"@type":"FAQPage"/.test(benchmarks),
    )
    const cases = doms['case-studies']
    const copyButtons = countMatches(cases, /<button\b[^>]*\bdata-copy-code\b/g)
    const caseStories = countMatches(cases, /class="case-study\b/g)
    record(
      'case studies render stories + copyable quickstarts',
      caseStories >= 2 && copyButtons >= 4,
      `${caseStories} stories, ${copyButtons} copy buttons`,
    )
    record(
      'case studies carry CollectionPage + ItemList JSON-LD',
      /"@type":"CollectionPage"/.test(cases) && /"@type":"ItemList"/.test(cases) && /"@type":"TechArticle"/.test(cases),
    )
    const adoption = doms.adoption
    record(
      'adoption panel publishes registry counts + privacy statement',
      hasId(adoption, 'adoption-panel') &&
        /npm/.test(adoption) &&
        /PyPI/.test(adoption) &&
        /RubyGems/.test(adoption) &&
        /crates\.io/.test(adoption) &&
        /no analytics scripts/i.test(adoption),
    )
    record(
      'adoption page links the snapshot receipt + Dataset JSON-LD',
      /href="\/receipts\/adoption-metrics\.json"/.test(adoption) && /"@type":"Dataset"/.test(adoption),
    )

    // --- optional screenshots ---
    if (options.screenshots) {
      const shots = [
        { path: '/', file: 'home.png' },
        { path: '/playground/?lang=json', file: 'playground.png' },
        { path: '/themes/', file: 'themes.png' },
        { path: '/grammars/', file: 'grammars.png' },
        { path: '/benchmarks/', file: 'benchmarks.png' },
        { path: '/case-studies/', file: 'case-studies.png' },
        { path: '/adoption/', file: 'adoption.png' },
      ]
      for (const shot of shots) {
        const info = await screenshot(
          chrome,
          join(profileRoot, `shot-${shot.file}`),
          `${origin}${shot.path}`,
          join(options.screenshots, shot.file),
          options.timeout,
        )
        record(`screenshot ${shot.file}`, true, `${info.width}x${info.height}, ${info.bytes} bytes`)
      }
    }

    // --- console error scan on the playground ---
    const consoleRun = await runProcess(
      chrome,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--hide-scrollbars',
        '--no-first-run',
        '--enable-logging=stderr',
        '--v=0',
        `--user-data-dir=${join(profileRoot, 'console')}`,
        '--virtual-time-budget=20000',
        '--dump-dom',
        `${origin}/playground/?lang=json`,
      ],
      options.timeout,
    )
    const severe = (consoleRun.stderr || '')
      .split('\n')
      .filter((line) => /Uncaught|An uncaught exception|ERROR:.*CONSOLE/.test(line))
    record('playground logs no uncaught console errors', severe.length === 0, severe.slice(0, 2).join(' | ').slice(0, 200))

    if (results.some((result) => !result.ok)) exitCode = 1
  } catch (error) {
    console.error(`browser-smoke: ${error.message}`)
    exitCode = 1
  } finally {
    server.close()
    rmSync(profileRoot, { recursive: true, force: true })
  }
  const failed = results.filter((result) => !result.ok).length
  console.log(`\nbrowser-smoke: ${results.length - failed} passed, ${failed} failed`)
  return exitCode
}

main()
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`browser-smoke: ${error.message}`)
    process.exitCode = 1
  })
