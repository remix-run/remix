import type {
  PartPattern,
  PartPatternToken,
  RoutePattern,
  RoutePatternParts,
} from '../route-pattern.ts'
import { parsePathnamePattern } from '../route-pattern/parse.ts'
import { serializePathname } from '../route-pattern/serialize.ts'
import { comparePathnameRanges } from '../specificity.ts'
import type { Matcher, MatcherOptions, MatchOptions, MultiMatcher } from '../match.ts'
import { checkMatcherLimit, resolveMatcherLimits } from './limits.ts'
import type { Match, MatchParamMeta } from './types.ts'

const MAX_OPTIONALS = 4
const emptyStrings: ReadonlyArray<string> = []
const emptyMeta: ReadonlyArray<MatchParamMeta> = []

type Entry<data> = {
  readonly pattern: RoutePattern
  readonly data: data
  readonly insertion: number
}

type SegmentPiece =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: ':'; readonly name: string }

type CompiledSegment =
  | { readonly kind: 'static'; readonly text: string }
  | { readonly kind: 'param' }
  | {
      readonly kind: 'structured'
      readonly key: string
      readonly pieces: ReadonlyArray<SegmentPiece>
    }

type Leaf<data> = {
  readonly entry: Entry<data>
  readonly paramNames: ReadonlyArray<string>
  readonly missingParamNames: ReadonlyArray<string>
  readonly wildcardPrefix: ReadonlyArray<SegmentPiece> | null
  readonly wildcardName: string | null
}

type StructuredEdge<data> = {
  readonly key: string
  readonly pieces: ReadonlyArray<SegmentPiece>
  readonly node: PathnameNode<data>
}

type PathnameNode<data> = {
  static: Map<string, PathnameNode<data>> | null
  param: PathnameNode<data> | null
  structured: Array<StructuredEdge<data>> | null
  trailingWildcards: Array<Leaf<data>> | null
  entries: Array<Leaf<data>> | null
}

type Candidate<data> = {
  readonly entry: Entry<data>
  readonly pathnameMeta: ReadonlyArray<MatchParamMeta>
  readonly missingParamNames: ReadonlyArray<string>
}

function unsupported(reason: string): never {
  throw new TypeError(
    `Pathname matcher does not support ${reason}; use createMultiMatcher() instead.`,
  )
}

function createNode<data>(): PathnameNode<data> {
  return { static: null, param: null, structured: null, trailingWildcards: null, entries: null }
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

// Encodes non-structural '/', '.', and '\x00' (from percent-encoding or pattern escapes) as
// '\x00/', '\x00.', and '\x00\x00' so structural delimiters stay distinct without unit arrays.
function canonicalize(
  raw: string,
  ignoreCase: boolean,
  strict: boolean,
  fromPattern: boolean,
): string | null {
  if (
    raw.indexOf('%') === -1 &&
    raw.indexOf('\x00') === -1 &&
    (!fromPattern || raw.indexOf('/') === -1)
  ) {
    return ignoreCase ? raw.toLowerCase() : raw
  }

  let out = ''
  let i = 0
  let len = raw.length
  while (i < len) {
    let code = raw.charCodeAt(i)
    if (code === 37) {
      let start = i
      while (i + 2 < len && raw.charCodeAt(i) === 37) i += 3
      if (i === start) {
        if (strict) return null
        out += '%'
        i += 1
        continue
      }
      let chunk = raw.slice(start, i)
      let decoded: string
      try {
        decoded = decodeURIComponent(chunk)
      } catch (error) {
        if (!(error instanceof URIError)) throw error
        if (strict) return null
        out += ignoreCase ? chunk.toLowerCase() : chunk
        continue
      }
      if (ignoreCase) decoded = decoded.toLowerCase()
      for (let j = 0; j < decoded.length; j++) {
        let ch = decoded.charCodeAt(j)
        out += ch === 47 || ch === 46 || ch === 0 ? '\x00' + decoded[j] : decoded[j]
      }
      continue
    }
    if (code === 0 || (fromPattern && code === 47)) {
      out += '\x00' + raw[i]
    } else {
      out += ignoreCase ? raw[i].toLowerCase() : raw[i]
    }
    i += 1
  }
  return out
}

function unescapeCanonical(canon: string): string {
  return canon.indexOf('\x00') === -1 ? canon : canon.replaceAll(/\x00(.)/g, '$1')
}

function canonEncodedLen(canon: string, start: number, end: number): number {
  let len = 0
  for (let i = start; i < end; i++) {
    let code = canon.charCodeAt(i)
    if (code === 0) {
      len += 3
      i += 1
    } else if (code < 128) {
      len +=
        code === 47 ||
        (code >= 97 && code <= 122) ||
        (code >= 65 && code <= 90) ||
        (code >= 48 && code <= 57) ||
        code === 45 ||
        code === 95 ||
        code === 46 ||
        code === 33 ||
        code === 126 ||
        code === 42 ||
        code === 39 ||
        code === 40 ||
        code === 41
          ? 1
          : 3
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      len += 12
      i += 1
    } else {
      len += code <= 0x7ff ? 6 : 9
    }
  }
  return len
}

function indexOfStructuralDot(canon: string, from: number): number {
  let len = canon.length
  for (let i = from; i < len; i++) {
    let code = canon.charCodeAt(i)
    if (code === 0) i += 1
    else if (code === 46) return i
  }
  return -1
}

function expandOptionals(part: PartPattern): Array<Array<PartPatternToken>> {
  let { tokens, optionals } = part
  if (optionals.size === 0) return [tokens.slice()]
  if (optionals.size > MAX_OPTIONALS) {
    unsupported(`more than ${MAX_OPTIONALS} optional groups per pattern`)
  }

  let branches: Array<Array<PartPatternToken>> = [[]]
  function expand(start: number, end: number): void {
    for (let i = start; i < end; i++) {
      let token = tokens[i]
      if (token.type === '(') {
        let close = optionals.get(i)!
        let skipped = branches.map((b) => b.slice())
        expand(i + 1, close)
        branches = branches.concat(skipped)
        i = close
      } else {
        for (let j = 0; j < branches.length; j++) branches[j].push(token)
      }
    }
  }
  expand(0, tokens.length)
  return branches
}

function compilePieces(
  tokens: ReadonlyArray<PartPatternToken>,
  ignoreCase: boolean,
): Array<SegmentPiece> {
  let pieces: Array<SegmentPiece> = []
  for (let i = 0; i < tokens.length; i++) {
    let token = tokens[i]
    if (token.type === 'text') {
      pieces.push({ type: 'text', text: canonicalize(token.text, ignoreCase, false, true)! })
    } else if (token.type === ':') {
      pieces.push({ type: ':', name: token.name })
    }
  }
  return pieces
}

function matchPieces(
  pieces: ReadonlyArray<SegmentPiece>,
  canonSeg: string,
  segEncStart: number,
  allowTrailingRest: boolean,
  outCaps: Array<MatchParamMeta>,
): { restPos: number; restEncOffset: number } | null {
  let pos = 0
  let len = canonSeg.length
  let encOffset = segEncStart
  let startCapLen = outCaps.length

  for (let i = 0; i < pieces.length; i++) {
    let piece = pieces[i]
    if (piece.type === 'text') {
      if (!canonSeg.startsWith(piece.text, pos)) {
        outCaps.length = startCapLen
        return null
      }
      let nextPos = pos + piece.text.length
      encOffset += canonEncodedLen(canonSeg, pos, nextPos)
      pos = nextPos
    } else {
      let dot = indexOfStructuralDot(canonSeg, pos)
      let capEnd = dot === -1 ? len : dot
      if (capEnd <= pos) {
        outCaps.length = startCapLen
        return null
      }
      let capEncLen = canonEncodedLen(canonSeg, pos, capEnd)
      outCaps.push({
        type: ':',
        name: piece.name,
        value: unescapeCanonical(canonSeg.slice(pos, capEnd)),
        begin: encOffset,
        end: encOffset + capEncLen,
      })
      encOffset += capEncLen
      pos = capEnd
    }
  }

  if (!allowTrailingRest && pos !== len) {
    outCaps.length = startCapLen
    return null
  }
  return { restPos: pos, restEncOffset: encOffset }
}

function buildMatch<data>(
  url: URL,
  entry: Entry<data>,
  pathnameMeta: ReadonlyArray<MatchParamMeta>,
  missingParamNames: ReadonlyArray<string>,
): Match<string, data> {
  let params: Record<string, string | undefined> = {}
  for (let i = 0; i < missingParamNames.length; i++) {
    params[missingParamNames[i]] = undefined
  }
  for (let i = 0; i < pathnameMeta.length; i++) {
    let cap = pathnameMeta[i]
    if (cap.name !== '*') params[cap.name] = cap.value
  }
  let hostname = url.hostname
  return {
    url,
    pattern: entry.pattern,
    data: entry.data,
    params: params as Match<string, data>['params'],
    paramsMeta: {
      hostname: [{ type: '*', name: '*', begin: 0, end: hostname.length, value: hostname }],
      pathname: pathnameMeta,
    },
  }
}

function compareCandidates<data>(a: Candidate<data>, b: Candidate<data>): number {
  let cmp = comparePathnameRanges(a.pathnameMeta, b.pathnameMeta)
  return cmp !== 0 ? -cmp : a.entry.insertion - b.entry.insertion
}

function validatePathnameParts(parts: RoutePatternParts): void {
  if (parts.protocol !== null || parts.hostname !== null || parts.port !== null) {
    unsupported('protocol, hostname, or port constraints')
  }
  if (parts.search.size > 0) {
    unsupported('search constraints')
  }
}

function resolveURL(url: string | URL, options?: MatchOptions): URL {
  if (typeof url !== 'string') return url
  return options?.baseURL === undefined ? new URL(url) : new URL(url, options.baseURL)
}

/**
 * Create a lightweight pathname-only matcher for a single route pattern.
 *
 * Supports static segments, `:param` variables, structured segments such as `:name.:ext` and
 * `v:version`, up to 4 optional groups, and trailing `*` wildcards. Throws a `TypeError` for
 * patterns with protocol, hostname, port, search constraints, non-trailing wildcards, or more than
 * 4 optional groups; use `createMatcher()` for those patterns.
 *
 * @param pattern The pathname route pattern to match against
 * @param options Options for matching URLs
 * @returns A matcher for the given pathname pattern
 */
export function createPathnameMatcher<source extends string>(
  pattern: source | RoutePattern<source>,
  options?: MatcherOptions,
): Matcher<source> {
  let matcher = createPathnameMultiMatcher<undefined>(options)
  matcher.add(pattern, undefined)

  return {
    match: (url, matchOptions) =>
      matcher.match(url, matchOptions) as Match<source, undefined> | null,
  }
}

/**
 * Create a lightweight pathname-only matcher for multiple route patterns.
 *
 * Supports static segments, `:param` variables, structured segments such as `:name.:ext` and
 * `v:version`, up to 4 optional groups, and trailing `*` wildcards. Throws a `TypeError` for
 * patterns with protocol, hostname, port, search constraints, non-trailing wildcards, or more than
 * 4 optional groups; use `createMultiMatcher()` for those patterns.
 *
 * @param options Options for matching URLs
 * @returns A matcher that can register multiple pathname patterns with associated data
 */
export function createPathnameMultiMatcher<data = unknown>(
  options?: MatcherOptions,
): MultiMatcher<data> {
  let ignoreCase = options?.ignoreCase ?? false
  let limits = resolveMatcherLimits(options?.limits)
  let insertion = 0
  let size = 0
  let staticMap: Map<string, Array<Leaf<data>>> | null = null
  let root: PathnameNode<data> | null = null

  function compileBranch(
    rawTokens: ReadonlyArray<PartPatternToken>,
    allCaptureNames: ReadonlyArray<string>,
  ) {
    let tokens: Array<PartPatternToken> = []
    let present = new Set<string>()
    for (let i = 0; i < rawTokens.length; i++) {
      let token = rawTokens[i]
      if ((token.type === ':' || token.type === '*') && token.name !== '*') present.add(token.name)
      let prev = tokens[tokens.length - 1]
      if (token.type === 'text' && prev !== undefined && prev.type === 'text') {
        tokens[tokens.length - 1] = { type: 'text', text: prev.text + token.text }
      } else {
        tokens.push(token)
      }
    }

    let missingParamNames = allCaptureNames.filter((name) => !present.has(name))

    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].type === '*' && i !== tokens.length - 1) unsupported('non-trailing wildcards')
    }

    if (tokens.length === 0) {
      return {
        segments: [] as Array<CompiledSegment>,
        paramNames: emptyStrings,
        wildcardPrefix: null as Array<SegmentPiece> | null,
        wildcardName: null as string | null,
        missingParamNames: missingParamNames.length > 0 ? missingParamNames : emptyStrings,
        staticKey: '/',
      }
    }

    let rawSegments: Array<Array<PartPatternToken>> = [[]]
    for (let i = 0; i < tokens.length; i++) {
      let token = tokens[i]
      if (token.type === 'separator') rawSegments.push([])
      else rawSegments[rawSegments.length - 1].push(token)
    }

    let lastSeg = rawSegments[rawSegments.length - 1]
    let wildcardName: string | null = null
    let wildcardPrefix: Array<SegmentPiece> | null = null
    if (lastSeg.length > 0 && lastSeg[lastSeg.length - 1].type === '*') {
      wildcardName = (lastSeg[lastSeg.length - 1] as { type: '*'; name: string }).name
      if (lastSeg.length > 1) wildcardPrefix = compilePieces(lastSeg.slice(0, -1), ignoreCase)
      rawSegments.pop()
    }

    let segments: Array<CompiledSegment> = []
    let paramNames: Array<string> = []
    let staticParts: Array<string> | null = wildcardName === null ? [] : null

    for (let i = 0; i < rawSegments.length; i++) {
      let segTokens = rawSegments[i]
      if (segTokens.length === 0) {
        segments.push({ kind: 'static', text: '' })
        staticParts?.push('')
      } else if (segTokens.length === 1 && segTokens[0].type === 'text') {
        let key = canonicalize(segTokens[0].text, ignoreCase, false, true)!
        segments.push({ kind: 'static', text: key })
        staticParts?.push(key)
      } else if (segTokens.length === 1 && segTokens[0].type === ':') {
        staticParts = null
        paramNames.push(segTokens[0].name)
        segments.push({ kind: 'param' })
      } else {
        staticParts = null
        let pieces = compilePieces(segTokens, ignoreCase)
        let key = ''
        for (let p of pieces) {
          if (p.type === ':') {
            paramNames.push(p.name)
            key += ':|'
          } else {
            key += `T${p.text.length}:${p.text}|`
          }
        }
        segments.push({ kind: 'structured', key, pieces })
      }
    }

    if (wildcardPrefix !== null) {
      for (let p of wildcardPrefix) {
        if (p.type === ':') paramNames.push(p.name)
      }
    }

    return {
      segments,
      paramNames: paramNames.length > 0 ? paramNames : emptyStrings,
      wildcardPrefix,
      wildcardName,
      missingParamNames: missingParamNames.length > 0 ? missingParamNames : emptyStrings,
      staticKey: staticParts !== null ? '/' + staticParts.join('/') : null,
    }
  }

  function insertBranch(branch: ReturnType<typeof compileBranch>, entry: Entry<data>): void {
    let leaf: Leaf<data> = {
      entry,
      paramNames: branch.paramNames,
      missingParamNames: branch.missingParamNames,
      wildcardPrefix: branch.wildcardPrefix,
      wildcardName: branch.wildcardName,
    }

    if (branch.staticKey !== null) {
      let map = (staticMap ??= new Map())
      let list = map.get(branch.staticKey)
      if (list === undefined) map.set(branch.staticKey, [leaf])
      else list.push(leaf)
      return
    }

    let node = (root ??= createNode<data>())
    for (let i = 0; i < branch.segments.length; i++) {
      let seg = branch.segments[i]
      if (seg.kind === 'static') {
        let map = (node.static ??= new Map())
        let child = map.get(seg.text)
        if (child === undefined) {
          child = createNode<data>()
          map.set(seg.text, child)
        }
        node = child
      } else if (seg.kind === 'param') {
        node = node.param ??= createNode<data>()
      } else {
        let edges = (node.structured ??= [])
        let found = edges.find((e) => e.key === seg.key)
        if (found === undefined) {
          let next = createNode<data>()
          edges.push({ key: seg.key, pieces: seg.pieces, node: next })
          node = next
        } else {
          node = found.node
        }
      }
    }

    if (branch.wildcardName !== null) (node.trailingWildcards ??= []).push(leaf)
    else (node.entries ??= []).push(leaf)
  }

  function collectCandidates(
    rawPathname: string,
    includeStatic: boolean,
  ): Array<Candidate<data>> | null {
    let segments: Array<string> = []
    let segEncStarts: Array<number> = []
    let segEncLens: Array<number> = []

    if (rawPathname.length > 1) {
      let pos = 1
      let len = rawPathname.length
      let encOffset = 0
      while (true) {
        let slash = rawPathname.indexOf('/', pos)
        let segEnd = slash === -1 ? len : slash
        let canon = canonicalize(rawPathname.slice(pos, segEnd), ignoreCase, true, false)
        if (canon === null) return null
        let encLen = canonEncodedLen(canon, 0, canon.length)
        segments.push(canon)
        segEncStarts.push(encOffset)
        segEncLens.push(encLen)
        encOffset += encLen
        if (slash === -1) break
        encOffset += 1
        pos = slash + 1
      }
    }

    let byInsertion = new Map<number, Candidate<data>>()
    function record(
      entry: Entry<data>,
      pathnameMeta: ReadonlyArray<MatchParamMeta>,
      missingParamNames: ReadonlyArray<string>,
    ): void {
      let candidate: Candidate<data> = { entry, pathnameMeta, missingParamNames }
      let prev = byInsertion.get(entry.insertion)
      if (prev === undefined || compareCandidates(candidate, prev) < 0) {
        byInsertion.set(entry.insertion, candidate)
      }
    }

    if (staticMap !== null && (includeStatic || rawPathname.indexOf('%') !== -1)) {
      let staticKey = segments.length === 0 ? '/' : '/' + segments.join('/')
      let staticLeaves = staticMap.get(staticKey)
      if (staticLeaves !== undefined) {
        for (let i = 0; i < staticLeaves.length; i++) {
          record(staticLeaves[i].entry, emptyMeta, staticLeaves[i].missingParamNames)
        }
        if (!includeStatic) return Array.from(byInsertion.values())
      }
    }

    if (root === null) return Array.from(byInsertion.values())

    let caps: Array<MatchParamMeta> = []
    let segCount = segments.length

    function emit(leaf: Leaf<data>, extraWildcard: MatchParamMeta | null): void {
      let meta: Array<MatchParamMeta> = []
      for (let i = 0; i < caps.length; i++) {
        let c = caps[i]
        meta.push({
          type: c.type,
          name: leaf.paramNames[i] ?? c.name,
          value: c.value,
          begin: c.begin,
          end: c.end,
        })
      }
      if (extraWildcard !== null) meta.push(extraWildcard)
      record(leaf.entry, meta.length > 0 ? meta : emptyMeta, leaf.missingParamNames)
    }

    function walk(node: PathnameNode<data>, segIndex: number): void {
      if (node.trailingWildcards !== null && (segIndex < segCount || segCount === 0)) {
        for (let i = 0; i < node.trailingWildcards.length; i++) {
          let leaf = node.trailingWildcards[i]
          let startCapLen = caps.length
          let tailCanon: string
          let wcEncStart: number

          if (leaf.wildcardPrefix !== null) {
            if (segIndex >= segCount) continue
            let res = matchPieces(
              leaf.wildcardPrefix,
              segments[segIndex],
              segEncStarts[segIndex],
              true,
              caps,
            )
            if (res === null) continue
            let restSeg = segments[segIndex].slice(res.restPos)
            tailCanon =
              segIndex + 1 < segCount
                ? restSeg + '/' + segments.slice(segIndex + 1).join('/')
                : restSeg
            wcEncStart = res.restEncOffset
          } else {
            tailCanon = segIndex < segCount ? segments.slice(segIndex).join('/') : ''
            wcEncStart = segIndex < segCount ? segEncStarts[segIndex] : 0
          }

          let wcEncLen = canonEncodedLen(tailCanon, 0, tailCanon.length)
          emit(leaf, {
            type: '*',
            name: leaf.wildcardName!,
            value: unescapeCanonical(tailCanon),
            begin: wcEncStart,
            end: wcEncStart + wcEncLen,
          })
          caps.length = startCapLen
        }
      }

      if (segIndex === segCount) {
        if (node.entries !== null) {
          for (let i = 0; i < node.entries.length; i++) emit(node.entries[i], null)
        }
        return
      }

      let seg = segments[segIndex]
      let staticChild = node.static?.get(seg)
      if (staticChild !== undefined) walk(staticChild, segIndex + 1)

      if (node.structured !== null) {
        for (let i = 0; i < node.structured.length; i++) {
          let edge = node.structured[i]
          let prevLen = caps.length
          if (matchPieces(edge.pieces, seg, segEncStarts[segIndex], false, caps) !== null) {
            walk(edge.node, segIndex + 1)
            caps.length = prevLen
          }
        }
      }

      if (node.param !== null && seg.length > 0 && indexOfStructuralDot(seg, 0) === -1) {
        let encStart = segEncStarts[segIndex]
        caps.push({
          type: ':',
          name: '',
          value: unescapeCanonical(seg),
          begin: encStart,
          end: encStart + segEncLens[segIndex],
        })
        walk(node.param, segIndex + 1)
        caps.pop()
      }
    }

    walk(root, 0)
    return Array.from(byInsertion.values())
  }

  return {
    ignoreCase,
    add(pattern: string | RoutePattern, data: data): void {
      let rawSize = -1
      let canonicalSize = -1
      if (typeof pattern === 'string') {
        if (pattern.indexOf('://') !== -1) unsupported('protocol, hostname, or port constraints')
        if (pattern.indexOf('?') !== -1) unsupported('search constraints')
        rawSize = utf8Size(pattern)
        checkMatcherLimit('maxPatternSize', limits.maxPatternSize, rawSize)
        checkMatcherLimit('maxMatcherSize', limits.maxMatcherSize, size + rawSize)
        if (pattern.indexOf('\\') === -1) {
          canonicalSize = rawSize + (pattern.charCodeAt(0) === 47 ? 0 : 1)
        }
        pattern = parsePathnamePattern(pattern)
      }

      let parts = pattern._parts
      validatePathnameParts(parts)

      if (canonicalSize === -1) {
        canonicalSize = utf8Size('/' + serializePathname(parts))
      }
      if (canonicalSize !== rawSize) {
        checkMatcherLimit('maxPatternSize', limits.maxPatternSize, canonicalSize)
        checkMatcherLimit('maxMatcherSize', limits.maxMatcherSize, size + canonicalSize)
      }

      let allCaptureNames: Array<string> = []
      let seenNames = new Set<string>()
      for (let token of parts.pathname.tokens) {
        if (
          (token.type === ':' || token.type === '*') &&
          token.name !== '*' &&
          !seenNames.has(token.name)
        ) {
          seenNames.add(token.name)
          allCaptureNames.push(token.name)
        }
      }

      let expanded = expandOptionals(parts.pathname)
      let compiled = expanded.map((branch) => compileBranch(branch, allCaptureNames))
      let entry: Entry<data> = { pattern, data, insertion: insertion++ }

      for (let i = 0; i < compiled.length; i++) insertBranch(compiled[i], entry)
      size += canonicalSize
    },
    match(url: string | URL, matchOptions?: MatchOptions): Match<string, data> | null {
      let resolved = resolveURL(url, matchOptions)
      if ((resolved.protocol !== 'https:' && resolved.protocol !== 'http:') || insertion === 0) {
        return null
      }

      let rawPathname = resolved.pathname
      if (rawPathname.indexOf('%') === -1 && staticMap !== null) {
        let staticKey = ignoreCase ? rawPathname.toLowerCase() : rawPathname
        let leaves = staticMap.get(staticKey)
        if (leaves !== undefined) {
          return buildMatch(resolved, leaves[0].entry, emptyMeta, leaves[0].missingParamNames)
        }
      }

      let candidates = collectCandidates(rawPathname, false)
      if (candidates === null || candidates.length === 0) return null

      let best = candidates[0]
      for (let i = 1; i < candidates.length; i++) {
        if (compareCandidates(candidates[i], best) < 0) best = candidates[i]
      }
      return buildMatch(resolved, best.entry, best.pathnameMeta, best.missingParamNames)
    },
    matchAll(url: string | URL, matchOptions?: MatchOptions): Array<Match<string, data>> {
      let resolved = resolveURL(url, matchOptions)
      if ((resolved.protocol !== 'https:' && resolved.protocol !== 'http:') || insertion === 0) {
        return []
      }

      let candidates = collectCandidates(resolved.pathname, true)
      if (candidates === null || candidates.length === 0) return []

      candidates.sort(compareCandidates)
      return candidates.map((c) =>
        buildMatch(resolved, c.entry, c.pathnameMeta, c.missingParamNames),
      )
    },
  }
}
