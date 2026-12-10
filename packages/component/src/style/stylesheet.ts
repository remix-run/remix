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

let parserSheet: CSSStyleSheet | undefined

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

  function insertRulesIntoLayer(className: string, rules: CSSRuleList, count: number) {
    let layer = getLayerBlock()
    let start = layer.cssRules.length
    let inserted = 0
    try {
      for (let i = 0; i < rules.length; i++) {
        layer.insertRule(rules[i].cssText, start + inserted)
        inserted++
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
          insertRulesIntoLayer(
            selector,
            (singleRule as unknown as CSSGroupingRule).cssRules,
            Infinity,
          )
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
      let layer = getLayerBlock()
      let start = layer.cssRules.length
      try {
        layer.insertRule(rule, start)
        ruleMap.set(className, { count: 1, start, length: 1, inLayer: true })
      } catch {
        // Fall back to an unadopted stylesheet so the browser's CSS parser splits multi-rule
        // blocks and preserves block-level error recovery for unrecognized at-rules.
        let scratch = (parserSheet ??= new CSSStyleSheet())
        scratch.replaceSync(rule)
        insertRulesIntoLayer(className, scratch.cssRules, 1)
      }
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

const flatKeys: string[] = []

function flatStyleEqual(a: CSSProps, b: CSSProps, depth = 0): boolean {
  if (a === b) return Object.isFrozen(a)
  let base = depth << 3
  let n = 0
  for (let k in a) {
    if (a[k] === undefined) continue
    if (n === 8) return false
    flatKeys[base + n++] = k
  }
  let m = 0
  for (let k in b) {
    let bv = b[k]
    if (bv === undefined) continue
    if (m === n || k !== flatKeys[base + m]) return false
    let av = a[k]
    if (
      av !== bv &&
      !(
        depth === 0 &&
        isStyleObject(av) &&
        isStyleObject(bv) &&
        flatStyleEqual(av as CSSProps, bv as CSSProps, 1)
      )
    ) {
      return false
    }
    m++
  }
  return m === n
}

export function applyStyleSlot(
  styles: CSSProps,
  prevSelector: string,
  prevGen: number,
  styleManager: StyleManagerLike | undefined,
  styleCache: StyleCache,
  styleGeneration: number,
): string {
  let entry = processStyleClass(styles, styleCache)
  let selector = entry.selector
  if (styleManager) {
    if (prevSelector && prevSelector !== selector) styleManager.remove(prevSelector)
    if (selector && (prevSelector !== selector || prevGen !== styleGeneration)) {
      styleManager.insert(selector, entry.css)
    }
  }
  return selector
}

export class DirectCssState {
  className = ''
  styleManager?: StyleManagerLike
  #selector = ''
  #generation = -1
  #style?: CSSProps
  #rest?: DirectCssState[]

  #syncOne(
    nextStyles: CSSProps,
    styleManager: StyleManagerLike | undefined,
    styleCache: StyleCache,
    styleGeneration: number,
  ): string {
    this.styleManager = styleManager
    if (
      this.#style !== undefined &&
      this.#generation === styleGeneration &&
      flatStyleEqual(this.#style, nextStyles)
    ) {
      this.#style = nextStyles
      return this.#selector
    }
    let selector = applyStyleSlot(
      nextStyles,
      this.#selector,
      this.#generation,
      styleManager,
      styleCache,
      styleGeneration,
    )
    this.#selector = selector
    this.#generation = selector ? styleGeneration : -1
    this.#style = nextStyles
    return selector
  }

  sync(
    frame: FrameHandle,
    descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
  ): boolean {
    let list = Array.isArray(descriptors) ? descriptors : null
    let count = !descriptors ? 0 : list ? list.length : 1
    if (count === 0) {
      this.teardown()
      return false
    }

    let { styleManager, styleCache = clientStyleCache } = getFrameStyleRuntime(frame)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0
    let combined = this.#syncOne(
      list ? list[0].args[0] : (descriptors as CssMixinRuntimeDescriptor).args[0],
      styleManager,
      styleCache,
      styleGeneration,
    )

    if (count > 1 || this.#rest) {
      let rest = (this.#rest ??= [])
      for (let i = 1; i < count; i++) {
        let slot = (rest[i - 1] ??= new DirectCssState())
        let selector = slot.#syncOne(list![i].args[0], styleManager, styleCache, styleGeneration)
        if (selector) combined = combined ? `${combined} ${selector}` : selector
      }
      for (let i = count - 1; i < rest.length; i++) rest[i].teardown()
      rest.length = count - 1
      if (count === 1) this.#rest = undefined
    }

    this.className = combined
    return true
  }

  teardown(): void {
    if (this.#selector) {
      this.styleManager?.remove(this.#selector)
      this.#selector = ''
      this.#generation = -1
      this.#style = undefined
    }
    if (this.#rest) {
      for (let i = 0; i < this.#rest.length; i++) this.#rest[i].teardown()
      this.#rest = undefined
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
  let nl = compact ? '' : '\n'
  let sep = compact ? ':' : ': '
  let step = compact ? '' : '  '
  let rule = (sel: string, body: string, pad = '') =>
    compact
      ? `${sel}{${body}}`
      : body
        ? `${pad}${sel} {\n${body}\n${pad}}`
        : `${pad}${sel} {\n${pad}}`
  let indent = (text: string) => (compact ? text : text.replace(/[^\n]+/g, '  $&'))

  function bodyToCss(
    obj: StyleObject,
    pad: string,
    renderRule?: (key: string, record: StyleObject) => string | undefined,
  ): string {
    let declarations: string[] = []
    let rules: string[] = []
    for (let [key, value] of Object.entries(obj)) {
      if (isStyleObject(value)) {
        let nested = renderRule?.(key, value)
        if (nested) rules.push(nested)
      } else if (typeof value !== 'boolean') {
        let norm = normalizeCssValue(key, value)
        if (norm !== undefined) {
          // Preserve a space token for empty CSS custom properties (`--flag: ;`) in compact mode.
          let declSep = compact && norm === '' && key.startsWith('--') ? ': ' : sep
          declarations.push(`${pad}${camelToKebab(key)}${declSep}${norm};`)
        }
      }
    }
    return [...declarations, ...rules].join(nl)
  }

  function nestedRule(key: string, obj: StyleObject, pad: string): string | undefined {
    let bodyPad = pad + step
    let body = bodyToCss(obj, bodyPad, (k, r) => nestedRule(k, r, bodyPad))
    if (body) return rule(key, body, pad)
  }

  function atRuleBody(obj: StyleObject, pad = step): string {
    return bodyToCss(obj, pad, (k, r) =>
      k.startsWith('@') ? rule(k, atRuleBody(r, pad + step), pad) : undefined,
    )
  }

  function renderTop(obj: StyleObject): string {
    let preludeAtRules: string[] = []
    let atRules: string[] = []
    let body = bodyToCss(obj, step, (key, record) => {
      if (!key.startsWith('@')) return nestedRule(key, record, step)
      if (/^@(?:-(?:webkit|moz|o)-)?keyframes(?![-\w])/i.test(key)) {
        let blocks: string[] = []
        for (let [frameSel, frameVal] of Object.entries(record)) {
          if (isStyleObject(frameVal)) blocks.push(rule(frameSel, bodyToCss(frameVal, step)))
        }
        preludeAtRules.push(rule(key, indent(blocks.join(nl))))
      } else if (/^@(?:media|supports|container|layer|scope|starting-style)(?![-\w])/i.test(key)) {
        let inner = renderTop(record) || rule(selector, '')
        atRules.push(rule(key, indent(inner)))
      } else {
        // Descriptor and generic at-rules (e.g. @property, @font-face, @page, @function)
        preludeAtRules.push(rule(key, atRuleBody(record)))
      }
    })
    if (body) preludeAtRules.push(rule(selector, body))
    return preludeAtRules.concat(atRules).join(nl)
  }

  return renderTop(styles)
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
  let cacheKey = compact ? `\0${serialized}` : serialized
  let entry = cache.get(cacheKey)
  if (!entry) {
    let selector = `rmxc-${hashStyle(serialized)}`
    entry = { selector, css: styleToCss(styles, `.${selector}`, compact) }
    cache.set(cacheKey, entry)
  }
  if (isFrozenClient) styleObjectCache.set(styles, entry)
  return entry
}
