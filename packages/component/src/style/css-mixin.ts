import { createMixin, renderMixinElement } from '../runtime/mixins/mixin.ts'
import type { MixinDescriptor, MixinType } from '../runtime/mixins/mixin.ts'
import { DIRECT_CSS, invariant, type ElementProps } from '../runtime/vnode.ts'
import type { FrameHandle } from '../runtime/component.ts'
import {
  getDefaultStyleManager,
  type DOMStyleProperties,
  type ServerStyleSource,
} from './stylesheet.ts'
import { camelToKebab, isStyleObject, normalizeCssValue } from '../runtime/vdom.ts'

export interface CSSProps extends DOMStyleProperties {
  [key: string]: CSSProps | string | number | null | undefined
}

type StyleObject = Record<string, unknown>
type StyleEntry = { selector: string; css: string }
type StyleCache = Map<string, StyleEntry>
type StyleManagerLike = {
  insert(className: string, rule: string): void
  remove(className: string): void
  beginBatch?(): void
  endBatch?(): void
  getGeneration?(): number
  adoptServerStyles?(source: ServerStyleSource): Set<string>
}

/**
 * Descriptor produced by `css` for composing generated styles with other host mixins. Its
 * argument is a style object, or the CSS text of a template.
 */
export type CSSMixinDescriptor =
  | MixinDescriptor<Element, [styles: CSSProps], ElementProps>
  | MixinDescriptor<Element, [styles: string], ElementProps>

// Bounded LRU cache shared across renders within a module instance. Per-render collectors
// (used by SSR to emit <style> tags) are checked first so a single render never regenerates
// rules it already collected, and oversized serialized styles bypass the shared cache so large
// dynamic values (such as data URLs) cannot pin memory across requests.
const STYLE_RULE_CACHE_LIMIT = 2000
const MAX_CACHED_STYLE_LENGTH = 4096
const styleRuleCache: StyleCache = new Map()
const styleObjectCache = new WeakMap<object, { key: string; entry: StyleEntry }>()
const EMPTY_STYLE_ENTRY: StyleEntry = { selector: '', css: '' }

function isDeeplyImmutableStyle(obj: object): boolean {
  if (!Object.isFrozen(obj)) return false
  let proto = Object.getPrototypeOf(obj)
  if (proto !== Object.prototype && proto !== null) return false
  if (typeof (obj as { toJSON?: unknown }).toJSON === 'function') return false
  for (let key of Object.keys(obj)) {
    let desc = Object.getOwnPropertyDescriptor(obj, key)
    if (!desc || !('value' in desc)) return false
    let value = desc.value
    if (typeof value === 'object' && value !== null && !isDeeplyImmutableStyle(value)) {
      return false
    }
  }
  return true
}

type FrameStyleRuntime = {
  styleCache?: StyleCache
  styleManager?: StyleManagerLike
  styleRoot?: ServerStyleSource
}

function getFrameStyleRuntime(frame: FrameHandle): FrameStyleRuntime {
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
  args: [styles: CSSProps | string]
}

export type DirectCssSync = (
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
) => DirectCssState | undefined

const flatKeys: string[] = []

function snapshotFlatStyle(styles: CSSProps, depth = 0): CSSProps | undefined {
  if (depth === 0 && styleObjectCache.has(styles)) return styles
  if (typeof styles !== 'object' || styles === null) return undefined
  let proto = Object.getPrototypeOf(styles)
  if (proto !== Object.prototype && proto !== null) return undefined
  if (typeof (styles as { toJSON?: unknown }).toJSON === 'function') return undefined
  let count = 0
  for (let k in styles) {
    if (styles[k] !== undefined && ++count > 8) return undefined
  }
  let copy: CSSProps = {}
  for (let k in styles) {
    let v = styles[k]
    if (v === undefined) continue
    if (isStyleObject(v)) {
      if (depth > 0) return undefined
      let nested = isDeeplyImmutableStyle(v) ? (v as CSSProps) : snapshotFlatStyle(v as CSSProps, 1)
      if (!nested) return undefined
      copy[k] = nested
    } else {
      copy[k] = v
    }
  }
  return copy
}

function flatStyleEqual(a: CSSProps | string, b: CSSProps | string, depth = 0): boolean {
  if (typeof a === 'string' || typeof b === 'string') return a === b
  // `a` is either a deeply immutable cached style or an owned snapshot, so `a === b` only holds
  // for deeply immutable styles.
  if (a === b) return true
  if (typeof b !== 'object' || b === null) return false
  let proto = Object.getPrototypeOf(b)
  if (proto !== Object.prototype && proto !== null) return false
  if (typeof (b as { toJSON?: unknown }).toJSON === 'function') return false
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
    if (av !== bv) {
      if (
        !(
          depth === 0 &&
          isStyleObject(av) &&
          isStyleObject(bv) &&
          flatStyleEqual(av as CSSProps, bv as CSSProps, 1)
        )
      ) {
        return false
      }
    }
    m++
  }
  return m === n
}

function applyStyleSlot(
  styles: CSSProps | string,
  prevSelector: string,
  prevGen: number,
  prevManager: StyleManagerLike | undefined,
  styleManager: StyleManagerLike | undefined,
  styleCache: StyleCache | undefined,
  styleGeneration: number,
): string {
  let entry = processStyleClass(styles, styleCache)
  let selector = entry.selector
  let managerChanged = prevManager !== styleManager
  if (
    prevManager &&
    prevSelector &&
    (managerChanged || prevSelector !== selector) &&
    prevGen === (prevManager.getGeneration?.() ?? 0)
  ) {
    prevManager.remove(prevSelector)
  }
  if (
    styleManager &&
    selector &&
    (managerChanged || prevSelector !== selector || prevGen !== styleGeneration)
  ) {
    styleManager.insert(selector, entry.css)
  }
  return selector
}

export class DirectCssState {
  className = ''
  styleManager?: StyleManagerLike
  #selector = ''
  #generation = -1
  #style?: CSSProps | string
  #rest?: DirectCssState[]

  #syncOne(
    nextStyles: CSSProps | string,
    styleManager: StyleManagerLike | undefined,
    styleCache: StyleCache | undefined,
    styleGeneration: number,
  ): string {
    let prevManager = this.styleManager
    this.styleManager = styleManager
    if (
      prevManager === styleManager &&
      this.#style !== undefined &&
      this.#generation === styleGeneration &&
      flatStyleEqual(this.#style, nextStyles)
    ) {
      return this.#selector
    }
    let selector = applyStyleSlot(
      nextStyles,
      this.#selector,
      this.#generation,
      prevManager,
      styleManager,
      styleCache,
      styleGeneration,
    )
    this.#selector = selector
    this.#generation = selector ? styleGeneration : -1
    // Template text is an immutable string, so it needs no snapshot.
    this.#style = typeof nextStyles === 'string' ? nextStyles : snapshotFlatStyle(nextStyles)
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

    let { styleManager, styleCache } = getFrameStyleRuntime(frame)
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

function syncDirectCss(
  frame: FrameHandle,
  prev: DirectCssState | undefined,
  descriptors: CssMixinRuntimeDescriptor | CssMixinRuntimeDescriptor[] | undefined,
): DirectCssState | undefined {
  if (!descriptors || (Array.isArray(descriptors) && descriptors.length === 0)) {
    prev?.teardown()
    return undefined
  }
  let state = prev ?? new DirectCssState()
  return state.sync(frame, descriptors) ? state : undefined
}

export const cssMixinType: MixinType<Element, [styles: CSSProps | string], ElementProps> = (
  handle,
) => {
  let activeSelector = ''
  let activeGeneration = -1
  let activeManager: StyleManagerLike | undefined

  handle.addEventListener('remove', () => {
    if (!activeSelector) return
    if (activeManager && activeGeneration === (activeManager.getGeneration?.() ?? 0)) {
      activeManager.remove(activeSelector)
    }
    activeSelector = ''
    activeGeneration = -1
    activeManager = undefined
  })

  return (styles, props) => {
    let { styleManager, styleCache } = getFrameStyleRuntime(handle.frame)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0
    let selector = applyStyleSlot(
      styles,
      activeSelector,
      activeGeneration,
      activeManager,
      styleManager,
      styleCache,
      styleGeneration,
    )
    if (styleManager) {
      activeSelector = selector
      activeGeneration = selector ? styleGeneration : -1
      activeManager = styleManager
    } else {
      activeSelector = ''
      activeGeneration = -1
      activeManager = undefined
    }

    if (!selector) {
      return handle.element
    }

    return renderMixinElement(handle.element, {
      ...props,
      className: props?.className ? `${props.className} ${selector}` : selector,
    })
  }
}

Object.defineProperty(cssMixinType, DIRECT_CSS, { value: syncDirectCss })

const cssObject = createMixin<Element, [styles: CSSProps], ElementProps>(cssMixinType)
export const cssTemplate = createMixin<Element, [styles: string], ElementProps>(cssMixinType)

/**
 * Applies a generated class containing CSS declarations and native nested rules.
 *
 * @param strings CSS text with literal CSS escapes.
 * @param values Trusted CSS values to insert verbatim, including any required units.
 * @returns A mixin for the element's `mix` prop.
 */
export function css<node extends Element = Element>(
  strings: TemplateStringsArray,
  ...values: (string | number)[]
): MixinDescriptor<node, [styles: string], ElementProps>
/**
 * Applies a generated class for a style object.
 *
 * @param styles Declarations, nested selectors, and at-rules.
 * @returns A mixin for the element's `mix` prop.
 */
export function css<node extends Element = Element>(
  styles: CSSProps,
): MixinDescriptor<node, [styles: CSSProps], ElementProps>
export function css(
  styles: CSSProps | TemplateStringsArray,
  ...values: (string | number)[]
): CSSMixinDescriptor {
  // Anything but template strings goes to the object form, which tolerates null and undefined.
  if (!isTemplateStrings(styles)) return cssObject(styles)
  // Indentation follows the template's position in the source, so drop it to give the same CSS
  // the same class wherever it is written. An escaped newline continues a CSS string, where the
  // whitespace after it is part of the value.
  return cssTemplate(
    String.raw(styles, ...values)
      .trim()
      .replace(/(?<!\\)\n\s+/g, '\n'),
  )
}

function isTemplateStrings(value: CSSProps | TemplateStringsArray): value is TemplateStringsArray {
  return Array.isArray(value) && 'raw' in value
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

// Convert style object to CSS text
function styleToCss(styles: StyleObject, selector: string): string {
  let preludeAtRules: string[] = []
  let atRules: string[] = []
  let body = styleBodyToCss(styles, '  ', (key, record) => {
    if (!key.startsWith('@')) return nestedRuleToCss(key, record, '  ')

    if (/^@(?:-(?:webkit|moz|o)-)?keyframes(?![-\w])/i.test(key)) {
      preludeAtRules.push(ruleToCss(key, indent(keyframesBodyToCss(record))))
    } else if (/^@(?:media|supports|container|layer|scope|starting-style)(?![-\w])/i.test(key)) {
      // Keep conditional and scoping at-rules nested with the element selector, even when empty
      let inner = styleToCss(record, selector) || ruleToCss(selector, '')
      atRules.push(ruleToCss(key, indent(inner)))
    } else {
      // Descriptor and definition at-rules (e.g. @property, @font-face, @page, @function)
      // are invalid with the element selector nested inside them.
      preludeAtRules.push(ruleToCss(key, atRuleBodyToCss(record)))
    }
  })

  if (body) preludeAtRules.push(ruleToCss(selector, body))
  return preludeAtRules.concat(atRules).join('\n')
}

// Render declarations, followed by the rules renderRule returns for nested selectors and at-rules
function styleBodyToCss(
  styles: StyleObject,
  pad: string,
  renderRule?: (key: string, record: StyleObject) => string | undefined,
): string {
  let declarations: string[] = []
  let rules: string[] = []

  for (let [key, value] of Object.entries(styles)) {
    if (isStyleObject(value)) {
      let rule = renderRule?.(key, value)
      if (rule) rules.push(rule)
    } else if (typeof value !== 'boolean') {
      let normalizedValue = normalizeCssValue(key, value)
      if (normalizedValue !== undefined) {
        declarations.push(`${pad}${camelToKebab(key)}: ${normalizedValue};`)
      }
    }
  }

  return [...declarations, ...rules].join('\n')
}

// Render a rule that is already inside a style rule. Nested selectors and nested at-rules can stay
// in that rule body; root at-rule placement is handled by styleToCss.
function nestedRuleToCss(key: string, styles: StyleObject, pad: string): string | undefined {
  let bodyPad = pad + '  '
  let body = styleBodyToCss(styles, bodyPad, (nestedKey, record) =>
    nestedRuleToCss(nestedKey, record, bodyPad),
  )
  // Preserve key verbatim (e.g., '&[aria-selected], &[rmx-focus]')
  if (body) return ruleToCss(key, body, pad)
}

function ruleToCss(selector: string, body: string, pad = ''): string {
  return body ? `${pad}${selector} {\n${body}\n${pad}}` : `${pad}${selector} {\n${pad}}`
}

function indent(text: string): string {
  return text.replace(/[^\n]+/g, '  $&')
}

// Build the body of a @keyframes rule (without wrapping selector)
function keyframesBodyToCss(frames: StyleObject): string {
  let blocks: string[] = []

  for (let [frameSelector, frameValue] of Object.entries(frames)) {
    // Skip non-object frame definitions and ignore nested selectors/at-rules inside keyframe steps
    if (isStyleObject(frameValue)) {
      blocks.push(ruleToCss(frameSelector, styleBodyToCss(frameValue, '  ')))
    }
  }

  return blocks.join('\n')
}

// Build the body for at-rules that should not include a selector wrapper (e.g., @property, @function).
// Nested selectors (&, :, ., [) aren't meaningful there, so only nested at-rules are rendered.
function atRuleBodyToCss(styles: StyleObject, pad = '  '): string {
  return styleBodyToCss(styles, pad, (key, record) =>
    key.startsWith('@') ? ruleToCss(key, atRuleBodyToCss(record, pad + '  '), pad) : undefined,
  )
}

function isEmptyStyle(styles: CSSProps): boolean {
  for (let key in styles) {
    if (styles[key] !== undefined) return false
  }
  return true
}

const JSON_ESCAPE_PATTERN = /["\\\u0000-\u001f\ud800-\udfff]/

function serializeFlatStyleKey(styles: CSSProps): string | undefined {
  if (
    typeof styles !== 'object' ||
    styles === null ||
    Array.isArray(styles) ||
    Object.getPrototypeOf(styles) !== Object.prototype ||
    typeof (styles as { toJSON?: unknown }).toJSON === 'function'
  ) {
    return undefined
  }
  let out = '{'
  let first = true
  for (let key in styles) {
    if (!Object.hasOwn(styles, key)) continue
    let value = styles[key]
    if (value === undefined) continue
    let type = typeof value
    if (type === 'function' || type === 'symbol') continue
    if ((type === 'object' && value !== null) || type === 'bigint') return undefined
    if (JSON_ESCAPE_PATTERN.test(key)) return undefined
    let serializedValue: string
    if (type === 'string') {
      if (JSON_ESCAPE_PATTERN.test(value as string)) return undefined
      serializedValue = `"${value as string}"`
    } else if (type === 'number') {
      serializedValue = Number.isFinite(value as number) ? String(value) : 'null'
    } else if (value === null) {
      serializedValue = 'null'
    } else {
      serializedValue = value ? 'true' : 'false'
    }
    if (first) {
      out += `"${key}":${serializedValue}`
      first = false
    } else {
      out += `,"${key}":${serializedValue}`
    }
  }
  return first ? '{}' : `${out}}`
}

export function processStyleClass(styles: CSSProps | string, cache?: StyleCache): StyleEntry {
  // Template text is a string, which can't key the frozen style object cache.
  let frozenStyles =
    typeof styles === 'object' && styles !== null && Object.isFrozen(styles) ? styles : undefined
  if (frozenStyles) {
    let cached = styleObjectCache.get(frozenStyles)
    if (cached) {
      if (cache) cache.set(cached.key, cached.entry)
      return cached.entry
    }
  }

  let serialized = typeof styles === 'string' ? undefined : serializeFlatStyleKey(styles)
  if (serialized === '{}') return EMPTY_STYLE_ENTRY
  if (serialized === undefined) {
    if (typeof styles === 'string' ? !styles.trim() : isEmptyStyle(styles)) return EMPTY_STYLE_ENTRY
    // Key by the serialized styles so a cache hit skips hashing and rule generation, while still
    // picking up changes to unfrozen or shallowly frozen objects mutated in place.
    serialized = JSON.stringify(styles)
  }

  let entry = cache?.get(serialized)
  if (entry) return entry

  entry = styleRuleCache.get(serialized)
  if (entry) {
    if (styleRuleCache.size >= STYLE_RULE_CACHE_LIMIT) {
      styleRuleCache.delete(serialized)
      styleRuleCache.set(serialized, entry)
    }
  } else {
    let selector = `rmxc-${hashStyle(serialized)}`
    entry = {
      selector,
      css:
        typeof styles === 'string'
          ? ruleToCss(`.${selector}`, styles)
          : styleToCss(styles, `.${selector}`),
    }
    if (serialized.length <= MAX_CACHED_STYLE_LENGTH) {
      if (styleRuleCache.size >= STYLE_RULE_CACHE_LIMIT) {
        let oldest = styleRuleCache.keys().next()
        if (!oldest.done) styleRuleCache.delete(oldest.value)
      }
      styleRuleCache.set(serialized, entry)
    }
  }

  if (frozenStyles && isDeeplyImmutableStyle(frozenStyles)) {
    styleObjectCache.set(frozenStyles, { key: serialized, entry })
  }
  if (cache) cache.set(serialized, entry)
  return entry
}
