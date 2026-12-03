import { ContentDisposition } from '@remix-run/headers/content-disposition'
import { ContentType } from '@remix-run/headers/content-type'

import {
  encodeAsciiPattern,
  createSearch,
  createPartialTailSearch,
  findPartialTail,
  type SearchFunction,
  type PartialTailSearchFunction,
} from './buffer-search.ts'
import { readStream } from './read-stream.ts'

/**
 * The base class for errors thrown by the multipart parser.
 */
export class MultipartParseError extends Error {
  /**
   * @param message The error message
   */
  constructor(message: string) {
    super(message)
    this.name = 'MultipartParseError'
  }
}

/**
 * An error thrown when the maximum allowed size of a header is exceeded.
 */
export class MaxHeaderSizeExceededError extends MultipartParseError {
  /**
   * @param maxHeaderSize The maximum header size that was exceeded
   */
  constructor(maxHeaderSize: number) {
    super(`Multipart header size exceeds maximum allowed size of ${maxHeaderSize} bytes`)
    this.name = 'MaxHeaderSizeExceededError'
  }
}

/**
 * An error thrown when the maximum allowed size of a file is exceeded.
 */
export class MaxFileSizeExceededError extends MultipartParseError {
  /**
   * @param maxFileSize The maximum file size that was exceeded
   */
  constructor(maxFileSize: number) {
    super(`File size exceeds maximum allowed size of ${maxFileSize} bytes`)
    this.name = 'MaxFileSizeExceededError'
  }
}

/**
 * An error thrown when the maximum allowed number of multipart parts is exceeded.
 */
export class MaxPartsExceededError extends MultipartParseError {
  /**
   * @param maxParts The maximum number of parts that was exceeded
   */
  constructor(maxParts: number) {
    super(`Multipart part count exceeds maximum allowed count of ${maxParts}`)
    this.name = 'MaxPartsExceededError'
  }
}

/**
 * An error thrown when the maximum allowed aggregate multipart content size is exceeded.
 */
export class MaxTotalSizeExceededError extends MultipartParseError {
  /**
   * @param maxTotalSize The maximum total size that was exceeded
   */
  constructor(maxTotalSize: number) {
    super(`Multipart content size exceeds maximum allowed size of ${maxTotalSize} bytes`)
    this.name = 'MaxTotalSizeExceededError'
  }
}

/**
 * Options for parsing a multipart message.
 */
export interface ParseMultipartOptions {
  /**
   * The boundary string used to separate parts in the multipart message,
   * e.g. the `boundary` parameter in the `Content-Type` header.
   * Boundaries may not exceed 70 characters.
   */
  boundary: string
  /**
   * The maximum allowed size of a header in bytes. If an individual part's header
   * exceeds this size, a `MaxHeaderSizeExceededError` will be thrown.
   *
   * @default 8192 (8 KiB)
   */
  maxHeaderSize?: number
  /**
   * The maximum allowed size of a file in bytes. If an individual part's content
   * exceeds this size, a `MaxFileSizeExceededError` will be thrown.
   *
   * @default 2097152 (2 MiB)
   */
  maxFileSize?: number
  /**
   * The maximum allowed number of parts in the multipart message. If this limit
   * is exceeded, a `MaxPartsExceededError` will be thrown.
   *
   * @default 1000
   */
  maxParts?: number
  /**
   * The maximum allowed aggregate size of all part content in bytes. If this
   * limit is exceeded, a `MaxTotalSizeExceededError` will be thrown. Headers,
   * delimiters, preambles, and epilogues do not count toward this limit.
   *
   * @default `maxFileSize * 20 + 1048576` (1 MiB)
   */
  maxTotalSize?: number
}

/**
 * Parse a `multipart/*` message from a buffer/iterable and yield each part as a
 * {@link MultipartPart} object.
 *
 * Note: This is a low-level API that requires manual handling of the content and boundary.
 * If you're building a web server, consider using
 * {@link import('./multipart-request.ts').parseMultipartRequest} instead.
 *
 * @param message The multipart message as a `Uint8Array` or an iterable of `Uint8Array` chunks
 * @param options Options for the parser
 * @yields Parsed {@link MultipartPart} objects from the multipart message
 * @returns A generator that yields {@link MultipartPart} objects
 */
export function* parseMultipart(
  message: Uint8Array | Iterable<Uint8Array>,
  options: ParseMultipartOptions,
): Generator<MultipartPart, void, unknown> {
  let parser = new MultipartParser(options.boundary, {
    maxHeaderSize: options.maxHeaderSize,
    maxFileSize: options.maxFileSize,
    maxParts: options.maxParts,
    maxTotalSize: options.maxTotalSize,
  })

  if (message instanceof Uint8Array) {
    if (message.length === 0) {
      return // No data to parse
    }

    yield* parser.write(message)
  } else {
    for (let chunk of message) {
      yield* parser.write(chunk)
    }
  }

  parser.finish()
}

/**
 * Parse a `multipart/*` message stream and yield each part as a {@link MultipartPart} object.
 *
 * Note: This is a low-level API that requires manual handling of the content and boundary.
 * If you're building a web server, consider using
 * {@link import('./multipart-request.ts').parseMultipartRequest} instead.
 *
 * @param stream A stream containing multipart data as a `ReadableStream<Uint8Array>`
 * @param options Options for the parser
 * @yields Parsed {@link MultipartPart} objects from the multipart stream
 * @returns An async generator that yields {@link MultipartPart} objects
 */
export async function* parseMultipartStream(
  stream: ReadableStream<Uint8Array>,
  options: ParseMultipartOptions,
): AsyncGenerator<MultipartPart, void, unknown> {
  let parser = new MultipartParser(options.boundary, {
    maxHeaderSize: options.maxHeaderSize,
    maxFileSize: options.maxFileSize,
    maxParts: options.maxParts,
    maxTotalSize: options.maxTotalSize,
  })

  for await (let chunk of readStream(stream)) {
    if (chunk.length === 0) {
      continue // No data to parse
    }

    yield* parser.write(chunk)
  }

  parser.finish()
}

/**
 * Options for configuring a {@link MultipartParser}.
 */
export type MultipartParserOptions = Omit<ParseMultipartOptions, 'boundary'>

const MultipartParserStateStart = 0
const MultipartParserStateAfterBoundary = 1
const MultipartParserStateBoundaryPadding = 2
const MultipartParserStateHeader = 3
const MultipartParserStateBody = 4
const MultipartParserStateClosingBoundary = 5
const MultipartParserStateEpilogue = 6
const MultipartParserStateDone = 7

const oneKb = 1024
const oneMb = 1024 * oneKb
// RFC 2046 limits boundary values to 70 characters:
// https://www.rfc-editor.org/rfc/rfc2046#section-5.1.1
const maxBoundaryLength = 70
const defaultMaxParts = 1000
const defaultMaxTotalSizePartAllowance = 20

const headerDelimiter = '\r\n\r\n'
const headerDelimiterBytes = encodeAsciiPattern(headerDelimiter)

export class MultipartHeaderReader {
  static findDelimiter(chunk: Uint8Array, start: number, end: number): number {
    // Match the final LF first. A byte other than CR or LF rules out four possible starts.
    for (let i = start + 3; i < end; ) {
      let byte = chunk[i]
      if (byte === 10) {
        if (chunk[i - 1] === 13 && chunk[i - 2] === 10 && chunk[i - 3] === 13) return i - 3
        i += 2
      } else {
        i += byte === 13 ? 1 : 4
      }
    }
    return -1
  }

  // Position in the input chunk immediately after the last completed header.
  nextIndex = 0

  #maxHeaderSize: number
  #maxLength: number
  #buffer: Uint8Array | null = null
  #length = 0

  constructor(maxHeaderSize: number) {
    this.#maxHeaderSize = maxHeaderSize
    this.#maxLength = Number.isNaN(maxHeaderSize)
      ? Infinity
      : Math.max(0, Math.floor(maxHeaderSize) + headerDelimiter.length)
  }

  read(chunk: Uint8Array, start: number): Uint8Array | undefined {
    if (start === chunk.length) return

    let end = Math.min(chunk.length, start + this.#maxLength - this.#length)
    if (this.#buffer !== null) {
      let previous = this.#buffer.subarray(0, this.#length)
      let partialStart = findPartialTail(previous, headerDelimiterBytes)
      if (partialStart !== -1) {
        let remaining = headerDelimiterBytes.subarray(previous.length - partialStart)
        if (remaining.every((byte, i) => byte === chunk[start + i])) {
          return this.#finish(previous.subarray(0, partialStart), start + remaining.length)
        }
      }
    }

    let headerEnd = MultipartHeaderReader.findDelimiter(chunk, start, end)
    if (headerEnd !== -1) {
      let header = chunk.subarray(start, headerEnd)
      let nextIndex = headerEnd + headerDelimiter.length
      if (this.#buffer === null) {
        this.nextIndex = nextIndex
        return header
      }
      return this.#finish(this.#append(header), nextIndex)
    }

    // Once the search window is full, even a partial delimiter starts beyond the limit.
    if (this.#length + (end - start) === this.#maxLength) {
      throw new MaxHeaderSizeExceededError(this.#maxHeaderSize)
    }

    let header = this.#append(chunk.subarray(start, end))
    if (header.length > this.#maxHeaderSize) {
      // The delimiter does not count toward the header size, even when split across reads.
      let partialStart = findPartialTail(header, headerDelimiterBytes)
      if (partialStart === -1 || partialStart > this.#maxHeaderSize) {
        throw new MaxHeaderSizeExceededError(this.#maxHeaderSize)
      }
    }
  }

  #append(bytes: Uint8Array): Uint8Array {
    let length = this.#length + bytes.length
    if (this.#buffer === null || length > this.#buffer.length) {
      let capacity = Math.max(length, (this.#buffer?.length ?? 0) * 2)
      let grown = new Uint8Array(Math.min(this.#maxLength, capacity))
      if (this.#buffer !== null) grown.set(this.#buffer.subarray(0, this.#length))
      this.#buffer = grown
    }
    this.#buffer.set(bytes, this.#length)
    this.#length = length
    return this.#buffer.subarray(0, length)
  }

  #finish(header: Uint8Array, nextIndex: number): Uint8Array {
    this.#buffer = null
    this.#length = 0
    this.nextIndex = nextIndex
    return header
  }
}

/**
 * A streaming parser for `multipart/*` HTTP messages.
 */
export class MultipartParser {
  /**
   * Boundary string used to detect part separators.
   */
  readonly boundary: string

  /**
   * Maximum header size allowed for each multipart part.
   */
  readonly maxHeaderSize: number

  /**
   * Maximum file size allowed for each multipart part.
   */
  readonly maxFileSize: number

  /**
   * Maximum number of parts allowed in a multipart message.
   */
  readonly maxParts: number

  /**
   * Maximum aggregate content size allowed across all parts.
   */
  readonly maxTotalSize: number

  #findOpeningBoundary: SearchFunction
  #openingBoundaryLength: number
  #findBoundary: SearchFunction
  #findPartialTailBoundary: PartialTailSearchFunction
  #boundaryLength: number
  #boundaryBytes: Uint8Array
  #headerReader: MultipartHeaderReader

  #state = MultipartParserStateStart
  #atStartOfStream = true
  #buffer: Uint8Array | null = null
  #currentHeader: Uint8Array | null = null
  #currentContent: Uint8Array[] | null = null
  #contentLength = 0
  #partCount = 0
  #totalContentLength = 0

  /**
   * @param boundary The boundary string used to separate parts
   * @param options Options for the parser
   */
  constructor(boundary: string, options?: MultipartParserOptions) {
    if (boundary.length > maxBoundaryLength) {
      throw new MultipartParseError(
        `Multipart boundary exceeds maximum length of ${maxBoundaryLength} characters`,
      )
    }

    this.boundary = boundary
    this.maxHeaderSize = options?.maxHeaderSize ?? 8 * oneKb
    this.maxFileSize = options?.maxFileSize ?? 2 * oneMb
    this.maxParts = options?.maxParts ?? defaultMaxParts
    this.maxTotalSize =
      options?.maxTotalSize ?? this.maxFileSize * defaultMaxTotalSizePartAllowance + oneMb

    this.#headerReader = new MultipartHeaderReader(this.maxHeaderSize)
    this.#boundaryBytes = encodeAsciiPattern(`\r\n--${boundary}`)
    this.#boundaryLength = this.#boundaryBytes.length
    let openingBoundary = this.#boundaryBytes.subarray(2) // Skip the leading CRLF
    this.#openingBoundaryLength = openingBoundary.length
    this.#findOpeningBoundary = createSearch(openingBoundary)
    this.#findBoundary = createSearch(this.#boundaryBytes)
    this.#findPartialTailBoundary = createPartialTailSearch(this.#boundaryBytes)
  }

  /**
   * Write a chunk of data to the parser.
   *
   * The final part is yielded when both closing hyphens arrive. Consume all chunks
   * and call {@link MultipartParser.finish} to validate the complete message;
   * malformed closing suffixes may throw after the final part has been yielded.
   *
   * @param chunk A chunk of data to write to the parser
   * @yields Parsed {@link MultipartPart} objects that became available from this chunk
   * @returns A generator yielding `MultipartPart` objects as they are parsed
   */
  *write(chunk: Uint8Array): Generator<MultipartPart, void, unknown> {
    if (this.#state === MultipartParserStateDone) {
      throw new MultipartParseError('Unexpected data after end of stream')
    }
    if (this.#state === MultipartParserStateEpilogue) return

    let index = 0
    let chunkLength = chunk.length

    if (this.#buffer !== null) {
      if (this.#state === MultipartParserStateBody) {
        let carry = this.#buffer
        let carryResult = this.#analyzeCarryBoundary(carry, chunk)

        if (carryResult.kind === 'none') {
          this.#append(carry)
        } else if (carryResult.kind === 'partial') {
          if (carryResult.start > 0) {
            this.#append(carry.subarray(0, carryResult.start))
          }

          let tailLength = carry.length + chunk.length - carryResult.start
          let tail = new Uint8Array(tailLength)
          let carryTail = carry.subarray(carryResult.start)
          tail.set(carryTail, 0)
          tail.set(chunk, carryTail.length)
          this.#buffer = tail
          return
        } else {
          if (carryResult.start > 0) {
            this.#append(carry.subarray(0, carryResult.start))
          }

          this.#state = MultipartParserStateAfterBoundary

          let carryAfterStart = carry.length - carryResult.start
          index = this.#boundaryLength - carryAfterStart
        }
      } else {
        let newChunk = new Uint8Array(this.#buffer.length + chunkLength)
        newChunk.set(this.#buffer, 0)
        newChunk.set(chunk, this.#buffer.length)
        chunk = newChunk
        chunkLength = chunk.length
      }

      this.#buffer = null
    }

    while (true) {
      if (this.#state === MultipartParserStateBody) {
        if (chunkLength - index < this.#boundaryLength) {
          this.#buffer = chunk.subarray(index)
          break
        }

        let boundaryIndex = this.#findBoundary(chunk, index)
        if (boundaryIndex === -1) {
          // No boundary found, but there may be a partial match at the end of the chunk.
          let partialTailIndex = this.#findPartialTailBoundary(chunk)

          if (partialTailIndex === -1) {
            this.#append(index === 0 ? chunk : chunk.subarray(index))
          } else {
            if (partialTailIndex > index) {
              this.#append(chunk.subarray(index, partialTailIndex))
            }
            this.#buffer = chunk.subarray(partialTailIndex)
          }

          break
        }

        if (boundaryIndex > index) {
          this.#append(chunk.subarray(index, boundaryIndex))
        }

        index = boundaryIndex + this.#boundaryLength

        this.#state = MultipartParserStateAfterBoundary
      }

      if (this.#state === MultipartParserStateAfterBoundary) {
        if (chunkLength - index < 2) {
          this.#buffer = chunk.subarray(index)
          break
        }

        if (chunk[index] === 45 && chunk[index + 1] === 45) {
          index += 2
          this.#state = MultipartParserStateClosingBoundary
          if (this.#currentContent !== null) {
            yield this.#createPart()
          }
        } else {
          this.#state = MultipartParserStateBoundaryPadding
        }
      }

      if (
        this.#state === MultipartParserStateBoundaryPadding ||
        this.#state === MultipartParserStateClosingBoundary
      ) {
        let closing = this.#state === MultipartParserStateClosingBoundary
        while (chunk[index] === 32 || chunk[index] === 9) {
          index++
        }

        if (index === chunkLength || (chunk[index] === 13 && chunkLength - index === 1)) {
          this.#buffer = chunk.subarray(index)
          break
        }

        if (chunk[index] !== 13 || chunk[index + 1] !== 10) {
          throw new MultipartParseError('Invalid multipart boundary ending')
        }

        index += 2 // Skip \r\n after boundary
        this.#state = closing ? MultipartParserStateEpilogue : MultipartParserStateHeader

        if (!closing && this.#currentContent !== null) {
          yield this.#createPart()
        }
        if (closing) break
      }

      if (this.#state === MultipartParserStateHeader) {
        let header = this.#headerReader.read(chunk, index)
        if (header === undefined) break

        this.#currentHeader = header
        this.#currentContent = []
        this.#contentLength = 0

        index = this.#headerReader.nextIndex

        this.#state = MultipartParserStateBody

        continue
      }

      if (this.#state === MultipartParserStateStart) {
        if (chunkLength < this.#openingBoundaryLength) {
          this.#buffer = chunk
          break
        }

        if (this.#atStartOfStream && this.#findOpeningBoundary(chunk) === 0) {
          index = this.#openingBoundaryLength
          this.#state = MultipartParserStateAfterBoundary
          continue
        }

        let boundaryIndex = this.#findBoundary(chunk)
        if (boundaryIndex === -1) {
          // RFC 2046 preamble: keep a tail so the opening boundary can be
          // split across chunks.
          let keep = this.#boundaryLength - 1
          if (chunkLength <= keep) {
            this.#buffer = chunk
          } else {
            this.#atStartOfStream = false
            this.#buffer = chunk.subarray(chunkLength - keep)
          }
          break
        }

        index = boundaryIndex + this.#boundaryLength
        this.#state = MultipartParserStateAfterBoundary
      }
    }
  }

  #append(chunk: Uint8Array): void {
    if (chunk.length === 0) {
      return
    }

    if (this.#contentLength + chunk.length > this.maxFileSize) {
      throw new MaxFileSizeExceededError(this.maxFileSize)
    }

    if (this.#totalContentLength + chunk.length > this.maxTotalSize) {
      throw new MaxTotalSizeExceededError(this.maxTotalSize)
    }

    this.#currentContent!.push(chunk)
    this.#contentLength += chunk.length
    this.#totalContentLength += chunk.length
  }

  #createPart(): MultipartPart {
    if (++this.#partCount > this.maxParts) {
      throw new MaxPartsExceededError(this.maxParts)
    }

    return new MultipartPart(this.#currentHeader!, this.#currentContent!)
  }

  #analyzeCarryBoundary(
    carry: Uint8Array,
    chunk: Uint8Array,
  ): { kind: 'none' } | { kind: 'partial'; start: number } | { kind: 'full'; start: number } {
    let totalLength = carry.length + chunk.length

    for (let start = 0; start < carry.length; ++start) {
      let availableLength = totalLength - start
      let compareLength = Math.min(this.#boundaryLength, availableLength)

      let matched = true
      for (let i = 0; i < compareLength; ++i) {
        let sourceIndex = start + i
        let sourceByte =
          sourceIndex < carry.length ? carry[sourceIndex] : chunk[sourceIndex - carry.length]
        if (sourceByte !== this.#boundaryBytes[i]) {
          matched = false
          break
        }
      }

      if (!matched) {
        continue
      }

      if (availableLength >= this.#boundaryLength) {
        return { kind: 'full', start }
      }

      return { kind: 'partial', start }
    }

    return { kind: 'none' }
  }

  /**
   * Validate completion after all chunks have been written to the parser.
   *
   * Throws if the message is incomplete or its closing delimiter is malformed,
   * even if {@link MultipartParser.write} has already yielded the final part.
   */
  finish(): void {
    if (this.#state === MultipartParserStateClosingBoundary) {
      if (this.#buffer !== null && this.#buffer.length > 0) {
        throw new MultipartParseError('Invalid multipart boundary ending')
      }

      this.#state = MultipartParserStateDone
    }

    if (this.#state === MultipartParserStateEpilogue) {
      this.#state = MultipartParserStateDone
    }
    if (this.#state !== MultipartParserStateDone) {
      throw new MultipartParseError('Multipart stream not finished')
    }
  }
}

let decoder: TextDecoder | undefined

export function decodeUtf8(input: Uint8Array): string {
  decoder ??= new TextDecoder('utf-8', { fatal: true })
  return decoder.decode(input as BufferSource)
}

/**
 * The decoded headers for a multipart part, keyed by lower-case header name.
 */
export interface MultipartHeaders {
  readonly [name: string]: string | undefined
}

export function parseMultipartHeaders(raw: string): MultipartHeaders {
  let headers: Record<string, string> = Object.create(null)

  for (let line of raw.split('\r\n')) {
    let match = line.match(/^([^:]+):(.*)/)
    if (match) {
      let name = match[1].trim().toLowerCase()
      let value = match[2].trim()
      let existingValue = headers[name]
      headers[name] = existingValue === undefined ? value : `${existingValue}, ${value}`
    }
  }

  return Object.freeze(headers)
}

/**
 * A part of a `multipart/*` HTTP message.
 */
export class MultipartPart {
  /**
   * The raw content of this part as an array of `Uint8Array` chunks.
   */
  readonly content: Uint8Array[]

  #header: Uint8Array
  #headers?: MultipartHeaders

  /**
   * @param header The raw header bytes
   * @param content The content chunks
   */
  constructor(header: Uint8Array, content: Uint8Array[]) {
    this.#header = header
    this.content = content
  }

  /**
   * The content of this part as an `ArrayBuffer`.
   */
  get arrayBuffer(): ArrayBuffer {
    return this.bytes.buffer as ArrayBuffer
  }

  /**
   * The content of this part as a single `Uint8Array`. In `multipart/form-data` messages, this is useful
   * for reading the value of files that were uploaded using `<input type="file">` fields.
   */
  get bytes(): Uint8Array {
    let buffer = new Uint8Array(this.size)

    let offset = 0
    for (let chunk of this.content) {
      buffer.set(chunk, offset)
      offset += chunk.length
    }

    return buffer
  }

  /**
   * The decoded headers associated with this part, keyed by lower-case header name.
   */
  get headers(): MultipartHeaders {
    if (!this.#headers) {
      this.#headers = parseMultipartHeaders(decodeUtf8(this.#header))
    }

    return this.#headers
  }

  /**
   * True if this part originated from a file upload.
   */
  get isFile(): boolean {
    return this.filename !== undefined || this.mediaType === 'application/octet-stream'
  }

  /**
   * True if this part originated from a text input field in a form submission.
   */
  get isText(): boolean {
    return !this.isFile
  }

  /**
   * The filename from the part's `Content-Disposition` header, preferring a decoded `filename*`
   * over `filename` when available. This is untrusted client input without filesystem sanitization.
   * Do not use it, or a `File.name` derived from it, directly as a filesystem path. Generate a
   * storage name in your application instead.
   */
  get filename(): string | undefined {
    return ContentDisposition.from(this.headers['content-disposition'] ?? null).preferredFilename
  }

  /**
   * The media type of the part.
   */
  get mediaType(): string | undefined {
    return ContentType.from(this.headers['content-type'] ?? null).mediaType
  }

  /**
   * The name of the part, usually the `name` of the field in the `<form>` that submitted the request.
   */
  get name(): string | undefined {
    return ContentDisposition.from(this.headers['content-disposition'] ?? null).name
  }

  /**
   * The size of the content in bytes.
   */
  get size(): number {
    let size = 0

    for (let chunk of this.content) {
      size += chunk.length
    }

    return size
  }

  /**
   * The content of this part as a string. In `multipart/form-data` messages, this is useful for
   * reading the value of parts that originated from `<input type="text">` fields.
   *
   * Note: Do not use this for binary data, use `part.bytes` or `part.arrayBuffer` instead.
   */
  get text(): string {
    return decodeUtf8(this.bytes)
  }
}
