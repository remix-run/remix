import { SetCookie } from '@remix-run/headers/set-cookie'

// Original hop-by-hop list: https://www.rfc-editor.org/rfc/rfc2616.html#section-13.5.1
// Current forwarding rules, including legacy Proxy-Connection:
// https://www.rfc-editor.org/rfc/rfc9110.html#section-7.6.1
const hopByHopHeaders = [
  'Connection',
  'Keep-Alive',
  'Proxy-Authenticate',
  'Proxy-Authorization',
  'Proxy-Connection',
  'TE',
  'Trailer',
  'Transfer-Encoding',
  'Upgrade',
]

/**
 * Options for {@link createFetchProxy}.
 */
export interface FetchProxyOptions {
  /**
   * The `fetch` function to use for the actual fetch.
   *
   * @default globalThis.fetch
   */
  fetch?: typeof globalThis.fetch
  /**
   * Controls upstream redirect handling. When omitted, the proxy changes the Fetch default of
   * `follow` to `manual` so redirects reach the client. Input requests using `manual` or `error`
   * retain those modes. A defined per-call `init.redirect` overrides this option.
   *
   * @default 'manual'
   */
  redirect?: RequestRedirect
  /**
   * Set `false` to prevent the `Domain` attribute of `Set-Cookie` headers from being rewritten. By
   * default the domain will be rewritten to the domain of the incoming request.
   *
   * @default true
   */
  rewriteCookieDomain?: boolean
  /**
   * Set `false` to prevent the `Path` attribute of `Set-Cookie` headers from being rewritten. By
   * default the portion of the pathname that matches the proxy target's pathname will be removed.
   *
   * @default true
   */
  rewriteCookiePath?: boolean
  /**
   * Set `true` to set `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-Port`
   * headers on the proxied request from the incoming request URL. Existing values are replaced,
   * and the `Forwarded` and `X-Forwarded-For` headers are removed. The client address is not
   * available on a Fetch request. When disabled, existing forwarding headers are passed through
   * unless listed in `Connection`.
   *
   * @default false
   */
  xForwardedHeaders?: boolean
}

/**
 * A [`fetch` function](https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch)
 * created by {@link createFetchProxy} that forwards requests to another server.
 *
 * @param input The URL or request to forward
 * @param init Optional request init options
 * @returns A promise that resolves to the proxied response
 */
export interface FetchProxy {
  /**
   * Forwards a request to the configured proxy target.
   */
  (input: URL | RequestInfo, init?: RequestInit): Promise<Response>
}

/**
 * Creates a `fetch` function that forwards requests to another server.
 *
 * Removes connection-specific headers from requests and responses. Incoming request
 * `Content-Length` is removed so the outgoing fetch can determine framing for the forwarded body.
 *
 * @param target The URL of the server to proxy requests to
 * @param options Options to customize the behavior of the proxy
 * @returns A fetch function that forwards requests to the target server
 */
export function createFetchProxy(target: string | URL, options?: FetchProxyOptions): FetchProxy {
  let localFetch = options?.fetch ?? globalThis.fetch
  let redirect = options?.redirect
  let rewriteCookieDomain = options?.rewriteCookieDomain ?? true
  let rewriteCookiePath = options?.rewriteCookiePath ?? true
  let xForwardedHeaders = options?.xForwardedHeaders ?? false

  let targetUrl = new URL(target)
  if (targetUrl.pathname.endsWith('/')) {
    targetUrl.pathname = targetUrl.pathname.replace(/\/+$/, '')
  }

  return async (input: URL | RequestInfo, init?: RequestInit) => {
    let request = new Request(input, init)
    let url = new URL(request.url)

    let proxyUrl = new URL(url.search, targetUrl)
    if (url.pathname !== '/') {
      proxyUrl.pathname =
        proxyUrl.pathname === '/' ? url.pathname : proxyUrl.pathname + url.pathname
    }

    let proxyHeaders = new Headers(request.headers)
    stripHopByHopHeaders(proxyHeaders)
    proxyHeaders.delete('Host')
    proxyHeaders.delete('Accept-Encoding')
    proxyHeaders.delete('Content-Length')
    if (xForwardedHeaders) {
      proxyHeaders.delete('Forwarded')
      proxyHeaders.delete('X-Forwarded-For')
      proxyHeaders.set('X-Forwarded-Proto', url.protocol.replace(/:$/, ''))
      proxyHeaders.set('X-Forwarded-Host', url.host)
      proxyHeaders.set('X-Forwarded-Port', getForwardedPort(url))
    }

    let proxyInit: RequestInit = {
      method: request.method,
      cache: request.cache,
      credentials: request.credentials,
      integrity: request.integrity,
      keepalive: request.keepalive,
      mode: request.mode,
      referrer: request.referrer,
      referrerPolicy: request.referrerPolicy,
      signal: request.signal,
      ...init,
      redirect:
        init?.redirect ?? redirect ?? (request.redirect === 'follow' ? 'manual' : request.redirect),
      headers: proxyHeaders,
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      proxyInit.body = request.body

      // init.duplex = 'half' must be set when body is a ReadableStream, and Node follows the spec.
      // However, this property is not defined in the TypeScript types for RequestInit, so we have
      // to cast it here in order to set it without a type error.
      // See https://fetch.spec.whatwg.org/#dom-requestinit-duplex
      ;(proxyInit as { duplex: 'half' }).duplex = 'half'
    }

    let response = await localFetch(proxyUrl, proxyInit)
    let responseHeaders = new Headers(response.headers)
    let hasContentEncoding = responseHeaders.has('Content-Encoding')
    let hasTransferEncoding = responseHeaders.has('Transfer-Encoding')
    let hasProxiedResponseBody = request.method !== 'HEAD' && response.body != null

    stripHopByHopHeaders(responseHeaders)
    if (hasTransferEncoding || (hasProxiedResponseBody && hasContentEncoding)) {
      responseHeaders.delete('Content-Length')
    }

    if (hasProxiedResponseBody && hasContentEncoding) {
      responseHeaders.delete('Content-Encoding')
    }

    if (responseHeaders.has('Set-Cookie')) {
      let setCookie = responseHeaders.getSetCookie()

      responseHeaders.delete('Set-Cookie')

      for (let cookie of setCookie) {
        let header = new SetCookie(cookie)

        if (rewriteCookieDomain && header.domain) {
          header.domain = getCookieDomain(url.hostname)
        }

        if (rewriteCookiePath && header.path) {
          if (header.path.startsWith(targetUrl.pathname + '/')) {
            header.path = header.path.slice(targetUrl.pathname.length)
          } else if (header.path === targetUrl.pathname) {
            header.path = '/'
          }
        }

        responseHeaders.append('Set-Cookie', header.toString())
      }
    }

    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    })
  }
}

function stripHopByHopHeaders(headers: Headers): void {
  let connection = headers.get('Connection')
  if (connection !== null) {
    for (let name of connection.split(',')) {
      let headerName = name.trim()
      // Headers.delete() throws for an invalid field name.
      if (/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(headerName)) headers.delete(headerName)
    }
  }
  for (let name of hopByHopHeaders) {
    headers.delete(name)
  }
}

function getCookieDomain(hostname: string): string | undefined {
  if (hostname.toLowerCase() === 'localhost' || isIpAddress(hostname)) {
    return undefined
  }

  return hostname
}

function isIpAddress(hostname: string): boolean {
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':')
}

function getForwardedPort(url: URL): string {
  if (url.port !== '') {
    return url.port
  }

  return url.protocol === 'https:' ? '443' : '80'
}
