// Shared, Node-only snapshot helpers for the site pages and scripts.
//
// One source of truth for loading the published registry snapshot plus the
// generated playground metadata/samples, and for turning them into the
// language/theme entries rendered by /playground, /grammars, /themes and
// /status. Version comparison and latest-artifact selection come from the
// browser-compatible register loader so SSR and client never disagree.

import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { compareSemver, latestArtifacts } from './register-loader.mjs'

export function readJsonFile(path, label = 'JSON') {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(`${label}: cannot read ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${label}: invalid JSON in ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function loadRegistry(siteRoot) {
  const registry = readJsonFile(join(siteRoot, 'public', 'data', 'index.json'), 'public/data/index.json')
  if (!registry || registry.kind !== 'semalume.registry' || !Array.isArray(registry.artifacts)) {
    throw new Error('public/data/index.json must be a semalume.registry index with an artifacts array')
  }
  return registry
}

export function loadPlaygroundMeta(siteRoot) {
  const meta = readJsonFile(join(siteRoot, 'public', 'playground', 'meta.json'), 'public/playground/meta.json')
  if (!meta || !Array.isArray(meta.languages) || !Array.isArray(meta.themes)) {
    throw new Error('public/playground/meta.json must contain languages and themes arrays')
  }
  return meta
}

export function loadPlaygroundSamples(siteRoot) {
  const samplesFile = readJsonFile(join(siteRoot, 'public', 'playground', 'samples.json'), 'public/playground/samples.json')
  if (!samplesFile || typeof samplesFile.samples !== 'object' || samplesFile.samples === null) {
    throw new Error('public/playground/samples.json must contain a samples object')
  }
  return samplesFile
}

export function buildLanguageEntries(registry, meta, samples) {
  const metaById = new Map((meta.languages || []).map((entry) => [entry.id, entry]))
  return latestArtifacts(registry, 'language').map((artifact) => {
    const entry = metaById.get(artifact.id)
    const title = (entry && entry.title) || artifact.id
    const description = (entry && entry.description) || ''
    const aliases = (entry && entry.aliases) || []
    const sample =
      samples && typeof samples[artifact.id] === 'string' && samples[artifact.id].length
        ? samples[artifact.id]
        : `# ${title}\n`
    return {
      id: artifact.id,
      version: artifact.version,
      title,
      description,
      aliases,
      sample,
      search: [artifact.id, title, ...aliases, description].join(' ').toLowerCase(),
    }
  })
}

export function buildThemeEntries(registry, meta) {
  const metaById = new Map((meta.themes || []).map((entry) => [entry.id, entry]))
  return latestArtifacts(registry, 'theme').map((artifact) => {
    const entry = metaById.get(artifact.id)
    return {
      id: artifact.id,
      version: artifact.version,
      name: (entry && entry.name) || artifact.id,
      dark: entry ? entry.dark !== false : true,
      background: (entry && entry.background) || null,
      swatches: (entry && Array.isArray(entry.swatches) && entry.swatches) || [],
    }
  })
}

/** Load everything the playground/catalog/themes pages need from the snapshot. */
export function loadPlaygroundSnapshot(siteRoot) {
  const registry = loadRegistry(siteRoot)
  const meta = loadPlaygroundMeta(siteRoot)
  const samplesFile = loadPlaygroundSamples(siteRoot)
  const samples = samplesFile.samples
  const languages = buildLanguageEntries(registry, meta, samples)
  const themes = buildThemeEntries(registry, meta)
  return { registry, meta, samples, samplesFile, languages, themes }
}

/** Convert a "sha256:<hex>" tag to the bare hex digest. */
export function sha256HexFromTag(tag, label = 'sha256 tag') {
  const match = /^sha256:([0-9a-f]{64})$/.exec(String(tag || ''))
  if (!match) throw new Error(`${label}: invalid sha256 tag ${JSON.stringify(tag)}`)
  return match[1]
}

/** Absolute path of a content-addressed object for an artifact role. */
export function objectPathFor(dataDir, artifact, role) {
  const hex = sha256HexFromTag(
    artifact.file_sha256 && artifact.file_sha256[role],
    `${artifact.kind} ${artifact.id} file_sha256.${role}`,
  )
  const relative = artifact.files && artifact.files[role]
  if (typeof relative !== 'string' || relative.length === 0) {
    throw new Error(`${artifact.kind} ${artifact.id}: missing files.${role}`)
  }
  const path = join(dataDir, 'objects', 'sha256', hex, basename(relative))
  if (!existsSync(path)) throw new Error(`${artifact.kind} ${artifact.id}: missing object ${path}`)
  return path
}

/** Read a UTF-8 artifact object (grammar, semantics, package, theme, vocabulary). */
export function readArtifactText(dataDir, artifact, role) {
  return readFileSync(objectPathFor(dataDir, artifact, role), 'utf8')
}

export function readArtifactJson(dataDir, artifact, role) {
  return JSON.parse(readArtifactText(dataDir, artifact, role))
}

/** Resolve the vocabulary artifact as a pseudo-artifact with file_sha256/files. */
export function vocabularyArtifact(registry) {
  const vocabulary = registry && registry.vocabulary
  if (!vocabulary || !vocabulary.sha256 || !vocabulary.url) {
    throw new Error('registry index is missing vocabulary.sha256/url')
  }
  let filename = 'vocabulary.json'
  try {
    filename = basename(new URL(vocabulary.url).pathname) || filename
  } catch {
    // Keep the default basename for relative URLs.
  }
  return {
    kind: 'vocabulary',
    id: 'vocabulary',
    version: vocabulary.version,
    files: { vocabulary: filename },
    file_sha256: { vocabulary: vocabulary.sha256 },
  }
}

export function readVocabularyText(siteRoot, registry) {
  return readArtifactText(join(siteRoot, 'public', 'data'), vocabularyArtifact(registry), 'vocabulary')
}

export function latestLanguageArtifacts(registry) {
  return latestArtifacts(registry, 'language')
}

export function latestThemeArtifacts(registry) {
  return latestArtifacts(registry, 'theme')
}

export { compareSemver, latestArtifacts }
