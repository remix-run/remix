import { type HeaderValue, type OnChange, attachHeaderObserver } from './header-value.ts'

/**
 * Object form for constructing a {@link Vary} header value.
 */
export interface VaryInit {
  /**
   * The request header names that determine cache eligibility.
   */
  headerNames: string[]
}

/**
 * The value of a `Vary` HTTP header.
 *
 * The `Vary` header indicates which request headers affect whether a cached
 * response can be used, enabling proper content negotiation caching.
 *
 * Header names are compared case-insensitively and keep the spelling they were first given.
 *
 * A `*` member means the response varies on everything, so it replaces all other header names.
 *
 * [MDN `Vary` Reference](https://developer.mozilla.org/en-US/docs/Web/HTTP/Headers/Vary)
 *
 * [HTTP/1.1 Specification](https://httpwg.org/specs/rfc9110.html#field.vary)
 */
export class Vary implements HeaderValue, VaryInit, Iterable<string> {
  #map!: Map<string, string>
  #onChange?: OnChange

  static {
    attachHeaderObserver<Vary>(this.prototype, (instance, onChange) => {
      instance.#onChange = onChange
    })
  }

  constructor(init?: string | string[] | VaryInit) {
    if (init) return Vary.from(init)
    this.#map = new Map()
  }

  /**
   * An array of the header names.
   */
  get headerNames(): string[] {
    return Array.from(this.#map.values())
  }

  /**
   * The number of header names in the Vary header.
   */
  get size(): number {
    return this.#map.size
  }

  /**
   * Checks if the Vary header includes the given header name (case-insensitive).
   * @param headerName The header name to check for.
   * @returns `true` if the header name is present, `false` otherwise.
   */
  has(headerName: string): boolean {
    return this.#map.has(headerName.toLowerCase())
  }

  /**
   * Adds a header name to the Vary header (case-insensitive).
   * If the header name already exists, this is a no-op.
   * Adding `*` replaces all other header names, and adding a name while `*` is present is a no-op.
   * @param headerName The header name to add.
   */
  add(headerName: string): void {
    let trimmed = headerName.trim()
    if (!trimmed || this.#map.has('*')) return
    if (trimmed === '*') this.#map.clear()
    let key = trimmed.toLowerCase()
    if (!this.#map.has(key)) {
      this.#map.set(key, trimmed)
      this.#onChange?.()
    }
  }

  /**
   * Removes a header name from the Vary header (case-insensitive).
   * @param headerName The header name to remove.
   */
  delete(headerName: string): void {
    if (this.#map.delete(headerName.toLowerCase())) {
      this.#onChange?.()
    }
  }

  /**
   * Removes all header names from the Vary header.
   */
  clear(): void {
    if (this.#map.size === 0) return
    this.#map.clear()
    this.#onChange?.()
  }

  /**
   * Calls a callback function for each header name in the Vary header.
   * @param callback The callback function to call for each header name.
   * @param thisArg Optional value to use as `this` when executing the callback.
   */
  forEach(callback: (headerName: string, vary: Vary) => void, thisArg?: any): void {
    for (let headerName of this) {
      callback.call(thisArg, headerName, this)
    }
  }

  /**
   * Iterates over the header names in the `Vary` set.
   *
   * @returns An iterator of header names.
   */
  [Symbol.iterator](): IterableIterator<string> {
    return this.#map.values()
  }

  /**
   * Returns the serialized `Vary` header value.
   *
   * @returns The header value as a comma-separated string.
   */
  toString(): string {
    return this.headerNames.join(', ')
  }

  /**
   * Parse a Vary header value.
   *
   * @param value The header value (string, string[], init object, or null)
   * @returns A Vary instance (empty if null)
   */
  static from(value: string | string[] | VaryInit | null): Vary {
    let header = new Vary()
    if (value === null) return header

    let headerNames =
      typeof value === 'string'
        ? value.split(',')
        : Array.isArray(value)
          ? value
          : value.headerNames
    for (let headerName of headerNames) {
      header.add(headerName)
    }

    return header
  }
}
