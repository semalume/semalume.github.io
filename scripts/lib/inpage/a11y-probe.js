// Injected before page scripts during accessibility budget runs
// (scripts/check-browser-budgets.mjs). Exposes real-browser checks that axe
// does not cover: keyboard focus indicators, reduced-motion computed styles,
// mobile input font sizing, and color-scheme emulation.
(() => {
  const describe = (element) => {
    if (!element) return 'null'
    const id = element.id ? `#${element.id}` : ''
    const classes =
      typeof element.className === 'string' && element.className.trim()
        ? `.${element.className.trim().split(/\s+/).slice(0, 3).join('.')}`
        : ''
    return `${element.tagName.toLowerCase()}${id}${classes}`
  }

  const alphaOf = (color) => {
    const match = String(color).match(/rgba?\(([^)]+)\)/)
    if (!match) return color === 'transparent' ? 0 : 1
    const parts = match[1].split(/[,\s/]+/).filter(Boolean)
    return parts.length >= 4 ? Number(parts[3]) : 1
  }

  const elementPath = (element) => {
    const parts = []
    let node = element
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const parent = node.parentElement
      if (!parent) break
      const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName)
      const index = siblings.indexOf(node) + 1
      parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${index})`)
      node = parent
    }
    parts.unshift('html')
    return parts.join(' > ')
  }

  const focusIndicator = (element) => {
    if (!element || element === document.body || element === document.documentElement) return null
    const style = getComputedStyle(element)
    const outlineVisible =
      style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 1 && alphaOf(style.outlineColor) > 0
    const shadowVisible = Boolean(style.boxShadow) && style.boxShadow !== 'none'
    return {
      element: describe(element),
      outline: `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor}`,
      boxShadow: style.boxShadow,
      visible: outlineVisible || shadowVisible,
    }
  }

  const durationMs = (value) => {
    const text = String(value || '0').trim()
    const number = parseFloat(text) || 0
    return /ms$/.test(text) ? number : number * 1000
  }

  const reducedMotion = (maxDurationMs) => {
    const violations = []
    let checked = 0
    const root = document.documentElement
    const scrollBehavior = getComputedStyle(root).scrollBehavior
    if (scrollBehavior !== 'auto') {
      violations.push({ element: 'html', property: 'scroll-behavior', value: scrollBehavior })
    }
    for (const element of document.querySelectorAll('*')) {
      checked += 1
      if (violations.length >= 8) break
      const style = getComputedStyle(element)
      if (style.animationName && style.animationName !== 'none') {
        const longest = Math.max(
          ...String(style.animationDuration)
            .split(',')
            .map((part) => durationMs(part)),
        )
        if (longest > maxDurationMs) {
          violations.push({
            element: describe(element),
            property: 'animation-duration',
            value: `${longest}ms (${style.animationName})`,
          })
          continue
        }
      }
      const transitionProperty = style.transitionProperty || 'none'
      if (transitionProperty !== 'none') {
        const longest = Math.max(
          ...String(style.transitionDuration)
            .split(',')
            .map((part) => durationMs(part)),
        )
        if (longest > maxDurationMs) {
          violations.push({
            element: describe(element),
            property: 'transition-duration',
            value: `${longest}ms (${transitionProperty})`,
          })
        }
      }
    }
    return {
      reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      scrollBehavior,
      elementsChecked: checked,
      violations,
    }
  }

  const isVisible = (element) => {
    if (element.hidden) return false
    if (element.closest('[hidden]')) return false
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  const mobileInputs = (minFontSizePx) => {
    const selector =
      'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="color"]):not([type="file"]), select, textarea'
    const controls = []
    const violations = []
    for (const element of document.querySelectorAll(selector)) {
      if (!isVisible(element)) continue
      const style = getComputedStyle(element)
      const fontSize = parseFloat(style.fontSize) || 0
      const entry = { element: describe(element), fontSizePx: fontSize }
      controls.push(entry)
      if (fontSize < minFontSizePx) violations.push(entry)
    }
    return { controlsChecked: controls.length, violations }
  }

  const themeState = (expectedScheme) => {
    const hasLightClass = document.documentElement.classList.contains('light')
    const mediaLight = window.matchMedia('(prefers-color-scheme: light)').matches
    const expectedLight = expectedScheme === 'light'
    return {
      expectedScheme,
      hasLightClass,
      mediaLight,
      matches: hasLightClass === expectedLight && mediaLight === expectedLight,
    }
  }

  window.__semalumeA11y = {
    activeElement() {
      const element = document.activeElement
      return {
        description: describe(element),
        key: element && element !== document.body ? elementPath(element) : null,
        tag: element ? element.tagName.toLowerCase() : null,
        isBody: !element || element === document.body,
        focus: focusIndicator(element),
      }
    },
    reducedMotion,
    mobileInputs,
    themeState,
  }
})()
