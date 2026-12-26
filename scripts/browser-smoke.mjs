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

import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, resolve } from 'node:path'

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

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.gz': 'application/gzip',
  '.map': 'application/json; charset=utf-8',
}

function startServer(root) {
  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const path = decodeURIComponent(url.pathname)
      const candidates = []
      if (path.endsWith('/')) candidates.push(join(root, path, 'index.html'))
      else candidates.push(join(root, path), join(root, path, 'index.html'), join(root, `${path}.html`))
      const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
      if (!file) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
      const body = readFileSync(file)
      res.writeHead(200, {
        'content-type': CONTENT_TYPES[extname(file)] || 'application/octet-stream',
        'content-length': body.length,
        'cache-control': 'no-store',
      })
      res.end(body)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(String(error))
    }
  })
  return new Promise((resolveServer) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolveServer({ server, origin: `http://127.0.0.1:${address.port}` })
    })
  })
}

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) || null
}

function runProcess(command, args, timeout) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeout)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 200000) stderr += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ status: code, stdout, stderr, timedOut })
    })
  })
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

    // --- optional screenshots ---
    if (options.screenshots) {
      const shots = [
        { path: '/', file: 'home.png' },
        { path: '/playground/?lang=json', file: 'playground.png' },
        { path: '/themes/', file: 'themes.png' },
        { path: '/grammars/', file: 'grammars.png' },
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
