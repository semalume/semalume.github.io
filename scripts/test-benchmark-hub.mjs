#!/usr/bin/env node
// Drift + negative tests for the /benchmarks comparison hub and downloadable
// receipts.
//
//   1. build-benchmark-hub.mjs --check accepts the committed hub + receipts.
//   2. The hub publishes the requested axes (Pygments, Rouge, tree-sitter,
//      Shiki, Syntect, WASM runtime), quiet-host labels, measured WASM SIMD
//      lexer, streaming and agent workload axes.
//   3. Every downloadable receipt on disk matches its pinned sha256.
//   4. Snapshot drift, tampered receipt copies, unexpected files, failed site
//      receipt checks, and unrecognised receipt files all fail the gate.
//
// Usage: node scripts/test-benchmark-hub.mjs

import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const BUILD_SCRIPT = join(here, 'build-benchmark-hub.mjs')
const HUB_PATH = join(siteRoot, 'src', 'data', 'benchmark-hub.json')
const SITE_RECEIPTS_PATH = join(siteRoot, 'src', 'data', 'site-receipts.json')
const RECEIPTS_DIR = join(siteRoot, 'src', 'data', 'grammars-receipts')
const RUNTIME_RECEIPTS_DIR = join(siteRoot, 'src', 'data', 'runtime-receipts')
const ADOPTION_PATH = join(siteRoot, 'src', 'data', 'adoption-metrics.json')
const DISTRIBUTION_PATH = join(siteRoot, 'src', 'data', 'data-distribution.json')
const PUBLIC_RECEIPTS_DIR = join(siteRoot, 'public', 'receipts')

let failures = 0
let passed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(label, fn) {
  try {
    await fn()
    console.log(`  ok    ${label}`)
    passed += 1
  } catch (error) {
    console.error(`  FAIL  ${label}: ${error && error.message ? error.message : error}`)
    failures += 1
  }
}

function run(args) {
  try {
    return {
      ok: true,
      output: execFileSync(process.execPath, [BUILD_SCRIPT, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    }
  } catch (error) {
    return {
      ok: false,
      output: `${error.stdout || ''}${error.stderr || ''}${error.message || ''}`,
    }
  }
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))
const sha256Tag = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

function baseArgs(tempRoot) {
  return [
    '--site-receipts',
    SITE_RECEIPTS_PATH,
    '--receipts-dir',
    RECEIPTS_DIR,
    '--runtime-receipts-dir',
    RUNTIME_RECEIPTS_DIR,
    '--adoption',
    ADOPTION_PATH,
    '--data-distribution',
    DISTRIBUTION_PATH,
    '--output',
    join(tempRoot, 'benchmark-hub.json'),
    '--public-dir',
    join(tempRoot, 'public'),
  ]
}

console.log('benchmark hub drift test\n')

await check('committed hub and downloadable receipts are up to date', () => {
  const result = run(['--check'])
  assert(result.ok, `--check failed: ${result.output.slice(0, 400)}`)
  assert(/benchmark hub up to date/.test(result.output), result.output)
})

await check('hub publishes requested peers, quiet-host labels, and measured workload axes', () => {
  const hub = readJson(HUB_PATH)
  assert(hub.kind === 'semalume.benchmark-hub', `kind ${hub.kind}`)
  assert(typeof hub.provenance.quiet_host === 'boolean', 'quiet_host must be boolean')
  assert(Number.isFinite(hub.provenance.quiet_threshold), 'quiet_threshold missing')
  const freshPeers = new Set()
  for (const row of hub.fresh_process.rows) {
    for (const peer of row.peers) freshPeers.add(peer.id)
  }
  for (const id of ['pygments', 'rouge', 'tree_sitter', 'shiki', 'syntect', 'pierre', 'rill']) {
    assert(freshPeers.has(id), `fresh-process peer missing: ${id}`)
  }
  assert(hub.fresh_process.rows.length > 0, 'fresh-process rows missing')
  assert(hub.warm.rows.length > 0, 'warm rows missing')
  assert(hub.engines.rows.some((row) => row.id === 'typescript-wasm'), 'typescript-wasm engine row missing')
  assert(hub.memory.rows.length > 0, 'memory rows missing')
  assert(hub.incremental.language === 'json', 'incremental receipt missing')
  assert(hub.payload.token_parity?.verified === true, 'payload token parity missing')
  const pending = new Set(hub.axes.filter((axis) => axis.status === 'no-receipt').map((axis) => axis.id))
  assert(pending.size === 0, `unexpected pending axes: ${[...pending].join(', ')}`)
  const measured = new Set(hub.axes.filter((axis) => axis.status === 'measured').map((axis) => axis.id))
  for (const id of ['wasm_simd_lexers', 'streaming_workloads', 'agent_workloads']) {
    assert(measured.has(id), `measured axis missing: ${id}`)
  }
  assert(hub.agent.tasks.length === 5, 'agent benchmark tasks missing')
  assert(hub.agent.totals?.semalume?.correct === 5 && hub.agent.totals?.baseline?.correct === 1, 'agent benchmark totals missing')
  assert(hub.agent.tasks.every((task) => typeof task.semalume_correct === 'boolean'), 'agent task correctness missing')
  assert(hub.agent.tasks.some((task) => task.semalume_tool_calls < task.baseline_tool_calls), 'agent tool-call comparison missing')
  const contextTask = hub.agent.tasks.find((task) => task.name === 'json_settings_context_budget')
  assert(contextTask && contextTask.semalume_correct === true && contextTask.baseline_correct === false, 'agent context budget task missing')
  assert(contextTask.semalume_context_bytes < contextTask.baseline_context_bytes, 'agent context budget byte comparison missing')
  assert(hub.streaming?.languages?.json?.length > 0, 'streaming measurements missing')
  for (const axis of hub.axes) {
    assert(Array.isArray(axis.receipts), `axis ${axis.id}: receipts must be an array`)
    if (axis.status === 'no-receipt') assert(axis.receipts.length === 0, `axis ${axis.id}: no-receipt axis must not cite receipts`)
  }
  assert(hub.generated_from.site_receipts_sha256 === sha256Tag(readFileSync(SITE_RECEIPTS_PATH)), 'site-receipts sha256 pin drifted')
})

await check('downloadable receipts match their pinned sha256 and source files', () => {
  const hub = readJson(HUB_PATH)
  const index = readJson(join(PUBLIC_RECEIPTS_DIR, 'index.json'))
  assert(index.kind === 'semalume.site-receipts-index', `index kind ${index.kind}`)
  assert(index.receipts.length === hub.downloads.length, 'index/download count mismatch')
  assert(hub.downloads.some((entry) => entry.file === 'benchmark-competitive.json'), 'competitive receipt missing from downloads')
  assert(hub.downloads.some((entry) => entry.file === 'adoption-metrics.json'), 'adoption receipt missing from downloads')
  for (const file of ['agent-code-intelligence.json', 'memory-budget.json', 'streaming-benchmark.json', '2026-12-31-memory-budget.md']) {
    assert(hub.downloads.some((entry) => entry.file === file), `runtime receipt missing from downloads: ${file}`)
  }
  for (const entry of hub.downloads) {
    const path = join(PUBLIC_RECEIPTS_DIR, entry.file)
    assert(existsSync(path), `missing downloadable receipt: ${entry.file}`)
    const bytes = readFileSync(path)
    assert(sha256Tag(bytes) === entry.sha256, `${entry.file}: sha256 mismatch`)
    assert(bytes.length === entry.bytes, `${entry.file}: byte count mismatch`)
  }
  assert(sha256Tag(readFileSync(join(PUBLIC_RECEIPTS_DIR, 'index.json'))) === hub.download_index.sha256, 'index sha256 mismatch')
})

const tempRoot = mkdtempSync(join(tmpdir(), 'semalume-benchmark-hub-'))
try {
  await check('generator writes deterministic hub + receipts that pass --check', () => {
    const written = run(baseArgs(tempRoot))
    assert(written.ok, `write failed: ${written.output.slice(0, 400)}`)
    const checked = run(['--check', ...baseArgs(tempRoot)])
    assert(checked.ok, `prepared --check failed: ${checked.output.slice(0, 400)}`)
    const first = readFileSync(join(tempRoot, 'benchmark-hub.json'))
    const secondRun = run(baseArgs(tempRoot))
    assert(secondRun.ok, `second write failed: ${secondRun.output.slice(0, 400)}`)
    assert(first.equals(readFileSync(join(tempRoot, 'benchmark-hub.json'))), 'hub output is not deterministic')
    const generated = readJson(join(tempRoot, 'benchmark-hub.json'))
    assert(generated.provenance.quiet_host === readJson(HUB_PATH).provenance.quiet_host, 'quiet_host label drifted')
  })

  await check('tampered receipt copy fails --check', () => {
    const copy = join(tempRoot, 'public', 'receipts', 'benchmark-competitive.json')
    writeFileSync(copy, readFileSync(copy, 'utf8') + '\n')
    const result = run(['--check', ...baseArgs(tempRoot)])
    assert(!result.ok, '--check must fail when a published receipt copy drifts')
    assert(/drifted/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
    const rewrite = run(baseArgs(tempRoot))
    assert(rewrite.ok, `regenerate failed: ${rewrite.output.slice(0, 300)}`)
  })

  await check('unexpected file in public receipts fails --check and is never deleted', () => {
    const extra = join(tempRoot, 'public', 'receipts', 'extra-receipt.json')
    writeFileSync(extra, '{}\n')
    const result = run(['--check', ...baseArgs(tempRoot)])
    assert(!result.ok, '--check must fail on unexpected files')
    assert(/unexpected file/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
    assert(existsSync(extra), '--check must not delete unexpected files')
    rmSync(extra)
  })

  await check('snapshot drift fails --check and regenerate repairs the copy', () => {
    const receiptsCopy = join(tempRoot, 'receipts-drift')
    cpSync(RECEIPTS_DIR, receiptsCopy, { recursive: true })
    const args = baseArgs(tempRoot)
    args[args.indexOf('--receipts-dir') + 1] = receiptsCopy
    const warmPath = join(receiptsCopy, 'benchmark-warm.json')
    writeFileSync(warmPath, readFileSync(warmPath, 'utf8') + '\n')
    const drifted = run(['--check', ...args])
    assert(!drifted.ok, '--check must fail when a source receipt drifts')
    assert(/drifted/.test(drifted.output), `unexpected error: ${drifted.output.slice(0, 300)}`)
    const rewrite = run(args)
    assert(rewrite.ok, `regenerate failed: ${rewrite.output.slice(0, 300)}`)
    const repaired = run(['--check', ...args])
    assert(repaired.ok, `repaired --check failed: ${repaired.output.slice(0, 300)}`)
  })

  await check('site receipts with failed checks are rejected', () => {
    const brokenSite = join(tempRoot, 'site-receipts-broken.json')
    const site = readJson(SITE_RECEIPTS_PATH)
    site.checks_pass = false
    writeFileSync(brokenSite, JSON.stringify(site, null, 2) + '\n')
    const args = baseArgs(tempRoot)
    args[args.indexOf('--site-receipts') + 1] = brokenSite
    const result = run(args)
    assert(!result.ok, 'generator must exit non-zero when site receipt checks fail')
    assert(/checks did not pass/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
  })

  await check('unrecognised receipt file is rejected', () => {
    const receiptsCopy = join(tempRoot, 'receipts-unknown')
    cpSync(RECEIPTS_DIR, receiptsCopy, { recursive: true })
    writeFileSync(join(receiptsCopy, 'unknown-receipt.json'), JSON.stringify({ kind: 'semalume.unknown' }))
    const args = baseArgs(tempRoot)
    args[args.indexOf('--receipts-dir') + 1] = receiptsCopy
    const result = run(args)
    assert(!result.ok, 'generator must exit non-zero on an unrecognised receipt file')
    assert(/unrecognised grammars receipt/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
  })

  await check('missing downloadable receipt fails --check', () => {
    const removed = join(tempRoot, 'public', 'receipts', 'load-budget.json')
    const saved = readFileSync(removed)
    rmSync(removed)
    const result = run(['--check', ...baseArgs(tempRoot)])
    assert(!result.ok, '--check must fail when a receipt copy is missing')
    assert(/missing/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
    mkdirSync(dirname(removed), { recursive: true })
    writeFileSync(removed, saved)
  })
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
