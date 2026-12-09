import type { FrameHandle } from '../runtime/component.ts'
import { camelToKebab, isStyleObject, normalizeCssValue } from '../runtime/core.ts'
import { invariant } from '../runtime/vnode.ts'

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

export interface CSSProps extends DOMStyleProperties {
  [key: string]: CSSProps | string | number | null | undefined
}

type StyleObject = Record<string, unknown>
type StyleEntry = { selector: string; css: string }
type StyleCache = Map<string, StyleEntry>
type StyleManagerLike = {
  insert(className: string, rule: string): void
  remove(className: string): void
  getGeneration?(): number
  adoptServerStyles?(source: ServerStyleSource): Set<string>
}

export const clientStyleCache: StyleCache = new Map()
const styleObjectCache = new WeakMap<object, StyleEntry>()
const EMPTY_STYLE_ENTRY: StyleEntry = { selector: '', css: '' }

type FrameStyleRuntime = {
  styleCache?: StyleCache
  styleManager?: StyleManagerLike
  styleRoot?: ServerStyleSource
}

export function getFrameStyleRuntime(frame: FrameHandle): FrameStyleRuntime {
  let current = frame.$runtime as FrameStyleRuntime
  invariant(current, 'css mixin requires frame runtime')
  if (!current.styleManager && !current.styleCache) {
    current.styleManager = getDefaultStyleManager()
  }
  if (current.styleRoot && current.styleManager) {
    current.styleManager.adoptServerStyles?.(current.styleRoot)
    current.styleRoot = undefined
  }
  return current
}

export type CssMixinRuntimeDescriptor = {
  type: unknown
  args: [styles: CSSProps]
}

export type DirectCssSync = (
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
) => DirectCssState | undefined

function flatStyleEqual(a: CSSProps, b: CSSProps, depth = 0): boolean {
  if (a === b) return Object.isFrozen(a)
  let k0: string | undefined
  let k1: string | undefined
  let k2: string | undefined
  let k3: string | undefined
  let n = 0
  for (let k in a) {
    if (a[k] === undefined) continue
    if (n === 0) k0 = k
    else if (n === 1) k1 = k
    else if (n === 2) k2 = k
    else if (n === 3) k3 = k
    else return false
    n++
  }
  let m = 0
  for (let k in b) {
    let bv = b[k]
    if (bv === undefined) continue
    let expected = m === 0 ? k0 : m === 1 ? k1 : m === 2 ? k2 : m === 3 ? k3 : undefined
    if (k !== expected) return false
    let av = a[k]
    if (av !== bv) {
      if (
        depth === 0 &&
        isStyleObject(av) &&
        isStyleObject(bv) &&
        flatStyleEqual(av as CSSProps, bv as CSSProps, 1)
      ) {
        // Nested rule object matches in exact key order.
      } else {
        return false
      }
    }
    m++
  }
  return m === n
}

export class DirectCssState {
  className = ''
  styleManager?: StyleManagerLike
  #selector = ''
  #generation = -1
  #style?: CSSProps
  #selectors?: string[]
  #generations?: number[]
  #styles?: Array<CSSProps | undefined>

  sync(
    frame: FrameHandle,
    descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
  ): boolean {
    if (!descriptors) {
      this.teardown()
      return false
    }
    let list = Array.isArray(descriptors) ? descriptors : null
    let count = list ? list.length : 1
    if (count === 0) {
      this.teardown()
      return false
    }

    let runtime = frame.$runtime as FrameStyleRuntime
    invariant(runtime, 'css mixin requires frame runtime')
    let styleManager = runtime.styleManager
    if (!styleManager && !runtime.styleCache) {
      styleManager = runtime.styleManager = getDefaultStyleManager()
    }
    if (runtime.styleRoot && styleManager) {
      styleManager.adoptServerStyles?.(runtime.styleRoot)
      runtime.styleRoot = undefined
    }
    let styleCache = runtime.styleCache ?? clientStyleCache
    let styleGeneration = styleManager?.getGeneration?.() ?? 0
    this.styleManager = styleManager

    // Fast path: single css() with inline storage (0 array allocations).
    if (count === 1 && !this.#selectors) {
      let nextStyles = list ? list[0].args[0] : (descriptors as CssMixinRuntimeDescriptor).args[0]
      let prevStyles = this.#style
      if (
        prevStyles !== undefined &&
        this.#generation === styleGeneration &&
        flatStyleEqual(prevStyles, nextStyles)
      ) {
        this.#style = nextStyles
        return true
      }
      let entry = processStyleClass(nextStyles, styleCache)
      let selector = entry.selector
      let prevSelector = this.#selector
      if (styleManager) {
        if (prevSelector && prevSelector !== selector) {
          styleManager.remove(prevSelector)
        }
        if (selector && (prevSelector !== selector || this.#generation !== styleGeneration)) {
          styleManager.insert(selector, entry.css)
        }
      }
      this.#selector = selector
      this.#generation = selector ? styleGeneration : -1
      this.#style = nextStyles
      this.className = selector
      return true
    }

    let selectors = this.#selectors
    let generations = this.#generations
    let prevStylesList = this.#styles
    if (!selectors) {
      if (this.#selector || this.#style !== undefined) {
        selectors = this.#selectors = [this.#selector]
        generations = this.#generations = [this.#generation]
        prevStylesList = this.#styles = [this.#style]
      } else {
        selectors = this.#selectors = []
        generations = this.#generations = []
        prevStylesList = this.#styles = []
      }
      this.#selector = ''
      this.#generation = -1
      this.#style = undefined
    }
    let prevLen = selectors.length

    let combined = ''
    for (let i = 0; i < count; i++) {
      let nextStyles = list ? list[i].args[0] : (descriptors as CssMixinRuntimeDescriptor).args[0]
      let prevSelector = i < prevLen ? selectors[i] : ''
      let prevGen = i < prevLen ? generations![i] : -1
      let prevStyles = i < prevLen ? prevStylesList![i] : undefined
      let selector: string
      if (
        prevStyles !== undefined &&
        prevGen === styleGeneration &&
        flatStyleEqual(prevStyles, nextStyles)
      ) {
        selector = prevSelector
        prevStylesList![i] = nextStyles
      } else {
        let entry = processStyleClass(nextStyles, styleCache)
        selector = entry.selector
        if (styleManager) {
          if (prevSelector && prevSelector !== selector) {
            styleManager.remove(prevSelector)
          }
          if (selector && (prevSelector !== selector || prevGen !== styleGeneration)) {
            styleManager.insert(selector, entry.css)
          }
        }
        selectors[i] = selector
        generations![i] = selector ? styleGeneration : -1
        prevStylesList![i] = nextStyles
      }
      if (selector) combined = combined ? `${combined} ${selector}` : selector
    }

    for (let i = count; i < prevLen; i++) {
      let prevSelector = selectors[i]
      if (prevSelector) styleManager?.remove(prevSelector)
    }
    selectors.length = count
    generations!.length = count
    prevStylesList!.length = count
    this.className = combined
    return true
  }

  teardown(): void {
    let styleManager = this.styleManager
    let selectors = this.#selectors
    if (selectors) {
      if (styleManager) {
        for (let i = 0; i < selectors.length; i++) {
          if (selectors[i]) styleManager.remove(selectors[i])
        }
      }
      this.#selectors = undefined
      this.#generations = undefined
      this.#styles = undefined
    } else if (this.#selector) {
      styleManager?.remove(this.#selector)
      this.#selector = ''
      this.#generation = -1
      this.#style = undefined
    }
    this.className = ''
  }
}

// Generate a hash for style objects to create unique class names.
// Class names are content-addressed — a collision silently applies the wrong
// styles — so use two independent 32-bit FNV-1a passes (~64 bits of hash
// space) rather than a single 32-bit hash. Must be deterministic across
// server and client. Hashing the style's JSON keeps key order, which affects
// the declarations, and drops undefined properties like client entry props do.
function hashStyle(str: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0xcbf29ce4
  for (let i = 0; i < str.length; i++) {
    let char = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ char, 0x01000193) >>> 0
    h2 = Math.imul(h2 ^ char, 0x01000193) >>> 0
  }
  return h1.toString(36) + h2.toString(36)
}

function styleToCss(styles: StyleObject, selector: string, compact = false): string {
  let preludeAtRules: string[] = []
  let atRules: string[] = []
  let pad = compact ? '' : '  '
  let ind = (text: string) => (compact ? text : text.replace(/[^\n]+/g, '  $&'))
  let body = styleBodyToCss(
    styles,
    pad,
    (key, record) => {
      if (!key.startsWith('@')) return nestedRuleToCss(key, record, pad, compact)
      if (/^@(?:-(?:webkit|moz|o)-)?keyframes(?![-\w])/i.test(key)) {
        preludeAtRules.push(ruleToCss(key, ind(keyframesBodyToCss(record, compact)), '', compact))
      } else if (/^@(?:media|supports|container|layer|scope|starting-style)(?![-\w])/i.test(key)) {
        let inner = styleToCss(record, selector, compact) || ruleToCss(selector, '', '', compact)
        atRules.push(ruleToCss(key, ind(inner), '', compact))
      } else {
        preludeAtRules.push(ruleToCss(key, atRuleBodyToCss(record, pad, compact), '', compact))
      }
    },
    compact,
  )

  if (body) preludeAtRules.push(ruleToCss(selector, body, '', compact))
  return preludeAtRules.concat(atRules).join(compact ? '' : '\n')
}

function styleBodyToCss(
  styles: StyleObject,
  pad: string,
  renderRule?: (key: string, record: StyleObject) => string | undefined,
  compact = false,
): string {
  let declarations: string[] = []
  let rules: string[] = []
  let sep = compact ? ':' : ': '

  for (let [key, value] of Object.entries(styles)) {
    if (isStyleObject(value)) {
      let rule = renderRule?.(key, value)
      if (rule) rules.push(rule)
    } else if (typeof value !== 'boolean') {
      let normalizedValue = normalizeCssValue(key, value)
      if (normalizedValue !== undefined) {
        declarations.push(`${pad}${camelToKebab(key)}${sep}${normalizedValue};`)
      }
    }
  }

  return [...declarations, ...rules].join(compact ? '' : '\n')
}

function nestedRuleToCss(
  key: string,
  styles: StyleObject,
  pad: string,
  compact = false,
): string | undefined {
  let bodyPad = compact ? '' : pad + '  '
  let body = styleBodyToCss(
    styles,
    bodyPad,
    (k, r) => nestedRuleToCss(k, r, bodyPad, compact),
    compact,
  )
  if (body) return ruleToCss(key, body, pad, compact)
}

function ruleToCss(selector: string, body: string, pad = '', compact = false): string {
  if (compact) return `${selector}{${body}}`
  return body ? `${pad}${selector} {\n${body}\n${pad}}` : `${pad}${selector} {\n${pad}}`
}

function keyframesBodyToCss(frames: StyleObject, compact = false): string {
  let blocks: string[] = []
  for (let [sel, val] of Object.entries(frames)) {
    if (isStyleObject(val)) {
      blocks.push(
        ruleToCss(sel, styleBodyToCss(val, compact ? '' : '  ', undefined, compact), '', compact),
      )
    }
  }
  return blocks.join(compact ? '' : '\n')
}

function atRuleBodyToCss(styles: StyleObject, pad = '  ', compact = false): string {
  return styleBodyToCss(
    styles,
    pad,
    (k, r) =>
      k.startsWith('@')
        ? ruleToCss(k, atRuleBodyToCss(r, compact ? '' : pad + '  ', compact), pad, compact)
        : undefined,
    compact,
  )
}

function isEmptyStyle(styles: CSSProps): boolean {
  for (let key in styles) {
    if (styles[key] !== undefined) return false
  }
  return true
}

export function processStyleClass(
  styles: CSSProps,
  cache: StyleCache,
  compact = false,
): StyleEntry {
  let isFrozenClient = !compact && cache === clientStyleCache && Object.isFrozen(styles)
  if (isFrozenClient) {
    let cached = styleObjectCache.get(styles)
    if (cached) return cached
  }
  if (isEmptyStyle(styles)) return EMPTY_STYLE_ENTRY

  let serialized = JSON.stringify(styles)
  let entry = cache.get(serialized)
  if (!entry) {
    let selector = `rmxc-${hashStyle(serialized)}`
    entry = { selector, css: styleToCss(styles, `.${selector}`, compact) }
    cache.set(serialized, entry)
  }
  if (isFrozenClient) styleObjectCache.set(styles, entry)
  return entry
}
