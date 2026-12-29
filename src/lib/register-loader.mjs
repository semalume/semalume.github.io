// Browser- and Node-compatible helpers for semalume.register documents and
// semalume.registry indexes.
//
// The playground uses these to stay fully register-driven: it reads
// /playground/register.json, resolves the default source to a registry index
// URL, and selects artifacts by (kind, id, version constraint) from that
// index. Artifact files are content-addressed and sha256-verified before use.
//
// Dependency-free on purpose: fetch/WebCrypto only, so the same module runs in
// the browser bundle (`src/pages/playground.astro`) and in Node smoke tests
// (`scripts/test-register-loader.mjs`).

export const REGISTER_KIND = 'semalume.register'
export const REGISTRY_KIND = 'semalume.registry'
export const SUPPORTED_SCHEMA_MAJOR = '1'

export class RegisterError extends Error {
  constructor(message) {
    super(message)
    this.name = 'RegisterError'
  }
}

const LOCATION_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/
const SOURCE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/+!#-]*$/
const VERSION_RE = /^([0-9]+)\.([0-9]+)\.([0-9]+)$/
const SHA256_RE = /^sha256:[0-9a-f]{64}$/

const SECTION_BY_KIND = {
  language: 'grammars',
  grammar: 'grammars',
  theme: 'themes',
  formatting: 'formatting',
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key)
}

// ---------------------------------------------------------------------------
// Register validation
// ---------------------------------------------------------------------------

function validateSourceSpec(spec, label) {
  if (!isObject(spec)) throw new RegisterError(`${label} must be an object`)
  if (spec.kind === 'registry') {
    if (typeof spec.index !== 'string' || spec.index.length === 0) {
      throw new RegisterError(`${label} registry source requires a non-empty index location`)
    }
    if (spec.mirrors !== undefined) {
      if (!Array.isArray(spec.mirrors) || spec.mirrors.some((mirror) => typeof mirror !== 'string' || mirror.length === 0)) {
        throw new RegisterError(`${label} mirrors must be an array of non-empty location strings`)
      }
    }
    for (const key of Object.keys(spec)) {
      if (!['kind', 'index', 'mirrors'].includes(key)) {
        throw new RegisterError(`${label} has unexpected property ${JSON.stringify(key)}`)
      }
    }
    return
  }
  if (spec.kind === 'bundle') {
    if (typeof spec.manifest !== 'string' || spec.manifest.length === 0) {
      throw new RegisterError(`${label} bundle source requires a non-empty manifest location`)
    }
    if (spec.base_url !== undefined && (typeof spec.base_url !== 'string' || spec.base_url.length === 0)) {
      throw new RegisterError(`${label} base_url must be a non-empty string`)
    }
    for (const key of Object.keys(spec)) {
      if (!['kind', 'manifest', 'base_url'].includes(key)) {
        throw new RegisterError(`${label} has unexpected property ${JSON.stringify(key)}`)
      }
    }
    return
  }
  throw new RegisterError(
    `${label} has unsupported kind ${JSON.stringify(spec.kind)} (expected "registry" or "bundle")`,
  )
}

function validateBinding(binding, label, sources, hasDefaultSource) {
  if (typeof binding === 'string') {
    if (binding.length === 0) throw new RegisterError(`${label} artifact id must be a non-empty string`)
    if (!hasDefaultSource) throw new RegisterError(`${label} has no source and the register has no default_source`)
    return
  }
  if (!isObject(binding)) {
    throw new RegisterError(`${label} must be an artifact id string or a binding object`)
  }
  for (const key of Object.keys(binding)) {
    if (!['id', 'version', 'source'].includes(key)) {
      throw new RegisterError(`${label} has unexpected property ${JSON.stringify(key)}`)
    }
  }
  if (binding.id !== undefined && (typeof binding.id !== 'string' || binding.id.length === 0)) {
    throw new RegisterError(`${label} id must be a non-empty string`)
  }
  if (binding.version !== undefined && (typeof binding.version !== 'string' || binding.version.length === 0)) {
    throw new RegisterError(`${label} version must be a non-empty string`)
  }
  if (binding.source === undefined) {
    if (!hasDefaultSource) throw new RegisterError(`${label} has no source and the register has no default_source`)
    return
  }
  if (typeof binding.source === 'string') {
    if (!sources[binding.source]) {
      throw new RegisterError(
        `${label} references unknown source ${JSON.stringify(binding.source)}; defined sources: ${
          Object.keys(sources).join(', ') || 'none'
        }`,
      )
    }
    return
  }
  validateSourceSpec(binding.source, `${label} source`)
}

/**
 * Validate the structural contract of a semalume.register document.
 * Throws RegisterError with a precise message when invalid.
 */
export function validateRegister(value) {
  if (!isObject(value)) throw new RegisterError('register document must be a JSON object')
  if (value.kind !== REGISTER_KIND) {
    throw new RegisterError(`register kind must be "${REGISTER_KIND}", got ${JSON.stringify(value.kind)}`)
  }
  if (typeof value.schema_version !== 'string' || !VERSION_RE.test(value.schema_version)) {
    throw new RegisterError(`register schema_version must be an x.y.z string, got ${JSON.stringify(value.schema_version)}`)
  }
  if (value.schema_version.split('.')[0] !== SUPPORTED_SCHEMA_MAJOR) {
    throw new RegisterError(
      `unsupported register schema_version ${JSON.stringify(value.schema_version)} (supported major: ${SUPPORTED_SCHEMA_MAJOR})`,
    )
  }
  const allowed = ['kind', 'schema_version', 'id', 'title', 'description', 'checksum', 'default_source', 'sources', 'grammars', 'themes', 'formatting']
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new RegisterError(`register has unexpected property ${JSON.stringify(key)}`)
  }
  if (value.id !== undefined && (typeof value.id !== 'string' || !/^[a-z0-9][a-z0-9._-]*$/.test(value.id))) {
    throw new RegisterError(`register id ${JSON.stringify(value.id)} is invalid`)
  }
  if (value.title !== undefined && (typeof value.title !== 'string' || value.title.length === 0)) {
    throw new RegisterError('register title must be a non-empty string')
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    throw new RegisterError('register description must be a string')
  }
  if (value.checksum !== undefined && (typeof value.checksum !== 'string' || !SHA256_RE.test(value.checksum))) {
    throw new RegisterError('register checksum must be a sha256:<64 hex> string')
  }
  const sources = {}
  if (value.sources !== undefined) {
    if (!isObject(value.sources)) throw new RegisterError('register sources must be an object')
    for (const [name, spec] of Object.entries(value.sources)) {
      if (!SOURCE_NAME_RE.test(name)) throw new RegisterError(`register source name ${JSON.stringify(name)} is invalid`)
      validateSourceSpec(spec, `source ${JSON.stringify(name)}`)
      sources[name] = spec
    }
  }
  const hasDefaultSource = value.default_source !== undefined
  if (hasDefaultSource) {
    if (typeof value.default_source !== 'string' || value.default_source.length === 0) {
      throw new RegisterError('register default_source must be a source name string')
    }
    if (!sources[value.default_source]) {
      throw new RegisterError(
        `register default_source ${JSON.stringify(value.default_source)} is not defined in sources`,
      )
    }
  }
  for (const section of ['grammars', 'themes', 'formatting']) {
    if (value[section] === undefined) continue
    if (!isObject(value[section])) throw new RegisterError(`register ${section} must be an object`)
    for (const [key, binding] of Object.entries(value[section])) {
      if (!KEY_RE.test(key)) throw new RegisterError(`register ${section} key ${JSON.stringify(key)} is invalid`)
      validateBinding(binding, `register ${section} key ${JSON.stringify(key)}`, sources, hasDefaultSource)
    }
  }
  return value
}

// ---------------------------------------------------------------------------
// Locations, sources, bindings
// ---------------------------------------------------------------------------

/** Resolve a location against the register's own URL (absolute URLs pass through). */
export function resolveLocation(location, baseUrl) {
  if (typeof location !== 'string' || location.length === 0) {
    throw new RegisterError('location must be a non-empty string')
  }
  if (LOCATION_SCHEME_RE.test(location)) return location
  if (!baseUrl) {
    throw new RegisterError(`relative location ${JSON.stringify(location)} has no base URL to resolve against`)
  }
  try {
    return new URL(location, baseUrl).href
  } catch (error) {
    throw new RegisterError(`invalid location ${JSON.stringify(location)}: ${error.message}`)
  }
}

/** Return the named source spec from a register. */
export function sourceSpecFor(register, sourceName) {
  const sources = (register && register.sources) || {}
  if (!hasOwn(sources, sourceName)) {
    throw new RegisterError(
      `unknown register source ${JSON.stringify(sourceName)}; defined sources: ${Object.keys(sources).join(', ') || 'none'}`,
    )
  }
  return sources[sourceName]
}

/** Map artifact kind to the register binding section. */
export function sectionForKind(kind) {
  const section = SECTION_BY_KIND[kind]
  if (!section) throw new RegisterError(`unknown register artifact kind: ${JSON.stringify(kind)}`)
  return section
}

/**
 * Resolve a key in a register binding section per the semalume.register
 * semantics: an explicit binding (string shorthand or object) wins; otherwise
 * the key resolves through default_source by artifact id.
 */
export function resolveBinding(register, kind, key) {
  const section = sectionForKind(kind)
  const table = (register && register[section]) || {}
  const defaultSource = register ? register.default_source : undefined
  if (!hasOwn(table, key)) {
    if (defaultSource === undefined) {
      throw new RegisterError(
        `register has no ${section} key ${JSON.stringify(key)} and no default_source`,
      )
    }
    return { kind, key, id: key, version: null, sourceName: defaultSource, sourceSpec: null }
  }
  const binding = table[key]
  if (typeof binding === 'string') {
    return {
      kind,
      key,
      id: binding,
      version: null,
      sourceName: defaultSource !== undefined ? defaultSource : null,
      sourceSpec: null,
    }
  }
  const id = binding.id !== undefined ? binding.id : key
  const version = binding.version !== undefined ? binding.version : null
  const source = binding.source !== undefined ? binding.source : defaultSource
  if (source === undefined) {
    throw new RegisterError(`register ${section} key ${JSON.stringify(key)} has no source and no default_source`)
  }
  if (typeof source === 'string') {
    return { kind, key, id, version, sourceName: source, sourceSpec: null }
  }
  return { kind, key, id, version, sourceName: null, sourceSpec: source }
}

/** Resolve a binding's source descriptor into concrete URLs. */
export function resolveSource(register, binding, registerUrl) {
  const spec = binding.sourceSpec !== null && binding.sourceSpec !== undefined
    ? binding.sourceSpec
    : sourceSpecFor(register, binding.sourceName)
  if (!isObject(spec)) throw new RegisterError('invalid register source descriptor')
  if (spec.kind === 'registry') {
    return {
      kind: 'registry',
      indexUrl: resolveLocation(spec.index, registerUrl),
      mirrors: Array.isArray(spec.mirrors)
        ? spec.mirrors.map((mirror) => resolveLocation(mirror, registerUrl))
        : [],
    }
  }
  if (spec.kind === 'bundle') {
    return {
      kind: 'bundle',
      manifestUrl: resolveLocation(spec.manifest, registerUrl),
      baseUrl: spec.base_url !== undefined ? resolveLocation(spec.base_url, registerUrl) : null,
    }
  }
  throw new RegisterError(`unsupported source kind ${JSON.stringify(spec.kind)}`)
}

/** Resolve the register's default source into concrete URLs. */
export function resolveDefaultSource(register, registerUrl) {
  if (register.default_source === undefined) {
    throw new RegisterError('register has no default_source')
  }
  return resolveSource(register, { sourceName: register.default_source, sourceSpec: null }, registerUrl)
}

// ---------------------------------------------------------------------------
// Version selection
// ---------------------------------------------------------------------------

export function parseVersion(text) {
  const match = VERSION_RE.exec(String(text ?? '').trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

export function compareSemver(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return String(a).localeCompare(String(b))
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1
  }
  return 0
}

/**
 * Evaluate a version against an exact x.y.z or a collection constraint
 * ("*", comma-separated >= <= > < = != comparators, ^x.y.z, ~x.y.z).
 */
export function versionSatisfies(version, constraint) {
  if (!parseVersion(version)) return false
  const text = String(constraint ?? '').trim()
  if (text === '' || text === '*') return true
  if (text.startsWith('^')) {
    const baseText = text.slice(1).trim()
    const base = parseVersion(baseText)
    if (!base) return false
    if (compareSemver(version, baseText) < 0) return false
    let upper
    if (base[0] > 0) upper = [base[0] + 1, 0, 0]
    else if (base[1] > 0) upper = [0, base[1] + 1, 0]
    else upper = [0, 0, base[2] + 1]
    return compareSemver(version, upper.join('.')) < 0
  }
  if (text.startsWith('~')) {
    const baseText = text.slice(1).trim()
    const base = parseVersion(baseText)
    if (!base) return false
    if (compareSemver(version, baseText) < 0) return false
    return compareSemver(version, [base[0], base[1] + 1, 0].join('.')) < 0
  }
  const comparators = text.split(',').map((part) => part.trim()).filter(Boolean)
  for (const comparator of comparators) {
    const match = /^(>=|<=|>|<|!=|=)?\s*([0-9]+\.[0-9]+\.[0-9]+)$/.exec(comparator)
    if (!match) return false
    const operator = match[1] || '='
    const cmp = compareSemver(version, match[2])
    if (operator === '=' && cmp !== 0) return false
    if (operator === '!=' && cmp === 0) return false
    if (operator === '>=' && cmp < 0) return false
    if (operator === '<=' && cmp > 0) return false
    if (operator === '>' && cmp <= 0) return false
    if (operator === '<' && cmp >= 0) return false
  }
  return true
}

/**
 * Select a registry artifact by (kind, id, version). With no version (or "*")
 * the highest version is chosen; an exact x.y.z must match exactly; any other
 * constraint picks the highest satisfying version.
 */
export function selectArtifact(index, kind, id, versionConstraint = null) {
  if (!isObject(index) || index.kind !== REGISTRY_KIND || !Array.isArray(index.artifacts)) {
    throw new RegisterError(`expected a ${REGISTRY_KIND} index with an artifacts array`)
  }
  const candidates = index.artifacts.filter((artifact) => artifact && artifact.kind === kind && artifact.id === id)
  if (candidates.length === 0) {
    throw new RegisterError(`no ${kind} artifact ${JSON.stringify(id)} in the registry index`)
  }
  const sorted = [...candidates].sort((left, right) => compareSemver(right.version, left.version))
  const constraint = versionConstraint === null || versionConstraint === undefined ? '' : String(versionConstraint).trim()
  if (constraint === '') return sorted[0]
  if (VERSION_RE.test(constraint)) {
    const exact = sorted.find((artifact) => artifact.version === constraint)
    if (!exact) {
      throw new RegisterError(
        `no ${kind} artifact ${JSON.stringify(id)} version ${constraint} (available: ${sorted.map((artifact) => artifact.version).join(', ')})`,
      )
    }
    return exact
  }
  const hit = sorted.find((artifact) => versionSatisfies(artifact.version, constraint))
  if (!hit) {
    throw new RegisterError(
      `no ${kind} artifact ${JSON.stringify(id)} satisfies version constraint ${JSON.stringify(constraint)}`,
    )
  }
  return hit
}

/**
 * Latest-version artifact per id for a kind, sorted by id. Used to build the
 * playground's language picker and theme rail from the registry alone.
 */
export function latestArtifacts(index, kind) {
  if (!isObject(index) || index.kind !== REGISTRY_KIND || !Array.isArray(index.artifacts)) {
    throw new RegisterError(`expected a ${REGISTRY_KIND} index with an artifacts array`)
  }
  const byId = new Map()
  for (const artifact of index.artifacts) {
    if (!artifact || artifact.kind !== kind) continue
    const previous = byId.get(artifact.id)
    if (!previous || compareSemver(artifact.version, previous.version) > 0) byId.set(artifact.id, artifact)
  }
  return [...byId.values()].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
}

// ---------------------------------------------------------------------------
// Artifact URLs and digests
// ---------------------------------------------------------------------------

/**
 * Content-addressed registry URLs point at https://www.semalume.org/data/...
 * When running locally (dev/preview) rebase them onto the current origin so
 * the local snapshot is read instead of production. Non-/data/ URLs pass
 * through unchanged.
 */
export function rebaseUrl(rawUrl, origin) {
  try {
    const url = new URL(rawUrl)
    if (origin && url.pathname.startsWith('/data/')) {
      return `${origin}${url.pathname}${url.search}${url.hash}`
    }
  } catch {
    // Non-URL strings pass through untouched.
  }
  return String(rawUrl)
}

/** sha256 hex digest of bytes via WebCrypto (browser and Node 18+). */
export async function sha256Hex(bytes) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle
  if (!subtle) {
    throw new RegisterError('WebCrypto (crypto.subtle) is unavailable; sha256 verification needs a secure context')
  }
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const digest = await subtle.digest('SHA-256', data)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Verify bytes against an expected "sha256:<64 hex>" digest; throws on mismatch. */
export async function verifyDigest(bytes, expected, label = 'artifact') {
  if (typeof expected !== 'string' || !SHA256_RE.test(expected)) {
    throw new RegisterError(`${label}: invalid expected sha256 ${JSON.stringify(expected)}`)
  }
  const actual = `sha256:${await sha256Hex(bytes)}`
  if (actual !== expected) {
    throw new RegisterError(`${label}: sha256 mismatch — expected ${expected}, fetched ${actual}`)
  }
  return actual
}

/** Resolve a language entry's grammar/semantics URLs and digests. */
export function languageFileRefs(entry, origin = null) {
  if (!entry || entry.kind !== 'language') throw new RegisterError('expected a language registry entry')
  const refs = { id: entry.id, version: entry.version, embedded: Array.isArray(entry.embedded) ? [...entry.embedded] : [] }
  for (const role of ['grammar', 'semantics']) {
    const url = entry.urls && entry.urls[role]
    const sha256 = entry.file_sha256 && entry.file_sha256[role]
    if (!url || !sha256) {
      throw new RegisterError(`language ${JSON.stringify(entry.id)}: registry entry is missing urls.${role}/file_sha256.${role}`)
    }
    refs[role] = { url: rebaseUrl(url, origin), sha256 }
  }
  if (entry.urls && entry.urls.compiled) {
    const sha256 = entry.file_sha256 && entry.file_sha256.compiled
    if (!sha256) {
      throw new RegisterError(
        `language ${JSON.stringify(entry.id)}: registry entry has urls.compiled but is missing file_sha256.compiled`,
      )
    }
    refs.compiled = { url: rebaseUrl(entry.urls.compiled, origin), sha256 }
  }
  return refs
}

/** Resolve a theme entry's theme URL and digest. */
export function themeFileRef(entry, origin = null) {
  if (!entry || entry.kind !== 'theme') throw new RegisterError('expected a theme registry entry')
  const url = entry.urls && entry.urls.theme
  const sha256 = entry.file_sha256 && entry.file_sha256.theme
  if (!url || !sha256) {
    throw new RegisterError(`theme ${JSON.stringify(entry.id)}: registry entry is missing urls.theme/file_sha256.theme`)
  }
  return { id: entry.id, version: entry.version, url: rebaseUrl(url, origin), sha256 }
}

/** Resolve the registry index's vocabulary URL and digest (null when absent). */
export function vocabularyRef(registry, origin = null) {
  const vocabulary = registry && registry.vocabulary
  if (!isObject(vocabulary) || !vocabulary.url || !vocabulary.sha256) return null
  return {
    url: rebaseUrl(vocabulary.url, origin),
    sha256: vocabulary.sha256,
    version: vocabulary.version || null,
  }
}
