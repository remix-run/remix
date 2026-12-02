/// <reference types="trusted-types" preserve="true" />

import { invariant } from './invariant.ts'

/** The operation for which Remix requests a native trusted value. */
export type TrustedTypesPurpose = 'raw-html' | 'frame' | 'prefetch' | 'import-map' | 'script'

/** Application-owned conversions used by the browser component runtime. */
export interface TrustedTypesPolicy {
  /** Approves raw HTML props, frame parser input, and inert prefetch parser input. */
  createHTML(value: string, purpose: TrustedTypesPurpose): TrustedHTML
  /** Approves import map JSON and script text. Omit to leave those writes subject to CSP. */
  createScript?(value: string, purpose: TrustedTypesPurpose): TrustedScript
  /** Approves script source attributes. Omit to leave those writes subject to CSP. */
  createScriptURL?(value: string, purpose: TrustedTypesPurpose): TrustedScriptURL
}

export function isTrustedHTML(value: unknown): value is TrustedHTML {
  return typeof window !== 'undefined' && window.trustedTypes?.isHTML(value) === true
}

function trustedHTML(
  value: string | TrustedHTML,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): string | TrustedHTML {
  if (isTrustedHTML(value)) return value
  let factory = typeof window === 'undefined' ? undefined : window.trustedTypes
  if (!factory || !policy) return value
  let result = policy.createHTML(String(value), purpose)
  invariant(factory.isHTML(result), 'Trusted Types createHTML must return native TrustedHTML')
  return result
}

function trustedScript(
  value: string | TrustedScript,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): string | TrustedScript {
  let factory = typeof window === 'undefined' ? undefined : window.trustedTypes
  if (factory?.isScript(value)) return value
  if (!factory || !policy?.createScript) return value
  let result = policy.createScript(String(value), purpose)
  invariant(factory.isScript(result), 'Trusted Types createScript must return native TrustedScript')
  return result
}

function trustedScriptURL(
  value: string | TrustedScriptURL,
  policy?: TrustedTypesPolicy,
): string | TrustedScriptURL {
  let factory = typeof window === 'undefined' ? undefined : window.trustedTypes
  if (factory?.isScriptURL(value)) return value
  if (!factory || !policy?.createScriptURL) return value
  let result = policy.createScriptURL(String(value), 'script')
  invariant(
    factory.isScriptURL(result),
    'Trusted Types createScriptURL must return native TrustedScriptURL',
  )
  return result
}

export function setInnerHTML(
  element: Element,
  value: string | TrustedHTML,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): void {
  // The native setters accept trusted objects even though TypeScript's DOM library only lists strings.
  Reflect.set(element, 'innerHTML', trustedHTML(value, purpose, policy))
}

export function writeHTML(doc: Document, value: string, policy?: TrustedTypesPolicy): void {
  // Keep the native trusted object at the sink; this assertion only adapts the DOM declaration.
  doc.write(trustedHTML(value, 'frame', policy) as string)
}

export function setScriptText(
  script: HTMLScriptElement | SVGScriptElement,
  value: string,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): void {
  Reflect.set(script, 'textContent', trustedScript(value, purpose, policy))
}

export function trustedAttribute(
  element: Element,
  name: string,
  value: unknown,
  namespace?: string,
  policy?: TrustedTypesPolicy,
): unknown {
  let factory = typeof window === 'undefined' ? undefined : window.trustedTypes
  let type = factory?.getAttributeType(
    element.localName,
    namespace ? name.slice(name.lastIndexOf(':') + 1) : name,
    element.namespaceURI ?? undefined,
    namespace,
  )
  if (type === 'TrustedHTML')
    return trustedHTML(isTrustedHTML(value) ? value : String(value), 'raw-html', policy)
  if (type === 'TrustedScript')
    return trustedScript(factory?.isScript(value) ? value : String(value), 'script', policy)
  if (type === 'TrustedScriptURL')
    return trustedScriptURL(factory?.isScriptURL(value) ? value : String(value), policy)
  return value
}

export function setTrustedAttribute(
  element: Element,
  name: string,
  value: unknown,
  namespace?: string,
  policy?: TrustedTypesPolicy,
): void {
  // Attribute setters also accept native trusted objects without converting them to strings.
  let converted = trustedAttribute(element, name, value, namespace, policy)
  let factory = typeof window === 'undefined' ? undefined : window.trustedTypes
  let trusted =
    factory?.isHTML(converted) || factory?.isScript(converted) || factory?.isScriptURL(converted)
      ? converted
      : String(converted)
  if (namespace) element.setAttributeNS(namespace, name, trusted as string)
  else element.setAttribute(name, trusted as string)
}

export function isScriptElement(element: Element): element is HTMLScriptElement | SVGScriptElement {
  return element instanceof HTMLScriptElement || element instanceof SVGScriptElement
}
