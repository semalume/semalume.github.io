// Playground client controller.
//
// Split out of src/pages/playground.astro (issue #39/#56). Boots the
// register-driven language picker, theme rail, wasm renderer, diagnostics
// panel, sharing/export controls and dynamic issue prefills.

import {
  languageFileRefs,
  latestArtifacts,
  resolveBinding,
  resolveDefaultSource,
  selectArtifact,
  themeFileRef,
  validateRegister,
  verifyDigest,
  vocabularyRef,
} from '../../lib/register-loader.mjs'
import type { ThemeEntry } from './theme-rail'
import { createLanguageCombo, formatCount, type LanguageEntry } from './language-combo'
import { createThemeRail } from './theme-rail'
import { initDiagnostics } from './diagnostics'
import {
  copyText,
  decodeShareState,
  downloadText,
  encodeShareState,
  readShareTokenFromHash,
  writeShareTokenToHistory,
  type ShareState,
} from './share'

type RegistryArtifact = {
  kind: string
  id: string
  version: string
  embedded?: string[]
  files?: Record<string, string>
  file_sha256?: Record<string, string>
  urls?: Record<string, string>
}
type RegistryIndex = {
  kind: string
  schema_version?: string
  registry_version?: string
  vocabulary?: { version?: string; url?: string; sha256?: string }
  artifacts: RegistryArtifact[]
}
type MetaLanguage = { id: string; title?: string; description?: string; aliases?: string[] }
type MetaTheme = { id: string; name?: string; dark?: boolean; background?: string | null; swatches?: string[] }
type EmbeddedLanguage = { language: string; grammar_json: string; classification_json: string; compiled_plan_json?: string }
type LoadedLanguage = { grammar: string; classification: string; compiled?: string; embedded: EmbeddedLanguage[] }
type LoadedTheme = { id: string; name: string; text: string; css: string; prefix: string }
type TokenRecord = {
  offset: number
  length: number
  role: string
  modifiers: string[]
  language?: string | null
}
type TokenStream = { tokens: TokenRecord[]; diagnostics: unknown[] }

const PLAYGROUND_ROOT = '/playground'
const REGISTER_URL = new URL(`${PLAYGROUND_ROOT}/register.json`, window.location.href).href
const RUNTIME_CACHE_LIMIT = 6

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

const bench = byId<HTMLElement>('pg-bench')
const statusEl = byId<HTMLElement>('pg-status')
const announcerEl = byId<HTMLElement>('pg-announcer')
const input = byId<HTMLTextAreaElement>('pg-input')
const resetButton = byId<HTMLButtonElement>('pg-reset')
const codeEl = byId<HTMLElement>('pg-code')
const outputEl = byId<HTMLElement>('pg-output')
const legendEl = byId<HTMLElement>('pg-legend')
const inspectBodyEl = byId<HTMLElement>('pg-inspect-body')
const themeLabel = byId<HTMLElement>('pg-theme-label')
const themePicker = byId<HTMLElement>('pg-themes')
const themeCountEl = byId<HTMLElement>('pg-theme-count')
const themeFilterInput = byId<HTMLInputElement>('pg-theme-filter')
const themeEmptyEl = byId<HTMLElement>('pg-theme-empty')
const combo = byId<HTMLElement>('pg-combo')
const comboInput = byId<HTMLInputElement>('pg-language-input')
const listbox = byId<HTMLElement>('pg-language-listbox')
const languageMetaEl = byId<HTMLElement>('pg-language-meta')
const catalogCountEl = byId<HTMLElement>('pg-catalog-count')
const dirtyEl = byId<HTMLElement>('pg-dirty')
const syntaxIssueLink = byId<HTMLAnchorElement>('pg-issue-syntax')
const themeIssueLink = byId<HTMLAnchorElement>('pg-issue-theme')
const copyHtmlButton = byId<HTMLButtonElement>('pg-copy-html')
const copyTokensButton = byId<HTMLButtonElement>('pg-copy-tokens')
const shareButton = byId<HTMLButtonElement>('pg-share')
const exportButton = byId<HTMLButtonElement>('pg-export')

const diagView = initDiagnostics()

const DEFAULT_LANGUAGE_ID = bench.dataset.defaultLanguage || 'json'
const DEFAULT_THEME_ID = bench.dataset.defaultTheme || 'github.dark'

let registerDoc: any = null
let registryIndex: RegistryIndex | null = null
let metaLanguages = new Map<string, MetaLanguage>()
let metaThemes = new Map<string, MetaTheme>()
let samplesMap: Record<string, string> = {}
let vocabulary = ''
let wasm: any = null

let languageList: LanguageEntry[] = []
let languageById = new Map<string, LanguageEntry>()
let themeList: ThemeEntry[] = []
let themeById = new Map<string, ThemeEntry>()

let activeLanguage: LanguageEntry | null = null
let activeTheme: LoadedTheme | null = null
let activeRuntime: any = null
let currentThemeId = ''
let renderScheduled = false
let languageRequestId = 0
let themeRequestId = 0

let samplesLoaded = false
let samplesPromise: Promise<boolean> = Promise.resolve(false)
let shareToken: string | null = null
let shareState: ShareState | null = null
let bootPromise: Promise<void> | null = null

const drafts = new Map<string, string>()

// Content-addressed artifact texts are immutable, so URL-keyed caching is safe.
const artifactTextCache = new Map<string, Promise<string>>()
const languageDataCache = new Map<string, Promise<LoadedLanguage>>()
const themeDataCache = new Map<string, Promise<LoadedTheme>>()
const runtimeCache = new Map<string, any>()

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const comboController = createLanguageCombo({
  combo,
  input: comboInput,
  listbox,
  metaEl: languageMetaEl,
  getActive: () => activeLanguage,
  onChoose: (entry) => {
    selectLanguage(entry.id).catch((error) => {
      console.error(error)
      if (activeLanguage) comboController.setActive(activeLanguage)
      setStatus(`Could not load ${entry.title}: ${errorMessage(error)}`, true)
    })
  },
})

const themeRail = createThemeRail({
  container: themePicker,
  filterInput: themeFilterInput,
  countEl: themeCountEl,
  emptyEl: themeEmptyEl,
  getActiveId: () => currentThemeId,
  onSelect: (id) => {
    selectTheme(id).catch((error) => {
      console.error(error)
      setStatus(`Could not load theme ${id}: ${errorMessage(error)}`, true)
    })
  },
})

// -------------------------------------------------------------------------
// Fetching + integrity
// -------------------------------------------------------------------------

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} → HTTP ${response.status}`)
  return (await response.json()) as T
}

function fetchVerified(url: string, expectedSha256: string, label: string): Promise<string> {
  const cached = artifactTextCache.get(url)
  if (cached) return cached
  const promise = (async () => {
    const response = await fetch(url)
    if (!response.ok) throw new Error(`${label}: HTTP ${response.status} (${url})`)
    const buffer = await response.arrayBuffer()
    await verifyDigest(new Uint8Array(buffer), expectedSha256, label)
    return new TextDecoder().decode(buffer)
  })()
  artifactTextCache.set(url, promise)
  promise.catch(() => artifactTextCache.delete(url))
  return promise
}

async function loadVocabulary(index: RegistryIndex): Promise<string> {
  const ref = vocabularyRef(index, window.location.origin)
  if (!ref || !ref.sha256) {
    throw new Error(
      'the registry index does not publish a vocabulary sha256; refusing to load an unverified vocabulary',
    )
  }
  try {
    return await fetchVerified(ref.url, ref.sha256, 'vocabulary')
  } catch (error) {
    console.warn('[playground] registry vocabulary unavailable; verifying local fallback', error)
    // The fallback is only trusted after the same sha256 check as the registry URL.
    const response = await fetch(`${PLAYGROUND_ROOT}/vocabulary.json`)
    if (!response.ok) {
      throw new Error(`vocabulary fallback: HTTP ${response.status} (${PLAYGROUND_ROOT}/vocabulary.json)`)
    }
    const buffer = await response.arrayBuffer()
    await verifyDigest(new Uint8Array(buffer), ref.sha256, 'local vocabulary fallback')
    return new TextDecoder().decode(buffer)
  }
}

// -------------------------------------------------------------------------
// Registry resolution
// -------------------------------------------------------------------------

function findLanguageArtifact(key: string): RegistryArtifact {
  const binding = resolveBinding(registerDoc, 'language', key)
  return selectArtifact(registryIndex, 'language', binding.id, binding.version)
}

function findThemeArtifact(key: string): RegistryArtifact {
  const binding = resolveBinding(registerDoc, 'theme', key)
  return selectArtifact(registryIndex, 'theme', binding.id, binding.version)
}

function loadLanguageData(id: string): Promise<LoadedLanguage> {
  const cached = languageDataCache.get(id)
  if (cached) return cached
  const promise = (async () => {
    const entry = findLanguageArtifact(id)
    const refs = languageFileRefs(entry, window.location.origin)
    const [grammar, classification, compiled] = await Promise.all([
      fetchVerified(refs.grammar.url, refs.grammar.sha256, `language ${entry.id} grammar`),
      fetchVerified(refs.semantics.url, refs.semantics.sha256, `language ${entry.id} semantics`),
      refs.compiled
        ? fetchVerified(refs.compiled.url, refs.compiled.sha256, `language ${entry.id} compiled plan`)
        : Promise.resolve(undefined),
    ])
    const embedded = await Promise.all(
      refs.embedded.map(async (nestedId: string) => {
        const nestedEntry = findLanguageArtifact(nestedId)
        const nestedRefs = languageFileRefs(nestedEntry, window.location.origin)
        const [nestedGrammar, nestedClassification, nestedCompiled] = await Promise.all([
          fetchVerified(nestedRefs.grammar.url, nestedRefs.grammar.sha256, `embedded language ${nestedId} grammar`),
          fetchVerified(nestedRefs.semantics.url, nestedRefs.semantics.sha256, `embedded language ${nestedId} semantics`),
          nestedRefs.compiled
            ? fetchVerified(nestedRefs.compiled.url, nestedRefs.compiled.sha256, `embedded language ${nestedId} compiled plan`)
            : Promise.resolve(undefined),
        ])
        return {
          language: nestedId,
          grammar_json: nestedGrammar,
          classification_json: nestedClassification,
          ...(nestedCompiled ? { compiled_plan_json: nestedCompiled } : {}),
        }
      }),
    )
    return { grammar, classification, ...(compiled ? { compiled } : {}), embedded }
  })()
  languageDataCache.set(id, promise)
  promise.catch(() => languageDataCache.delete(id))
  return promise
}

function loadThemeData(id: string): Promise<LoadedTheme> {
  const cached = themeDataCache.get(id)
  if (cached) return cached
  const promise = (async () => {
    const entry = findThemeArtifact(id)
    const ref = themeFileRef(entry, window.location.origin)
    const text = await fetchVerified(ref.url, ref.sha256, `theme ${entry.id}`)
    const parsed = JSON.parse(text)
    const prefix: string = parsed?.media?.html?.class_prefix || 'sl-'
    const rawCss: string = wasm.renderCss(text, vocabulary, undefined)
    const meta = metaThemes.get(entry.id)
    return {
      id: entry.id,
      name: (meta && meta.name) || entry.id,
      text,
      css: scopeCss(rawCss, prefix),
      prefix,
    }
  })()
  themeDataCache.set(id, promise)
  promise.catch(() => themeDataCache.delete(id))
  return promise
}

function getRuntime(id: string, loaded: LoadedLanguage): any {
  const existing = runtimeCache.get(id)
  if (existing) {
    runtimeCache.delete(id)
    runtimeCache.set(id, existing)
    return existing
  }
  const embeddedJson = loaded.embedded.length ? JSON.stringify(loaded.embedded) : undefined
  const runtime = new wasm.Runtime(loaded.grammar, loaded.classification, undefined, embeddedJson, loaded.compiled)
  runtimeCache.set(id, runtime)
  while (runtimeCache.size > RUNTIME_CACHE_LIMIT) {
    const victim = runtimeCache.keys().next().value as string | undefined
    if (victim === undefined) break
    const old = runtimeCache.get(victim)
    runtimeCache.delete(victim)
    if (victim !== id) {
      try {
        old?.free?.()
      } catch {}
    }
  }
  return runtime
}

function buildLanguageList(index: RegistryIndex): LanguageEntry[] {
  return latestArtifacts(index, 'language').map((artifact: RegistryArtifact) => {
    const meta = metaLanguages.get(artifact.id)
    const title = (meta && meta.title) || artifact.id
    const description = (meta && meta.description) || ''
    const aliases = (meta && meta.aliases) || []
    const sample = samplesMap[artifact.id] && samplesMap[artifact.id].length
      ? samplesMap[artifact.id]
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

function buildThemeList(index: RegistryIndex): ThemeEntry[] {
  return latestArtifacts(index, 'theme').map((artifact: RegistryArtifact) => {
    const meta = metaThemes.get(artifact.id)
    return {
      id: artifact.id,
      version: artifact.version,
      name: (meta && meta.name) || artifact.id,
      dark: meta ? meta.dark !== false : true,
      background: (meta && meta.background) || null,
      swatches: meta && Array.isArray(meta.swatches) ? meta.swatches : [],
    }
  })
}

async function loadMeta(): Promise<void> {
  try {
    const metaData = await fetchJson<{ languages?: MetaLanguage[]; themes?: MetaTheme[] }>(
      `${PLAYGROUND_ROOT}/meta.json`,
    )
    metaLanguages = new Map()
    for (const entry of (metaData && metaData.languages) || []) metaLanguages.set(entry.id, entry)
    metaThemes = new Map()
    for (const entry of (metaData && metaData.themes) || []) metaThemes.set(entry.id, entry)
  } catch (error) {
    console.warn('[playground] meta.json unavailable', error)
  }
}

function startSamples(): Promise<boolean> {
  return fetchJson<{ samples?: Record<string, string> }>(`${PLAYGROUND_ROOT}/samples.json`)
    .then((data) => {
      samplesMap = (data && data.samples) || {}
      return true
    })
    .catch((error) => {
      console.warn('[playground] samples.json unavailable', error)
      return false
    })
}

async function ensureSamples(): Promise<void> {
  if (samplesLoaded) return
  await samplesPromise
  samplesLoaded = true
  for (const entry of languageList) {
    const sample = samplesMap[entry.id]
    if (typeof sample === 'string' && sample.length) entry.sample = sample
  }
  if (typeof updateDirty === 'function') updateDirty()
}

async function loadWasm(): Promise<any> {
  // @ts-ignore -- the wasm glue is served from public/playground/wasm and has no TS module entry.
  const module = await import(/* @vite-ignore */ '/playground/wasm/semalume_ts.js')
  await module.default('/playground/wasm/semalume_ts_bg.wasm')
  return module
}

// -------------------------------------------------------------------------
// Rendering
// -------------------------------------------------------------------------

function scopeCss(css: string, prefix: string): string {
  const rootSelector = `.${prefix}root`
  return css
    .split('\n')
    .map((line) => {
      const brace = line.indexOf('{')
      if (brace <= 0) return ''
      const selectors = line
        .slice(0, brace)
        .split(',')
        .map((selector) => selector.trim())
        .filter(Boolean)
      const rest = line.slice(brace)
      const scoped = selectors.map((selector) =>
        selector === rootSelector ? '.pg-output' : `.pg-output ${selector}`,
      )
      return scoped.join(',') + rest
    })
    .join('\n')
}

function ensureStyleElement(): HTMLStyleElement {
  let style = document.getElementById('pg-theme-css') as HTMLStyleElement | null
  if (!style) {
    style = document.createElement('style')
    style.id = 'pg-theme-css'
    document.head.appendChild(style)
  }
  return style
}

function announce(message: string) {
  announcerEl.textContent = ''
  window.setTimeout(() => {
    announcerEl.textContent = message
  }, 0)
}

function setStatus(message: string, isError = false, live = false) {
  statusEl.textContent = message
  bench.dataset.state = isError ? 'error' : 'ready'
  if (live || isError) announce(message)
}

function sweep() {
  bench.classList.remove('is-projecting')
  // force reflow so the one-shot animation restarts
  void bench.offsetWidth
  bench.classList.add('is-projecting')
}

function isDirty(): boolean {
  if (!activeLanguage) return false
  return input.value !== activeLanguage.sample
}

function updateDirty() {
  const dirty = isDirty()
  dirtyEl.hidden = !dirty
  bench.dataset.dirty = dirty ? 'true' : 'false'
  resetButton.title = dirty
    ? 'Restore the sample for this syntax (discards edits)'
    : 'Restore the sample for this syntax'
}

function setControlsEnabled(enabled: boolean) {
  for (const button of [resetButton, copyHtmlButton, copyTokensButton, shareButton, exportButton]) {
    button.disabled = !enabled
  }
}

function buildIssueUrl(repo: string, title: string, body: string): string {
  return `https://github.com/semalume/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`
}

function updateIssueLinks() {
  const lang = activeLanguage ? activeLanguage.id : DEFAULT_LANGUAGE_ID
  const theme = activeTheme ? activeTheme.id : DEFAULT_THEME_ID
  const rawSource = input.value || ''
  const snippet = rawSource.length > 4000 ? `${rawSource.slice(0, 4000)}\n…` : rawSource
  const playgroundUrl = `${window.location.origin}/playground/?lang=${encodeURIComponent(lang)}&theme=${encodeURIComponent(theme)}`
  const syntaxBody =
    `**Language:** ${lang}\n` +
    `**Theme:** ${theme}\n` +
    `**Playground:** ${playgroundUrl}\n\n` +
    `**Example snippet:**\n\n\`\`\`${lang}\n${snippet}\n\`\`\`\n\n` +
    `**Expected highlighting / roles:**\n\n` +
    `**Reference lexer or grammar (optional):**\n`
  syntaxIssueLink.href = buildIssueUrl('grammars', `[syntax] Missing language or construct: ${lang}`, syntaxBody)
  const themeBody =
    `**Theme:** ${theme}\n` +
    `**Language:** ${lang}\n` +
    `**Playground:** ${playgroundUrl}\n\n` +
    `**Theme name or source (e.g. Rouge / Pygments / TextMate):**\n\n` +
    `**Why it should be a default theme:**\n\n` +
    `**Palette or preview link:** ${window.location.origin}/themes/?theme=${encodeURIComponent(theme)}\n\n` +
    `**Roles or media to cover (editor, print, ANSI):**\n\n` +
    `**Snippet:**\n\n\`\`\`${lang}\n${snippet}\n\`\`\`\n`
  themeIssueLink.href = buildIssueUrl('themes', `[theme] New default theme proposal: ${theme}`, themeBody)
  if (activeLanguage) {
    const count = formatCount(languageList.length)
    catalogCountEl.textContent = `${count} languages`
  }
}

function renderNow() {
  if (!activeRuntime || !activeTheme || !activeLanguage) return
  const source = input.value
  try {
    const html: string = activeRuntime.renderHtml(source, activeTheme.text)
    const stream = JSON.parse(activeRuntime.tokenizeJson(source)) as TokenStream
    codeEl.style.color = ''
    codeEl.innerHTML = html
    // The SSR inline projection paints before boot; theme CSS takes over now.
    outputEl.removeAttribute('style')
    const roles: string[] = []
    const seen = new Set<string>()
    for (const token of stream.tokens) {
      if (token.role === 'whitespace') continue
      if (!seen.has(token.role)) {
        seen.add(token.role)
        roles.push(token.role)
      }
    }
    legendEl.replaceChildren(
      ...roles.slice(0, 12).map((role) => {
        const chip = document.createElement('span')
        chip.className = `role-chip ${activeTheme!.prefix}${role.replace(/\./g, '-')}`
        chip.textContent = role
        return chip
      }),
    )
    const stats = `${stream.tokens.length} tokens · ${roles.length} roles · ${activeLanguage.id} × ${activeTheme.id}`
    const diagnostics = Array.isArray(stream.diagnostics) ? stream.diagnostics : []
    const diagnosticCount = diagView.show(diagnostics as any[], { recovered: stream.tokens.length > 0 || source.length === 0 })
    if (diagnosticCount > 0) {
      const label = diagnosticCount === 1 ? 'diagnostic' : 'diagnostics'
      setStatus(`${stats} · ${diagnosticCount} ${label}`, false, true)
    } else {
      setStatus(stats)
    }
  } catch (error) {
    console.error(error)
    diagView.show([], { error })
    setStatus('This input could not be rendered by the wasm engine.', true)
  }
  setControlsEnabled(true)
  inspectAtCaret()
  updateIssueLinks()
  updateDirty()
}

function inspectAtCaret() {
  if (!activeRuntime || typeof activeRuntime.explainJson !== 'function') return
  const source = input.value
  const caret = input.selectionStart ?? 0
  const offset = new TextEncoder().encode(source.slice(0, caret)).length
  try {
    const info = JSON.parse(
      activeRuntime.explainJson(source, offset, activeTheme?.text, vocabulary, undefined, undefined),
    ) as {
      text?: string
      capture?: string
      path?: string
      binding?: { selector?: string; role?: string } | null
      token?: { role?: string; modifiers?: string[] } | null
      style?: { foreground?: string; bold?: boolean; italic?: boolean } | null
    }
    if (!info.token) {
      inspectBodyEl.textContent = `offset ${offset}: no token`
      return
    }
    const binding = info.binding?.role
      ? `${info.binding.selector || 'rule'} → ${info.binding.role}`
      : `default → ${info.token.role || 'text'}`
    const modifiers = info.token.modifiers?.length ? ` [${info.token.modifiers.join(', ')}]` : ''
    const style = info.style?.foreground
      ? ` · ${info.style.foreground}${info.style.bold ? ' bold' : ''}${info.style.italic ? ' italic' : ''}`
      : ''
    inspectBodyEl.textContent =
      `${JSON.stringify(info.text || '')} · capture ${info.capture || '—'}` +
      `${info.path && info.path !== info.capture ? ` (${info.path})` : ''} · ${binding}${modifiers}${style}`
  } catch (error) {
    inspectBodyEl.textContent = `inspector unavailable: ${errorMessage(error)}`
  }
}

function scheduleRender() {
  if (renderScheduled) return
  renderScheduled = true
  requestAnimationFrame(() => {
    renderScheduled = false
    renderNow()
  })
}

function syncUrl() {
  const params = new URLSearchParams(window.location.search)
  params.set('lang', activeLanguage?.id ?? '')
  params.set('theme', activeTheme?.id ?? '')
  const search = `?${params.toString()}`
  const hash = shareToken ? `#s=${shareToken}` : ''
  window.history.replaceState(null, '', `${window.location.pathname}${search}${hash}`)
  try {
    localStorage.setItem('semalume-playground-language', activeLanguage?.id ?? '')
    localStorage.setItem('semalume-playground-theme', activeTheme?.id ?? '')
  } catch {}
}

// -------------------------------------------------------------------------
// Language + theme selection
// -------------------------------------------------------------------------

async function selectLanguage(
  id: string,
  options: { updateSample?: boolean; animate?: boolean; announce?: boolean; preserveSource?: boolean } = {},
) {
  const entry = languageById.get(id)
  if (!entry) throw new Error(`unknown language: ${JSON.stringify(id)}`)
  const requestId = ++languageRequestId
  if (options.announce !== false) setStatus(`Loading ${entry.title}…`, false, true)
  if (activeLanguage && activeLanguage.id !== id && options.updateSample !== false) {
    if (isDirty()) drafts.set(activeLanguage.id, input.value)
    else drafts.delete(activeLanguage.id)
  }
  const loaded = await loadLanguageData(id)
  if (requestId !== languageRequestId) return
  const needsSample = options.updateSample !== false && options.preserveSource !== true && !samplesLoaded
  if (needsSample) {
    await ensureSamples()
    if (requestId !== languageRequestId) return
  }
  activeLanguage = entry
  activeRuntime = getRuntime(id, loaded)
  if (options.updateSample !== false && options.preserveSource !== true) {
    const draft = drafts.get(id)
    input.value = draft !== undefined ? draft : entry.sample
  }
  comboController.setActive(entry)
  renderNow()
  if (options.animate !== false) sweep()
  syncUrl()
}

async function selectTheme(id: string, options: { animate?: boolean; announce?: boolean } = {}) {
  const requestId = ++themeRequestId
  const known = themeById.get(id)
  if (options.announce !== false) setStatus(`Loading theme ${known ? known.name : id}…`, false, true)
  const loaded = await loadThemeData(id)
  if (requestId !== themeRequestId) return
  activeTheme = loaded
  currentThemeId = loaded.id
  ensureStyleElement().textContent = loaded.css
  themeLabel.textContent = loaded.name
  themeRail.setActive(id)
  renderNow()
  if (options.animate !== false) sweep()
  syncUrl()
}

// -------------------------------------------------------------------------
// Boot
// -------------------------------------------------------------------------

async function doBoot() {
  try {
    bench.dataset.state = 'loading'
    setStatus('Loading the register…')
    // Independent fetches start immediately so boot overlaps network + wasm.
    const metaPromise = loadMeta()
    samplesPromise = startSamples()
    const wasmPromise = loadWasm()

    const rawRegister = await fetchJson<unknown>(REGISTER_URL)
    validateRegister(rawRegister)
    registerDoc = rawRegister

    const defaultSource = resolveDefaultSource(registerDoc, REGISTER_URL)
    if (defaultSource.kind !== 'registry') {
      throw new Error(`the playground register must use a registry source (got "${defaultSource.kind}")`)
    }
    setStatus('Loading the registry index…')
    const index = await fetchJson<RegistryIndex>(defaultSource.indexUrl)
    if (!index || index.kind !== 'semalume.registry' || !Array.isArray(index.artifacts)) {
      throw new Error(`expected a semalume.registry index at ${defaultSource.indexUrl}`)
    }
    registryIndex = index

    setStatus('Loading the vocabulary and wasm engine…')
    const [vocabularyText, wasmModule] = await Promise.all([loadVocabulary(index), wasmPromise])
    vocabulary = vocabularyText
    wasm = wasmModule
    await metaPromise

    languageList = buildLanguageList(index)
    languageById = new Map(languageList.map((entry) => [entry.id, entry]))
    themeList = buildThemeList(index)
    themeById = new Map(themeList.map((entry) => [entry.id, entry]))
    comboController.rebuild(languageList)
    themeRail.update(themeList)
    catalogCountEl.textContent = `${formatCount(languageList.length)} languages`
    const defaultEntry = languageById.get(DEFAULT_LANGUAGE_ID)
    // The textarea is server-rendered with the default language sample; keep it
    // so the first paint matches without waiting for samples.json.
    if (defaultEntry && input.value.length > 0) defaultEntry.sample = input.value

    if (languageList.length === 0) throw new Error('the registry contains no language artifacts')
    if (themeList.length === 0) throw new Error('the registry contains no theme artifacts')

    const params = new URLSearchParams(window.location.search)
    let storedLanguage = ''
    let storedTheme = ''
    try {
      storedLanguage = localStorage.getItem('semalume-playground-language') || ''
      storedTheme = localStorage.getItem('semalume-playground-theme') || ''
    } catch {}
    const shareTokenFromUrl = readShareTokenFromHash(window.location.hash)
    if (shareTokenFromUrl) {
      shareState = await decodeShareState(shareTokenFromUrl)
      shareToken = shareState ? shareTokenFromUrl : null
    }
    const requestedLanguage = params.get('lang') || (shareState && shareState.lang) || storedLanguage || DEFAULT_LANGUAGE_ID
    const requestedTheme = params.get('theme') || (shareState && shareState.theme) || storedTheme || DEFAULT_THEME_ID
    const languageId = languageById.has(requestedLanguage)
      ? requestedLanguage
      : languageById.has(DEFAULT_LANGUAGE_ID)
        ? DEFAULT_LANGUAGE_ID
        : languageList[0].id
    const themeId = themeById.has(requestedTheme)
      ? requestedTheme
      : themeById.has(DEFAULT_THEME_ID)
        ? DEFAULT_THEME_ID
        : themeList[0].id

    let preserveSource = languageId === DEFAULT_LANGUAGE_ID
    if (shareState) {
      input.value = shareState.source
      preserveSource = true
    } else if (languageId !== DEFAULT_LANGUAGE_ID) {
      await ensureSamples()
    }

    await Promise.all([
      selectLanguage(languageId, { animate: false, announce: false, preserveSource }),
      selectTheme(themeId, { animate: false, announce: false }),
    ])
    setControlsEnabled(Boolean(activeRuntime && activeTheme && activeLanguage))
  } catch (error) {
    console.error(error)
    const message = errorMessage(error)
    setStatus(`Could not start the registry-driven playground: ${message}`, true)
    bench.dataset.state = 'error'
    codeEl.textContent =
      '// The registry-driven playground could not start.\n// Check /playground/register.json and the registry, then retry.'
    codeEl.style.color = 'var(--color-mist-300)'
    diagView.show([], { error })
    setControlsEnabled(false)
  }
}

function boot(): Promise<void> {
  if (!bootPromise) {
    bootPromise = doBoot().finally(() => {
      bootPromise = null
    })
  }
  return bootPromise
}

// -------------------------------------------------------------------------
// Events
// -------------------------------------------------------------------------

function clearShareToken() {
  if (!shareToken) return
  shareToken = null
  syncUrl()
}

input.addEventListener('input', () => {
  clearShareToken()
  updateDirty()
  scheduleRender()
})
input.addEventListener('click', inspectAtCaret)
input.addEventListener('keyup', inspectAtCaret)
document.addEventListener('selectionchange', () => {
  if (document.activeElement === input) inspectAtCaret()
})
let editorTabReleased = false
input.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    // Release Tab-to-indent so keyboard users can always move focus out of the
    // editor (WCAG 2.1.2): Escape then Tab leaves the textarea.
    editorTabReleased = true
    return
  }
  if (event.key === 'Tab' && !event.shiftKey) {
    if (editorTabReleased) {
      editorTabReleased = false
      return
    }
    event.preventDefault()
    const start = input.selectionStart
    const end = input.selectionEnd
    input.setRangeText('  ', start, end, 'end')
    scheduleRender()
    return
  }
  editorTabReleased = false
})
input.addEventListener('blur', () => {
  editorTabReleased = false
})

resetButton.addEventListener('click', async () => {
  if (!activeLanguage) return
  drafts.delete(activeLanguage.id)
  await ensureSamples()
  input.value = activeLanguage.sample
  shareState = null
  shareToken = null
  updateDirty()
  renderNow()
  syncUrl()
  input.focus()
})

copyHtmlButton.addEventListener('click', async () => {
  if (!activeRuntime || !activeTheme) return
  try {
    const html = activeRuntime.renderHtml(input.value, activeTheme.text) as string
    await copyText(html)
    setStatus('Rendered HTML copied to clipboard', false, true)
  } catch (error) {
    setStatus(`Could not copy HTML: ${errorMessage(error)}`, true)
  }
})

copyTokensButton.addEventListener('click', async () => {
  if (!activeRuntime) return
  try {
    const stream = JSON.parse(activeRuntime.tokenizeJson(input.value)) as TokenStream
    await copyText(JSON.stringify(stream, null, 2))
    setStatus('Token stream copied to clipboard', false, true)
  } catch (error) {
    setStatus(`Could not copy token stream: ${errorMessage(error)}`, true)
  }
})

shareButton.addEventListener('click', async () => {
  if (!activeLanguage || !activeTheme) return
  try {
    const token = await encodeShareState({
      v: 1,
      lang: activeLanguage.id,
      theme: activeTheme.id,
      source: input.value,
    })
    shareToken = token
    const url = writeShareTokenToHistory(token, window.location.search)
    await copyText(url)
    setStatus('Share link copied to clipboard', false, true)
  } catch (error) {
    setStatus(`Could not create share link: ${errorMessage(error)}`, true)
  }
})

exportButton.addEventListener('click', () => {
  if (!activeRuntime || !activeTheme || !activeLanguage) return
  try {
    const stream = JSON.parse(activeRuntime.tokenizeJson(input.value)) as TokenStream
    const html = activeRuntime.renderHtml(input.value, activeTheme.text) as string
    const payload = {
      kind: 'semalume.playground-export',
      schema_version: '1.0.0',
      language: activeLanguage.id,
      language_version: activeLanguage.version,
      theme: activeTheme.id,
      source: input.value,
      html,
      tokens: stream.tokens,
      diagnostics: stream.diagnostics,
    }
    downloadText(`semalume-${activeLanguage.id}-${activeTheme.id}.json`, JSON.stringify(payload, null, 2))
    setStatus(`Exported semalume-${activeLanguage.id}-${activeTheme.id}.json`, false, true)
  } catch (error) {
    setStatus(`Could not export: ${errorMessage(error)}`, true)
  }
})

diagView.setRetryHandler(() => {
  if (activeRuntime && activeTheme && activeLanguage) {
    renderNow()
    announce('Re-rendered')
  } else {
    void boot()
  }
})

bench.addEventListener('animationend', (event) => {
  if ((event.target as HTMLElement).classList.contains('pane')) {
    bench.classList.remove('is-projecting')
  }
})

void boot()
