import type { PartPattern, RoutePattern, RoutePatternParts } from '../route-pattern.ts'
import { parsePattern } from '../route-pattern/parse.ts'
import { serializePattern } from '../route-pattern/serialize.ts'
import { compare, compareHostnameRanges, comparePathnameRanges } from '../specificity.ts'
import { decodeHostname } from './punycode.ts'
import {
  canonicalizePart,
  canonicalizeSimpleSegmentText,
  compilePart,
  encodedPathnameLength,
  matchPart,
  scanParamEncodedLength,
} from './program.ts'
import type { PartProgram } from './program.ts'
import type { Match, MatchParamMeta } from './types.ts'
import { checkMatcherLimit, consumeMatchWork, resolveMatcherLimits } from './limits.ts'
import type { MatcherLimits, MatchWorkBudget } from './limits.ts'

const emptyStrings: ReadonlyArray<string> = []
const emptyMeta: ReadonlyArray<MatchParamMeta> = []

type Entry<data> = {
  readonly pattern: RoutePattern
  readonly patternParts: RoutePatternParts
  readonly data: data
  readonly insertion: number
  readonly protocolRank: 0 | 1
  readonly portRank: 0 | 1
  readonly searchKeyValue: number
  readonly searchKey: number
  readonly allCaptureNames: ReadonlyArray<string>
  // For dynamic-hostname trie entries, param names in right-to-left label order
  readonly hostnameParamNames: ReadonlyArray<string>
  readonly hostnameWildcardName: string | null
  readonly hostnameProgram: PartProgram | null
  readonly pathnameProgram: PartProgram | null
}

type PathLeaf<data> = {
  readonly entry: Entry<data>
  readonly paramNames: ReadonlyArray<string>
  readonly wildcardName: string | null
}

interface StaticChildNode<node> {
  staticKey: string | null
  staticChild: node | null
  static: Map<string, node> | null
}

interface PathTrieNode<data> extends StaticChildNode<PathTrieNode<data>> {
  param: PathTrieNode<data> | null
  trailingWildcards: Array<PathLeaf<data>> | null
  complex: Array<Entry<data>> | null
  entries: Array<PathLeaf<data>> | null
}

const FLAG_COMPLEX = 1
const FLAG_MIXED_ORIGIN = 2

type PathTrie<data> = {
  staticMap: Map<string, Array<Entry<data>>> | null
  root: PathTrieNode<data> | null
  flags: number
  firstProtocolRank: -1 | 0 | 1
  firstPortRank: -1 | 0 | 1
}

interface HostTrieNode<data> extends StaticChildNode<HostTrieNode<data>> {
  param: HostTrieNode<data> | null
  leadingWildcards: PathTrie<data> | null
  pathTrie: PathTrie<data> | null
}

type DecodedSegment = {
  readonly decoded: string
  readonly decodedStart: number
  readonly hasStructuralDot: boolean
  readonly hasNonStructuralSep: boolean
  readonly encBegin: number
  readonly encEnd: number
}

type DecodedPathname = {
  readonly segments: ReadonlyArray<DecodedSegment>
  readonly fullDecoded: string
  readonly totalEncLen: number
  readonly anyNonStructuralSep: boolean
}

type CandidateMatch<data> = {
  readonly entry: Entry<data>
  readonly hostnameMeta: ReadonlyArray<MatchParamMeta>
  readonly pathnameMeta: ReadonlyArray<MatchParamMeta>
}

type MatchContext = {
  readonly url: URL
  readonly proto: 'http:' | 'https:'
  readonly rawPath: string
  readonly decodedPath: DecodedPathname | null
  readonly budget: MatchWorkBudget
  readonly ignoreCase: boolean
  rawPathNoSlash: string | null
  lowerHostname: string | null
  canonicalHost: string | null | undefined
  canonicalPath: string | null | undefined
}

type PathSegmentSpec =
  | { readonly kind: 'static'; readonly text: string }
  | { readonly kind: 'param'; readonly name: string }

type PathClassification =
  | { readonly kind: 'static'; readonly key: string }
  | {
      readonly kind: 'trie'
      readonly segments: ReadonlyArray<PathSegmentSpec>
      readonly terminalIndices: ReadonlyArray<number>
      readonly trailingWildcard: string | null
    }
  | { readonly kind: 'complex'; readonly leadingPrefix: ReadonlyArray<PathSegmentSpec> }

type HostClassification =
  | { readonly kind: 'none' }
  | { readonly kind: 'static'; readonly host: string }
  | {
      readonly kind: 'trie'
      readonly labels: ReadonlyArray<PathSegmentSpec>
      readonly leadingWildcard: string | null
    }
  | { readonly kind: 'complex' }

// Reusable capture stacks for synchronous, non-reentrant trie traversal
const capBegin: Array<number> = []
const capEnd: Array<number> = []
const hostCapBegin: Array<number> = []
const hostCapEnd: Array<number> = []

export class Trie<data = unknown> {
  readonly ignoreCase: boolean
  readonly _limits: MatcherLimits
  readonly _budget: MatchWorkBudget
  _insertion = 0
  _size = 0

  _pathnameOnlyTrie: PathTrie<data> = createPathTrie<data>()
  _hasOriginPatterns = false
  _staticHostTries: Map<string, PathTrie<data>> | null = null
  _dynamicHostRoot: HostTrieNode<data> | null = null
  _complexHostEntries: Array<Entry<data>> | null = null

  constructor(options?: { ignoreCase?: boolean; limits?: Partial<MatcherLimits> }) {
    this.ignoreCase = options?.ignoreCase ?? false
    this._limits = resolveMatcherLimits(options?.limits)
    this._budget = { maximum: this._limits.maxMatchWork, actual: 0 }
  }

  insert(pattern: string | RoutePattern, data: data): void {
    let rawSize = -1
    let canonicalSize = -1
    if (typeof pattern === 'string') {
      rawSize = utf8Size(pattern)
      checkMatcherLimit('maxPatternSize', this._limits.maxPatternSize, rawSize)
      checkMatcherLimit('maxMatcherSize', this._limits.maxMatcherSize, this._size + rawSize)
      if (
        pattern.indexOf('?') === -1 &&
        pattern.indexOf('://') === -1 &&
        pattern.indexOf('\\') === -1
      ) {
        canonicalSize = rawSize + (pattern.charCodeAt(0) === 47 ? 0 : 1)
      }
      pattern = parsePattern(pattern)
    }

    let parts = pattern._parts
    if (canonicalSize === -1) {
      canonicalSize = utf8Size(serializePattern(parts))
    }
    if (canonicalSize !== rawSize) {
      checkMatcherLimit('maxPatternSize', this._limits.maxPatternSize, canonicalSize)
      checkMatcherLimit('maxMatcherSize', this._limits.maxMatcherSize, this._size + canonicalSize)
    }

    let hostClass = classifyHostname(parts.hostname)
    let pathClass = classifyPathname(parts.pathname, this.ignoreCase)

    let protocolRank: 0 | 1 = parts.protocol === 'http' || parts.protocol === 'https' ? 1 : 0
    let portRank: 0 | 1 = parts.port !== null ? 1 : 0

    let searchKeyValue = 0
    let searchKey = 0
    for (let constraint of parts.search.values()) {
      if (constraint.size === 0) searchKey += 1
      else searchKeyValue += constraint.size
    }

    let hostnameParamNames: ReadonlyArray<string> = emptyStrings
    let hostnameWildcardName: string | null = null
    let hostnameProgram: PartProgram | null = null
    if (hostClass.kind === 'trie') {
      let names = hostClass.labels.filter((l) => l.kind === 'param').map((l) => l.name)
      hostnameParamNames = names.length > 0 ? names : emptyStrings
      hostnameWildcardName = hostClass.leadingWildcard
    } else if (hostClass.kind === 'complex') {
      hostnameProgram = compilePart(parts.hostname!, { ignoreCase: true })
    }

    let pathnameProgram: PartProgram | null =
      pathClass.kind === 'complex' || hostClass.kind === 'complex'
        ? compilePart(parts.pathname, { ignoreCase: this.ignoreCase })
        : null

    let allCaptureNames =
      hostClass.kind === 'none' && pathClass.kind === 'static'
        ? emptyStrings
        : collectAllCaptureNames(parts)

    let entry: Entry<data> = {
      pattern,
      patternParts: parts,
      data,
      insertion: this._insertion++,
      protocolRank,
      portRank,
      searchKeyValue,
      searchKey,
      allCaptureNames,
      hostnameParamNames,
      hostnameWildcardName,
      hostnameProgram,
      pathnameProgram,
    }

    if (hostClass.kind === 'none') {
      insertIntoPathTrie(this._pathnameOnlyTrie, pathClass, entry)
    } else {
      this._hasOriginPatterns = true
      if (hostClass.kind === 'static') {
        this._staticHostTries ??= new Map()
        let pathTrie = this._staticHostTries.get(hostClass.host)
        if (pathTrie === undefined) {
          pathTrie = createPathTrie<data>()
          this._staticHostTries.set(hostClass.host, pathTrie)
        }
        insertIntoPathTrie(pathTrie, pathClass, entry)
      } else if (hostClass.kind === 'trie') {
        let node = (this._dynamicHostRoot ??= createHostTrieNode<data>())
        for (let label of hostClass.labels) {
          node =
            label.kind === 'static'
              ? getOrCreateStaticChild(node, label.text, createHostTrieNode)
              : (node.param ??= createHostTrieNode<data>())
        }
        let targetTrie =
          hostClass.leadingWildcard !== null
            ? (node.leadingWildcards ??= createPathTrie<data>())
            : (node.pathTrie ??= createPathTrie<data>())
        insertIntoPathTrie(targetTrie, pathClass, entry)
      } else {
        ;(this._complexHostEntries ??= []).push(entry)
      }
    }

    this._size += canonicalSize
  }

  matchBest(url: URL): Match<string, data> | null {
    let ctx = prepareMatch(this, url)
    if (ctx === null) return null

    if (!this._hasOriginPatterns) {
      let pathTrie = this._pathnameOnlyTrie
      if (ctx.decodedPath === null && pathTrie.flags === 0) {
        if (pathTrie.staticMap !== null) {
          let winner = findFirstMatchingEntry(pathTrie.staticMap.get(ctx.rawPath), ctx)
          if (winner !== null) {
            return buildMatch(url, winner, wildcardHostMeta(url.hostname), emptyMeta)
          }
        }
        if (pathTrie.root !== null) {
          return matchRawOriginlessFast(pathTrie.root, ctx.rawPath, 1, 0, ctx)
        }
        return null
      }

      let best = searchPathTrieBest(pathTrie, ctx, emptyMeta, null, null)
      return best === null
        ? null
        : buildMatch(url, best.entry, wildcardHostMeta(url.hostname), best.pathnameMeta)
    }

    let pathOnly = this._pathnameOnlyTrie
    let best: CandidateMatch<data> | null = null
    visitOriginTries(
      this,
      ctx,
      (pathTrie, hostMeta, filter) => {
        best = searchPathTrieBest(pathTrie, ctx, hostMeta, best, filter)
      },
      (entry, hMeta, pMeta) => {
        best = pickBetterCandidate(best, { entry, hostnameMeta: hMeta, pathnameMeta: pMeta }, ctx)
      },
      () =>
        best !== null &&
        best.hostnameMeta.length === 0 &&
        (pathOnly.flags & FLAG_MIXED_ORIGIN) === 0 &&
        pathOnly.firstProtocolRank <= best.entry.protocolRank &&
        pathOnly.firstPortRank <= best.entry.portRank,
    )

    let winner = best as CandidateMatch<data> | null
    return winner === null
      ? null
      : buildMatch(url, winner.entry, winner.hostnameMeta, winner.pathnameMeta)
  }
}

export function searchTrieAll<data>(trie: Trie<data>, url: URL): Array<Match<string, data>> {
  let ctx = prepareMatch(trie, url)
  if (ctx === null) return []

  let matches: Array<Match<string, data>> = []
  let insertions: Array<number> = []
  let leafBatchCount = 0
  let singleBatchAlreadySorted = true

  let onLeafBatch = (sorted: boolean) => {
    leafBatchCount += 1
    if (!sorted || leafBatchCount > 1) singleBatchAlreadySorted = false
  }

  let emitPathTrie = (
    pathTrie: PathTrie<data>,
    hostMeta: ReadonlyArray<MatchParamMeta>,
    filter: ((entry: Entry<data>) => ReadonlyArray<MatchParamMeta>) | null,
  ) => {
    searchPathTrieAll(pathTrie, ctx, hostMeta, matches, insertions, onLeafBatch, filter)
  }

  if (!trie._hasOriginPatterns) {
    emitPathTrie(trie._pathnameOnlyTrie, wildcardHostMeta(url.hostname), null)
  } else {
    visitOriginTries(
      trie,
      ctx,
      emitPathTrie,
      (entry, hMeta, pMeta) => {
        matches.push(buildMatch(url, entry, hMeta, pMeta))
        insertions.push(entry.insertion)
        onLeafBatch(false)
      },
      () => false,
    )
  }

  if (matches.length <= 1 || singleBatchAlreadySorted) return matches

  let order = matches.map((_, i) => i)
  order.sort((a, b) => compare(matches[b], matches[a]) || insertions[a] - insertions[b])
  return order.map((i) => matches[i])
}

function prepareMatch<data>(trie: Trie<data>, url: URL): MatchContext | null {
  let proto = url.protocol
  if (proto !== 'https:' && proto !== 'http:') return null
  if (trie._insertion === 0) return null

  let budget = trie._budget
  budget.actual = 0

  let rawPathname = url.pathname
  consumeMatchWork(budget, rawPathname.length - 1)

  let decodedPath: DecodedPathname | null = null
  let rawPath: string
  if (rawPathname.indexOf('%') !== -1) {
    decodedPath = decodeUrlPathname(rawPathname, trie.ignoreCase, budget)
    if (decodedPath === null) return null
    rawPath = '/' + decodedPath.fullDecoded
  } else {
    rawPath = trie.ignoreCase ? rawPathname.toLowerCase() : rawPathname
  }

  return {
    url,
    proto,
    rawPath,
    decodedPath,
    budget,
    ignoreCase: trie.ignoreCase,
    rawPathNoSlash: null,
    lowerHostname: null,
    canonicalHost: undefined,
    canonicalPath: undefined,
  }
}

function visitOriginTries<data>(
  trie: Trie<data>,
  ctx: MatchContext,
  visitPathTrie: (
    pathTrie: PathTrie<data>,
    hostMeta: ReadonlyArray<MatchParamMeta>,
    filter: ((entry: Entry<data>) => ReadonlyArray<MatchParamMeta>) | null,
  ) => void,
  visitComplexHost: (
    entry: Entry<data>,
    hMeta: ReadonlyArray<MatchParamMeta>,
    pMeta: ReadonlyArray<MatchParamMeta>,
  ) => void,
  skipPathnameOnly: () => boolean,
): void {
  let rawHostname = ctx.url.hostname
  consumeMatchWork(ctx.budget, rawHostname.length)
  let decodedHostname = decodeHostname(rawHostname)
  ctx.lowerHostname = decodedHostname.toLowerCase()

  if (trie._staticHostTries !== null) {
    let staticHostTrie = trie._staticHostTries.get(ctx.lowerHostname)
    if (staticHostTrie !== undefined) visitPathTrie(staticHostTrie, emptyMeta, null)
  }

  if (trie._dynamicHostRoot !== null) {
    walkDynamicHostTrie(trie._dynamicHostRoot, ctx, (pathTrie, filter) => {
      visitPathTrie(pathTrie, emptyMeta, filter)
    })
  }

  if (trie._complexHostEntries !== null) {
    for (let i = 0; i < trie._complexHostEntries.length; i++) {
      let entry = trie._complexHostEntries[i]
      if (!entryMatchesUrl(entry, ctx)) continue
      let hMeta = matchComplexHostname(entry, ctx)
      if (hMeta === null) continue
      let pMeta = matchComplexPathname(entry, ctx)
      if (pMeta === null) continue
      visitComplexHost(entry, hMeta, pMeta)
    }
  }

  if (!skipPathnameOnly()) {
    visitPathTrie(
      trie._pathnameOnlyTrie,
      [{ type: '*', name: '*', value: decodedHostname, begin: 0, end: decodedHostname.length }],
      null,
    )
  }
}

// ============================================================================
// Pattern Classification & Insertion
// ============================================================================

function parseSegmentSpec(
  tokens: ReadonlyArray<PartPattern['tokens'][number]>,
  start: number,
  len: number,
  partKind: PartPattern['type'],
  ignoreCase: boolean,
): PathSegmentSpec | null {
  if (len === 0) return { kind: 'static', text: '' }
  if (len !== 1) return null
  let tok = tokens[start]
  if (tok.type === 'text') {
    let text = canonicalizeSimpleSegmentText(tok.text, partKind, ignoreCase)
    return text === null ? null : { kind: 'static', text }
  }
  return tok.type === ':' ? { kind: 'param', name: tok.name } : null
}

function classifyHostname(part: PartPattern | null): HostClassification {
  if (part === null) return { kind: 'none' }

  let tokens = part.tokens
  if (tokens.length === 0) return { kind: 'static', host: '' }
  if (part.optionals.size > 0) return { kind: 'complex' }

  let labels: Array<PathSegmentSpec> = []
  let leadingWildcard: string | null = null
  let hasDynamic = false
  let i = 0

  while (true) {
    let segStart = i
    while (i < tokens.length && tokens[i].type !== 'separator') i += 1
    let segLen = i - segStart

    if (segLen === 1 && tokens[segStart].type === '*') {
      if (labels.length !== 0 || leadingWildcard !== null) return { kind: 'complex' }
      leadingWildcard = (tokens[segStart] as { type: '*'; name: string }).name
      hasDynamic = true
    } else {
      let spec = parseSegmentSpec(tokens, segStart, segLen, 'hostname', true)
      if (spec === null) return { kind: 'complex' }
      if (spec.kind === 'param') hasDynamic = true
      labels.push(spec)
    }

    if (i >= tokens.length) break
    i += 1
  }

  if (!hasDynamic) {
    return { kind: 'static', host: labels.map((l) => (l as { text: string }).text).join('.') }
  }

  labels.reverse()
  return { kind: 'trie', labels, leadingWildcard }
}

function classifyPathname(part: PartPattern, ignoreCase: boolean): PathClassification {
  let tokens = part.tokens
  if (tokens.length === 0) return { kind: 'static', key: '/' }

  if (part.optionals.size === 0) {
    let key = '/'
    let isStatic = true
    for (let i = 0; i < tokens.length; i++) {
      let tok = tokens[i]
      if (tok.type === 'separator') key += '/'
      else if (tok.type === 'text') {
        let text = canonicalizeSimpleSegmentText(tok.text, 'pathname', ignoreCase)
        if (text === null) return { kind: 'complex', leadingPrefix: [] }
        key += text
      } else {
        isStatic = false
        break
      }
    }
    if (isStatic) return { kind: 'static', key }
  }

  let segments: Array<PathSegmentSpec> = []
  let terminalIndices: Array<number> = []
  let trailingWildcard: string | null = null
  let expectedCloseIdx = tokens.length - 1
  let i = 0
  let canBeTrie = true

  while (true) {
    if (i < tokens.length && tokens[i].type === '*') {
      if (i === expectedCloseIdx) {
        trailingWildcard = (tokens[i] as { type: '*'; name: string }).name
        break
      }
      canBeTrie = false
      break
    }

    let segStart = i
    while (i <= expectedCloseIdx && tokens[i].type !== 'separator' && tokens[i].type !== '(') {
      i += 1
    }
    let spec = parseSegmentSpec(tokens, segStart, i - segStart, 'pathname', ignoreCase)
    if (spec === null) {
      canBeTrie = false
      break
    }
    segments.push(spec)

    if (i > expectedCloseIdx) {
      terminalIndices.push(segments.length)
      break
    }

    if (tokens[i].type === 'separator') {
      i += 1
      continue
    }

    if (
      tokens[i].type === '(' &&
      part.optionals.get(i) === expectedCloseIdx &&
      i + 1 <= expectedCloseIdx &&
      tokens[i + 1].type === 'separator'
    ) {
      terminalIndices.push(segments.length)
      expectedCloseIdx -= 1
      i += 2
      continue
    }

    canBeTrie = false
    break
  }

  if (canBeTrie) {
    return { kind: 'trie', segments, terminalIndices, trailingWildcard }
  }

  // Extract leading required segments separated by '/' before any optional or complex segment
  let leadingPrefix: Array<PathSegmentSpec> = []
  let p = 0
  while (p < tokens.length) {
    let segStart = p
    while (p < tokens.length && tokens[p].type !== 'separator' && tokens[p].type !== '(') p += 1
    if (p >= tokens.length || tokens[p].type !== 'separator') break
    let seg = parseSegmentSpec(tokens, segStart, p - segStart, 'pathname', ignoreCase)
    if (seg === null) break
    leadingPrefix.push(seg)
    p += 1
  }

  return { kind: 'complex', leadingPrefix }
}

function addStaticEntry<data>(pathTrie: PathTrie<data>, key: string, entry: Entry<data>): void {
  pathTrie.staticMap ??= new Map()
  let list = pathTrie.staticMap.get(key)
  if (list === undefined) pathTrie.staticMap.set(key, [entry])
  else insertSorted(list, entry, (e) => e)
}

function insertIntoPathTrie<data>(
  pathTrie: PathTrie<data>,
  pathClass: PathClassification,
  entry: Entry<data>,
): void {
  if (pathTrie.firstProtocolRank === -1) {
    pathTrie.firstProtocolRank = entry.protocolRank
    pathTrie.firstPortRank = entry.portRank
  } else if (
    pathTrie.firstProtocolRank !== entry.protocolRank ||
    pathTrie.firstPortRank !== entry.portRank
  ) {
    pathTrie.flags |= FLAG_MIXED_ORIGIN
  }

  if (pathClass.kind === 'static') {
    addStaticEntry(pathTrie, pathClass.key, entry)
    return
  }

  let root = (pathTrie.root ??= createPathTrieNode<data>())

  if (pathClass.kind === 'trie') {
    let node = root
    let paramNames: Array<string> = []
    let staticPrefixSoFar = ''
    let allStaticSoFar = true
    let termPos = 0

    for (let s = 0; s < pathClass.segments.length; s++) {
      let seg = pathClass.segments[s]
      if (seg.kind === 'static') {
        if (allStaticSoFar) staticPrefixSoFar += '/' + seg.text
        node = getOrCreateStaticChild(node, seg.text, createPathTrieNode)
      } else {
        allStaticSoFar = false
        paramNames.push(seg.name)
        node = node.param ??= createPathTrieNode<data>()
      }

      if (
        termPos < pathClass.terminalIndices.length &&
        pathClass.terminalIndices[termPos] === s + 1
      ) {
        termPos += 1
        if (allStaticSoFar) {
          addStaticEntry(pathTrie, staticPrefixSoFar, entry)
        } else {
          let leaf: PathLeaf<data> = {
            entry,
            paramNames: paramNames.length > 0 ? paramNames.slice() : emptyStrings,
            wildcardName: null,
          }
          if (node.entries === null) node.entries = [leaf]
          else insertSorted(node.entries, leaf, (l) => l.entry)
        }
      }
    }

    if (pathClass.trailingWildcard !== null) {
      let leaf: PathLeaf<data> = {
        entry,
        paramNames: paramNames.length > 0 ? paramNames.slice() : emptyStrings,
        wildcardName: pathClass.trailingWildcard,
      }
      if (node.trailingWildcards === null) node.trailingWildcards = [leaf]
      else insertSorted(node.trailingWildcards, leaf, (l) => l.entry)
    }
    return
  }

  pathTrie.flags |= FLAG_COMPLEX
  let node = root
  for (let seg of pathClass.leadingPrefix) {
    node =
      seg.kind === 'static'
        ? getOrCreateStaticChild(node, seg.text, createPathTrieNode)
        : (node.param ??= createPathTrieNode<data>())
  }
  ;(node.complex ??= []).push(entry)
}

function insertSorted<item, data>(
  list: Array<item>,
  item: item,
  getEntry: (item: item) => Entry<data>,
): void {
  let entry = getEntry(item)
  let idx = list.length
  while (idx > 0 && compareStaticEntryPriority(getEntry(list[idx - 1]), entry) > 0) idx -= 1
  if (idx === list.length) list.push(item)
  else list.splice(idx, 0, item)
}

function compareStaticEntryPriority<data>(a: Entry<data>, b: Entry<data>): number {
  return (
    b.protocolRank - a.protocolRank ||
    b.portRank - a.portRank ||
    b.searchKeyValue - a.searchKeyValue ||
    b.searchKey - a.searchKey ||
    a.insertion - b.insertion
  )
}

// ============================================================================
// Entry & Complex Part Matching Helpers
// ============================================================================

function entryMatchesUrl<data>(entry: Entry<data>, ctx: MatchContext): boolean {
  consumeMatchWork(ctx.budget, 1)
  if (!matchesProtocolAndPort(entry.patternParts, ctx.proto, ctx.url.port)) return false
  if (
    entry.patternParts.search.size > 0 &&
    !matchSearch(ctx.url, entry.patternParts.search, ctx.budget)
  ) {
    return false
  }
  return true
}

function findFirstMatchingEntry<data>(
  entries: ReadonlyArray<Entry<data>> | undefined,
  ctx: MatchContext,
): Entry<data> | null {
  if (entries === undefined) return null
  for (let i = 0; i < entries.length; i++) {
    if (entryMatchesUrl(entries[i], ctx)) return entries[i]
  }
  return null
}

function matchComplexHostname<data>(
  entry: Entry<data>,
  ctx: MatchContext,
): ReadonlyArray<MatchParamMeta> | null {
  if (ctx.canonicalHost === undefined) {
    consumeMatchWork(ctx.budget, ctx.lowerHostname!.length)
    ctx.canonicalHost = canonicalizePart(ctx.lowerHostname!, 'hostname', true, true, false)
  }
  return ctx.canonicalHost === null
    ? null
    : matchPart(entry.hostnameProgram!, ctx.canonicalHost, ctx.budget)
}

function matchComplexPathname<data>(
  entry: Entry<data>,
  ctx: MatchContext,
): ReadonlyArray<MatchParamMeta> | null {
  if (ctx.canonicalPath === undefined) {
    if (ctx.decodedPath === null) {
      ctx.canonicalPath = ctx.rawPathNoSlash ??= ctx.rawPath.slice(1)
    } else {
      let raw = ctx.url.pathname.slice(1)
      consumeMatchWork(ctx.budget, raw.length)
      ctx.canonicalPath = canonicalizePart(raw, 'pathname', ctx.ignoreCase, true, false)
    }
  }
  return ctx.canonicalPath === null
    ? null
    : matchPart(entry.pathnameProgram!, ctx.canonicalPath, ctx.budget)
}

// ============================================================================
// Direct Fast Path (`matchBest()` on unencoded, non-complex origin-less tries)
// ============================================================================

function matchRawOriginlessFast<data>(
  node: PathTrieNode<data>,
  rawPath: string,
  pos: number,
  capDepth: number,
  ctx: MatchContext,
): Match<string, data> | null {
  let len = rawPath.length
  while (true) {
    consumeMatchWork(ctx.budget, 1)
    let slash = rawPath.indexOf('/', pos)
    let segEnd = slash === -1 ? len : slash
    let isLastSeg = slash === -1
    let segLen = segEnd - pos

    let staticChild = lookupStaticRaw(node, rawPath, pos, segEnd, segLen)
    if (staticChild !== undefined) {
      if (node.param === null && node.trailingWildcards === null) {
        if (isLastSeg) return matchFastLeaf(staticChild.entries, capDepth, -1, ctx)
        node = staticChild
        pos = slash + 1
        continue
      }
      let match = isLastSeg
        ? matchFastLeaf(staticChild.entries, capDepth, -1, ctx)
        : matchRawOriginlessFast(staticChild, rawPath, slash + 1, capDepth, ctx)
      if (match !== null) return match
    }

    if (node.param !== null && segLen > 0 && scanParamEncodedLength(rawPath, pos, segEnd) !== -1) {
      capBegin[capDepth] = pos
      capEnd[capDepth] = segEnd
      if (node.trailingWildcards === null) {
        if (isLastSeg) return matchFastLeaf(node.param.entries, capDepth + 1, -1, ctx)
        node = node.param
        pos = slash + 1
        capDepth += 1
        continue
      }
      let match = isLastSeg
        ? matchFastLeaf(node.param.entries, capDepth + 1, -1, ctx)
        : matchRawOriginlessFast(node.param, rawPath, slash + 1, capDepth + 1, ctx)
      if (match !== null) return match
    }

    if (node.trailingWildcards !== null) {
      return matchFastLeaf(node.trailingWildcards, capDepth, pos, ctx)
    }

    return null
  }
}

function matchFastLeaf<data>(
  leaves: ReadonlyArray<PathLeaf<data>> | null,
  capDepth: number,
  wildcardStart: number,
  ctx: MatchContext,
): Match<string, data> | null {
  if (leaves === null) return null
  for (let i = 0; i < leaves.length; i++) {
    let leaf = leaves[i]
    if (!entryMatchesUrl(leaf.entry, ctx)) continue
    let pMeta = buildLeafMeta(leaf, capDepth, wildcardStart, ctx)
    return buildMatch(ctx.url, leaf.entry, wildcardHostMeta(ctx.url.hostname), pMeta)
  }
  return null
}

// ============================================================================
// General PathTrie Search (`matchBest()` and `searchAll()`)
// ============================================================================

function walkPathTrie<data>(
  root: PathTrieNode<data>,
  ctx: MatchContext,
  allowEarlyExit: boolean,
  visitLeaves: (
    leaves: ReadonlyArray<PathLeaf<data>> | null,
    capDepth: number,
    wildcardPosOrSeg: number,
  ) => boolean,
  visitComplex: (entries: ReadonlyArray<Entry<data>> | null) => boolean,
): void {
  let segs = ctx.decodedPath?.segments
  let rawPath = ctx.rawPath
  let rawLen = rawPath.length

  let walk = (node: PathTrieNode<data>, posOrIdx: number, capDepth: number): boolean => {
    consumeMatchWork(ctx.budget, 1)
    let found = visitComplex(node.complex)

    let isLastSeg: boolean
    let nextPosOrIdx: number
    let canParam: boolean
    let segBegin: number
    let segEnd: number
    let staticChild: PathTrieNode<data> | undefined

    if (segs === undefined) {
      let slash = rawPath.indexOf('/', posOrIdx)
      segEnd = slash === -1 ? rawLen : slash
      let segLen = segEnd - posOrIdx
      isLastSeg = slash === -1
      nextPosOrIdx = slash + 1
      canParam = segLen > 0 && node.param !== null && !hasDotInRange(rawPath, posOrIdx, segEnd)
      segBegin = posOrIdx
      staticChild = lookupStaticRaw(node, rawPath, posOrIdx, segEnd, segLen)
    } else {
      let seg = segs[posOrIdx]
      isLastSeg = posOrIdx + 1 === segs.length
      nextPosOrIdx = posOrIdx + 1
      canParam = seg.decoded.length > 0 && !seg.hasStructuralDot && node.param !== null
      segBegin = posOrIdx
      segEnd = posOrIdx
      staticChild = seg.hasNonStructuralSep ? undefined : lookupStaticKey(node, seg.decoded)
    }

    if (staticChild !== undefined) {
      let hit = isLastSeg
        ? visitLeaves(staticChild.entries, capDepth, -1) || visitComplex(staticChild.complex)
        : walk(staticChild, nextPosOrIdx, capDepth)
      if (hit) {
        found = true
        if (allowEarlyExit) return true
      }
    }

    if (canParam) {
      capBegin[capDepth] = segBegin
      capEnd[capDepth] = segEnd
      let paramNode = node.param!
      let hit = isLastSeg
        ? visitLeaves(paramNode.entries, capDepth + 1, -1) || visitComplex(paramNode.complex)
        : walk(paramNode, nextPosOrIdx, capDepth + 1)
      if (hit) {
        found = true
        if (allowEarlyExit) return true
      }
    }

    if (node.trailingWildcards !== null) {
      if (visitLeaves(node.trailingWildcards, capDepth, posOrIdx)) found = true
    }

    return found
  }

  walk(root, segs === undefined ? 1 : 0, 0)
}

function searchPathTrieBest<data>(
  pathTrie: PathTrie<data>,
  ctx: MatchContext,
  hostnameMeta: ReadonlyArray<MatchParamMeta>,
  best: CandidateMatch<data> | null,
  hostEntryFilter: ((entry: Entry<data>) => ReadonlyArray<MatchParamMeta>) | null,
): CandidateMatch<data> | null {
  let canUseStaticMap = ctx.decodedPath === null || !ctx.decodedPath.anyNonStructuralSep

  if (canUseStaticMap && pathTrie.staticMap !== null) {
    let winner = findFirstMatchingEntry(pathTrie.staticMap.get(ctx.rawPath), ctx)
    if (winner !== null) {
      let hMeta = hostEntryFilter !== null ? hostEntryFilter(winner) : hostnameMeta
      best = pickBetterCandidate(
        best,
        { entry: winner, hostnameMeta: hMeta, pathnameMeta: emptyMeta },
        ctx,
      )
      if (best.pathnameMeta.length === 0 && pathTrie.flags === 0) return best
    }
  }

  if (pathTrie.root === null) return best

  let allowEarlyExit = pathTrie.flags === 0 && hostEntryFilter === null

  walkPathTrie(
    pathTrie.root,
    ctx,
    allowEarlyExit,
    (leaves, capDepth, wildcardPosOrSeg) => {
      if (leaves === null) return false
      let prevBest = best
      for (let i = 0; i < leaves.length; i++) {
        let leaf = leaves[i]
        let entry = leaf.entry
        if (!entryMatchesUrl(entry, ctx)) continue
        let hMeta = hostEntryFilter !== null ? hostEntryFilter(entry) : hostnameMeta
        let pMeta = buildLeafMeta(leaf, capDepth, wildcardPosOrSeg, ctx)
        best = pickBetterCandidate(best, { entry, hostnameMeta: hMeta, pathnameMeta: pMeta }, ctx)
        if (hostEntryFilter === null) break
      }
      return best !== prevBest
    },
    (entries) => {
      if (entries === null) return false
      let prevBest = best
      for (let i = 0; i < entries.length; i++) {
        let entry = entries[i]
        if (!entryMatchesUrl(entry, ctx)) continue
        let pathnameMeta = matchComplexPathname(entry, ctx)
        if (pathnameMeta === null) continue
        let hMeta = hostEntryFilter !== null ? hostEntryFilter(entry) : hostnameMeta
        best = pickBetterCandidate(best, { entry, hostnameMeta: hMeta, pathnameMeta }, ctx)
      }
      return best !== prevBest
    },
  )

  return best
}

function searchPathTrieAll<data>(
  pathTrie: PathTrie<data>,
  ctx: MatchContext,
  hostnameMeta: ReadonlyArray<MatchParamMeta>,
  matches: Array<Match<string, data>>,
  insertions: Array<number>,
  onLeafBatch: (sorted: boolean) => void,
  hostEntryFilter: ((entry: Entry<data>) => ReadonlyArray<MatchParamMeta>) | null,
): void {
  let canUseStaticMap = ctx.decodedPath === null || !ctx.decodedPath.anyNonStructuralSep

  if (canUseStaticMap && pathTrie.staticMap !== null) {
    let entries = pathTrie.staticMap.get(ctx.rawPath)
    if (entries !== undefined) {
      let emitted = 0
      for (let i = 0; i < entries.length; i++) {
        let entry = entries[i]
        if (!entryMatchesUrl(entry, ctx)) continue
        let hMeta = hostEntryFilter !== null ? hostEntryFilter(entry) : hostnameMeta
        matches.push(buildMatch(ctx.url, entry, hMeta, emptyMeta))
        insertions.push(entry.insertion)
        emitted += 1
      }
      if (emitted > 0) onLeafBatch(hostEntryFilter === null)
    }
  }

  if (pathTrie.root === null) return

  walkPathTrie(
    pathTrie.root,
    ctx,
    false,
    (leaves, capDepth, wildcardPosOrSeg) => {
      if (leaves === null) return false
      let emitted = 0
      for (let i = 0; i < leaves.length; i++) {
        let leaf = leaves[i]
        let entry = leaf.entry
        if (!entryMatchesUrl(entry, ctx)) continue
        let hMeta = hostEntryFilter !== null ? hostEntryFilter(entry) : hostnameMeta
        let pMeta = buildLeafMeta(leaf, capDepth, wildcardPosOrSeg, ctx)
        matches.push(buildMatch(ctx.url, entry, hMeta, pMeta))
        insertions.push(entry.insertion)
        emitted += 1
      }
      if (emitted > 0) onLeafBatch(hostEntryFilter === null)
      return false
    },
    (entries) => {
      if (entries === null) return false
      for (let i = 0; i < entries.length; i++) {
        let entry = entries[i]
        if (!entryMatchesUrl(entry, ctx)) continue
        let pMeta = matchComplexPathname(entry, ctx)
        if (pMeta === null) continue
        let hMeta = hostEntryFilter !== null ? hostEntryFilter(entry) : hostnameMeta
        matches.push(buildMatch(ctx.url, entry, hMeta, pMeta))
        insertions.push(entry.insertion)
        onLeafBatch(false)
      }
      return false
    },
  )
}

// ============================================================================
// Dynamic Hostname Walker
// ============================================================================

function walkDynamicHostTrie<data>(
  root: HostTrieNode<data>,
  ctx: MatchContext,
  visit: (
    pathTrie: PathTrie<data>,
    filter: (entry: Entry<data>) => ReadonlyArray<MatchParamMeta>,
  ) => void,
): void {
  let lowerHostname = ctx.lowerHostname!

  let walk = (node: HostTrieNode<data>, segEnd: number, depth: number) => {
    consumeMatchWork(ctx.budget, 1)

    if (node.leadingWildcards !== null) {
      visit(node.leadingWildcards, (entry) =>
        buildHostMetaFromCaptures(
          lowerHostname,
          entry.hostnameParamNames,
          depth,
          entry.hostnameWildcardName,
          segEnd,
        ),
      )
    }

    let dot = segEnd === 0 ? -1 : lowerHostname.lastIndexOf('.', segEnd - 1)
    let segBegin = dot + 1
    let isLeftmost = dot === -1

    let staticChild = lookupStaticRaw(node, lowerHostname, segBegin, segEnd, segEnd - segBegin)
    if (staticChild !== undefined) {
      if (isLeftmost) {
        if (staticChild.pathTrie !== null) {
          visit(staticChild.pathTrie, (entry) =>
            buildHostMetaFromCaptures(lowerHostname, entry.hostnameParamNames, depth, null, -1),
          )
        }
      } else {
        walk(staticChild, dot, depth)
      }
    }

    if (node.param !== null && segEnd > segBegin) {
      hostCapBegin[depth] = segBegin
      hostCapEnd[depth] = segEnd
      if (isLeftmost) {
        if (node.param.pathTrie !== null) {
          visit(node.param.pathTrie, (entry) =>
            buildHostMetaFromCaptures(lowerHostname, entry.hostnameParamNames, depth + 1, null, -1),
          )
        }
      } else {
        walk(node.param, dot, depth + 1)
      }
    }
  }

  walk(root, lowerHostname.length, 0)
}

// ============================================================================
// Candidate Comparison & Match Materialization
// ============================================================================

function pickBetterCandidate<data>(
  best: CandidateMatch<data> | null,
  candidate: CandidateMatch<data>,
  ctx: MatchContext,
): CandidateMatch<data> {
  if (best === null) return candidate

  let a = candidate.entry
  let b = best.entry

  if (a.protocolRank !== b.protocolRank) return a.protocolRank > b.protocolRank ? candidate : best
  if (a.portRank !== b.portRank) return a.portRank > b.portRank ? candidate : best

  if (ctx.lowerHostname !== null) {
    let hostCmp = compareHostnameRanges(
      candidate.hostnameMeta,
      best.hostnameMeta,
      ctx.lowerHostname,
    )
    if (hostCmp !== 0) return hostCmp > 0 ? candidate : best
  }

  let pathCmp = comparePathnameRanges(candidate.pathnameMeta, best.pathnameMeta)
  if (pathCmp !== 0) return pathCmp > 0 ? candidate : best

  if (a.searchKeyValue !== b.searchKeyValue) {
    return a.searchKeyValue > b.searchKeyValue ? candidate : best
  }
  if (a.searchKey !== b.searchKey) return a.searchKey > b.searchKey ? candidate : best

  return a.insertion < b.insertion ? candidate : best
}

function wildcardHostMeta(rawHostname: string): ReadonlyArray<MatchParamMeta> {
  let decoded = decodeHostname(rawHostname)
  return [{ type: '*', name: '*', value: decoded, begin: 0, end: decoded.length }]
}

function buildMatch<data>(
  url: URL,
  entry: Entry<data>,
  hostnameMeta: ReadonlyArray<MatchParamMeta>,
  pathnameMeta: ReadonlyArray<MatchParamMeta>,
): Match<string, data> {
  let params: Record<string, string | undefined> = {}
  let names = entry.allCaptureNames
  for (let i = 0; i < names.length; i++) params[names[i]] = undefined
  for (let i = 0; i < hostnameMeta.length; i++) {
    let cap = hostnameMeta[i]
    if (cap.name !== '*') params[cap.name] = cap.value
  }
  for (let i = 0; i < pathnameMeta.length; i++) {
    let cap = pathnameMeta[i]
    if (cap.name !== '*') params[cap.name] = cap.value
  }

  return {
    url,
    pattern: entry.pattern,
    data: entry.data,
    params,
    paramsMeta: { hostname: hostnameMeta, pathname: pathnameMeta },
  }
}

function buildLeafMeta<data>(
  leaf: PathLeaf<data>,
  capDepth: number,
  wildcardPosOrSeg: number,
  ctx: MatchContext,
): ReadonlyArray<MatchParamMeta> {
  let hasWildcard = wildcardPosOrSeg !== -1 && leaf.wildcardName !== null
  if (capDepth === 0 && !hasWildcard) return emptyMeta

  let decodedPath = ctx.decodedPath
  let rawPath = ctx.rawPath
  let paramNames = leaf.paramNames
  let result = new Array<MatchParamMeta>(capDepth + (hasWildcard ? 1 : 0))

  if (decodedPath === null) {
    let cursor = 1
    let encOffset = 0
    for (let i = 0; i < capDepth; i++) {
      let s = capBegin[i]
      let e = capEnd[i]
      encOffset += encodedPathnameLength(rawPath, cursor, s)
      let begin = encOffset
      encOffset += encodedPathnameLength(rawPath, s, e)
      cursor = e
      result[i] = {
        type: ':',
        name: paramNames[i],
        value: rawPath.slice(s, e),
        begin,
        end: encOffset,
      }
    }
    if (hasWildcard) {
      encOffset += encodedPathnameLength(rawPath, cursor, wildcardPosOrSeg)
      let begin = encOffset
      let end = begin + encodedPathnameLength(rawPath, wildcardPosOrSeg, rawPath.length)
      result[capDepth] = {
        type: '*',
        name: leaf.wildcardName!,
        value: rawPath.slice(wildcardPosOrSeg),
        begin,
        end,
      }
    }
  } else {
    let segs = decodedPath.segments
    for (let i = 0; i < capDepth; i++) {
      let seg = segs[capBegin[i]]
      result[i] = {
        type: ':',
        name: paramNames[i],
        value: seg.decoded,
        begin: seg.encBegin,
        end: seg.encEnd,
      }
    }
    if (hasWildcard) {
      let seg = segs[wildcardPosOrSeg]
      result[capDepth] = {
        type: '*',
        name: leaf.wildcardName!,
        value: decodedPath.fullDecoded.slice(seg.decodedStart),
        begin: seg.encBegin,
        end: decodedPath.totalEncLen,
      }
    }
  }

  return result
}

function buildHostMetaFromCaptures(
  lowerHostname: string,
  paramNamesRtl: ReadonlyArray<string>,
  depth: number,
  leadingWildcardName: string | null,
  leadingWildcardEnd: number,
): ReadonlyArray<MatchParamMeta> {
  if (depth === 0 && leadingWildcardName === null) return emptyMeta
  let result: Array<MatchParamMeta> = []
  if (leadingWildcardName !== null) {
    result.push({
      type: '*',
      name: leadingWildcardName,
      value: lowerHostname.slice(0, leadingWildcardEnd),
      begin: 0,
      end: leadingWildcardEnd,
    })
  }
  for (let i = depth - 1; i >= 0; i--) {
    let begin = hostCapBegin[i]
    let end = hostCapEnd[i]
    result.push({
      type: ':',
      name: paramNamesRtl[i],
      value: lowerHostname.slice(begin, end),
      begin,
      end,
    })
  }
  return result
}

// ============================================================================
// URL Decoding & Helpers
// ============================================================================

function decodeUrlPathname(
  rawPathname: string,
  ignoreCase: boolean,
  budget: MatchWorkBudget,
): DecodedPathname | null {
  let segments: Array<DecodedSegment> = []
  let fullDecoded = ''
  let anyNonStructuralSep = false
  let encOffset = 0
  let pos = 1
  let len = rawPathname.length

  while (true) {
    let slash = rawPathname.indexOf('/', pos)
    let segEnd = slash === -1 ? len : slash
    let segBeginOffset = encOffset
    let decodedStart = fullDecoded.length

    let segRaw = rawPathname.slice(pos, segEnd)
    let canon = canonicalizePart(segRaw, 'pathname', ignoreCase, true, false)
    if (canon === null) return null

    let hasNonStructuralSep = canon.indexOf('\x00') !== -1
    if (hasNonStructuralSep) anyNonStructuralSep = true
    let decoded = hasNonStructuralSep ? canon.replaceAll(/\x00(.)/g, '$1') : canon
    encOffset += encodedPathnameLength(canon, 0, canon.length)

    segments.push({
      decoded,
      decodedStart,
      hasStructuralDot: segRaw.indexOf('.') !== -1,
      hasNonStructuralSep,
      encBegin: segBeginOffset,
      encEnd: encOffset,
    })
    fullDecoded += decoded

    if (slash === -1) break
    fullDecoded += '/'
    encOffset += 1
    pos = slash + 1
  }

  consumeMatchWork(budget, segments.length)
  return { segments, fullDecoded, totalEncLen: encOffset, anyNonStructuralSep }
}

function hasDotInRange(str: string, start: number, end: number): boolean {
  for (let i = start; i < end; i++) {
    if (str.charCodeAt(i) === 46) return true
  }
  return false
}

function matchesProtocolAndPort(
  parts: RoutePatternParts,
  proto: 'http:' | 'https:',
  actualPort: string,
): boolean {
  let expectedProto = parts.protocol
  if (expectedProto !== null && expectedProto !== 'http(s)') {
    if (expectedProto === 'https' ? proto !== 'https:' : proto !== 'http:') return false
  }

  let expectedPort = parts.port
  if (expectedPort === null) return parts.hostname === null || actualPort === ''
  if (
    (proto === 'http:' && expectedPort === '80') ||
    (proto === 'https:' && expectedPort === '443')
  ) {
    return actualPort === '' || actualPort === expectedPort
  }
  return actualPort === expectedPort
}

function matchSearch(
  url: URL,
  constraints: RoutePatternParts['search'],
  budget: MatchWorkBudget,
): boolean {
  let searchParams = url.searchParams
  for (let [name, requiredValues] of constraints) {
    consumeMatchWork(budget, 1)
    if (requiredValues.size === 0) {
      if (!searchParams.has(name)) return false
      continue
    }
    let actualValues = searchParams.getAll(name)
    if (actualValues.length < requiredValues.size) return false
    for (let required of requiredValues) {
      consumeMatchWork(budget, 1)
      if (!actualValues.includes(required)) return false
    }
  }
  return true
}

function collectAllCaptureNames(parts: RoutePatternParts): ReadonlyArray<string> {
  let names: Array<string> = []
  let seen = new Set<string>()
  let collect = (part: PartPattern | null) => {
    if (part === null) return
    for (let token of part.tokens) {
      if (
        (token.type === ':' || token.type === '*') &&
        token.name !== '*' &&
        !seen.has(token.name)
      ) {
        seen.add(token.name)
        names.push(token.name)
      }
    }
  }
  collect(parts.hostname)
  collect(parts.pathname)
  return names.length > 0 ? names : emptyStrings
}

function createPathTrie<data>(): PathTrie<data> {
  return {
    staticMap: null,
    root: null,
    flags: 0,
    firstProtocolRank: -1,
    firstPortRank: -1,
  }
}

function createPathTrieNode<data>(): PathTrieNode<data> {
  return {
    staticKey: null,
    staticChild: null,
    static: null,
    param: null,
    trailingWildcards: null,
    complex: null,
    entries: null,
  }
}

function createHostTrieNode<data>(): HostTrieNode<data> {
  return {
    staticKey: null,
    staticChild: null,
    static: null,
    param: null,
    leadingWildcards: null,
    pathTrie: null,
  }
}

function getOrCreateStaticChild<node extends StaticChildNode<node>>(
  node: node,
  key: string,
  createNode: () => NoInfer<node>,
): node {
  if (node.static !== null) {
    let child = node.static.get(key)
    if (child === undefined) {
      child = createNode()
      node.static.set(key, child)
    }
    return child
  }
  if (node.staticKey === null) {
    let child = createNode()
    node.staticKey = key
    node.staticChild = child
    return child
  }
  if (node.staticKey === key) return node.staticChild!
  let map = new Map<string, node>()
  map.set(node.staticKey, node.staticChild!)
  let child = createNode()
  map.set(key, child)
  node.static = map
  node.staticKey = null
  node.staticChild = null
  return child
}

function lookupStaticKey<node extends StaticChildNode<node>>(
  node: node,
  key: string,
): node | undefined {
  if (node.static !== null) return node.static.get(key)
  return node.staticKey === key ? node.staticChild! : undefined
}

function lookupStaticRaw<node extends StaticChildNode<node>>(
  node: node,
  str: string,
  pos: number,
  end: number,
  len: number,
): node | undefined {
  if (node.static !== null) return node.static.get(str.slice(pos, end))
  let key = node.staticKey
  if (key !== null && key.length === len) {
    if (len === 0) return node.staticChild!
    if (str.charCodeAt(pos) === key.charCodeAt(0) && str.startsWith(key, pos)) {
      return node.staticChild!
    }
  }
  return undefined
}

function utf8Size(value: string): number {
  let size = 0
  for (let i = 0; i < value.length; i++) {
    let code = value.charCodeAt(i)
    if (code < 0x80) size += 1
    else if (code < 0x800) size += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      let next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        size += 4
        i += 1
      } else {
        size += 3
      }
    } else size += 3
  }
  return size
}
