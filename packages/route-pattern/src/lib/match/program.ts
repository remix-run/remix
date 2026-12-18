import type { PartPattern } from '../route-pattern.ts'
import { compareHostnameRanges } from '../specificity.ts'
import type { MatchParamMeta } from './types.ts'
import { consumeMatchWork } from './limits.ts'
import type { MatchWorkBudget } from './limits.ts'

type CompiledToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: ':' | '*'; readonly name: string }
  | { readonly type: '('; readonly end: number }
  | { readonly type: ')' }

export type PartProgram = {
  readonly type: PartPattern['type']
  readonly tokens: ReadonlyArray<CompiledToken>
  readonly staticPrefix: string
  readonly staticSuffix: string
  readonly requiredAnchors: ReadonlyArray<string>
  readonly minLen: Int32Array
  readonly maxLen: Float64Array
}

type CaptureNode = {
  readonly type: ':' | '*'
  readonly name: string
  readonly begin: number
  readonly end: number
  readonly next: CaptureNode | null
}

type Solution = {
  readonly captures: CaptureNode | null
  readonly captureCount: number
}

const emptySolution: Solution = { captures: null, captureCount: 0 }
const emptyMeta: ReadonlyArray<MatchParamMeta> = []
const emptyStrings: ReadonlyArray<string> = []

// Canonical encoded length for ASCII code points in pathname representation.
// Structural '/' and '.' have length 1; unreserved encodeURIComponent chars have length 1;
// all other ASCII chars encode as %XX (length 3).
const pathEncodedLenTable = new Uint8Array(128)
for (let c = 0; c < 128; c++) {
  pathEncodedLenTable[c] = encodeURIComponent(String.fromCharCode(c)).length
}
pathEncodedLenTable[47] = 1 // '/' (structural)

// Lookup table for single-pass param segment scanning: '.' maps to 0 as a sentinel.
const paramEncodedLenTable = new Uint8Array(pathEncodedLenTable)
paramEncodedLenTable[46] = 0

// Computes canonical encoded length for a pathname slice (handling '\x00X' non-structural escapes).
export function encodedPathnameLength(text: string, start: number, end: number): number {
  let len = 0
  for (let i = start; i < end; i++) {
    let code = text.charCodeAt(i)
    if (code === 0) {
      len += 3
      i += 1
    } else if (code < 128) {
      len += pathEncodedLenTable[code]
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      len += 12
      i += 1
    } else {
      len += code <= 0x7ff ? 6 : 9
    }
  }
  return len
}

// Scans an unescaped pathname `:param` segment in one pass: returns -1 if '.' is present, else encoded length.
export function scanParamEncodedLength(text: string, start: number, end: number): number {
  let len = 0
  for (let i = start; i < end; i++) {
    let code = text.charCodeAt(i)
    if (code < 128) {
      let charLen = paramEncodedLenTable[code]
      if (charLen === 0) return -1
      len += charLen
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < end) {
      len += 12
      i += 1
    } else {
      len += code <= 0x7ff ? 6 : 9
    }
  }
  return len
}

export function decodePercentChunk(chunk: string, strict: boolean): string | null {
  if (chunk.indexOf('%') === -1) return chunk
  try {
    return decodeURIComponent(chunk)
  } catch (error) {
    if (!(error instanceof URIError)) throw error
    return strict ? null : chunk
  }
}

// Canonicalizes a pattern or URL part into a string where non-structural '.', '/', and '\x00'
// (from percent-encoding or pattern escapes) are prefixed with '\x00'.
export function canonicalizePart(
  raw: string,
  type: PartPattern['type'],
  ignoreCase: boolean,
  strict: boolean,
  fromPattern: boolean,
): string | null {
  let isPathname = type === 'pathname'
  if (
    raw.indexOf('%') === -1 &&
    raw.indexOf('\x00') === -1 &&
    (!fromPattern || !isPathname || raw.indexOf('/') === -1)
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
      let decoded = decodePercentChunk(chunk, strict)
      if (decoded === null) return null
      if (ignoreCase) decoded = decoded.toLowerCase()
      for (let j = 0; j < decoded.length; j++) {
        let ch = decoded.charCodeAt(j)
        if (ch === 46 || ch === 0 || (isPathname && ch === 47)) out += '\x00' + decoded[j]
        else out += decoded[j]
      }
      continue
    }
    if (code === 0 || (fromPattern && isPathname && code === 47)) {
      out += '\x00' + raw[i]
    } else {
      out += ignoreCase ? raw[i].toLowerCase() : raw[i]
    }
    i += 1
  }
  return out
}

export function canonicalizeSimpleSegmentText(
  text: string,
  type: PartPattern['type'],
  ignoreCase: boolean,
): string | null {
  let canon = canonicalizePart(text, type, ignoreCase, false, true)!
  return canon.indexOf('\x00') === -1 ? canon : null
}

function unescapeCanonical(canon: string): string {
  return canon.indexOf('\x00') === -1 ? canon : canon.replaceAll(/\x00(.)/g, '$1')
}

function isEscapedAt(input: string, pos: number): boolean {
  let nulls = 0
  while (pos > nulls && input.charCodeAt(pos - 1 - nulls) === 0) nulls += 1
  return (nulls & 1) === 1
}

function findUnescaped(input: string, needle: string, from: number): number {
  let idx = input.indexOf(needle, from)
  while (idx !== -1 && isEscapedAt(input, idx)) {
    idx = input.indexOf(needle, idx + 1)
  }
  return idx
}

export function compilePart(part: PartPattern, options?: { ignoreCase?: boolean }): PartProgram {
  let ignoreCase = options?.ignoreCase ?? false
  let sepChar = part.type === 'hostname' ? '.' : '/'

  let tokens: Array<CompiledToken> = []
  let optionalStack: Array<number> = []

  let appendText = (str: string) => {
    if (str.length === 0) return
    let last = tokens[tokens.length - 1]
    if (last !== undefined && last.type === 'text') {
      tokens[tokens.length - 1] = { type: 'text', text: last.text + str }
    } else {
      tokens.push({ type: 'text', text: str })
    }
  }

  for (let i = 0; i < part.tokens.length; i++) {
    let token = part.tokens[i]
    if (token.type === 'text') {
      appendText(canonicalizePart(token.text, part.type, ignoreCase, false, true)!)
    } else if (token.type === 'separator') {
      appendText(sepChar)
    } else if (token.type === '(') {
      optionalStack.push(tokens.length)
      tokens.push({ type: '(', end: -1 })
    } else if (token.type === ')') {
      let begin = optionalStack.pop()!
      tokens[begin] = { type: '(', end: tokens.length }
      tokens.push({ type: ')' })
    } else if (token.type === ':' || token.type === '*') {
      tokens.push(token)
    }
  }

  let firstToken = tokens[0]
  let lastToken = tokens[tokens.length - 1]
  let staticPrefix = firstToken !== undefined && firstToken.type === 'text' ? firstToken.text : ''
  let staticSuffix = lastToken !== undefined && lastToken.type === 'text' ? lastToken.text : ''

  let anchors: Array<string> | null = null
  let optionalDepth = 0
  for (let i = 0; i < tokens.length; i++) {
    let token = tokens[i]
    if (token.type === '(') optionalDepth += 1
    else if (token.type === ')') optionalDepth -= 1
    else if (token.type === 'text' && optionalDepth === 0 && i > 0 && i < tokens.length - 1) {
      anchors ??= []
      anchors.push(token.text)
    }
  }

  let n = tokens.length
  let minLen = new Int32Array(n + 1)
  let maxLen = new Float64Array(n + 1)
  for (let s = n - 1; s >= 0; s--) {
    let token = tokens[s]
    if (token.type === 'text') {
      minLen[s] = token.text.length + minLen[s + 1]
      maxLen[s] = token.text.length + maxLen[s + 1]
    } else if (token.type === ':') {
      minLen[s] = 1 + minLen[s + 1]
      maxLen[s] = Infinity
    } else if (token.type === '*') {
      minLen[s] = minLen[s + 1]
      maxLen[s] = Infinity
    } else if (token.type === ')') {
      minLen[s] = minLen[s + 1]
      maxLen[s] = maxLen[s + 1]
    } else if (token.type === '(') {
      let incMin = minLen[s + 1]
      let omitMin = minLen[token.end + 1]
      minLen[s] = incMin < omitMin ? incMin : omitMin
      let incMax = maxLen[s + 1]
      let omitMax = maxLen[token.end + 1]
      maxLen[s] = incMax > omitMax ? incMax : omitMax
    }
  }

  return {
    type: part.type,
    tokens,
    staticPrefix,
    staticSuffix,
    requiredAnchors: anchors ?? emptyStrings,
    minLen,
    maxLen,
  }
}

function scanNonStructuralEnd(input: string, pos: number, isPathname: boolean): number {
  let len = input.length
  while (pos < len) {
    let code = input.charCodeAt(pos)
    if (code === 0) {
      pos += 2
      continue
    }
    if (code === 46 || (isPathname && code === 47)) break
    pos += 1
  }
  return pos
}

function nextUnitPos(input: string, pos: number): number {
  let code = input.charCodeAt(pos)
  if (code === 0) return pos + 2
  if (code >= 0xd800 && code <= 0xdbff && pos + 1 < input.length) return pos + 2
  return pos + 1
}

// Matches a compiled PartProgram against a canonicalized input string (may contain '\x00X' escapes).
export function matchPart(
  program: PartProgram,
  input: string,
  budget: MatchWorkBudget,
): ReadonlyArray<MatchParamMeta> | null {
  let tokens = program.tokens
  let n = tokens.length
  let len = input.length

  if (n === 0 || (n === 1 && tokens[0].type === 'text')) {
    consumeMatchWork(budget, 1 + len)
    return input === program.staticPrefix ? emptyMeta : null
  }

  if (
    len < program.minLen[0] ||
    len > program.maxLen[0] ||
    (program.staticPrefix.length > 0 && !input.startsWith(program.staticPrefix)) ||
    (program.staticSuffix.length > 0 &&
      (!input.endsWith(program.staticSuffix) ||
        isEscapedAt(input, len - program.staticSuffix.length)))
  ) {
    consumeMatchWork(budget, 1)
    return null
  }

  if (program.requiredAnchors.length > 0) {
    consumeMatchWork(budget, len + program.requiredAnchors.length)
    let searchPos = program.staticPrefix.length
    let maxEnd = len - program.staticSuffix.length
    for (let i = 0; i < program.requiredAnchors.length; i++) {
      let anchor = program.requiredAnchors[i]
      let found = findUnescaped(input, anchor, searchPos)
      if (found === -1 || found + anchor.length > maxEnd) return null
      searchPos = found + anchor.length
    }
  }

  let isPathname = program.type === 'pathname'
  let minLen = program.minLen
  let maxLen = program.maxLen
  let stride = len + 1
  let totalCells = (n + 1) * stride
  let flatMemo: Array<Solution | null | undefined> | null =
    totalCells <= 4096 ? new Array<Solution | null | undefined>(totalCells) : null
  let sparseMemo: Map<number, Solution | null> | null = flatMemo === null ? new Map() : null

  let solve = (state: number, pos: number): Solution | null => {
    while (state < n && tokens[state].type === ')') {
      consumeMatchWork(budget, 1)
      state += 1
    }
    let rem = len - pos
    if (rem < minLen[state] || rem > maxLen[state]) return null
    if (state === n) return pos === len ? emptySolution : null

    let token = tokens[state]

    let key = state * stride + pos
    let cached = flatMemo !== null ? flatMemo[key] : sparseMemo!.get(key)
    if (cached !== undefined) return cached

    consumeMatchWork(budget, 1)
    let result: Solution | null

    if (token.type === '(') {
      let firstInner = tokens[state + 1]
      if (firstInner.type === 'text') {
        let include: Solution | null = null
        if (input.startsWith(firstInner.text, pos)) {
          let nextState = state + 2 === token.end ? token.end + 1 : state + 2
          include = solve(nextState, pos + firstInner.text.length)
        }
        result =
          include === emptySolution
            ? emptySolution
            : betterSolution(input, isPathname, solve(token.end + 1, pos), include, budget, pos)
      } else {
        let omit = solve(token.end + 1, pos)
        result =
          omit === emptySolution
            ? emptySolution
            : betterSolution(input, isPathname, omit, solve(state + 1, pos), budget, pos)
      }
    } else if (token.type === 'text') {
      result = input.startsWith(token.text, pos) ? solve(state + 1, pos + token.text.length) : null
    } else if (token.type === ':') {
      let end = scanNonStructuralEnd(input, pos, isPathname)
      consumeMatchWork(budget, end - pos)
      result =
        end === pos
          ? null
          : prependCapture(solve(state + 1, end), { type: ':', name: token.name, begin: pos, end })
    } else if (token.type === '*') {
      let maxEnd = len - minLen[state + 1]
      let nextToken = tokens[state + 1]
      if (nextToken === undefined) {
        result = {
          captures: { type: '*', name: token.name, begin: pos, end: len, next: null },
          captureCount: 1,
        }
      } else {
        let best: Solution | null = null
        if (nextToken.type === 'text') {
          let endPos = findUnescaped(input, nextToken.text, pos)
          while (endPos !== -1 && endPos <= maxEnd) {
            consumeMatchWork(budget, 1)
            let tail = solve(state + 2, endPos + nextToken.text.length)
            if (tail !== null) {
              let candidate = prependCapture(tail, {
                type: '*',
                name: token.name,
                begin: pos,
                end: endPos,
              })!
              if (isPathname) {
                best = candidate
                break
              }
              best = betterSolution(input, isPathname, candidate, best, budget, pos)
            }
            endPos = findUnescaped(input, nextToken.text, endPos + 1)
          }
        } else {
          let minEnd = len - maxLen[state + 1]
          let endPos = pos
          while (endPos <= maxEnd) {
            if (endPos >= minEnd) {
              consumeMatchWork(budget, 1)
              let tail = solve(state + 1, endPos)
              if (tail !== null) {
                let candidate = prependCapture(tail, {
                  type: '*',
                  name: token.name,
                  begin: pos,
                  end: endPos,
                })!
                best = betterSolution(input, isPathname, candidate, best, budget, pos)
              }
            }
            if (endPos >= len) break
            endPos = nextUnitPos(input, endPos)
          }
        }
        result = best
      }
    } else {
      result = null
    }

    if (flatMemo !== null) flatMemo[key] = result
    else sparseMemo!.set(key, result)
    return result
  }

  // Fill memo bottom-up for very large patterns (>512 tokens) so recursion depth stays O(1)
  if (n > 512) {
    for (let s = n - 1; s >= 0; s--) {
      if (tokens[s].type === ')') continue
      for (let p = len; p >= 0; p--) {
        if (p < len && isEscapedAt(input, p)) continue
        solve(s, p)
      }
    }
  }

  let solution = solve(0, 0)
  return solution === null ? null : materializeCaptures(input, solution.captures, isPathname)
}

function materializeCaptures(
  input: string,
  captures: CaptureNode | null,
  isPathname: boolean,
): ReadonlyArray<MatchParamMeta> {
  if (captures === null) return emptyMeta
  let hasEscapes = input.indexOf('\x00') !== -1
  let result: Array<MatchParamMeta> = []
  let curIdx = 0
  let curOffset = 0

  for (let capture: CaptureNode | null = captures; capture !== null; capture = capture.next) {
    let rawSlice = input.slice(capture.begin, capture.end)
    let value = hasEscapes ? unescapeCanonical(rawSlice) : rawSlice
    let begin: number
    let end: number
    if (isPathname) {
      curOffset += encodedPathnameLength(input, curIdx, capture.begin)
      begin = curOffset
      curOffset += encodedPathnameLength(input, capture.begin, capture.end)
      end = curOffset
      curIdx = capture.end
    } else if (hasEscapes) {
      curOffset += unescapedLength(input, curIdx, capture.begin)
      begin = curOffset
      curOffset += value.length
      end = curOffset
      curIdx = capture.end
    } else {
      begin = capture.begin
      end = capture.end
    }
    result.push({ type: capture.type, name: capture.name, value, begin, end })
  }
  return result
}

function unescapedLength(input: string, start: number, end: number): number {
  let len = 0
  for (let i = start; i < end; i++) {
    if (input.charCodeAt(i) === 0) i += 1
    len += 1
  }
  return len
}

function prependCapture(
  solution: Solution | null,
  capture: Omit<CaptureNode, 'next'>,
): Solution | null {
  return solution === null
    ? null
    : {
        captures: { ...capture, next: solution.captures },
        captureCount: solution.captureCount + 1,
      }
}

function betterSolution(
  input: string,
  isPathname: boolean,
  preferred: Solution | null,
  alternative: Solution | null,
  budget: MatchWorkBudget,
  startPos: number,
): Solution | null {
  if (preferred === null) return alternative
  if (alternative === null) return preferred
  return compareSolutions(input, isPathname, preferred, alternative, budget, startPos) >= 0
    ? preferred
    : alternative
}

function capturesToRanges(captures: CaptureNode | null): Array<MatchParamMeta> {
  let out: Array<MatchParamMeta> = []
  for (let c = captures; c !== null; c = c.next) {
    out.push({ type: c.type, name: c.name, value: '', begin: c.begin, end: c.end })
  }
  return out
}

function compareSolutions(
  input: string,
  isPathname: boolean,
  a: Solution,
  b: Solution,
  budget: MatchWorkBudget,
  startPos: number,
): -1 | 0 | 1 {
  if (isPathname) {
    let aCap = a.captures
    let bCap = b.captures
    let pos = startPos
    while (aCap !== null || bCap !== null) {
      consumeMatchWork(budget, 1)
      while (aCap !== null && (aCap.end <= pos || aCap.begin === aCap.end)) aCap = aCap.next
      while (bCap !== null && (bCap.end <= pos || bCap.begin === bCap.end)) bCap = bCap.next
      if (aCap === null && bCap === null) break
      if (aCap === null) return 1
      if (bCap === null) return -1

      let nextPos = aCap.begin < bCap.begin ? aCap.begin : bCap.begin
      if (nextPos > pos) pos = nextPos

      let aSpec = aCap.begin > pos ? 0 : aCap.type === ':' ? 1 : 2
      let bSpec = bCap.begin > pos ? 0 : bCap.type === ':' ? 1 : 2
      if (aSpec < bSpec) return 1
      if (aSpec > bSpec) return -1

      let nextA = aCap.begin > pos ? aCap.begin : aCap.end
      let nextB = bCap.begin > pos ? bCap.begin : bCap.end
      pos = nextA < nextB ? nextA : nextB
    }
  } else {
    consumeMatchWork(budget, input.length * 3)
    let cmp = compareHostnameRanges(
      capturesToRanges(a.captures),
      capturesToRanges(b.captures),
      input,
    )
    if (cmp !== 0) return cmp
  }
  if (a.captureCount < b.captureCount) return 1
  if (a.captureCount > b.captureCount) return -1
  return 0
}
