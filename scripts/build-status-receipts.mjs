#!/usr/bin/env node
// build-status-receipts.mjs — generates deterministic, registry-driven
// receipts for the /status page so the site's claims are inspectable:
// artifact counts, grammar profiles, corpus declarations, media coverage,
// checksums, and pass/fail of the local integrity checks.
//
//   node scripts/build-status-receipts.mjs          write src/data/site-receipts.json
//   node scripts/build-status-receipts.mjs --check  fail when it is stale/drifted

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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

function buildReceipts() {
  const registry = loadRegistry(siteRoot)
  const snapshot = loadPlaygroundSnapshot(siteRoot)
  const metadata = readJsonFile(metadataPath, 'data-distribution metadata')
  const published = existsSync(publishedPath) ? readJsonFile(publishedPath, 'published-bundles lock') : null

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

  const checks = {
    registry_sha256_matches_metadata: metadata.registry && metadata.registry.sha256 === registrySha,
    vocabulary_sha256_matches_registry:
      registry.vocabulary && registry.vocabulary.sha256 === vocabObjectSha && vocabSha === vocabObjectSha,
    bundles_checksum_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.manifest_checksum_ok),
    bundles_manifest_sha256_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.manifest_sha256_ok),
    bundles_tarball_sha256_ok: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.tarball_sha256_ok),
    published_bundles_locked: bundleChecks.length > 0 && bundleChecks.every((bundle) => bundle.locked_ok),
    samples_within_registry: Object.keys(snapshot.samples || {}).every((id) => languageIds.has(id)),
  }
  const checksPass = Object.values(checks).every(Boolean)

  const receipts = {
    kind: 'semalume.site-receipts',
    schema_version: '1.0.0',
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
    checks,
    checks_pass: checksPass,
  }
  return receipts
}

function main(argv) {
  const check = argv.includes('--check')
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('usage: build-status-receipts.mjs [--check]')
    return 0
  }
  const receipts = buildReceipts()
  const text = JSON.stringify(receipts, null, 2) + '\n'
  if (check) {
    const existing = existsSync(receiptsPath) ? readFileSync(receiptsPath, 'utf8') : null
    if (existing !== text) {
      console.error('site receipts are stale; run `node scripts/build-status-receipts.mjs`')
      return 1
    }
    if (!receipts.checks_pass) {
      console.error('site receipt checks failed:', JSON.stringify(receipts.checks))
      return 1
    }
    console.log('site receipts up to date and checks pass')
    return 0
  }
  writeFileSync(receiptsPath, text)
  if (!receipts.checks_pass) {
    console.error('site receipt checks failed:', JSON.stringify(receipts.checks))
    return 1
  }
  console.log(
    `site receipts: ${receipts.registry.counts.languages} languages, ${receipts.registry.counts.themes} themes, checks pass → ${receiptsPath}`,
  )
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error(`build-status-receipts: error: ${error.message}`)
  process.exitCode = 1
}
