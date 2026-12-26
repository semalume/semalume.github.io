// Searchable/filterable theme rail with roving tabindex.
//
// Reuses the server-rendered chips when the registry matches (no node churn at
// boot), filters by id/name, and implements the ARIA roving-tabindex pattern
// so the rail is a single tab stop navigated with arrow keys.

export interface ThemeEntry {
  id: string
  version?: string
  name: string
  dark: boolean
  background: string | null
  swatches: string[]
}

export interface ThemeRailOptions {
  container: HTMLElement
  filterInput: HTMLInputElement
  countEl: HTMLElement
  emptyEl: HTMLElement
  getActiveId: () => string
  onSelect: (id: string) => void
}

export interface ThemeRailController {
  update(list: ThemeEntry[]): void
  setActive(id: string): void
  visibleIds(): string[]
}

function swatchSignature(theme: ThemeEntry): string {
  return `${theme.swatches.join(',')}|${theme.name}`
}

function buildChip(theme: ThemeEntry, activeId: string): HTMLButtonElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'theme-chip border border-white/10 bg-white/[0.03] text-mist-300'
  button.dataset.theme = theme.id
  button.setAttribute('aria-pressed', theme.id === activeId ? 'true' : 'false')
  button.tabIndex = -1
  button.title = theme.name
  const swatches = document.createElement('span')
  swatches.className = 'swatches'
  swatches.setAttribute('aria-hidden', 'true')
  for (const color of theme.swatches) {
    const swatch = document.createElement('span')
    swatch.className = 'swatch'
    swatch.style.background = color
    swatches.appendChild(swatch)
  }
  const label = document.createElement('span')
  label.className = 'chip-label'
  label.textContent = theme.id
  button.append(swatches, label)
  button.dataset.swatchSignature = swatchSignature(theme)
  return button
}

export function createThemeRail(options: ThemeRailOptions): ThemeRailController {
  const { container, filterInput, countEl, emptyEl, getActiveId, onSelect } = options
  let entries: ThemeEntry[] = []
  let visible: string[] = []
  let rovingId = ''

  function activeId(): string {
    const id = getActiveId()
    return id || rovingId || entries[0]?.id || ''
  }

  function applyRoving(preferred?: string) {
    const visibleSet = new Set(visible)
    const active = activeId()
    let next = preferred && visibleSet.has(preferred) ? preferred : ''
    if (!next && visibleSet.has(active)) next = active
    if (!next && visible.length > 0) next = visible[0]
    rovingId = next
    for (const chip of Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip'))) {
      const id = chip.dataset.theme || ''
      chip.tabIndex = id === rovingId ? 0 : -1
    }
  }

  function syncChips() {
    const existing = new Map<string, HTMLButtonElement>()
    for (const chip of Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip'))) {
      const id = chip.dataset.theme
      if (id) existing.set(id, chip)
      else chip.remove()
    }
    const wanted = new Set(entries.map((entry) => entry.id))
    for (const [id, chip] of existing) {
      if (!wanted.has(id)) {
        chip.remove()
        existing.delete(id)
      }
    }
    const active = activeId()
    for (const theme of entries) {
      let chip = existing.get(theme.id)
      if (!chip) {
        chip = buildChip(theme, active)
        existing.set(theme.id, chip)
        container.appendChild(chip)
      } else {
        if (chip.title !== theme.name) chip.title = theme.name
        if (chip.dataset.swatchSignature !== swatchSignature(theme)) {
          const replacement = buildChip(theme, active)
          chip.replaceWith(replacement)
          chip = replacement
          existing.set(theme.id, chip)
        }
      }
      chip.setAttribute('aria-pressed', theme.id === active ? 'true' : 'false')
    }
  }

  function applyFilter() {
    const rawQuery = filterInput.value
    const query = rawQuery.trim().toLowerCase()
    const tokens = query.split(/\s+/).filter(Boolean)
    const matches = tokens.length
      ? entries.filter((entry) => {
          const haystack = `${entry.id} ${entry.name}`.toLowerCase()
          return tokens.every((token) => haystack.includes(token))
        })
      : entries.slice()
    const matchedIds = new Set(matches.map((entry) => entry.id))
    for (const chip of Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip'))) {
      chip.hidden = !matchedIds.has(chip.dataset.theme || '')
    }
    visible = matches.map((entry) => entry.id)
    if (emptyEl) {
      emptyEl.hidden = matches.length > 0
      if (matches.length === 0) emptyEl.textContent = `No themes match “${rawQuery.trim()}”`
    }
    const prefix = tokens.length ? `${matches.length} of ${entries.length}` : `${entries.length}`
    countEl.textContent = `${prefix} themes from the registry · click to re-project`
    applyRoving()
  }

  function focusVisibleStep(from: HTMLElement, delta: number | 'first' | 'last') {
    const chips = Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip')).filter(
      (chip) => !chip.hidden,
    )
    if (chips.length === 0) return
    let index = chips.indexOf(from as HTMLButtonElement)
    if (delta === 'first') index = 0
    else if (delta === 'last') index = chips.length - 1
    else if (index < 0) index = 0
    else index = (index + delta + chips.length) % chips.length
    const next = chips[index]
    if (!next) return
    rovingId = next.dataset.theme || rovingId
    applyRoving(rovingId)
    next.focus()
  }

  container.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null
    const chip = target && target.closest<HTMLButtonElement>('.theme-chip')
    if (!chip) return
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        event.preventDefault()
        focusVisibleStep(chip, 1)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        event.preventDefault()
        focusVisibleStep(chip, -1)
        break
      case 'Home':
        event.preventDefault()
        focusVisibleStep(chip, 'first')
        break
      case 'End':
        event.preventDefault()
        focusVisibleStep(chip, 'last')
        break
      default:
        break
    }
  })

  container.addEventListener('focusin', (event) => {
    const chip = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('.theme-chip')
    if (chip && chip.dataset.theme) applyRoving(chip.dataset.theme)
  })

  container.addEventListener('click', (event) => {
    const chip = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>('.theme-chip')
    if (!chip || !chip.dataset.theme) return
    applyRoving(chip.dataset.theme)
    onSelect(chip.dataset.theme)
  })

  filterInput.addEventListener('input', applyFilter)
  filterInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && filterInput.value) {
      event.preventDefault()
      filterInput.value = ''
      applyFilter()
    } else if (event.key === 'ArrowDown') {
      const first = Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip')).find(
        (chip) => !chip.hidden,
      )
      if (first) {
        event.preventDefault()
        applyRoving(first.dataset.theme)
        first.focus()
      }
    }
  })

  return {
    update(list: ThemeEntry[]) {
      entries = list.slice()
      syncChips()
      applyFilter()
    },
    setActive(id: string) {
      const active = id || activeId()
      for (const chip of Array.from(container.querySelectorAll<HTMLButtonElement>('.theme-chip'))) {
        chip.setAttribute('aria-pressed', chip.dataset.theme === active ? 'true' : 'false')
      }
      if (visible.includes(active)) applyRoving(active)
    },
    visibleIds() {
      return visible.slice()
    },
  }
}
