/**
 * Creates a redirect [`Response`](https://developer.mozilla.org/en-US/docs/Web/API/Response).
 *
 * Accepts relative paths and absolute external URLs without validating the destination, so
 * applications should validate any user-supplied `location` before passing it here.
 *
 * @alias redirect
 * @param location The location to redirect to
 * @param init The `ResponseInit` object for the response, or a status code
 * @returns A `Response` object with a redirect header
 */
export function createRedirectResponse(
  location: string | URL,
  init?: ResponseInit | number,
): Response {
  let status = 302
  if (typeof init === 'number') {
    status = init
    init = undefined
  }

  let headers = new Headers(init?.headers)
  if (!headers.has('Location')) {
    headers.set('Location', typeof location === 'string' ? location : location.toString())
  }

  return new Response(null, { status, ...init, headers })
}
