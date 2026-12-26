// Share links, clipboard helpers, and export utilities for the playground.
//
// Shared snippets are encoded into the URL fragment (`#s=...`) so the source
// text never reaches a server. When CompressionStream is available the payload
// is deflate-raw compressed; otherwise it is plain base64url JSON.

export interface ShareState {
  v: 1
  lang: string
  theme: string
  source: string
}

const SHARE_PARAM = 's'

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlToBytes(text: string): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

async function pipeThrough(bytes: Uint8Array, stream: TransformStream<Uint8Array, Uint8Array>): Promise<Uint8Array> {
  const writer = stream.writable.getWriter()
  void writer.write(bytes)
  void writer.close()
  const reader = stream.readable.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      total += value.length
    }
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function supportsCompression(): boolean {
  const scope = globalThis as any
  return typeof scope.CompressionStream === 'function' && typeof scope.DecompressionStream === 'function'
}

export async function encodeShareState(state: ShareState): Promise<string> {
  const json = JSON.stringify(state)
  const bytes = new TextEncoder().encode(json)
  if (supportsCompression()) {
    try {
      const stream = new (globalThis as any).CompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>
      const compressed = await pipeThrough(bytes, stream)
      return `z${bytesToBase64Url(compressed)}`
    } catch {
      // Fall through to the uncompressed encoding.
    }
  }
  return `u${bytesToBase64Url(bytes)}`
}

export async function decodeShareState(token: string): Promise<ShareState | null> {
  try {
    const prefix = token.slice(0, 1)
    const payload = token.slice(1)
    if (!payload) return null
    let bytes: Uint8Array
    if (prefix === 'z') {
      if (!supportsCompression()) return null
      const stream = new (globalThis as any).DecompressionStream('deflate-raw') as TransformStream<Uint8Array, Uint8Array>
      const compressed = base64UrlToBytes(payload)
      bytes = await pipeThrough(compressed, stream)
    } else if (prefix === 'u') {
      bytes = base64UrlToBytes(payload)
    } else {
      return null
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.source !== 'string') return null
    return {
      v: 1,
      lang: typeof parsed.lang === 'string' ? parsed.lang : '',
      theme: typeof parsed.theme === 'string' ? parsed.theme : '',
      source: parsed.source,
    }
  } catch {
    return null
  }
}

export function readShareTokenFromHash(hash: string): string | null {
  if (!hash || hash.length < 2) return null
  const params = new URLSearchParams(hash.slice(1))
  return params.get(SHARE_PARAM)
}

export function writeShareTokenToHistory(token: string | null, baseSearch = window.location.search): string {
  const search = baseSearch ? (baseSearch.startsWith('?') ? baseSearch : `?${baseSearch}`) : ''
  const hash = token ? `#${SHARE_PARAM}=${token}` : ''
  const next = `${window.location.pathname}${search}${hash}`
  window.history.replaceState(null, '', next)
  return `${window.location.origin}${next}`
}

export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      // Fall back to the selection-based copy below (e.g. insecure context).
    }
  }
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.setAttribute('readonly', 'true')
  textarea.style.position = 'fixed'
  textarea.style.left = '-9999px'
  document.body.appendChild(textarea)
  textarea.select()
  const ok = document.execCommand && document.execCommand('copy')
  textarea.remove()
  if (!ok) throw new Error('clipboard copy was rejected')
}

export function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
