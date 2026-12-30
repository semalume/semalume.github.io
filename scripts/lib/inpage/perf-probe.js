// Injected before page scripts during browser budget runs
// (scripts/check-browser-budgets.mjs).
//
// Collects Lighthouse-equivalent lab metrics without a browser automation
// package: Largest Contentful Paint, Cumulative Layout Shift, long tasks (for
// Total Blocking Time), wasm instantiation timing and linear memory, and the
// playground's first wasm-rendered highlight.
(() => {
  const probe = {
    startedAt: performance.now(),
    lcpMs: null,
    cls: 0,
    longtasks: [],
    paints: {},
    wasm: { calls: [], memoryBytes: null, currentMemoryBytes: () => null },
    playground: { firstHighlightMs: null, status: null, error: null },
  }

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.lcpMs = entry.startTime
      }
    }).observe({ type: 'largest-contentful-paint', buffered: true })
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (!entry.hadRecentInput) probe.cls += entry.value
      }
    }).observe({ type: 'layout-shift', buffered: true })
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.longtasks.push({ start: entry.startTime, duration: entry.duration })
      }
    }).observe({ type: 'longtask', buffered: true })
  } catch {}
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        probe.paints[entry.name] = entry.startTime
      }
    }).observe({ type: 'paint', buffered: true })
  } catch {}

  // wasm-bindgen instantiates with WebAssembly.instantiateStreaming(Response);
  // wrapping both entry points records compile/instantiate time and the
  // exported linear memory size.
  for (const method of ['instantiateStreaming', 'instantiate']) {
    const original = WebAssembly[method]
    if (typeof original !== 'function') continue
    WebAssembly[method] = function patched(...args) {
      const call = { method, startMs: performance.now(), endMs: null, memoryBytes: null, error: null }
      probe.wasm.calls.push(call)
      const recordMemory = (result) => {
        try {
          const instance = result && result.instance ? result.instance : result
          const memory = instance && instance.exports && instance.exports.memory
          if (memory && memory.buffer) {
            call.memoryBytes = memory.buffer.byteLength
            probe.wasm.memoryBytes = memory.buffer.byteLength
            probe.wasm.currentMemoryBytes = () => memory.buffer.byteLength
          }
        } catch {}
      }
      try {
        const result = original.apply(this, args)
        if (result && typeof result.then === 'function') {
          return result.then(
            (resolved) => {
              call.endMs = performance.now()
              recordMemory(resolved)
              return resolved
            },
            (error) => {
              call.endMs = performance.now()
              call.error = String(error)
              throw error
            },
          )
        }
        call.endMs = performance.now()
        recordMemory(result)
        return result
      } catch (error) {
        call.endMs = performance.now()
        call.error = String(error)
        throw error
      }
    }
  }

  // The playground renders the SSR preview first (inline styles, no classes);
  // the first wasm-rendered highlight replaces it and reports token stats in
  // #pg-status ("<n> tokens · <r> roles · <lang> × <theme>").
  const checkPlayground = () => {
    const status = document.getElementById('pg-status')
    if (!status) return
    const text = status.textContent || ''
    if (probe.playground.firstHighlightMs === null && /^\d[\d,]* tokens\b/.test(text)) {
      probe.playground.firstHighlightMs = performance.now()
      probe.playground.status = text
    }
    const bench = document.getElementById('pg-bench')
    if (bench && bench.dataset.state === 'error' && probe.playground.error === null) {
      probe.playground.error = text || 'error'
    }
  }
  const attachPlaygroundWatch = () => {
    checkPlayground()
    const status = document.getElementById('pg-status')
    const bench = document.getElementById('pg-bench')
    if (!status && !bench) return false
    const observer = new MutationObserver(checkPlayground)
    if (status) observer.observe(status, { childList: true, characterData: true, subtree: true })
    if (bench) observer.observe(bench, { attributes: true, attributeFilter: ['data-state'] })
    return true
  }
  if (!attachPlaygroundWatch()) {
    const rootObserver = new MutationObserver(() => {
      if (attachPlaygroundWatch()) rootObserver.disconnect()
    })
    rootObserver.observe(document, { childList: true, subtree: true })
  }

  window.__semalumeBudgetProbe = probe
})()
