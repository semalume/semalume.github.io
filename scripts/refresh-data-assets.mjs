#!/usr/bin/env node
// refresh-data-assets.mjs — deterministic driver for refreshing the site data
// snapshot (public/data/ + src/data/data-distribution.json) from a built
// `semalume-data` artifact tree (index.json + bundles/<version>/... + tarball),
// then regenerating the playground metadata and samples (public/playground/
// meta.json + samples.json) from the refreshed snapshot.
//
// The source is validated first; if the snapshot already matches the source
// registry (same registry_version, bundle checksums, vocabulary and artifact
// counts) nothing is rewritten (unless --force). Otherwise build-data-assets
// regenerates the assets and is then re-run in --verify and --check modes to
// prove the snapshot is complete and deterministic for the source. Playground
// metadata is always regenerated and verified with build-playground-meta
// --check so the snapshot and its derived playground files cannot drift.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const BUILD_SCRIPT = join(here, 'build-data-assets.mjs')
const META_SCRIPT = join(here, 'build-playground-meta.mjs')
const DEFAULT_OUT = join(siteRoot, 'public', 'data')
const DEFAULT_METADATA = join(siteRoot, 'src', 'data', 'data-distribution.json')
const DEFAULT_META = join(siteRoot, 'public', 'playground', 'meta.json')
const DEFAULT_SAMPLES = join(siteRoot, 'public', 'playground', 'samples.json')

function parseArgs(argv) {
  const options = {
    source: process.env.SEMALUME_DATA_SOURCE || process.env.SEMALUME_DATA_DIR || null,
    out: DEFAULT_OUT,
    metadata: DEFAULT_METADATA,
    force: false,
    summaryJson: null,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--source') options.source = argv[++index]
    else if (arg === '--out') options.out = resolve(argv[++index])
    else if (arg === '--metadata') options.metadata = resolve(argv[++index])
    else if (arg === '--force') options.force = true
    else if (arg === '--json') options.summaryJson = true
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: refresh-data-assets.mjs --source DIR [--out DIR] [--metadata FILE] [--force] [--json]')
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (!options.source) {
    throw new Error('--source DIR is required (or set SEMALUME_DATA_SOURCE)')
  }
  return options
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(`${label}: cannot read ${path}: ${error.message}`)
  }
}

function kindCounts(index) {
  const counts = { language: 0, theme: 0, formatting: 0 }
  for (const artifact of index.artifacts || []) {
    if (Object.prototype.hasOwnProperty.call(counts, artifact.kind)) counts[artifact.kind] += 1
  }
  return counts
}

function validateSource(sourceDir) {
  if (!existsSync(sourceDir)) throw new Error(`source directory not found: ${sourceDir}`)
  const indexPath = join(sourceDir, 'index.json')
  if (!existsSync(indexPath)) throw new Error(`source tree has no index.json: ${sourceDir}`)
  const index = readJson(indexPath, 'source registry')
  if (index.kind !== 'semalume.registry') {
    throw new Error(
      `source index.json kind: expected "semalume.registry", got ${JSON.stringify(index.kind)}`
    )
  }
  if (!Array.isArray(index.bundles) || index.bundles.length === 0) {
    throw new Error('source index.json: bundles must be a non-empty array')
  }
  if (!Array.isArray(index.artifacts)) {
    throw new Error('source index.json: artifacts must be an array')
  }
  for (const bundle of index.bundles) {
    const version = bundle.bundle_version
    if (!version) throw new Error('source index.json: bundle entry is missing bundle_version')
    const manifestPath = join(sourceDir, 'bundles', version, 'semalume.bundle.json')
    if (!existsSync(manifestPath)) {
      throw new Error(`source tree is missing bundles/${version}/semalume.bundle.json`)
    }
    const manifest = readJson(manifestPath, `source bundle ${version}`)
    if (manifest.checksum !== bundle.checksum) {
      throw new Error(
        `source bundle ${version}: manifest checksum ${manifest.checksum} != registry ${bundle.checksum}`
      )
    }
    const tarballPath = join(sourceDir, 'bundles', `${version}.tar.gz`)
    if (!existsSync(tarballPath)) {
      throw new Error(`source tree is missing bundles/${version}.tar.gz`)
    }
  }
  return index
}

function snapshotMatches(snapshotMetadata, sourceIndex) {
  if (!snapshotMetadata) return false
  if (String(snapshotMetadata.registry?.registry_version) !== String(sourceIndex.registry_version)) return false
  if (String(snapshotMetadata.registry?.vocabulary_version) !== String(sourceIndex.vocabulary_version)) return false
  const snapshotCounts = snapshotMetadata.registry?.counts || {}
  const sourceCounts = kindCounts(sourceIndex)
  if ((snapshotCounts.languages || 0) !== sourceCounts.language) return false
  if ((snapshotCounts.themes || 0) !== sourceCounts.theme) return false
  if ((snapshotCounts.formatting || 0) !== sourceCounts.formatting) return false
  const snapshotBundles = snapshotMetadata.bundles || []
  if (snapshotBundles.length !== sourceIndex.bundles.length) return false
  for (const bundle of sourceIndex.bundles) {
    const recorded = snapshotBundles.find((entry) => entry.bundle_version === bundle.bundle_version)
    if (!recorded || recorded.checksum !== bundle.checksum) return false
  }
  const snapshotVocab = snapshotMetadata.registry?.vocabulary?.sha256
  const sourceVocab = sourceIndex.vocabulary?.sha256
  return !snapshotVocab || !sourceVocab || snapshotVocab === sourceVocab
}

function runBuild(args, { quiet = false } = {}) {
  execFileSync(process.execPath, [BUILD_SCRIPT, ...args], {
    stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit',
  })
}

function readTextIfExists(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function refreshPlaygroundMetadata({ quiet = false } = {}) {
  // CI has no sibling grammars corpus: --no-grammars rebuilds samples from the
  // curated set + previous text, pruned to the current registry languages.
  execFileSync(process.execPath, [META_SCRIPT, '--no-grammars'], {
    stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit',
  })
  execFileSync(process.execPath, [META_SCRIPT, '--no-grammars', '--check'], {
    stdio: quiet ? ['ignore', 'ignore', 'inherit'] : 'inherit',
  })
}

function main(argv) {
  const options = parseArgs(argv)
  const sourceDir = resolve(options.source)
  const sourceIndex = validateSource(sourceDir)
  const existing = existsSync(options.metadata)
    ? readJson(options.metadata, 'current metadata')
    : null

  const metaPath = DEFAULT_META
  const samplesPath = DEFAULT_SAMPLES
  const before = {
    metadata: readTextIfExists(options.metadata),
    meta: readTextIfExists(metaPath),
    samples: readTextIfExists(samplesPath),
  }

  const quiet = !!options.summaryJson
  let dataRefreshed = false
  if (options.force || !snapshotMatches(existing, sourceIndex)) {
    runBuild(['--source', sourceDir, '--out', options.out, '--metadata', options.metadata], { quiet })
    runBuild(['--verify', '--out', options.out, '--metadata', options.metadata], { quiet })
    runBuild(
      ['--check', '--source', sourceDir, '--out', options.out, '--metadata', options.metadata],
      { quiet },
    )
    const updated = readJson(options.metadata, 'refreshed metadata')
    if (!snapshotMatches(updated, sourceIndex)) {
      throw new Error('refreshed snapshot metadata does not match the source registry')
    }
    dataRefreshed = true
  }

  // Always regenerate + drift-check playground metadata/samples so a snapshot
  // refresh can never leave them stale (and can repair drift on a no-op run).
  refreshPlaygroundMetadata({ quiet })

  const after = {
    metadata: readTextIfExists(options.metadata),
    meta: readTextIfExists(metaPath),
    samples: readTextIfExists(samplesPath),
  }
  const changedFiles = []
  if (dataRefreshed) changedFiles.push('public/data')
  if (before.metadata !== after.metadata) changedFiles.push('src/data/data-distribution.json')
  if (before.meta !== after.meta) changedFiles.push('public/playground/meta.json')
  if (before.samples !== after.samples) changedFiles.push('public/playground/samples.json')

  const finalMetadata = existsSync(options.metadata)
    ? readJson(options.metadata, 'refreshed metadata')
    : null
  const bundles = (finalMetadata?.bundles || sourceIndex.bundles || []).map((bundle) => ({
    bundle_version: bundle.bundle_version,
    checksum: bundle.checksum,
  }))
  const summary = {
    status: changedFiles.length > 0 ? 'refreshed' : 'current',
    changed_files: changedFiles,
    registry_version:
      finalMetadata?.registry?.registry_version ?? sourceIndex.registry_version,
    registry_sha256: finalMetadata?.registry?.sha256 ?? null,
    bundles,
    counts: finalMetadata?.counts ?? existing?.counts ?? null,
    previous_registry_version: existing?.registry?.registry_version || null,
    previous_counts: existing?.counts || null,
    playground_metadata: {
      meta_changed: before.meta !== after.meta,
      samples_changed: before.samples !== after.samples,
    },
  }
  if (options.summaryJson) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (summary.status === 'current') {
    console.log(
      `Data snapshot already matches registry ${summary.registry_version} ` +
        `(${summary.counts ? summary.counts.total : '?'} artifacts); playground metadata up to date.`,
    )
  } else {
    console.log(
      `Refreshed snapshot from registry ${summary.previous_registry_version || '(none)'} -> ` +
        `${summary.registry_version}; changed: ${changedFiles.join(', ')}.`,
    )
  }
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error(`refresh-data-assets: error: ${error.message}`)
  process.exitCode = 1
}
