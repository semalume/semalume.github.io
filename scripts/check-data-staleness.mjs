#!/usr/bin/env node
// check-data-staleness.mjs — verifies the generated data snapshot
// (public/data/ + src/data/data-distribution.json) is self-consistent and,
// when a registry index is supplied, that the snapshot is not stale relative
// to it.
//
// Modes:
//   (default)                 pinned-bundle policy: verify that the recorded
//                             registry/bundle checksums match the generated
//                             files under public/data/ and report the pinned
//                             registry/bundle versions.
//   --registry FILE|DIR|URL   compare the snapshot with that semalume.registry
//                             index (the latest built registry) and fail when
//                             the snapshot lags it.
//   --registry-url URL        same, fetching the registry index over HTTPS
//                             (also read from SEMALUME_REGISTRY_URL).

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const DEFAULT_METADATA = join(siteRoot, 'src', 'data', 'data-distribution.json')
const DEFAULT_PUBLIC_DATA = join(siteRoot, 'public', 'data')
const DEFAULT_PUBLISHED = join(siteRoot, 'src', 'data', 'published-bundles.json')

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function shaPrefixed(bytes) {
  return `sha256:${sha256Hex(bytes)}`
}

function parseArgs(argv) {
  const options = {
    metadata: DEFAULT_METADATA,
    publicDir: DEFAULT_PUBLIC_DATA,
    published: DEFAULT_PUBLISHED,
    registry: null,
    registryUrl: null,
    json: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--metadata') options.metadata = resolve(argv[++index])
    else if (arg === '--public-dir') options.publicDir = resolve(argv[++index])
    else if (arg === '--published') options.published = resolve(argv[++index])
    else if (arg === '--registry') options.registry = argv[++index]
    else if (arg === '--registry-url') options.registryUrl = argv[++index]
    else if (arg === '--json') options.json = true
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: check-data-staleness.mjs [--metadata FILE] [--public-dir DIR] [--published FILE] [--registry FILE|DIR|URL] [--registry-url URL] [--json]'
      )
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

function readJsonFile(path, label) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`${label}: cannot read ${path}: ${error.message}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${label}: invalid JSON in ${path}: ${error.message}`)
  }
}

function kindCounts(index) {
  const counts = { language: 0, theme: 0, formatting: 0 }
  for (const artifact of index.artifacts || []) {
    if (Object.prototype.hasOwnProperty.call(counts, artifact.kind)) counts[artifact.kind] += 1
  }
  return counts
}

function snapshotCountsToKindCounts(counts = {}) {
  return {
    language: counts.languages || 0,
    theme: counts.themes || 0,
    formatting: counts.formatting || 0,
  }
}

async function loadRegistry(options) {
  if (options.registry) {
    let target = options.registry
    if (/^https?:\/\//i.test(target)) {
      const response = await fetch(target)
      if (!response.ok) throw new Error(`registry URL ${target}: HTTP ${response.status}`)
      return { registry: JSON.parse(await response.text()), label: target }
    }
    target = resolve(target)
    if (existsSync(target) && statSync(target).isDirectory()) {
      target = join(target, 'index.json')
    }
    return { registry: readJsonFile(target, 'registry'), label: target }
  }
  const url = options.registryUrl || process.env.SEMALUME_REGISTRY_URL || ''
  if (!url) return null
  const response = await fetch(url)
  if (!response.ok) throw new Error(`registry URL ${url}: HTTP ${response.status}`)
  return { registry: JSON.parse(await response.text()), label: url }
}

function checkSelfConsistency(options, errors) {
  const metadata = readJsonFile(options.metadata, 'metadata')
  if (metadata.kind !== 'semalume.site-data-metadata') {
    errors.push(
      `metadata kind: expected "semalume.site-data-metadata", got ${JSON.stringify(metadata.kind)}`
    )
  }
  const registry = metadata.registry || {}
  const indexPath = join(options.publicDir, 'index.json')
  if (!existsSync(indexPath)) {
    errors.push(`missing generated registry index: ${indexPath}`)
  }
  let index = null
  if (existsSync(indexPath)) {
    const raw = readFileSync(indexPath)
    const actualSha = shaPrefixed(raw)
    if (registry.sha256 !== actualSha) {
      errors.push(
        `snapshot index.json sha256 mismatch: metadata ${registry.sha256} != actual ${actualSha}`
      )
    }
    index = JSON.parse(raw.toString('utf8'))
    if (index.kind !== 'semalume.registry') {
      errors.push(`snapshot index.json kind: expected "semalume.registry", got ${JSON.stringify(index.kind)}`)
    }
    if (String(index.registry_version) !== String(registry.registry_version)) {
      errors.push(
        `snapshot index.json registry_version ${index.registry_version} != metadata ${registry.registry_version}`
      )
    }
    const actualCounts = kindCounts(index)
    const declaredCounts = snapshotCountsToKindCounts(registry.counts || {})
    for (const kind of ['language', 'theme', 'formatting']) {
      if (actualCounts[kind] !== declaredCounts[kind]) {
        errors.push(
          `snapshot ${kind} count: index.json has ${actualCounts[kind]}, metadata declares ${declaredCounts[kind]}`
        )
      }
    }
    const total = actualCounts.language + actualCounts.theme + actualCounts.formatting
    if (registry.artifact_count !== undefined && registry.artifact_count !== total) {
      errors.push(`snapshot artifact_count: metadata ${registry.artifact_count} != index.json ${total}`)
    }
  }
  for (const bundle of metadata.bundles || []) {
    const manifestPath = join(options.publicDir, 'bundles', bundle.bundle_version, 'semalume.bundle.json')
    if (!existsSync(manifestPath)) {
      errors.push(`missing snapshot bundle manifest: ${manifestPath}`)
      continue
    }
    const raw = readFileSync(manifestPath)
    const actualSha = shaPrefixed(raw)
    const expectedSha = bundle.manifest && bundle.manifest.sha256
    if (expectedSha && actualSha !== expectedSha) {
      errors.push(
        `bundle ${bundle.bundle_version} manifest sha256 mismatch: metadata ${expectedSha} != actual ${actualSha}`
      )
    }
    const manifest = JSON.parse(raw.toString('utf8'))
    if (manifest.checksum !== bundle.checksum) {
      errors.push(
        `bundle ${bundle.bundle_version} checksum mismatch: metadata ${bundle.checksum} != manifest ${manifest.checksum}`
      )
    }
    const indexEntry = index && (index.bundles || []).find((entry) => entry.bundle_version === bundle.bundle_version)
    if (indexEntry && indexEntry.checksum !== bundle.checksum) {
      errors.push(
        `bundle ${bundle.bundle_version} checksum mismatch: index.json ${indexEntry.checksum} != metadata ${bundle.checksum}`
      )
    }
    const tarballPath = join(options.publicDir, 'bundles', `${bundle.bundle_version}.tar.gz`)
    if (existsSync(tarballPath) && bundle.tarball && bundle.tarball.sha256) {
      const actualTarball = shaPrefixed(readFileSync(tarballPath))
      if (actualTarball !== bundle.tarball.sha256) {
        errors.push(
          `bundle ${bundle.bundle_version} tarball sha256 mismatch: metadata ${bundle.tarball.sha256} != actual ${actualTarball}`
        )
      }
    } else if (!existsSync(tarballPath)) {
      errors.push(`missing snapshot bundle tarball: ${tarballPath}`)
    }
  }
  if (options.published) {
    if (!existsSync(options.published)) {
      errors.push(`missing published-bundles immutability lock: ${options.published}`)
    } else {
      const lock = readJsonFile(options.published, 'published-bundles lock')
      if (lock.kind !== 'semalume.published-bundles' || !Array.isArray(lock.bundles)) {
        errors.push(`${options.published}: not a semalume.published-bundles lock`)
      } else {
        const bundleByVersion = new Map(
          (metadata.bundles || []).map((bundle) => [bundle.bundle_version, bundle])
        )
        const lockedVersions = new Set()
        for (const locked of lock.bundles) {
          lockedVersions.add(locked.bundle_version)
          const bundle = bundleByVersion.get(locked.bundle_version)
          if (!bundle) {
            errors.push(
              `published bundle ${locked.bundle_version} is recorded in ${options.published} but missing from metadata`
            )
            continue
          }
          const actualFields = {
            checksum: bundle.checksum,
            manifest_sha256: bundle.manifest && bundle.manifest.sha256,
            manifest_bytes: bundle.manifest && bundle.manifest.bytes,
            tarball_sha256: bundle.tarball && bundle.tarball.sha256,
            tarball_bytes: bundle.tarball && bundle.tarball.bytes,
          }
          for (const field of Object.keys(actualFields)) {
            if (locked[field] !== actualFields[field]) {
              errors.push(
                `published bundle ${locked.bundle_version} is immutable: ${field} published ${locked[field]} != snapshot ${actualFields[field]}`
              )
            }
          }
        }
        for (const bundle of metadata.bundles || []) {
          if (!lockedVersions.has(bundle.bundle_version)) {
            errors.push(
              `bundle ${bundle.bundle_version} is not recorded in published-bundles lock ${options.published}`
            )
          }
        }
      }
    }
  }
  return { metadata, index }
}

function compareWithRegistry(snapshot, target, errors) {
  const { metadata, index } = snapshot
  const current = target.registry
  if (current.kind !== 'semalume.registry') {
    errors.push(`${target.label}: not a semalume.registry index (kind ${JSON.stringify(current.kind)})`)
    return
  }
  if (String(current.registry_version) !== String(metadata.registry.registry_version)) {
    errors.push(
      `snapshot is stale: registry_version ${metadata.registry.registry_version} != current ${current.registry_version} (${target.label})`
    )
  }
  if (String(current.vocabulary_version) !== String(metadata.registry.vocabulary_version)) {
    errors.push(
      `snapshot is stale: vocabulary_version ${metadata.registry.vocabulary_version} != current ${current.vocabulary_version} (${target.label})`
    )
  }
  const currentCounts = kindCounts(current)
  const snapshotCounts = snapshotCountsToKindCounts(metadata.registry.counts || {})
  for (const kind of ['language', 'theme', 'formatting']) {
    if (currentCounts[kind] !== snapshotCounts[kind]) {
      errors.push(
        `snapshot is stale: ${kind} count ${snapshotCounts[kind]} != current ${currentCounts[kind]} (${target.label})`
      )
    }
  }
  const currentBundles = current.bundles || []
  const snapshotBundles = metadata.bundles || []
  if (currentBundles.length !== snapshotBundles.length) {
    errors.push(
      `snapshot is stale: ${snapshotBundles.length} bundle(s) recorded, current registry has ${currentBundles.length} (${target.label})`
    )
  }
  for (const bundle of currentBundles) {
    const recorded = snapshotBundles.find((entry) => entry.bundle_version === bundle.bundle_version)
    if (!recorded) {
      errors.push(
        `snapshot is stale: missing bundle ${bundle.bundle_version} from current registry (${target.label})`
      )
    } else if (recorded.checksum !== bundle.checksum) {
      errors.push(
        `snapshot is stale: bundle ${bundle.bundle_version} checksum ${recorded.checksum} != current ${bundle.checksum} (${target.label})`
      )
    }
  }
  const currentVocab = current.vocabulary && current.vocabulary.sha256
  const snapshotVocab = metadata.registry.vocabulary && metadata.registry.vocabulary.sha256
  if (currentVocab && snapshotVocab && currentVocab !== snapshotVocab) {
    errors.push(
      `snapshot is stale: vocabulary sha256 ${snapshotVocab} != current ${currentVocab} (${target.label})`
    )
  }
  return { index }
}

async function main(argv) {
  const options = parseArgs(argv)
  const errors = []
  const snapshot = checkSelfConsistency(options, errors)
  const target = await loadRegistry(options)
  if (target) compareWithRegistry(snapshot, target, errors)

  const metadata = snapshot.metadata
  const summary = {
    registry_version: metadata.registry.registry_version,
    registry_sha256: metadata.registry.sha256,
    bundles: (metadata.bundles || []).map((bundle) => ({
      bundle_version: bundle.bundle_version,
      checksum: bundle.checksum,
    })),
    counts: metadata.counts,
    compared_with: target ? target.label : null,
    stale: errors.length > 0,
    errors,
  }
  if (options.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else if (errors.length === 0) {
    if (target) {
      console.log(
        `Data snapshot is current with registry ${summary.registry_version} (${metadata.counts.total} artifacts, compared with ${target.label}).`
      )
    } else {
      console.log(
        `Data snapshot valid and pinned to registry ${summary.registry_version} (registry sha256 ${summary.registry_sha256}, ${metadata.counts.total} artifacts across ${summary.bundles.length} bundle(s)).`
      )
    }
  } else {
    console.error('Data snapshot staleness check failed:')
    for (const error of errors) console.error(`  - ${error}`)
    console.error('Refresh with: node scripts/refresh-data-assets.mjs --source <semalume-data artifact dir>')
  }
  return errors.length === 0 ? 0 : 1
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error) => {
    console.error(`check-data-staleness: error: ${error.message}`)
    process.exitCode = 1
  })
