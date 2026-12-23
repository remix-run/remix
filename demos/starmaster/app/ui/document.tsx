import { unsafeHTML, type Handle, type RemixNode } from 'remix/component'
import { ImportMap } from 'remix/component/server'
import { getContext } from 'remix/middleware/async-context'
import { getCspNonce } from 'remix/middleware/csp'

import { getScriptEntry } from './shell-context.ts'
import { CRITICAL_STYLES } from './styles.ts'

export interface DocumentProps {
  title?: string
  description?: string
  head?: RemixNode
  includeDeferredStyles?: boolean
  children?: RemixNode
}

const HEAD_INIT_SCRIPT = `(()=>{try{var s=localStorage.getItem('starmaster_theme');var m=document.querySelector('meta[name="color-scheme"]');if(s==='light'||s==='dark'){if(m)m.content=s;document.documentElement.style.colorScheme=s;}if(localStorage.getItem('starmaster:scroll:categories-nav')!=null){document.documentElement.classList.add('persist-scroll-pending');}}catch(e){}})();`

const SPECULATION_RULES = JSON.stringify({
  tag: 'starmaster-prefetch',
  prefetch: [
    {
      where: {
        and: [
          { href_matches: '/*' },
          {
            not: {
              href_matches: [
                '/api/*',
                '/auth/*',
                '/live',
                '/analytics/stream',
                '/healthz',
                '/healthz/*',
                '/img/*',
                '/order',
                '/order-history',
                '/wishlist',
              ],
            },
          },
          { not: { selector_matches: '.no-prefetch' } },
          { not: { selector_matches: '[data-no-prefetch]' } },
          { not: { selector_matches: '[rel~=nofollow]' } },
        ],
      },
      eagerness: 'moderate',
    },
  ],
})

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let {
      title = 'StarMaster',
      description = 'Explore 1,008,768 products across 19 collections on StarMaster.',
      head,
      includeDeferredStyles = false,
      children,
    } = handle.props
    let { href, importMap } = getScriptEntry()
    let nonce = getCspNonce(getContext())

    return (
      <html lang="en">
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <meta name="color-scheme" content="light dark" />
          <meta name="description" content={description} />
          <title>{title}</title>
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any" />
          <style nonce={nonce} innerHTML={unsafeHTML(CRITICAL_STYLES)} />
          {includeDeferredStyles ? (
            <link rel="stylesheet" href="/styles.css?v=1" />
          ) : (
            <link rel="preload" href="/styles.css?v=1" as="style" />
          )}
          <script nonce={nonce} innerHTML={unsafeHTML(HEAD_INIT_SCRIPT)} />
          <script type="speculationrules" nonce={nonce} innerHTML={unsafeHTML(SPECULATION_RULES)} />
          {head}
          <ImportMap value={importMap} />
          <script type="module" src={href} nonce={nonce} />
        </head>
        <body>{children}</body>
      </html>
    )
  }
}
