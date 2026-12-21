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
  beginBatch?(): void
  endBatch?(): void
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

// Matches comments, strings, unquoted url(...) values, escapes, and top-level rule delimiters so
// raw CSS can be split without round-tripping through CSSRule.cssText (which serializes shorthand
// var() longhands that are partially overridden as empty values).
const CSS_TOKEN =
  /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|(?<![-\w])url\((?!\s*['"])(?:\\[\s\S]|[^)\\])*\)|\\[\s\S]|[{};]/gi

function splitCssRules(css: string): string[] {
  let rules: string[] = []
  let start = 0
  let depth = 0
  let match: RegExpExecArray | null
  CSS_TOKEN.lastIndex = 0

  while ((match = CSS_TOKEN.exec(css)) !== null) {
    let token = match[0]
    if (token === '{') {
      depth++
    } else if (token === '}') {
      if (depth > 0 && --depth === 0) {
        let rule = css.slice(start, CSS_TOKEN.lastIndex).trim()
        if (rule) rules.push(rule)
        start = CSS_TOKEN.lastIndex
      }
    } else if (token === ';' && depth === 0) {
      let rule = css.slice(start, CSS_TOKEN.lastIndex).trim()
      if (rule.startsWith('@')) {
        rules.push(rule)
        start = CSS_TOKEN.lastIndex
      }
    } else if (depth === 0 && token.startsWith('/*') && !css.slice(start, match.index).trim()) {
      start = CSS_TOKEN.lastIndex
    }
  }

  let tail = css.slice(start).trim()
  if (tail) rules.push(tail)
  return rules
}

function unwrapLayerBody(css: string): string | undefined {
  let bodyStart = -1
  let bodyEnd = -1
  let depth = 0
  let match: RegExpExecArray | null
  CSS_TOKEN.lastIndex = 0

  while ((match = CSS_TOKEN.exec(css)) !== null) {
    let token = match[0]
    if (token === '{') {
      if (depth === 0) {
        if (bodyStart !== -1) return undefined
        bodyStart = CSS_TOKEN.lastIndex
      }
      depth++
    } else if (token === '}') {
      if (depth === 0) return undefined
      if (--depth === 0) bodyEnd = match.index
    } else if (token === ';' && depth === 0) {
      return undefined
    }
  }

  if (depth !== 0 || bodyStart === -1 || bodyEnd === -1) return undefined
  return css.slice(bodyStart, bodyEnd)
}

export function createStyleManager(): StyleManager {
  let stylesheet: CSSStyleSheet | null = null
  let layerBlock: CSSGroupingRule | null = null
  let generation = 0
  let batchDepth = 0
  let pendingRemovals = new Set<string>()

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

  function insertLayerCss(className: string, css: string, count: number, minInserted = 0) {
    let layer = getLayerBlock()
    let start = layer.cssRules.length
    if (minInserted <= 1) {
      try {
        layer.insertRule(css, start)
        ruleMap.set(className, { count, start, length: 1, inLayer: true })
        return
      } catch {
        // Fall through to split multi-rule blocks and preserve block-level error recovery for
        // unrecognized sibling at-rules (e.g. @starting-style or vendor @keyframes).
      }
    }

    let rules = splitCssRules(css)
    let inserted = 0
    try {
      for (let i = 0; i < rules.length; i++) {
        try {
          layer.insertRule(rules[i], start + inserted)
          inserted++
        } catch (error) {
          if (error instanceof DOMException && error.name === 'SyntaxError') {
            continue
          }
          throw error
        }
      }
      if (inserted < minInserted) {
        throw new Error('Failed to adopt all parsed server style rules')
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
        let layerRule =
          typeof CSSLayerBlockRule === 'function' &&
          singleRule instanceof CSSLayerBlockRule &&
          singleRule.name === REMIX_UI_STYLE_LAYER
            ? singleRule
            : undefined
        let layerBody = layerRule ? unwrapLayerBody(css) : undefined
        if (layerRule && layerBody !== undefined) {
          insertLayerCss(selector, layerBody, Infinity, layerRule.cssRules.length)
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
      if (entry.count === 0) pendingRemovals.delete(className)
      entry.count++
    } else {
      insertLayerCss(className, rule, 1)
    }
  }

  function applyRemovalShifts(deleted: RuleEntry[], inLayer: boolean) {
    if (ruleMap.size === 0 || deleted.length === 0) return
    for (let data of ruleMap.values()) {
      if (data.inLayer !== inLayer) continue
      let shift = 0
      for (let i = 0; i < deleted.length && deleted[i].start < data.start; i++) {
        shift += deleted[i].length
      }
      if (shift > 0) data.start -= shift
    }
  }

  function deleteEntriesFromTarget(
    target: CSSStyleSheet | CSSGroupingRule | null,
    removals: Array<[className: string, entry: RuleEntry]>,
    inLayer: boolean,
  ) {
    if (!target || removals.length === 0) return
    removals.sort((a, b) => a[1].start - b[1].start)
    let deleted: RuleEntry[] = []
    try {
      for (let i = removals.length - 1; i >= 0; i--) {
        let [className, entry] = removals[i]
        let removedCount = 0
        try {
          for (let j = entry.length - 1; j >= 0; j--) {
            target.deleteRule(entry.start + j)
            removedCount++
          }
        } finally {
          if (removedCount === entry.length) {
            ruleMap.delete(className)
            deleted.push(entry)
          } else if (removedCount > 0) {
            entry.length -= removedCount
            deleted.push({
              count: 0,
              start: entry.start + entry.length,
              length: removedCount,
              inLayer,
            })
          }
        }
      }
    } finally {
      if (deleted.length > 0) {
        deleted.reverse()
        applyRemovalShifts(deleted, inLayer)
      }
    }
  }

  function flushPendingRemovals() {
    if (pendingRemovals.size === 0) return
    let layerRemovals: Array<[string, RuleEntry]> = []
    let sheetRemovals: Array<[string, RuleEntry]> = []
    for (let className of pendingRemovals) {
      let entry = ruleMap.get(className)
      if (!entry || entry.count > 0) continue
      if (entry.length === 0) {
        ruleMap.delete(className)
      } else if (entry.inLayer) {
        layerRemovals.push([className, entry])
      } else {
        sheetRemovals.push([className, entry])
      }
    }
    pendingRemovals.clear()
    let totalRemovals = layerRemovals.length + sheetRemovals.length
    if (totalRemovals === 0) return

    // If every tracked rule in the stylesheet was released and no foreign rules exist,
    // clear in one CSSOM call.
    if (
      totalRemovals === ruleMap.size &&
      stylesheet &&
      (!layerBlock
        ? stylesheet.cssRules.length === 0
        : stylesheet.cssRules.length === 1 && stylesheet.cssRules[0] === layerBlock)
    ) {
      ruleMap.clear()
      stylesheet.replaceSync('')
      layerBlock = null
      return
    }

    deleteEntriesFromTarget(layerBlock, layerRemovals, true)
    deleteEntriesFromTarget(stylesheet, sheetRemovals, false)
  }

  function remove(className: string) {
    let entry = ruleMap.get(className)
    // Server-adopted rules have an infinite reference count.
    if (!entry || entry.count <= 0 || --entry.count > 0) return
    if (batchDepth > 0) {
      pendingRemovals.add(className)
      return
    }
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

  function beginBatch() {
    batchDepth++
  }

  function endBatch() {
    if (batchDepth === 0) return
    if (--batchDepth === 0 && pendingRemovals.size > 0) {
      flushPendingRemovals()
    }
  }

  function reset() {
    pendingRemovals.clear()
    batchDepth = 0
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
    pendingRemovals.clear()
    batchDepth = 0
    removeStylesheet()
    // Clear internal state
    ruleMap.clear()
    generation++
  }

  return {
    insert,
    remove,
    beginBatch,
    endBatch,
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
