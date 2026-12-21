import type { Handle, RemixNode } from 'remix/component'

import { designSystem } from './design-system.ts'
import * as styles from './styles.ts'

const { tokens } = designSystem

const baseStyles = `
@layer base, rmx;

@layer base {
  * {
    margin: 0;
    padding: 0;
    box-sizing: border-box;
  }

  button,
  input,
  textarea,
  select {
    font: inherit;
  }

  h1,
  h2,
  h3,
  h4,
  h5,
  h6 {
    font-weight: ${tokens.typography.weight.semibold};
    line-height: ${tokens.typography.lineHeight.heading};
  }

  a {
    color: inherit;
  }
}
`

interface DocumentProps {
  title: string
  children: RemixNode
}

export function Document(handle: Handle<DocumentProps>) {
  return () => (
    <html lang="en">
      <head>
        <meta charSet="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <link rel="icon" href="/favicon.ico" sizes="32x32" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any" />
        <title>{handle.props.title}</title>
        <style>{baseStyles}</style>
      </head>
      <body mix={styles.page}>{handle.props.children}</body>
    </html>
  )
}
