#!/usr/bin/env node
// Build-time metadata + samples for the register-driven playground and the
// all-language catalog on /grammars.
//
// Inputs (all local to this repository unless noted):
//   public/data/index.json                       semalume.registry index
//   public/data/objects/sha256/<hex>/<basename>  package objects (title/aliases),
//                                                theme objects (name/background/swatches)
//   public/playground/languages/index.json       prior curated sample set (kept verbatim)
//   public/playground/meta.json                  prior metadata (description fallback)
//   ../grammars/languages/<id>/manifest.json     optional: descriptions (sibling repo)
//   ../grammars/languages/<id>/corpus/cases.json optional: sample inputs (sibling repo)
//
// Outputs (deterministic, committed so CI builds without the sibling repos):
//   public/playground/meta.json      { languages: [{id,title,description,aliases}],
//                                      themes:    [{id,name,dark,background,swatches}] }
//   public/playground/samples.json   { samples: { <id>: "<source text>" } }
//
// Rerun after refreshing public/data/ (registry snapshot refresh) and after
// adding new languages to the grammars registry (parg/smls/pubid/lml/... will
// appear automatically once they are in the registry):
//
//   npm run build:playground-meta
//   # or, with an explicit sibling grammars checkout:
//   node scripts/build-playground-meta.mjs --grammars ../grammars
//
// If the sibling grammars corpus is unavailable the samples file is left
// unchanged when it already exists (metadata is still regenerated from the
// repository snapshot). Languages without a sample fall back to a short
// placeholder comment at runtime, so the playground never crashes on them.

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const workspaceRoot = resolve(siteRoot, '..')

function parseArgs(argv) {
  const options = {
    dataDir: join(siteRoot, 'public', 'data'),
    playgroundDir: join(siteRoot, 'public', 'playground'),
    grammarsDir: join(workspaceRoot, 'grammars'),
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--data-dir') options.dataDir = resolve(argv[++index])
    else if (arg === '--playground-dir') options.playgroundDir = resolve(argv[++index])
    else if (arg === '--grammars') options.grammarsDir = resolve(argv[++index])
    else if (arg === '--no-grammars') options.grammarsDir = null
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: build-playground-meta.mjs [--data-dir DIR] [--playground-dir DIR] [--grammars DIR] [--no-grammars]',
      )
      process.exit(0)
    } else {
      throw new Error(`unknown argument: ${arg}`)
    }
  }
  return options
}

function readJson(path, label) {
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

function readJsonIfExists(path) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

function sha256HexFromTag(tag, label) {
  const match = /^sha256:([0-9a-f]{64})$/.exec(String(tag || ''))
  if (!match) throw new Error(`${label}: invalid sha256 tag ${JSON.stringify(tag)}`)
  return match[1]
}

function compareVersions(left, right) {
  const parse = (value) => String(value || '0.0.0').split('.').map((part) => Number(part) || 0)
  const a = parse(left)
  const b = parse(right)
  for (let index = 0; index < 3; index += 1) {
    if ((a[index] || 0) !== (b[index] || 0)) return (a[index] || 0) < (b[index] || 0) ? -1 : 1
  }
  return 0
}

// Derive the content-addressed object path from a registry entry:
// objects/sha256/<file_sha256 hex>/<basename of files key>.
function objectPath(dataDir, entry, role) {
  const hex = sha256HexFromTag(
    entry.file_sha256 && entry.file_sha256[role],
    `${entry.kind} ${entry.id} file_sha256.${role}`,
  )
  const relative = entry.files && entry.files[role]
  if (typeof relative !== 'string' || relative.length === 0) {
    throw new Error(`${entry.kind} ${entry.id}: missing files.${role}`)
  }
  const path = join(dataDir, 'objects', 'sha256', hex, basename(relative))
  if (!existsSync(path)) throw new Error(`${entry.kind} ${entry.id}: missing object ${path}`)
  return path
}

function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '')
  if (value.length < 6) return null
  return [0, 2, 4].map((index) => parseInt(value.slice(index, index + 2), 16))
}

function luminance(hex) {
  const rgb = hexToRgb(hex)
  if (!rgb) return null
  const channels = rgb.map((channel) => {
    const value = channel / 255
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]
}

function swatchesFor(theme) {
  const wanted = ['keyword', 'entity.name.function', 'string', 'comment', 'number', 'keyword.constant']
  const byRole = new Map()
  for (const selector of theme.selectors || []) {
    if (Array.isArray(selector.modifiers) && selector.modifiers.length > 0) continue
    if (!byRole.has(selector.role)) byRole.set(selector.role, selector.style || {})
  }
  const picks = []
  for (const role of wanted) {
    const style = byRole.get(role)
    const color = style && style.foreground
    if (color && !picks.includes(color)) picks.push(color)
    if (picks.length >= 5) break
  }
  if (picks.length < 5) {
    const background = theme.base && theme.base.background
    for (const entry of theme.palette || []) {
      const color = entry.value
      if (!color || color === background || picks.includes(color)) continue
      picks.push(color)
      if (picks.length >= 5) break
    }
  }
  return picks.slice(0, 5)
}

function corpusSample(grammarsDir, language) {
  if (!grammarsDir) return ''
  const casesPath = join(grammarsDir, 'languages', language, 'corpus', 'cases.json')
  if (!existsSync(casesPath)) return ''
  let cases
  try {
    cases = JSON.parse(readFileSync(casesPath, 'utf8'))
  } catch {
    return ''
  }
  if (!Array.isArray(cases)) return ''
  const valid = cases.filter((entry) => (entry.tags || []).includes('valid'))
  const pool = valid.length ? valid : cases
  const withInput = pool.filter((entry) => typeof entry.input === 'string' && entry.input.length > 0)
  if (withInput.length === 0) return ''
  const under = withInput.filter((entry) => entry.input.length <= 1600)
  const pick = (under.length ? under : withInput).reduce((best, entry) =>
    entry.input.length > best.input.length ? entry : best,
  )
  return pick ? pick.input : ''
}

function buildMeta(options) {
  const indexPath = join(options.dataDir, 'index.json')
  const registry = readJson(indexPath, 'registry index')
  if (registry.kind !== 'semalume.registry' || !Array.isArray(registry.artifacts)) {
    throw new Error(`${indexPath}: expected a semalume.registry index with an artifacts array`)
  }
  const metaPath = join(options.playgroundDir, 'meta.json')
  const previousMeta = readJsonIfExists(metaPath)
  const previousLanguages = new Map(
    ((previousMeta && previousMeta.languages) || []).map((entry) => [entry.id, entry]),
  )
  const curatedIndex = readJsonIfExists(join(options.playgroundDir, 'languages', 'index.json'))
  const curatedLanguages = new Map(
    ((curatedIndex && curatedIndex.languages) || []).map((entry) => [entry.id, entry]),
  )
  const grammarsAvailable = !!options.grammarsDir && existsSync(join(options.grammarsDir, 'languages'))

  const latestByKind = (kind) => {
    const byId = new Map()
    for (const artifact of registry.artifacts) {
      if (!artifact || artifact.kind !== kind) continue
      const previous = byId.get(artifact.id)
      if (!previous || compareVersions(artifact.version, previous.version) > 0) byId.set(artifact.id, artifact)
    }
    return [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
  }
  const languageArtifacts = latestByKind('language')
  const languages = []
  for (const artifact of languageArtifacts) {
    const pkg = readJson(objectPath(options.dataDir, artifact, 'package'), `${artifact.id} package`)
    const manifestPath = grammarsAvailable
      ? join(options.grammarsDir, 'languages', artifact.id, 'manifest.json')
      : null
    const manifest = manifestPath && existsSync(manifestPath) ? readJsonIfExists(manifestPath) : null
    const previous = previousLanguages.get(artifact.id)
    const curated = curatedLanguages.get(artifact.id)
    const title = pkg.title || (manifest && manifest.title) || artifact.id
    const description =
      (manifest && manifest.description) ||
      (previous && previous.description) ||
      (curated && curated.description) ||
      pkg.description ||
      ''
    const aliases = Array.isArray(pkg.aliases) && pkg.aliases.length
      ? pkg.aliases
      : Array.isArray(manifest && manifest.aliases)
        ? manifest.aliases
        : Array.isArray(curated && curated.aliases)
          ? curated.aliases
          : []
    languages.push({ id: artifact.id, title, description, aliases })
  }

  const themeArtifacts = latestByKind('theme')
  const themes = []
  for (const artifact of themeArtifacts) {
    const theme = readJson(objectPath(options.dataDir, artifact, 'theme'), `${artifact.id} theme`)
    const background = (theme.base && theme.base.background) || null
    const lum = background ? luminance(background) : null
    themes.push({
      id: artifact.id,
      name: theme.name || artifact.id,
      dark: lum === null ? true : lum < 0.4,
      background,
      swatches: swatchesFor(theme),
    })
  }

  const meta = {
    kind: 'semalume.playground-meta',
    schema_version: '1.0.0',
    registry_version: registry.registry_version || null,
    vocabulary_version: registry.vocabulary_version || null,
    counts: { languages: languages.length, themes: themes.length },
    languages,
    themes,
  }
  return { meta, registry, grammarsAvailable, curatedLanguages }
}

function buildSamples(options, registry, grammarsAvailable, curatedLanguages) {
  const samplesPath = join(options.playgroundDir, 'samples.json')
  const existingSamples = readJsonIfExists(samplesPath)

  if (!grammarsAvailable) {
    if (existingSamples) {
      console.log('grammars corpus not found; keeping existing samples.json unchanged')
      return { samples: null, note: 'kept existing samples.json' }
    }
    // No corpus and no prior file: still preserve the curated samples.
    const samples = {}
    for (const id of [...curatedLanguages.keys()].sort()) {
      const sample = curatedLanguages.get(id) && curatedLanguages.get(id).sample
      if (typeof sample === 'string' && sample.length > 0) samples[id] = sample
    }
    const payload = {
      kind: 'semalume.playground-samples',
      schema_version: '1.0.0',
      registry_version: registry.registry_version || null,
      count: Object.keys(samples).length,
      samples,
    }
    return { samples: payload, note: 'wrote curated samples (no grammars corpus)' }
  }

  const languageIds = new Set()
  for (const artifact of registry.artifacts) {
    if (artifact.kind === 'language') languageIds.add(artifact.id)
  }
  const samples = {}
  let fromCurated = 0
  let fromCorpus = 0
  for (const id of [...languageIds].sort()) {
    const curated = curatedLanguages.get(id)
    if (curated && typeof curated.sample === 'string' && curated.sample.length > 0) {
      samples[id] = curated.sample
      fromCurated += 1
      continue
    }
    const sample = corpusSample(options.grammarsDir, id)
    if (sample) {
      samples[id] = sample
      fromCorpus += 1
    }
  }
  const payload = {
    kind: 'semalume.playground-samples',
    schema_version: '1.0.0',
    registry_version: registry.registry_version || null,
    count: Object.keys(samples).length,
    samples,
  }
  return { samples: payload, note: `curated ${fromCurated}, corpus ${fromCorpus}, total ${payload.count}/${languageIds.size}` }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const { meta, registry, grammarsAvailable, curatedLanguages } = buildMeta(options)
  const metaPath = join(options.playgroundDir, 'meta.json')
  writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n')
  console.log(
    `playground meta: ${meta.counts.languages} languages, ${meta.counts.themes} themes (registry ${meta.registry_version}) → ${metaPath}`,
  )

  const { samples, note } = buildSamples(options, registry, grammarsAvailable, curatedLanguages)
  if (samples) {
    const samplesPath = join(options.playgroundDir, 'samples.json')
    writeFileSync(samplesPath, JSON.stringify(samples, null, 2) + '\n')
    console.log(`playground samples: ${note} → ${samplesPath}`)
  }
}

main()
