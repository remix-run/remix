import type { AssetServer } from '@remix-run/assets'
import { CspNonce, getCspNonce, inheritCspNonce } from '@remix-run/csp-middleware'
import type { Middleware, RequestContext } from '@remix-run/fetch-router'
import { inheritSession } from '@remix-run/session-middleware'
import {
  renderToStream,
  type ImportMapData,
  type ResolveFrameContext,
} from '@remix-run/component/server'

import { renderWith, type Renderer } from './render.ts'

type RenderRequestContext = Pick<RequestContext, 'get' | 'headers' | 'request' | 'router' | 'url'>
type RemixNode = Parameters<typeof renderToStream>[0]

const DOCTYPE_BYTES = new TextEncoder().encode('<!DOCTYPE html>')
const DOCTYPE_SNIFF_BYTES = 64
const DEFAULT_HTML_HEADERS = { 'Content-Type': 'text/html; charset=UTF-8' }
const FRAME_HEADER = 'X-Remix-Frame'
const FRAME_TARGET_HEADER = 'X-Remix-Target'
const TOP_FRAME_SRC_HEADER = 'X-Remix-Top-Frame-Src'
// Internal subrequests report errors through the enclosing render.
// Browser frame requests use the same headers, so identify internal requests by object identity.
const internalFrameRequests = new WeakSet<Request>()
// Keyed by stream so responses rebuilt with `new Response(response.body, response)` keep waiting.
const pendingShells = new WeakMap<ReadableStream<Uint8Array>, Promise<void>>()
// Tracks requests that called render() so non-HTML routes skip touching response.body.
const renderedRequests = new WeakSet<Request>()
const MAX_FRAME_REDIRECTS = 20
const FRAME_REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const FRAME_REQUEST_HEADERS_TO_REMOVE = [
  'Connection',
  'Content-Encoding',
  'Content-Language',
  'Content-Length',
  'Content-Location',
  'Content-Type',
  'Expect',
  'Host',
  'If-Match',
  'If-Modified-Since',
  'If-None-Match',
  'If-Range',
  'If-Unmodified-Since',
  'Keep-Alive',
  'Range',
  'TE',
  'Trailer',
  'Transfer-Encoding',
  'Upgrade',
] as const
// The top frame src header is omitted so cross-origin frames never receive the
// outer request URL, which may contain private paths or query parameters.
const CROSS_ORIGIN_FRAME_HEADERS = [
  'Accept',
  'Accept-Encoding',
  FRAME_HEADER,
  FRAME_TARGET_HEADER,
] as const

/** Options for the standard Remix component renderer. */
export interface RenderOptions {
  /** Asset server used to turn source-based client entry IDs into browser module metadata. */
  assets?: Pick<AssetServer, 'getScriptEntry'>
  /** Error hook invoked when server rendering fails. */
  onError?: (error: unknown) => void
}

/** Renders a Remix component node as an HTML response. */
export type RenderFunction = (node: RemixNode, init?: ResponseInit) => Response

/**
 * Adds the standard Remix component renderer to request context.
 *
 * @param options Rendering integration options.
 * @returns Middleware that installs `context.render(node, init)` for the current request.
 */
export function render(
  options: RenderOptions = {},
): Middleware<{ key: typeof Renderer; value: RenderFunction; property: 'render' }> {
  let installRenderer = renderWith((context) => {
    let request = context.request
    let nonce = getCspNonce(context)
    // Child routes may render without installing CSP middleware themselves.
    if (nonce !== undefined) context.set(CspNonce, nonce)

    return function render(node: RemixNode, init?: ResponseInit): Response {
      let { stream, shell } = trackShell(
        renderToStream(node, {
          frameSrc: request.url,
          topFrameSrc: getTopFrameSrc(request),
          signal: request.signal,
          onError: internalFrameRequests.has(request) ? () => {} : options.onError,
          nonce: getCspNonce(context),
          resolveFrame: (src, target, frameContext) =>
            resolveFrame(context, src, target, frameContext),
          resolveClientEntry: (entryId, component) =>
            resolveClientEntry(options.assets, entryId, component),
        }),
      )

      let response: Response
      if (init?.headers == null) {
        response = new Response(
          stream,
          init ? { ...init, headers: DEFAULT_HTML_HEADERS } : { headers: DEFAULT_HTML_HEADERS },
        )
      } else {
        let headers = new Headers(init.headers)
        if (!headers.has('Content-Type')) {
          headers.set('Content-Type', 'text/html; charset=UTF-8')
        }
        response = new Response(stream, { ...init, headers })
      }

      renderedRequests.add(request)
      if (response.body != null) pendingShells.set(response.body, shell)
      return response
    }
  })

  function waitForShell(request: Request, response: Response): Response | Promise<Response> {
    if (!renderedRequests.has(request) || response.body == null) {
      return response
    }
    let pending = pendingShells.get(response.body)
    return pending ? pending.then(() => response) : response
  }

  return (context, next) => {
    let result = installRenderer(context, next)
    return result instanceof Response
      ? waitForShell(context.request, result)
      : result.then((response) => waitForShell(context.request, response))
  }
}

function startsWithDoctypeBytes(bytes: Uint8Array): boolean {
  let decoder = new TextDecoder()
  let prefix = decoder.decode(bytes.subarray(0, DOCTYPE_SNIFF_BYTES), { stream: true })
  if (bytes.length > DOCTYPE_SNIFF_BYTES && prefix.trimStart().length < '<!doctype html'.length) {
    prefix += decoder.decode(bytes.subarray(DOCTYPE_SNIFF_BYTES), { stream: true })
  }
  return /^\s*<!doctype html/i.test(prefix)
}

// The first chunk from renderToStream() contains the whole shell, so shell render errors reject
// the first read. Prepending DOCTYPE here avoids a second wrapper stream from createHtmlResponse().
function trackShell(source: ReadableStream<Uint8Array>): {
  stream: ReadableStream<Uint8Array>
  shell: Promise<void>
} {
  let reader = source.getReader()
  let firstRead: Promise<ReadableStreamReadResult<Uint8Array>> | undefined = reader.read()
  let shell = firstRead.then(() => {})
  // Responses that never reach the middleware still error through their body.
  shell.catch(() => {})

  let stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      let isFirst = firstRead !== undefined
      let read = firstRead ?? reader.read()
      firstRead = undefined
      let result = await read
      if (result.done) {
        if (isFirst) controller.enqueue(DOCTYPE_BYTES.slice())
        controller.close()
        return
      }
      if (isFirst && !startsWithDoctypeBytes(result.value)) {
        let combined = new Uint8Array(DOCTYPE_BYTES.byteLength + result.value.byteLength)
        combined.set(DOCTYPE_BYTES, 0)
        combined.set(result.value, DOCTYPE_BYTES.byteLength)
        controller.enqueue(combined)
      } else {
        controller.enqueue(result.value)
      }
    },
    cancel(reason) {
      // Absorb rejections when inner middleware cancels an already-errored shell body to replace it.
      return reader.cancel(reason).catch(() => {})
    },
  })

  return { stream, shell }
}

function getTopFrameSrc(request: Request): string {
  if (request.headers.get(FRAME_HEADER) !== 'true') return request.url
  return request.headers.get(TOP_FRAME_SRC_HEADER) ?? request.url
}

async function resolveFrame(
  context: RenderRequestContext,
  src: string,
  target?: string,
  frameContext?: ResolveFrameContext,
): Promise<string | ReadableStream<Uint8Array>> {
  let currentFrameSrc = frameContext?.currentFrameSrc ?? context.request.url
  let topFrameSrc = frameContext?.topFrameSrc ?? getTopFrameSrc(context.request)
  let frameUrl = new URL(src, currentFrameSrc)
  let headers = createFrameRequestHeaders(context.headers, target, topFrameSrc)
  let response = await followFrameRedirects(context, frameUrl, headers, frameContext?.nonce)

  if (!isHtmlResponse(response)) {
    throw new Error('Frame response must be HTML')
  }

  if (response.body != null) {
    return response.body.pipeThrough(new TransformStream(), {
      signal: context.request.signal,
    })
  }
  if (response.ok) return ''

  throw new Error(`Failed to resolve frame: ${response.status} ${response.statusText}`.trimEnd())
}

function createFrameRequestHeaders(
  requestHeaders: Headers,
  target: string | undefined,
  topFrameSrc: string,
): Headers {
  let headers = new Headers(requestHeaders)

  for (let name of FRAME_REQUEST_HEADERS_TO_REMOVE) {
    headers.delete(name)
  }
  for (let name of [...headers.keys()]) {
    if (name.startsWith('sec-fetch-')) headers.delete(name)
  }

  headers.set('Accept', 'text/html')
  headers.set('Accept-Encoding', 'identity')
  headers.set(FRAME_HEADER, 'true')
  headers.set(TOP_FRAME_SRC_HEADER, topFrameSrc)

  if (target == null) {
    headers.delete(FRAME_TARGET_HEADER)
  } else {
    headers.set(FRAME_TARGET_HEADER, target)
  }

  return headers
}

async function followFrameRedirects(
  context: RenderRequestContext,
  initialUrl: URL,
  headers: Headers,
  nonce: string | undefined,
): Promise<Response> {
  let url = initialUrl
  let sameOrigin = true

  for (let redirectCount = 0; redirectCount <= MAX_FRAME_REDIRECTS; redirectCount++) {
    if (url.origin !== context.url.origin) {
      headers = createCrossOriginFrameHeaders(headers)
      sameOrigin = false
    }

    let request = new Request(url, {
      method: 'GET',
      headers,
      signal: context.request.signal,
    })
    internalFrameRequests.add(request)
    if (nonce !== undefined) inheritCspNonce(request, nonce)
    // Frames share the outer session so saving one frame's session cannot clear flash
    // messages before the rest of the document reads them.
    if (sameOrigin) inheritSession(request, context)
    let response = await context.router.fetch(request)
    let location = response.headers.get('Location')

    if (location == null || !FRAME_REDIRECT_STATUSES.has(response.status)) {
      return response
    }
    if (redirectCount === MAX_FRAME_REDIRECTS) {
      throw new Error(`Too many frame redirects while resolving ${initialUrl.href}`)
    }

    await response.body?.cancel()
    url = new URL(location, url)
  }

  throw new Error(`Too many frame redirects while resolving ${initialUrl.href}`)
}

function createCrossOriginFrameHeaders(headers: Headers): Headers {
  let crossOriginHeaders = new Headers()

  for (let name of CROSS_ORIGIN_FRAME_HEADERS) {
    let value = headers.get(name)
    if (value != null) crossOriginHeaders.set(name, value)
  }

  return crossOriginHeaders
}

function resolveClientEntry(
  assets: Pick<AssetServer, 'getScriptEntry'> | undefined,
  entryId: string,
  component: { readonly name: string },
):
  | { href: string; importMap?: ImportMapData; exportName: string; preloads?: string[] }
  | Promise<{ href: string; importMap?: ImportMapData; exportName: string; preloads?: string[] }> {
  let hashIndex = entryId.lastIndexOf('#')
  let sourceId = hashIndex === -1 ? entryId : entryId.slice(0, hashIndex)
  let explicitExportName = hashIndex === -1 ? '' : entryId.slice(hashIndex + 1)
  let exportName = explicitExportName || component.name

  if (sourceId.startsWith('file:')) {
    if (assets == null) {
      throw new Error(
        'clientEntry() cannot use a file: source entry ID without an asset server. Pass the asset server to render({ assets }).',
      )
    }
    if (!exportName) throw createMissingExportNameError(entryId, true)

    return assets.getScriptEntry(sourceId).then(({ href, importMap, preloads }) => ({
      href,
      importMap,
      exportName,
      preloads,
    }))
  }

  if (!exportName) throw createMissingExportNameError(entryId, assets != null)

  return { href: sourceId, exportName }
}

function createMissingExportNameError(entryId: string, hasAssets: boolean): Error {
  let example = hasAssets ? 'import.meta.url + "#ExportName"' : '"/js/module.js#ExportName"'

  return new Error(
    `clientEntry() requires either an export name in the entry ID (e.g., ${example}) or a named component function. Received "${entryId}".`,
  )
}

function isHtmlResponse(response: Response): boolean {
  return (
    response.headers.get('Content-Type')?.split(';', 1)[0]?.trim().toLowerCase() === 'text/html'
  )
}
