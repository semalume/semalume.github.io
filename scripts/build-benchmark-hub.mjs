#!/usr/bin/env node
// build-benchmark-hub.mjs — generates the /benchmarks comparison hub dataset
// from the checked-in receipt snapshots and publishes downloadable copies of
// every receipt under public/receipts/.
//
//   node scripts/build-benchmark-hub.mjs          write hub data + receipts
//   node scripts/build-benchmark-hub.mjs --check  fail when any output drifts
//
// Inputs (checked in, already drift-gated):
//   src/data/site-receipts.json        summarised benchmarks/conformance receipts
//   src/data/grammars-receipts/*       raw grammars benchmark + conformance receipts
//   src/data/runtime-receipts/*        raw semalume-rs optimization receipts
//   src/data/adoption-metrics.json     adoption snapshot (published as a receipt)
//   src/data/data-distribution.json    published bundle metadata
//
// Outputs (deterministic, committed):
//   src/data/benchmark-hub.json        normalised comparison dataset for /benchmarks
//   public/receipts/<file>             byte-identical downloadable receipt copies
//   public/receipts/index.json         receipt manifest (label, section, sha256, bytes)
//
// The hub never invents numbers. Every measurement comes from the receipts, the
// quiet-host label is copied from the competitive receipt's machine block, and
// comparison axes without a checked-in receipt are published as explicit
// `no-receipt` entries instead of guessed values.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')

const DEFAULTS = {
  siteReceipts: join(siteRoot, 'src', 'data', 'site-receipts.json'),
  receiptsDir: join(siteRoot, 'src', 'data', 'grammars-receipts'),
  runtimeReceiptsDir: join(siteRoot, 'src', 'data', 'runtime-receipts'),
  adoption: join(siteRoot, 'src', 'data', 'adoption-metrics.json'),
  dataDistribution: join(siteRoot, 'src', 'data', 'data-distribution.json'),
  output: join(siteRoot, 'src', 'data', 'benchmark-hub.json'),
  publicDir: join(siteRoot, 'public'),
}

const GRAMMARS_RECEIPT_URL = 'https://github.com/semalume/grammars/blob/main/receipts/'
const RUNTIME_RECEIPT_URL = 'https://github.com/semalume/semalume-rs/blob/main/benchmarks/receipts/'
const ADOPTION_RECEIPT_FILE = 'adoption-metrics.json'
const ADOPTION_SOURCE_URL =
  'https://github.com/semalume/semalume.github.io/blob/main/src/data/adoption-metrics.json'

// Human labels for every receipt file published for download. Adding a receipt
// snapshot without a label is a deliberate change here first: an unlabelled
// file fails the build instead of shipping an anonymous download.
const RECEIPT_LABELS = {
  'benchmark-competitive.json': { label: 'Competitive tokenization benchmark', section: 'benchmark', source: 'grammars' },
  'benchmark-warm.json': { label: 'Warm in-process tokenization benchmark', section: 'benchmark', source: 'grammars' },
  'benchmark-json.json': { label: 'In-process engine comparison benchmark', section: 'benchmark', source: 'grammars' },
  'incremental-benchmark.json': { label: 'Incremental reparse benchmark', section: 'benchmark', source: 'grammars' },
  'load-budget.json': { label: 'Runtime payload budget receipt', section: 'benchmark', source: 'grammars' },
  'token-stream-parity.json': { label: 'Token-stream parity receipt', section: 'parity', source: 'grammars' },
  'token-stream-digest-parity.json': { label: 'Full-registry digest parity receipt', section: 'parity', source: 'grammars' },
  'adversarial-tokens.json': { label: 'Adversarial token cases receipt', section: 'parity', source: 'grammars' },
  'tailoring-wave-verification.json': { label: 'Tailoring wave verification receipt', section: 'parity', source: 'grammars' },
  'format-conformance.json': { label: 'Format conformance receipt', section: 'conformance', source: 'grammars' },
  'format-conformance.txt': { label: 'Format conformance summary', section: 'conformance', source: 'grammars' },
  'lsp-conformance.json': { label: 'LSP conformance receipt', section: 'conformance', source: 'grammars' },
  'lsp-conformance.txt': { label: 'LSP conformance summary', section: 'conformance', source: 'grammars' },
  'semantic-lint-conformance.json': { label: 'Semantic-lint conformance receipt', section: 'conformance', source: 'grammars' },
  'semantic-lint-conformance.txt': { label: 'Semantic-lint conformance summary', section: 'conformance', source: 'grammars' },
  'navigation-conformance.json': { label: 'Navigation conformance receipt', section: 'conformance', source: 'grammars' },
  'navigation-conformance.txt': { label: 'Navigation conformance summary', section: 'conformance', source: 'grammars' },
  'smp-conformance.json': { label: 'SMP conformance receipt', section: 'conformance', source: 'grammars' },
  'smp-conformance.txt': { label: 'SMP conformance summary', section: 'conformance', source: 'grammars' },
  'format-differential.json': { label: 'Format differential receipt', section: 'conformance', source: 'grammars' },
  'format-differential.txt': { label: 'Format differential summary', section: 'conformance', source: 'grammars' },
  'format-parity.json': { label: 'Cross-runtime format parity receipt', section: 'conformance', source: 'grammars' },
  'format-parity.txt': { label: 'Cross-runtime format parity summary', section: 'conformance', source: 'grammars' },
  'format-property.json': { label: 'Format property receipt', section: 'conformance', source: 'grammars' },
  'format-property.txt': { label: 'Format property summary', section: 'conformance', source: 'grammars' },
  'language-capability-matrix.json': { label: 'Language capability matrix receipt', section: 'conformance', source: 'grammars' },
  '2026-12-27-binding-index.md': { label: 'Binding lookup index optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-27-parallel-batch.md': { label: 'Parallel batch tokenize optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-27-precompile.md': { label: 'Precompile PARG plans optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-28-compiled-json.md': { label: 'Compiled JSON backend optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-28-compiled-plan.md': { label: 'Shared compiled-plan runtime optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-29-compiled-plan-specialization.md': { label: 'Compiled-plan specialization optimization receipt', section: 'runtime-optimization', source: 'runtime' },
  '2026-12-31-memory-budget.md': { label: 'Memory budget receipt', section: 'runtime-optimization', source: 'runtime' },
  'agent-code-intelligence.json': { label: 'Agent code-intelligence benchmark receipt', section: 'benchmark', source: 'runtime' },
  'memory-budget.json': { label: 'Memory budget machine receipt', section: 'runtime-optimization', source: 'runtime' },
  'streaming-benchmark.json': { label: 'Streaming tokenization equivalence receipt', section: 'benchmark', source: 'runtime' },
  [ADOPTION_RECEIPT_FILE]: { label: 'Adoption metrics snapshot', section: 'adoption', source: 'site' },
}

const SECTION_ORDER = ['benchmark', 'parity', 'conformance', 'runtime-optimization', 'adoption']

const PEER_LABELS = {
  pygments: 'Pygments',
  rouge: 'Rouge',
  tree_sitter: 'tree-sitter',
  shiki: 'Shiki',
  syntect: 'Syntect',
  pierre: '@pierre/highlights (WASM SIMD)',
  rill: '@2018kguo/rill-highlight (WASM)',
}

const ENGINE_LABELS = {
  rust: 'Semalume Rust engine',
  'ruby-magnus': 'Semalume Ruby (Magnus)',
  'python-pyo3': 'Semalume Python (PyO3)',
  'typescript-wasm': 'Semalume TypeScript/wasm',
  rouge: 'Rouge',
  pygments: 'Pygments',
  'prism-ruby': 'Prism (Ruby)',
  prismjs: 'Prism (JS)',
  'tree-sitter-json': 'tree-sitter',
  'lezer-json': 'Lezer',
}

const METHOD_LABELS = {
  usr_bin_time: {
    label: '/usr/bin/time child process',
    detail: 'Child-process wall time with peak RSS captured by /usr/bin/time when available.',
  },
  in_process_warm: {
    label: 'In-process warm',
    detail: 'Engine or lexer loaded once and warmed up, then timed in-process.',
  },
  fresh_process_per_run: {
    label: 'Fresh process per run',
    detail: 'A new CLI process started for each timed run.',
  },
}

const sha256Tag = (bytes) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

function parseArgs(argv) {
  const options = { ...DEFAULTS, check: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') options.check = true
    else if (arg === '--site-receipts') options.siteReceipts = resolve(argv[++index])
    else if (arg === '--receipts-dir') options.receiptsDir = resolve(argv[++index])
    else if (arg === '--runtime-receipts-dir') options.runtimeReceiptsDir = resolve(argv[++index])
    else if (arg === '--adoption') options.adoption = resolve(argv[++index])
    else if (arg === '--data-distribution') options.dataDistribution = resolve(argv[++index])
    else if (arg === '--output') options.output = resolve(argv[++index])
    else if (arg === '--public-dir') options.publicDir = resolve(argv[++index])
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`unknown argument: ${arg}`)
  }
  return options
}

function readJson(path, label) {
  let bytes
  try {
    bytes = readFileSync(path)
  } catch {
    throw new Error(`${label} not found: ${path}`)
  }
  return { bytes, json: JSON.parse(bytes.toString('utf8')) }
}

function listFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null)

function methodInfo(method) {
  if (!method) return { method: null, method_label: null, method_detail: null }
  const known = METHOD_LABELS[method]
  return {
    method,
    method_label: known ? known.label : method,
    method_detail: known ? known.detail : null,
  }
}

function memoryOf(entry) {
  if (!entry || typeof entry !== 'object') return null
  if (typeof entry.peak_rss_bytes === 'number') return { bytes: entry.peak_rss_bytes, kind: 'peak_rss' }
  if (typeof entry.rss_bytes === 'number') return { bytes: entry.rss_bytes, kind: 'rss_snapshot' }
  return null
}

function timingFields(entry) {
  if (!entry || typeof entry !== 'object') return {}
  return {
    median_ms: num(entry.median_ms),
    p50_ms: num(entry.p50_ms),
    p95_ms: num(entry.p95_ms),
    p99_ms: num(entry.p99_ms),
    min_ms: num(entry.min_ms),
    max_ms: num(entry.max_ms),
    tokens: num(entry.tokens),
    chunk_bytes: num(entry.chunk_bytes),
    chunks: num(entry.chunks),
    wasm_linear_memory_bytes: num(entry.wasm_linear_memory_bytes),
    wasm_linear_memory_peak_bytes: num(entry.wasm_linear_memory_peak_bytes),
    wasm_linear_memory_pages: num(entry.wasm_linear_memory_pages),
    tokens_per_second: num(entry.tokens_per_second),
    mb_per_second: num(entry.mb_per_second),
  }
}

function collectMethodKeys(rows) {
  const keys = new Set()
  for (const row of rows) {
    if (row.semalume?.method) keys.add(row.semalume.method)
    for (const peer of row.peers || []) if (peer.method) keys.add(peer.method)
  }
  return keys
}

function buildFreshProcessRows(competitive) {
  const peerOrder = ['pygments', 'rouge', 'tree_sitter', 'shiki', 'syntect', 'pierre', 'rill']
  return (competitive?.tokenize || []).map((row) => {
    const references = row.references || []
    const byId = new Map(references.map((reference) => [reference.id, reference]))
    const skippedById = new Map((row.skipped || []).map((entry) => [entry.id, entry.reason]))
    const semalume = row.semalume || null
    return {
      language: row.language,
      scope: row.scope,
      input_bytes: num(row.input_bytes),
      input_sha256: row.input_sha256 || null,
      tokens: num(row.tokens),
      semalume: semalume
        ? {
            engine: semalume.engine || null,
            kind: semalume.kind || null,
            ...timingFields(semalume),
            ...methodInfo(semalume.method),
            memory: memoryOf(semalume),
          }
        : null,
      peers: peerOrder.map((id) => {
        const reference = byId.get(id)
        if (!reference) {
          return {
            id,
            label: PEER_LABELS[id] || id,
            skipped: true,
            reason: skippedById.get(id) || 'not recorded in receipt',
          }
        }
        return {
          id,
          label: PEER_LABELS[id] || id,
          skipped: false,
          engine: reference.engine || null,
          kind: reference.kind || null,
          ...timingFields(reference),
          ...methodInfo(reference.method),
          memory: memoryOf(reference),
          speedup_vs_semalume: num(row.speedups?.[`vs_${id}`]),
        }
      }),
      skipped: (row.skipped || []).map((entry) => ({ id: entry.id, label: PEER_LABELS[entry.id] || entry.id, reason: entry.reason })),
    }
  })
}

function buildWarmRows(warm) {
  const peerOrder = ['pygments', 'rouge']
  return (warm?.languages || []).map((row) => ({
    language: row.language,
    input_bytes: num(row.input_bytes),
    input_sha256: row.input_sha256 || null,
    tokens: num(row.tokens),
    semalume: row.rust
      ? {
          kind: row.rust.kind || null,
          ...timingFields(row.rust),
          method: 'in_process_warm',
          method_label: 'Rust in-process warm',
          method_detail: 'Rust engine (examples/tokenize_bench) in-process on the shared corpus input.',
        }
      : null,
    peers: peerOrder.map((id) => {
      const peer = row[id]
      if (!peer) return { id, label: PEER_LABELS[id] || id, skipped: true, reason: 'not recorded in receipt' }
      return {
        id,
        label: PEER_LABELS[id] || id,
        skipped: false,
        kind: peer.kind || null,
        ...timingFields(peer),
        ...methodInfo(peer.method || 'in_process_warm'),
        speedup_vs_semalume: num(row.speedups?.[`vs_${id}`]),
      }
    }),
  }))
}

function buildEngineRows(engines) {
  return (engines?.results || []).map((result) => ({
    id: result.id,
    label: ENGINE_LABELS[result.id] || result.engine || result.id,
    engine: result.engine || null,
    kind: result.kind || null,
    per_iteration_us: num(result.per_iteration_us),
    tokens: num(result.tokens),
    ratio_vs_rust: num(result.ratio_vs_rust),
  }))
}

function buildMemoryRows(freshRows) {
  return freshRows.map((row) => ({
    language: row.language,
    scope: row.scope,
    input_bytes: row.input_bytes,
    semalume: row.semalume?.memory || null,
    peers: (row.peers || []).map((peer) => ({
      id: peer.id,
      label: peer.label,
      skipped: peer.skipped,
      memory: peer.memory || null,
    })),
  }))
}

function buildReceiptDownloads(options, siteReceipts) {
  const known = new Map()
  for (const source of siteReceipts.benchmarks?.sources || []) {
    known.set(source.file, { kind: source.kind, measured_at: source.measured_at || null })
  }
  for (const source of siteReceipts.conformance?.sources || []) {
    known.set(source.file, { kind: source.kind, measured_at: source.measured_at || null })
  }
  for (const source of siteReceipts.runtime_optimizations?.sources || []) {
    known.set(source.file, { kind: 'semalume.runtime-optimization-receipt', measured_at: source.measured_at || null })
  }
  known.set(ADOPTION_RECEIPT_FILE, {
    kind: 'semalume.adoption-metrics',
    measured_at: readJson(options.adoption, 'adoption metrics snapshot').json.generated_at || null,
  })

  const entries = []
  const add = (file, bytes, sourceDir) => {
    const meta = RECEIPT_LABELS[file]
    if (!meta) throw new Error(`receipt file has no download label: ${file} (${sourceDir})`)
    const extra = known.get(file) || {}
    const sourceUrl =
      meta.source === 'grammars'
        ? `${GRAMMARS_RECEIPT_URL}${file}`
        : meta.source === 'runtime'
          ? `${RUNTIME_RECEIPT_URL}${file}`
          : ADOPTION_SOURCE_URL
    entries.push({
      file,
      path: `/receipts/${file}`,
      label: meta.label,
      section: meta.section,
      source: meta.source,
      kind: extra.kind || (file.endsWith('.txt') ? 'text/plain' : null),
      measured_at: extra.measured_at || null,
      bytes: bytes.length,
      sha256: sha256Tag(bytes),
      source_url: sourceUrl,
    })
  }

  const grammarsFiles = listFiles(options.receiptsDir)
  for (const file of grammarsFiles) {
    if (!RECEIPT_LABELS[file] || RECEIPT_LABELS[file].source !== 'grammars') {
      throw new Error(`unrecognised grammars receipt file (add a label in build-benchmark-hub.mjs): ${file}`)
    }
    add(file, readFileSync(join(options.receiptsDir, file)), 'grammars')
  }
  const runtimeFiles = listFiles(options.runtimeReceiptsDir)
  for (const file of runtimeFiles) {
    if (!RECEIPT_LABELS[file] || RECEIPT_LABELS[file].source !== 'runtime') {
      throw new Error(`unrecognised runtime receipt file (add a label in build-benchmark-hub.mjs): ${file}`)
    }
    add(file, readFileSync(join(options.runtimeReceiptsDir, file)), 'runtime')
  }
  const adoption = readJson(options.adoption, 'adoption metrics snapshot')
  if (adoption.json.kind !== 'semalume.adoption-metrics') {
    throw new Error(`adoption metrics snapshot has unexpected kind ${JSON.stringify(adoption.json.kind)}`)
  }
  add(ADOPTION_RECEIPT_FILE, adoption.bytes, 'site')

  entries.sort((a, b) => {
    const order = SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section)
    if (order !== 0) return order
    return a.file < b.file ? -1 : a.file > b.file ? 1 : 0
  })
  return entries
}

function readJsonIfExists(path) {
  if (!existsSync(path)) return null
  return readJson(path, `receipt ${path}`).json
}

function buildAgentRows(agent) {
  return (agent?.tasks || []).map((task) => ({
    name: task.name || null,
    question: task.question || null,
    semalume_correct: typeof task.semalume?.correct === 'boolean' ? task.semalume.correct : null,
    baseline_correct: typeof task.baseline?.correct === 'boolean' ? task.baseline.correct : null,
    semalume_tool_calls: num(task.semalume?.tool_calls),
    baseline_tool_calls: num(task.baseline?.tool_calls),
    semalume_context_bytes: num(task.semalume?.context_bytes),
    baseline_context_bytes: num(task.baseline?.context_bytes),
    semalume_estimated_tokens: num(task.semalume?.estimated_tokens),
    baseline_estimated_tokens: num(task.baseline?.estimated_tokens),
    semalume_median_us: num(task.median_us?.semalume),
    baseline_median_us: num(task.median_us?.baseline),
  }))
}

function buildPendingAxes(siteReceipts, freshRows = [], competitive = {}, agent = null) {
  const engines = siteReceipts.benchmarks?.engines || {}
  const hasWasmRuntime = (engines.results || []).some((result) => result.id === 'typescript-wasm')
  const freshPeers = new Set(
    freshRows.flatMap((row) => (row.peers || []).filter((peer) => !peer.skipped).map((peer) => peer.id)),
  )
  const wasmPeers = ['pierre', 'rill'].filter((id) => freshPeers.has(id))
  const streamingLanguages = Object.keys(competitive.streaming || {})
  const agentRows = buildAgentRows(agent)
  const hasAgent = agentRows.length > 0
  return [
    {
      id: 'wasm_simd_lexers',
      label: 'WASM SIMD lexer peers',
      group: wasmPeers.length > 0 ? 'Measured peers' : 'Pending comparison',
      status: wasmPeers.length > 0 ? 'measured' : 'no-receipt',
      peers: wasmPeers,
      receipts: wasmPeers.length > 0 ? ['benchmark-competitive.json'] : [],
      detail:
        wasmPeers.length > 0
          ? 'Checked-in quiet-host competitive receipt measures @pierre/highlights (WASM SIMD) and @2018kguo/rill-highlight alongside the standard peers, with WASM linear-memory high-water marks and bundle bytes recorded. ' +
            (hasWasmRuntime
              ? 'Semalume’s own TypeScript/wasm runtime is measured as typescript-wasm in the in-process engine and four-runtime receipts.'
              : 'Semalume’s TypeScript/wasm runtime is not present in the engine receipt.')
          : 'No checked-in receipt benchmarks third-party WASM SIMD lexers, so this hub publishes no numbers for them. ' +
            (hasWasmRuntime
              ? 'Semalume’s own TypeScript/wasm runtime is measured as typescript-wasm in the in-process engine and four-runtime receipts.'
              : 'Semalume’s TypeScript/wasm runtime is not present in the engine receipt either.'),
    },
    {
      id: 'streaming_workloads',
      label: 'Streaming workloads',
      group: streamingLanguages.length > 0 ? 'Measured workloads' : 'Pending comparison',
      status: streamingLanguages.length > 0 ? 'measured' : 'no-receipt',
      peers: streamingLanguages.length > 0 ? ['pierre', 'rill', 'shiki', 'pygments', 'rouge'] : [],
      receipts: streamingLanguages.length > 0 ? ['benchmark-competitive.json'] : [],
      detail:
        streamingLanguages.length > 0
          ? `Checked-in quiet-host competitive receipt measures chunked LLM-fence streaming workloads for ${streamingLanguages.join(', ')}: per-chunk latency, TTFT, round totals, throughput and memory across Semalume runtimes and peers.`
          : 'No checked-in receipt measures chunked or streaming tokenization latency, memory, or throughput. ' +
            'The receipts currently cover whole-document tokenization, incremental reparse, and warm/cold startup.',
    },
    {
      id: 'agent_workloads',
      label: 'Agent workloads',
      group: hasAgent ? 'Measured workloads' : 'Pending comparison',
      status: hasAgent ? 'measured' : 'no-receipt',
      peers: hasAgent ? ['grep_baseline'] : [],
      receipts: hasAgent ? ['agent-code-intelligence.json'] : [],
      detail: hasAgent
        ? `Checked-in agent code-intelligence receipt measures ${agentRows.length} tasks against a grep-style baseline, including workspace/document symbols, exact references, and a byte-budgeted MCP context window: answer correctness, tool calls, context bytes, estimated tokens and median latency.`
        : 'No checked-in receipt measures end-to-end agent workload latency, token-budget behavior, or context assembly. ' +
          'Protocol correctness for MCP, SMP, and LSP is covered by conformance receipts, not workload benchmarks.',
    },
  ]
}

function buildHub(options) {
  const site = readJson(options.siteReceipts, 'site receipts')
  const siteReceipts = site.json
  if (siteReceipts.checks_pass !== true) {
    throw new Error('site receipts checks did not pass; refusing to publish benchmark hub claims')
  }
  const distribution = readJson(options.dataDistribution, 'data distribution metadata').json

  const benchmarks = siteReceipts.benchmarks || {}
  const competitive = benchmarks.competitive || {}
  const warm = benchmarks.warm || {}
  const engines = benchmarks.engines || {}
  const incremental = benchmarks.incremental || {}
  const loadBudget = benchmarks.load_budget || {}
  const conformance = siteReceipts.conformance || {}
  const runtimeOptimizations = siteReceipts.runtime_optimizations || { sources: [], receipts: [] }
  const agentReceipt = readJsonIfExists(join(options.runtimeReceiptsDir, 'agent-code-intelligence.json'))
  const agentRows = buildAgentRows(agentReceipt)

  const freshRows = buildFreshProcessRows(competitive)
  const warmRows = buildWarmRows(warm)
  const engineRows = buildEngineRows(engines)
  const memoryRows = buildMemoryRows(freshRows)
  const methodKeys = collectMethodKeys([...freshRows, ...warmRows])
  const methodologyLabels = [...methodKeys].sort().map((method) => ({
    id: method,
    ...methodInfo(method),
  }))

  const machine = competitive.machine || {}
  const provenance = {
    measured_at: competitive.measured_at || null,
    quiet_host: typeof machine.quiet_host === 'boolean' ? machine.quiet_host : null,
    quiet_threshold: num(machine.quiet_threshold),
    load_average_start: Array.isArray(machine.load_average_start) ? machine.load_average_start : null,
    load_average_end: Array.isArray(machine.load_average_end) ? machine.load_average_end : null,
    machine: {
      os: machine.os || null,
      cpu_count: num(machine.cpu_count),
    },
    iterations: num(competitive.iterations),
    warmup: num(competitive.warmup),
    languages: Array.isArray(competitive.languages) ? competitive.languages : [],
    large_target_bytes: num(competitive.large_target_bytes),
    methodology_labels: methodologyLabels,
    note: competitive.note || null,
    limitations: Array.isArray(competitive.limitations) ? competitive.limitations : [],
    waiver: competitive.waiver || null,
    skipped: Object.entries(competitive.skipped || {}).map(([id, reason]) => ({ id, reason })),
  }

  const latestBundle = (distribution.bundles || []).slice().sort((a, b) =>
    a.bundle_version < b.bundle_version ? 1 : a.bundle_version > b.bundle_version ? -1 : 0,
  )[0] || null
  const payload = {
    measured_at: loadBudget.measured_at || null,
    runtime_artifact: loadBudget.runtime_artifact || null,
    metadata_sidecar: loadBudget.metadata_sidecar || null,
    samples: Array.isArray(loadBudget.samples) ? loadBudget.samples : [],
    token_parity: loadBudget.token_parity || null,
    bundle: latestBundle
      ? {
          bundle_version: latestBundle.bundle_version,
          vocabulary_version: latestBundle.vocabulary_version || null,
          counts: latestBundle.counts || null,
          tarball_bytes: num(latestBundle.tarball?.bytes),
          tarball_sha256: latestBundle.tarball?.sha256 || null,
          tarball_path: latestBundle.tarball?.site_path || null,
          manifest_path: latestBundle.manifest?.site_path || null,
          manifest_sha256: latestBundle.manifest?.sha256 || null,
          checksum: latestBundle.checksum || null,
        }
      : null,
  }

  const coverage = {
    registry: {
      version: siteReceipts.registry?.version || null,
      counts: siteReceipts.registry?.counts || null,
      vocabulary_version: siteReceipts.registry?.vocabulary_version || null,
      vocabulary_sha256: siteReceipts.registry?.vocabulary_sha256 || null,
    },
    grammar_profiles: siteReceipts.grammar_profiles || null,
    themes: siteReceipts.themes || null,
    conformance: {
      totals: conformance.totals || null,
      suites: (conformance.suites || []).map((suite) => ({
        id: suite.id,
        checks: num(suite.checks),
        passed: num(suite.passed),
        failed: num(suite.failed),
        pass: suite.pass === true,
        target: suite.target || null,
        source: suite.source || null,
        source_sha256: suite.source_sha256 || null,
        source_url:
          suite.source && RECEIPT_LABELS[suite.source] ? `${GRAMMARS_RECEIPT_URL}${suite.source}` : null,
      })),
    },
    token_parity: benchmarks.token_parity || null,
    token_digest: benchmarks.token_digest || null,
    adversarial: benchmarks.adversarial || null,
    tailoring: benchmarks.tailoring || null,
    runtime_optimizations: (runtimeOptimizations.receipts || []).map((receipt) => ({
      id: receipt.id,
      title: receipt.title,
      measured_at: receipt.measured_at || null,
      issue: receipt.issue || null,
      source_url: receipt.source_url || null,
      source_file: receipt.source?.file || null,
      source_sha256: receipt.source?.sha256 || null,
      ...Object.fromEntries(
        Object.entries(receipt).filter(
          ([key, value]) =>
            !['id', 'title', 'measured_at', 'issue', 'source_url', 'source', 'caveat'].includes(key) &&
            (typeof value === 'number' || typeof value === 'boolean'),
        ),
      ),
      caveat: receipt.caveat || null,
    })),
  }

  const axes = [
    {
      id: 'fresh_process_tokenization',
      label: 'Fresh-process CLI tokenization',
      group: 'Measured peers',
      status: freshRows.length > 0 ? 'measured' : 'no-receipt',
      peers: Object.keys(PEER_LABELS),
      receipts: ['benchmark-competitive.json'],
      detail:
        'Semalume Rust CLI fresh-process wall time compared with in-process Pygments, Rouge, tree-sitter, Shiki and Syntect on corpus and ~50 KB inputs.',
    },
    {
      id: 'warm_in_process_tokenization',
      label: 'Warm in-process tokenization',
      group: 'Measured peers',
      status: warmRows.length > 0 ? 'measured' : 'no-receipt',
      peers: ['pygments', 'rouge'],
      receipts: ['benchmark-warm.json'],
      detail:
        'Rust engine warmed in-process against Pygments and Rouge on the same shared corpus input.',
    },
    {
      id: 'in_process_engines',
      label: 'In-process engine comparison (JSON)',
      group: 'Measured peers',
      status: engineRows.length > 0 ? 'measured' : 'no-receipt',
      peers: ['typescript_wasm', 'ruby_magnus', 'python_pyo3', 'pygments', 'rouge', 'tree_sitter', 'prism', 'lezer'],
      receipts: ['benchmark-json.json'],
      detail:
        'Per-iteration in-process timings on json-large.json across the Rust engine, Ruby/Python/TypeScript-wasm runtimes, highlighters, lexers and parser-only baselines.',
    },
    {
      id: 'incremental_reparse',
      label: 'Incremental reparse',
      group: 'Measured workloads',
      status: incremental.language ? 'measured' : 'no-receipt',
      peers: ['tree_sitter'],
      receipts: ['incremental-benchmark.json'],
      detail:
        'Full vs incremental tokenize, CST, diagnostics and semantic delta after a single mid-document edit, with a tree-sitter-json parse baseline.',
    },
    {
      id: 'memory',
      label: 'Memory (process RSS)',
      group: 'Measured workloads',
      status: memoryRows.some((row) => row.semalume || row.peers.some((peer) => peer.memory)) ? 'measured' : 'no-receipt',
      peers: Object.keys(PEER_LABELS),
      receipts: ['benchmark-competitive.json'],
      detail:
        'Process peak RSS (captured with /usr/bin/time where available) or runtime-reported RSS snapshots; per-allocation memory is not measured.',
    },
    {
      id: 'payload',
      label: 'Runtime payload size',
      group: 'Measured workloads',
      status: loadBudget.runtime_artifact ? 'measured' : 'no-receipt',
      peers: [],
      receipts: ['load-budget.json'],
      detail:
        'Runtime artifact bytes, metadata sidecar, and per-language samples, with token parity verified after metadata stripping.',
    },
    {
      id: 'parity_conformance',
      label: 'Token parity, conformance & protocols',
      group: 'Measured contracts',
      status: conformance.totals ? 'measured' : 'no-receipt',
      peers: [],
      receipts: [
        'token-stream-parity.json',
        'token-stream-digest-parity.json',
        'format-conformance.json',
        'lsp-conformance.json',
        'semantic-lint-conformance.json',
        'navigation-conformance.json',
        'smp-conformance.json',
      ],
      detail:
        'Cross-runtime token-stream parity, full-registry digest parity, formatting, LSP, semantic-lint and SMP conformance receipts.',
    },
    ...buildPendingAxes(siteReceipts, freshRows, competitive, agentReceipt),
  ]

  const downloads = buildReceiptDownloads(options, siteReceipts)
  const receiptsIndex = {
    kind: 'semalume.site-receipts-index',
    schema_version: '1.0.0',
    generated_from: {
      site_receipts: 'src/data/site-receipts.json',
      site_receipts_sha256: sha256Tag(site.bytes),
    },
    receipts: downloads,
  }
  const receiptsIndexBytes = Buffer.from(JSON.stringify(receiptsIndex, null, 2) + '\n', 'utf8')

  const hub = {
    kind: 'semalume.benchmark-hub',
    schema_version: '1.0.0',
    generated_from: {
      site_receipts: 'src/data/site-receipts.json',
      site_receipts_sha256: sha256Tag(site.bytes),
      receipt_index: '/receipts/index.json',
      receipt_index_sha256: sha256Tag(receiptsIndexBytes),
      receipt_sources: downloads.map((entry) => ({
        file: entry.file,
        section: entry.section,
        sha256: entry.sha256,
        measured_at: entry.measured_at,
      })),
    },
    provenance,
    axes,
    pending_axes: axes.filter((axis) => axis.status === 'no-receipt').map((axis) => axis.id),
    fresh_process: {
      receipt: 'benchmark-competitive.json',
      measured_at: competitive.measured_at || null,
      iterations: num(competitive.iterations),
      warmup: num(competitive.warmup),
      rows: freshRows,
    },
    warm: {
      receipt: 'benchmark-warm.json',
      measured_at: warm.measured_at || null,
      iterations: num(warm.iterations),
      warmup: num(warm.warmup),
      methodology: warm.methodology || null,
      rows: warmRows,
    },
    engines: {
      receipt: 'benchmark-json.json',
      language: engines.language || null,
      input: engines.input || null,
      iterations: num(engines.iterations),
      warmup: num(engines.warmup),
      note: engines.note || null,
      waiver: engines.waiver || null,
      rows: engineRows,
    },
    incremental: {
      receipt: 'incremental-benchmark.json',
      measured_at: incremental.measured_at || null,
      methodology: incremental.methodology || null,
      language: incremental.language || null,
      input_bytes: num(incremental.input_bytes),
      input_lines: num(incremental.input_lines),
      trials: num(incremental.trials),
      full_tokenize_ms: num(incremental.full_tokenize_ms),
      full_open_ms: num(incremental.full_open_ms),
      incremental_change_ms: num(incremental.incremental_change_ms),
      incremental_cst_ms: num(incremental.incremental_cst_ms),
      change_speedup_vs_full_tokenize: num(incremental.change_speedup_vs_full_tokenize),
      change_speedup_vs_full_open: num(incremental.change_speedup_vs_full_open),
      diagnostics_miss_ms: num(incremental.diagnostics_miss_ms),
      diagnostics_hit_ms: num(incremental.diagnostics_hit_ms),
      semantic_delta_ms: num(incremental.semantic_delta_ms),
      tree_sitter_baseline: {
        full_parse_ms: num(incremental.tree_sitter_baseline?.full_parse_ms),
        incremental_parse_ms: num(incremental.tree_sitter_baseline?.incremental_parse_ms),
      },
    },
    agent: {
      receipt: 'agent-code-intelligence.json',
      engine_version: agentReceipt?.engine_version || null,
      methodology: agentReceipt?.methodology || null,
      corpus: (agentReceipt?.corpus || []).map((entry) => entry.name).filter(Boolean),
      totals: agentReceipt?.totals || null,
      tasks: agentRows,
    },
    memory: {
      receipt: 'benchmark-competitive.json',
      methodology:
        'Process peak RSS is captured from the child process with /usr/bin/time where available; otherwise a runtime-reported RSS snapshot is recorded. Per-allocation memory, allocation counts and GC/allocator detail are not measured.',
      rows: memoryRows,
    },
    cold_start: {
      receipt: 'benchmark-competitive.json',
      tiny_input_bytes: num(competitive.cold_vs_warm?.tiny_input_bytes),
      rust_cli_fresh_process: competitive.cold_vs_warm?.rust_cli_fresh_process || null,
      runtimes: competitive.cold_vs_warm?.runtimes || [],
    },
    runtimes_json: competitive.runtimes_json || null,
    streaming: {
      receipt: 'benchmark-competitive.json',
      languages: competitive.streaming || null,
    },
    payload,
    coverage,
    downloads,
    download_index: {
      path: '/receipts/index.json',
      bytes: receiptsIndexBytes.length,
      sha256: sha256Tag(receiptsIndexBytes),
    },
  }
  const hubBytes = Buffer.from(JSON.stringify(hub, null, 2) + '\n', 'utf8')
  return { hub, hubBytes, receiptsIndexBytes, downloads, options }
}

function expectedFiles(built) {
  const outputDir = join(built.options.publicDir, 'receipts')
  const files = new Map()
  files.set(join(outputDir, 'index.json'), built.receiptsIndexBytes)
  const collect = (dir, source) => {
    for (const file of listFiles(dir)) {
      const meta = RECEIPT_LABELS[file]
      if (!meta || meta.source !== source) continue
      files.set(join(outputDir, file), readFileSync(join(dir, file)))
    }
  }
  collect(built.options.receiptsDir, 'grammars')
  collect(built.options.runtimeReceiptsDir, 'runtime')
  files.set(join(outputDir, ADOPTION_RECEIPT_FILE), readFileSync(built.options.adoption))
  files.set(built.options.output, built.hubBytes)
  return files
}

function runCheck(built) {
  const files = expectedFiles(built)
  const problems = []
  for (const [path, expected] of files) {
    if (!existsSync(path)) {
      problems.push(`missing: ${relative(siteRoot, path)}`)
      continue
    }
    const actual = readFileSync(path)
    if (!actual.equals(expected)) problems.push(`drifted: ${relative(siteRoot, path)}`)
  }
  const outputDir = join(built.options.publicDir, 'receipts')
  if (existsSync(outputDir)) {
    for (const file of listFiles(outputDir)) {
      const full = join(outputDir, file)
      if (!files.has(full)) problems.push(`unexpected file in public receipts: ${relative(siteRoot, full)}`)
    }
  }
  if (problems.length > 0) {
    console.error('benchmark hub outputs are stale or invalid:')
    for (const problem of problems) console.error(`  - ${problem}`)
    console.error('run `node scripts/build-benchmark-hub.mjs` to regenerate')
    return 1
  }
  console.log(
    `benchmark hub up to date: ${built.hub.axes.length} axes (${built.hub.pending_axes.length} pending), ` +
      `${built.downloads.length} downloadable receipts → ${relative(siteRoot, built.options.output)}`,
  )
  return 0
}

function runWrite(built) {
  const files = expectedFiles(built)
  for (const [path, bytes] of files) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, bytes)
  }
  console.log(
    `benchmark hub: ${built.hub.axes.length} axes (${built.hub.pending_axes.length} pending), ` +
      `${built.downloads.length} receipts → ${relative(siteRoot, built.options.output)}, public/receipts/`,
  )
  return 0
}

try {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(
      'usage: build-benchmark-hub.mjs [--check] [--site-receipts FILE] [--receipts-dir DIR] ' +
        '[--runtime-receipts-dir DIR] [--adoption FILE] [--data-distribution FILE] [--output FILE] [--public-dir DIR]',
    )
    process.exitCode = 0
  } else {
    const built = buildHub(options)
    process.exitCode = options.check ? runCheck(built) : runWrite(built)
  }
} catch (error) {
  console.error(`build-benchmark-hub: error: ${error.message}`)
  process.exitCode = 1
}
