// Delete this file and put your own home page in app/actions/controller.tsx
import type { Handle } from 'remix/component'
import { css } from 'remix/component'

import { Document } from './document.tsx'
import { PromptButton } from './public/prompt-button.tsx'

const PROMPTS = [
  'I want to build a simple headless Shopify store, what does Remix have available to help scaffold this?',
  'Add a sqlite database with a users table and scaffold a signup flow',
  'Make a copy to clipboard component that confirms to the user it was copied then resets after a few seconds',
  'Add compression middleware',
]

const SOCIAL_LINKS = [
  {
    href: 'https://github.com/remix-run/remix',
    label: 'GitHub',
    icon: 'github',
    viewBox: '0 0 20 19.67',
  },
  { href: 'https://x.com/remix_run', label: 'X', icon: 'x', viewBox: '0 0 18.33 16.57' },
  {
    href: 'https://www.youtube.com/@Remix-Run',
    label: 'YouTube',
    icon: 'youtube',
    viewBox: '0 0 20 14.07',
  },
  {
    href: 'https://discord.gg/xwx7mMzVkA',
    label: 'Discord',
    icon: 'discord',
    viewBox: '0 0 20 15.24',
  },
]

export function HomePage() {
  return () => (
    <Document
      head={
        <>
          <link
            rel="preload"
            href="/remix-wordmark.svg"
            as="image"
            type="image/svg+xml"
            fetchPriority="high"
          />
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
          <link
            rel="stylesheet"
            href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;700&display=swap"
            fetchPriority="high"
          />
        </>
      }
    >
      <main
        mix={css({
          '--surface-0': '#dee2e6',
          '--surface-3': '#f0f4f7',
          '--surface-4': '#f7fbff',
          '--text-primary': '#313539',
          '--text-tertiary': '#94989c',
          '--brand-blue': '#2dacf9',
          '@media (prefers-color-scheme: dark)': {
            '--surface-0': '#1e2226',
            '--surface-3': '#313539',
            '--surface-4': '#363a3e',
            '--text-primary': '#dee2e6',
          },
          '& *, & *::before, & *::after': { boxSizing: 'border-box' },
          padding: '48px 24px',
          minHeight: '100vh',
          background: 'var(--surface-0)',
          color: 'var(--text-primary)',
          font: "14px/1.5 'JetBrains Mono', ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
          WebkitFontSmoothing: 'antialiased',
          display: 'grid',
          placeItems: 'center',
        })}
      >
        <div
          mix={css({
            width: '100%',
            maxWidth: '820px',
            display: 'grid',
            justifyItems: 'center',
            gap: '72px',
          })}
        >
          <section
            aria-label="Welcome"
            mix={css({ display: 'grid', justifyItems: 'center', gap: '36px', width: '100%' })}
          >
            <p
              mix={css({
                margin: 0,
                fontWeight: 700,
                lineHeight: 1.33,
                textTransform: 'uppercase',
                letterSpacing: '0.1em',
              })}
            >
              Welcome to
            </p>
            <img
              src="/remix-wordmark.svg"
              alt="Remix"
              width={820}
              height={73}
              fetchPriority="high"
              mix={css({ width: '100%', height: 'auto', display: 'block' })}
            />
          </section>

          <section
            aria-label="Getting started"
            mix={css({
              display: 'flex',
              gap: '16px',
              justifyContent: 'center',
              '@media (max-width: 720px)': { flexDirection: 'column', width: '100%' },
            })}
          >
            <div mix={[cardStyle, css({ flex: 'none' })]}>
              <h2 mix={cardHeaderStyle}>Get started</h2>
              <ul mix={css({ listStyle: 'none', margin: 0, padding: 0, width: '100%' })}>
                <li>
                  <CardLink
                    href="https://docs.remix.run"
                    icon="atom"
                    viewBox="0 0 17.5 17.5"
                    label="Remix Docs"
                  />
                </li>
                <li>
                  <CardLink
                    href="https://discord.gg/xwx7mMzVkA"
                    icon="discord-face"
                    viewBox="0 0 25.5 19.4"
                    label="Join Discord"
                  />
                </li>
              </ul>
            </div>

            <div
              mix={[
                cardStyle,
                css({
                  width: '540px',
                  justifyContent: 'center',
                  '@media (max-width: 720px)': { width: '100%' },
                }),
              ]}
            >
              <h2 mix={cardHeaderStyle}>Coding with AI?</h2>
              <div mix={css({ width: '100%' })}>
                <p mix={css({ margin: 0, padding: '0 16px 16px', lineHeight: 1.67 })}>
                  Navigate to this project folder using your preferred AI-powered tool, and try
                  copying any of these prompts into the agent chat:
                </p>
                {PROMPTS.map((text) => (
                  <PromptButton key={text} text={text} />
                ))}
              </div>
            </div>
          </section>

          <footer mix={css({ display: 'grid', justifyItems: 'center', gap: '10px' })}>
            <div mix={css({ display: 'flex', gap: '24px', alignItems: 'center' })}>
              <svg
                role="img"
                aria-label="Remix"
                viewBox="0 0 163 16"
                mix={css({
                  display: 'block',
                  height: '8px',
                  width: 'calc(8px * 163 / 16)',
                  opacity: 0.55,
                })}
              >
                <use href="/welcome-icons.svg#footer-wordmark" />
              </svg>
              <nav
                aria-label="Remix social links"
                mix={css({
                  display: 'flex',
                  gap: '16px',
                  color: 'var(--text-tertiary)',
                  '& a': {
                    width: '20px',
                    height: '20px',
                    display: 'inline-flex',
                    color: 'inherit',
                    transition: 'color 150ms ease',
                  },
                  '& a:hover, & a:focus-visible': {
                    color: 'var(--text-primary)',
                    outline: 'none',
                  },
                  '& svg': { width: '100%', height: '100%', display: 'block' },
                })}
              >
                {SOCIAL_LINKS.map((link) => (
                  <a key={link.href} href={link.href} aria-label={link.label}>
                    <svg viewBox={link.viewBox} aria-hidden="true">
                      <use href={`/welcome-icons.svg#${link.icon}`} />
                    </svg>
                  </a>
                ))}
              </nav>
            </div>
            <div
              mix={css({
                display: 'grid',
                gap: '12px',
                fontSize: '10px',
                lineHeight: 1.6,
                letterSpacing: '0.05em',
                color: 'var(--text-tertiary)',
                textAlign: 'center',
                '& p': { margin: 0, whiteSpace: 'nowrap' },
              })}
            >
              <p>DOCS AND EXAMPLES LICENSED UNDER MIT</p>
              <p>&copy;2026 SHOPIFY, INC.</p>
            </div>
          </footer>
        </div>
      </main>
    </Document>
  )
}

const cardStyle = css({
  background: 'var(--surface-3)',
  borderRadius: '20px',
  padding: '32px 16px 16px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: '32px',
})

const cardHeaderStyle = css({
  margin: 0,
  width: '100%',
  padding: '0 16px',
  fontSize: '14px',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.1em',
})

function CardLink(handle: Handle<{ href: string; icon: string; viewBox: string; label: string }>) {
  return () => {
    let { href, icon, viewBox, label } = handle.props

    return (
      <a
        href={href}
        mix={css({
          display: 'flex',
          gap: '16px',
          alignItems: 'center',
          padding: '16px',
          borderRadius: '12px',
          color: 'inherit',
          textDecoration: 'none',
          whiteSpace: 'nowrap',
          transition: 'background-color 150ms ease, color 150ms ease',
          '&:hover, &:focus-visible': {
            background: 'var(--surface-4)',
            color: 'var(--brand-blue)',
            outline: 'none',
          },
          '& svg': { flex: 'none', width: '20px', height: '20px', marginRight: '4px' },
        })}
      >
        <svg viewBox={viewBox} aria-hidden="true">
          <use href={`/welcome-icons.svg#${icon}`} />
        </svg>
        {label}
      </a>
    )
  }
}
