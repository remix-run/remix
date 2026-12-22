export interface SearchFunction {
  (haystack: Uint8Array, start?: number): number
}

export function encodeAsciiPattern(pattern: string): Uint8Array {
  let bytes = new Uint8Array(pattern.length)
  for (let index = 0; index < pattern.length; ++index) {
    bytes[index] = pattern.charCodeAt(index) & 0xff
  }

  return bytes
}

export function createSearch(needle: Uint8Array): SearchFunction {
  let search: SearchFunction
  // Use the built-in Buffer.indexOf method on Node.js and Bun for better perf.
  let BufferClass = (globalThis as any).Buffer as
    | { prototype: { indexOf(this: Uint8Array, needle: Uint8Array, start: number): number } }
    | undefined
  if (BufferClass && !('Deno' in globalThis)) {
    search = (haystack, start = 0) => BufferClass.prototype.indexOf.call(haystack, needle, start)
  } else {
    // KMP uses prefix lengths to resume partial matches after a mismatch.
    // Each prefix entry is the length of the longest proper prefix that is also a suffix.
    let prefixes = new Uint32Array(needle.length)
    for (let i = 1, matched = 0; i < needle.length; ++i) {
      while (matched > 0 && needle[i] !== needle[matched]) {
        matched = prefixes[matched - 1]
      }
      if (needle[i] === needle[matched]) ++matched
      prefixes[i] = matched
    }

    search = (haystack, start = 0) => {
      for (let i = start, matched = 0; i < haystack.length; ++i) {
        let byte = haystack[i]
        while (matched > 0 && byte !== needle[matched]) {
          matched = prefixes[matched - 1]
        }
        if (byte === needle[matched]) {
          if (++matched === needle.length) return i - matched + 1
        }
      }

      return -1
    }
  }

  return search
}

// Find the longest suffix of the input that matches a prefix of the pattern.
export function findPartialTail(haystack: Uint8Array, needle: Uint8Array): number {
  let last = haystack[haystack.length - 1]
  let limit = Math.min(haystack.length, needle.length)
  while (limit > 0) {
    let i = needle.lastIndexOf(last, limit - 1)
    if (i === -1) break
    let start = haystack.length - 1 - i
    let j = 0
    while (j < i && haystack[start + j] === needle[j]) j++
    if (j === i) return start
    limit = i
  }
  return -1
}

export interface PartialTailSearchFunction {
  (haystack: Uint8Array): number
}

// Most body chunks end in a byte that cannot occur in the boundary. Build the lookup on first use.
export function createPartialTailSearch(needle: Uint8Array): PartialTailSearchFunction {
  let present: Uint8Array | undefined
  return function (haystack) {
    if (present === undefined) {
      present = new Uint8Array(256)
      for (let i = 0; i < needle.length; i++) present[needle[i]] = 1
    }
    return present[haystack[haystack.length - 1]] === 1 ? findPartialTail(haystack, needle) : -1
  }
}
