import { readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import type { BrowserHmrData } from './browser-events.ts'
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

interface CodeFrameLine {
  caret?: string
  code: string
  highlighted: boolean
  lineNumber: number
}

interface ParsedStackFrame {
  dim: boolean
  text: string
}

interface FormattedServerError {
  codeFrame?: CodeFrameLine[]
  fallbackDetails?: string
  location?: string
  stackFrames: ParsedStackFrame[]
  summary: string
}

export function formatServerErrorPayload(
  error: HmrServerExitedError,
  cwd: string = process.cwd(),
): { [key: string]: BrowserHmrData } {
  let formatted = formatServerError(error, cwd)
  let errorCode = formatServerExitCode(error)
  if (!formatted) {
    return {
      summary: 'The development server stopped',
      details: 'Check your terminal for error details.',
      errorCode,
    }
  }

  let payload: { [key: string]: BrowserHmrData } = {
    summary: formatted.summary,
    errorCode,
  }
  if (formatted.location) payload.location = formatted.location
  if (formatted.codeFrame) {
    payload.codeFrame = formatted.codeFrame.map((line) => ({
      code: line.code,
      highlighted: line.highlighted,
      lineNumber: line.lineNumber,
      ...(line.caret !== undefined ? { caret: line.caret } : undefined),
    }))
  }
  if (formatted.stackFrames.length > 0) {
    payload.stackFrames = formatted.stackFrames.map((frame) => ({
      dim: frame.dim,
      text: frame.text,
    }))
  }
  if (formatted.fallbackDetails) payload.details = formatted.fallbackDetails
  return payload
}

export function createServerExitedResponse(
  request: Request,
  eventUrl: string | undefined,
  error: HmrServerExitedError,
): Response {
  let recover =
    request.method === 'GET' && eventUrl !== undefined
      ? appendRecoveryQueryParam(eventUrl)
      : undefined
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
      height: 52px;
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
      justify-content: flex-end;
      margin-top: ${hasDetails ? '24px' : '51px'};
      padding-bottom: 16px;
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
    <svg class="icon" viewBox="0 0 44 52" fill="none" aria-hidden="true">
      <path d="M0 0h30l14 14v38H0V0Zm3 3v46h38V17H27V3H3Zm27 0v11h11L30 3Z" fill="currentColor" />
      <rect x="12" y="21" width="3" height="5" fill="currentColor" />
      <rect x="29" y="21" width="3" height="5" fill="currentColor" />
      <path d="M12 37h3v-3h14v3h3v-5h-3v-2H15v2h-3v5Z" fill="currentColor" />
    </svg>
    <h1>The development server stopped</h1>
    <p>${recover ? 'This page will reload automatically when the server is ready.' : 'Fix the error, then try your request again.'}</p>
    ${formatted ? '' : '<p>Check your terminal for error details.</p>'}
    <p class="error-code">${escapeHtml(errorCode)}</p>
    ${formatted ? renderErrorCard(formatted) : ''}
    ${
      request.method === 'GET'
        ? `<div class="nav-wrapper">
      <button type="button" onclick="location.reload()">Reload</button>
    </div>`
        : ''
    }
  </main>
  ${
    recover
      ? `<script>
    let events = new EventSource(${JSON.stringify(recover).replaceAll('<', '\\u003c')})
    events.onmessage = (event) => {
      let { type } = JSON.parse(event.data)
      if (type !== 'server:ready' && type !== 'server:error') return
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

function renderErrorCard(error: FormattedServerError): string {
  let parts: string[] = [
    `<section class="details" aria-label="Server error details">`,
    `  <div class="details-header">`,
    `    <div class="details-summary">${escapeHtml(error.summary)}</div>`,
  ]
  if (error.location) {
    parts.push(`    <div class="details-location">${escapeHtml(error.location)}</div>`)
  }
  parts.push(`  </div>`)

  if (error.codeFrame && error.codeFrame.length > 0) {
    let maxDigits = Math.max(...error.codeFrame.map((line) => String(line.lineNumber).length))
    let gutterStyle = ` style="min-width: calc(${Math.max(3, maxDigits)}ch + 26px)"`
    parts.push(`  <div class="code-frame" role="region" aria-label="Source code frame">`)
    for (let line of error.codeFrame) {
      let lineClass = line.highlighted ? 'code-line code-line-error' : 'code-line'
      parts.push(
        `    <div class="${lineClass}"><span class="code-gutter"${gutterStyle}>${line.lineNumber}</span><span class="code-text">${escapeHtml(line.code)}</span></div>`,
      )
      if (line.caret) {
        parts.push(
          `    <div class="code-line code-line-error"><span class="code-gutter"${gutterStyle}></span><span class="code-caret">${escapeHtml(line.caret)}</span></div>`,
        )
      }
    }
    parts.push(`  </div>`)
  }

  if (error.stackFrames.length > 0) {
    parts.push(
      `  <pre class="stack">${error.stackFrames
        .map((frame) => {
          let cls = frame.dim ? 'stack-frame stack-frame-dim' : 'stack-frame'
          return `<span class="${cls}">${escapeHtml(frame.text)}</span>`
        })
        .join('\n')}</pre>`,
    )
  } else if (error.fallbackDetails) {
    parts.push(`  <pre class="stack">${escapeHtml(error.fallbackDetails)}</pre>`)
  }

  parts.push(`</section>`)
  return parts.join('\n')
}

function formatServerError(
  error: HmrServerExitedError,
  cwd: string = process.cwd(),
): FormattedServerError | undefined {
  let cause = error.cause
  if (!(cause instanceof Error)) return undefined

  let summary = stripAnsi(cause.message ? `${cause.name}: ${cause.message}` : cause.name).trim()
  if (!summary) return undefined

  let rawStack = cause.stack ? stripAnsi(cause.stack).replace(/^\n+|\s+$/g, '') : ''

  let location = extractSourceLocation(rawStack)
  let codeFrame = location ? buildCodeFrame(location) : undefined
  let stackFrames = extractStackFrames(rawStack, cwd)
  appendCauseFrames(cause.cause, cwd, stackFrames)

  let displayLocation = location ? formatDisplayLocation(location, cwd) : undefined

  let fallbackDetails: string | undefined
  if (!codeFrame && stackFrames.length === 0 && rawStack && rawStack !== summary) {
    let lines = rawStack.split('\n')
    if (lines[0]?.trim() === summary) lines.shift()
    else if (lines.at(-1)?.trim() === summary) lines.pop()
    let cleaned = lines.join('\n').replace(/^\n+|\s+$/g, '')
    if (cleaned) fallbackDetails = cleaned
  }

  return {
    summary,
    location: displayLocation,
    codeFrame,
    stackFrames,
    fallbackDetails,
  }
}

function appendCauseFrames(
  cause: unknown,
  cwd: string,
  stackFrames: ParsedStackFrame[],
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
      stackFrames.push({ dim: false, text: `Caused by: ${causeSummary}` })
    }
    if (cause.stack) {
      let causeStack = stripAnsi(cause.stack).replace(/^\n+|\s+$/g, '')
      stackFrames.push(...extractStackFrames(causeStack, cwd))
    }
    appendCauseFrames(cause.cause, cwd, stackFrames, seen, depth + 1)
    return
  }

  let text: string
  try {
    text = stripAnsi(String(cause)).trim()
  } catch {
    return
  }
  if (text) {
    stackFrames.push({ dim: false, text: `Caused by: ${text}` })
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

function extractStackFrames(stack: string, cwd: string): ParsedStackFrame[] {
  if (!stack) return []

  let frames: ParsedStackFrame[] = []
  for (let rawLine of stack.split('\n')) {
    if (!/^\s*at\s+/.test(rawLine)) continue
    let match = stackFrameWithParensRE.exec(rawLine)
    if (match) {
      let [, prefix, rawFile, line, column, suffix] = match
      let normalized = normalizeSourceFilePath(rawFile!)
      let dim = !normalized || isInternalOrExternalFile(normalized)
      let displayFile = normalized ? formatDisplayPath(normalized, cwd) : rawFile!
      frames.push({
        dim,
        text: `${prefix}${displayFile}:${line}:${column}${suffix}`,
      })
      continue
    }

    let bareMatch = stackFrameBareRE.exec(rawLine)
    if (bareMatch) {
      let [, prefix, rawFile, line, column] = bareMatch
      let normalized = normalizeSourceFilePath(rawFile!)
      let dim = !normalized || isInternalOrExternalFile(normalized)
      let displayFile = normalized ? formatDisplayPath(normalized, cwd) : rawFile!
      frames.push({
        dim,
        text: `${prefix}${displayFile}:${line}:${column}`,
      })
      continue
    }

    frames.push({
      dim: isInternalStackText(rawLine),
      text: rawLine,
    })
  }
  return frames
}

function buildCodeFrame(location: SourceLocation): CodeFrameLine[] | undefined {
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
  let frameLines: CodeFrameLine[] = []

  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    let rawLine = sourceLines[lineNumber - 1] ?? ''
    let highlighted = lineNumber === targetLine
    let { code, caretColumn } = formatCodeLine(rawLine, highlighted ? location.column : undefined)
    let caret =
      highlighted && caretColumn !== undefined
        ? `${' '.repeat(Math.max(0, caretColumn - 1))}^`
        : undefined
    frameLines.push({
      lineNumber,
      code,
      highlighted,
      caret,
    })
  }

  return frameLines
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

function isInternalStackText(line: string): boolean {
  return (
    line.includes('node:') ||
    line.includes('bun:') ||
    line.includes('native:') ||
    line.includes('/node_modules/') ||
    line.includes('\\node_modules\\')
  )
}

function formatDisplayPath(filePath: string, cwd: string): string {
  let rel = path.relative(cwd, filePath)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replaceAll('\\', '/')
  }
  return filePath.replaceAll('\\', '/')
}

function formatDisplayLocation(location: SourceLocation, cwd: string): string {
  let displayFile = formatDisplayPath(location.file, cwd)
  if (location.column !== undefined) {
    return `${displayFile}:${location.line}:${location.column}`
  }
  return `${displayFile}:${location.line}`
}

function formatServerExitCode(error: HmrServerExitedError): string {
  if (error.signal !== null) return `HTTP ERROR 503 · SIGNAL ${error.signal}`
  if (error.exitCode !== null) return `HTTP ERROR 503 · EXIT CODE ${error.exitCode}`
  return 'HTTP ERROR 503'
}

function appendRecoveryQueryParam(eventUrl: string): string {
  let hashIndex = eventUrl.indexOf('#')
  let base = hashIndex === -1 ? eventUrl : eventUrl.slice(0, hashIndex)
  let hash = hashIndex === -1 ? '' : eventUrl.slice(hashIndex)
  let separator = base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?'
  return `${base}${separator}recovery=${hash}`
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
