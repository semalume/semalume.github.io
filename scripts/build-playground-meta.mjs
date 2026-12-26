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
// If the sibling grammars corpus is unavailable (as in CI snapshot refreshes)
// samples are rebuilt from the curated sample set plus previously generated
// sample text, pruned to the current registry languages and stamped with the
// current registry_version. That keeps samples.json in sync with the snapshot
// instead of silently keeping a stale sibling of meta.json.
//
// Usage:
//   node scripts/build-playground-meta.mjs [--data-dir DIR] [--playground-dir DIR]
//        [--grammars DIR] [--no-grammars] [--check]
//
// --check regenerates in memory and fails when meta.json/samples.json differ
// from what is committed (drift gate for CI).

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { latestArtifacts } from '../src/lib/register-loader.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const workspaceRoot = resolve(siteRoot, '..')

function parseArgs(argv) {
  const options = {
    dataDir: join(siteRoot, 'public', 'data'),
    playgroundDir: join(siteRoot, 'public', 'playground'),
    grammarsDir: join(workspaceRoot, 'grammars'),
    check: false,
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--data-dir') options.dataDir = resolve(argv[++index])
    else if (arg === '--playground-dir') options.playgroundDir = resolve(argv[++index])
    else if (arg === '--grammars') options.grammarsDir = resolve(argv[++index])
    else if (arg === '--no-grammars') options.grammarsDir = null
    else if (arg === '--check') options.check = true
    else if (arg === '--help' || arg === '-h') {
      console.log(
        'usage: build-playground-meta.mjs [--data-dir DIR] [--playground-dir DIR] [--grammars DIR] [--no-grammars] [--check]',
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

  const latestByKind = (kind) => latestArtifacts(registry, kind)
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
    // Prefer the current package/manifest description; previous generated meta
    // is only a last-resort fallback so stale descriptions do not stick.
    const description =
      (manifest && manifest.description) ||
      pkg.description ||
      (curated && curated.description) ||
      (previous && previous.description) ||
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

function registryLanguageIds(registry) {
  const ids = new Set()
  for (const artifact of registry.artifacts || []) {
    if (artifact && artifact.kind === 'language') ids.add(artifact.id)
  }
  return [...ids].sort()
}

function buildSamples(options, registry, grammarsAvailable, curatedLanguages) {
  const samplesPath = join(options.playgroundDir, 'samples.json')
  const existingSamples = readJsonIfExists(samplesPath)
  const languageIds = registryLanguageIds(registry)

  if (!grammarsAvailable) {
    const previousSamples =
      (existingSamples && existingSamples.samples && typeof existingSamples.samples === 'object'
        ? existingSamples.samples
        : {}) || {}
    const samples = {}
    let fromCurated = 0
    let fromPrevious = 0
    for (const id of languageIds) {
      const curated = curatedLanguages.get(id)
      const curatedSample =
        curated && typeof curated.sample === 'string' && curated.sample.length > 0 ? curated.sample : ''
      const previousSample =
        typeof previousSamples[id] === 'string' && previousSamples[id].length > 0 ? previousSamples[id] : ''
      const sample = curatedSample || previousSample
      if (!sample) continue
      samples[id] = sample
      if (curatedSample) fromCurated += 1
      else fromPrevious += 1
    }
    const payload = {
      kind: 'semalume.playground-samples',
      schema_version: '1.0.0',
      registry_version: registry.registry_version || null,
      count: Object.keys(samples).length,
      samples,
    }
    return {
      samples: payload,
      note: `rebuilt existing samples (no grammars corpus): curated ${fromCurated}, prior ${fromPrevious}, total ${payload.count}/${languageIds.length}`,
    }
  }

  const samples = {}
  let fromCurated = 0
  let fromCorpus = 0
  for (const id of languageIds) {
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
  return { samples: payload, note: `curated ${fromCurated}, corpus ${fromCorpus}, total ${payload.count}/${languageIds.length}` }
}

function readTextIfExists(path) {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return null
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  const { meta, registry, grammarsAvailable, curatedLanguages } = buildMeta(options)
  const metaPath = join(options.playgroundDir, 'meta.json')
  const metaText = JSON.stringify(meta, null, 2) + '\n'

  const { samples, note } = buildSamples(options, registry, grammarsAvailable, curatedLanguages)
  const samplesPath = join(options.playgroundDir, 'samples.json')
  const samplesText = samples ? JSON.stringify(samples, null, 2) + '\n' : null

  if (options.check) {
    const problems = []
    if (readTextIfExists(metaPath) !== metaText) problems.push('meta.json')
    if (samplesText !== null && readTextIfExists(samplesPath) !== samplesText) problems.push('samples.json')
    if (problems.length > 0) {
      console.error(
        `playground metadata is stale (${problems.join(', ')}); run \`npm run build:playground-meta\``,
      )
      process.exitCode = 1
      return
    }
    console.log(
      `playground metadata up to date: ${meta.counts.languages} languages, ${meta.counts.themes} themes (registry ${meta.registry_version})`,
    )
    return
  }

  writeFileSync(metaPath, metaText)
  console.log(
    `playground meta: ${meta.counts.languages} languages, ${meta.counts.themes} themes (registry ${meta.registry_version}) → ${metaPath}`,
  )

  if (samplesText !== null) {
    writeFileSync(samplesPath, samplesText)
    console.log(`playground samples: ${note} → ${samplesPath}`)
  }
}

main()
