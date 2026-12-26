#!/usr/bin/env node
// build-data-assets.mjs — deterministic builder for the site's published
// Semalume data distribution assets.
//
// Reads a built registry/bundle tree (the semalume.registry index.json plus
// bundles/<version>/semalume.bundle.json, bundles/<version>.tar.gz and bundle
// files produced by grammars tools/build_bundle.rb + tools/build_registry.rb),
// validates every checksum and cross-reference, and emits:
//
//   public/data/index.json
//   public/data/bundles/<version>/semalume.bundle.json
//   public/data/bundles/<version>/vocabulary.json
//   public/data/bundles/<version>.tar.gz
//   public/data/objects/sha256/<hex>/<basename>   (content-addressed blobs)
//   src/data/data-distribution.json               (metadata for /data)
//
// Source resolution: --source DIR (or SEMALUME_DATA_DIR / SEMALUME_DATA_SOURCE),
// otherwise the sibling directories ../grammars/dist/data and ../build,
// derived from this script's location. No machine-specific absolute paths
// are embedded in the repository code.
//
// Modes:
//   (default)  validate the source tree and rebuild the generated site assets
//   --check    validate the source tree and fail if the generated assets differ
//              (stale/missing/extra files)
//   --verify   validate/recompute from the generated assets themselves, without
//              requiring a source checkout (used by CI/deploy gates)
//
// Output is deterministic: identical source bytes produce identical output
// bytes (no timestamps, no absolute paths, canonical key order in JSON).

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const workspaceRoot = resolve(siteRoot, '..')

const DEFAULT_BASE_URL = 'https://www.semalume.org/data'
const DEFAULT_OUT_DIR = join(siteRoot, 'public', 'data')
const DEFAULT_METADATA_FILE = join(siteRoot, 'src', 'data', 'data-distribution.json')
const DEFAULT_PUBLISHED_FILE = join(siteRoot, 'src', 'data', 'published-bundles.json')
const MARKER_FILE = '.semalume-data-assets.json'
const SITE_METADATA_KIND = 'semalume.site-data-metadata'
const SITE_ASSETS_KIND = 'semalume.site-data-assets'
const PUBLISHED_BUNDLES_KIND = 'semalume.published-bundles'
const CONTRACT_SCHEMA_VERSION = '1.0.0'

const SEMVER_RE = /^[0-9]+\.[0-9]+\.[0-9]+$/
const SHA256_RE = /^sha256:[0-9a-f]{64}$/
const ID_RE = /^[a-z][a-z0-9._-]*$/

const DATA_SCHEMAS = [
  {
    kind: 'semalume.bundle',
    file: 'bundle.schema.json',
    title: 'Bundle manifest',
    description:
      'Self-contained bundle of language, theme and formatting artifacts plus the vocabulary, with file hashes and content-addressed URLs.',
  },
  {
    kind: 'semalume.collection',
    file: 'collection.schema.json',
    title: 'Collection manifest',
    description:
      'Named set of version constraints over languages, themes and formatting packages, with aliases and embedded-language inclusion.',
  },
  {
    kind: 'semalume.lock',
    file: 'lockfile.schema.json',
    title: 'Lock manifest',
    description:
      'Pinned resolution of a collection: exact versions, checksums and language pairing proofs, sorted by (kind, id).',
  },
  {
    kind: 'semalume.registry',
    file: 'registry.schema.json',
    title: 'Registry index',
    description:
      'Published registry index at /data/index.json: bundles, artifact refs with URLs and file hashes, vocabulary, licenses and provenance.',
  },
  {
    kind: 'semalume.cache-index',
    file: 'cache-index.schema.json',
    title: 'Shared cache index',
    description:
      'Local shared-cache layout index (<cache>/index.json) over immutable objects/sha256 blobs and materialized views.',
  },
].map((schema) => ({
  ...schema,
  url: `https://github.com/semalume/grammars/blob/main/schema/${schema.file}`,
}))

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function usage() {
  return `Usage:
  node scripts/build-data-assets.mjs [options]

Options:
  --source DIR        Built registry/bundle directory (default: sibling
                      ../grammars/dist/data or ../build; or SEMALUME_DATA_DIR)
  --out DIR           Site asset output directory (default: public/data)
  --metadata FILE     Generated metadata JSON path
                      (default: src/data/data-distribution.json)
  --published FILE    Published-bundle immutability lock
                      (default: src/data/published-bundles.json)
  --base-url URL      Expected registry base URL (default: inferred from
                      index.json, else ${DEFAULT_BASE_URL})
  --check             Validate source and fail if generated assets are stale
  --verify            Validate generated assets offline (no source required)
  -h, --help          Show this help`
}

function parseCli(argv) {
  const options = {
    source: undefined,
    out: undefined,
    metadata: undefined,
    published: undefined,
    baseUrl: undefined,
    check: false,
    verify: false,
    help: false,
  }
  const takeValue = (arg, index) => {
    const eq = arg.indexOf('=')
    if (eq !== -1) return [arg.slice(eq + 1), index]
    const value = argv[index + 1]
    if (value === undefined || value.startsWith('--')) {
      throw new Error(`${arg} requires a value`)
    }
    return [value, index + 1]
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const flag = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
    switch (flag) {
      case '--source':
      case '--source-dir':
      case '--data-dir': {
        const [value, next] = takeValue(arg, index)
        options.source = value
        index = next
        break
      }
      case '--out': {
        const [value, next] = takeValue(arg, index)
        options.out = value
        index = next
        break
      }
      case '--metadata': {
        const [value, next] = takeValue(arg, index)
        options.metadata = value
        index = next
        break
      }
      case '--published': {
        const [value, next] = takeValue(arg, index)
        options.published = value
        index = next
        break
      }
      case '--base-url': {
        const [value, next] = takeValue(arg, index)
        options.baseUrl = value
        index = next
        break
      }
      case '--check':
        options.check = true
        break
      case '--verify':
        options.verify = true
        break
      case '-h':
      case '--help':
        options.help = true
        break
      default:
        throw new Error(`unknown argument: ${arg}`)
    }
  }
  if (options.check && options.verify) {
    throw new Error('use either --check or --verify, not both')
  }
  return options
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function sha256HexBytes(data) {
  return createHash('sha256').update(data).digest('hex')
}

function sha256HexFile(path) {
  return sha256HexBytes(readFileSync(path))
}

function sha256Tagged(data) {
  return `sha256:${sha256HexBytes(data)}`
}

function isSha256(value) {
  return typeof value === 'string' && SHA256_RE.test(value)
}

function isSemver(value) {
  return typeof value === 'string' && SEMVER_RE.test(value)
}

function semverTuple(value) {
  return value.split('.').map((part) => Number.parseInt(part, 10))
}

function compareSemver(left, right) {
  const a = semverTuple(left)
  const b = semverTuple(right)
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

function trimSlash(url) {
  return String(url).replace(/\/+$/, '')
}

function normalizeBaseUrl(value) {
  return trimSlash(String(value))
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null'
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null'
  }
  return JSON.stringify(value)
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) return value.map(sortKeysDeep)
  if (value && typeof value === 'object') {
    const sorted = {}
    for (const key of Object.keys(value).sort()) {
      sorted[key] = sortKeysDeep(value[key])
    }
    return sorted
  }
  return value
}

function prettyJson(value) {
  return `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`
}

function manifestChecksum(manifest) {
  const { checksum: _checksum, ...payload } = manifest
  return `sha256:${sha256HexBytes(Buffer.from(canonicalJson(payload), 'utf8'))}`
}

function readFileOrThrow(path, label) {
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new Error(`${label} not found: ${path}`)
  }
  return readFileSync(path)
}

function readJsonFile(path, label) {
  const bytes = readFileOrThrow(path, label)
  const text = bytes.toString('utf8')
  let json
  try {
    json = JSON.parse(text)
  } catch (error) {
    throw new Error(`${label} is not valid JSON (${path}): ${error.message}`)
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new Error(`${label} must be a JSON object (${path})`)
  }
  return { json, text, bytes }
}

function artifactKey(entry) {
  return `${entry.kind}\u0000${entry.id}\u0000${entry.version}`
}

function artifactLabel(entry) {
  return `${entry.kind} ${entry.id} ${entry.version}`
}

function toPosixPath(value) {
  return value.split(sep).join('/')
}

function displayPath(path) {
  const rel = relative(siteRoot, path)
  if (rel && !rel.startsWith('..') && !rel.startsWith(sep)) return toPosixPath(rel)
  return path
}

function assertSafeRelativePath(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label}: path must be a non-empty string`)
  }
  const normalized = value.replace(/\\/g, '/')
  if (normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error(`${label}: unsafe path ${JSON.stringify(value)}`)
  }
  return normalized
}

function walkFiles(root, prefix = '') {
  const out = []
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      out.push(...walkFiles(root, rel))
    } else if (entry.isFile()) {
      out.push(rel)
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Source directory resolution
// ---------------------------------------------------------------------------

function defaultSourceRoots() {
  return [
    join(workspaceRoot, 'grammars', 'dist', 'data'),
    join(workspaceRoot, 'grammars', 'build', 'data'),
    join(workspaceRoot, 'build', 'data'),
    join(workspaceRoot, 'build', 'dist', 'data'),
    join(workspaceRoot, 'build'),
  ]
}

function resolveSourceDir(options) {
  const explicit = options.source || process.env.SEMALUME_DATA_DIR || process.env.SEMALUME_DATA_SOURCE
  const candidates = []
  if (explicit) {
    const root = resolve(explicit)
    candidates.push(root, join(root, 'dist', 'data'), join(root, 'data'))
  } else {
    candidates.push(...defaultSourceRoots())
  }

  const tried = []
  for (const candidate of candidates) {
    const normalized = resolve(candidate)
    if (tried.includes(normalized)) continue
    tried.push(normalized)
    const indexPath = join(normalized, 'index.json')
    if (existsSync(indexPath) && statSync(indexPath).isFile()) {
      return normalized
    }
  }
  throw new Error(
    [
      'data registry index not found (expected <source>/index.json).',
      explicit
        ? `Source: ${resolve(explicit)}`
        : 'Set --source DIR or SEMALUME_DATA_DIR, or build the data tree with grammars tools/build_bundle.rb and tools/build_registry.rb.',
      'Looked in:',
      ...tried.map((dir) => `  ${dir}`),
    ].join('\n'),
  )
}

// ---------------------------------------------------------------------------
// Tarball parsing (deterministic USTAR .tar.gz produced by build_bundle.rb)
// ---------------------------------------------------------------------------

function readCString(header, offset, length) {
  let end = offset
  const limit = offset + length
  while (end < limit && header[end] !== 0) end += 1
  return header.subarray(offset, end).toString('utf8')
}

function parseTarGz(bytes, label) {
  let tar
  try {
    tar = gunzipSync(bytes)
  } catch (error) {
    throw new Error(`${label}: invalid gzip/placeholder tarball: ${error.message}`)
  }
  const files = new Map()
  let offset = 0
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    let allZero = true
    for (let i = 0; i < 512; i += 1) {
      if (header[i] !== 0) {
        allZero = false
        break
      }
    }
    if (allZero) break

    const name = readCString(header, 0, 100)
    if (!name) {
      throw new Error(`${label}: malformed tar header at offset ${offset}`)
    }
    const prefix = readCString(header, 345, 155)
    const sizeText = readCString(header, 124, 12).trim()
    const size = Number.parseInt(sizeText || '0', 8)
    if (!Number.isFinite(size) || size < 0) {
      throw new Error(`${label}: malformed tar entry size for ${name}`)
    }
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156])
    const dataStart = offset + 512
    if (dataStart + size > tar.length) {
      throw new Error(`${label}: truncated tar entry ${name}`)
    }
    if (typeFlag === '0') {
      const fullName = (prefix ? `${prefix}/${name}` : name).replace(/^\.\//, '')
      files.set(fullName, tar.subarray(dataStart, dataStart + size))
    }
    offset = dataStart + Math.ceil(size / 512) * 512
  }
  return files
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

function validateRegistryShape(index) {
  if (index.kind !== 'semalume.registry') {
    throw new Error(
      `registry index: expected kind "semalume.registry", got ${JSON.stringify(index.kind)}`,
    )
  }
  if (index.schema_version !== CONTRACT_SCHEMA_VERSION) {
    throw new Error(
      `registry index: unsupported schema_version ${JSON.stringify(index.schema_version)} (expected ${CONTRACT_SCHEMA_VERSION})`,
    )
  }
  if (!isSemver(index.registry_version)) {
    throw new Error(
      `registry index: invalid registry_version ${JSON.stringify(index.registry_version)}`,
    )
  }
  if (!isSemver(index.vocabulary_version)) {
    throw new Error(
      `registry index: invalid vocabulary_version ${JSON.stringify(index.vocabulary_version)}`,
    )
  }
  if (!Array.isArray(index.bundles) || index.bundles.length === 0) {
    throw new Error('registry index: bundles must be a non-empty array')
  }
  if (!Array.isArray(index.artifacts)) {
    throw new Error('registry index: artifacts must be an array')
  }
  if (!Array.isArray(index.provenance)) {
    throw new Error('registry index: provenance must be an array')
  }
  if (!index.vocabulary || typeof index.vocabulary !== 'object') {
    throw new Error('registry index: missing vocabulary object')
  }
  if (!index.licenses || typeof index.licenses !== 'object' || Array.isArray(index.licenses)) {
    throw new Error('registry index: licenses must be an object')
  }
}

function validateBundleSummary(bundle, index) {
  const label = `registry bundle ${JSON.stringify(bundle?.bundle_version)}`
  if (!bundle || typeof bundle !== 'object') {
    throw new Error('registry index: bundle entry must be an object')
  }
  if (!isSemver(bundle.bundle_version)) {
    throw new Error(`${label}: invalid bundle_version`)
  }
  if (!isSemver(bundle.vocabulary_version)) {
    throw new Error(`${label}: invalid vocabulary_version`)
  }
  if (!isSha256(bundle.checksum)) {
    throw new Error(`${label}: invalid checksum`)
  }
  if (!isSha256(bundle.tarball_sha256)) {
    throw new Error(`${label}: invalid tarball_sha256`)
  }
  if (typeof bundle.manifest_url !== 'string' || !bundle.manifest_url) {
    throw new Error(`${label}: missing manifest_url`)
  }
  if (typeof bundle.tarball_url !== 'string' || !bundle.tarball_url) {
    throw new Error(`${label}: missing tarball_url`)
  }
  if (!bundle.runtime_compat || typeof bundle.runtime_compat !== 'object') {
    throw new Error(`${label}: missing runtime_compat`)
  }
  if (!isSemver(bundle.runtime_compat.min)) {
    throw new Error(`${label}: invalid runtime_compat.min`)
  }
  if (
    bundle.runtime_compat.max !== undefined &&
    !isSemver(bundle.runtime_compat.max)
  ) {
    throw new Error(`${label}: invalid runtime_compat.max`)
  }
  if (bundle.vocabulary_version !== index.vocabulary_version) {
    throw new Error(
      `${label}: vocabulary_version ${bundle.vocabulary_version} does not match registry vocabulary_version ${index.vocabulary_version}`,
    )
  }
}

function validateRefShape(entry, label) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
    throw new Error(`${label}: ref must be an object`)
  }
  if (!['language', 'theme', 'formatting'].includes(entry.kind)) {
    throw new Error(`${label}: unknown kind ${JSON.stringify(entry.kind)}`)
  }
  if (typeof entry.id !== 'string' || !ID_RE.test(entry.id)) {
    throw new Error(`${label}: invalid id ${JSON.stringify(entry.id)}`)
  }
  if (!isSemver(entry.version)) {
    throw new Error(`${label}: invalid version ${JSON.stringify(entry.version)}`)
  }
  if (!isSha256(entry.checksum)) {
    throw new Error(`${label}: invalid checksum ${JSON.stringify(entry.checksum)}`)
  }
  if (entry.files !== undefined) {
    if (!entry.files || typeof entry.files !== 'object' || Array.isArray(entry.files)) {
      throw new Error(`${label}: files must be an object`)
    }
  }
  if (entry.file_sha256 !== undefined) {
    if (
      !entry.file_sha256 ||
      typeof entry.file_sha256 !== 'object' ||
      Array.isArray(entry.file_sha256)
    ) {
      throw new Error(`${label}: file_sha256 must be an object`)
    }
  }
  if (entry.urls !== undefined) {
    if (!entry.urls || typeof entry.urls !== 'object' || Array.isArray(entry.urls)) {
      throw new Error(`${label}: urls must be an object`)
    }
  }
  const fileRoles = Object.keys(entry.files || {})
  for (const role of fileRoles) {
    const rel = assertSafeRelativePath(entry.files[role], `${label} files.${role}`)
    const sha = entry.file_sha256?.[role]
    if (!isSha256(sha)) {
      throw new Error(`${label}: missing/invalid file_sha256.${role} for ${rel}`)
    }
    if (entry.urls) {
      const url = entry.urls[role]
      if (typeof url !== 'string' || !url) {
        throw new Error(`${label}: missing urls.${role}`)
      }
    }
  }
  const extraHashes = Object.keys(entry.file_sha256 || {}).filter(
    (role) => !fileRoles.includes(role),
  )
  if (extraHashes.length > 0) {
    throw new Error(
      `${label}: file_sha256 has entries without files: ${extraHashes.join(', ')}`,
    )
  }
}

function validateBundleManifest(manifest, bundleSummary, index) {
  const label = `bundle ${bundleSummary.bundle_version}`
  if (manifest.kind !== 'semalume.bundle') {
    throw new Error(
      `${label}: expected manifest kind "semalume.bundle", got ${JSON.stringify(manifest.kind)}`,
    )
  }
  if (manifest.schema_version !== CONTRACT_SCHEMA_VERSION) {
    throw new Error(`${label}: unsupported manifest schema_version ${manifest.schema_version}`)
  }
  if (manifest.bundle_version !== bundleSummary.bundle_version) {
    throw new Error(
      `${label}: manifest bundle_version ${manifest.bundle_version} does not match registry ${bundleSummary.bundle_version}`,
    )
  }
  if (manifest.vocabulary_version !== index.vocabulary_version) {
    throw new Error(
      `${label}: manifest vocabulary_version ${manifest.vocabulary_version} does not match registry ${index.vocabulary_version}`,
    )
  }
  if (canonicalJson(manifest.runtime_compat) !== canonicalJson(bundleSummary.runtime_compat)) {
    throw new Error(`${label}: manifest runtime_compat differs from registry entry`)
  }
  if (!isSha256(manifest.checksum)) {
    throw new Error(`${label}: manifest checksum is missing or malformed`)
  }
  const computed = manifestChecksum(manifest)
  if (manifest.checksum !== computed) {
    throw new Error(
      `${label}: stale/invalid bundle manifest: checksum ${manifest.checksum} does not match computed ${computed}`,
    )
  }
  if (manifest.checksum !== bundleSummary.checksum) {
    throw new Error(
      `${label}: registry index is stale: bundle checksum ${bundleSummary.checksum} != manifest checksum ${manifest.checksum}`,
    )
  }
  if (!manifest.vocabulary || typeof manifest.vocabulary !== 'object') {
    throw new Error(`${label}: missing vocabulary reference`)
  }
  if (manifest.vocabulary.path === undefined) {
    throw new Error(`${label}: missing vocabulary.path`)
  }
  assertSafeRelativePath(manifest.vocabulary.path, `${label} vocabulary.path`)
  if (!isSha256(manifest.vocabulary.sha256)) {
    throw new Error(`${label}: invalid vocabulary.sha256`)
  }
  if (
    manifest.vocabulary_version !== index.vocabulary.version ||
    manifest.vocabulary.sha256 !== index.vocabulary.sha256
  ) {
    throw new Error(
      `${label}: vocabulary differs from registry vocabulary (version/sha256 mismatch)`,
    )
  }
  if (!Array.isArray(manifest.entries)) {
    throw new Error(`${label}: entries must be an array`)
  }
  let previous = null
  for (const entry of manifest.entries) {
    validateRefShape(entry, `${label} entry`)
    const current = [entry.kind, entry.id]
    if (previous) {
      if (
        previous[0] > current[0] ||
        (previous[0] === current[0] && previous[1] > current[1])
      ) {
        throw new Error(
          `${label}: entries are not sorted by (kind, id) at ${entry.kind} ${entry.id}`,
        )
      }
    }
    previous = current
  }
}

function validateObjectUrl(url, shaTag, label) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`${label}: invalid URL ${JSON.stringify(url)}`)
  }
  const marker = '/objects/sha256/'
  const index = parsed.pathname.indexOf(marker)
  if (index === -1) {
    throw new Error(`${label}: URL is not content-addressed (${url})`)
  }
  const rest = parsed.pathname.slice(index + marker.length)
  const parts = rest.split('/')
  if (parts.length !== 2) {
    throw new Error(`${label}: malformed object URL (${url})`)
  }
  const [hex, basename] = parts
  if (!/^[0-9a-f]{64}$/.test(hex)) {
    throw new Error(`${label}: object URL hash is not sha256 hex (${url})`)
  }
  if (`sha256:${hex}` !== shaTag) {
    throw new Error(
      `${label}: object URL hash does not match file_sha256 (${url} vs ${shaTag})`,
    )
  }
  if (!basename) {
    throw new Error(`${label}: object URL is missing a basename (${url})`)
  }
  return `objects/sha256/${hex}/${basename}`
}

function objectRelativePathFor(url, shaTag, relFile, label) {
  if (typeof url === 'string' && url.length > 0) {
    return validateObjectUrl(url, shaTag, label)
  }
  const hex = shaTag.slice('sha256:'.length)
  const basename = relFile.split('/').pop()
  return `objects/sha256/${hex}/${basename}`
}

function validateVocabulary(url, index, baseUrl) {
  const vocabulary = index.vocabulary
  if (!isSemver(vocabulary.version)) {
    throw new Error('registry index: invalid vocabulary.version')
  }
  if (vocabulary.version !== index.vocabulary_version) {
    throw new Error(
      `registry index: vocabulary.version ${vocabulary.version} does not match vocabulary_version ${index.vocabulary_version}`,
    )
  }
  if (!isSha256(vocabulary.sha256)) {
    throw new Error('registry index: invalid vocabulary.sha256')
  }
  if (typeof vocabulary.url !== 'string' || !vocabulary.url) {
    throw new Error('registry index: missing vocabulary.url')
  }
  if (!vocabulary.url.startsWith(`${baseUrl}/`)) {
    throw new Error(
      `registry index: vocabulary.url ${vocabulary.url} is outside base URL ${baseUrl}`,
    )
  }
  return validateObjectUrl(vocabulary.url, vocabulary.sha256, 'registry vocabulary')
}

function inferBaseUrl(index, options) {
  const bases = new Set()
  for (const bundle of index.bundles) {
    validateBundleSummary(bundle, index)
    const version = bundle.bundle_version
    const manifestSuffix = `/bundles/${version}/semalume.bundle.json`
    const tarballSuffix = `/bundles/${version}.tar.gz`
    if (!bundle.manifest_url.endsWith(manifestSuffix)) {
      throw new Error(
        `registry bundle ${version}: manifest_url ${bundle.manifest_url} does not end with ${manifestSuffix}`,
      )
    }
    if (!bundle.tarball_url.endsWith(tarballSuffix)) {
      throw new Error(
        `registry bundle ${version}: tarball_url ${bundle.tarball_url} does not end with ${tarballSuffix}`,
      )
    }
    const manifestBase = bundle.manifest_url.slice(0, -manifestSuffix.length)
    const tarballBase = bundle.tarball_url.slice(0, -tarballSuffix.length)
    if (manifestBase !== tarballBase) {
      throw new Error(
        `registry bundle ${version}: manifest_url and tarball_url use different base URLs`,
      )
    }
    bases.add(manifestBase)
  }
  if (bases.size > 1) {
    throw new Error(`registry index: bundles disagree on base URL: ${[...bases].join(', ')}`)
  }
  const inferred = [...bases][0]
  const expected = options.baseUrl || process.env.SEMALUME_DATA_BASE_URL
  if (expected !== undefined) {
    const normalizedExpected = normalizeBaseUrl(expected)
    if (normalizedExpected !== inferred) {
      throw new Error(
        `registry base URL ${inferred} does not match requested base URL ${normalizedExpected}`,
      )
    }
    return normalizedExpected
  }
  const baseUrl = inferred || DEFAULT_BASE_URL
  try {
    const parsed = new URL(baseUrl)
    if (!/^https?:$/.test(parsed.protocol)) throw new Error('not http(s)')
  } catch (error) {
    throw new Error(`invalid registry base URL ${JSON.stringify(baseUrl)}: ${error.message}`)
  }
  return baseUrl
}

function countKinds(entries) {
  const counts = { languages: 0, themes: 0, formatting: 0, total: 0 }
  for (const entry of entries) {
    if (entry.kind === 'language') counts.languages += 1
    else if (entry.kind === 'theme') counts.themes += 1
    else if (entry.kind === 'formatting') counts.formatting += 1
    counts.total += 1
  }
  return counts
}

function aggregateLicenses(entries) {
  const counts = {}
  for (const entry of entries) {
    const license = entry.license
    const names = new Set()
    if (typeof license === 'string' && license.length > 0) {
      names.add(license)
    } else if (Array.isArray(license)) {
      for (const name of license) {
        if (typeof name === 'string' && name.length > 0) names.add(name)
      }
    }
    for (const name of names) {
      counts[name] = (counts[name] || 0) + 1
    }
  }
  const sorted = {}
  for (const key of Object.keys(counts).sort()) sorted[key] = counts[key]
  return sorted
}

function validateLicenses(index) {
  const computed = aggregateLicenses(index.artifacts)
  const recorded = {}
  for (const key of Object.keys(index.licenses).sort()) {
    const value = index.licenses[key]
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`registry index: license count for ${key} is not a non-negative integer`)
    }
    recorded[key] = value
  }
  if (canonicalJson(computed) !== canonicalJson(recorded)) {
    throw new Error(
      `registry index is stale/invalid: license aggregation does not match artifacts (recorded ${canonicalJson(recorded)}, computed ${canonicalJson(computed)})`,
    )
  }
  return computed
}

function sitePathFor(url, baseUrl) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`invalid URL in registry: ${JSON.stringify(url)}`)
  }
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '')
  if (basePath && parsed.pathname.startsWith(`${basePath}/`)) {
    return parsed.pathname
  }
  if (!basePath) return parsed.pathname
  throw new Error(`registry URL ${url} is outside base URL ${baseUrl}`)
}

// ---------------------------------------------------------------------------
// Plan construction: validate source and compute all generated outputs
// ---------------------------------------------------------------------------

function buildPlan(sourceDir, options) {
  const indexPath = join(sourceDir, 'index.json')
  const indexRecord = readJsonFile(indexPath, 'registry index')
  const index = indexRecord.json
  validateRegistryShape(index)

  const baseUrl = inferBaseUrl(index, options)
  const vocabularyObjectRel = validateVocabulary(index.vocabulary, index, baseUrl)
  const licenses = validateLicenses(index)

  // Read registry artifacts into a map.
  const registryArtifacts = new Map()
  for (const artifact of index.artifacts) {
    validateRefShape(artifact, 'registry artifact')
    const key = artifactKey(artifact)
    if (registryArtifacts.has(key)) {
      throw new Error(`registry index: duplicate artifact ${artifactLabel(artifact)}`)
    }
    registryArtifacts.set(key, artifact)
  }

  const sortedBundles = [...index.bundles].sort((a, b) =>
    compareSemver(a.bundle_version, b.bundle_version),
  )

  const bundleRecords = []
  const unionEntries = new Map()

  for (const summary of sortedBundles) {
    const version = summary.bundle_version
    const label = `bundle ${version}`
    const tarballPath = join(sourceDir, 'bundles', `${version}.tar.gz`)
    const bundleDir = join(sourceDir, 'bundles', version)
    const manifestPath = join(bundleDir, 'semalume.bundle.json')

    const tarballBytes = readFileOrThrow(tarballPath, `${label} tarball`)
    const manifestRecord = readJsonFile(manifestPath, `${label} manifest`)
    const manifest = manifestRecord.json
    validateBundleManifest(manifest, summary, index)

    const actualTarballSha = sha256Tagged(tarballBytes)
    if (actualTarballSha !== summary.tarball_sha256) {
      throw new Error(
        `${label}: stale/invalid tarball: sha256 ${actualTarballSha} does not match registry tarball_sha256 ${summary.tarball_sha256}`,
      )
    }

    const tarFiles = parseTarGz(tarballBytes, `${label} tarball`)
    const tarManifest = tarFiles.get('semalume.bundle.json')
    if (!tarManifest) {
      throw new Error(`${label}: tarball does not contain semalume.bundle.json`)
    }
    if (sha256HexBytes(tarManifest) !== sha256HexBytes(manifestRecord.bytes)) {
      throw new Error(
        `${label}: stale tarball: semalume.bundle.json inside the tarball differs from bundles/${version}/semalume.bundle.json`,
      )
    }

    const vocabularyRel = assertSafeRelativePath(
      manifest.vocabulary.path,
      `${label} vocabulary.path`,
    )
    const tarVocabulary = tarFiles.get(vocabularyRel)
    if (!tarVocabulary) {
      throw new Error(`${label}: tarball is missing vocabulary ${vocabularyRel}`)
    }
    const vocabularySha = sha256Tagged(tarVocabulary)
    if (vocabularySha !== manifest.vocabulary.sha256) {
      throw new Error(
        `${label}: stale vocabulary in tarball: ${vocabularySha} != ${manifest.vocabulary.sha256}`,
      )
    }

    let vocabularyBytes = tarVocabulary
    const looseVocabularyPath = join(bundleDir, vocabularyRel)
    if (existsSync(looseVocabularyPath) && statSync(looseVocabularyPath).isFile()) {
      const looseBytes = readFileSync(looseVocabularyPath)
      if (sha256Tagged(looseBytes) !== manifest.vocabulary.sha256) {
        throw new Error(`${label}: stale vocabulary file ${looseVocabularyPath}`)
      }
      vocabularyBytes = looseBytes
    }

    const hasLooseTree = ['languages', 'themes', 'formatting'].some((dir) =>
      existsSync(join(bundleDir, dir)),
    )
    if (hasLooseTree && !existsSync(looseVocabularyPath)) {
      throw new Error(`${label}: bundle directory is missing ${vocabularyRel}`)
    }

    for (const entry of manifest.entries) {
      const entryLabel = `${label} ${entry.kind} ${entry.id}`
      const files = entry.files || {}
      for (const role of Object.keys(files)) {
        const relPath = assertSafeRelativePath(files[role], `${entryLabel} files.${role}`)
        const expectedSha = entry.file_sha256[role]
        const tarBytes = tarFiles.get(relPath)
        if (!tarBytes) {
          throw new Error(`${label}: tarball is missing ${relPath} (${entry.kind} ${entry.id} ${role})`)
        }
        const actualSha = sha256Tagged(tarBytes)
        if (actualSha !== expectedSha) {
          throw new Error(
            `${entryLabel}: stale tarball file ${relPath}: ${actualSha} != ${expectedSha}`,
          )
        }
        if (entry.urls && entry.urls[role]) {
          validateObjectUrl(entry.urls[role], expectedSha, `${entryLabel} urls.${role}`)
        }
        if (hasLooseTree) {
          const loosePath = join(bundleDir, relPath)
          if (!existsSync(loosePath) || !statSync(loosePath).isFile()) {
            throw new Error(`${label}: bundle directory is missing ${relPath}`)
          }
          const looseSha = sha256Tagged(readFileSync(loosePath))
          if (looseSha !== expectedSha) {
            throw new Error(
              `${entryLabel}: stale bundle file ${relPath}: ${looseSha} != ${expectedSha}`,
            )
          }
        }
      }
    }

    bundleRecords.push({
      summary,
      manifest,
      manifestBytes: manifestRecord.bytes,
      manifestPath,
      tarballPath,
      tarballBytes,
      tarFiles,
      vocabularyBytes,
      vocabularyRel,
    })

    for (const entry of manifest.entries) {
      const key = artifactKey(entry)
      if (unionEntries.has(key)) {
        if (canonicalJson(unionEntries.get(key)) !== canonicalJson(entry)) {
          throw new Error(
            `conflicting refs for ${artifactLabel(entry)} across bundles (registry is stale)`,
          )
        }
      } else {
        unionEntries.set(key, entry)
      }
    }
  }

  // Cross-check registry artifacts against the bundle manifests.
  for (const [key, entry] of unionEntries) {
    const registryEntry = registryArtifacts.get(key)
    if (!registryEntry) {
      throw new Error(
        `registry index is stale/invalid: missing artifact ${artifactLabel(entry)} present in bundle`,
      )
    }
    const { provenance: _provenance, ...expected } = entry
    if (canonicalJson(expected) !== canonicalJson(registryEntry)) {
      throw new Error(
        `registry index is stale/invalid: artifact ${artifactLabel(entry)} differs from bundle entry`,
      )
    }
  }
  for (const artifact of registryArtifacts.values()) {
    if (!unionEntries.has(artifactKey(artifact))) {
      throw new Error(
        `registry index is stale/invalid: unexpected artifact ${artifactLabel(artifact)} not present in any bundle`,
      )
    }
  }
  if (registryArtifacts.size !== index.artifacts.length) {
    throw new Error('registry index: artifact count mismatch')
  }

  // Validate provenance metadata basic shape.
  for (const record of index.provenance) {
    if (
      !record ||
      typeof record !== 'object' ||
      typeof record.id !== 'string' ||
      !record.provenance ||
      typeof record.provenance !== 'object'
    ) {
      throw new Error('registry index: malformed provenance record')
    }
  }

  // -------------------------------------------------------------------------
  // Outputs
  // -------------------------------------------------------------------------
  const outputs = new Map()
  const addOutput = (relPath, spec) => {
    const normalized = toPosixPath(relPath)
    const safe = assertSafeRelativePath(normalized, 'output')
    if (outputs.has(safe)) {
      const existing = outputs.get(safe)
      if (existing.sha256Hex !== spec.sha256Hex) {
        throw new Error(`conflicting generated outputs for ${safe}`)
      }
      return
    }
    outputs.set(safe, spec)
  }

  const indexShaHex = sha256HexBytes(indexRecord.bytes)
  addOutput('index.json', {
    sourcePath: indexPath,
    sha256Hex: indexShaHex,
    size: indexRecord.bytes.length,
  })

  for (const record of bundleRecords) {
    const version = record.summary.bundle_version
    addOutput(`bundles/${version}.tar.gz`, {
      sourcePath: record.tarballPath,
      sha256Hex: sha256HexBytes(record.tarballBytes),
      size: record.tarballBytes.length,
    })
    addOutput(`bundles/${version}/semalume.bundle.json`, {
      sourcePath: record.manifestPath,
      sha256Hex: sha256HexBytes(record.manifestBytes),
      size: record.manifestBytes.length,
    })
    const vocabularyOutputPath = `bundles/${version}/${record.vocabularyRel}`
    addOutput(vocabularyOutputPath, {
      data: record.vocabularyBytes,
      sha256Hex: index.vocabulary.sha256.slice('sha256:'.length),
      size: record.vocabularyBytes.length,
    })

    for (const entry of record.manifest.entries) {
      const files = entry.files || {}
      for (const role of Object.keys(files)) {
        const relPath = assertSafeRelativePath(files[role], `${artifactLabel(entry)} files.${role}`)
        const shaTag = entry.file_sha256[role]
        const objectRel = objectRelativePathFor(
          entry.urls?.[role],
          shaTag,
          relPath,
          `bundle ${version} ${artifactLabel(entry)} urls.${role}`,
        )
        const bytes = record.tarFiles.get(relPath)
        if (!bytes) {
          throw new Error(
            `bundle ${version}: missing ${relPath} for object ${objectRel}`,
          )
        }
        addOutput(objectRel, {
          data: bytes,
          sha256Hex: shaTag.slice('sha256:'.length),
          size: bytes.length,
        })
      }
    }
  }

  // Vocabulary object (referenced by registry.vocabulary.url). Its bytes and
  // sha256 were verified against every bundle manifest above.
  const vocabularyBytes = bundleRecords[0].vocabularyBytes
  addOutput(vocabularyObjectRel, {
    data: vocabularyBytes,
    sha256Hex: index.vocabulary.sha256.slice('sha256:'.length),
    size: vocabularyBytes.length,
  })

  const markerText = prettyJson({
    kind: SITE_ASSETS_KIND,
    schema_version: CONTRACT_SCHEMA_VERSION,
  })
  addOutput(MARKER_FILE, {
    data: Buffer.from(markerText, 'utf8'),
    sha256Hex: sha256HexBytes(Buffer.from(markerText, 'utf8')),
    size: Buffer.byteLength(markerText),
  })

  // Metadata consumed by /data.
  const registryCounts = countKinds(index.artifacts)
  const licenseList = Object.keys(licenses)
    .sort()
    .map((id) => ({ id, count: licenses[id] }))

  const metadata = {
    kind: SITE_METADATA_KIND,
    schema_version: CONTRACT_SCHEMA_VERSION,
    base_url: baseUrl,
    registry: {
      schema_version: index.schema_version,
      registry_version: index.registry_version,
      vocabulary_version: index.vocabulary_version,
      url: `${baseUrl}/index.json`,
      site_path: sitePathFor(`${baseUrl}/index.json`, baseUrl),
      sha256: `sha256:${indexShaHex}`,
      artifact_count: index.artifacts.length,
      provenance_count: index.provenance.length,
      counts: registryCounts,
      licenses: licenseList,
      vocabulary: {
        version: index.vocabulary.version,
        url: index.vocabulary.url,
        site_path: sitePathFor(index.vocabulary.url, baseUrl),
        sha256: index.vocabulary.sha256,
      },
    },
    bundles: bundleRecords.map((record) => {
      const summary = record.summary
      const version = summary.bundle_version
      return {
        bundle_version: version,
        vocabulary_version: summary.vocabulary_version,
        runtime_compat: sortKeysDeep(summary.runtime_compat),
        checksum: summary.checksum,
        manifest: {
          url: summary.manifest_url,
          site_path: sitePathFor(summary.manifest_url, baseUrl),
          sha256: sha256Tagged(record.manifestBytes),
          bytes: record.manifestBytes.length,
        },
        tarball: {
          url: summary.tarball_url,
          site_path: sitePathFor(summary.tarball_url, baseUrl),
          sha256: summary.tarball_sha256,
          bytes: record.tarballBytes.length,
        },
        counts: countKinds(record.manifest.entries),
      }
    }),
    counts: registryCounts,
    licenses: licenseList,
    schemas: DATA_SCHEMAS,
  }

  const metadataText = prettyJson(metadata)

  return {
    baseUrl,
    metadata,
    metadataText,
    outputs,
    bundleCount: bundleRecords.length,
    artifactCount: index.artifacts.length,
    counts: registryCounts,
  }
}

// ---------------------------------------------------------------------------
// Published-bundle immutability
// ---------------------------------------------------------------------------
//
// Once a bundle_version is published its bytes must never change. The lock
// file records the canonical manifest checksum plus the manifest file and
// tarball digests for every published version; rebuilding a recorded version
// with different bytes (or dropping one) fails the build instead of silently
// mutating the "immutable" bundle in place.

function planPublishedSummary(plan) {
  return plan.metadata.bundles
    .map((bundle) => ({
      bundle_version: bundle.bundle_version,
      checksum: bundle.checksum,
      manifest_sha256: bundle.manifest.sha256,
      manifest_bytes: bundle.manifest.bytes,
      tarball_sha256: bundle.tarball.sha256,
      tarball_bytes: bundle.tarball.bytes,
    }))
    .sort((a, b) => compareSemver(a.bundle_version, b.bundle_version))
}

function readPublishedBundles(path) {
  if (!existsSync(path)) return null
  const record = readJsonFile(path, 'published-bundles lock')
  const doc = record.json
  if (doc.kind !== PUBLISHED_BUNDLES_KIND) {
    throw new Error(
      `${path}: expected kind ${JSON.stringify(PUBLISHED_BUNDLES_KIND)}, got ${JSON.stringify(doc.kind)}`,
    )
  }
  if (!Array.isArray(doc.bundles)) {
    throw new Error(`${path}: bundles must be an array`)
  }
  for (const entry of doc.bundles) {
    if (!entry || typeof entry !== 'object' || !isSemver(entry.bundle_version)) {
      throw new Error(`${path}: malformed published bundle entry`)
    }
    for (const field of ['checksum', 'manifest_sha256', 'tarball_sha256']) {
      if (!isSha256(entry[field])) {
        throw new Error(`${path}: bundle ${entry.bundle_version} has invalid ${field}`)
      }
    }
  }
  return doc
}

function comparePublishedEntry(recorded, current) {
  const fields = ['checksum', 'manifest_sha256', 'manifest_bytes', 'tarball_sha256', 'tarball_bytes']
  const diffs = []
  for (const field of fields) {
    if (recorded[field] !== current[field]) {
      diffs.push(`${field}: published ${recorded[field]} != rebuilt ${current[field]}`)
    }
  }
  return diffs
}

function verifyPublishedBundles(current, published, path) {
  if (!published) {
    throw new Error(
      `${path}: missing published-bundles lock; run \`npm run build:data\` to publish new bundle versions`,
    )
  }
  const byVersion = new Map((published.bundles || []).map((entry) => [entry.bundle_version, entry]))
  const currentByVersion = new Map(current.map((entry) => [entry.bundle_version, entry]))
  for (const entry of current) {
    const recorded = byVersion.get(entry.bundle_version)
    if (!recorded) {
      throw new Error(
        `published bundle ${entry.bundle_version} is not recorded in ${path}; rebuild with \`npm run build:data\` to record a newly published version`,
      )
    }
    const diffs = comparePublishedEntry(recorded, entry)
    if (diffs.length > 0) {
      throw new Error(
        `published bundle ${entry.bundle_version} is immutable and its bytes changed:\n  - ${diffs.join('\n  - ')}`,
      )
    }
  }
  for (const recorded of published.bundles || []) {
    if (!currentByVersion.has(recorded.bundle_version)) {
      throw new Error(
        `published bundle ${recorded.bundle_version} is recorded in ${path} but missing from the registry snapshot`,
      )
    }
  }
}

function mergePublishedBundles(current, published, path) {
  if (published) verifyPublishedBundles(current, published, path)
  const existing = published ? published.bundles || [] : []
  const byVersion = new Map(existing.map((entry) => [entry.bundle_version, entry]))
  const merged = [...existing]
  for (const entry of current) {
    if (!byVersion.has(entry.bundle_version)) {
      byVersion.set(entry.bundle_version, entry)
      merged.push(entry)
    }
  }
  merged.sort((a, b) => compareSemver(a.bundle_version, b.bundle_version))
  const doc = {
    kind: PUBLISHED_BUNDLES_KIND,
    schema_version: CONTRACT_SCHEMA_VERSION,
    policy:
      'Append-only immutability lock: once a bundle_version is published its checksum, manifest sha256/bytes and tarball sha256/bytes must never change. build-data-assets fails when a recorded version is rebuilt with different bytes.',
    bundles: merged,
  }
  const text = prettyJson(doc)
  const previousText = published ? readFileSync(path, 'utf8') : null
  return { doc, text, changed: previousText !== text }
}

function writeTextAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  try {
    writeFileSync(tmp, text)
    renameSync(tmp, path)
  } finally {
    if (existsSync(tmp)) rmSync(tmp, { force: true })
  }
}

// ---------------------------------------------------------------------------
// Compare / write
// ---------------------------------------------------------------------------

function readMetadataIfPresent(metadataFile) {
  if (!existsSync(metadataFile) || !statSync(metadataFile).isFile()) return null
  return readFileSync(metadataFile, 'utf8')
}

function assertMetadataFileOwned(metadataFile) {
  const existing = readMetadataIfPresent(metadataFile)
  if (existing === null) return
  let parsed
  try {
    parsed = JSON.parse(existing)
  } catch {
    throw new Error(
      `refusing to overwrite existing non-generated metadata file: ${metadataFile}`,
    )
  }
  if (parsed?.kind !== SITE_METADATA_KIND) {
    throw new Error(
      `refusing to overwrite existing metadata file with unexpected kind ${JSON.stringify(parsed?.kind)}: ${metadataFile}`,
    )
  }
}

function checkGenerated(outDir, metadataFile, plan) {
  const problems = []
  if (!existsSync(outDir) || !statSync(outDir).isDirectory()) {
    throw new Error(
      `generated data assets directory not found: ${outDir} (run \`npm run build:data\`)`,
    )
  }
  for (const [relPath, spec] of plan.outputs) {
    const target = join(outDir, ...relPath.split('/'))
    if (!existsSync(target) || !statSync(target).isFile()) {
      problems.push(`missing: ${relPath}`)
      continue
    }
    if (sha256HexFile(target) !== spec.sha256Hex) {
      problems.push(`stale: ${relPath}`)
    }
  }
  const actualFiles = walkFiles(outDir).filter((rel) => rel !== '.DS_Store')
  for (const rel of actualFiles) {
    if (!plan.outputs.has(rel)) problems.push(`unexpected: ${rel}`)
  }
  const existingMetadata = readMetadataIfPresent(metadataFile)
  if (existingMetadata === null) {
    problems.push(`missing metadata: ${toPosixPath(relative(siteRoot, metadataFile))}`)
  } else if (existingMetadata !== plan.metadataText) {
    problems.push(`stale metadata: ${toPosixPath(relative(siteRoot, metadataFile))}`)
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 40)
    const more = problems.length > shown.length ? `\n  … and ${problems.length - shown.length} more` : ''
    throw new Error(
      `generated data assets are stale (${problems.length} problem${problems.length === 1 ? '' : 's'}); run \`npm run build:data\`:\n  ${shown.join('\n  ')}${more}`,
    )
  }
  console.log(
    `data assets up to date: ${plan.outputs.size} files, ${plan.bundleCount} bundle(s), ${plan.artifactCount} artifact(s)`,
  )
}

function writeGenerated(outDir, metadataFile, plan) {
  // Never clobber an unrelated directory.
  if (existsSync(outDir)) {
    if (!statSync(outDir).isDirectory()) {
      throw new Error(`output path is not a directory: ${outDir}`)
    }
    const entries = readdirSync(outDir)
    if (entries.length > 0 && !existsSync(join(outDir, MARKER_FILE))) {
      throw new Error(
        `refusing to overwrite non-generated directory ${outDir} (missing ${MARKER_FILE})`,
      )
    }
  }
  assertMetadataFileOwned(metadataFile)

  const parent = dirname(outDir)
  mkdirSync(parent, { recursive: true })
  const staging = mkdtempSync(join(parent, '.semalume-data-staging-'))
  let backup = null
  try {
    for (const [relPath, spec] of plan.outputs) {
      const target = join(staging, ...relPath.split('/'))
      mkdirSync(dirname(target), { recursive: true })
      if (spec.data !== undefined) {
        writeFileSync(target, spec.data)
      } else if (spec.sourcePath) {
        copyFileSync(spec.sourcePath, target)
      } else {
        throw new Error(`output ${relPath} has no data source`)
      }
      const writtenSha = sha256HexFile(target)
      if (writtenSha !== spec.sha256Hex) {
        throw new Error(`internal error: wrote ${relPath} with unexpected digest`)
      }
    }
    if (existsSync(outDir)) {
      backup = `${outDir}.backup-${process.pid}-${Date.now()}`
      renameSync(outDir, backup)
    }
    try {
      renameSync(staging, outDir)
    } catch (error) {
      if (backup) renameSync(backup, outDir)
      throw error
    }
    if (backup) rmSync(backup, { recursive: true, force: true })
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true })
  }

  mkdirSync(dirname(metadataFile), { recursive: true })
  const metadataTmp = `${metadataFile}.tmp-${process.pid}`
  try {
    writeFileSync(metadataTmp, plan.metadataText)
    renameSync(metadataTmp, metadataFile)
  } finally {
    if (existsSync(metadataTmp)) rmSync(metadataTmp, { force: true })
  }

  const bundleSummary = plan.metadata.bundles
    .map((bundle) => bundle.bundle_version)
    .join(', ')
  console.log(
    `wrote ${displayPath(outDir)} (${plan.outputs.size} files) and ` +
      `${displayPath(metadataFile)}: ` +
      `${plan.bundleCount} bundle(s) [${bundleSummary}], ${plan.artifactCount} artifact(s) ` +
      `(${plan.counts.languages} languages, ${plan.counts.themes} themes, ${plan.counts.formatting} formatting)`,
  )
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main(argv) {
  const options = parseCli(argv)
  if (options.help) {
    console.log(usage())
    return 0
  }
  const outDir = resolve(options.out || process.env.SEMALUME_DATA_OUT || DEFAULT_OUT_DIR)
  const metadataFile = resolve(
    options.metadata || process.env.SEMALUME_DATA_METADATA || DEFAULT_METADATA_FILE,
  )
  const publishedFile = resolve(
    options.published || process.env.SEMALUME_PUBLISHED_BUNDLES || DEFAULT_PUBLISHED_FILE,
  )
  const published = readPublishedBundles(publishedFile)

  if (options.verify) {
    // Recompute from the published generated assets themselves: index.json,
    // bundle manifests, tarballs and objects under public/data.
    if (!existsSync(join(outDir, 'index.json'))) {
      throw new Error(
        `cannot verify: ${outDir} has no index.json (run \`npm run build:data\` first)`,
      )
    }
    if (!existsSync(metadataFile)) {
      throw new Error(
        `cannot verify: metadata file not found: ${metadataFile} (run \`npm run build:data\`)`,
      )
    }
    const plan = buildPlan(outDir, options)
    checkGenerated(outDir, metadataFile, plan)
    verifyPublishedBundles(planPublishedSummary(plan), published, publishedFile)
    console.log(
      `published bundle immutability verified: ${planPublishedSummary(plan)
        .map((bundle) => bundle.bundle_version)
        .join(', ')}`,
    )
    return 0
  }

  const sourceDir = resolveSourceDir(options)
  const plan = buildPlan(sourceDir, options)
  const summary = planPublishedSummary(plan)
  if (options.check) {
    checkGenerated(outDir, metadataFile, plan)
    verifyPublishedBundles(summary, published, publishedFile)
    return 0
  }
  // Refuse to rewrite a published version with different bytes; only new
  // bundle versions are appended to the lock.
  const merged = mergePublishedBundles(summary, published, publishedFile)
  writeGenerated(outDir, metadataFile, plan)
  if (merged.changed) {
    writeTextAtomic(publishedFile, merged.text)
    console.log(
      `recorded published bundle locks: ${merged.doc.bundles
        .map((bundle) => bundle.bundle_version)
        .join(', ')} → ${displayPath(publishedFile)}`,
    )
  }
  return 0
}

try {
  process.exitCode = main(process.argv.slice(2))
} catch (error) {
  console.error(`build-data-assets: error: ${error.message}`)
  process.exitCode = 1
}
