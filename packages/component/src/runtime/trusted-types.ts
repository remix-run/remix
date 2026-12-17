/// <reference types="trusted-types" preserve="true" />

import { getTrustedTypesFactory, isTrustedHTML } from './vnode.ts'

/** The operation for which Remix requests a native trusted value. */
export type TrustedTypesPurpose = 'raw-html' | 'frame' | 'prefetch' | 'import-map' | 'script'

/** Application-owned conversions used by the browser component runtime. */
export interface TrustedTypesPolicy {
  /** Approves raw HTML props, frame parser input, and inert prefetch parser input. */
  createHTML(value: string, purpose: TrustedTypesPurpose): TrustedHTML
  /** Approves import map JSON and active script text. Inert data blocks use ordinary text nodes. */
  createScript?(value: string, purpose: TrustedTypesPurpose): TrustedScript
  /** Approves script source attributes. Omit to leave those writes subject to CSP. */
  createScriptURL?(value: string, purpose: TrustedTypesPurpose): TrustedScriptURL
}

export function areTrustedValuesEqual(left: unknown, right: unknown): boolean {
  if (typeof left !== 'object' || left === null || typeof right !== 'object' || right === null) {
    return false
  }
  let factory = getTrustedTypesFactory()
  if (!factory) return false
  let sameType = factory.isHTML(left)
    ? factory.isHTML(right)
    : factory.isScriptURL(left)
      ? factory.isScriptURL(right)
      : factory.isScript(left) && factory.isScript(right)
  return sameType && String(left) === String(right)
}

// Keep unknown script keywords on the approval path; valid non-JavaScript MIME types are data blocks.
export function isScriptDataBlock(element: Element, type: unknown): boolean {
  if (!(element instanceof HTMLScriptElement) || typeof type !== 'string') return false
  let value = type.trim().toLowerCase()
  return (
    /^[!#$%&'*+\-.^_`|~0-9a-z]+\/[!#$%&'*+\-.^_`|~0-9a-z]+(?:\s*;.*)?$/.test(value) &&
    !/^(?:(?:application|text)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/.test(
      value,
    )
  )
}

export function trustedHTML(
  value: string | TrustedHTML,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): string | TrustedHTML {
  if (isTrustedHTML(value)) return value
  let factory = getTrustedTypesFactory()
  if (!factory || !policy) return value
  let result = policy.createHTML(String(value), purpose)
  if (!factory.isHTML(result)) {
    throw new TypeError('Trusted Types policy createHTML must return native TrustedHTML')
  }
  return result
}

function trustedScript(
  value: string | TrustedScript,
  purpose: TrustedTypesPurpose,
  policy?: TrustedTypesPolicy,
): string | TrustedScript {
  let factory = getTrustedTypesFactory()
  if (factory?.isScript(value)) return value
  if (!factory || !policy?.createScript) return value
  let result = policy.createScript(String(value), purpose)
  if (!factory.isScript(result)) {
    throw new TypeError('Trusted Types policy createScript must return native TrustedScript')
  }
  return result
}

function trustedScriptURL(
  value: string | TrustedScriptURL,
  policy?: TrustedTypesPolicy,
): string | TrustedScriptURL {
  let factory = getTrustedTypesFactory()
  if (factory?.isScriptURL(value)) return value
  if (!factory || !policy?.createScriptURL) return value
  let result = policy.createScriptURL(String(value), 'script')
  if (!factory.isScriptURL(result)) {
    throw new TypeError('Trusted Types policy createScriptURL must return native TrustedScriptURL')
  }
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
  if (!policy) return value
  let factory = getTrustedTypesFactory()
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
  let factory = getTrustedTypesFactory()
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
