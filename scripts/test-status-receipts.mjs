#!/usr/bin/env node
// Drift + negative tests for the /status benchmark/conformance receipts.
//
//   1. build-status-receipts.mjs --check accepts the committed receipts.
//   2. A snapshot edit that changes only snapshot bytes (not the summarised
//      fields) still fails --check, because source sha256s are pinned.
//   3. A failing conformance receipt, a mismatched .txt summary, and an
//      unrecognised snapshot file each fail the evidence checks.
//   4. sync-grammars-receipts.mjs --check accepts a matching snapshot and
//      rejects drifted, stale-extra and missing files; sync never deletes.
//
// Usage: node scripts/test-status-receipts.mjs

import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const BUILD_SCRIPT = join(here, 'build-status-receipts.mjs')
const SYNC_SCRIPT = join(here, 'sync-grammars-receipts.mjs')
const SNAPSHOT_DIR = join(siteRoot, 'src', 'data', 'grammars-receipts')
const RECEIPTS_PATH = join(siteRoot, 'src', 'data', 'site-receipts.json')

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

function run(script, args) {
  try {
    return {
      ok: true,
      output: execFileSync(process.execPath, [script, ...args], {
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

function copySnapshot(dest) {
  cpSync(SNAPSHOT_DIR, dest, { recursive: true })
}

console.log('status receipts drift test\n')

await check('committed receipts are up to date and checks pass', () => {
  const result = run(BUILD_SCRIPT, ['--check'])
  assert(result.ok, `--check failed: ${result.output.slice(0, 400)}`)
  assert(/site receipts up to date and checks pass/.test(result.output), result.output)
})

await check('generated receipts publish benchmark and conformance summaries', () => {
  const receipts = readJson(RECEIPTS_PATH)
  assert(receipts.conformance.totals.suites === 5, `suites ${receipts.conformance.totals.suites}`)
  assert(receipts.conformance.totals.pass === true, 'conformance totals must pass')
  assert(receipts.conformance.totals.checks > 0, 'conformance checks missing')
  assert(receipts.benchmarks.competitive.tokenize.length > 0, 'competitive tokenize rows missing')
  assert(receipts.benchmarks.warm.languages.length > 0, 'warm rows missing')
  assert(receipts.benchmarks.load_budget.runtime_artifact.bytes > 0, 'load budget payload missing')
  assert(receipts.benchmarks.sources.length === 9, `benchmark sources ${receipts.benchmarks.sources.length}`)
  assert(receipts.conformance.sources.length === 9, `conformance sources ${receipts.conformance.sources.length}`)
  assert(receipts.runtime_optimizations.sources.length === 9, `runtime sources ${receipts.runtime_optimizations.sources.length}`)
  assert(receipts.runtime_optimizations.receipts.length === 6, `runtime receipts ${receipts.runtime_optimizations.receipts.length}`)
  assert(receipts.runtime_optimizations.capabilities.length === 3, `runtime capabilities ${receipts.runtime_optimizations.capabilities.length}`)
  assert(receipts.checks.runtime_receipts_present === true, 'runtime receipts must be present')
  assert(receipts.checks.runtime_receipts_parse === true, 'runtime receipts must parse')
  const memoryBudget = receipts.runtime_optimizations.capabilities.find((receipt) => receipt.id === 'memory_budget')
  assert(memoryBudget && memoryBudget.within_budget === true && memoryBudget.budget_mib === 20, 'memory budget receipt missing')
  assert(memoryBudget.observed_mib < memoryBudget.budget_mib, 'memory budget observation must be under budget')
  const streamingEquivalence = receipts.runtime_optimizations.capabilities.find((receipt) => receipt.id === 'streaming_equivalence')
  assert(
    streamingEquivalence &&
      streamingEquivalence.within_threshold === true &&
      Math.abs(streamingEquivalence.ratio - 1.0289) < 0.001,
    'streaming equivalence receipt missing',
  )
  const agentWorkloads = receipts.runtime_optimizations.capabilities.find((receipt) => receipt.id === 'agent_workloads')
  assert(agentWorkloads && agentWorkloads.task_count === 4, 'agent benchmark receipt missing')
  assert(agentWorkloads.totals?.semalume?.correct === 4 && agentWorkloads.totals?.baseline?.correct === 1, 'agent benchmark totals missing')
  const binding = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'binding_lookup')
  assert(binding && binding.speedup === 3.18, 'binding lookup speedup missing')
  const parallel = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'parallel_batch')
  assert(parallel && parallel.speedup === 4.66, 'parallel batch speedup missing')
  const precompile = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'precompile')
  assert(precompile && precompile.prepared_plans === 1 && precompile.token_parity === true, 'precompile receipt missing')
  const compiledJson = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'compiled_json')
  assert(compiledJson && compiledJson.tokens === 35113 && compiledJson.speedup > 1, 'compiled JSON receipt missing')
  const compiledPlan = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'compiled_plan')
  assert(compiledPlan && compiledPlan.max_speedup >= compiledPlan.min_speedup, 'compiled plan receipt missing')
  const specialization = receipts.runtime_optimizations.receipts.find((receipt) => receipt.id === 'compiled_plan_specialization')
  assert(specialization && specialization.max_runtime_speedup > 1 && specialization.max_vs_interpreter > 1, 'compiled-plan specialization receipt missing')
  const jsonLarge = receipts.benchmarks.competitive.tokenize.find((row) => row.language === 'json' && row.scope === 'large')
  assert(jsonLarge && Number.isFinite(jsonLarge.semalume?.p95_ms), 'competitive p95 missing')
  assert(typeof receipts.benchmarks.competitive.machine.quiet_host === 'boolean', 'quiet_host missing')
  assert(receipts.benchmarks.token_digest?.vectors === 1466, 'full-registry digest vectors missing')
  assert(receipts.benchmarks.token_digest?.languages === 733, 'full-registry digest languages missing')
})

const tempRoot = mkdtempSync(join(tmpdir(), 'semalume-receipts-'))
try {
  const baseOutput = join(tempRoot, 'base-receipts.json')
  await check('generator writes a passing receipts file from the snapshot', () => {
    const result = run(BUILD_SCRIPT, ['--receipts-dir', SNAPSHOT_DIR, '--output', baseOutput])
    assert(result.ok, `generate failed: ${result.output.slice(0, 400)}`)
    assert(readJson(baseOutput).checks_pass === true, 'generated checks_pass must be true')
  })

  await check('snapshot byte change drifts the generated receipts', () => {
    const drifted = join(tempRoot, 'snapshot-byte-drift')
    copySnapshot(drifted)
    const warmPath = join(drifted, 'benchmark-warm.json')
    writeFileSync(warmPath, readFileSync(warmPath, 'utf8') + '\n')
    const result = run(BUILD_SCRIPT, ['--check', '--receipts-dir', drifted, '--output', baseOutput])
    assert(!result.ok, '--check must fail when a snapshot file drifts')
    assert(/stale/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
  })

  await check('runtime optimization snapshot changes fail --check', () => {
    const runtimeDir = join(siteRoot, 'src', 'data', 'runtime-receipts')
    const mutated = join(tempRoot, 'snapshot-runtime-drift')
    cpSync(runtimeDir, mutated, { recursive: true })
    const receiptPath = join(mutated, '2026-12-27-binding-index.md')
    writeFileSync(receiptPath, readFileSync(receiptPath, 'utf8').replace('3.18×', '3.19×'))
    const result = run(BUILD_SCRIPT, [
      '--check',
      '--runtime-receipts-dir',
      mutated,
      '--output',
      baseOutput,
    ])
    assert(!result.ok, '--check must fail when a runtime receipt snapshot drifts')
    assert(/stale/.test(result.output), `unexpected error: ${result.output.slice(0, 300)}`)
  })

  await check('unparseable runtime optimization receipt fails the evidence checks', () => {
    const runtimeDir = join(siteRoot, 'src', 'data', 'runtime-receipts')
    const broken = join(tempRoot, 'snapshot-runtime-broken')
    cpSync(runtimeDir, broken, { recursive: true })
    const receiptPath = join(broken, '2026-12-27-parallel-batch.md')
    writeFileSync(receiptPath, readFileSync(receiptPath, 'utf8').replace('| speedup | 4.66× |', '| speedup | n/a |'))
    const output = join(tempRoot, 'broken-runtime-receipts.json')
    const result = run(BUILD_SCRIPT, [
      '--runtime-receipts-dir',
      broken,
      '--output',
      output,
    ])
    assert(!result.ok, 'generator must exit non-zero when a runtime receipt metric is invalid')
    const receipts = readJson(output)
    assert(receipts.checks.runtime_receipts_parse === false, 'runtime_receipts_parse should be false')
  })

  await check('storage change without regeneration is reported as stale', () => {
    const mutated = join(tempRoot, 'snapshot-mutated')
    copySnapshot(mutated)
    const formatPath = join(mutated, 'format-conformance.json')
    const format = readJson(formatPath)
    format.checks += 1
    format.passed = format.checks
    writeFileSync(formatPath, JSON.stringify(format, null, 2) + '\n')
    const result = run(BUILD_SCRIPT, ['--check', '--receipts-dir', mutated, '--output', baseOutput])
    assert(!result.ok, '--check must fail when a snapshot changes summarised fields')
  })

  await check('failing conformance suite fails the evidence checks', () => {
    const failing = join(tempRoot, 'snapshot-failing-conformance')
    copySnapshot(failing)
    const formatPath = join(failing, 'format-conformance.json')
    const format = readJson(formatPath)
    format.passed = format.checks - 1
    format.failures = ['synthetic failure']
    format.results[0].passed = false
    writeFileSync(formatPath, JSON.stringify(format, null, 2) + '\n')
    const output = join(tempRoot, 'failing-receipts.json')
    const result = run(BUILD_SCRIPT, ['--receipts-dir', failing, '--output', output])
    assert(!result.ok, 'generator must exit non-zero when a conformance suite fails')
    const receipts = readJson(output)
    assert(receipts.checks.conformance_suites_pass === false, 'conformance_suites_pass should be false')
    assert(receipts.conformance.totals.pass === false, 'conformance totals should fail')
  })

  await check('mismatched .txt conformance summary fails the evidence checks', () => {
    const mismatched = join(tempRoot, 'snapshot-txt-mismatch')
    copySnapshot(mismatched)
    writeFileSync(join(mismatched, 'format-conformance.txt'), 'Format conformance: 165 checks passed\n')
    const output = join(tempRoot, 'txt-mismatch-receipts.json')
    const result = run(BUILD_SCRIPT, ['--receipts-dir', mismatched, '--output', output])
    assert(!result.ok, 'generator must exit non-zero on a txt summary mismatch')
    const receipts = readJson(output)
    assert(receipts.checks.conformance_txt_summaries_match === false, 'txt summary check should fail')
  })

  await check('unrecognised snapshot file fails the evidence checks', () => {
    const extra = join(tempRoot, 'snapshot-unrecognised')
    copySnapshot(extra)
    writeFileSync(join(extra, 'new-receipt.json'), JSON.stringify({ kind: 'semalume.unknown' }, null, 2))
    const output = join(tempRoot, 'unrecognised-receipts.json')
    const result = run(BUILD_SCRIPT, ['--receipts-dir', extra, '--output', output])
    assert(!result.ok, 'generator must exit non-zero on an unrecognised snapshot file')
    const receipts = readJson(output)
    assert(receipts.checks.grammars_receipts_recognized === false, 'recognized check should fail')
  })

  await check('sync --check accepts a snapshot that matches its source', () => {
    const source = join(tempRoot, 'sync-source')
    const dest = join(tempRoot, 'sync-dest')
    copySnapshot(source)
    copySnapshot(dest)
    const result = run(SYNC_SCRIPT, ['--check', '--source', source, '--dest', dest])
    assert(result.ok, `sync --check failed: ${result.output.slice(0, 400)}`)
  })

  await check('sync --check rejects drifted, stale-extra, and missing snapshot files', () => {
    const source = join(tempRoot, 'sync-drift-source')
    const dest = join(tempRoot, 'sync-drift-dest')
    copySnapshot(source)
    copySnapshot(dest)
    copyFileSync(join(source, 'smp-conformance.txt'), join(dest, 'smp-conformance.txt'))
    writeFileSync(join(dest, 'smp-conformance.txt'), 'SMP conformance: 99 checks passed\n')
    const drifted = run(SYNC_SCRIPT, ['--check', '--source', source, '--dest', dest])
    assert(!drifted.ok, 'drifted file must fail --check')

    const staleDest = join(tempRoot, 'sync-stale-dest')
    copySnapshot(staleDest)
    writeFileSync(join(staleDest, 'removed-upstream.json'), '{}\n')
    const stale = run(SYNC_SCRIPT, ['--check', '--source', source, '--dest', staleDest])
    assert(!stale.ok, 'stale snapshot file must fail --check')
    assert(existsSync(join(staleDest, 'removed-upstream.json')), '--check must never delete files')

    const missingDest = join(tempRoot, 'sync-missing-dest')
    cpSync(source, missingDest, { recursive: true })
    rmSync(join(missingDest, 'load-budget.json'))
    const missing = run(SYNC_SCRIPT, ['--check', '--source', source, '--dest', missingDest])
    assert(!missing.ok, 'missing snapshot file must fail --check')
  })

  await check('sync updates changed files and never deletes stale ones', () => {
    const source = join(tempRoot, 'sync-update-source')
    const dest = join(tempRoot, 'sync-update-dest')
    copySnapshot(source)
    copySnapshot(dest)
    writeFileSync(join(source, 'smp-conformance.txt'), 'SMP conformance: 42 checks passed\n')
    writeFileSync(join(dest, 'legacy-receipt.json'), '{}\n')
    const result = run(SYNC_SCRIPT, ['--source', source, '--dest', dest])
    assert(result.ok, `sync failed: ${result.output.slice(0, 400)}`)
    assert(
      readFileSync(join(dest, 'smp-conformance.txt'), 'utf8') === 'SMP conformance: 42 checks passed\n',
      'changed file was not copied',
    )
    assert(existsSync(join(dest, 'legacy-receipt.json')), 'sync must not delete stale snapshot files')
  })
} finally {
  rmSync(tempRoot, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
