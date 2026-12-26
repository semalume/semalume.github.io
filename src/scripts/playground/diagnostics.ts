// Diagnostics panel rendering for the playground.
//
// The wasm tokenizer reports structured diagnostics ({severity, line, column,
// offset, code, message}) and keeps going with recovered tokens. Surface them
// instead of discarding them, including recovery state and a retry action.

export interface WasmDiagnostic {
  severity?: string
  message?: string
  code?: string
  line?: number | null
  column?: number | null
  offset?: number | null
  start?: number | null
  length?: number | null
}

export interface DiagnosticInput extends WasmDiagnostic {
  recovered?: boolean
}

export interface DiagnosticsView {
  panel: HTMLElement
  list: HTMLElement
  retry: HTMLButtonElement
  setRetryHandler(handler: () => void): void
  show(diagnostics: DiagnosticInput[], options?: { recovered?: boolean; error?: unknown }): number
  clear(): void
}

const KNOWN_SEVERITIES = new Set(['error', 'warning', 'info', 'hint'])

function normalizeSeverity(raw: string | undefined): string {
  const value = String(raw || 'error').toLowerCase()
  return KNOWN_SEVERITIES.has(value) ? value : 'error'
}

function recoveryLabel(diagnostic: DiagnosticInput, options: { recovered?: boolean; error?: unknown }): {
  text: string
  recovered: boolean
} {
  if (options.error) return { text: 'render failed', recovered: false }
  const isRecovery =
    diagnostic.recovered !== undefined
      ? diagnostic.recovered
      : /recover/i.test(String(diagnostic.code || '')) || normalizeSeverity(diagnostic.severity) !== 'error'
  if (isRecovery && options.recovered !== false) {
    return { text: 'recovered — highlighting continued', recovered: true }
  }
  if (isRecovery) return { text: 'recovery unavailable', recovered: false }
  return { text: 'not recovered', recovered: false }
}

function positionLabel(diagnostic: DiagnosticInput): string {
  const hasLine = typeof diagnostic.line === 'number' && Number.isFinite(diagnostic.line)
  const hasColumn = typeof diagnostic.column === 'number' && Number.isFinite(diagnostic.column)
  const offset =
    typeof diagnostic.offset === 'number'
      ? diagnostic.offset
      : typeof diagnostic.start === 'number'
        ? diagnostic.start
        : null
  const parts: string[] = []
  if (hasLine || hasColumn) parts.push(`line ${hasLine ? diagnostic.line : '?'}:${hasColumn ? diagnostic.column : '?'}`)
  if (offset !== null) parts.push(`offset ${offset}`)
  if (typeof diagnostic.length === 'number' && diagnostic.length > 0) parts.push(`length ${diagnostic.length}`)
  return parts.length ? parts.join(' · ') : 'position unknown'
}

export function buildDiagnosticElement(diagnostic: DiagnosticInput, options: { recovered?: boolean; error?: unknown } = {}): HTMLLIElement {
  const item = document.createElement('li')
  item.className = 'pg-diag'
  const severity = normalizeSeverity(diagnostic.severity)

  const severityEl = document.createElement('span')
  severityEl.className = 'pg-diag-severity'
  severityEl.dataset.severity = severity
  severityEl.textContent = severity

  const positionEl = document.createElement('span')
  positionEl.className = 'pg-diag-position'
  positionEl.textContent = positionLabel(diagnostic)

  const messageEl = document.createElement('span')
  messageEl.className = 'pg-diag-message'
  messageEl.textContent = diagnostic.message || 'Unknown diagnostic'

  item.append(severityEl, positionEl, messageEl)

  if (diagnostic.code) {
    const codeEl = document.createElement('span')
    codeEl.className = 'pg-diag-code'
    codeEl.textContent = `[${diagnostic.code}]`
    item.append(codeEl)
  }

  const recovery = recoveryLabel(diagnostic, options)
  const recoveryEl = document.createElement('span')
  recoveryEl.className = 'pg-diag-recovery'
  recoveryEl.dataset.recovered = recovery.recovered ? 'true' : 'false'
  recoveryEl.textContent = recovery.text
  item.append(recoveryEl)
  return item
}

export function initDiagnostics(): DiagnosticsView {
  const panel = document.getElementById('pg-diagnostics') as HTMLElement
  const list = document.getElementById('pg-diagnostics-list') as HTMLElement
  const retry = document.getElementById('pg-diagnostics-retry') as HTMLButtonElement

  function clear() {
    list.replaceChildren()
    panel.hidden = true
  }

  function show(
    diagnostics: DiagnosticInput[],
    options: { recovered?: boolean; error?: unknown } = {},
  ): number {
    const items: DiagnosticInput[] = []
    if (options.error) {
      const error = options.error
      items.push({
        severity: 'error',
        message: error instanceof Error ? error.message : String(error),
        code: 'playground-render',
        recovered: false,
      })
    }
    for (const diagnostic of diagnostics || []) {
      if (diagnostic && typeof diagnostic === 'object') items.push(diagnostic)
    }
    if (items.length === 0) {
      clear()
      return 0
    }
    list.replaceChildren(...items.map((diagnostic) => buildDiagnosticElement(diagnostic, options)))
    panel.hidden = false
    return items.length
  }

  return {
    panel,
    list,
    retry,
    setRetryHandler(handler: () => void) {
      retry.addEventListener('click', handler)
    },
    show,
    clear,
  }
}
