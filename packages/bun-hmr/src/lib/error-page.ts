import { readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import type { BrowserHmrData, HmrEventPayload } from './browser-events.ts'
import type { HmrServerExitedError } from './runner.ts'

const maxCodeFrameFileBytes = 2 * 1024 * 1024
const maxDisplayLineLength = 120
const codeFrameContextLines = 3
const ansiEscapeRE = new RegExp(
  `${String.fromCharCode(27)}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${String.fromCharCode(7)}]*(?:${String.fromCharCode(7)}|${String.fromCharCode(27)}\\\\))`,
  'g',
)
const oxcLocationRE = /,-\[(.+):(\d+):(\d+)\]/
const stackFrameWithParensRE = /^(\s*at\s+.+?\s+\()(.+):(\d+):(\d+)(\))\s*$/
const stackFrameBareRE = /^(\s*at\s+)(.+):(\d+):(\d+)\s*$/
const nodeHeaderLocationRE = /^((?:file:\/\/)?[^\n]+):(\d+)\s*$/

interface SourceLocation {
  column?: number
  file: string
  line: number
}

interface HmrErrorFrame {
  column?: number
  line: number
  lines: Array<{
    number: number
    text: string
  }>
}

interface HmrErrorLocation {
  column?: number
  file: string
  line?: number
}

export interface HmrError {
  frame?: HmrErrorFrame
  loc?: HmrErrorLocation
  message: string
  name?: string
  stack?: string
}

export function formatServerErrorEvent(
  error: HmrServerExitedError,
  cwd: string = process.cwd(),
  generation?: number,
): HmrEventPayload {
  let formatted = formatServerError(error, cwd)
  let payload: HmrEventPayload = {
    type: 'server:error',
    exitCode: error.exitCode,
    signal: error.signal,
  }
  if (generation !== undefined) payload.generation = generation
  if (formatted) payload.error = serializeHmrError(formatted)
  return payload
}

function serializeHmrError(error: HmrError): { [key: string]: BrowserHmrData } {
  let payload: { [key: string]: BrowserHmrData } = {
    message: error.message,
  }
  if (error.name !== undefined) payload.name = error.name
  if (error.loc !== undefined) {
    payload.loc = {
      file: error.loc.file,
      ...(error.loc.line !== undefined ? { line: error.loc.line } : undefined),
      ...(error.loc.column !== undefined ? { column: error.loc.column } : undefined),
    }
  }
  if (error.frame !== undefined) {
    payload.frame = {
      line: error.frame.line,
      ...(error.frame.column !== undefined ? { column: error.frame.column } : undefined),
      lines: error.frame.lines.map((line) => ({
        number: line.number,
        text: line.text,
      })),
    }
  }
  if (error.stack !== undefined) payload.stack = error.stack
  return payload
}

export function createServerExitedResponse(
  request: Request,
  eventUrl: string | undefined,
  error: HmrServerExitedError,
  generation?: number,
): Response {
  let recover = request.method === 'GET' ? eventUrl : undefined
  let formatted = formatServerError(error)
  let errorCode = formatServerExitCode(error)
  let hasDetails = formatted !== undefined
  return new Response(
    request.method === 'HEAD'
      ? null
      : `<!doctype html>
<html lang="en" data-remix-hmr-error>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>The development server stopped</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #ffffff;
      --heading: #202124;
      --fg: #202124;
      --text: #5f6368;
      --dim: #80868b;
      --surface: #f8f9fa;
      --surface-header: #f1f3f4;
      --border: #dadce0;
      --error: #d93025;
      --error-bg: rgba(217, 48, 37, 0.08);
      --file: #1a73e8;
      --button-bg: #1a73e8;
      --button-bg-hover: #1b66c9;
      --button-bg-active: #1967d2;
      --button-shadow-hover: 0 1px 2px rgba(60, 64, 67, 0.3), 0 1px 3px 1px rgba(60, 64, 67, 0.15);
      --button-fg: #ffffff;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #202124;
        --heading: #9aa0a6;
        --fg: #e8eaed;
        --text: #9aa0a6;
        --dim: #7c8187;
        --surface: #292a2d;
        --surface-header: #303134;
        --border: #3c4043;
        --error: #f28b82;
        --error-bg: rgba(242, 139, 130, 0.12);
        --file: #8ab4f8;
        --button-bg: #8ab4f8;
        --button-bg-hover: #93baf9;
        --button-bg-active: #81a2d0;
        --button-shadow-hover: none;
        --button-fg: #202124;
      }
    }
    * { box-sizing: border-box; }
    html {
      -webkit-text-size-adjust: 100%;
    }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--text);
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 15px;
      line-height: 24px;
      word-wrap: break-word;
    }
    main {
      margin: ${hasDetails ? '8vh' : '14vh'} auto 0;
      padding: 0 24px 48px;
      max-width: ${hasDetails ? '728px' : '648px'};
      width: 100%;
    }
    .icon {
      display: block;
      width: 44px;
      height: 44px;
      margin: 0 0 ${hasDetails ? '24px' : '40px'};
      color: var(--text);
    }
    h1 {
      margin: 0 0 16px;
      color: var(--heading);
      font-size: 24px;
      font-weight: 400;
      line-height: 30px;
    }
    p {
      margin: 0 0 12px;
      color: var(--text);
    }
    .error-code {
      margin: 12px 0 0;
      font-size: 12px;
      line-height: 24px;
      text-transform: uppercase;
      color: var(--text);
    }
    .details {
      margin: 28px 0 0;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--surface);
      overflow: hidden;
    }
    .details-header {
      padding: 12px 16px;
      background: var(--surface-header);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      line-height: 1.5;
      max-height: 180px;
      overflow-y: auto;
    }
    .details-summary {
      font-weight: 600;
      color: var(--error);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
    .details-location {
      margin-top: 2px;
      font-size: 12px;
      color: var(--file);
      overflow-wrap: anywhere;
    }
    .code-frame {
      margin: 0;
      padding: 8px 0;
      border-top: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 13px;
      line-height: 1.55;
      overflow-x: auto;
      -webkit-overflow-scrolling: touch;
    }
    .code-line {
      display: flex;
      padding: 0 16px 0 0;
      min-width: max-content;
    }
    .code-line-error {
      background: var(--error-bg);
      box-shadow: inset 3px 0 0 var(--error);
    }
    .code-gutter {
      flex: none;
      min-width: 52px;
      padding: 0 12px 0 14px;
      text-align: right;
      color: var(--dim);
      user-select: none;
    }
    .code-line-error .code-gutter {
      color: var(--error);
      font-weight: 600;
    }
    .code-text {
      white-space: pre;
      color: var(--fg);
    }
    .code-caret {
      white-space: pre;
      color: var(--error);
      font-weight: 700;
    }
    .stack {
      margin: 0;
      padding: 12px 16px;
      border-top: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 12.5px;
      line-height: 1.6;
      max-height: 320px;
      overflow: auto;
      -webkit-overflow-scrolling: touch;
      white-space: pre;
    }
    .stack-frame {
      color: var(--fg);
    }
    .stack-frame-dim {
      color: var(--dim);
    }
    .nav-wrapper {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-top: ${hasDetails ? '24px' : '51px'};
      padding-bottom: 16px;
    }
    .brand {
      display: block;
      width: 28px;
      height: 12px;
      color: var(--dim);
    }
    button {
      appearance: none;
      border: 0;
      border-radius: 20px;
      padding: 8px 16px;
      background: var(--button-bg);
      color: var(--button-fg);
      font-family: inherit;
      font-size: 13px;
      font-weight: 500;
      line-height: 16px;
      cursor: pointer;
      user-select: none;
      transition: background-color 150ms cubic-bezier(0.4, 0, 0.2, 1),
        box-shadow 150ms cubic-bezier(0.4, 0, 0.2, 1);
    }
    button:hover {
      background: var(--button-bg-hover);
      box-shadow: var(--button-shadow-hover);
    }
    button:active {
      background: var(--button-bg-active);
      box-shadow: none;
    }
    button:focus-visible {
      outline: 2px solid var(--button-bg);
      outline-offset: 2px;
    }
    @media (max-width: 700px) {
      main {
        padding: 0 10% 48px;
      }
    }
    @media (max-width: 420px) {
      main {
        margin-top: 8vh;
        padding: 0 24px 96px;
      }
      .icon {
        margin-bottom: 28px;
      }
      .code-frame,
      .details-header {
        font-size: 12px;
      }
      .code-gutter {
        width: 40px;
        padding: 0 8px 0 10px;
      }
      .stack {
        font-size: 11.5px;
      }
      .nav-wrapper {
        position: fixed;
        bottom: 0;
        left: 0;
        right: 0;
        margin: 0;
        padding: 16px 24px calc(16px + env(safe-area-inset-bottom, 0px));
        background: var(--bg);
        box-shadow: 0 -12px 24px var(--bg);
        z-index: 2;
      }
      .nav-wrapper .brand {
        display: none;
      }
      button {
        width: 100%;
        padding: 14px 24px;
        border-radius: 24px;
        font-size: 14px;
      }
    }
    @media (max-height: 560px) and (min-width: 421px) {
      main {
        margin-top: 6vh;
      }
    }
  </style>
</head>
<body>
  <main>
    <svg class="icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" stroke="currentColor" stroke-width="1.5" />
      <path d="M12 7.5v5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
      <circle cx="12" cy="16.5" r="1.15" fill="currentColor" />
    </svg>
    <h1>The development server stopped</h1>
    <p>${recover ? 'This page will reload automatically when the server is ready.' : 'Fix the error, then try your request again.'}</p>
    ${formatted ? '' : '<p>Check your terminal for error details.</p>'}
    <p class="error-code">${escapeHtml(errorCode)}</p>
    ${formatted ? renderErrorCard(formatted) : ''}
    <div class="nav-wrapper">
      <svg class="brand" viewBox="0 0 37 16" fill="none" aria-hidden="true">
        <path d="M30.3037 0.0117188L30.3027 0.0126953C34.5368 0.0126953 37.462 1.91275 36.8369 4.25684L36.4131 5.84473C35.7873 8.18872 31.8482 10.0889 27.6143 10.0889H27.1816L36.0752 15.9209H21.7959L14.6064 10.3711C14.3186 10.1865 13.984 10.0889 13.6426 10.0889H1.62402L2.75586 5.84375H23.8076C24.599 5.84375 25.3361 5.48816 25.4531 5.0498C25.57 4.61149 25.0232 4.25586 24.2314 4.25586H3.17969L4.31152 0.0117188H30.3037ZM11.6143 11.5537C12.0129 11.5539 12.3032 11.9335 12.2002 12.3203L11.2402 15.9199H0.0683594L1.23242 11.5537H11.6143Z" fill="currentColor" />
      </svg>${
        request.method === 'GET'
          ? `\n      <button type="button" onclick="location.reload()">Reload</button>`
          : ''
      }
    </div>
  </main>
  ${
    recover
      ? `<script>
    let events = new EventSource(${JSON.stringify(recover).replaceAll('<', '\\u003c')})
    let currentGeneration = ${JSON.stringify(generation ?? null)}
    events.onmessage = (event) => {
      let payload = JSON.parse(event.data)
      if (
        payload.type !== 'server:ready' &&
        (payload.type !== 'server:error' ||
          payload.generation === undefined ||
          payload.generation === currentGeneration)
      ) {
        return
      }
      events.close()
      location.reload()
    }
    window.addEventListener('pagehide', () => events.close(), { once: true })
  </script>`
      : ''
  }
</body>
</html>`,
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  )
}

function renderErrorCard(error: HmrError): string {
  let summary = formatErrorSummary(error)
  let location = error.loc ? formatLocationText(error.loc) : undefined
  let parts: string[] = [
    `<section class="details" aria-label="Server error details">`,
    `  <div class="details-header">`,
    `    <div class="details-summary">${escapeHtml(summary)}</div>`,
  ]
  if (location) {
    parts.push(`    <div class="details-location">${escapeHtml(location)}</div>`)
  }
  parts.push(`  </div>`)

  if (error.frame && error.frame.lines.length > 0) {
    let maxDigits = Math.max(...error.frame.lines.map((line) => String(line.number).length))
    let gutterStyle = ` style="min-width: calc(${Math.max(3, maxDigits)}ch + 26px)"`
    let caret =
      typeof error.frame.column === 'number' && error.frame.column > 0
        ? `${' '.repeat(error.frame.column - 1)}^`
        : undefined
    parts.push(`  <div class="code-frame" role="region" aria-label="Source code frame">`)
    for (let line of error.frame.lines) {
      let highlighted = line.number === error.frame.line
      let lineClass = highlighted ? 'code-line code-line-error' : 'code-line'
      parts.push(
        `    <div class="${lineClass}"><span class="code-gutter"${gutterStyle}>${line.number}</span><span class="code-text">${escapeHtml(line.text)}</span></div>`,
      )
      if (highlighted && caret) {
        parts.push(
          `    <div class="code-line code-line-error"><span class="code-gutter"${gutterStyle}></span><span class="code-caret">${escapeHtml(caret)}</span></div>`,
        )
      }
    }
    parts.push(`  </div>`)
  }

  if (error.stack) {
    parts.push(
      `  <pre class="stack">${error.stack
        .split('\n')
        .map((line) => {
          let cls = isDimStackLine(line) ? 'stack-frame stack-frame-dim' : 'stack-frame'
          return `<span class="${cls}">${escapeHtml(line)}</span>`
        })
        .join('\n')}</pre>`,
    )
  }

  parts.push(`</section>`)
  return parts.join('\n')
}

function formatErrorSummary(error: HmrError): string {
  if (error.name && error.message) return `${error.name}: ${error.message}`
  return error.message || error.name || 'An error occurred'
}

function formatLocationText(loc: HmrErrorLocation): string {
  if (loc.line !== undefined) {
    return loc.column !== undefined
      ? `${loc.file}:${loc.line}:${loc.column}`
      : `${loc.file}:${loc.line}`
  }
  return loc.file
}

function formatServerError(
  error: HmrServerExitedError,
  cwd: string = process.cwd(),
): HmrError | undefined {
  let cause = error.cause
  if (!(cause instanceof Error)) return undefined

  let name = stripAnsi(cause.name || 'Error').trim() || 'Error'
  let message = stripAnsi(cause.message ?? '').trim()
  let summary = message ? `${name}: ${message}` : name
  if (!summary) return undefined

  let rawStack = cause.stack ? stripAnsi(cause.stack).replace(/^\n+|\s+$/g, '') : ''

  let location = extractSourceLocation(rawStack)
  let frame = location ? buildCodeFrame(location) : undefined
  let stackLines = extractStackLines(rawStack, cwd)
  appendCauseLines(cause.cause, cwd, stackLines)

  let loc: HmrErrorLocation | undefined = location
    ? {
        file: formatDisplayPath(location.file, cwd),
        line: location.line,
        ...(location.column !== undefined ? { column: location.column } : undefined),
      }
    : undefined

  let stack: string | undefined
  if (stackLines.length > 0) {
    stack = stackLines.join('\n')
  } else if (!frame && rawStack && rawStack !== summary) {
    let lines = rawStack.split('\n')
    if (lines[0]?.trim() === summary) lines.shift()
    else if (lines.at(-1)?.trim() === summary) lines.pop()
    let cleaned = lines.join('\n').replace(/^\n+|\s+$/g, '')
    if (cleaned) stack = cleaned
  }

  return {
    name,
    message,
    ...(loc ? { loc } : undefined),
    ...(frame ? { frame } : undefined),
    ...(stack ? { stack } : undefined),
  }
}

function appendCauseLines(
  cause: unknown,
  cwd: string,
  stackLines: string[],
  seen = new Set<unknown>(),
  depth = 0,
): void {
  if (cause === undefined || cause === null || depth >= 4 || seen.has(cause)) return
  seen.add(cause)

  if (cause instanceof Error) {
    let causeSummary = stripAnsi(
      cause.message ? `${cause.name}: ${cause.message}` : cause.name,
    ).trim()
    if (causeSummary) {
      stackLines.push(`Caused by: ${causeSummary}`)
    }
    if (cause.stack) {
      let causeStack = stripAnsi(cause.stack).replace(/^\n+|\s+$/g, '')
      stackLines.push(...extractStackLines(causeStack, cwd))
    }
    appendCauseLines(cause.cause, cwd, stackLines, seen, depth + 1)
    return
  }

  let text: string
  try {
    text = stripAnsi(String(cause)).trim()
  } catch {
    return
  }
  if (text) {
    stackLines.push(`Caused by: ${text}`)
  }
}

function extractSourceLocation(stack: string): SourceLocation | undefined {
  if (!stack) return undefined

  let oxcMatch = oxcLocationRE.exec(stack)
  if (oxcMatch) {
    let file = normalizeSourceFilePath(oxcMatch[1]!)
    let line = Number.parseInt(oxcMatch[2]!, 10)
    let column = Number.parseInt(oxcMatch[3]!, 10)
    if (file && Number.isFinite(line) && line > 0) {
      return { file, line, column: Number.isFinite(column) && column > 0 ? column : undefined }
    }
  }

  let lines = stack.split('\n')
  let firstLineMatch = nodeHeaderLocationRE.exec(lines[0] ?? '')
  if (firstLineMatch) {
    let file = normalizeSourceFilePath(firstLineMatch[1]!)
    let line = Number.parseInt(firstLineMatch[2]!, 10)
    if (file && !isInternalOrExternalFile(file) && Number.isFinite(line) && line > 0) {
      let caretLine = lines[2]
      let caretIndex = caretLine ? caretLine.indexOf('^') : -1
      return { file, line, column: caretIndex >= 0 ? caretIndex + 1 : undefined }
    }
  }

  for (let rawLine of lines) {
    let match = stackFrameWithParensRE.exec(rawLine) ?? stackFrameBareRE.exec(rawLine)
    if (!match) continue
    let rawFile = match[2]!
    let line = Number.parseInt(match[3]!, 10)
    let column = Number.parseInt(match[4]!, 10)
    let file = normalizeSourceFilePath(rawFile)
    if (!file || isInternalOrExternalFile(file)) continue
    if (Number.isFinite(line) && line > 0) {
      return { file, line, column: Number.isFinite(column) && column > 0 ? column : undefined }
    }
  }

  return undefined
}

function extractStackLines(stack: string, cwd: string): string[] {
  if (!stack) return []

  let lines: string[] = []
  for (let rawLine of stack.split('\n')) {
    if (!/^\s*at\s+/.test(rawLine)) continue
    let match = stackFrameWithParensRE.exec(rawLine)
    if (match) {
      let [, prefix, rawFile, line, column, suffix] = match
      let normalized = normalizeSourceFilePath(rawFile!)
      let displayFile = normalized ? formatDisplayPath(normalized, cwd) : rawFile!
      lines.push(`${prefix}${displayFile}:${line}:${column}${suffix}`)
      continue
    }

    let bareMatch = stackFrameBareRE.exec(rawLine)
    if (bareMatch) {
      let [, prefix, rawFile, line, column] = bareMatch
      let normalized = normalizeSourceFilePath(rawFile!)
      let displayFile = normalized ? formatDisplayPath(normalized, cwd) : rawFile!
      lines.push(`${prefix}${displayFile}:${line}:${column}`)
      continue
    }

    lines.push(rawLine)
  }
  return lines
}

function buildCodeFrame(location: SourceLocation): HmrErrorFrame | undefined {
  let source: string
  try {
    let stats = statSync(location.file)
    if (!stats.isFile() || stats.size > maxCodeFrameFileBytes) return undefined
    source = readFileSync(location.file, 'utf8')
  } catch {
    return undefined
  }

  let sourceLines = source.split(/\r?\n/)
  let targetLine = location.line
  if (targetLine < 1 || targetLine > sourceLines.length + 1) return undefined

  let startLine = Math.max(1, targetLine - codeFrameContextLines)
  let endLine = Math.min(
    Math.max(sourceLines.length, targetLine),
    targetLine + codeFrameContextLines,
  )
  let lines: HmrErrorFrame['lines'] = []
  let frameColumn: number | undefined

  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    let rawLine = sourceLines[lineNumber - 1] ?? ''
    let isTarget = lineNumber === targetLine
    let { code, caretColumn } = formatCodeLine(rawLine, isTarget ? location.column : undefined)
    if (isTarget) frameColumn = caretColumn
    lines.push({
      number: lineNumber,
      text: code,
    })
  }

  return {
    line: targetLine,
    ...(frameColumn !== undefined ? { column: frameColumn } : undefined),
    lines,
  }
}

function formatCodeLine(
  rawLine: string,
  column: number | undefined,
): { caretColumn: number | undefined; code: string } {
  let expanded = ''
  let expandedColumn: number | undefined
  let targetCol = column !== undefined && column > 0 ? column : undefined

  for (let index = 0; index < rawLine.length; index++) {
    if (targetCol !== undefined && index + 1 === targetCol) {
      expandedColumn = expanded.length + 1
    }
    expanded += rawLine[index] === '\t' ? '  ' : rawLine[index]
  }
  if (targetCol !== undefined && expandedColumn === undefined) {
    expandedColumn = expanded.length + 1
  }

  if (expanded.length <= maxDisplayLineLength) {
    return { code: expanded, caretColumn: expandedColumn }
  }

  let focus = expandedColumn !== undefined ? expandedColumn - 1 : 0
  let half = Math.floor(maxDisplayLineLength / 2)
  let sliceStart = Math.max(0, focus - half)
  if (sliceStart + maxDisplayLineLength > expanded.length) {
    sliceStart = Math.max(0, expanded.length - maxDisplayLineLength)
  }
  let hasPrefix = sliceStart > 0
  let hasSuffix = sliceStart + maxDisplayLineLength < expanded.length
  let sliceLen = maxDisplayLineLength - (hasPrefix ? 3 : 0) - (hasSuffix ? 3 : 0)
  let code =
    (hasPrefix ? '...' : '') +
    expanded.slice(sliceStart, sliceStart + sliceLen) +
    (hasSuffix ? '...' : '')
  let caretColumn =
    expandedColumn !== undefined ? expandedColumn - sliceStart + (hasPrefix ? 3 : 0) : undefined
  return { code, caretColumn }
}

function normalizeSourceFilePath(rawFile: string): string | undefined {
  let cleaned = rawFile.trim()
  if (
    !cleaned ||
    cleaned.startsWith('node:') ||
    cleaned.startsWith('bun:') ||
    cleaned === 'native' ||
    cleaned === '<anonymous>'
  ) {
    return undefined
  }

  if (cleaned.startsWith('remix-bun-hmr:')) {
    cleaned = cleaned.slice('remix-bun-hmr:'.length)
  }

  if (cleaned.startsWith('file://')) {
    try {
      let url = new URL(cleaned)
      url.search = ''
      url.hash = ''
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }

  let queryIndex = cleaned.indexOf('?')
  if (queryIndex !== -1) cleaned = cleaned.slice(0, queryIndex)

  return path.isAbsolute(cleaned) ? cleaned : undefined
}

function isInternalOrExternalFile(filePath: string): boolean {
  let normalized = filePath.replaceAll('\\', '/')
  return normalized.includes('/node_modules/')
}

function isDimStackLine(line: string): boolean {
  if (!/^\s*at\s+/.test(line)) return false
  if (
    line.includes('node:') ||
    line.includes('bun:') ||
    line.includes('native:') ||
    line.includes('(native)') ||
    line.includes('(<anonymous>)') ||
    line.includes('/node_modules/') ||
    line.includes('\\node_modules\\')
  ) {
    return true
  }
  return /(?:\s|\()(?:file:\/\/|\/|[a-zA-Z]:\\)/.test(line)
}

function formatDisplayPath(filePath: string, cwd: string): string {
  let rel = path.relative(cwd, filePath)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replaceAll('\\', '/')
  }
  return filePath.replaceAll('\\', '/')
}

function formatServerExitCode(error: HmrServerExitedError): string {
  if (error.signal !== null) return `HTTP ERROR 503 · SIGNAL ${error.signal}`
  if (error.exitCode !== null) return `HTTP ERROR 503 · EXIT CODE ${error.exitCode}`
  return 'HTTP ERROR 503'
}

function stripAnsi(value: string): string {
  return value.replace(ansiEscapeRE, '')
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
