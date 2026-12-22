// Safe HTML branding
const kSafeHtml: unique symbol = Symbol('safeHtml')

/**
 * A string that is safe to render as HTML without escaping.
 */
export type SafeHtml = String & { readonly [kSafeHtml]: true }

function createSafeHtml(value: string): SafeHtml {
  let s = new String(value) as SafeHtml
  ;(s as any)[kSafeHtml] = true
  return s
}

/**
 * Checks if a value is a {@link SafeHtml} string.
 *
 * @param value The value to check
 * @returns `true` if the value is a {@link SafeHtml} string
 */
export function isSafeHtml(value: unknown): value is SafeHtml {
  return typeof value === 'object' && value != null && (value as any)[kSafeHtml] === true
}

const escapeRe = /[&<>"']/

function escapeHtml(text: string): string {
  let match = text.search(escapeRe)
  if (match === -1) return text

  let len = text.length
  let lastIndex = 0
  let out = ''
  for (let i = match; i < len; i++) {
    let c = text.charCodeAt(i)
    if (c > 62) continue
    let esc: string
    if (c === 38) esc = '&amp;'
    else if (c === 60) esc = '&lt;'
    else if (c === 62) esc = '&gt;'
    else if (c === 34) esc = '&quot;'
    else if (c === 39) esc = '&#39;'
    else continue
    if (lastIndex !== i) out += text.slice(lastIndex, i)
    out += esc
    lastIndex = i + 1
  }

  return lastIndex < len ? out + text.slice(lastIndex) : out
}

type Interpolation = SafeHtml | string | number | boolean | null | undefined | Array<Interpolation>

export interface HtmlTemplateTag {
  (strings: TemplateStringsArray, ...values: Interpolation[]): SafeHtml
  raw(strings: TemplateStringsArray, ...values: Interpolation[]): SafeHtml
}

function stringifyInterpolation(value: Interpolation): string {
  if (value == null) return ''
  if (typeof value === 'string') return escapeHtml(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (isSafeHtml(value)) return value.toString()
  if (Array.isArray(value)) {
    let out = ''
    for (let i = 0; i < value.length; i++) {
      out += stringifyInterpolation(value[i])
    }
    return out
  }
  return escapeHtml(String(value))
}

function stringifyRawInterpolation(value: Interpolation): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (isSafeHtml(value)) return value.toString()
  if (Array.isArray(value)) {
    let out = ''
    for (let i = 0; i < value.length; i++) {
      out += stringifyRawInterpolation(value[i])
    }
    return out
  }
  return String(value)
}

function isTemplateStringsArray(obj: any): obj is TemplateStringsArray {
  return Array.isArray(obj) && 'raw' in obj
}

function htmlHelper(strings: TemplateStringsArray, ...values: Interpolation[]): SafeHtml {
  if (!isTemplateStringsArray(strings)) {
    throw new TypeError('html must be used as a template tag')
  }

  let out = ''
  for (let i = 0; i < strings.length; i++) {
    out += strings[i]
    if (i < values.length) out += stringifyInterpolation(values[i])
  }

  return createSafeHtml(out)
}

/**
 * Tagged template helper for creating {@link SafeHtml} values.
 *
 * ```ts
 * let unsafe = '<script>alert(1)</script>'
 * let safe = html`<h1>${unsafe}</h1>`
 * assert.equal(String(safe), '<h1>&lt;script&gt;alert(1)&lt;/script&gt;</h1>')
 * ```
 *
 * To interpolate raw HTML without escaping, use `html.raw` as a template tag.
 * This has the same semantics as `String.raw` but for HTML snippets that have
 * already been escaped or are from trusted sources. Only use `html.raw` with
 * trusted or already-sanitized content; it does not escape its interpolations.
 *
 * ```ts
 * let icon = '<b>OK</b>'
 * let safe = html.raw`<div>${icon}</div>`
 * assert.equal(String(safe), '<div><b>OK</b></div>')
 * ```
 *
 * @param strings The template strings
 * @param values The values to interpolate
 * @returns A `SafeHtml` value
 */
export const html: HtmlTemplateTag = Object.assign(htmlHelper, {
  raw(strings: TemplateStringsArray, ...values: Interpolation[]): SafeHtml {
    if (!isTemplateStringsArray(strings)) {
      throw new TypeError('html.raw must be used as a template tag')
    }

    let out = ''
    for (let i = 0; i < strings.length; i++) {
      out += strings[i]
      if (i < values.length) out += stringifyRawInterpolation(values[i])
    }

    return createSafeHtml(out)
  },
})
