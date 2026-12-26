// Searchable language combobox (ARIA combobox + listbox pattern).
//
// Reuses the server-rendered options when the registry matches (so boot does
// not recreate 700+ list items) and filters by id, title, aliases, description.

export interface LanguageEntry {
  id: string
  version: string
  title: string
  description: string
  aliases: string[]
  sample: string
  search: string
}

export interface LanguageComboOptions {
  combo: HTMLElement
  input: HTMLInputElement
  listbox: HTMLElement
  metaEl: HTMLElement
  getActive: () => LanguageEntry | null
  onChoose: (entry: LanguageEntry) => void
}

export interface LanguageComboController {
  rebuild(list: LanguageEntry[]): void
  setActive(entry: LanguageEntry): void
  close(restoreLabel?: boolean): void
  labelFor(entry: LanguageEntry): string
}

export const labelFor = (entry: { title: string; id: string }) => `${entry.title} · ${entry.id}`
export const formatCount = (value: number) => value.toLocaleString('en-US')

export function createLanguageCombo(options: LanguageComboOptions): LanguageComboController {
  const { combo, input, listbox, metaEl, getActive, onChoose } = options
  let entries: LanguageEntry[] = []
  let comboOpen = false
  let comboActiveIndex = -1
  let comboFiltered: LanguageEntry[] = []
  let optionElements = new Map<string, HTMLLIElement>()
  let emptyElement: HTMLLIElement | null = null

  function buildOption(entry: LanguageEntry): HTMLLIElement {
    const option = document.createElement('li')
    option.id = `pg-lang-opt-${entry.id}`
    option.setAttribute('role', 'option')
    option.className = 'pg-combo-option'
    option.dataset.id = entry.id
    option.setAttribute('aria-selected', getActive()?.id === entry.id ? 'true' : 'false')
    const title = document.createElement('span')
    title.className = 'pg-opt-title'
    title.textContent = entry.title
    const idEl = document.createElement('span')
    idEl.className = 'pg-opt-id'
    idEl.textContent = entry.id
    option.append(title, idEl)
    option.hidden = true
    return option
  }

  function updateLanguageCount(visible: number | null) {
    const total = entries.length
    if (visible === null || visible === total) {
      metaEl.textContent = `${formatCount(total)} languages`
    } else {
      metaEl.textContent = `${formatCount(visible)} of ${formatCount(total)} languages`
    }
  }

  function rebuild(list: LanguageEntry[]) {
    entries = list.slice()
    const previous = new Map<string, HTMLLIElement>()
    for (const child of Array.from(listbox.children)) {
      if (child instanceof HTMLLIElement && child.classList.contains('pg-combo-option')) {
        if (child.dataset.id) previous.set(child.dataset.id, child)
        else child.remove()
      }
    }
    optionElements = new Map()
    const wanted = new Set(entries.map((entry) => entry.id))
    for (const [id, element] of previous) {
      if (!wanted.has(id)) element.remove()
    }
    const activeId = getActive()?.id
    let appended = false
    for (const entry of entries) {
      let element = previous.get(entry.id)
      if (!element) {
        element = buildOption(entry)
        listbox.appendChild(element)
        appended = true
      } else {
        const titleEl = element.querySelector('.pg-opt-title')
        if (titleEl && titleEl.textContent !== entry.title) titleEl.textContent = entry.title
        element.setAttribute('aria-selected', activeId === entry.id ? 'true' : 'false')
      }
      optionElements.set(entry.id, element)
    }
    if (appended) {
      // Keep the empty element last after any appended options.
      emptyElement?.remove()
      if (!emptyElement) {
        emptyElement = document.createElement('li')
        emptyElement.className = 'pg-combo-empty'
        emptyElement.setAttribute('role', 'presentation')
        emptyElement.hidden = true
      }
      listbox.appendChild(emptyElement)
    } else if (!emptyElement) {
      emptyElement = listbox.querySelector<HTMLLIElement>('.pg-combo-empty')
      if (!emptyElement) {
        emptyElement = document.createElement('li')
        emptyElement.className = 'pg-combo-empty'
        emptyElement.setAttribute('role', 'presentation')
        emptyElement.hidden = true
        listbox.appendChild(emptyElement)
      }
    }
    updateLanguageCount(null)
  }

  function syncActiveOption() {
    const active = comboActiveIndex >= 0 ? comboFiltered[comboActiveIndex] : null
    for (const [id, element] of optionElements) {
      element.classList.toggle('is-active', !!active && active.id === id)
    }
    if (active) {
      input.setAttribute('aria-activedescendant', `pg-lang-opt-${active.id}`)
      optionElements.get(active.id)?.scrollIntoView({ block: 'nearest' })
    } else {
      input.removeAttribute('aria-activedescendant')
    }
  }

  function applyFilter(rawQuery: string) {
    const query = rawQuery.trim().toLowerCase()
    const tokens = query.split(/\s+/).filter(Boolean)
    const matches = tokens.length
      ? entries.filter((entry) => tokens.every((token) => entry.search.includes(token)))
      : entries.slice()
    comboFiltered = matches
    const matchedIds = new Set(matches.map((entry) => entry.id))
    for (const [id, element] of optionElements) element.hidden = !matchedIds.has(id)
    if (emptyElement) {
      emptyElement.hidden = matches.length > 0
      if (matches.length === 0) emptyElement.textContent = `No languages match “${rawQuery.trim()}”`
    }
    updateLanguageCount(tokens.length ? matches.length : null)
    comboActiveIndex = tokens.length && matches.length ? 0 : -1
    syncActiveOption()
  }

  function openCombo(clearQuery: boolean) {
    comboOpen = true
    combo.classList.add('is-open')
    listbox.hidden = false
    input.setAttribute('aria-expanded', 'true')
    if (clearQuery) {
      input.value = ''
      input.placeholder = `Search ${formatCount(entries.length)} languages…`
    }
    applyFilter(input.value)
  }

  function closeCombo(restoreLabel = true) {
    if (!comboOpen) return
    comboOpen = false
    combo.classList.remove('is-open')
    listbox.hidden = true
    input.setAttribute('aria-expanded', 'false')
    input.removeAttribute('aria-activedescendant')
    comboActiveIndex = -1
    const active = getActive()
    if (restoreLabel && active) input.value = labelFor(active)
  }

  function setActive(entry: LanguageEntry) {
    if (!comboOpen) input.value = labelFor(entry)
    for (const [id, element] of optionElements) {
      element.setAttribute('aria-selected', id === entry.id ? 'true' : 'false')
    }
  }

  function choose(entry: LanguageEntry) {
    closeCombo(false)
    input.value = labelFor(entry)
    onChoose(entry)
  }

  input.addEventListener('focus', () => {
    if (!comboOpen) openCombo(true)
  })

  input.addEventListener('input', () => {
    if (!comboOpen) openCombo(false)
    applyFilter(input.value)
  })

  input.addEventListener('keydown', (event) => {
    const key = event.key
    if (key === 'ArrowDown') {
      event.preventDefault()
      if (!comboOpen) {
        openCombo(true)
        return
      }
      if (comboFiltered.length === 0) return
      comboActiveIndex = comboActiveIndex < 0 ? 0 : (comboActiveIndex + 1) % comboFiltered.length
      syncActiveOption()
    } else if (key === 'ArrowUp') {
      event.preventDefault()
      if (!comboOpen) {
        openCombo(true)
        return
      }
      if (comboFiltered.length === 0) return
      comboActiveIndex = comboActiveIndex <= 0 ? comboFiltered.length - 1 : comboActiveIndex - 1
      syncActiveOption()
    } else if (key === 'Enter') {
      if (comboOpen && comboActiveIndex >= 0 && comboFiltered[comboActiveIndex]) {
        event.preventDefault()
        choose(comboFiltered[comboActiveIndex])
      }
    } else if (key === 'Escape') {
      const active = getActive()
      if (comboOpen) {
        event.preventDefault()
        closeCombo(true)
      } else if (active && input.value !== labelFor(active)) {
        event.preventDefault()
        input.value = labelFor(active)
      }
    } else if (key === 'Tab') {
      closeCombo(true)
    }
  })

  input.addEventListener('blur', () => {
    closeCombo(true)
  })

  listbox.addEventListener('mousedown', (event) => {
    // Keep focus on the input while choosing an option; let scrollbar drags through.
    if ((event.target as HTMLElement).closest('.pg-combo-option')) event.preventDefault()
  })

  listbox.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLLIElement>('.pg-combo-option')
    if (!target || !target.dataset.id) return
    const entry = entries.find((candidate) => candidate.id === target.dataset.id)
    if (entry) choose(entry)
  })

  document.addEventListener('pointerdown', (event) => {
    if (!combo.contains(event.target as Node)) closeCombo(true)
  })

  return {
    rebuild,
    setActive,
    close(restoreLabel = true) {
      closeCombo(restoreLabel)
    },
    labelFor,
  }
}
