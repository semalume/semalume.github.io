// Shared local static server + headless Chrome/CDP helpers for the browser
// gates (scripts/browser-smoke.mjs and scripts/check-browser-budgets.mjs).
//
// No browser automation dependency: Chrome is driven through the DevTools
// protocol over Node's built-in WebSocket (Node >= 22), so the only installed
// dependency for the browser gates is axe-core.

import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { gzipSync } from 'node:zlib'

export const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.gz': 'application/gzip',
  '.map': 'application/json; charset=utf-8',
}

// Transferred payload types; mirrors what GitHub Pages gzips in production.
const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.wasm', '.svg', '.txt', '.xml', '.map'])

export function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find((candidate) => existsSync(candidate)) || null
}

/**
 * Serve a built site directory over a loopback HTTP server.
 *
 * With `compress: true` compressible responses are sent gzip-encoded (level 9,
 * cached per file) when the client advertises `accept-encoding: gzip`, which
 * matches the transfer sizes GitHub Pages serves and makes throttled network
 * budgets reflect production payloads instead of uncompressed localhost.
 */
export function startServer(root, { compress = false } = {}) {
  const gzipCache = new Map()
  const gzipped = (file, body) => {
    const mtime = statSync(file).mtimeMs
    const cached = gzipCache.get(file)
    if (cached && cached.mtime === mtime) return cached.body
    const compressed = gzipSync(body, { level: 9 })
    gzipCache.set(file, { mtime, body: compressed })
    return compressed
  }

  const server = createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const path = decodeURIComponent(url.pathname)
      const candidates = []
      if (path.endsWith('/')) candidates.push(join(root, path, 'index.html'))
      else candidates.push(join(root, path), join(root, path, 'index.html'), join(root, `${path}.html`))
      const file = candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile())
      if (!file) {
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
        return
      }
      const extension = extname(file)
      const body = readFileSync(file)
      const headers = {
        'content-type': CONTENT_TYPES[extension] || 'application/octet-stream',
        'cache-control': 'no-store',
      }
      const acceptEncoding = String(req.headers['accept-encoding'] || '')
      if (compress && COMPRESSIBLE.has(extension) && /\bgzip\b/.test(acceptEncoding)) {
        const encoded = gzipped(file, body)
        headers['content-encoding'] = 'gzip'
        headers.vary = 'Accept-Encoding'
        headers['content-length'] = encoded.length
        res.writeHead(200, headers)
        res.end(encoded)
        return
      }
      headers['content-length'] = body.length
      res.writeHead(200, headers)
      res.end(body)
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(String(error))
    }
  })
  return new Promise((resolveServer) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolveServer({ server, origin: `http://127.0.0.1:${address.port}` })
    })
  })
}

export function runProcess(command, args, timeout) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeout)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 200000) stderr += chunk
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      rejectRun(error)
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolveRun({ status: code, stdout, stderr, timedOut })
    })
  })
}

// Chrome flags that keep background work from perturbing measurements.
const CHROME_FLAGS = [
  '--headless=new',
  '--remote-debugging-port=0',
  '--no-sandbox',
  '--disable-gpu',
  '--disable-dev-shm-usage',
  '--hide-scrollbars',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--disable-client-side-phishing-detection',
  '--disable-component-update',
  '--disable-default-apps',
  '--disable-popup-blocking',
  '--disable-prompt-on-repost',
  '--disable-sync',
  '--disable-hang-monitor',
  '--disable-ipc-flooding-protection',
  '--metrics-recording-only',
  '--force-color-profile=srgb',
  '--enable-precise-memory-info',
  '--disable-features=Translate,BackForwardCache,AcceptCHFrame,MediaRouter,OptimizationHints',
  '--password-store=basic',
  '--use-mock-keychain',
]

/**
 * Launch headless Chrome with the DevTools protocol on an ephemeral port and a
 * throwaway profile directory. Returns the browser websocket URL plus a
 * `close()` that kills the browser and removes the profile.
 */
export async function launchChrome(chrome, { extraArgs = [], timeout = 30000 } = {}) {
  const profileDir = mkdtempSync(join(tmpdir(), 'semalume-cdp-'))
  // Detached on POSIX so close() can signal the whole process group: killing
  // only the browser process can orphan helper processes that keep HTTP
  // connections (and the Node event loop) alive.
  const child = spawn(chrome, [...CHROME_FLAGS, `--user-data-dir=${profileDir}`, ...extraArgs, 'about:blank'], {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  })
  let stderr = ''
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`chrome did not expose DevTools within ${timeout}ms: ${stderr.slice(-500)}`))
    }, timeout)
    const onData = (chunk) => {
      stderr += chunk
      const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/)
      if (match) {
        clearTimeout(timer)
        resolve(match[1])
      }
    }
    child.stderr.on('data', onData)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`chrome exited before DevTools was ready (status ${code}): ${stderr.slice(-500)}`))
    })
  })
  const killBrowser = () => {
    try {
      if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL')
      else child.kill('SIGKILL')
    } catch {
      try {
        child.kill('SIGKILL')
      } catch {}
    }
  }
  // Safety net: a detached browser must not outlive this process.
  process.once('exit', killBrowser)
  const close = async () => {
    killBrowser()
    await new Promise((resolveExit) => {
      if (child.exitCode !== null || child.signalCode !== null) return resolveExit()
      const timer = setTimeout(resolveExit, 5000)
      child.once('exit', () => {
        clearTimeout(timer)
        resolveExit()
      })
    })
    try {
      // Chrome helpers can still be flushing profile files right after SIGKILL;
      // removing the throwaway profile must never fail the gate.
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {}
  }
  return { child, wsUrl, profileDir, close }
}

/**
 * Minimal DevTools protocol client over the browser websocket with flattened
 * sessions (one websocket, per-target `sessionId`).
 */
export async function connectCdp(wsUrl, { timeout = 15000 } = {}) {
  if (typeof WebSocket === 'undefined') {
    throw new Error('global WebSocket is unavailable; the browser gates require Node.js >= 22')
  }
  const socket = new WebSocket(wsUrl)
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('DevTools websocket connection timed out')), timeout)
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
    socket.addEventListener(
      'error',
      () => {
        clearTimeout(timer)
        reject(new Error('DevTools websocket connection failed'))
      },
      { once: true },
    )
  })

  let nextId = 0
  const pending = new Map()
  const listeners = new Set()
  socket.addEventListener('message', (event) => {
    const text = typeof event.data === 'string' ? event.data : Buffer.from(event.data).toString('utf8')
    const message = JSON.parse(text)
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id)
      pending.delete(message.id)
      clearTimeout(entry.timer)
      if (message.error) entry.reject(new Error(`${message.error.message} (${message.error.code})`))
      else entry.resolve(message.result)
      return
    }
    if (message.method) {
      for (const listener of [...listeners]) listener(message)
    }
  })

  const send = (method, params = {}, sessionId = undefined, sendTimeout = 60000) =>
    new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`DevTools command timed out: ${method}`))
      }, sendTimeout)
      pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })

  const waitForEvent = (method, { sessionId, predicate = () => true, timeout = 30000 } = {}) =>
    new Promise((resolve, reject) => {
      const listener = (message) => {
        if (message.method !== method) return
        if (sessionId && message.sessionId !== sessionId) return
        if (!predicate(message.params || {})) return
        clearTimeout(timer)
        listeners.delete(listener)
        resolve(message.params || {})
      }
      const timer = setTimeout(() => {
        listeners.delete(listener)
        reject(new Error(`DevTools event timed out: ${method}`))
      }, timeout)
      listeners.add(listener)
    })

  const close = () => {
    try {
      socket.close()
    } catch {}
  }

  return { send, waitForEvent, close }
}

/** Open an isolated incognito browser context plus one attached page target. */
export async function openBrowserPage(cdp, { browserContextId = null } = {}) {
  const target = await cdp.send('Target.createTarget', {
    url: 'about:blank',
    ...(browserContextId ? { browserContextId } : {}),
  })
  const attached = await cdp.send('Target.attachToTarget', { targetId: target.targetId, flatten: true })
  const sessionId = attached.sessionId
  const send = (method, params = {}, timeout = 60000) => cdp.send(method, params, sessionId, timeout)
  const waitForEvent = (method, options = {}) => cdp.waitForEvent(method, { ...options, sessionId })
  return {
    targetId: target.targetId,
    sessionId,
    send,
    waitForEvent,
    async close() {
      try {
        await cdp.send('Target.closeTarget', { targetId: target.targetId })
      } catch {}
    },
  }
}

export async function createBrowserContext(cdp) {
  const { browserContextId } = await cdp.send('Target.createBrowserContext', { disposeOnDetach: true })
  return browserContextId
}

export async function disposeBrowserContext(cdp, browserContextId) {
  if (!browserContextId) return
  try {
    await cdp.send('Target.disposeBrowserContext', { browserContextId })
  } catch {}
}

/** Poll an async condition until it returns truthy or the timeout elapses. */
export async function waitFor(getValue, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    const value = await getValue()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, interval))
  }
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
