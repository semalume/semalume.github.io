#!/usr/bin/env node
// Blocking accessibility, performance, and wasm budgets for the site (issue #84).
//
// Drives the built site in headless Chrome over the DevTools protocol (no
// browser automation dependency, only axe-core) and gates:
//
//   payload   wasm + playground boot payload sizes (raw/gzip/brotli)
//   a11y      axe-core WCAG 2.x A/AA in light + dark modes, desktop + mobile,
//             plus keyboard/focus walk (incl. editor Tab escape), reduced
//             motion, mobile input font size, and color-scheme emulation
//   perf      Lighthouse-mobile-equivalent LCP / CLS / TBT budgets for the
//             homepage, playground, grammars, and themes pages
//   startup   wasm compile/instantiate + first-highlight latency (4x CPU),
//             warm runtime init + first-token tokenize, and browser memory
//
// Writes machine-readable receipts (JSON + Markdown) and fails CI on
// regressions. Budgets live in site-budgets.json at the repository root.
//
// Usage:
//   node scripts/check-browser-budgets.mjs [--site-dir dist]
//        [--budgets site-budgets.json] [--receipts DIR] [--screenshots DIR]
//        [--require-chrome] [--only payload,a11y,perf,startup] [--runs N]
//        [--timeout MS]
//
// A missing Chrome binary skips the browser phases (exit 0) unless
// --require-chrome is given, matching scripts/browser-smoke.mjs.

import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliCompressSync, constants as zlibConstants, gzipSync } from 'node:zlib'
import {
  connectCdp,
  createBrowserContext,
  disposeBrowserContext,
  findChrome,
  launchChrome,
  openBrowserPage,
  sleep,
  startServer,
  waitFor,
} from './lib/browser-harness.mjs'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(SCRIPT_DIR, '..')
const PHASES = ['payload', 'a11y', 'perf', 'startup']
const PERF_PROBE = readFileSync(join(SCRIPT_DIR, 'lib', 'inpage', 'perf-probe.js'), 'utf8')
const A11Y_PROBE = readFileSync(join(SCRIPT_DIR, 'lib', 'inpage', 'a11y-probe.js'), 'utf8')

function parseArgs(argv) {
  const options = {
    siteDir: 'dist',
    budgets: 'site-budgets.json',
    receipts: '.artifacts/budgets',
    screenshots: null,
    requireChrome: false,
    only: [...PHASES],
    runs: null,
    timeout: 90000,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--site-dir') options.siteDir = argv[++index]
    else if (arg === '--budgets') options.budgets = argv[++index]
    else if (arg === '--receipts') options.receipts = resolve(argv[++index])
    else if (arg === '--screenshots') options.screenshots = resolve(argv[++index])
    else if (arg === '--require-chrome') options.requireChrome = true
    else if (arg === '--only') {
      const requested = argv[++index].split(',').map((value) => value.trim()).filter(Boolean)
      const unknown = requested.filter((phase) => !PHASES.includes(phase))
      if (unknown.length) throw new Error(`unknown phase(s): ${unknown.join(', ')} (known: ${PHASES.join(', ')})`)
      options.only = requested
    } else if (arg === '--runs') options.runs = Number.parseInt(argv[++index], 10)
    else if (arg === '--timeout') options.timeout = Number.parseInt(argv[++index], 10)
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: check-browser-budgets.mjs [--site-dir dist] [--budgets site-budgets.json] [--receipts DIR] ' +
          '[--screenshots DIR] [--require-chrome] [--only payload,a11y,perf,startup] [--runs N] [--timeout MS]',
      )
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

const KB = 1024

function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  if (bytes >= KB) return `${(bytes / KB).toFixed(1)} KB`
  return `${bytes} B`
}

function formatMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return '—'
  return ms >= 100 ? `${Math.round(ms)} ms` : `${ms.toFixed(1)} ms`
}

function median(values) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value)).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function round(value, digits = 2) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(digits)) : null
}

function readBudgetFile(path) {
  const budgets = JSON.parse(readFileSync(path, 'utf8'))
  if (budgets.kind !== 'semalume.site-budgets') {
    throw new Error(`${path}: expected kind semalume.site-budgets, got ${JSON.stringify(budgets.kind)}`)
  }
  return budgets
}

// ---------------------------------------------------------------------------
// Checks + receipt
// ---------------------------------------------------------------------------

const checks = []
const startedAt = Date.now()
const elapsedSeconds = () => ((Date.now() - startedAt) / 1000).toFixed(1)
function progress(scope, message) {
  console.log(`check-browser-budgets: [${scope} +${elapsedSeconds()}s] ${message}`)
}

function recordCheck({ id, category, label, ok, actual, budget, unit = '', detail = '' }) {
  checks.push({ id, category, label: label || id, ok: Boolean(ok), actual, budget, unit, detail })
  return Boolean(ok)
}

function checkMax({ id, category, label, actual, budget, unit = '', detail = '' }) {
  const ok = typeof actual === 'number' && Number.isFinite(actual) && actual <= budget
  return recordCheck({ id, category, label, ok, actual, budget, unit, detail })
}

function checkEqual({ id, category, label, actual, expected, detail = '' }) {
  return recordCheck({ id, category, label, ok: actual === expected, actual, budget: expected, detail })
}

// ---------------------------------------------------------------------------
// Payload phase (deterministic, no browser)
// ---------------------------------------------------------------------------

function measurePayload(siteDir, budgets, wasmReport) {
  const payloadBudget = budgets.wasm?.payload || {}
  const measureFile = (relPath) => {
    const file = join(siteDir, relPath)
    if (!existsSync(file)) return null
    const body = readFileSync(file)
    return {
      path: relPath,
      raw_bytes: body.length,
      gzip_bytes: gzipSync(body, { level: 9 }).length,
      // Brotli quality 5 keeps the receipt fast (q11 takes tens of seconds on
      // the 5 MB wasm binary); gzip is the gated encoding, brotli informational.
      brotli_bytes: brotliCompressSync(body, {
        params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 5 },
      }).length,
      sha256: `sha256:${createHash('sha256').update(body).digest('hex')}`,
    }
  }
  const wasm = measureFile('playground/wasm/semalume_ts_bg.wasm')
  const glue = measureFile('playground/wasm/semalume_ts.js')
  const index = measureFile('data/index.json')
  const boot = ['playground/register.json', 'playground/meta.json', 'playground/samples.json', 'playground/vocabulary.json']
    .map(measureFile)
    .filter(Boolean)
  const missing = []
  if (!wasm) missing.push('playground/wasm/semalume_ts_bg.wasm')
  if (!glue) missing.push('playground/wasm/semalume_ts.js')
  if (!index) missing.push('data/index.json')
  wasmReport.payload = {
    wasm_bytes: wasm?.raw_bytes ?? null,
    wasm_gzip_bytes: wasm?.gzip_bytes ?? null,
    wasm_brotli_bytes: wasm?.brotli_bytes ?? null,
    wasm_sha256: wasm?.sha256 ?? null,
    glue_bytes: glue?.raw_bytes ?? null,
    glue_gzip_bytes: glue?.gzip_bytes ?? null,
    glue_brotli_bytes: glue?.brotli_bytes ?? null,
    index_json_bytes: index?.raw_bytes ?? null,
    index_json_gzip_bytes: index?.gzip_bytes ?? null,
    index_json_brotli_bytes: index?.brotli_bytes ?? null,
    boot_assets: boot.map((entry) => ({
      path: entry.path,
      raw_bytes: entry.raw_bytes,
      gzip_bytes: entry.gzip_bytes,
    })),
  }
  recordCheck({
    id: 'payload:wasm_files_present',
    category: 'wasm_payload',
    label: 'wasm binary, glue, and registry index exist in dist/',
    ok: missing.length === 0,
    actual: missing.length === 0 ? 'present' : `missing ${missing.join(', ')}`,
    budget: 'present',
  })
  if (wasm) {
    checkMax({
      id: 'payload:wasm_raw_bytes',
      category: 'wasm_payload',
      label: 'wasm binary raw payload',
      actual: wasm.raw_bytes,
      budget: payloadBudget.wasm_raw_bytes,
      unit: 'bytes',
      detail: formatBytes(wasm.raw_bytes),
    })
    checkMax({
      id: 'payload:wasm_gzip_bytes',
      category: 'wasm_payload',
      label: 'wasm binary gzip payload',
      actual: wasm.gzip_bytes,
      budget: payloadBudget.wasm_gzip_bytes,
      unit: 'bytes',
      detail: `${formatBytes(wasm.gzip_bytes)} (brotli ${formatBytes(wasm.brotli_bytes)}, informational)`,
    })
  }
  if (glue) {
    checkMax({
      id: 'payload:wasm_glue_gzip_bytes',
      category: 'wasm_payload',
      label: 'wasm JS glue gzip payload',
      actual: glue.gzip_bytes,
      budget: payloadBudget.wasm_glue_gzip_bytes,
      unit: 'bytes',
      detail: formatBytes(glue.gzip_bytes),
    })
  }
  if (index) {
    checkMax({
      id: 'payload:index_json_gzip_bytes',
      category: 'wasm_payload',
      label: 'registry index.json gzip payload',
      actual: index.gzip_bytes,
      budget: payloadBudget.index_json_gzip_bytes,
      unit: 'bytes',
      detail: formatBytes(index.gzip_bytes),
    })
  }
}

// ---------------------------------------------------------------------------
// Browser helpers
// ---------------------------------------------------------------------------

function createEvaluator(page) {
  return async function evaluate(expression, { awaitPromise = false, timeout = 120000 } = {}) {
    const result = await page.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true }, timeout)
    if (result.exceptionDetails) {
      const description = result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'evaluation failed'
      throw new Error(description.split('\n')[0])
    }
    return result.result?.value
  }
}

async function evaluateJson(page, expression, options) {
  const value = await createEvaluator(page)(expression, options)
  return typeof value === 'string' ? JSON.parse(value) : value
}

const SNAPSHOT_EXPRESSION = `JSON.stringify((() => {
  const probe = window.__semalumeBudgetProbe || null;
  const nav = performance.getEntriesByType('navigation')[0] || null;
  const resources = performance.getEntriesByType('resource').map((entry) => ({
    name: entry.name,
    initiatorType: entry.initiatorType,
    startTime: entry.startTime,
    responseEnd: entry.responseEnd,
    duration: entry.duration,
    transferSize: entry.transferSize,
    encodedBodySize: entry.encodedBodySize,
    decodedBodySize: entry.decodedBodySize,
  }));
  const memory = performance.memory ? {
    usedJSHeapSize: performance.memory.usedJSHeapSize,
    totalJSHeapSize: performance.memory.totalJSHeapSize,
  } : null;
  const navigation = nav ? {
    ttfbMs: nav.responseStart,
    domContentLoadedMs: nav.domContentLoadedEventEnd,
    loadMs: nav.loadEventEnd,
    transferSize: nav.transferSize,
    encodedBodySize: nav.encodedBodySize,
  } : null;
  const wasmMemoryNow = probe && probe.wasm && typeof probe.wasm.currentMemoryBytes === 'function'
    ? probe.wasm.currentMemoryBytes()
    : null;
  return { probe, navigation, resources, memory, wasmMemoryNow };
})())`

function summarizePerfRun(raw, path) {
  const probe = raw.probe || {}
  const longtasks = Array.isArray(probe.longtasks) ? probe.longtasks : []
  const fcpMs = probe.paints?.['first-contentful-paint'] ?? null
  const tbtMs = longtasks
    .filter((task) => fcpMs === null || task.start >= fcpMs)
    .reduce((sum, task) => sum + Math.max(0, task.duration - 50), 0)
  const resources = raw.resources || []
  const sumTransfer = (predicate) =>
    resources.filter(predicate).reduce((sum, entry) => sum + (entry.transferSize || 0), 0)
  const wasmResource = resources.find((entry) => /\/semalume_ts_bg\.wasm(?:\?|$)/.test(entry.name))
  const wasmCall = (probe.wasm?.calls || []).find((call) => call.endMs !== null) || null
  const metrics = {
    lcp_ms: round(probe.lcpMs),
    cls: round(probe.cls, 4),
    tbt_ms: round(tbtMs),
    fcp_ms: round(fcpMs),
    ttfb_ms: round(raw.navigation?.ttfbMs),
    load_ms: round(raw.navigation?.loadMs),
    longtasks: longtasks.length,
    transfer_bytes: (raw.navigation?.transferSize || 0) + sumTransfer(() => true),
    js_bytes: sumTransfer((entry) => /\.js(?:\?|$)/.test(entry.name)),
    css_bytes: sumTransfer((entry) => /\.css(?:\?|$)/.test(entry.name)),
    wasm_transfer_bytes: wasmResource ? wasmResource.transferSize : null,
    wasm_fetch_ms: wasmResource ? round(wasmResource.duration) : null,
    wasm_instantiate_ms: wasmCall ? round(wasmCall.endMs - wasmCall.startMs) : null,
    wasm_memory_bytes: probe.wasm?.memoryBytes ?? null,
    wasm_memory_after_boot_bytes: raw.wasmMemoryNow ?? null,
    js_heap_used_bytes: raw.memory?.usedJSHeapSize ?? null,
    js_heap_total_bytes: raw.memory?.totalJSHeapSize ?? null,
  }
  if (path.startsWith('/playground')) {
    metrics.first_highlight_ms = round(probe.playground?.firstHighlightMs)
    metrics.playground_status = probe.playground?.status ?? null
    metrics.playground_error = probe.playground?.error ?? null
  }
  return metrics
}

async function navigateAndMeasure(cdp, origin, path, { profile, timeout, settleMs, scheme = 'dark' }) {
  const contextId = await createBrowserContext(cdp)
  const page = await openBrowserPage(cdp, { browserContextId: contextId })
  try {
    await page.send('Page.enable')
    await page.send('Runtime.enable')
    await page.send('Network.enable')
    await page.send('Performance.enable')
    await page.send('HeapProfiler.enable')
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: PERF_PROBE })
    const viewport = profile.viewport
    await page.send('Emulation.setDeviceMetricsOverride', {
      width: viewport.width,
      height: viewport.height,
      deviceScaleFactor: viewport.device_scale_factor,
      mobile: Boolean(viewport.mobile),
    })
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] })
    if (profile.cpu_throttle) {
      await page.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu_throttle })
    }
    if (profile.network) {
      await page.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: profile.network.latency_ms,
        downloadThroughput: Math.round((profile.network.download_mbps * 1024 * 1024) / 8),
        uploadThroughput: Math.round((profile.network.upload_mbps * 1024 * 1024) / 8),
        connectionType: 'cellular4g',
      })
    }
    const loaded = page.waitForEvent('Page.loadEventFired', { timeout })
    await page.send('Page.navigate', { url: `${origin}${path}` })
    await loaded
    if (path.startsWith('/playground')) {
      await waitFor(
        async () => {
          const state = await evaluateJson(page, 'JSON.stringify(window.__semalumeBudgetProbe?.playground || {})')
          if (state.error) throw new Error(`playground boot failed: ${state.error}`)
          return state.firstHighlightMs !== null
        },
        { timeout, interval: 100, label: `playground first highlight on ${path}` },
      )
    }
    await sleep(settleMs)
    await page.send('HeapProfiler.collectGarbage')
    await sleep(200)
    const raw = await evaluateJson(page, SNAPSHOT_EXPRESSION)
    return summarizePerfRun(raw, path)
  } finally {
    await page.close()
    await disposeBrowserContext(cdp, contextId)
  }
}

// ---------------------------------------------------------------------------
// Accessibility phase: axe-core + keyboard/focus + reduced motion + mobile inputs
// ---------------------------------------------------------------------------

async function runAxe(page, options, context = null) {
  const runOnly = options.ruleValues
    ? { type: 'rule', values: options.ruleValues }
    : { type: 'tag', values: options.axe_tags }
  const contextExpression = context ? JSON.stringify(context) : 'document'
  const expression = `axe.run(${contextExpression}, { runOnly: ${JSON.stringify(runOnly)}, resultTypes: ['violations'] })
    .then((results) => JSON.stringify(results.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      help: violation.help,
      helpUrl: violation.helpUrl,
      tags: violation.tags,
      nodes: violation.nodes.length,
      targets: violation.nodes.map((node) => node.target.join(' ')),
      samples: violation.nodes.slice(0, 8).map((node) => ({
        target: node.target.join(' '),
        html: String(node.html).slice(0, 200),
        summary: String(node.failureSummary || '').slice(0, 240),
      })),
    }))))`
  const value = await createEvaluator(page)(expression, { awaitPromise: true, timeout: 120000 })
  return JSON.parse(value)
}

async function pressKey(page, key, code, keyCode) {
  await page.send('Input.dispatchKeyEvent', {
    type: 'rawKeyDown',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  })
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  })
  await sleep(25)
}

async function keyboardWalk(page, { steps, minStops, requireVisibleFocus }) {
  const stops = []
  const traps = []
  const missingIndicators = []
  let escapeExits = 0
  let current = null
  for (let step = 0; step < steps; step += 1) {
    await pressKey(page, 'Tab', 'Tab', 9)
    let active = await evaluateJson(page, 'JSON.stringify(window.__semalumeA11y.activeElement())')
    if (active.isBody) break
    if (current && active.key === current.key) {
      if (active.tag === 'textarea') {
        // A code editor may capture Tab for indentation only if Escape releases
        // it (WCAG 2.1.2 no keyboard trap).
        await pressKey(page, 'Escape', 'Escape', 27)
        await pressKey(page, 'Tab', 'Tab', 9)
        const released = await evaluateJson(page, 'JSON.stringify(window.__semalumeA11y.activeElement())')
        if (!released.isBody && released.key !== active.key) {
          escapeExits += 1
          active = released
        } else {
          traps.push(`Tab in ${active.description} does not move focus and Escape+Tab does not release it`)
          break
        }
      } else {
        traps.push(`Tab does not advance focus from ${active.description}`)
        break
      }
    }
    current = active
    stops.push({
      step: step + 1,
      element: active.description,
      key: active.key,
      focus_visible: active.focus ? active.focus.visible : null,
      outline: active.focus ? active.focus.outline : null,
    })
    if (requireVisibleFocus && (!active.focus || !active.focus.visible)) missingIndicators.push(active.description)
    if (new Set(stops.map((stop) => stop.key)).size >= steps) break
  }
  const distinct = new Set(stops.map((stop) => stop.key))
  return {
    ok: distinct.size >= minStops && traps.length === 0 && missingIndicators.length === 0,
    distinct_stops: distinct.size,
    min_focus_stops: minStops,
    escape_exits: escapeExits,
    traps,
    missing_focus_indicators: missingIndicators,
    stops,
  }
}

function validatePng(buffer, minWidth, minHeight) {
  if (buffer.length < 5000) return { ok: false, detail: `screenshot too small (${buffer.length} bytes)` }
  if (buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return { ok: false, detail: 'not a PNG' }
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (width < minWidth || height < minHeight) {
    return { ok: false, detail: `screenshot ${width}x${height} below ${minWidth}x${minHeight}` }
  }
  return { ok: true, detail: `${width}x${height}, ${buffer.length} bytes` }
}

async function runA11yAudit(cdp, origin, budgets, options, a11yReport, progress = () => {}) {
  const axePath = createRequire(resolve(REPO_ROOT, 'package.json')).resolve('axe-core/axe.min.js')
  const axeSource = readFileSync(axePath, 'utf8')
  const a11y = budgets.a11y
  const pages = budgets.pages.filter((page) => !a11y.pages || a11y.pages.includes(page.id))
  const viewports = a11y.viewports
  const keyboard = a11y.keyboard
  const reducedMotionBudget = a11y.reduced_motion
  const mobileInputBudget = a11y.mobile_inputs
  const overrideFor = (pageId) => (a11y.page_overrides && a11y.page_overrides[pageId]) || {}

  for (const page of pages) {
    const pageReport = (a11yReport.pages[page.id] ||= { axe: {}, keyboard: {}, reduced_motion: {}, mobile_inputs: {}, scheme: {} })
    const override = overrideFor(page.id)
    const excludeSelectors = override.axe_exclude || []
    for (const scheme of a11y.schemes) {
      pageReport.axe[scheme] = {}
      pageReport.mobile_inputs[scheme] = {}
      pageReport.scheme[scheme] = {}
      for (const [viewportName, viewport] of Object.entries(viewports)) {
        const contextId = await createBrowserContext(cdp)
        const browserPage = await openBrowserPage(cdp, { browserContextId: contextId })
        try {
          await browserPage.send('Page.enable')
          await browserPage.send('Runtime.enable')
          await browserPage.send('Page.addScriptToEvaluateOnNewDocument', { source: A11Y_PROBE })
          await browserPage.send('Page.addScriptToEvaluateOnNewDocument', { source: axeSource })
          await browserPage.send('Emulation.setDeviceMetricsOverride', {
            width: viewport.width,
            height: viewport.height,
            deviceScaleFactor: viewport.device_scale_factor,
            mobile: Boolean(viewport.mobile),
          })
          await browserPage.send('Emulation.setEmulatedMedia', {
            features: [{ name: 'prefers-color-scheme', value: scheme }],
          })
          const loaded = browserPage.waitForEvent('Page.loadEventFired', { timeout: options.timeout })
          await browserPage.send('Page.navigate', { url: `${origin}${page.path}` })
          await loaded
          if (page.path.startsWith('/playground')) {
            await waitFor(
              async () => {
                const status = await evaluateJson(
                  browserPage,
                  'JSON.stringify({ state: document.getElementById("pg-bench")?.dataset.state || null, text: document.getElementById("pg-status")?.textContent || "" })',
                )
                if (status.state === 'error') throw new Error(`playground boot failed: ${status.text}`)
                return /^\d[\d,]* tokens\b/.test(status.text)
              },
              { timeout: options.timeout, interval: 100, label: `playground tokens on ${page.path}` },
            )
          }
          await sleep(400)

          const theme = await evaluateJson(browserPage, `JSON.stringify(window.__semalumeA11y.themeState(${JSON.stringify(scheme)}))`)
          pageReport.scheme[scheme][viewportName] = theme
          checkEqual({
            id: `a11y:theme:${page.id}:${scheme}:${viewportName}`,
            category: 'a11y',
            label: `color scheme emulated (${page.id} ${scheme} ${viewportName})`,
            actual: theme.matches ? scheme : `${theme.hasLightClass ? 'light' : 'dark'}/${theme.mediaLight ? 'light' : 'dark'}`,
            expected: scheme,
          })

          if (options.screenshots) {
            mkdirSync(options.screenshots, { recursive: true })
            const shot = await browserPage.send('Page.captureScreenshot', { format: 'png' })
            const buffer = Buffer.from(shot.data, 'base64')
            const file = join(options.screenshots, `${page.id}-${viewportName}-${scheme}.png`)
            writeFileSync(file, buffer)
            const validation = validatePng(buffer, viewport.width, viewport.height)
            recordCheck({
              id: `a11y:screenshot:${page.id}:${scheme}:${viewportName}`,
              category: 'a11y',
              label: `screenshot ${relative(options.screenshots, file)}`,
              ok: validation.ok,
              actual: validation.detail,
              budget: `${viewport.width}x${viewport.height}+ PNG`,
            })
          }

          const axeContext = excludeSelectors.length ? { exclude: [excludeSelectors] } : null
          const violations = await runAxe(browserPage, a11y, axeContext)
          const violationCount = violations.reduce((sum, violation) => sum + violation.nodes, 0)
          pageReport.axe[scheme][viewportName] = { rule_count: violations.length, node_count: violationCount, violations }
          const maxViolations = override.max_axe_violations ?? a11y.max_axe_violations ?? 0
          checkMax({
            id: `a11y:axe:${page.id}:${scheme}:${viewportName}`,
            category: 'a11y',
            label: `axe WCAG AA (${page.id} ${scheme} ${viewportName})`,
            actual: violationCount,
            budget: maxViolations,
            unit: 'violations',
            detail:
              violationCount === 0
                ? `${a11y.axe_tags.join(', ')}${excludeSelectors.length ? `; excludes ${excludeSelectors.join(', ')}` : ''}`
                : violations
                    .map((violation) => `${violation.id}×${violation.nodes} (${violation.impact})`)
                    .join('; '),
          })

          if (override.theme_preview_contrast) {
            const previewViolations = await runAxe(
              browserPage,
              { ...a11y, ruleValues: ['color-contrast'] },
              { include: [override.theme_preview_contrast.selector || '.theme-preview'] },
            )
            const targets = previewViolations.flatMap((violation) => violation.targets || [])
            const themes = await evaluateJson(
              browserPage,
              `JSON.stringify((() => {
                const ids = new Set();
                for (const target of ${JSON.stringify(targets)}) {
                  try {
                    const element = document.querySelector(target);
                    const card = element && element.closest('.theme-card');
                    const search = (card && card.getAttribute('data-search')) || '';
                    const id = search.split(' ')[0];
                    if (id) ids.add(id);
                    else if (element) ids.add(target);
                  } catch {
                    ids.add(target);
                  }
                }
                return [...ids].sort();
              })())`,
            )
            const lowContrast = themes.length
            pageReport.theme_preview_contrast ||= {}
            pageReport.theme_preview_contrast[scheme] ||= {}
            pageReport.theme_preview_contrast[scheme][viewportName] = {
              low_contrast_themes: lowContrast,
              nodes: previewViolations.reduce((sum, violation) => sum + violation.nodes, 0),
              themes,
            }
            checkMax({
              id: `a11y:theme-preview-contrast:${page.id}:${scheme}:${viewportName}`,
              category: 'a11y',
              label: `theme previews with a below-AA token color (${page.id} ${scheme} ${viewportName}, ratchet)`,
              actual: lowContrast,
              budget: override.theme_preview_contrast.max_low_contrast_themes,
              unit: 'themes',
              detail: `${lowContrast} of the registry theme previews contain at least one token color below 4.5:1 against their own background`,
            })
          }

          if (viewport.mobile) {
            const inputs = await evaluateJson(
              browserPage,
              `JSON.stringify(window.__semalumeA11y.mobileInputs(${mobileInputBudget.min_font_size_px}))`,
            )
            pageReport.mobile_inputs[scheme][viewportName] = inputs
            checkMax({
              id: `a11y:mobile-inputs:${page.id}:${scheme}:${viewportName}`,
              category: 'a11y',
              label: `mobile input font size >= ${mobileInputBudget.min_font_size_px}px (${page.id} ${scheme})`,
              actual: inputs.violations.length,
              budget: 0,
              unit: 'controls',
              detail: `${inputs.controlsChecked} controls checked${
                inputs.violations.length ? `; ${inputs.violations.map((entry) => `${entry.element}=${entry.fontSizePx}px`).join(', ')}` : ''
              }`,
            })
          }

          progress('a11y', `${page.id} ${scheme} ${viewportName}: axe ${violationCount} violation(s)`)
          if (!viewport.mobile && viewportName === 'desktop') {
            // Reduced motion: emulate the user preference on the live page.
            await browserPage.send('Emulation.setEmulatedMedia', {
              features: [
                { name: 'prefers-color-scheme', value: scheme },
                { name: 'prefers-reduced-motion', value: 'reduce' },
              ],
            })
            await sleep(100)
            const reduced = await evaluateJson(
              browserPage,
              `JSON.stringify(window.__semalumeA11y.reducedMotion(${reducedMotionBudget.max_duration_ms}))`,
            )
            pageReport.reduced_motion[scheme] = reduced
            checkMax({
              id: `a11y:reduced-motion:${page.id}:${scheme}`,
              category: 'a11y',
              label: `reduced motion respected (${page.id} ${scheme})`,
              actual: reduced.reduced ? reduced.violations.length : 1,
              budget: 0,
              unit: 'violations',
              detail: `${reduced.elementsChecked} elements; scroll-behavior=${reduced.scrollBehavior}${
                reduced.violations.length
                  ? `; ${reduced.violations.map((entry) => `${entry.element} ${entry.property}=${entry.value}`).join(', ')}`
                  : ''
              }`,
            })
            await browserPage.send('Emulation.setEmulatedMedia', {
              features: [{ name: 'prefers-color-scheme', value: scheme }],
            })

            await browserPage.send('Page.bringToFront')
            const walk = await keyboardWalk(browserPage, {
              steps: keyboard.tab_steps,
              minStops: keyboard.min_focus_stops,
              requireVisibleFocus: keyboard.require_visible_focus_indicator !== false,
            })
            pageReport.keyboard[scheme] = walk
            recordCheck({
              id: `a11y:keyboard:${page.id}:${scheme}`,
              category: 'a11y',
              label: `keyboard focus walk (${page.id} ${scheme})`,
              ok: walk.ok,
              actual: walk.distinct_stops,
              budget: `>= ${walk.min_focus_stops} stops, no traps`,
              unit: 'stops',
              detail:
                (walk.traps.length ? `traps: ${walk.traps.join('; ')}; ` : '') +
                (walk.missing_focus_indicators.length
                  ? `missing focus indicators: ${walk.missing_focus_indicators.join(', ')}; `
                  : '') +
                `${walk.escape_exits} editor Escape+Tab exit(s)`,
            })
          }
        } finally {
          await browserPage.close()
          await disposeBrowserContext(cdp, contextId)
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Perf phase: Lighthouse-mobile-equivalent lab budget metrics
// ---------------------------------------------------------------------------

async function runPerfAudit(cdp, origin, budgets, options, report, progress = () => {}) {
  const perf = budgets.perf
  const pages = budgets.pages.filter((page) => !perf.pages || Object.prototype.hasOwnProperty.call(perf.pages, page.id))
  // Warm the browser (first navigation in a fresh profile pays cold-start costs).
  await navigateAndMeasure(cdp, origin, '/', {
    profile: { ...perf.profile, network: null },
    timeout: options.timeout,
    settleMs: 200,
  })

  for (const page of pages) {
    const pageBudget = perf.pages[page.id] || {}
    const runs = options.runs || pageBudget.runs || perf.runs || 3
    const samples = []
    for (let run = 0; run < runs; run += 1) {
      const metrics = await navigateAndMeasure(cdp, origin, page.path, {
        profile: perf.profile,
        timeout: options.timeout,
        settleMs: perf.profile.settle_ms ?? 1500,
        scheme: perf.profile.scheme || 'dark',
      })
      samples.push(metrics)
      progress(
        'perf',
        `${page.id} run ${run + 1}/${runs}: lcp=${formatMs(metrics.lcp_ms)} cls=${metrics.cls} tbt=${formatMs(metrics.tbt_ms)} transfer=${formatBytes(metrics.transfer_bytes)}`,
      )
    }
    const medians = {}
    for (const key of Object.keys(samples[0] || {})) {
      const numeric = samples.map((sample) => sample[key]).filter((value) => typeof value === 'number')
      medians[key] = numeric.length === samples.length ? round(median(numeric)) : samples[samples.length - 1]?.[key] ?? null
    }
    report.perf[page.id] = { path: page.path, runs: samples, median: medians }
    const label = page.id
    for (const [metric, budgetKey] of [
      ['lcp_ms', 'lcp_ms'],
      ['cls', 'cls'],
      ['tbt_ms', 'tbt_ms'],
    ]) {
      const budget = pageBudget[budgetKey]
      if (budget === undefined) continue
      checkMax({
        id: `perf:${metric}:${page.id}`,
        category: 'perf',
        label: `${metric} (${label})`,
        actual: medians[metric],
        budget,
        unit: metric === 'cls' ? '' : 'ms',
        detail: `median of ${runs} run(s): ${samples.map((sample) => sample[metric]).join(', ')}`,
      })
    }
    if (pageBudget.transfer_bytes !== undefined) {
      checkMax({
        id: `perf:transfer_bytes:${page.id}`,
        category: 'perf',
        label: `transfer bytes (${label})`,
        actual: medians.transfer_bytes,
        budget: pageBudget.transfer_bytes,
        unit: 'bytes',
        detail: formatBytes(medians.transfer_bytes),
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Startup + memory phase (4x CPU, localhost; warm tokenize microbench)
// ---------------------------------------------------------------------------

const MICROBENCH_EXPRESSION = `(async () => {
  const moduleUrl = '/playground/wasm/semalume_ts.js'
  const imported = await import(moduleUrl)
  const wasm = await imported.default()
  const api = imported
  const text = async (url) => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(url + ': HTTP ' + response.status)
    return response.text()
  }
  const resources = performance.getEntriesByType('resource').map((entry) => entry.name)
  const pick = (suffix) => resources.find((url) => url.endsWith(suffix))
  const grammarUrl = pick('/json.parg.json')
  const semanticsUrl = pick('/json.smls.json')
  const compiledUrl = pick('/json.compiled.json')
  const themeUrl = pick('/github.dark.smlt.json')
  if (!grammarUrl || !semanticsUrl || !compiledUrl || !themeUrl) {
    throw new Error('playground did not load the default json grammar/theme artifacts')
  }
  const [grammar, semantics, compiled, themeText] = await Promise.all([
    text(grammarUrl), text(semanticsUrl), text(compiledUrl), text(themeUrl),
  ])
  const sample = document.getElementById('pg-input').value
  const memoryBytes = () => (wasm.memory && wasm.memory.buffer ? wasm.memory.buffer.byteLength : null)
  const memoryAfterBoot = memoryBytes()
  const t0 = performance.now()
  const runtime = new api.Runtime(grammar, semantics, undefined, undefined, compiled)
  const runtimeInitMs = performance.now() - t0
  const t1 = performance.now()
  const stream = JSON.parse(runtime.tokenizeJson(sample))
  const firstTokenizeMs = performance.now() - t1
  const t2 = performance.now()
  const html = runtime.renderHtml(sample, themeText)
  const renderHtmlMs = performance.now() - t2
  try { runtime.free && runtime.free() } catch {}
  let largeGrammar = null
  const indexResponse = await fetch('/data/index.json')
  const index = await indexResponse.json()
  const ruby = (index.artifacts || []).find((artifact) => artifact.kind === 'language' && artifact.id === 'ruby')
  if (ruby) {
    const origin = window.location.origin
    const rebase = (rawUrl) => origin + new URL(rawUrl).pathname
    const [rubyGrammar, rubySemantics, rubyCompiled, samples] = await Promise.all([
      text(rebase(ruby.urls.grammar)),
      text(rebase(ruby.urls.semantics)),
      ruby.urls.compiled ? text(rebase(ruby.urls.compiled)) : Promise.resolve(undefined),
      fetch('/playground/samples.json').then((response) => response.json()).catch(() => ({})),
    ])
    const rubySample = typeof samples.ruby === 'string' && samples.ruby.length ? samples.ruby : 'puts 1'
    const t3 = performance.now()
    const rubyRuntime = new api.Runtime(rubyGrammar, rubySemantics, undefined, undefined, rubyCompiled)
    const rubyStream = JSON.parse(rubyRuntime.tokenizeJson(rubySample))
    const rubyMs = performance.now() - t3
    const memoryAfterLargeGrammar = memoryBytes()
    try { rubyRuntime.free && rubyRuntime.free() } catch {}
    largeGrammar = {
      language: 'ruby',
      init_and_tokenize_ms: rubyMs,
      tokens: rubyStream.tokens ? rubyStream.tokens.length : null,
      wasm_memory_bytes: memoryAfterLargeGrammar,
    }
  }
  const memory = performance.memory ? {
    usedJSHeapSize: performance.memory.usedJSHeapSize,
    totalJSHeapSize: performance.memory.totalJSHeapSize,
  } : null
  return JSON.stringify({
    runtime_init_ms: runtimeInitMs,
    first_tokenize_ms: firstTokenizeMs,
    render_html_ms: renderHtmlMs,
    tokens: stream.tokens ? stream.tokens.length : null,
    html_length: html.length,
    wasm_memory_after_boot_bytes: memoryAfterBoot,
    large_grammar: largeGrammar,
    js_heap_used_bytes: memory ? memory.usedJSHeapSize : null,
    js_heap_total_bytes: memory ? memory.totalJSHeapSize : null,
  })
})()`

async function runStartupAudit(cdp, origin, budgets, options, report, progress = () => {}) {
  const wasmBudgets = budgets.wasm
  const startupProfile = {
    name: '4x-cpu-localhost',
    cpu_throttle: 4,
    network: null,
    viewport: { width: 1280, height: 900, device_scale_factor: 1, mobile: false },
  }
  const runs = options.runs || wasmBudgets.startup.runs || 3
  // The first playground load in a fresh browser profile pays one-off process
  // start-up and wasm compilation costs (seconds, not milliseconds); warm up
  // with a discarded load so every measured run reflects steady-state startup.
  await navigateAndMeasure(cdp, origin, '/playground/?lang=json', {
    profile: { ...startupProfile, cpu_throttle: 1 },
    timeout: options.timeout,
    settleMs: 300,
  })
  const startupSamples = []
  for (let run = 0; run < runs; run += 1) {
    const metrics = await navigateAndMeasure(cdp, origin, '/playground/?lang=json', {
      profile: startupProfile,
      timeout: options.timeout,
      settleMs: 400,
      scheme: 'dark',
    })
    startupSamples.push(metrics)
    progress(
      'startup',
      `run ${run + 1}/${runs}: first_highlight=${formatMs(metrics.first_highlight_ms)} instantiate=${formatMs(metrics.wasm_instantiate_ms)} wasm_memory=${formatBytes(metrics.wasm_memory_after_boot_bytes)}`,
    )
  }
  const startupMedian = {}
  for (const key of [
    'first_highlight_ms',
    'wasm_instantiate_ms',
    'wasm_fetch_ms',
    'wasm_memory_bytes',
    'wasm_memory_after_boot_bytes',
    'js_heap_used_bytes',
  ]) {
    const values = startupSamples.map((sample) => sample[key]).filter((value) => typeof value === 'number')
    startupMedian[key] = values.length === startupSamples.length ? round(median(values)) : null
  }
  report.startup = {
    profile: startupProfile,
    path: '/playground/?lang=json',
    runs: startupSamples,
    median: startupMedian,
  }
  const startupBudgets = wasmBudgets.startup || {}
  for (const key of ['first_highlight_ms', 'wasm_instantiate_ms']) {
    if (startupBudgets[key] === undefined) continue
    checkMax({
      id: `startup:${key}`,
      category: 'wasm_startup',
      label: key,
      actual: startupMedian[key],
      budget: startupBudgets[key],
      unit: 'ms',
      detail: `median of ${runs} runs (4x CPU, localhost): ${startupSamples.map((sample) => sample[key]).join(', ')}`,
    })
  }
  const memoryBudgets = wasmBudgets.memory || {}
  for (const key of ['wasm_memory_bytes', 'wasm_memory_after_boot_bytes', 'js_heap_used_bytes']) {
    if (memoryBudgets[key] === undefined) continue
    checkMax({
      id: `memory:${key}`,
      category: 'wasm_memory',
      label: key === 'wasm_memory_bytes' ? 'wasm linear memory at instantiate' : key,
      actual: startupMedian[key],
      budget: memoryBudgets[key],
      unit: 'bytes',
      detail: formatBytes(startupMedian[key]),
    })
  }

  // Warm runtime microbenchmark: fresh Runtime + first tokenize + renderHtml
  // from the already-instantiated wasm module, plus large-grammar memory.
  const microRuns = []
  for (let run = 0; run < runs; run += 1) {
    const contextId = await createBrowserContext(cdp)
    const page = await openBrowserPage(cdp, { browserContextId: contextId })
    try {
      await page.send('Page.enable')
      await page.send('Runtime.enable')
      await page.send('HeapProfiler.enable')
      await page.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false })
      const loaded = page.waitForEvent('Page.loadEventFired', { timeout: options.timeout })
      await page.send('Page.navigate', { url: `${origin}/playground/?lang=json` })
      await loaded
      await waitFor(
        async () => {
          const status = await createEvaluator(page)(
            'JSON.stringify({ state: document.getElementById("pg-bench")?.dataset.state || null, text: document.getElementById("pg-status")?.textContent || "" })',
          )
          const parsed = JSON.parse(status)
          if (parsed.state === 'error') throw new Error(`playground boot failed: ${parsed.text}`)
          return /^\d[\d,]* tokens\b/.test(parsed.text)
        },
        { timeout: options.timeout, interval: 100, label: 'playground tokens for microbench' },
      )
      const value = await createEvaluator(page)(MICROBENCH_EXPRESSION, { awaitPromise: true, timeout: 120000 })
      const microSample = JSON.parse(value)
      microRuns.push(microSample)
      progress(
        'startup',
        `microbench ${run + 1}/${runs}: init=${formatMs(round(microSample.runtime_init_ms))} tokenize=${formatMs(round(microSample.first_tokenize_ms))} render=${formatMs(round(microSample.render_html_ms))}`,
      )
    } finally {
      await page.close()
      await disposeBrowserContext(cdp, contextId)
    }
  }
  const microMedian = {}
  for (const key of ['runtime_init_ms', 'first_tokenize_ms', 'render_html_ms', 'tokens', 'html_length']) {
    microMedian[key] = round(median(microRuns.map((sample) => sample[key]))) ?? null
  }
  const largeGrammarMemory = median(microRuns.map((sample) => sample.large_grammar?.wasm_memory_bytes))
  microMedian.large_grammar_wasm_memory_bytes = round(largeGrammarMemory) ?? null
  microMedian.large_grammar_tokens = round(median(microRuns.map((sample) => sample.large_grammar?.tokens))) ?? null
  microMedian.wasm_memory_after_boot_bytes = round(median(microRuns.map((sample) => sample.wasm_memory_after_boot_bytes))) ?? null
  microMedian.js_heap_used_bytes = round(median(microRuns.map((sample) => sample.js_heap_used_bytes))) ?? null
  report.microbench = {
    runs: microRuns,
    median: microMedian,
    note: 'unthrottled playground page; fresh Runtime over the already-instantiated wasm module (json sample; ruby for large-grammar memory)',
  }
  for (const key of ['runtime_init_ms', 'first_tokenize_ms', 'render_html_ms']) {
    if (startupBudgets[key] === undefined) continue
    checkMax({
      id: `startup:${key}`,
      category: 'wasm_startup',
      label: key,
      actual: microMedian[key],
      budget: startupBudgets[key],
      unit: 'ms',
      detail: `median of ${runs} runs: ${microRuns.map((sample) => round(sample[key])).join(', ')}`,
    })
  }
  if (memoryBudgets.wasm_memory_after_large_grammar_bytes !== undefined) {
    checkMax({
      id: 'memory:wasm_memory_after_large_grammar_bytes',
      category: 'wasm_memory',
      label: 'wasm linear memory after loading the ruby grammar (browser runtime)',
      actual: microMedian.large_grammar_wasm_memory_bytes,
      budget: memoryBudgets.wasm_memory_after_large_grammar_bytes,
      unit: 'bytes',
      detail: `${formatBytes(microMedian.large_grammar_wasm_memory_bytes)} (after boot ${formatBytes(microMedian.wasm_memory_after_boot_bytes)})`,
    })
  }
  if (memoryBudgets.runtime_js_heap_used_bytes !== undefined) {
    checkMax({
      id: 'memory:runtime_js_heap_used_bytes',
      category: 'wasm_memory',
      label: 'JS heap used after warm runtime work',
      actual: microMedian.js_heap_used_bytes,
      budget: memoryBudgets.runtime_js_heap_used_bytes,
      unit: 'bytes',
      detail: formatBytes(microMedian.js_heap_used_bytes),
    })
  }
}

// ---------------------------------------------------------------------------
// Receipt + summary
// ---------------------------------------------------------------------------

function renderMarkdown(receipt) {
  const lines = []
  const failed = receipt.checks.filter((check) => !check.ok)
  lines.push(`## Site accessibility / performance / wasm budgets`)
  lines.push('')
  lines.push(
    `**Status:** ${receipt.status.toUpperCase()} — ${receipt.summary.passed}/${receipt.summary.total} checks passed` +
      (receipt.browser?.skipped ? ` (browser phases skipped: ${receipt.browser.reason})` : ''),
  )
  lines.push('')
  if (receipt.environment.chrome) {
    lines.push(
      `Profile: ${receipt.profiles.perf?.name || 'n/a'} (CPU ${receipt.profiles.perf?.cpu_throttle}x, ${receipt.profiles.perf?.network?.latency_ms}ms RTT, ${receipt.profiles.perf?.network?.download_mbps} Mbps, gzip transfer); Chrome ${receipt.environment.chrome}; Node ${receipt.environment.node}`,
    )
    lines.push('')
  }
  if (failed.length) {
    lines.push('### Failed checks')
    lines.push('')
    lines.push('| Check | Actual | Budget | Detail |')
    lines.push('| --- | --- | --- | --- |')
    for (const check of failed) {
      lines.push(
        `| \`${check.id}\` | ${check.actual}${check.unit ? ` ${check.unit}` : ''} | ${check.budget}${check.unit ? ` ${check.unit}` : ''} | ${String(check.detail || '').replace(/\|/g, '\\|').slice(0, 220)} |`,
      )
    }
    lines.push('')
  }
  const perfLines = Object.entries(receipt.pages || {}).filter(([, page]) => page.perf)
  if (perfLines.length) {
    lines.push('### Performance (median)')
    lines.push('')
    lines.push('| Page | LCP | CLS | TBT | FCP | Transfer |')
    lines.push('| --- | --- | --- | --- | --- | --- |')
    for (const [id, page] of perfLines) {
      const m = page.perf.median
      lines.push(
        `| ${id} | ${formatMs(m.lcp_ms)} | ${m.cls ?? '—'} | ${formatMs(m.tbt_ms)} | ${formatMs(m.fcp_ms)} | ${formatBytes(m.transfer_bytes)} |`,
      )
    }
    lines.push('')
  }
  if (receipt.wasm?.startup?.median || receipt.wasm?.microbench?.median) {
    const s = receipt.wasm?.startup?.median || {}
    const mb = receipt.wasm?.microbench?.median || {}
    lines.push('### Wasm payload, startup, memory')
    lines.push('')
    lines.push('| Metric | Value | Budget |')
    lines.push('| --- | --- | --- |')
    const p = receipt.wasm.payload || {}
    const budgetOf = (id) => receipt.checks.find((check) => check.id === id)?.budget ?? '—'
    const rows = [
      ['wasm raw', formatBytes(p.wasm_bytes), formatBytes(budgetOf('payload:wasm_raw_bytes'))],
      ['wasm gzip', formatBytes(p.wasm_gzip_bytes), formatBytes(budgetOf('payload:wasm_gzip_bytes'))],
      ['wasm glue gzip', formatBytes(p.glue_gzip_bytes), formatBytes(budgetOf('payload:wasm_glue_gzip_bytes'))],
      ['index.json gzip', formatBytes(p.index_json_gzip_bytes), formatBytes(budgetOf('payload:index_json_gzip_bytes'))],
      ['first highlight', formatMs(s.first_highlight_ms), formatMs(budgetOf('startup:first_highlight_ms'))],
      ['wasm instantiate', formatMs(s.wasm_instantiate_ms), formatMs(budgetOf('startup:wasm_instantiate_ms'))],
      ['warm runtime init', formatMs(mb.runtime_init_ms), formatMs(budgetOf('startup:runtime_init_ms'))],
      ['first tokenize', formatMs(mb.first_tokenize_ms), formatMs(budgetOf('startup:first_tokenize_ms'))],
      ['render html', formatMs(mb.render_html_ms), formatMs(budgetOf('startup:render_html_ms'))],
      ['wasm memory (instantiate)', formatBytes(s.wasm_memory_bytes), formatBytes(budgetOf('memory:wasm_memory_bytes'))],
      ['wasm memory (after boot)', formatBytes(s.wasm_memory_after_boot_bytes), formatBytes(budgetOf('memory:wasm_memory_after_boot_bytes'))],
      ['JS heap (boot)', formatBytes(s.js_heap_used_bytes), formatBytes(budgetOf('memory:js_heap_used_bytes'))],
      [
        'wasm memory (ruby grammar)',
        formatBytes(mb.large_grammar_wasm_memory_bytes),
        formatBytes(budgetOf('memory:wasm_memory_after_large_grammar_bytes')),
      ],
    ]
    for (const [name, value, budget] of rows) lines.push(`| ${name} | ${value} | ${budget} |`)
    lines.push('')
  }
  lines.push('Full machine-readable receipt: `site-budgets.json` (artifact `budget-receipts`).')
  lines.push('')
  return lines.join('\n')
}

function writeReceipts(options, receipt) {
  const markdown = renderMarkdown(receipt)
  receipt.markdown = undefined
  if (options.receipts) {
    mkdirSync(options.receipts, { recursive: true })
    writeFileSync(join(options.receipts, 'site-budgets.json'), `${JSON.stringify(receipt, null, 2)}\n`)
    writeFileSync(join(options.receipts, 'site-budgets.md'), `${markdown}\n`)
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
  }
  return markdown
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const siteDir = resolve(options.siteDir)
  const budgetsPath = resolve(options.budgets)
  if (!existsSync(join(siteDir, 'index.html'))) {
    console.error(`check-browser-budgets: built site not found at ${siteDir} (run npm run build)`)
    return 2
  }
  const budgets = readBudgetFile(budgetsPath)

  const report = {
    payload: {},
    perf: {},
    a11y: { pages: {} },
    startup: null,
    microbench: null,
    browser: null,
  }
  const warnings = []

  try {
    if (options.only.includes('payload')) {
      progress('payload', 'measuring wasm and boot payload sizes')
      measurePayload(siteDir, budgets, report)
      progress('payload', 'done')
    }

    const needsBrowser = options.only.some((phase) => phase !== 'payload')
    if (needsBrowser) {
      const chrome = findChrome()
      if (!chrome) {
        if (options.requireChrome) {
          recordCheck({
            id: 'browser:chrome',
            category: 'browser',
            label: 'headless Chrome available',
            ok: false,
            actual: 'missing',
            budget: 'required',
          })
          report.browser = { skipped: true, reason: 'Chrome not found' }
        } else {
          console.log('check-browser-budgets: Chrome not found; skipping browser phases (set CHROME_PATH or pass --require-chrome)')
          report.browser = { skipped: true, reason: 'Chrome not found' }
        }
      } else {
        const { server, origin } = await startServer(siteDir, { compress: true })
        let browser = null
        let cdp = null
        try {
          browser = await launchChrome(chrome)
          cdp = await connectCdp(browser.wsUrl)
          const version = await cdp.send('Browser.getVersion')
          report.browser = { skipped: false, chrome: version.product, userAgent: version.userAgent, path: chrome }
          if (options.only.includes('a11y')) {
            progress('a11y', 'running axe, keyboard, reduced-motion, mobile-input checks')
            await runA11yAudit(cdp, origin, budgets, options, report.a11y, progress)
            progress('a11y', 'done')
          }
          if (options.only.includes('perf')) {
            progress('perf', `running LCP/CLS/TBT budgets (${budgets.perf?.profile?.name || 'default profile'})`)
            await runPerfAudit(cdp, origin, budgets, options, report, progress)
            progress('perf', 'done')
          }
          if (options.only.includes('startup')) {
            progress('startup', 'running wasm startup, tokenize, and memory budgets')
            await runStartupAudit(cdp, origin, budgets, options, report, progress)
            progress('startup', 'done')
          }
        } finally {
          try {
            cdp?.close()
          } catch {}
          try {
            await browser?.close()
          } catch {}
          try {
            server.closeAllConnections?.()
          } catch {}
          try {
            server.close()
          } catch {}
        }
      }
    }
  } catch (error) {
    recordCheck({
      id: 'harness:error',
      category: 'harness',
      label: 'budget harness completed',
      ok: false,
      actual: 'error',
      budget: 'no error',
      detail: String(error && error.message ? error.message : error).slice(0, 500),
    })
    warnings.push(String(error && error.stack ? error.stack : error))
  }

  const failed = checks.filter((check) => !check.ok)
  for (const check of checks) {
    console.log(
      `  ${check.ok ? 'ok  ' : 'FAIL'}  ${check.label || check.id}` +
        (check.actual !== null && check.actual !== undefined
          ? ` — ${check.actual}${check.unit ? ` ${check.unit}` : ''}${check.budget !== undefined ? ` (budget ${check.budget}${check.unit && typeof check.budget === 'number' ? ` ${check.unit}` : ''})` : ''}`
          : '') +
        (check.detail ? ` [${String(check.detail).slice(0, 400)}]` : ''),
    )
  }
  if (warnings.length) console.error(`check-browser-budgets: ${warnings.join('\n')}`)
  console.log(`\ncheck-browser-budgets: ${checks.length - failed.length} passed, ${failed.length} failed`)

  const receipt = {
    kind: 'semalume.site-budget-receipt',
    schema_version: '1.0.0',
    generated_at: new Date().toISOString(),
    status: failed.length === 0 ? (report.browser?.skipped ? 'partial' : 'pass') : 'fail',
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      chrome: report.browser?.chrome || null,
      site_dir: relative(REPO_ROOT, siteDir) || '.',
      commit: process.env.GITHUB_SHA || null,
      run_id: process.env.GITHUB_RUN_ID || null,
      run_attempt: process.env.GITHUB_RUN_ATTEMPT || null,
    },
    profiles: {
      perf: budgets.perf?.profile || null,
      startup: report.startup?.profile || null,
    },
    budgets,
    checks,
    summary: {
      total: checks.length,
      passed: checks.length - failed.length,
      failed: failed.length,
      by_category: checks.reduce((accumulator, check) => {
        const entry = (accumulator[check.category] ||= { total: 0, passed: 0, failed: 0 })
        entry.total += 1
        if (check.ok) entry.passed += 1
        else entry.failed += 1
        return accumulator
      }, {}),
    },
    wasm: {
      payload: report.payload,
      startup: report.startup,
      microbench: report.microbench,
    },
    pages: Object.fromEntries(
      Object.entries(report.perf || {}).map(([id, perf]) => [id, { ...(report.a11y?.pages?.[id] || {}), perf }]),
    ),
    a11y: report.a11y,
    browser: report.browser,
  }
  writeReceipts(options, receipt)
  return failed.length === 0 ? 0 : 1
}

const code = await main().catch((error) => {
  console.error(`check-browser-budgets: error: ${error && error.stack ? error.stack : error}`)
  return 2
})
process.exitCode = code
// Receipts are written before this point; never let a lingering handle (e.g.
// an orphaned browser helper socket) keep a CI step hanging after the verdict.
setTimeout(() => process.exit(code), 1000).unref()
