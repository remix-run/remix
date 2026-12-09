// # Style ownership model
//
// Rules are content-addressed: a class name is a hash of the style object that
// produced it, so `.rmxc-x` always means the same declarations. A rule can
// never become *wrong* — only unused. That observation drives a two-tier
// lifetime model on a single document-level registry:
//
// - **Server-adopted rules are pinned.** Once a `<style data-rmx-style>` tag is
//   adopted, its rule stays for the life of the manager. Frame reloads,
//   island hydration, and streamed templates never need to agree on which
//   scope "owns" a shared rule — adoption is additive and idempotent, and the
//   registry is bounded by the set of unique style objects the server ever
//   renders, not by render count.
//
// - **Client-inserted rules are refcounted.** Dynamic style objects (e.g.
//   interpolated values) mint a new class per distinct value, so rules that
//   only ever existed client-side are dropped when the last css mixin using
//   them releases its ref. A refcounted rule upgrades to pinned if a server
//   tag for the same selector is adopted later.

type RuleEntry = { count: number; start: number; length: number; inLayer: boolean }
export type ServerStyleSource = ParentNode | Iterable<Node>

export interface StyleManager {
  insert(className: string, rule: string): void
  remove(className: string): void
  has(className: string): boolean
  getGeneration(): number
  reset(): void
  adoptServerStyles(source: ServerStyleSource): Set<string>
  selectors(): IterableIterator<string>
  dispose(): void
}

export const REMIX_UI_STYLE_LAYER = 'rmx'

const SERVER_STYLE_SELECTOR = 'style[data-rmx-style]'

function collectServerStyleTags(source: ServerStyleSource): HTMLStyleElement[] {
  let styles = new Set<HTMLStyleElement>()
  let roots = 'querySelectorAll' in source ? [source] : source
  for (let node of roots) {
    if (node instanceof HTMLStyleElement && node.matches(SERVER_STYLE_SELECTOR)) {
      styles.add(node)
    } else if ('querySelectorAll' in node && typeof node.querySelectorAll === 'function') {
      for (let element of node.querySelectorAll(SERVER_STYLE_SELECTOR)) {
        if (element instanceof HTMLStyleElement) styles.add(element)
      }
    }
  }
  return Array.from(styles).sort((a, b) => {
    let position = a.compareDocumentPosition(b)
    if (position & Node.DOCUMENT_POSITION_FOLLOWING) return -1
    return position & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0
  })
}

function splitCssRules(css: string): string[] {
  let rules: string[] = []
  let len = css.length
  let start = -1
  let depth = 0
  let quote = 0
  let inUnquotedUrl = false

  for (let i = 0; i < len; i++) {
    let ch = css.charCodeAt(i)
    if (quote !== 0) {
      if (ch === 92) i++
      else if (ch === quote) quote = 0
      continue
    }
    if (inUnquotedUrl) {
      if (ch === 92) i++
      else if (ch === 41) inUnquotedUrl = false // ')'
      continue
    }
    if (ch === 92) {
      // Backslash escape outside quotes
      if (start === -1) start = i
      i++
      continue
    }
    if (ch === 47 && css.charCodeAt(i + 1) === 42) {
      let end = css.indexOf('*/', i + 2)
      i = end === -1 ? len : end + 1
      continue
    }
    if (start === -1) {
      if (ch <= 32) continue
      start = i
    }
    if (ch === 34 || ch === 39) {
      quote = ch
      continue
    }
    // Detect unquoted url(...) token so characters like /*, {, }, ; inside URLs don't split rules.
    if (
      ch === 40 && // '('
      i >= 3 &&
      (css.charCodeAt(i - 1) | 32) === 108 && // 'l'
      (css.charCodeAt(i - 2) | 32) === 114 && // 'r'
      (css.charCodeAt(i - 3) | 32) === 117 // 'u'
    ) {
      let prev = i >= 4 ? css.charCodeAt(i - 4) : 0
      let isIdentChar =
        (prev >= 65 && prev <= 90) ||
        (prev >= 97 && prev <= 122) ||
        (prev >= 48 && prev <= 57) ||
        prev === 45 ||
        prev === 95
      if (!isIdentChar) {
        let j = i + 1
        while (j < len && css.charCodeAt(j) <= 32) j++
        let nextCh = j < len ? css.charCodeAt(j) : 0
        if (nextCh !== 34 && nextCh !== 39) {
          inUnquotedUrl = true
          continue
        }
      }
    }
    if (ch === 123) {
      depth++
    } else if (ch === 125) {
      if (depth > 0 && --depth === 0) {
        let rule = css.slice(start, i + 1).trim()
        if (rule) rules.push(rule)
        start = -1
      }
    } else if (ch === 59 && depth === 0) {
      let rule = css.slice(start, i + 1).trim()
      if (rule) rules.push(rule)
      start = -1
    }
  }

  if (start !== -1) {
    let tail = css.slice(start).trim()
    if (tail) rules.push(tail)
  }
  return rules
}

export function createStyleManager(): StyleManager {
  let stylesheet: CSSStyleSheet | null = null
  let layerBlock: CSSGroupingRule | null = null
  let generation = 0

  let ruleMap = new Map<string, RuleEntry>()

  function getStylesheet(): CSSStyleSheet {
    if (!stylesheet) {
      stylesheet = new CSSStyleSheet()
      document.adoptedStyleSheets.push(stylesheet)
    }
    return stylesheet
  }

  function getLayerBlock(): CSSGroupingRule {
    let sheet = getStylesheet()
    if (!layerBlock) {
      // Insert the shared @layer block once so later rule mutations stay on Blink's incremental
      // RuleSetDiff path instead of invalidating the document's CascadeLayerMap.
      let index = sheet.cssRules.length
      sheet.insertRule(`@layer ${REMIX_UI_STYLE_LAYER} {}`, index)
      layerBlock = sheet.cssRules[index] as CSSGroupingRule
    }
    return layerBlock
  }

  function removeStylesheet() {
    if (!stylesheet) return
    document.adoptedStyleSheets = Array.from(document.adoptedStyleSheets).filter(
      (s) => s !== stylesheet,
    )
    stylesheet = null
    layerBlock = null
  }

  function insertRulesIntoLayer(
    className: string,
    rules: string[],
    count: number,
    ignoreSyntaxErrors: boolean,
  ) {
    let layer = getLayerBlock()
    let start = layer.cssRules.length
    let inserted = 0
    try {
      for (let i = 0; i < rules.length; i++) {
        try {
          layer.insertRule(rules[i], start + inserted)
          inserted++
        } catch (error) {
          // Preserve CSS block-level error recovery for client rules (e.g. @starting-style or
          // vendor @keyframes on older baseline browsers) instead of discarding valid sibling rules.
          if (ignoreSyntaxErrors && error instanceof DOMException && error.name === 'SyntaxError') {
            continue
          }
          throw error
        }
      }
    } catch (error) {
      for (let j = inserted - 1; j >= 0; j--) layer.deleteRule(start + j)
      throw error
    }
    ruleMap.set(className, { count, start, length: inserted, inLayer: true })
  }

  function addSheetRule(className: string, css: string, count: number) {
    let sheet = getStylesheet()
    let start = sheet.cssRules.length
    sheet.insertRule(css, start)
    ruleMap.set(className, { count, start, length: 1, inLayer: false })
  }

  function adoptServerStyleTag(styleEl: HTMLStyleElement): string | undefined {
    let selector = styleEl.getAttribute('data-rmx-style')?.trim()
    if (!selector) return undefined

    // Only the active document can authorize these styles under its CSP.
    // Detached and CSP-blocked tags have no associated stylesheet.
    if (!styleEl.isConnected || styleEl.ownerDocument !== document || !styleEl.sheet) {
      return undefined
    }

    let entry = ruleMap.get(selector)
    if (entry) {
      entry.count = Infinity
    } else {
      let css = styleEl.textContent.trim()
      if (!css) {
        styleEl.remove()
        return undefined
      }
      try {
        let parsedRules = styleEl.sheet.cssRules
        let singleRule = parsedRules.length === 1 ? parsedRules[0] : undefined
        if (
          singleRule &&
          'cssRules' in singleRule &&
          'name' in singleRule &&
          (singleRule as { name: unknown }).name === REMIX_UI_STYLE_LAYER
        ) {
          let inner = Array.from(
            (singleRule as unknown as CSSGroupingRule).cssRules,
            (r) => r.cssText,
          )
          insertRulesIntoLayer(selector, inner, Infinity, false)
        } else {
          addSheetRule(selector, css, Infinity)
        }
      } catch {
        // Leave the server tag in place if the browser rejects its rule.
        return undefined
      }
    }
    styleEl.remove()
    return selector
  }

  function has(className: string) {
    return ruleMap.has(className)
  }

  function getGeneration() {
    return generation
  }

  function insert(className: string, rule: string) {
    let entry = ruleMap.get(className)
    if (entry) {
      entry.count++
    } else {
      insertRulesIntoLayer(className, splitCssRules(rule), 1, true)
    }
  }

  function remove(className: string) {
    let entry = ruleMap.get(className)
    // Server-adopted rules have an infinite reference count.
    if (!entry || --entry.count > 0) return
    ruleMap.delete(className)
    let target = entry.inLayer ? layerBlock : stylesheet
    if (target) {
      for (let i = 0; i < entry.length; i++) target.deleteRule(entry.start)
    }
    if (entry.length > 0) {
      for (let data of ruleMap.values()) {
        if (data.inLayer === entry.inLayer && data.start > entry.start) {
          data.start -= entry.length
        }
      }
    }
  }

  function reset() {
    stylesheet?.replaceSync('')
    dispose()
  }

  function adoptServerStyles(source: ServerStyleSource): Set<string> {
    let styles = collectServerStyleTags(source)
    let adopted = new Set<string>()

    for (let styleEl of styles) {
      let selector = adoptServerStyleTag(styleEl)
      if (selector) adopted.add(selector)
    }

    return adopted
  }

  function selectors(): IterableIterator<string> {
    return ruleMap.keys()
  }

  function dispose() {
    removeStylesheet()
    // Clear internal state
    ruleMap.clear()
    generation++
  }

  return {
    insert,
    remove,
    has,
    getGeneration,
    reset,
    adoptServerStyles,
    selectors,
    dispose,
  }
}

let defaultStyleManager: StyleManager | undefined

export function getDefaultStyleManager(): StyleManager {
  return (defaultStyleManager ??= createStyleManager())
}

export type DOMStyleProperties = {
  [key in keyof Omit<
    CSSStyleDeclaration,
    'item' | 'setProperty' | 'removeProperty' | 'getPropertyValue' | 'getPropertyPriority'
  >]?: string | number | null | undefined
}
export type AllStyleProperties = {
  [key: string]: string | number | null | undefined
}
export interface StyleProps extends AllStyleProperties, DOMStyleProperties {
  cssText?: string | null
}
