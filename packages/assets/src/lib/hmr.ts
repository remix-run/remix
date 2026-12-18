import { readFileSync, statSync } from 'node:fs'
import * as path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { isAssetServerCompilationError } from './compilation-error.ts'

/** Structured error payload sent over the HMR event stream. */
export interface HmrError {
  /** Optional source code excerpt surrounding the error location. */
  frame?: {
    /** 1-based column within the displayed error line text. */
    column?: number
    /** 1-based line number of the error line. */
    line: number
    /** Displayed source lines surrounding the error. */
    lines: Array<{
      number: number
      text: string
    }>
  }
  /** Optional workspace-relative source location. */
  loc?: {
    column?: number
    file: string
    line?: number
  }
  /** Error message. */
  message: string
  /** Optional error name, such as `SyntaxError` or `CSSSyntaxError`. */
  name?: string
  /** Optional cleaned stack trace or fallback diagnostic details. */
  stack?: string
}

/**
 * Messages consumed by the browser HMR client.
 *
 * Server runtimes use `server:update` to request reconciliation with freshly rendered server
 * output and `server:error` when the child server exits unexpectedly. Asset tooling uses
 * `browser:update` for updates accepted by JavaScript or CSS boundaries, `browser:error` when
 * client compilation fails, and falls back to `browser:reload` when the page must reload.
 */
export type HmrPayload =
  | {
      /** Indicates that the supervised server is ready to handle requests. */
      type: 'server:ready'
    }
  | {
      /** Indicates that server-rendered output may have changed. */
      type: 'server:update'
    }
  | {
      /** Structured error details from a crashed server child process, when captured. */
      error?: HmrError
      /** Exit code reported by the child process, or `null` if terminated by a signal. */
      exitCode: number | null
      /** Server generation in which the crash occurred. */
      generation?: number
      /** Signal that terminated the child process, or `null` if it exited with a code. */
      signal: string | null
      /** Indicates that the supervised server exited unexpectedly. */
      type: 'server:error'
    }
  | {
      /** Accepted dependency URL when the failing update targets an accepted JS boundary. */
      acceptedPath?: string
      /** Structured compilation error details from the asset pipeline. */
      error: HmrError
      /** Public URL of the asset whose compilation failed, when known. */
      path?: string
      /** Indicates that a browser asset failed to compile during HMR. */
      type: 'browser:error'
    }
  | {
      /** JavaScript and CSS modules that the browser should update. */
      updates: Array<
        | {
            /** Importing module whose dependency-accept handler accepts this update. */
            acceptedPath?: string
            /** Import map entries required before this update can be evaluated. */
            importMap?: {
              imports: Record<string, string>
              scopes?: Record<string, Record<string, string>>
            }
            /** Public URL of the changed JavaScript module. */
            path: string
            /** Identifies a JavaScript module update. */
            type: 'js'
          }
        | {
            /** Public URL of the changed stylesheet. */
            path: string
            /** Identifies a stylesheet update. */
            type: 'css'
          }
      >
      /** Update time used to bypass browser module and stylesheet caches. */
      timestamp: number
      /** Indicates that the listed browser modules should update in place. */
      type: 'browser:update'
    }
  | {
      /** Indicates that no HMR boundary accepted the change and the page must reload. */
      type: 'browser:reload'
    }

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

export function formatAssetErrorPayload(
  error: unknown,
  rootDir: string,
  fallbackFilePath?: string,
): HmrError {
  let displayRoot = getDisplayRoot(rootDir, fallbackFilePath)
  let isCompilationError = isAssetServerCompilationError(error)
  let cause =
    isAssetServerCompilationError(error) && error.cause !== undefined ? error.cause : error

  if (isLightningCssError(cause)) {
    let file =
      typeof cause.fileName === 'string' && path.isAbsolute(cause.fileName)
        ? cause.fileName
        : fallbackFilePath
    let line = cause.loc?.line
    let column = cause.loc?.column
    let location =
      file && typeof line === 'number' && line > 0
        ? { file, line, column: typeof column === 'number' && column > 0 ? column : undefined }
        : undefined
    let message = stripAnsi(cause.message).trim()
    let frame = location ? buildCodeFrame(location) : undefined
    let loc = location ? toErrorLocation(location, displayRoot) : undefined
    return {
      name: 'CSSSyntaxError',
      message,
      ...(loc ? { loc } : undefined),
      ...(frame ? { frame } : undefined),
    }
  }

  // Handle structured compilation errors (unresolved imports, disallowed files, etc.) without
  // leaking internal asset-server stack frames or showing compilation-error.ts as user code.
  if (isAssetServerCompilationError(error) && (!error.cause || !(error.cause instanceof Error))) {
    let message = shortenPathsInMessage(stripAnsi(error.message).trim(), displayRoot, rootDir)
    let file = extractFileFromCompilationMessage(error.message) ?? fallbackFilePath
    let location = file ? findSpecifierLocationInFile(file, error.message) : undefined
    let frame = location ? buildCodeFrame(location) : undefined
    let loc = location
      ? toErrorLocation(location, displayRoot)
      : file
        ? { file: formatDisplayPath(file, displayRoot) }
        : undefined
    return {
      message,
      ...(loc ? { loc } : undefined),
      ...(frame ? { frame } : undefined),
    }
  }

  let primaryError = cause instanceof Error ? cause : error instanceof Error ? error : undefined
  let name = primaryError ? stripAnsi(primaryError.name || 'Error').trim() || 'Error' : undefined
  let message = primaryError
    ? stripAnsi(primaryError.message ?? '').trim()
    : stripAnsi(String(error)).trim() || 'Build error'
  let summary = name && message ? `${name}: ${message}` : message || name || 'Build error'

  let rawStack = primaryError?.stack ? stripAnsi(primaryError.stack).replace(/^\n+|\s+$/g, '') : ''
  let location = extractSourceLocation(rawStack)
  let frame = location ? buildCodeFrame(location) : undefined
  let stackLines = isCompilationError ? [] : extractStackLines(rawStack, displayRoot)
  let loc = location
    ? toErrorLocation(location, displayRoot)
    : fallbackFilePath
      ? { file: formatDisplayPath(fallbackFilePath, displayRoot) }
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
    ...(name ? { name } : undefined),
    message,
    ...(loc ? { loc } : undefined),
    ...(frame ? { frame } : undefined),
    ...(stack ? { stack } : undefined),
  }
}

function getDisplayRoot(rootDir: string, filePath?: string): string {
  let cwd = process.cwd()
  if (filePath) {
    let relFromCwd = path.relative(cwd, filePath)
    if (relFromCwd && !relFromCwd.startsWith('..') && !path.isAbsolute(relFromCwd)) {
      return cwd
    }
  }
  return rootDir
}

function shortenPathsInMessage(message: string, displayRoot: string, rootDir: string): string {
  let prefixes = [...new Set([displayRoot, rootDir])]
    .map((dir) => dir.replaceAll('\\', '/').replace(/\/+$/, '') + '/')
    .sort((a, b) => b.length - a.length)
  let result = message.replaceAll('\\', '/')
  for (let prefix of prefixes) {
    result = result.replaceAll(prefix, '')
  }
  return result
}

function extractFileFromCompilationMessage(message: string): string | undefined {
  let inMatch = /\bin\s+((?:[a-zA-Z]:\\|\/)[^\s,;:"']+)/.exec(message)
  if (inMatch && inMatch[1]) return inMatch[1].replace(/\.+$/, '')
  return undefined
}

function findSpecifierLocationInFile(
  file: string,
  message: string,
): { column?: number; file: string; line: number } | undefined {
  let specifierMatch = /"([^"]+)"/.exec(message)
  if (!specifierMatch || !specifierMatch[1]) return undefined
  let specifier = specifierMatch[1]

  let source: string
  try {
    let stats = statSync(file)
    if (!stats.isFile() || stats.size > maxCodeFrameFileBytes) return undefined
    source = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }

  let lines = source.split(/\r?\n/)
  for (let index = 0; index < lines.length; index++) {
    let col = lines[index]!.indexOf(specifier)
    if (col !== -1) {
      return { file, line: index + 1, column: col + 1 }
    }
  }
  return undefined
}

function isLightningCssError(value: unknown): value is {
  fileName?: string
  loc?: { column?: number; line?: number }
  message: string
} {
  return (
    typeof value === 'object' &&
    value !== null &&
    'loc' in value &&
    typeof value.loc === 'object' &&
    value.loc !== null &&
    'line' in value.loc &&
    typeof value.loc.line === 'number' &&
    'message' in value &&
    typeof value.message === 'string'
  )
}

function extractSourceLocation(stack: string):
  | {
      column?: number
      file: string
      line: number
    }
  | undefined {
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

  for (let rawLine of stack.split('\n')) {
    let match = stackFrameWithParensRE.exec(rawLine) ?? stackFrameBareRE.exec(rawLine)
    if (!match) continue
    let file = normalizeSourceFilePath(match[2]!)
    if (!file || file.replaceAll('\\', '/').includes('/node_modules/')) continue
    let line = Number.parseInt(match[3]!, 10)
    let column = Number.parseInt(match[4]!, 10)
    if (Number.isFinite(line) && line > 0) {
      return { file, line, column: Number.isFinite(column) && column > 0 ? column : undefined }
    }
  }

  return undefined
}

function extractStackLines(stack: string, rootDir: string): string[] {
  if (!stack) return []
  let lines: string[] = []
  for (let rawLine of stack.split('\n')) {
    if (!/^\s*at\s+/.test(rawLine)) continue
    let match = stackFrameWithParensRE.exec(rawLine)
    if (match) {
      let [, prefix, rawFile, line, column, suffix] = match
      let normalized = normalizeSourceFilePath(rawFile!)
      let displayFile = normalized ? formatDisplayPath(normalized, rootDir) : rawFile!
      lines.push(`${prefix}${displayFile}:${line}:${column}${suffix}`)
      continue
    }
    let bareMatch = stackFrameBareRE.exec(rawLine)
    if (bareMatch) {
      let [, prefix, rawFile, line, column] = bareMatch
      let normalized = normalizeSourceFilePath(rawFile!)
      let displayFile = normalized ? formatDisplayPath(normalized, rootDir) : rawFile!
      lines.push(`${prefix}${displayFile}:${line}:${column}`)
      continue
    }
    lines.push(rawLine)
  }
  return lines
}

function buildCodeFrame(location: {
  column?: number
  file: string
  line: number
}): HmrError['frame'] {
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
  let lines: NonNullable<HmrError['frame']>['lines'] = []
  let frameColumn: number | undefined

  for (let lineNumber = startLine; lineNumber <= endLine; lineNumber++) {
    let rawLine = sourceLines[lineNumber - 1] ?? ''
    let isTarget = lineNumber === targetLine
    let { code, caretColumn } = formatCodeLine(rawLine, isTarget ? location.column : undefined)
    if (isTarget) frameColumn = caretColumn
    lines.push({ number: lineNumber, text: code })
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
    cleaned === 'native'
  ) {
    return undefined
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

function formatDisplayPath(filePath: string, rootDir: string): string {
  let rel = path.relative(rootDir, filePath)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
    return rel.replaceAll('\\', '/')
  }
  return filePath.replaceAll('\\', '/')
}

function toErrorLocation(
  location: { column?: number; file: string; line: number },
  rootDir: string,
): NonNullable<HmrError['loc']> {
  return {
    file: formatDisplayPath(location.file, rootDir),
    line: location.line,
    ...(location.column !== undefined ? { column: location.column } : undefined),
  }
}

function stripAnsi(value: string): string {
  return value.replace(ansiEscapeRE, '')
}

export function createHmrClientSource(options: {
  dataKey: string
  errorOverlay?: boolean
  eventPathname: string
  moduleImporter: string | null
}): string {
  return `
${
  options.moduleImporter
    ? `import { importModule as __remixImport } from ${JSON.stringify(options.moduleImporter)}`
    : 'const __remixImport = (specifier) => import(specifier)'
}

const contexts = new Map()
const dataByPath = new Map()
const importMapNonce =
  document.querySelector('script[data-rmx-import-map][type="importmap"]')?.nonce ||
  document.querySelector('meta[name="rmx-nonce"]')?.nonce

class RemixHmrContext {
  constructor(path) {
    this.path = path
    this.data = dataByPath.get(path) ?? {}
    this.acceptCallbacks = []
    this.acceptDependencyCallbacks = []
    this.disposeCallbacks = []
    this.customEventCallbacks = new Map()
    this.invalidated = false
    this.updating = false
    dataByPath.set(path, this.data)
  }

  accept(deps, callback) {
    if (typeof deps === 'string') {
      this.acceptDependencyCallbacks.push({
        deps: [normalizeAcceptedDependency(this.path, deps)],
        callback: callback ?? (() => {}),
      })
      return
    }

    if (Array.isArray(deps)) {
      this.acceptDependencyCallbacks.push({
        deps: deps.map((dep) => normalizeAcceptedDependency(this.path, dep)),
        callback: callback ?? (() => {}),
      })
      return
    }

    this.acceptCallbacks.push(deps ?? (() => {}))
  }

  dispose(callback) {
    this.disposeCallbacks.push(callback)
  }

  invalidate(message) {
    this.invalidated = true
    if (this.updating) {
      if (message) console.debug(message)
      return
    }
    if (message) console.debug(message)
    reloadPage()
  }

  on(event, callback) {
    let callbacks = this.customEventCallbacks.get(event)
    if (!callbacks) {
      callbacks = []
      this.customEventCallbacks.set(event, callbacks)
    }
    callbacks.push(callback)
  }
}

export function createHotContext(path) {
  let context = new RemixHmrContext(path)
  contexts.set(path, context)
  return context
}

let connected = false
let reconnectPending = false
let pageReloadTimer
let failedJavaScriptUpdates = new Map()
let browserUpdatePromise = Promise.resolve()
let stylesheetUpdatePromise = Promise.resolve()
let installedImportMap = { imports: new Map(), scopes: new Map() }
let processedScripts = new WeakSet()

let observer = new MutationObserver(processMutations)
observer.observe(document, { childList: true })
observer.observe(document.head, { childList: true })
processImportMaps()

let events = new EventSource(${JSON.stringify(options.eventPathname)})

events.onopen = () => {
  console.debug('[remix] HMR connected')
  if (reconnectPending) {
    reconnectPending = false
    console.log('[remix] HMR reconnected')
    handleReconnect().catch((error) => {
      console.error('[remix] HMR reconnect recovery failed', error)
      reloadPage()
    })
  }
  connected = true
}

events.onerror = () => {
  if (!connected) return
  connected = false
  reconnectPending = true
  console.log('[remix] HMR connection lost, retrying...')
}

events.onmessage = (event) => {
  let payload = JSON.parse(event.data)
  if (payload.type === 'browser:update') {
    let update = payload.data?.[${JSON.stringify(options.dataKey)}]
    if (!update) return
    ${
      options.errorOverlay
        ? `if (update.type === 'browser:error') {
      browserUpdatePromise = browserUpdatePromise.then(() => {
        if (pageReloadTimer !== undefined) return
        console.error('[remix] HMR update failed', formatOverlaySummary(update.error, 'browser'))
        if (update.path && update.acceptedPath) {
          failedJavaScriptUpdates.set(update.path, update.acceptedPath)
        }
        showErrorOverlay('browser', { error: update.error }, update.path)
      })
      return
    }`
        : `if (update.type === 'browser:error') return`
    }
    browserUpdatePromise = browserUpdatePromise
      .then(() => {
        if (pageReloadTimer !== undefined) return
        return handleBrowserUpdate(update)
      })
      .catch((error) => {
        console.error('[remix] HMR update failed', error)
        ${
          options.errorOverlay
            ? `let failedPath = update.updates.find((entry) => entry.type === 'js' && failedJavaScriptUpdates.has(entry.path))?.path
        showErrorOverlay('browser', formatRuntimeHmrError(error), failedPath)`
            : ''
        }
        if (update.updates.some((entry) => entry.type !== 'js')) reloadPage()
      })
    return
  }
  handlePayload(payload).catch((error) => {
    console.error('[remix] HMR update failed', error)
    reloadPage()
  })
}

async function handlePayload(payload) {
  if (payload.type === 'browser:reload') {
    ${options.errorOverlay ? `clearErrorOverlay()` : ''}
    reloadPage()
    return
  }

  ${
    options.errorOverlay
      ? `if (payload.type === 'server:ready') {
    clearErrorOverlay('server')
    return
  }

  if (payload.type === 'server:error') {
    showErrorOverlay('server', {
      error: payload.error,
      exitCode: payload.exitCode ?? null,
      signal: payload.signal ?? null,
    })
    return
  }

  `
      : ''
  }if (payload.type === 'server:update') {
    ${options.errorOverlay ? `clearErrorOverlay('server')` : ''}
    // A browser update can require a full reload instead of a server-frame refresh.
    await browserUpdatePromise
    if (pageReloadTimer !== undefined) return
    await retryFailedJavaScriptUpdates(payload)
    if (pageReloadTimer !== undefined) return
    await dispatchCustomEvent(payload.type, payload)
    return
  }
}

async function handleBrowserUpdate(payload) {
  for (let update of payload.updates) {
    if (update.type === 'css') {
      let updated = await queueStylesheetUpdate(update.path, payload.timestamp)
      if (updated) console.debug('[remix] HMR updated stylesheet', update.path)
      ${options.errorOverlay ? `clearErrorOverlay('browser', update.path)` : ''}
      continue
    }

    try {
      if (update.importMap && !installImportMap(update.importMap)) return
      let updated = await updateJavaScriptModule(
        update.path,
        update.acceptedPath ?? update.path,
        payload.timestamp,
      )
      failedJavaScriptUpdates.delete(update.path)
      ${options.errorOverlay ? `clearErrorOverlay('browser', update.path)` : ''}
      if (updated) console.debug('[remix] HMR accepted update', update.path)
    } catch (error) {
      failedJavaScriptUpdates.set(update.path, update.acceptedPath ?? update.path)
      throw error
    }
  }
}

async function handleReconnect() {
  let data = { timestamp: Date.now() }
  ${options.errorOverlay ? `clearErrorOverlay('server')` : ''}
  await reloadCurrentStylesheets(data)
  await retryFailedJavaScriptUpdates(data)
}

async function retryFailedJavaScriptUpdates(data) {
  if (failedJavaScriptUpdates.size === 0) return

  let timestamp = getTimestamp(data)
  for (let [path, acceptedPath] of Array.from(failedJavaScriptUpdates)) {
    try {
      let updated = await updateJavaScriptModule(path, acceptedPath, timestamp)
      failedJavaScriptUpdates.delete(path)
      ${options.errorOverlay ? `clearErrorOverlay('browser', path)` : ''}
      if (updated) console.debug('[remix] HMR recovered update', path)
    } catch (error) {
      console.error('[remix] HMR recovery update failed', error)
    }
  }
}

async function reloadCurrentStylesheets(data) {
  let timestamp = getTimestamp(data)
  let paths = new Set()
  for (let link of document.querySelectorAll('link[rel="stylesheet"]')) {
    if (link.dataset.remixHmrStylesheet === 'true') continue
    let url = new URL(link.href)
    if (url.origin !== location.origin) continue
    paths.add(url.pathname)
  }

  for (let path of paths) {
    let loaded = await queueStylesheetUpdate(path, timestamp)
    ${options.errorOverlay ? `if (loaded) clearErrorOverlay('browser', path)` : 'void loaded'}
  }
}

function getTimestamp(data) {
  if (data && typeof data === 'object' && typeof data.timestamp === 'number') {
    return data.timestamp
  }

  return Date.now()
}

async function updateJavaScriptModule(path, acceptedPath, timestamp) {
  let previousContext = contexts.get(path)
  if (!previousContext) return false

  let isSelfUpdate = path === acceptedPath
  let dependencyCallbacks = getAcceptDependencyCallbacks(previousContext, acceptedPath)

  if (
    isSelfUpdate ? previousContext.acceptCallbacks.length === 0 : dependencyCallbacks.length === 0
  ) {
    console.log('[remix] HMR no accept handler, reloading page', path)
    reloadPage()
    return false
  }

  if (isSelfUpdate) {
    for (let callback of previousContext.disposeCallbacks.splice(0)) {
      await callback(previousContext.data)
    }

    let updatedModule
    try {
      updatedModule = await __remixImport(withTimestamp(path, timestamp), import.meta.url)
    } catch (error) {
      // Restore the previous HMR boundary when the replacement throws before registering accept().
      if (contexts.get(path) !== previousContext) contexts.set(path, previousContext)
      throw error
    }
    previousContext.invalidated = false
    previousContext.updating = true
    try {
      for (let callback of previousContext.acceptCallbacks) {
        await callback(updatedModule)
      }
    } finally {
      previousContext.updating = false
    }
    if (previousContext.invalidated) {
      await propagateInvalidatedJavaScriptModule(path, timestamp)
    }
    return true
  }

  let acceptedContext = contexts.get(acceptedPath)
  if (acceptedContext) {
    for (let callback of acceptedContext.disposeCallbacks.splice(0)) {
      await callback(acceptedContext.data)
    }
  }

  let updatedModule
  try {
    updatedModule = await __remixImport(withTimestamp(acceptedPath, timestamp), import.meta.url)
  } catch (error) {
    if (acceptedContext && contexts.get(acceptedPath) !== acceptedContext) {
      contexts.set(acceptedPath, acceptedContext)
    }
    throw error
  }
  previousContext.invalidated = false
  previousContext.updating = true
  try {
    for (let { deps, callback } of dependencyCallbacks) {
      if (deps.length === 1) {
        await callback(updatedModule)
      } else {
        await callback(deps.map((dep) => (dep === acceptedPath ? updatedModule : undefined)))
      }
    }
  } finally {
    previousContext.updating = false
  }
  if (previousContext.invalidated) {
    await propagateInvalidatedJavaScriptModule(path, timestamp)
  }
  return true
}

async function propagateInvalidatedJavaScriptModule(path, timestamp) {
  let updated = false
  for (let [importerPath, importerContext] of contexts) {
    if (importerPath === path) continue
    let callbacks = getAcceptDependencyCallbacks(importerContext, path)
    if (callbacks.length === 0) continue

    for (let callback of importerContext.disposeCallbacks) {
      await callback(importerContext.data)
    }

    let updatedModule = await __remixImport(withTimestamp(path, timestamp), import.meta.url)
    importerContext.invalidated = false
    importerContext.updating = true
    try {
      for (let { deps, callback } of callbacks) {
        if (deps.length === 1) {
          await callback(updatedModule)
        } else {
          await callback(deps.map((dep) => (dep === path ? updatedModule : undefined)))
        }
      }
    } finally {
      importerContext.updating = false
    }
    updated = true

    if (importerContext.invalidated) {
      reloadPage()
      return
    }
  }

  if (!updated) reloadPage()
}

function getAcceptDependencyCallbacks(context, acceptedPath) {
  return context.acceptDependencyCallbacks.filter(({ deps }) => deps.includes(acceptedPath))
}

function normalizeAcceptedDependency(importerPath, dep) {
  if (dep.startsWith('/')) return dep
  return new URL(dep, new URL(importerPath, window.location.href)).pathname
}

async function dispatchCustomEvent(event, data) {
  for (let context of contexts.values()) {
    let callbacks = context.customEventCallbacks.get(event) ?? []
    for (let callback of callbacks) {
      await callback(data)
    }
  }
}

async function reloadStylesheet(path, timestamp) {
  let links = document.querySelectorAll('link[rel="stylesheet"]')
  let updates = []
  for (let link of links) {
    let url = new URL(link.href)
    if (url.pathname !== path) continue
    if (link.dataset.remixHmrStylesheet === 'true') continue

    updates.push(loadStylesheet(link, path, timestamp))
  }

  if (updates.length === 0) return false
  return (await Promise.all(updates)).some(Boolean)
}

async function queueStylesheetUpdate(path, timestamp) {
  let update = stylesheetUpdatePromise.then(() => reloadStylesheet(path, timestamp))
  stylesheetUpdatePromise = update.catch(() => {})
  return update
}

function loadStylesheet(link, path, timestamp) {
  return new Promise((resolve) => {
    let next = link.cloneNode()
    next.dataset.remixHmrStylesheet = 'true'
    next.href = withTimestamp(path, timestamp)
    next.onload = () => {
      delete next.dataset.remixHmrStylesheet
      link.remove()
      resolve(true)
    }
    next.onerror = () => {
      next.remove()
      resolve(false)
    }
    link.after(next)
  })
}

function withTimestamp(path, timestamp) {
  let url = new URL(path, location.href)
  url.searchParams.set('t', String(timestamp))
  return url.pathname + url.search
}

function installImportMap(importMap) {
  processMutations(observer.takeRecords())
  processImportMaps()
  let delta = getImportMapDelta(installedImportMap, importMap)
  if (delta === null) {
    reloadPage()
    return false
  }
  if (!delta) return true

  let script = document.createElement('script')
  script.setAttribute('data-rmx-import-map', '')
  script.type = 'importmap'
  if (importMapNonce) script.nonce = importMapNonce
  script.textContent = JSON.stringify(delta)
  document.head.appendChild(script)
  processedScripts.add(script)
  mergeImportMap(installedImportMap, delta)
  return true
}

function processImportMap(script) {
  if (processedScripts.has(script)) return
  processedScripts.add(script)

  let importMap
  try {
    importMap = JSON.parse(script.textContent ?? '')
  } catch {
    return
  }
  if (!importMap || typeof importMap !== 'object') return
  mergeImportMap(installedImportMap, importMap)
}

function processImportMaps() {
  for (let script of document.querySelectorAll('script[type="importmap"]')) {
    processImportMap(script)
  }
}

function processMutations(mutations) {
  for (let mutation of mutations) {
    if (mutation.type !== 'childList') continue
    for (let node of mutation.addedNodes) {
      if (node instanceof HTMLScriptElement && node.matches('script[type="importmap"]')) {
        processImportMap(node)
      }
    }
  }
}

function getImportMapDelta(installed, importMap) {
  let imports = getImportMapImportsDelta(installed.imports, importMap.imports)
  if (imports === null) return null

  let scopes
  if (importMap.scopes && typeof importMap.scopes === 'object') {
    scopes = {}
    for (let [scope, entries] of Object.entries(importMap.scopes)) {
      let normalizedScope = normalizeImportMapUrl(scope)
      if (!normalizedScope || !entries || typeof entries !== 'object') continue
      let installedEntries = installed.scopes.get(normalizedScope) ?? new Map()
      let entriesDelta = getImportMapImportsDelta(installedEntries, entries, scope)
      if (entriesDelta === null) return null
      if (entriesDelta) scopes[scope] = entriesDelta
    }
    if (Object.keys(scopes).length === 0) scopes = undefined
  }

  if (!imports && !scopes) return undefined
  return {
    ...(imports ? { imports } : null),
    ...(scopes ? { scopes } : null),
  }
}

function getImportMapImportsDelta(installed, entries, scope) {
  if (!entries || typeof entries !== 'object') return undefined
  let delta = {}
  for (let [specifier, href] of Object.entries(entries)) {
    if (href !== null && typeof href !== 'string') continue
    let normalizedSpecifier = normalizeImportMapSpecifier(specifier)
    if (!normalizedSpecifier) continue
    let normalizedHref = normalizeImportMapAddress(href)
    let existing = installed.get(normalizedSpecifier)
    if (existing === normalizedHref) continue
    if (existing !== undefined) {
      let scopeDescription = scope ? \` in scope "\${scope}"\` : ''
      console.warn(
        \`[remix] HMR reloading page after import map conflict for "\${specifier}"\${scopeDescription}: \` +
          formatImportMapAddress(existing) +
          ' is already installed, but the new map points to ' +
          formatImportMapAddress(normalizedHref),
      )
      return null
    }
    delta[specifier] = href
  }
  return Object.keys(delta).length > 0 ? delta : undefined
}

function mergeImportMap(installed, importMap) {
  mergeImportMapImports(installed.imports, importMap.imports)
  if (!importMap.scopes || typeof importMap.scopes !== 'object') return
  for (let [scope, entries] of Object.entries(importMap.scopes)) {
    let normalizedScope = normalizeImportMapUrl(scope)
    if (!normalizedScope || !entries || typeof entries !== 'object') continue
    let installedEntries = installed.scopes.get(normalizedScope)
    if (!installedEntries) {
      installedEntries = new Map()
      installed.scopes.set(normalizedScope, installedEntries)
    }
    mergeImportMapImports(installedEntries, entries)
  }
}

function mergeImportMapImports(installed, entries) {
  if (!entries || typeof entries !== 'object') return
  for (let [specifier, href] of Object.entries(entries)) {
    if (href !== null && typeof href !== 'string') continue
    let normalizedSpecifier = normalizeImportMapSpecifier(specifier)
    if (!normalizedSpecifier || installed.has(normalizedSpecifier)) continue
    installed.set(normalizedSpecifier, normalizeImportMapAddress(href))
  }
}

function normalizeImportMapSpecifier(specifier) {
  if (
    specifier.startsWith('/') ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    URL.canParse(specifier)
  ) {
    return normalizeImportMapUrl(specifier)
  }
  return specifier
}

function normalizeImportMapAddress(href) {
  return href === null ? null : normalizeImportMapUrl(href)
}

function formatImportMapAddress(href) {
  return href === null ? 'null' : '"' + href + '"'
}

function normalizeImportMapUrl(value) {
  try {
    return new URL(value, document.baseURI).href
  } catch {
    return null
  }
}

function reloadPage() {
  if (pageReloadTimer) clearTimeout(pageReloadTimer)
  pageReloadTimer = setTimeout(() => {
    console.debug('[remix] HMR reloading page')
    window.location.href = window.location.href
  }, 20)
}
${options.errorOverlay ? getErrorOverlayClientSource() : ''}
`.trimStart()
}

function getErrorOverlayClientSource(): string {
  return `
const overlayTag = 'remix-hmr-error-overlay'
let activeOverlay = null
let activeOverlaySource = null
let activeOverlayKey = null
let activeServerError = null
let activeBrowserErrors = new Map()

function formatRuntimeHmrError(error) {
  if (error instanceof Error) {
    let summary = error.message ? error.name + ': ' + error.message : error.name
    let stack = ''
    if (typeof error.stack === 'string') {
      let lines = error.stack.replace(/^\\n+|\\s+$/g, '').split('\\n')
      if (lines[0] && lines[0].trim() === summary) lines.shift()
      stack = lines.join('\\n').replace(/^\\n+|\\s+$/g, '')
    }
    return {
      title: 'Failed to apply HMR update',
      error: {
        name: error.name || 'Error',
        message: error.message || '',
        ...(stack ? { stack } : {}),
      },
    }
  }
  return {
    title: 'Failed to apply HMR update',
    error: { message: String(error || 'HMR update failed') },
  }
}

function isDimStackLine(line) {
  if (!/^\\s*at\\s+/.test(line)) return false
  if (
    line.includes('node:') ||
    line.includes('bun:') ||
    line.includes('native:') ||
    line.includes('(native)') ||
    line.includes('(<anonymous>)') ||
    line.includes('/node_modules/') ||
    line.includes('\\\\node_modules\\\\')
  ) {
    return true
  }
  return /(?:\\s|\\()(?:file:\\/\\/|\\/|[a-zA-Z]:\\\\)/.test(line)
}

function formatOverlaySummary(error, source) {
  if (!error) return source === 'server' ? 'The development server stopped' : 'An error occurred'
  if (error.name && error.message) return error.name + ': ' + error.message
  return error.message || error.name || 'An error occurred'
}

function formatOverlayLocation(loc) {
  if (!loc || !loc.file) return null
  if (typeof loc.line === 'number') {
    return typeof loc.column === 'number'
      ? loc.file + ':' + loc.line + ':' + loc.column
      : loc.file + ':' + loc.line
  }
  return loc.file
}

function formatServerExitFooter(entry) {
  if (entry.signal) return 'SIGNAL ' + entry.signal
  if (typeof entry.exitCode === 'number') return 'EXIT CODE ' + entry.exitCode
  return null
}

function renderOverlay(source, entry, key) {
  if (typeof document === 'undefined' || !entry) return
  if (activeOverlay) {
    activeOverlay.remove()
    activeOverlay = null
    activeOverlaySource = null
    activeOverlayKey = null
  }
  activeOverlaySource = source
  activeOverlayKey = key ?? null
  let overlay = createErrorOverlayElement(source, entry)
  activeOverlay = overlay
  ;(document.documentElement || document.body).appendChild(overlay)
  let modal = overlay.shadowRoot && overlay.shadowRoot.querySelector('dialog')
  if (modal && typeof modal.showModal === 'function') {
    try {
      modal.showModal()
    } catch {
      // Fall back to fixed viewport positioning when top-layer modal promotion is unavailable.
    }
  }
}

function showErrorOverlay(source, entry, key) {
  if (!entry) return
  if (source === 'server') {
    activeServerError = entry
    renderOverlay('server', entry, null)
    return
  }
  let errorKey = key || '__default__'
  activeBrowserErrors.delete(errorKey)
  activeBrowserErrors.set(errorKey, entry)
  renderOverlay('browser', entry, errorKey)
}

function clearErrorOverlay(source, key) {
  if (source === 'server') {
    activeServerError = null
  } else if (source === 'browser') {
    if (key) {
      activeBrowserErrors.delete(key)
    } else {
      activeBrowserErrors.clear()
    }
  } else {
    activeServerError = null
    activeBrowserErrors.clear()
  }
  if (!activeOverlay) return
  if (source && activeOverlaySource !== source) return
  if (source === 'browser' && key && activeOverlayKey !== key) return
  activeOverlay.remove()
  activeOverlay = null
  activeOverlaySource = null
  activeOverlayKey = null
  if (activeServerError) {
    renderOverlay('server', activeServerError, null)
    return
  }
  let latestBrowserEntry = null
  for (let entry of activeBrowserErrors) latestBrowserEntry = entry
  if (latestBrowserEntry) {
    renderOverlay('browser', latestBrowserEntry[1], latestBrowserEntry[0])
  }
}

function createErrorOverlayElement(source, entry) {
  let error = entry.error
  let host = document.createElement(overlayTag)
  host.setAttribute('data-remix-hmr-overlay', source)
  let shadow = host.attachShadow({ mode: 'open' })

  let frameLines = error && error.frame && Array.isArray(error.frame.lines) ? error.frame.lines : []
  let codeGutterWidth =
    frameLines.length > 0
      ? 'calc(' +
        Math.max(3, ...frameLines.map((line) => String(line.number).length)) +
        'ch + 26px)'
      : '52px'
  let style = document.createElement('style')
  if (importMapNonce) style.nonce = importMapNonce
  style.textContent = \`
    :host {
      all: initial;
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      color-scheme: light dark;
      --code-gutter-width: \${codeGutterWidth};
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
      --scrim: rgba(32, 33, 36, 0.45);
      --shadow: 0 12px 32px rgba(60, 64, 67, 0.24), 0 2px 6px rgba(60, 64, 67, 0.14);
      --close-hover: rgba(60, 64, 67, 0.08);
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --bg: #202124;
        --heading: #e8eaed;
        --fg: #e8eaed;
        --text: #9aa0a6;
        --dim: #7c8187;
        --surface: #292a2d;
        --surface-header: #303134;
        --border: #3c4043;
        --error: #f28b82;
        --error-bg: rgba(242, 139, 130, 0.12);
        --file: #8ab4f8;
        --scrim: rgba(0, 0, 0, 0.6);
        --shadow: 0 16px 40px rgba(0, 0, 0, 0.55);
        --close-hover: rgba(232, 234, 237, 0.1);
      }
    }
    * { box-sizing: border-box; }
    dialog.backdrop {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      max-width: none;
      max-height: none;
      margin: 0;
      border: 0;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: 6vh 24px 32px;
      background: var(--scrim);
      -webkit-backdrop-filter: blur(2px);
      backdrop-filter: blur(2px);
      overflow-y: auto;
    }
    dialog.backdrop::backdrop {
      background: transparent;
    }
    .dialog {
      display: flex;
      flex-direction: column;
      width: 100%;
      max-width: 760px;
      max-height: calc(100vh - 6vh - 32px);
      border: 1px solid var(--border);
      border-radius: 12px;
      background: var(--bg);
      color: var(--text);
      box-shadow: var(--shadow);
      overflow: hidden;
      font-size: 14px;
      line-height: 22px;
    }
    .topbar {
      flex: none;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding: 18px 20px 16px;
    }
    .topbar-title {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .icon {
      flex: none;
      width: 24px;
      height: 24px;
      color: var(--text);
    }
    .title {
      margin: 0;
      color: var(--heading);
      font-size: 18px;
      font-weight: 500;
      line-height: 24px;
    }
    .subtitle {
      margin: 2px 0 0;
      color: var(--text);
      font-size: 13px;
      line-height: 18px;
    }
    .close {
      flex: none;
      appearance: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 32px;
      height: 32px;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--text);
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
    }
    .close:hover { background: var(--close-hover); color: var(--heading); }
    .close:focus-visible { outline: 2px solid var(--file); outline-offset: 2px; }
    .body {
      display: flex;
      flex-direction: column;
      min-height: 0;
      padding: 0 20px 18px;
      overflow-y: auto;
    }
    .details {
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
      min-width: var(--code-gutter-width, 52px);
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
      max-height: 260px;
      overflow: auto;
      -webkit-overflow-scrolling: touch;
      white-space: pre;
    }
    .stack-frame { color: var(--fg); }
    .stack-frame-dim { color: var(--dim); }
    .footer {
      flex: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 20px 16px;
      font-size: 12px;
      color: var(--text);
    }
    .footer-right {
      display: inline-flex;
      align-items: center;
      gap: 10px;
    }
    .footer-sep {
      width: 1px;
      height: 12px;
      background: var(--border);
    }
    .brand {
      display: block;
      width: 26px;
      height: 11px;
      color: var(--dim);
    }
    kbd {
      display: inline-block;
      padding: 1px 5px;
      border: 1px solid var(--border);
      border-radius: 4px;
      background: var(--surface);
      color: var(--fg);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11px;
    }
    @media (max-width: 480px) {
      .backdrop { padding: 16px 12px; }
      .dialog { max-height: calc(100vh - 32px); }
      .topbar { padding: 14px 16px 12px; }
      .body { padding: 0 16px 14px; }
      .footer { padding: 10px 16px 14px; flex-direction: column; align-items: flex-start; gap: 4px; }
      .code-frame, .details-header { font-size: 12px; }
      .code-gutter { min-width: 40px; padding: 0 8px 0 10px; }
      .stack { font-size: 11.5px; max-height: 200px; }
    }
  \`
  let titleText =
    entry.title ||
    (source === 'server' ? 'The development server stopped' : 'Failed to compile browser module')
  shadow.appendChild(style)

  let backdrop = document.createElement('dialog')
  backdrop.className = 'backdrop'
  backdrop.setAttribute('aria-label', titleText)

  let dialog = document.createElement('div')
  dialog.className = 'dialog'

  let topbar = document.createElement('div')
  topbar.className = 'topbar'

  let topbarTitle = document.createElement('div')
  topbarTitle.className = 'topbar-title'

  let iconSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  iconSvg.setAttribute('class', 'icon')
  iconSvg.setAttribute('viewBox', '0 0 24 24')
  iconSvg.setAttribute('fill', 'none')
  iconSvg.setAttribute('aria-hidden', 'true')
  let iconRing = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  iconRing.setAttribute('cx', '12'); iconRing.setAttribute('cy', '12'); iconRing.setAttribute('r', '10'); iconRing.setAttribute('stroke', 'currentColor'); iconRing.setAttribute('stroke-width', '1.85')
  let iconStem = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  iconStem.setAttribute('d', 'M12 7.5v5.5'); iconStem.setAttribute('stroke', 'currentColor'); iconStem.setAttribute('stroke-width', '1.85'); iconStem.setAttribute('stroke-linecap', 'round')
  let iconDot = document.createElementNS('http://www.w3.org/2000/svg', 'circle')
  iconDot.setAttribute('cx', '12'); iconDot.setAttribute('cy', '16.5'); iconDot.setAttribute('r', '1.15'); iconDot.setAttribute('fill', 'currentColor')
  iconSvg.append(iconRing, iconStem, iconDot)

  let headingWrap = document.createElement('div')
  let title = document.createElement('h1')
  title.className = 'title'
  title.textContent = titleText
  let subtitle = document.createElement('p')
  subtitle.className = 'subtitle'
  subtitle.textContent = 'This overlay will dismiss automatically when the error is fixed.'
  headingWrap.append(title, subtitle)
  topbarTitle.append(iconSvg, headingWrap)

  let closeButton = document.createElement('button')
  closeButton.type = 'button'
  closeButton.className = 'close'
  closeButton.setAttribute('aria-label', 'Dismiss error overlay')
  closeButton.textContent = '\\u00d7'
  topbar.append(topbarTitle, closeButton)

  let body = document.createElement('div')
  body.className = 'body'

  let details = document.createElement('section')
  details.className = 'details'
  details.setAttribute('aria-label', 'Error details')

  let header = document.createElement('div')
  header.className = 'details-header'
  let summary = document.createElement('div')
  summary.className = 'details-summary'
  summary.textContent = formatOverlaySummary(error, source)
  header.appendChild(summary)
  let locationText = error ? formatOverlayLocation(error.loc) : null
  if (locationText) {
    let loc = document.createElement('div')
    loc.className = 'details-location'
    loc.textContent = locationText
    header.appendChild(loc)
  }
  details.appendChild(header)

  if (frameLines.length > 0) {
    let frame = document.createElement('div')
    frame.className = 'code-frame'
    let caret =
      typeof error.frame.column === 'number' && error.frame.column > 0
        ? ' '.repeat(error.frame.column - 1) + '^'
        : null
    for (let line of frameLines) {
      let highlighted = line.number === error.frame.line
      let row = document.createElement('div')
      row.className = highlighted ? 'code-line code-line-error' : 'code-line'
      let gutter = document.createElement('span')
      gutter.className = 'code-gutter'
      gutter.textContent = String(line.number)
      let text = document.createElement('span')
      text.className = 'code-text'
      text.textContent = line.text
      row.append(gutter, text)
      frame.appendChild(row)
      if (highlighted && caret) {
        let caretRow = document.createElement('div')
        caretRow.className = 'code-line code-line-error'
        let caretGutter = document.createElement('span')
        caretGutter.className = 'code-gutter'
        let caretText = document.createElement('span')
        caretText.className = 'code-caret'
        caretText.textContent = caret
        caretRow.append(caretGutter, caretText)
        frame.appendChild(caretRow)
      }
    }
    details.appendChild(frame)
  }

  let stackText =
    error && error.stack
      ? error.stack
      : !error && source === 'server'
        ? 'Check your terminal for error details.'
        : null
  if (stackText) {
    let stack = document.createElement('pre')
    stack.className = 'stack'
    stackText.split('\\n').forEach((line, index) => {
      if (index > 0) stack.appendChild(document.createTextNode('\\n'))
      let span = document.createElement('span')
      span.className = isDimStackLine(line) ? 'stack-frame stack-frame-dim' : 'stack-frame'
      span.textContent = line
      stack.appendChild(span)
    })
    details.appendChild(stack)
  }

  body.appendChild(details)

  let footer = document.createElement('div')
  footer.className = 'footer'
  let hint = document.createElement('span')
  hint.append('Click outside or press ', Object.assign(document.createElement('kbd'), { textContent: 'Esc' }), ' to dismiss.')
  footer.appendChild(hint)
  let footerRight = document.createElement('span')
  footerRight.className = 'footer-right'
  let footerMeta = source === 'server' ? formatServerExitFooter(entry) : null
  if (footerMeta) {
    let code = document.createElement('span')
    code.textContent = footerMeta
    let sep = document.createElement('span')
    sep.className = 'footer-sep'
    sep.setAttribute('aria-hidden', 'true')
    footerRight.append(code, sep)
  }
  let brandSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  brandSvg.setAttribute('class', 'brand')
  brandSvg.setAttribute('viewBox', '0 0 37 16')
  brandSvg.setAttribute('fill', 'none')
  brandSvg.setAttribute('aria-hidden', 'true')
  let brandPath = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  brandPath.setAttribute('d', 'M30.3037 0.0117188L30.3027 0.0126953C34.5368 0.0126953 37.462 1.91275 36.8369 4.25684L36.4131 5.84473C35.7873 8.18872 31.8482 10.0889 27.6143 10.0889H27.1816L36.0752 15.9209H21.7959L14.6064 10.3711C14.3186 10.1865 13.984 10.0889 13.6426 10.0889H1.62402L2.75586 5.84375H23.8076C24.599 5.84375 25.3361 5.48816 25.4531 5.0498C25.57 4.61149 25.0232 4.25586 24.2314 4.25586H3.17969L4.31152 0.0117188H30.3037ZM11.6143 11.5537C12.0129 11.5539 12.3032 11.9335 12.2002 12.3203L11.2402 15.9199H0.0683594L1.23242 11.5537H11.6143Z')
  brandPath.setAttribute('fill', 'currentColor')
  brandSvg.appendChild(brandPath)
  footerRight.appendChild(brandSvg)
  footer.appendChild(footerRight)

  dialog.append(topbar, body, footer)
  backdrop.appendChild(dialog)
  shadow.appendChild(backdrop)

  function onKeyDown(event) {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    dismiss()
  }
  function dismiss() {
    window.removeEventListener('keydown', onKeyDown, true)
    if (activeOverlay === host) {
      activeOverlay = null
      activeOverlaySource = null
      activeOverlayKey = null
    }
    host.remove()
  }

  let pointerDownOnBackdrop = false
  backdrop.addEventListener('pointerdown', (event) => {
    pointerDownOnBackdrop = event.target === backdrop
  })
  backdrop.addEventListener('click', (event) => {
    if (pointerDownOnBackdrop && event.target === backdrop) dismiss()
    pointerDownOnBackdrop = false
  })
  backdrop.addEventListener('cancel', (event) => {
    event.preventDefault()
    dismiss()
  })
  closeButton.addEventListener('click', dismiss)
  window.addEventListener('keydown', onKeyDown, true)

  let originalRemove = host.remove.bind(host)
  host.remove = () => {
    window.removeEventListener('keydown', onKeyDown, true)
    if (backdrop.open) backdrop.close()
    originalRemove()
  }

  return host
}
`
}
