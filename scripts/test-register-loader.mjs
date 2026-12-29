#!/usr/bin/env node
// Node smoke test for the register-driven playground resolution logic.
//
// Exercises the browser-independent parts of src/lib/register-loader.mjs:
//   register validation → default source → registry index → artifact selection
//   → rebased grammar/semantics/theme/vocabulary URLs → sha256 verification
//   against the registry's file_sha256 fields, plus binding/version semantics.
//
// Dependency-light: Node built-ins + WebCrypto only. Exits non-zero on failure.
//
// Usage: node scripts/test-register-loader.mjs

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  latestArtifacts,
  languageFileRefs,
  rebaseUrl,
  resolveBinding,
  resolveDefaultSource,
  resolveSource,
  selectArtifact,
  themeFileRef,
  validateRegister,
  verifyDigest,
  versionSatisfies,
  vocabularyRef,
  RegisterError,
} from '../src/lib/register-loader.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const siteRoot = resolve(here, '..')
const publicRoot = join(siteRoot, 'public')
const registerPath = join(publicRoot, 'playground', 'register.json')
const registerUrl = pathToFileURL(registerPath).href

let failures = 0
let passed = 0

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

async function check(label, fn) {
  try {
    await fn()
    console.log(`  ok    ${label}`)
    passed += 1
  } catch (error) {
    console.error(`  FAIL  ${label}: ${error && error.message ? error.message : error}`)
    failures += 1
  }
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function localFileForUrl(url) {
  const parsed = new URL(url)
  return join(publicRoot, decodeURIComponent(parsed.pathname))
}

async function readLocalBytes(url) {
  const path = localFileForUrl(url)
  assert(existsSync(path), `missing local file for ${url} (${path})`)
  return new Uint8Array(readFileSync(path))
}

console.log('register-loader smoke test\n')

const register = readJson(registerPath, 'public/playground/register.json')
const index = readJson(join(publicRoot, 'data', 'index.json'), 'public/data/index.json')
const origin = 'http://localhost:4321'

await check('register.json conforms to semalume.register (1.x)', () => {
  validateRegister(register)
  assert(register.kind === 'semalume.register', 'register kind')
  assert(register.schema_version === '1.0.0', 'register schema_version')
})

await check('validateRegister rejects invalid documents', () => {
  let threw = false
  try {
    validateRegister({ kind: 'semalume.registry', schema_version: '1.0.0' })
  } catch (error) {
    threw = error instanceof RegisterError
  }
  assert(threw, 'wrong kind should throw RegisterError')
  let threwSchema = false
  try {
    validateRegister({ kind: 'semalume.register', schema_version: '2.0.0' })
  } catch (error) {
    threwSchema = error instanceof RegisterError
  }
  assert(threwSchema, 'unsupported schema major should throw RegisterError')
})

await check('default_source resolves to the local registry index', () => {
  const source = resolveDefaultSource(register, registerUrl)
  assert(source.kind === 'registry', `expected registry source, got ${source.kind}`)
  assert(source.indexUrl.endsWith('/public/data/index.json'), `unexpected index URL ${source.indexUrl}`)
  assert(existsSync(new URL(source.indexUrl)), 'resolved index file exists')
})

await check('registry index has the expected kind and artifacts', () => {
  assert(index.kind === 'semalume.registry', `index kind ${index.kind}`)
  const languages = latestArtifacts(index, 'language')
  const themes = latestArtifacts(index, 'theme')
  assert(languages.length >= 560, `expected >= 560 languages, got ${languages.length}`)
  assert(themes.length >= 78, `expected >= 78 themes, got ${themes.length}`)
  const ids = new Set(languages.map((entry) => entry.id))
  for (const required of ['json', 'pdf', 'asn1']) assert(ids.has(required), `missing language ${required}`)
  assert(themes.some((entry) => entry.id === 'github.dark'), 'missing theme github.dark')
})

await check('unlisted json key resolves through default_source by artifact id', () => {
  const binding = resolveBinding(register, 'language', 'json')
  assert(binding.id === 'json', `binding id ${binding.id}`)
  assert(binding.version === null, `binding version ${binding.version}`)
  assert(binding.sourceName === register.default_source, `binding source ${binding.sourceName}`)
  const source = resolveSource(register, binding, registerUrl)
  assert(source.kind === 'registry', 'source kind')
  const entry = selectArtifact(index, 'language', 'json', binding.version)
  assert(entry.id === 'json', 'selected id')
})

await check('json grammar + semantics URLs rebase onto the local origin and verify sha256', async () => {
  const entry = selectArtifact(index, 'language', 'json')
  const refs = languageFileRefs(entry, origin)
  for (const role of ['grammar', 'semantics', 'compiled']) {
    const ref = refs[role]
    assert(ref, `${role} ref missing`)
    assert(ref.url.startsWith(`${origin}/data/objects/sha256/`), `${role} url not rebased: ${ref.url}`)
    assert(new URL(ref.url).pathname === new URL(entry.urls[role]).pathname, `${role} pathname changed`)
    assert(/^sha256:[0-9a-f]{64}$/.test(ref.sha256), `${role} digest shape`)
    const bytes = await readLocalBytes(ref.url)
    await verifyDigest(bytes, ref.sha256, `json ${role}`)
  }
  assert(Array.isArray(refs.embedded), 'embedded list')
})

await check('digest mismatch is rejected with a clear error', async () => {
  const entry = selectArtifact(index, 'language', 'json')
  const refs = languageFileRefs(entry, null)
  assert(refs.grammar.url === entry.urls.grammar, 'origin-less rebase is a no-op')
  const bytes = await readLocalBytes(refs.grammar.url)
  let threw = null
  try {
    await verifyDigest(bytes, `sha256:${'0'.repeat(64)}`, 'json grammar')
  } catch (error) {
    threw = error
  }
  assert(threw instanceof RegisterError, 'expected RegisterError')
  assert(/sha256 mismatch/.test(threw.message), `unexpected message: ${threw.message}`)
})

await check('rebaseUrl only rewrites /data/ URLs and leaves others untouched', () => {
  assert(
    rebaseUrl('https://www.semalume.org/data/objects/sha256/abc/x.json', origin) ===
      `${origin}/data/objects/sha256/abc/x.json`,
    'data URL should rebase',
  )
  assert(
    rebaseUrl('https://example.com/other/x.json', origin) === 'https://example.com/other/x.json',
    'non-data URL should pass through',
  )
  assert(
    rebaseUrl('https://www.semalume.org/data/x.json', null) === 'https://www.semalume.org/data/x.json',
    'null origin should pass through',
  )
})

await check('embedded-language closure resolves through the same registry and verifies', async () => {
  const entry = selectArtifact(index, 'language', 'html')
  const refs = languageFileRefs(entry, origin)
  assert(refs.embedded.length > 0, 'html should have embedded languages')
  for (const nestedId of refs.embedded) {
    const binding = resolveBinding(register, 'language', nestedId)
    const nestedEntry = selectArtifact(index, 'language', binding.id, binding.version)
    const nestedRefs = languageFileRefs(nestedEntry, origin)
    for (const role of ['grammar', 'semantics']) {
      const bytes = await readLocalBytes(nestedRefs[role].url)
      await verifyDigest(bytes, nestedRefs[role].sha256, `embedded ${nestedId} ${role}`)
    }
  }
})

await check('theme artifact resolves, rebases, and verifies sha256', async () => {
  const binding = resolveBinding(register, 'theme', 'github.dark')
  const entry = selectArtifact(index, 'theme', binding.id, binding.version)
  const ref = themeFileRef(entry, origin)
  assert(ref.url.startsWith(`${origin}/data/objects/sha256/`), `theme url not rebased: ${ref.url}`)
  const bytes = await readLocalBytes(ref.url)
  await verifyDigest(bytes, ref.sha256, 'theme github.dark')
  const theme = JSON.parse(new TextDecoder().decode(bytes))
  assert(typeof theme.name === 'string' && theme.name.length > 0, 'theme has a name')
  assert(Array.isArray(theme.selectors), 'theme has selectors')
})

await check('vocabulary URL resolves, rebases, and verifies sha256', async () => {
  const ref = vocabularyRef(index, origin)
  assert(ref, 'registry vocabulary ref')
  assert(ref.url.startsWith(`${origin}/data/objects/sha256/`), `vocabulary url not rebased: ${ref.url}`)
  const bytes = await readLocalBytes(ref.url)
  await verifyDigest(bytes, ref.sha256, 'vocabulary')
  const vocabulary = JSON.parse(new TextDecoder().decode(bytes))
  assert(vocabulary.kind === 'semalume.vocabulary', 'vocabulary kind')
})

await check('per-key bindings, version constraints, and exact versions resolve per schema', () => {
  const synthetic = {
    kind: 'semalume.register',
    schema_version: '1.0.0',
    default_source: 'site',
    sources: { site: { kind: 'registry', index: '../data/index.json' } },
    grammars: {
      js: { id: 'javascript', version: '1.0.0' },
      alias: 'json',
    },
    themes: { dark: 'github.dark' },
  }
  validateRegister(synthetic)
  const jsBinding = resolveBinding(synthetic, 'language', 'js')
  assert(jsBinding.id === 'javascript' && jsBinding.version === '1.0.0', 'explicit binding')
  const aliasBinding = resolveBinding(synthetic, 'language', 'alias')
  assert(aliasBinding.id === 'json', 'string shorthand binding')
  const fallback = resolveBinding(synthetic, 'language', 'rust')
  assert(fallback.id === 'rust' && fallback.sourceName === 'site', 'default_source fallback')
  const themeBinding = resolveBinding(synthetic, 'theme', 'dark')
  assert(themeBinding.id === 'github.dark', 'theme binding')
  const resolved = resolveSource(synthetic, jsBinding, registerUrl)
  assert(resolved.indexUrl.endsWith('/public/data/index.json'), 'binding source index URL')

  assert(selectArtifact(index, 'language', 'javascript', '1.0.0').version === '1.0.0', 'exact version')
  let threw = false
  try {
    selectArtifact(index, 'language', 'javascript', '9.9.9')
  } catch (error) {
    threw = error instanceof RegisterError
  }
  assert(threw, 'missing exact version should throw')

  assert(versionSatisfies('1.2.3', '^1.0.0'), 'caret in range')
  assert(!versionSatisfies('2.0.0', '^1.0.0'), 'caret out of range')
  assert(versionSatisfies('1.2.9', '~1.2.0'), 'tilde in range')
  assert(!versionSatisfies('1.3.0', '~1.2.0'), 'tilde out of range')
  assert(versionSatisfies('1.5.0', '>=1.0.0, <2.0.0'), 'comparator range')
  assert(!versionSatisfies('2.0.0', '>=1.0.0, <2.0.0'), 'comparator out of range')
  assert(versionSatisfies('1.0.0', '*'), 'wildcard')
  assert(versionSatisfies('1.0.0', '1.0.0'), 'exact constraint')
})

await check('all registry languages/themes have refs whose files exist locally', () => {
  const languages = latestArtifacts(index, 'language')
  const ids = new Set(languages.map((entry) => entry.id))
  for (const entry of languages) {
    const refs = languageFileRefs(entry, origin)
    for (const role of ['grammar', 'semantics']) {
      assert(existsSync(localFileForUrl(refs[role].url)), `${entry.id} ${role} file missing`)
      assert(/^sha256:[0-9a-f]{64}$/.test(refs[role].sha256), `${entry.id} ${role} digest shape`)
    }
    for (const nestedId of refs.embedded) {
      assert(ids.has(nestedId), `${entry.id} embedded ${nestedId} not in registry`)
    }
  }
  for (const entry of latestArtifacts(index, 'theme')) {
    const ref = themeFileRef(entry, origin)
    assert(existsSync(localFileForUrl(ref.url)), `${entry.id} theme file missing`)
    assert(/^sha256:[0-9a-f]{64}$/.test(ref.sha256), `${entry.id} theme digest shape`)
  }
})

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exit(1)
