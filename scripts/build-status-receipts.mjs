#!/usr/bin/env node
// build-status-receipts.mjs — generates deterministic, registry-driven
// receipts for the /status page so the site's claims are inspectable:
// artifact counts, grammar profiles, corpus declarations, media coverage,
// benchmark + conformance summaries from the checked-in grammars receipts,
// checksums, and pass/fail of the local integrity checks.
//
//   node scripts/build-status-receipts.mjs          write src/data/site-receipts.json
//   node scripts/build-status-receipts.mjs --check  fail when it is stale/drifted
//
// The benchmark/conformance inputs are the checked-in snapshots under
// src/data/grammars-receipts/ (copied from semalume/grammars receipts by
// scripts/sync-grammars-receipts.mjs). Every snapshot file's sha256 is
// recorded in the generated receipts, so editing a snapshot without
// regenerating (or regenerating without the snapshot) fails --check.

import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  latestLanguageArtifacts,
  latestThemeArtifacts,
  loadPlaygroundSnapshot,
  loadRegistry,
  objectPathFor,
  readArtifactJson,
  readJsonFile,
  readVocabularyText,
  vocabularyArtifact,
} from '../src/lib/site-snapshot.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const dataDir = join(siteRoot, 'public', 'data')
const metadataPath = join(siteRoot, 'src', 'data', 'data-distribution.json')
const publishedPath = join(siteRoot, 'src', 'data', 'published-bundles.json')
const receiptsPath = join(siteRoot, 'src', 'data', 'site-receipts.json')
const grammarsReceiptsDir = join(siteRoot, 'src', 'data', 'grammars-receipts')
const runtimeReceiptsDir = join(siteRoot, 'src', 'data', 'runtime-receipts')

// Checked-in source snapshots summarised into the `benchmarks` / `conformance`
// sections. Adding a receipt upstream is a deliberate change here first: an
// unrecognised snapshot file fails the `grammars_receipts_recognized` check.
const BENCHMARK_RECEIPTS = {
  competitive: { file: 'benchmark-competitive.json', kind: 'semalume.competitive-benchmark-receipt' },
  warm: { file: 'benchmark-warm.json', kind: 'semalume.warm-benchmark-receipt' },
  engines: { file: 'benchmark-json.json', kind: 'semalume.benchmark-receipt' },
  incremental: { file: 'incremental-benchmark.json', kind: 'semalume.incremental-benchmark-receipt' },
  load_budget: { file: 'load-budget.json', kind: 'semalume.load-budget' },
  adversarial: { file: 'adversarial-tokens.json', kind: 'semalume.adversarial-token-receipt' },
  tailoring: { file: 'tailoring-wave-verification.json', kind: 'semalume.tailoring-wave-verification' },
  token_parity: { file: 'token-stream-parity.json', kind: 'semalume.token-stream-parity-receipt' },
  token_digest: { file: 'token-stream-digest-parity.json', kind: 'semalume.token-stream-digest-parity-receipt' },
}

const CONFORMANCE_RECEIPTS = [
  { id: 'format', file: 'format-conformance.json', txt: 'format-conformance.txt', kind: 'semalume.format-conformance-receipt' },
  { id: 'lsp', file: 'lsp-conformance.json', txt: 'lsp-conformance.txt', kind: 'semalume.lsp-conformance-receipt' },
  { id: 'semantic-lint', file: 'semantic-lint-conformance.json', txt: 'semantic-lint-conformance.txt', kind: 'semalume.semantic-lint-conformance-receipt' },
  { id: 'navigation', file: 'navigation-conformance.json', txt: 'navigation-conformance.txt', kind: 'semalume.navigation-conformance-receipt' },
  { id: 'smp', file: 'smp-conformance.json', txt: 'smp-conformance.txt', kind: 'semalume.smp-conformance-receipt' },
]

const CONFORMANCE_DETAIL_RECEIPTS = [
  { id: 'format-differential', file: 'format-differential.json', txt: 'format-differential.txt', kind: 'semalume.format-differential-receipt' },
  { id: 'format-parity', file: 'format-parity.json', txt: 'format-parity.txt', kind: 'semalume.format-parity-receipt' },
  { id: 'format-property', file: 'format-property.json', txt: 'format-property.txt', kind: 'semalume.format-property-receipt' },
  { id: 'capability-matrix', file: 'language-capability-matrix.json', txt: null, kind: 'semalume.capability-matrix' },
]

const EXPECTED_RECEIPT_FILES = [
  ...Object.values(BENCHMARK_RECEIPTS).map((receipt) => receipt.file),
  ...CONFORMANCE_RECEIPTS.flatMap((receipt) => [receipt.file, receipt.txt]),
  ...CONFORMANCE_DETAIL_RECEIPTS.flatMap((receipt) => (receipt.txt ? [receipt.file, receipt.txt] : [receipt.file])),
].sort()

// Semalume-rs performance receipts live as short Markdown reports in
// benchmarks/receipts/. The snapshot under src/data/runtime-receipts/ pins the
// exact files summarised by the runtime_optimizations section on /status.
const RUNTIME_RECEIPTS = [
  {
    id: 'binding_lookup',
    file: '2026-12-27-binding-index.md',
    title: 'Binding lookup index',
    measured_at: '2026-12-27',
    issue: 'semalume/semalume-rs#94',
    metrics: {
      indexed_ms: { label: 'indexed', type: 'number' },
      linear_scan_ms: { label: 'linear scan', type: 'number' },
      speedup: { label: 'speedup', type: 'number' },
    },
  },
  {
    id: 'parallel_batch',
    file: '2026-12-27-parallel-batch.md',
    title: 'Parallel batch tokenize',
    measured_at: '2026-12-27',
    issue: 'semalume/semalume-rs#95',
    metrics: {
      sequential_median_ms: { label: 'sequential median', type: 'number' },
      parallel_median_ms: { label: 'parallel median', type: 'number' },
      speedup: { label: 'speedup', type: 'number' },
    },
  },
  {
    id: 'precompile',
    file: '2026-12-27-precompile.md',
    title: 'Precompile PARG plans',
    measured_at: '2026-12-27',
    issue: 'semalume/semalume-rs#98',
    metrics: {
      prepared_plans: { label: 'prepared plans', type: 'number' },
      lazy_load_ms: { label: 'lazy load + first tokenize', type: 'number' },
      precompile_phase_ms: { label: 'precompile phase', type: 'number' },
      first_tokenize_after_precompile_ms: { label: 'first tokenize after precompile', type: 'number' },
      token_parity: { label: 'token parity', type: 'boolean' },
    },
    caveat: 'Timings were recorded under heavy host load; the deterministic results are one prepared plan and identical token output.',
  },
  {
    id: 'compiled_json',
    file: '2026-12-28-compiled-json.md',
    title: 'Compiled JSON backend',
    measured_at: '2026-12-28',
    issue: 'semalume/semalume-rs#105',
    metrics: {
      input_bytes: { label: 'input bytes', type: 'number' },
      tokens: { label: 'tokens', type: 'number' },
      compiled_median_ms: { label: 'compiled median', type: 'number' },
      interpreter_median_ms: { label: 'interpreter median', type: 'number' },
      speedup: { label: 'speedup', type: 'number' },
    },
  },
  {
    id: 'compiled_plan',
    file: '2026-12-28-compiled-plan.md',
    title: 'Shared compiled-plan runtime',
    measured_at: '2026-12-28',
    issue: 'semalume/semalume-rs#111',
    metrics: {
      min_speedup: { label: 'min speedup p50', type: 'number', column: 'speedup p50', aggregate: 'min' },
      max_speedup: { label: 'max speedup p50', type: 'number', column: 'speedup p50', aggregate: 'max' },
    },
    caveat: 'Captured under heavy host load; the compiled and interpreter paths were measured interleaved in one process with byte-identical streams.',
  },
  {
    id: 'compiled_plan_specialization',
    file: '2026-12-29-compiled-plan-specialization.md',
    title: 'Compiled-plan specialization',
    measured_at: '2026-12-29',
    issue: 'semalume/semalume-rs#115',
    metrics: {
      min_runtime_speedup: { label: 'min runtime speedup', type: 'number', column: 'runtime speedup', aggregate: 'min' },
      max_runtime_speedup: { label: 'max runtime speedup', type: 'number', column: 'runtime speedup', aggregate: 'max' },
      min_vs_interpreter: { label: 'min vs interpreter', type: 'number', column: 'vs interpreter', aggregate: 'min' },
      max_vs_interpreter: { label: 'max vs interpreter', type: 'number', column: 'vs interpreter', aggregate: 'max' },
    },
    caveat: 'Thread CPU time (CLOCK_THREAD_CPUTIME_ID) on a heavily loaded host; every language improved vs the baseline runtime and beats the interpreter.',
  },
]

// Machine-readable runtime receipts (memory ceilings, streaming equivalence,
// and agent code-intelligence workloads) and supporting Markdown.
const RUNTIME_CAPABILITY_RECEIPTS = [
  {
    id: 'memory_budget',
    file: 'memory-budget.json',
    kind: 'semalume.memory-budget',
    title: 'Memory budget',
    measured_at: '2026-12-31',
    issue: 'semalume/semalume-rs#144',
  },
  {
    id: 'streaming_equivalence',
    file: 'streaming-benchmark.json',
    kind: 'semalume.streaming-benchmark',
    title: 'Streaming tokenization equivalence',
    measured_at: '2026-12-31',
    issue: 'semalume/semalume-rs#145',
  },
  {
    id: 'agent_workloads',
    file: 'agent-code-intelligence.json',
    kind: 'semalume.agent-benchmark',
    title: 'Agent code-intelligence benchmark',
    measured_at: '2027-01-02',
    issue: 'semalume/semalume-rs#146',
  },
]

const RUNTIME_EXTRA_FILES = ['2026-12-31-memory-budget.md']

const sha256Tag = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

function sortByKey(list, key) {
  return [...list].sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0))
}

function countBy(list, keyFn) {
  const counts = new Map()
  for (const item of list) {
    const key = keyFn(item)
    if (key === undefined || key === null || key === '') continue
    counts.set(key, (counts.get(key) || 0) + 1)
  }
  return [...counts.entries()].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || (a.id < b.id ? -1 : 1))
}

function countKinds(artifacts) {
  const counts = { languages: 0, themes: 0, formatting: 0, total: 0 }
  for (const artifact of artifacts || []) {
    if (artifact.kind === 'language') counts.languages += 1
    else if (artifact.kind === 'theme') counts.themes += 1
    else if (artifact.kind === 'formatting') counts.formatting += 1
    counts.total += 1
  }
  return counts
}

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value)
const num = (value) => (isNumber(value) ? value : null)

// Receipts carry bare hex digests; the site receipts file prefixes every
// digest with its algorithm so the two forms cannot be confused.
function normalizeSha(value) {
  if (typeof value !== 'string' || value.length === 0) return null
  return value.startsWith('sha256:') ? value : `sha256:${value}`
}

// Drops absent (null/undefined) keys recursively so the published summary stays
// concise and stays byte-stable when a receipt omits an optional measurement.
function prune(value) {
  if (Array.isArray(value)) return value.map(prune)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined || entry === null) continue
      out[key] = prune(entry)
    }
    return out
  }
  return value
}

// Latency / throughput / payload fields shared by every timed measurement.
// Sample counts stay in the snapshot receipts (and are verified by the
// `benchmark_samples_match_iterations` check); the summary publishes the
// medians, spread and rates the page quotes.
function timingSummary(entry) {
  if (!entry || typeof entry !== 'object') return null
  return prune({
    engine: entry.engine,
    kind: entry.kind,
    method: entry.method,
    median_ms: num(entry.median_ms),
    p50_ms: num(entry.p50_ms),
    p95_ms: num(entry.p95_ms),
    p99_ms: num(entry.p99_ms),
    min_ms: num(entry.min_ms),
    max_ms: num(entry.max_ms),
    first_run_ms: num(entry.first_run_ms),
    tokens: num(entry.tokens),
    tokens_per_second: num(entry.tokens_per_second),
    mb_per_second: num(entry.mb_per_second),
    runtime_init_ms: num(entry.runtime_init_ms),
    first_tokenize_ms: num(entry.first_tokenize_ms),
    cold_total_ms: num(entry.cold_total_ms),
    cpu_ms: num(entry.cpu_ms),
    rss_bytes: num(entry.rss_bytes),
    peak_rss_bytes: num(entry.peak_rss_bytes),
    wasm_linear_memory_bytes: num(entry.wasm_linear_memory_bytes),
    wasm_linear_memory_peak_bytes: num(entry.wasm_linear_memory_peak_bytes),
    wasm_linear_memory_max_bytes: num(entry.wasm_linear_memory_max_bytes),
    wasm_linear_memory_pages: num(entry.wasm_linear_memory_pages),
    total_ms: num(entry.total_ms),
    ttft_ms: num(entry.ttft_ms),
    chunk_bytes: num(entry.chunk_bytes),
    chunks: num(entry.chunks),
    rounds: num(entry.rounds),
    strategy: entry.strategy,
  })
}

function loadGrammarsReceipts(dir) {
  const files = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : []
  const entries = new Map()
  const problems = []
  for (const file of files) {
    const bytes = readFileSync(join(dir, file))
    const entry = { file, sha256: sha256Tag(bytes), bytes: bytes.length, json: null, text: null }
    if (file.endsWith('.json')) {
      try {
        entry.json = JSON.parse(bytes.toString('utf8'))
      } catch (error) {
        problems.push(`${file}: ${error.message}`)
      }
    } else if (file.endsWith('.txt')) {
      entry.text = bytes.toString('utf8').trim()
    }
    entries.set(file, entry)
  }
  return { dir, files, entries, problems }
}

const receiptJson = (receipts, file) => receipts.entries.get(file)?.json || null

const COMPETITIVE_PEER_IDS = ['pygments', 'rouge', 'tree_sitter', 'shiki', 'syntect', 'pierre', 'rill']

function summarizeCompetitive(receipt) {
  if (!receipt) return null
  const measurements = receipt.measurements || {}
  const inputs = receipt.inputs || {}
  const tokenize = []
  for (const [language, scopes] of Object.entries(measurements.tokenize || {})) {
    for (const [scope, engines] of Object.entries(scopes || {})) {
      const semalume = engines.semalume_rust_cli || null
      tokenize.push(
        prune({
          language,
          scope,
          input_bytes: num(inputs[language]?.[scope]?.bytes),
          input_sha256: normalizeSha(inputs[language]?.[scope]?.sha256),
          tokens: num(semalume?.tokens),
          semalume: timingSummary(semalume),
          references: COMPETITIVE_PEER_IDS.filter((id) => engines[id]).map((id) =>
            prune({ id, ...timingSummary(engines[id]) }),
          ),
          speedups: engines.speedup_reference_over_semalume || {},
          skipped: COMPETITIVE_PEER_IDS.filter((id) => !engines[id]).map((id) => ({
            id,
            reason: (receipt.skipped || {})[`${language}/${scope}/${id}`] || 'not recorded',
          })),
        }),
      )
    }
  }

  const streaming = {}
  for (const [language, strategies] of Object.entries(measurements.streaming || {})) {
    streaming[language] = Object.entries(strategies || {})
      .filter(([, entry]) => entry && typeof entry === 'object' && typeof entry.median_ms === 'number')
      .map(([id, entry]) => prune({ id, ...timingSummary(entry) }))
  }

  const cold = measurements.cold_vs_warm
  const formatting = measurements.formatting
  const runtimes = measurements.runtimes_json
  const machine = receipt.machine || {}

  return prune({
    kind: receipt.kind,
    tool: receipt.tool,
    measured_at: receipt.generated_at,
    iterations: num(receipt.config?.iterations),
    warmup: num(receipt.config?.warmup),
    languages: receipt.config?.languages,
    large_target_bytes: num(receipt.config?.large_target_bytes),
    machine: prune({
      os: machine.os,
      cpu_count: num(machine.cpu_count),
      load_average: machine.load_average,
      load_average_start: machine.load_average_start,
      load_average_end: machine.load_average_end,
      quiet_host: typeof machine.quiet_host === 'boolean' ? machine.quiet_host : null,
      quiet_threshold: num(machine.quiet_threshold),
    }),
    tokenize,
    streaming: Object.keys(streaming).length ? streaming : null,
    cold_vs_warm: cold
      ? prune({
          tiny_input_bytes: num(cold.tiny_input?.bytes),
          rust_cli_fresh_process: timingSummary(cold.rust_cli_fresh_process),
          rust_engine_in_process: prune({
            per_iteration_us: num(cold.rust_engine_in_process_warm?.per_iteration_us),
            external_wall_ms: num(cold.rust_engine_in_process_warm?.external_wall_ms),
          }),
          runtimes: Object.entries(cold.in_process_runtimes || {}).map(([id, entry]) =>
            prune({ id, ...timingSummary(entry) }),
          ),
        })
      : null,
    formatting: formatting
      ? prune({
          input_bytes: num(formatting.input?.bytes),
          input_sha256: normalizeSha(formatting.input?.sha256),
          model: formatting.model,
          full: prune({
            ...timingSummary(formatting.full),
            edits: num(formatting.full?.edits),
            formatted_bytes: num(formatting.full?.formatted_bytes),
          }),
          range: prune({
            ...timingSummary(formatting.range),
            edits: num(formatting.range?.edits),
            formatted_bytes: num(formatting.range?.formatted_bytes),
            range: formatting.range?.range,
          }),
        })
      : null,
    runtimes_json: runtimes
      ? prune({
          language: runtimes.language,
          input_bytes: num(runtimes.input?.bytes),
          input_sha256: normalizeSha(runtimes.input?.sha256),
          iterations: num(runtimes.iterations),
          warmup: num(runtimes.warmup),
          runtimes: Object.entries(runtimes.runtimes || {}).map(([id, entry]) =>
            prune({
              id,
              ...timingSummary(entry),
              runtime: entry.runtime,
              tokens_match_rust_cli:
                typeof entry.tokens_match_rust_cli === 'boolean' ? entry.tokens_match_rust_cli : null,
            }),
          ),
        })
      : null,
    skipped: receipt.skipped,
    note: receipt.note,
    limitations: receipt.limitations,
    waiver: prune({ status: receipt.waiver_or_plan?.status, details: receipt.waiver_or_plan?.details }),
  })
}

function summarizeWarm(receipt) {
  if (!receipt) return null
  const machine = receipt.machine || {}
  return prune({
    kind: receipt.kind,
    tool: receipt.tool,
    measured_at: receipt.measured_at,
    iterations: num(receipt.iterations),
    warmup: num(receipt.warmup),
    methodology: receipt.methodology,
    machine: prune({ os: machine.os, cpu_count: num(machine.cpu_count) }),
    languages: Object.entries(receipt.languages || {}).map(([language, entry]) =>
      prune({
        language,
        input_bytes: num(entry.input?.bytes),
        input_sha256: normalizeSha(entry.input?.sha256),
        tokens: num(entry.rust?.tokens),
        rust: timingSummary(entry.rust),
        pygments: timingSummary(entry.pygments),
        rouge: timingSummary(entry.rouge),
        speedups: entry.speedups,
      }),
    ),
  })
}

function summarizeEngines(receipt) {
  if (!receipt) return null
  return prune({
    kind: receipt.kind,
    language: receipt.language,
    input: prune({
      path: receipt.input?.path,
      bytes: num(receipt.input?.bytes),
      sha256: normalizeSha(receipt.input?.sha256),
    }),
    iterations: num(receipt.iterations),
    warmup: num(receipt.warmup),
    results: Object.entries(receipt.results || {}).map(([id, entry]) =>
      prune({
        id,
        engine: entry.engine,
        kind: entry.kind,
        per_iteration_us: num(entry.per_iteration_us),
        tokens: num(entry.tokens),
        ratio_vs_rust: num(receipt.ratios_vs_rust?.[id]),
      }),
    ),
    note: receipt.note,
    waiver: prune({ status: receipt.waiver_or_plan?.status, details: receipt.waiver_or_plan?.details }),
  })
}

function summarizeIncremental(receipt) {
  if (!receipt) return null
  const result = receipt.result || {}
  return prune({
    kind: receipt.kind,
    tool: receipt.tool,
    measured_at: receipt.measured_at,
    methodology: receipt.methodology,
    language: result.language,
    input_bytes: num(result.input_bytes),
    input_lines: num(result.input_lines),
    trials: num(result.trials),
    full_tokenize_ms: num(result.full_tokenize_ms),
    full_open_ms: num(result.full_open_ms),
    incremental_change_ms: num(result.incremental_change_ms),
    incremental_cst_ms: num(result.incremental_cst_ms),
    change_speedup_vs_full_tokenize: num(result.change_speedup_vs_full_tokenize),
    change_speedup_vs_full_open: num(result.change_speedup_vs_full_open),
    diagnostics_miss_ms: num(result.diagnostics_miss_ms),
    diagnostics_hit_ms: num(result.diagnostics_hit_ms),
    semantic_delta_ms: num(result.semantic_delta_ms),
    tree_sitter_baseline: prune({
      full_parse_ms: num(result.tree_sitter_baseline?.full_parse_ms),
      incremental_parse_ms: num(result.tree_sitter_baseline?.incremental_parse_ms),
    }),
  })
}

function summarizeLoadBudget(receipt) {
  if (!receipt) return null
  const artifact = receipt.runtime_artifact || {}
  return prune({
    kind: receipt.kind,
    tool: receipt.tool,
    measured_at: receipt.measured_at,
    runtime_artifact: prune({
      files: num(artifact.files),
      bytes: num(artifact.bytes),
      baseline_bytes: num(artifact.baseline_bytes),
      reduction_bytes: num(artifact.reduction_bytes),
      reduction_ratio: num(artifact.reduction_ratio),
      bytes_per_language_mean: num(artifact.bytes_per_language_mean),
    }),
    metadata_sidecar: prune({
      files: num(receipt.metadata_sidecar?.files),
      bytes: num(receipt.metadata_sidecar?.bytes),
      stripped_fields: receipt.metadata_sidecar?.stripped_fields,
    }),
    samples: (receipt.samples || []).map((sample) =>
      prune({
        language: sample.language,
        bytes: num(sample.bytes),
        baseline_bytes: num(sample.baseline_bytes),
        reduction_ratio: num(sample.reduction_ratio),
        cli_tokenize_ms: num(sample.cli_tokenize_ms),
      }),
    ),
    token_parity: prune({
      verified: receipt.token_parity?.verified === true,
      languages: num(receipt.token_parity?.languages),
      method: receipt.token_parity?.method,
    }),
  })
}

// Every timed entry that records raw samples must record exactly `iterations`
// samples; a truncated sample list means the median cannot be reproduced.
function collectSampleEntries(receipts) {
  const entries = []
  const add = (label, entry) => {
    if (entry && typeof entry === 'object' && Array.isArray(entry.samples_ms)) {
      entries.push({ label, samples: entry.samples_ms.length, iterations: entry.iterations })
    }
  }
  const competitive = receiptJson(receipts, BENCHMARK_RECEIPTS.competitive.file)
  if (competitive) {
    for (const [language, scopes] of Object.entries(competitive.measurements?.tokenize || {})) {
      for (const [scope, engines] of Object.entries(scopes || {})) {
        for (const [id, entry] of Object.entries(engines || {})) {
          add(`competitive/${language}/${scope}/${id}`, entry)
        }
      }
    }
    for (const scope of ['full', 'range']) {
      add(`competitive/formatting/${scope}`, competitive.measurements?.formatting?.[scope])
    }
    for (const [id, entry] of Object.entries(competitive.measurements?.runtimes_json?.runtimes || {})) {
      add(`competitive/runtimes_json/${id}`, entry)
    }
    add('competitive/cold_vs_warm/rust_cli', competitive.measurements?.cold_vs_warm?.rust_cli_fresh_process)
    for (const [id, entry] of Object.entries(
      competitive.measurements?.cold_vs_warm?.in_process_runtimes || {},
    )) {
      add(`competitive/cold_vs_warm/${id}`, entry)
    }
  }
  const warm = receiptJson(receipts, BENCHMARK_RECEIPTS.warm.file)
  for (const [language, entry] of Object.entries(warm?.languages || {})) {
    for (const id of ['rust', 'pygments', 'rouge']) add(`warm/${language}/${id}`, entry[id])
  }
  return entries
}

// Shared inputs must agree across receipts: the warm receipt reuses the
// competitive receipt's large inputs, and the engine comparison and the
// formatting measurement both read benchmarks/json-large.json.
function collectInputMismatches(receipts) {
  const mismatches = []
  const competitive = receiptJson(receipts, BENCHMARK_RECEIPTS.competitive.file)
  const warm = receiptJson(receipts, BENCHMARK_RECEIPTS.warm.file)
  const engines = receiptJson(receipts, BENCHMARK_RECEIPTS.engines.file)

  if (competitive) {
    for (const [language, scopes] of Object.entries(competitive.inputs || {})) {
      for (const [scope, input] of Object.entries(scopes || {})) {
        const measured = competitive.measurements?.tokenize?.[language]?.[scope]?.semalume_rust_cli
        if (!measured) continue
        if (num(input.bytes) !== num(measured.input_bytes)) {
          mismatches.push(
            `competitive/${language}/${scope}: tokenize input_bytes ${measured.input_bytes} != declared ${input.bytes}`,
          )
        }
      }
    }
  }

  for (const [language, entry] of Object.entries(warm?.languages || {})) {
    const declared = competitive?.inputs?.[language]?.large
    if (!declared) continue
    const warmSha = normalizeSha(entry.input?.sha256)
    if (warmSha && warmSha !== normalizeSha(declared.sha256)) {
      mismatches.push(`warm/${language}: input sha256 differs from the competitive large input`)
    }
    if (num(entry.input?.bytes) !== num(declared.bytes)) {
      mismatches.push(`warm/${language}: input bytes differ from the competitive large input`)
    }
  }

  const formattingInput = competitive?.measurements?.formatting?.input
  if (engines && formattingInput) {
    if (normalizeSha(engines.input?.sha256) !== normalizeSha(formattingInput.sha256)) {
      mismatches.push('engines: json-large.json sha256 differs from the formatting measurement input')
    }
  }

  return mismatches
}

function parseConformanceSummary(text) {
  const match = /^(\S.*?):\s+(\d+)\s+checks passed(?:\b.*)?$/i.exec(String(text || '').trim())
  if (!match) return null
  return { label: match[1], count: Number(match[2]) }
}

function parseRuntimeTable(text) {
  const rows = new Map()
  for (const line of String(text || '').split(/\r?\n/)) {
    const match = /^\|\s*(.+?)\s*\|\s*(.+?)\s*\|$/.exec(line.trim())
    if (!match) continue
    const label = match[1].trim().toLowerCase()
    if (label === 'metric' || /^:?-{3,}:?$/.test(label)) continue
    rows.set(label, match[2].trim())
  }
  return rows
}

function parseRuntimeMetric(raw, type) {
  const value = String(raw || '').trim()
  if (type === 'boolean') {
    if (value === 'true') return true
    if (value === 'false') return false
    return null
  }
  const match = /^(-?\d[\d,]*(?:\.\d+)?)(?:\s*(?:×|x|ms))?$/.exec(value)
  if (!match) return null
  const number = Number(match[1].replace(/,/g, ''))
  return Number.isFinite(number) ? number : null
}

function parseMarkdownTable(text) {
  const rows = []
  let header = null
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) continue
    const cells = trimmed.slice(1, -1).split('|').map((cell) => cell.trim())
    if (!header) {
      header = cells.map((cell) => cell.toLowerCase())
      continue
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue
    const row = {}
    header.forEach((key, index) => {
      row[key] = cells[index]
    })
    rows.push(row)
  }
  return rows
}

function aggregateColumnMetric(text, spec) {
  const values = parseMarkdownTable(text)
    .map((row) => parseRuntimeMetric(row[String(spec.column).toLowerCase()], 'number'))
    .filter((value) => value !== null)
  if (values.length === 0) return null
  if (spec.aggregate === 'min') return Math.min(...values)
  if (spec.aggregate === 'max') return Math.max(...values)
  return null
}

function summarizeRuntimeCapability(definition, json, entry) {
  const base = {
    id: definition.id,
    title: definition.title,
    measured_at: definition.measured_at,
    issue: definition.issue,
    kind: json.kind || null,
    schema_version: json.schema_version || null,
    engine_version: json.engine_version || null,
    source: { file: definition.file, sha256: entry.sha256, bytes: entry.bytes },
    source_url: `https://github.com/semalume/semalume-rs/blob/main/benchmarks/receipts/${definition.file}`,
  }
  if (definition.id === 'memory_budget') {
    const budgetBytes = num(json.budget_bytes)
    return prune({
      ...base,
      observed_mib: num(json.observed_mib),
      budget_bytes: budgetBytes,
      budget_mib: budgetBytes === null ? null : Math.round((budgetBytes / 1048576) * 100) / 100,
      peak_rss_bytes: num(json.peak_rss_bytes),
      peak_memory_footprint_bytes: num(json.peak_memory_footprint_bytes),
      input_bytes: num(json.workload?.input_bytes),
      workload: json.workload?.name || null,
      within_budget: typeof json.within_budget === 'boolean' ? json.within_budget : null,
      budgets: json.budgets || null,
      host: json.host || null,
      engine: json.engine || null,
    })
  }
  if (definition.id === 'streaming_equivalence') {
    const streamingMedian = num(json.latency_us?.streaming_median)
    const fromScratchMedian = num(json.latency_us?.from_scratch_median)
    return prune({
      ...base,
      input_bytes: num(json.workload?.input_bytes),
      chunks: num(json.workload?.chunks),
      chunk_bytes: num(json.workload?.chunk_bytes),
      iterations: num(json.workload?.iterations),
      language: json.workload?.language || null,
      streaming_median_us: streamingMedian,
      from_scratch_median_us: fromScratchMedian,
      ratio: num(json.latency_us?.ratio),
      max_ratio: num(json.threshold?.max_ratio),
      within_threshold: typeof json.threshold?.within_threshold === 'boolean' ? json.threshold.within_threshold : null,
      incremental_or_memo: num(json.chunk_modes?.incremental_or_memo),
      full: num(json.chunk_modes?.full),
    })
  }
  if (definition.id === 'agent_workloads') {
    return prune({
      ...base,
      task_count: Array.isArray(json.tasks) ? json.tasks.length : 0,
      iterations: num(json.methodology?.iterations),
      token_proxy: json.methodology?.token_proxy || null,
      baseline: json.methodology?.baseline || null,
      totals: json.totals || null,
    })
  }
  return prune(base)
}

function loadRuntimeReceipts(dir) {
  const files = existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    : []
  const entries = new Map()
  for (const file of files) {
    const bytes = readFileSync(join(dir, file))
    entries.set(file, {
      file,
      text: bytes.toString('utf8'),
      sha256: sha256Tag(bytes),
      bytes: bytes.length,
    })
  }

  const expectedFiles = [
    ...RUNTIME_RECEIPTS.map((definition) => definition.file),
    ...RUNTIME_CAPABILITY_RECEIPTS.map((definition) => definition.file),
    ...RUNTIME_EXTRA_FILES,
  ]
  const missing = expectedFiles.filter((file) => !entries.has(file))
  const unknown = files.filter((file) => !expectedFiles.includes(file))
  const parseProblems = []
  const sources = []
  const receipts = []
  const capabilities = []
  for (const definition of RUNTIME_RECEIPTS) {
    const entry = entries.get(definition.file)
    if (!entry) continue
    sources.push({
      file: definition.file,
      section: definition.id,
      measured_at: definition.measured_at,
      sha256: entry.sha256,
    })
    const rows = parseRuntimeTable(entry.text)
    const summary = {
      id: definition.id,
      title: definition.title,
      measured_at: definition.measured_at,
      issue: definition.issue,
      source: { file: definition.file, sha256: entry.sha256, bytes: entry.bytes },
      source_url: `https://github.com/semalume/semalume-rs/blob/main/benchmarks/receipts/${definition.file}`,
    }
    const notMentioned = !entry.text.includes(definition.issue)
    if (notMentioned) parseProblems.push(`${definition.file}: missing issue reference ${definition.issue}`)
    for (const [key, spec] of Object.entries(definition.metrics)) {
      const value = spec.column
        ? aggregateColumnMetric(entry.text, spec)
        : (() => {
            const raw = rows.get(spec.label.toLowerCase())
            return raw === undefined ? null : parseRuntimeMetric(raw, spec.type)
          })()
      if (value === null) {
        parseProblems.push(`${definition.file}: missing or invalid metric "${spec.label}"`)
        continue
      }
      summary[key] = value
    }
    if (definition.caveat) summary.caveat = definition.caveat
    receipts.push(summary)
  }
  for (const definition of RUNTIME_CAPABILITY_RECEIPTS) {
    const entry = entries.get(definition.file)
    if (!entry) continue
    let json = null
    try {
      json = JSON.parse(entry.text)
    } catch (error) {
      parseProblems.push(`${definition.file}: invalid JSON: ${error.message}`)
      continue
    }
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      parseProblems.push(`${definition.file}: receipt is not a JSON object`)
      continue
    }
    const kindOk = json.kind === definition.kind
    if (!kindOk) parseProblems.push(`${definition.file}: kind ${JSON.stringify(json.kind)} != ${definition.kind}`)
    sources.push({
      file: definition.file,
      section: definition.id,
      kind: json.kind || null,
      kind_ok: kindOk,
      measured_at: definition.measured_at,
      sha256: entry.sha256,
    })
    capabilities.push(summarizeRuntimeCapability(definition, json, entry))
  }
  for (const file of RUNTIME_EXTRA_FILES) {
    const entry = entries.get(file)
    if (!entry) continue
    if (file.endsWith('.md') && !/^#\s+/.test(entry.text)) {
      parseProblems.push(`${file}: missing Markdown title`)
    }
  }

  return {
    section: {
      sources,
      receipts,
      capabilities,
    },
    checks: {
      runtime_receipts_present: missing.length === 0,
      runtime_receipts_recognized: unknown.length === 0,
      runtime_receipts_parse:
        parseProblems.length === 0 &&
        receipts.length === RUNTIME_RECEIPTS.length &&
        capabilities.length === RUNTIME_CAPABILITY_RECEIPTS.length,
    },
    problems: { missing, unknown, parse: parseProblems },
  }
}

function buildReceiptEvidence(receipts) {
  const benchmark = {}
  const benchmarkSources = []
  const conformanceSources = []
  for (const [id, definition] of Object.entries(BENCHMARK_RECEIPTS)) {
    const entry = receipts.entries.get(definition.file)
    const json = entry?.json || null
    if (entry) {
      benchmarkSources.push({
        file: definition.file,
        section: id,
        kind: json?.kind || null,
        kind_ok: !!json && json.kind === definition.kind,
        schema_version: json?.schema_version || null,
        measured_at: json?.generated_at || json?.measured_at || null,
        sha256: entry.sha256,
      })
    }
    if (id === 'competitive') benchmark.competitive = summarizeCompetitive(json)
    else if (id === 'warm') benchmark.warm = summarizeWarm(json)
    else if (id === 'engines') benchmark.engines = summarizeEngines(json)
    else if (id === 'incremental') benchmark.incremental = summarizeIncremental(json)
    else if (id === 'load_budget') benchmark.load_budget = summarizeLoadBudget(json)
    else if (id === 'adversarial') benchmark.adversarial = prune({ kind: json?.kind, case_count: num(json?.case_count) })
    else if (id === 'tailoring') benchmark.tailoring = prune({ kind: json?.kind, counts: json?.counts })
    else if (id === 'token_parity') benchmark.token_parity = prune({ kind: json?.kind, vectors: num(json?.vectors), languages: json?.languages, embedded_languages: json?.embedded_languages, tokens: num(json?.tokens), diagnostics: num(json?.diagnostics), checks: num(json?.checks), passed: num(json?.passed), failures: json?.failures })
    else if (id === 'token_digest') benchmark.token_digest = prune({ kind: json?.kind, languages: num(json?.languages), vectors: num(json?.vectors), valid_vectors: num(json?.valid_vectors), malformed_vectors: num(json?.malformed_vectors), shard_count: num(json?.shard_count), shard_vectors: json?.shard_vectors, skipped: num(json?.skipped), checks: num(json?.checks), passed: num(json?.passed), failures: json?.failures })
  }

  const suites = []
  const summaryMismatches = []
  for (const definition of CONFORMANCE_RECEIPTS) {
    const entry = receipts.entries.get(definition.file)
    const json = entry?.json
    const textEntry = receipts.entries.get(definition.txt)
    if (!json) {
      if (textEntry) summaryMismatches.push(`${definition.txt} present without ${definition.file}`)
      continue
    }
    const failures = Array.isArray(json.failures) ? json.failures : []
    const knownFailures = Array.isArray(json.known_failures)
      ? json.known_failures.length
      : (Number.isInteger(json.known_failures) ? json.known_failures : 0)
    const results = Array.isArray(json.results) ? json.results : []
    const failedResults = results.filter((result) => result && result.passed === false && result.known_issue !== true).length
    const failed = num(json.checks) !== null && num(json.passed) !== null ? json.checks - json.passed - knownFailures : failures.length
    const summary = parseConformanceSummary(textEntry?.text)
    if (textEntry) {
      if (!summary) summaryMismatches.push(`${definition.txt}: unparseable summary line`)
      else if (summary.count !== json.passed) {
        summaryMismatches.push(
          `${definition.txt}: ${summary.count} checks passed != ${json.passed} passed in ${definition.file}`,
        )
      }
    }
    conformanceSources.push({
      file: definition.file,
      section: definition.id,
      kind: json.kind,
      kind_ok: json.kind === definition.kind,
      schema_version: json.schema_version || null,
      measured_at: json.measured_at || json.generated_at || null,
      sha256: entry.sha256,
    })
    suites.push(
      prune({
        id: definition.id,
        kind: json.kind,
        tool: json.tool,
        checks: num(json.checks),
        passed: num(json.passed),
        failed,
        failure_records: failures.length,
        failed_results: failedResults,
        pass: num(json.checks) !== null && json.checks === json.passed + knownFailures && failures.length === 0 && failedResults === 0,
        target: prune({
          lsp_target: json.lsp_target,
          lsp319_gated: typeof json.lsp319_gated === 'boolean' ? json.lsp319_gated : null,
          protocol: json.protocol,
          protocol_version: json.protocol_version,
          language: json.language,
          profile: json.profile,
        }),
        summary: textEntry?.text || null,
        source: definition.file,
        source_sha256: entry.sha256,
      }),
    )
  }
  for (const definition of CONFORMANCE_DETAIL_RECEIPTS) {
    const entry = receipts.entries.get(definition.file)
    const json = entry?.json
    if (!json) continue
    conformanceSources.push({
      file: definition.file,
      section: definition.id,
      kind: json.kind,
      kind_ok: json.kind === definition.kind,
      schema_version: json.schema_version || null,
      measured_at: json.measured_at || json.generated_at || null,
      sha256: entry.sha256,
    })
  }

  const totals = {
    suites: suites.length,
    checks: suites.reduce((sum, suite) => sum + (suite.checks || 0), 0),
    passed: suites.reduce((sum, suite) => sum + (suite.passed || 0), 0),
    failed: suites.reduce((sum, suite) => sum + (suite.failed || 0), 0),
  }
  totals.pass = suites.length === CONFORMANCE_RECEIPTS.length && suites.every((suite) => suite.pass)

  const samples = collectSampleEntries(receipts)
  const sampleMismatches = samples.filter((entry) => num(entry.iterations) === null || entry.samples !== entry.iterations)
  const inputMismatches = collectInputMismatches(receipts)
  const missing = EXPECTED_RECEIPT_FILES.filter((file) => !receipts.entries.has(file))
  const unknown = receipts.files.filter((file) => !EXPECTED_RECEIPT_FILES.includes(file))
  const loadBudget = receiptJson(receipts, BENCHMARK_RECEIPTS.load_budget.file)
  const sources = [...benchmarkSources, ...conformanceSources]

  return {
    benchmarks: {
      sources: benchmarkSources,
      ...benchmark,
    },
    conformance: {
      sources: conformanceSources,
      suites,
      totals,
    },
    evidenceChecks: {
      grammars_receipts_present: missing.length === 0 && receipts.problems.length === 0,
      grammars_receipts_recognized: unknown.length === 0,
      grammars_receipts_kinds_match: sources.every((source) => source.kind_ok),
      conformance_suites_pass: totals.pass,
      conformance_txt_summaries_match: summaryMismatches.length === 0,
      benchmark_samples_match_iterations: samples.length > 0 && sampleMismatches.length === 0,
      benchmark_inputs_consistent: inputMismatches.length === 0,
      load_budget_token_parity:
        loadBudget?.token_parity?.verified === true &&
        num(loadBudget.token_parity.languages) === num(loadBudget.runtime_artifact?.files),
    },
    evidenceProblems: {
      missing,
      unknown,
      parse: receipts.problems,
      sampleMismatches,
      inputMismatches,
      summaryMismatches,
    },
  }
}

function buildReceipts(options = {}) {
  const registry = loadRegistry(siteRoot)
  const snapshot = loadPlaygroundSnapshot(siteRoot)
  const metadata = readJsonFile(metadataPath, 'data-distribution metadata')
  const published = existsSync(publishedPath) ? readJsonFile(publishedPath, 'published-bundles lock') : null
  const receiptsDir = options.receiptsDir || grammarsReceiptsDir

  const languages = latestLanguageArtifacts(registry)
  const themes = latestThemeArtifacts(registry)
  const languageIds = new Set(languages.map((artifact) => artifact.id))

  // Grammar profiles: read the small package objects once.
  let grammarEntries = 0
  let multiEntryLanguages = 0
  let corpusReferences = 0
  let aliasCount = 0
  let declaredLicenses = new Map()
  for (const artifact of languages) {
    let pkg = null
    try {
      pkg = readArtifactJson(dataDir, artifact, 'package')
    } catch {
      continue
    }
    const entries = Array.isArray(pkg.entries) ? pkg.entries.length : 0
    grammarEntries += entries
    if (entries > 1) multiEntryLanguages += 1
    if (typeof pkg.corpus === 'string' && pkg.corpus.length > 0) corpusReferences += 1
    if (Array.isArray(pkg.aliases)) aliasCount += pkg.aliases.length
    const pkgLicenses = Array.isArray(pkg.license)
      ? pkg.license
      : typeof pkg.license === 'string' && pkg.license.length
        ? [pkg.license]
        : []
    for (const license of pkgLicenses) {
      declaredLicenses.set(license, (declaredLicenses.get(license) || 0) + 1)
    }
  }
  const embeddedEdges = languages.reduce(
    (sum, artifact) => sum + (Array.isArray(artifact.embedded) ? artifact.embedded.length : 0),
    0,
  )
  const languagesWithEmbedded = languages.filter(
    (artifact) => Array.isArray(artifact.embedded) && artifact.embedded.length > 0,
  ).length

  // Theme media coverage from the theme objects.
  let selectorsTotal = 0
  let htmlThemes = 0
  let printThemes = 0
  let ansiThemes = 0
  for (const artifact of themes) {
    let theme = null
    try {
      theme = readArtifactJson(dataDir, artifact, 'theme')
    } catch {
      continue
    }
    const media = theme.media || {}
    if (media.html !== undefined) htmlThemes += 1
    if (media.print !== undefined || media.pdf !== undefined) printThemes += 1
    if (media.ansi !== undefined) ansiThemes += 1
    if (Array.isArray(theme.selectors)) selectorsTotal += theme.selectors.length
  }
  const themeMeta = new Map((snapshot.meta.themes || []).map((entry) => [entry.id, entry]))
  const darkThemes = themes.filter((artifact) => {
    const meta = themeMeta.get(artifact.id)
    return meta ? meta.dark !== false : true
  }).length

  // Provenance aggregates.
  const upstreams = countBy(registry.provenance || [], (entry) => entry.provenance && entry.provenance.upstream)
  const portedDates = (registry.provenance || [])
    .map((entry) => entry.provenance && entry.provenance.ported_at)
    .filter((value) => typeof value === 'string' && value.length > 0)
    .sort()
  const latestPortedAt = portedDates.length ? portedDates[portedDates.length - 1] : null

  // Checks: recompute the digests the site claims to verify.
  const indexBytes = readFileSync(join(dataDir, 'index.json'))
  const registrySha = sha256Tag(indexBytes)
  const vocabBytes = Buffer.from(readVocabularyText(siteRoot, registry), 'utf8')
  const vocabSha = sha256Tag(vocabBytes)
  const vocabObjectBytes = readFileSync(objectPathFor(dataDir, vocabularyArtifact(registry), 'vocabulary'))
  const vocabObjectSha = sha256Tag(vocabObjectBytes)

  const bundleChecks = (metadata.bundles || []).map((bundle) => {
    const manifestPath = join(dataDir, 'bundles', bundle.bundle_version, 'semalume.bundle.json')
    const tarballPath = join(dataDir, 'bundles', `${bundle.bundle_version}.tar.gz`)
    const manifestBytes = existsSync(manifestPath) ? readFileSync(manifestPath) : null
    const tarballBytes = existsSync(tarballPath) ? readFileSync(tarballPath) : null
    const manifestJson = manifestBytes ? JSON.parse(manifestBytes.toString('utf8')) : null
    const locked = published ? (published.bundles || []).find((entry) => entry.bundle_version === bundle.bundle_version) : null
    return {
      bundle_version: bundle.bundle_version,
      checksum: bundle.checksum,
      manifest_sha256: manifestBytes ? sha256Tag(manifestBytes) : null,
      tarball_sha256: tarballBytes ? sha256Tag(tarballBytes) : null,
      tarball_bytes: tarballBytes ? tarballBytes.length : null,
      manifest_checksum_ok: !!manifestJson && manifestJson.checksum === bundle.checksum,
      manifest_sha256_ok: !!manifestBytes && sha256Tag(manifestBytes) === bundle.manifest.sha256,
      tarball_sha256_ok: !!tarballBytes && sha256Tag(tarballBytes) === bundle.tarball.sha256,
      locked: !!locked,
      locked_ok:
        !!locked &&
        locked.checksum === bundle.checksum &&
        locked.manifest_sha256 === bundle.manifest.sha256 &&
        locked.tarball_sha256 === bundle.tarball.sha256,
    }
  })

  const samplesCount = Object.keys(snapshot.samples || {}).filter(
    (id) => languageIds.has(id) && typeof snapshot.samples[id] === 'string' && snapshot.samples[id].length > 0,
  ).length

  const wasmPath = join(siteRoot, 'public', 'playground', 'wasm', 'semalume_ts_bg.wasm')
  const wasmBytes = existsSync(wasmPath) ? readFileSync(wasmPath) : null

  const evidence = buildReceiptEvidence(loadGrammarsReceipts(receiptsDir))
  const runtime = loadRuntimeReceipts(options.runtimeReceiptsDir || runtimeReceiptsDir)

  const checks = {
    registry_sha256_matches_metadata: metadata.registry && metadata.registry.sha256 === registrySha,
    vocabulary_sha256_matches_registry:
      registry.vocabulary && registry.vocabulary.sha256 === vocabObjectSha && vocabSha === vocabObjectSha,
    bundles_checksum_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.manifest_checksum_ok),
    bundles_manifest_sha256_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.manifest_sha256_ok),
    bundles_tarball_sha256_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.tarball_sha256_ok),
    published_bundles_locked: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.locked_ok),
    samples_within_registry: Object.keys(snapshot.samples || {}).every((id) => languageIds.has(id)),
    ...evidence.evidenceChecks,
    ...runtime.checks,
  }
  const checksPass = Object.values(checks).every(Boolean)

  const receipts = {
    kind: 'semalume.site-receipts',
    schema_version: '1.2.0',
    registry: {
      version: registry.registry_version || null,
      schema_version: registry.schema_version || null,
      sha256: registrySha,
      artifact_count: registry.artifacts.length,
      counts: countKinds(registry.artifacts),
      licenses: sortByKey(metadata.licenses || [], 'id'),
      provenance_count: (registry.provenance || []).length,
      provenance_upstreams: upstreams,
      latest_ported_at: latestPortedAt,
      vocabulary_version: registry.vocabulary_version || null,
      vocabulary_sha256: registry.vocabulary ? registry.vocabulary.sha256 : null,
    },
    bundles: bundleChecks.map((bundle) => ({
      bundle_version: bundle.bundle_version,
      checksum: bundle.checksum,
      manifest_sha256: bundle.manifest_sha256,
      tarball_sha256: bundle.tarball_sha256,
      tarball_bytes: bundle.tarball_bytes,
      locked: bundle.locked_ok,
    })),
    grammar_profiles: {
      languages: languages.length,
      languages_with_embedded: languagesWithEmbedded,
      embedded_edges: embeddedEdges,
      grammar_entries: grammarEntries,
      languages_with_multiple_entries: multiEntryLanguages,
      corpus_references: corpusReferences,
      aliases: aliasCount,
      declared_licenses: sortByKey(
        [...declaredLicenses.entries()].map(([id, count]) => ({ id, count })),
        'id',
      ),
    },
    themes: {
      count: themes.length,
      dark: darkThemes,
      light: themes.length - darkThemes,
      with_html: htmlThemes,
      with_print: printThemes,
      with_ansi: ansiThemes,
      selectors_total: selectorsTotal,
      swatches: (snapshot.meta.themes || []).reduce(
        (sum, entry) => sum + (Array.isArray(entry.swatches) ? entry.swatches.length : 0),
        0,
      ),
    },
    playground: {
      languages: snapshot.languages.length,
      themes: snapshot.themes.length,
      samples: samplesCount,
      meta_registry_version: snapshot.meta.registry_version || null,
    },
    wasm: wasmBytes
      ? { bytes: wasmBytes.length, sha256: sha256Tag(wasmBytes) }
      : { bytes: 0, sha256: null },
    benchmarks: evidence.benchmarks,
    conformance: evidence.conformance,
    runtime_optimizations: runtime.section,
    checks,
    checks_pass: checksPass,
  }
  if (!checksPass && Object.values(evidence.evidenceProblems).some((list) => list.length > 0)) {
    console.error('grammars receipt evidence problems:', JSON.stringify(evidence.evidenceProblems, null, 2))
  }
  if (!checksPass && Object.values(runtime.problems).some((list) => list.length > 0)) {
    console.error('runtime receipt evidence problems:', JSON.stringify(runtime.problems, null, 2))
  }
  return receipts
}

function parseOptions(argv) {
  const options = { check: false, receiptsDir: null, runtimeReceiptsDir: null, outputPath: null, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') options.check = true
    else if (arg === '--receipts-dir') options.receiptsDir = resolve(argv[++index])
    else if (arg === '--runtime-receipts-dir') options.runtimeReceiptsDir = resolve(argv[++index])
    else if (arg === '--output') options.outputPath = resolve(argv[++index])
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function main(argv) {
  const options = parseOptions(argv)
  if (options.help) {
    console.log(
      'usage: build-status-receipts.mjs [--check] [--receipts-dir DIR] [--runtime-receipts-dir DIR] [--output FILE]',
    )
    return 0
  }
  const outputPath = options.outputPath || receiptsPath
  const receipts = buildReceipts({
    receiptsDir: options.receiptsDir,
    runtimeReceiptsDir: options.runtimeReceiptsDir,
  })
  const text = JSON.stringify(receipts, null, 2) + '\n'
  if (options.check) {
    const existing = existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : null
    if (existing !== text) {
      console.error(
        `site receipts are stale; run \`node scripts/build-status-receipts.mjs\` (source snapshots: ${options.receiptsDir || grammarsReceiptsDir}, ${options.runtimeReceiptsDir || runtimeReceiptsDir})`,
      )
      return 1
    }
    if (!receipts.checks_pass) {
      console.error('site receipt checks failed:', JSON.stringify(receipts.checks))
      return 1
    }
    console.log('site receipts up to date and checks pass')
    return 0
  }
  writeFileSync(outputPath, text)
  if (!receipts.checks_pass) {
    console.error('site receipt checks failed:', JSON.stringify(receipts.checks))
    return 1
  }
  console.log(
    `site receipts: ${receipts.registry.counts.languages} languages, ${receipts.registry.counts.themes} themes, ` +
      `${receipts.conformance.totals.passed}/${receipts.conformance.totals.checks} conformance checks in ` +
      `${receipts.conformance.totals.suites} suites, ` +
      `${receipts.benchmarks.sources.length + receipts.conformance.sources.length + receipts.runtime_optimizations.sources.length} receipt snapshots, ` +
      `checks pass → ${outputPath}`,
  )
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error(`build-status-receipts: error: ${error.message}`)
  process.exitCode = 1
}
