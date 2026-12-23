import { createContextKey, type Middleware } from '@remix-run/fetch-router'

import { createStyles } from '@remix-run/terminal'

/**
 * Function used to write log messages.
 */
export interface LoggerFunction {
  /**
   * Writes a log message.
   */
  (message: string): void
}

/**
 * Context key used to read the current request logger with `context.get(Logger)`.
 * The `logger()` middleware also installs the logger as `context.logger`.
 */
export const Logger: { defaultValue?: LoggerFunction } = createContextKey<LoggerFunction>()

/**
 * Options for the {@link logger} middleware.
 */
export interface LoggerOptions {
  /**
   * The format to use for log messages.
   *
   * The following tokens are available:
   *
   * - `%date` - The date and time of the request in Apache/nginx log format (dd/Mon/yyyy:HH:mm:ss ±zzzz)
   * - `%dateISO` - The date and time of the request in ISO format
   * - `%duration` - The duration of the request in milliseconds
   * - `%contentLength` - The `Content-Length` header of the response
   * - `%contentType` - The `Content-Type` header of the response
   * - `%host` - The host of the request URL
   * - `%hostname` - The hostname of the request URL
   * - `%method` - The method of the request
   * - `%path` - The pathname + search of the request URL
   * - `%pathname` - The pathname of the request URL
   * - `%port` - The port of the request
   * - `%query` - The query (search) string of the request URL
   * - `%referer` - The `Referer` header of the request
   * - `%search` - The search string of the request URL
   * - `%status` - The status code of the response
   * - `%statusText` - The status text of the response
   * - `%url` - The full URL of the request
   * - `%userAgent` - The `User-Agent` header of the request
   *
   * @default '[%date] %method %path %status %contentLength'
   */
  format?: string
  /**
   * The function to use to log messages.
   *
   * @default console.log
   */
  log?: LoggerFunction
  /**
   * Enables ANSI colors for high-signal log tokens.
   *
   * By default, colors are enabled when terminal color detection allows them. Set this to `false`
   * to opt out or `true` to force colors on. When the `process` global is defined, color
   * detection respects `CI`, `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb`, and TTY output streams.
   *
   * The following tokens are colorized when colors are enabled:
   *
   * - `%method`
   * - `%status`
   * - `%duration`
   * - `%contentLength`
   *
   * @default undefined
   */
  colors?: boolean
}

/**
 * Creates a middleware handler that logs various request/response info.
 *
 * @param options Options for the logger
 * @returns The logger middleware
 */
export function logger(
  options: LoggerOptions = {},
): Middleware<{ key: typeof Logger; value: LoggerFunction; property: 'logger' }> {
  let {
    colors,
    format = '[%date] %method %path %status %contentLength',
    log = console.log,
  } = options
  let colorizer = getColorizer(colors)
  let compiled = compileFormat(format)

  return async (context, next) => {
    context.set(Logger, log, { property: 'logger' })

    let request = context.request
    let url = compiled.needsUrl ? context.url : undefined
    let startTime = compiled.needsStartTime ? Date.now() : 0
    let response = await next()
    let duration = compiled.needsDuration ? Date.now() - startTime : 0
    let startDate = compiled.needsDate ? new Date(startTime) : undefined
    let contentLength = compiled.needsContentLength ? response.headers.get('Content-Length') : null
    let contentLengthValue = contentLength !== null ? parseContentLength(contentLength) : undefined

    let state: FormatState = {
      colorizer,
      contentLength,
      contentLengthValue,
      duration,
      request,
      response,
      startDate,
      url,
    }

    let message = ''
    for (let i = 0; i < compiled.parts.length; i++) {
      let part = compiled.parts[i]
      message += typeof part === 'string' ? part : part(state)
    }

    log(message)

    return response
  }
}

interface FormatState {
  colorizer: Colorizer
  contentLength: string | null
  contentLengthValue: number | undefined
  duration: number
  request: Request
  response: Response
  startDate: Date | undefined
  url: URL | undefined
}

type TokenFormatter = (state: FormatState) => string

const formatTokens: Record<string, TokenFormatter> = Object.assign(Object.create(null), {
  date: (s: FormatState) => formatApacheDate(s.startDate!),
  dateISO: (s: FormatState) => s.startDate!.toISOString(),
  duration: (s: FormatState) => s.colorizer.duration(s.duration),
  contentLength: (s: FormatState) =>
    s.colorizer.contentLength(s.contentLength ?? '-', s.contentLengthValue),
  contentType: (s: FormatState) => s.response.headers.get('Content-Type') ?? '-',
  host: (s: FormatState) => s.url!.host,
  hostname: (s: FormatState) => s.url!.hostname,
  method: (s: FormatState) => s.colorizer.method(s.request.method),
  path: (s: FormatState) => s.url!.pathname + s.url!.search,
  pathname: (s: FormatState) => s.url!.pathname,
  port: (s: FormatState) => s.url!.port,
  protocol: (s: FormatState) => s.url!.protocol,
  query: (s: FormatState) => s.url!.search,
  referer: (s: FormatState) => s.request.headers.get('Referer') ?? '-',
  search: (s: FormatState) => s.url!.search,
  status: (s: FormatState) => s.colorizer.status(s.response.status),
  statusText: (s: FormatState) => s.response.statusText,
  url: (s: FormatState) => s.url!.href,
  userAgent: (s: FormatState) => s.request.headers.get('User-Agent') ?? '-',
})

const urlTokens = new Set([
  'host',
  'hostname',
  'path',
  'pathname',
  'port',
  'protocol',
  'query',
  'search',
  'url',
])

interface CompiledFormat {
  needsContentLength: boolean
  needsDate: boolean
  needsDuration: boolean
  needsStartTime: boolean
  needsUrl: boolean
  parts: Array<string | TokenFormatter>
}

function compileFormat(format: string): CompiledFormat {
  let parts: Array<string | TokenFormatter> = []
  let needsContentLength = false
  let needsDate = false
  let needsDuration = false
  let needsUrl = false

  function pushLiteral(text: string): void {
    if (text.length === 0) return
    if (parts.length > 0 && typeof parts[parts.length - 1] === 'string') {
      parts[parts.length - 1] = (parts[parts.length - 1] as string) + text
    } else {
      parts.push(text)
    }
  }

  let tokenPattern = /%(\w+)/g
  let lastIndex = 0
  let match: RegExpExecArray | null

  while ((match = tokenPattern.exec(format)) !== null) {
    pushLiteral(format.slice(lastIndex, match.index))

    let key = match[1]
    let formatter = formatTokens[key]
    if (formatter === undefined) {
      pushLiteral('-')
    } else {
      if (key === 'date' || key === 'dateISO') needsDate = true
      else if (key === 'duration') needsDuration = true
      else if (key === 'contentLength') needsContentLength = true
      else if (urlTokens.has(key)) needsUrl = true
      parts.push(formatter)
    }

    lastIndex = match.index + match[0].length
  }

  pushLiteral(format.slice(lastIndex))

  return {
    needsContentLength,
    needsDate,
    needsDuration,
    needsStartTime: needsDate || needsDuration,
    needsUrl,
    parts,
  }
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

interface Colorizer {
  contentLength(value: string, bytes: number | undefined): string
  duration(ms: number): string
  method(method: string): string
  status(status: number): string
}

function getColorizer(option: boolean | undefined): Colorizer {
  let styles = createStyles({ colors: option })

  return {
    contentLength(value, bytes) {
      if (!styles.enabled || bytes === undefined) return value
      if (bytes >= 1024 * 1024) return styles.red(value)
      if (bytes >= 100 * 1024) return styles.yellow(value)
      if (bytes >= 1024) return styles.cyan(value)
      return value
    },
    duration(ms) {
      let value = String(ms)
      if (!styles.enabled) return value
      if (ms >= 1000) return styles.red(value)
      if (ms >= 500) return styles.magenta(value)
      if (ms >= 100) return styles.yellow(value)
      return styles.green(value)
    },
    method(method) {
      if (!styles.enabled) return method

      switch (method.toUpperCase()) {
        case 'GET':
        case 'HEAD':
          return styles.green(method)
        case 'POST':
          return styles.cyan(method)
        case 'PUT':
        case 'PATCH':
          return styles.yellow(method)
        case 'DELETE':
          return styles.red(method)
        case 'OPTIONS':
          return styles.magenta(method)
        default:
          return method
      }
    },
    status(status) {
      let value = String(status)
      if (!styles.enabled) return value
      if (status >= 500) return styles.red(value)
      if (status >= 400) return styles.yellow(value)
      if (status >= 300) return styles.cyan(value)
      if (status >= 200) return styles.green(value)
      return value
    },
  }
}

function parseContentLength(value: string | null): number | undefined {
  if (value === null) return undefined

  let bytes = Number(value)
  return Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined
}

/**
 * Formats a date in Apache/nginx log format: "dd/Mon/yyyy:HH:mm:ss ±zzzz"
 * Example: "23/Sep/2025:11:34:12 -0700"
 *
 * @param date The date to format
 * @returns The formatted date string
 */
function formatApacheDate(date: Date): string {
  let day = String(date.getDate()).padStart(2, '0')
  let month = months[date.getMonth()]
  let year = date.getFullYear()
  let hours = String(date.getHours()).padStart(2, '0')
  let minutes = String(date.getMinutes()).padStart(2, '0')
  let seconds = String(date.getSeconds()).padStart(2, '0')

  // Get timezone offset in minutes and convert to ±HHMM format
  let timezoneOffset = date.getTimezoneOffset()
  let sign = timezoneOffset <= 0 ? '+' : '-'
  let offsetHours = String(Math.floor(Math.abs(timezoneOffset) / 60)).padStart(2, '0')
  let offsetMinutes = String(Math.abs(timezoneOffset) % 60).padStart(2, '0')
  let timezone = `${sign}${offsetHours}${offsetMinutes}`

  return `${day}/${month}/${year}:${hours}:${minutes}:${seconds} ${timezone}`
}
