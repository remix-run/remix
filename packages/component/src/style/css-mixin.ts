import { createMixin, renderMixinElement } from '../runtime/mixins/mixin.ts'
import type { MixinDescriptor, MixinType } from '../runtime/mixins/mixin.ts'
import { invariant, type ElementProps } from '../runtime/vnode.ts'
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
  has?(className: string): boolean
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

const clientStyleCache: StyleCache = new Map()

export const cssMixinType: MixinType<Element, [styles: CSSProps | string], ElementProps> = (
  handle,
) => {
  let activeSelector = ''
  let activeKey = ''
  let activeGeneration = -1

  handle.addEventListener('remove', () => {
    if (!activeSelector) return
    release()
    activeSelector = ''
    activeGeneration = -1
  })

  return (styles, props) => {
    let { styleManager, styleCache = clientStyleCache } = runtime()
    let key = JSON.stringify(styles)
    let { selector, css: cssText } = processStyleClass(styles, styleCache, key)
    let styleGeneration = styleManager?.getGeneration?.() ?? 0

    if (styleManager) {
      if (activeSelector && activeSelector !== selector) release()
      if (selector && (activeSelector !== selector || activeGeneration !== styleGeneration)) {
        try {
          styleManager.insert(selector, cssText)
        } catch (error) {
          // The browser rejects a rule whose text closes a block it never opened, such as a
          // template with a stray `}`. Report it and keep rendering, as the server does.
          console.error(new Error(`css mixin rule was rejected:\n${cssText}`, { cause: error }))
        }
      }
      activeSelector = selector
      activeKey = key
      activeGeneration = selector ? styleGeneration : -1
    }

    if (!selector) {
      return handle.element
    }

    return renderMixinElement(handle.element, {
      ...props,
      className: props?.className ? `${props.className} ${selector}` : selector,
    })
  }

  function release() {
    let { styleManager, styleCache = clientStyleCache } = runtime()
    if (!styleManager) return
    styleManager.remove(activeSelector)
    // The cache memoizes a rule's text, so it goes when the last mixin releases the rule.
    // Otherwise every distinct interpolated value would stay cached for the life of the page.
    if (!styleManager.has?.(activeSelector)) styleCache.delete(activeKey)
  }

  function runtime() {
    let current = handle.frame.$runtime as {
      styleCache?: StyleCache
      styleManager?: StyleManagerLike
      styleRoot?: ServerStyleSource
    }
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
}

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
  if (isStyleObject(styles)) return cssObject(styles)
  // Indentation follows the template's position in the source, so drop it to give the same CSS
  // the same class wherever it is written. An escaped newline continues a CSS string, where the
  // whitespace after it is part of the value.
  return cssTemplate(
    String.raw(styles, ...values)
      .trim()
      .replace(/(?<!\\)\n\s+/g, '\n'),
  )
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

export function processStyleClass(
  styles: CSSProps | string,
  cache: StyleCache,
  // Key by the serialized styles so a cache hit skips hashing and rule generation.
  serialized: string = JSON.stringify(styles),
): StyleEntry {
  if (typeof styles === 'string' ? !styles.trim() : Object.keys(styles).length === 0) {
    return { selector: '', css: '' }
  }

  let entry = cache.get(serialized)
  if (!entry) {
    let selector = `rmxc-${hashStyle(serialized)}`
    entry = {
      selector,
      css:
        typeof styles === 'string'
          ? ruleToCss(`.${selector}`, styles)
          : styleToCss(styles, `.${selector}`),
    }
    cache.set(serialized, entry)
  }
  return entry
}
