import type { Handle, RemixNode } from 'remix/component'
import { css } from 'remix/component'
import { ImportMap } from 'remix/component/server'
import { getContext } from 'remix/middleware/async-context'
import { getCspNonce } from 'remix/middleware/csp'

import { getAssetEntry } from '../middleware/asset-entry.ts'
import { getTheme } from '../utils/context.ts'

export interface DocumentProps {
  title?: string
  head?: RemixNode
  children?: RemixNode
}

export function Document(handle: Handle<DocumentProps>) {
  return () => {
    let { title = 'Record Store', head, children } = handle.props
    let { scriptEntry, stylesheetHref } = getAssetEntry()
    let { href, importMap, preloads } = scriptEntry
    let nonce = getCspNonce(getContext())

    return (
      // The theme toggle owns data-theme after hydration, so navigations keep its live value.
      <html lang="en" data-theme={getTheme()} data-rmx-preserve-attrs="data-theme">
        <head>
          <meta charSet="UTF-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1.0" />
          <title>{title}</title>
          {head}
          <link rel="icon" href="/favicon.ico" sizes="32x32" />
          <link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any" />
          <link rel="stylesheet" href={stylesheetHref} />
          <ImportMap value={importMap} />
          {preloads.map((preloadHref) => (
            <link key={preloadHref} rel="modulepreload" href={preloadHref} nonce={nonce} />
          ))}
          <script type="module" src={href} nonce={nonce} />
        </head>
        <body
          mix={css({
            fontFamily: 'system-ui, -apple-system, sans-serif',
            lineHeight: 1.6,
            color: 'var(--text)',
            background: 'var(--page)',
          })}
        >
          {children}
        </body>
      </html>
    )
  }
}
