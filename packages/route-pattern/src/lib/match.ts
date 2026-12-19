import type { RoutePattern } from './route-pattern.ts'

import { searchTrieAll, Trie } from './match/trie.ts'
import type { Match } from './match/types.ts'
import type { MatcherLimits } from './match/limits.ts'

/** Options that control route pattern matching. */
export interface MatcherOptions {
  /**
   * When `true`, pathname matching is case-insensitive for all patterns. Hostname is always
   * case-insensitive; search remains case-sensitive. Defaults to `false`.
   */
  ignoreCase?: boolean

  /** Overrides for pattern-compilation and URL-matching resource limits. */
  limits?: Partial<MatcherLimits>
}

/** Options that control how a URL string is resolved before matching. */
export interface MatchOptions {
  /** Absolute URL used to resolve relative URL strings with platform `URL` semantics. */
  baseURL?: string | URL
}

/** Matcher for a single route pattern. */
export type Matcher<source extends string = string> = {
  /** Most specific match for `url`, or `null` when the URL does not match this pattern. */
  match(url: string | URL, options?: MatchOptions): Match<source, undefined> | null
}

/**
 * Create a matcher for a single route pattern.
 *
 * @param pattern The route pattern to match against
 * @param options Options for matching URLs
 * @returns A matcher for the given pattern
 */
export function createMatcher<source extends string>(
  pattern: source | RoutePattern<source>,
  options?: MatcherOptions,
): Matcher<source> {
  let trie = new Trie<undefined>(options)
  trie.insert(pattern, undefined)

  return {
    match: (url, matchOptions) =>
      trie.matchBest(resolveURL(url, matchOptions)) as Match<source, undefined> | null,
  }
}

/** Matcher for a collection of route patterns with optional attached data. */
export type MultiMatcher<data = unknown> = {
  /** Whether pathname matching is case-insensitive. */
  readonly ignoreCase: boolean

  /** Add a route pattern with data that is returned when the pattern matches. */
  add(pattern: string | RoutePattern, data: data): void

  /** Most specific match for `url`, or `null` when nothing matches. */
  match(url: string | URL, options?: MatchOptions): Match<string, data> | null

  /** Every match for `url`, sorted from most to least specific. */
  matchAll(url: string | URL, options?: MatchOptions): Array<Match<string, data>>
}

/**
 * Create a matcher for multiple route patterns.
 *
 * @param options Options for matching URLs
 * @returns A matcher that can register multiple patterns with associated data
 */
export function createMultiMatcher<data = unknown>(options?: MatcherOptions): MultiMatcher<data> {
  return new TrieMatcher<data>(options)
}

class TrieMatcher<data = unknown> implements MultiMatcher<data> {
  readonly ignoreCase: boolean
  #trie: Trie<data>

  constructor(options?: MatcherOptions) {
    this.#trie = new Trie<data>(options)
    this.ignoreCase = this.#trie.ignoreCase
  }

  add(pattern: string | RoutePattern, data: data): void {
    this.#trie.insert(pattern, data)
  }

  match(url: string | URL, options?: MatchOptions): Match<string, data> | null {
    return this.#trie.matchBest(resolveURL(url, options))
  }

  matchAll(url: string | URL, options?: MatchOptions): Array<Match<string, data>> {
    return searchTrieAll(this.#trie, resolveURL(url, options))
  }
}

function resolveURL(url: string | URL, options?: MatchOptions): URL {
  if (typeof url !== 'string') return url
  return options?.baseURL === undefined ? new URL(url) : new URL(url, options.baseURL)
}
