#!/usr/bin/env node
// refresh-data-assets.mjs — deterministic driver for refreshing the site data
// snapshot (public/data/ + src/data/data-distribution.json) from a built
// `semalume-data` artifact tree (index.json + bundles/<version>/... + tarball).
//
// The source is validated first; if the snapshot already matches the source
// registry (same registry_version, bundle checksums, vocabulary and artifact
// counts) nothing is rewritten (unless --force). Otherwise build-data-assets
// regenerates the assets and is then re-run in --verify and --check modes to
// prove the snapshot is complete and deterministic for the source.

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const BUILD_SCRIPT = join(here, 'build-data-assets.mjs')
const DEFAULT_OUT = join(siteRoot, 'public', 'data')
const DEFAULT_METADATA = join(siteRoot, 'src', 'data', 'data-distribution.json')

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

function main(argv) {
  const options = parseArgs(argv)
  const sourceDir = resolve(options.source)
  const sourceIndex = validateSource(sourceDir)
  const existing = existsSync(options.metadata)
    ? readJson(options.metadata, 'current metadata')
    : null

  if (!options.force && snapshotMatches(existing, sourceIndex)) {
    const summary = {
      status: 'current',
      registry_version: sourceIndex.registry_version,
      bundles: sourceIndex.bundles.map((bundle) => bundle.bundle_version),
      counts: existing.counts,
    }
    if (options.summaryJson) console.log(JSON.stringify(summary, null, 2))
    else {
      console.log(
        `Data snapshot already matches registry ${sourceIndex.registry_version} ` +
          `(${existing.counts.total} artifacts); nothing to do.`
      )
    }
    return 0
  }

  const buildOptions = { quiet: !!options.summaryJson }
  runBuild(['--source', sourceDir, '--out', options.out, '--metadata', options.metadata], buildOptions)
  runBuild(['--verify', '--out', options.out, '--metadata', options.metadata], buildOptions)
  runBuild(
    ['--check', '--source', sourceDir, '--out', options.out, '--metadata', options.metadata],
    buildOptions
  )

  const updated = readJson(options.metadata, 'refreshed metadata')
  if (!snapshotMatches(updated, sourceIndex)) {
    throw new Error('refreshed snapshot metadata does not match the source registry')
  }
  const summary = {
    status: 'refreshed',
    previous_registry_version: existing?.registry?.registry_version || null,
    registry_version: updated.registry.registry_version,
    registry_sha256: updated.registry.sha256,
    bundles: updated.bundles.map((bundle) => ({
      bundle_version: bundle.bundle_version,
      checksum: bundle.checksum,
    })),
    counts: updated.counts,
    previous_counts: existing?.counts || null,
  }
  if (options.summaryJson) console.log(JSON.stringify(summary, null, 2))
  else {
    console.log(
      `Refreshed data snapshot: registry ${summary.previous_registry_version || '(none)'} -> ` +
        `${summary.registry_version}, artifacts ${existing?.counts?.total ?? 0} -> ${updated.counts.total}.`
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
