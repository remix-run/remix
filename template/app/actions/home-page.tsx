// Delete this file and put your own home page in app/actions/controller.tsx
import type { Handle, RemixNode } from 'remix/component'
import { css } from 'remix/component'

import { Document } from './document.tsx'
import { PromptButton } from './public/prompt-button.tsx'

export function HomePage() {
  return () => (
    <Document
      head={
        <>
          <link rel="preconnect" href="https://fonts.googleapis.com" />
          <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
          <link
            rel="stylesheet"
            href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;700&display=swap"
          />
        </>
      }
    >
      <main
        mix={css({
          // Light-mode design tokens (default).
          '--surface-0': '#dee2e6',
          '--surface-3': '#f0f4f7',
          '--surface-4': '#f7fbff',
          '--text-primary': '#313539',
          '--text-tertiary': '#94989c',
          '--brand-blue': '#2dacf9',
          // Dark-mode overrides.
          '@media (prefers-color-scheme: dark)': {
            '--surface-0': '#1e2226',
            '--surface-3': '#313539',
            '--surface-4': '#363a3e',
            '--text-primary': '#dee2e6',
            '--text-tertiary': '#94989c',
          },
          '& *, & *::before, & *::after': { boxSizing: 'border-box' },
          margin: 0,
          padding: '48px 24px',
          minHeight: '100vh',
          background: 'var(--surface-0)',
          color: 'var(--text-primary)',
          fontFamily:
            "'JetBrains Mono', ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace",
          fontSize: '14px',
          lineHeight: 1.5,
          WebkitFontSmoothing: 'antialiased',
          MozOsxFontSmoothing: 'grayscale',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
        })}
      >
        <div
          mix={css({
            width: '100%',
            maxWidth: '820px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '72px',
          })}
        >
          <section
            aria-label="Welcome"
            mix={css({
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '36px',
              width: '100%',
            })}
          >
            <p
              mix={css({
                margin: 0,
                fontWeight: 700,
                fontSize: '14px',
                lineHeight: 1.33,
                textTransform: 'uppercase',
                letterSpacing: '0.1em',
                color: 'var(--text-primary)',
                textAlign: 'center',
              })}
            >
              Welcome to
            </p>
            <svg
              role="img"
              aria-label="Remix"
              viewBox="0 0 820 73"
              mix={css({
                width: '100%',
                height: 'auto',
                display: 'block',
                color: 'var(--text-primary)',
              })}
            >
              <use href="/welcome-icons.svg#wordmark-hero" />
            </svg>
          </section>

          <section
            aria-label="Getting started"
            mix={css({
              display: 'flex',
              gap: '16px',
              alignItems: 'stretch',
              justifyContent: 'center',
              width: 'auto',
              '@media (max-width: 720px)': {
                flexDirection: 'column',
                width: '100%',
              },
            })}
          >
            <div mix={[cardStyle, css({ flex: '0 0 auto' })]}>
              <h2 mix={cardHeaderStyle}>Get started</h2>
              <ul
                mix={css({
                  listStyle: 'none',
                  margin: 0,
                  padding: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                  width: '100%',
                })}
              >
                <li>
                  <CardLink
                    href="https://docs.remix.run"
                    icon={<WelcomeIcon id="atom" viewBox="0 0 17.5 17.5" />}
                    label="Remix Docs"
                  />
                </li>
                <li>
                  <CardLink
                    href="https://discord.gg/xwx7mMzVkA"
                    icon={<WelcomeIcon id="discord-face" viewBox="0 0 25.5 19.4" />}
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
              <div
                mix={css({
                  width: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'stretch',
                })}
              >
                <p
                  mix={css({
                    margin: 0,
                    padding: '0 16px 16px',
                    fontSize: '14px',
                    lineHeight: 1.67,
                    color: 'var(--text-primary)',
                  })}
                >
                  Navigate to this project folder using your preferred AI-powered tool, and try
                  copying any of these prompts into the agent chat:
                </p>
                <PromptButton text="I want to build a simple headless Shopify store, what does Remix have available to help scaffold this?" />
                <PromptButton text="Add a sqlite database with a users table and scaffold a signup flow" />
                <PromptButton text="Make a copy to clipboard component that confirms to the user it was copied then resets after a few seconds" />
                <PromptButton text="Add compression middleware" />
              </div>
            </div>
          </section>

          <footer
            mix={css({
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '10px',
            })}
          >
            <div
              mix={css({
                display: 'flex',
                gap: '24px',
                alignItems: 'center',
                justifyContent: 'center',
              })}
            >
              <span
                role="img"
                aria-label="Remix"
                mix={css({
                  display: 'block',
                  height: '8px',
                  width: 'calc(8px * 163 / 16)',
                  color: 'var(--text-primary)',
                  opacity: 0.55,
                  '& svg': { display: 'block', width: '100%', height: '100%' },
                })}
              >
                <svg viewBox="0 0 163 16" aria-hidden="true">
                  <use href="/welcome-icons.svg#footer-wordmark" />
                </svg>
              </span>
              <nav
                aria-label="Remix social links"
                mix={css({
                  display: 'flex',
                  gap: '16px',
                  alignItems: 'center',
                  justifyContent: 'flex-end',
                  color: 'var(--text-tertiary)',
                  '& a': {
                    width: '20px',
                    height: '20px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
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
                <a href="https://github.com/remix-run/remix" aria-label="GitHub">
                  <WelcomeIcon id="github" viewBox="0 0 20 19.67" />
                </a>
                <a href="https://x.com/remix_run" aria-label="X">
                  <WelcomeIcon id="x" viewBox="0 0 18.33 16.57" />
                </a>
                <a href="https://www.youtube.com/@Remix-Run" aria-label="YouTube">
                  <WelcomeIcon id="youtube" viewBox="0 0 20 14.07" />
                </a>
                <a href="https://discord.gg/xwx7mMzVkA" aria-label="Discord">
                  <WelcomeIcon id="discord" viewBox="0 0 20 15.24" />
                </a>
              </nav>
            </div>
            <div
              mix={css({
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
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
  display: 'flex',
  alignItems: 'flex-start',
  fontSize: '14px',
  fontWeight: 700,
  lineHeight: 1.5,
  textTransform: 'uppercase',
  letterSpacing: '0.1em',
  color: 'var(--text-primary)',
})

function CardLink(handle: Handle<{ href: string; icon: RemixNode; label: string }>) {
  return () => {
    let { href, icon, label } = handle.props

    return (
      <a
        href={href}
        mix={css({
          display: 'flex',
          gap: '16px',
          alignItems: 'center',
          padding: '16px',
          borderRadius: '12px',
          color: 'var(--text-primary)',
          textDecoration: 'none',
          background: 'transparent',
          transition: 'background-color 150ms ease, color 150ms ease',
          '&:hover, &:focus-visible': {
            background: 'var(--surface-4)',
            color: 'var(--brand-blue)',
            outline: 'none',
          },
        })}
      >
        <span
          aria-hidden="true"
          mix={css({
            flex: '0 0 24px',
            width: '24px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
            '& svg': {
              width: '20px',
              height: '20px',
              display: 'block',
            },
          })}
        >
          {icon}
        </span>
        <span mix={css({ fontSize: '14px', lineHeight: 1.5, whiteSpace: 'nowrap' })}>{label}</span>
      </a>
    )
  }
}

function WelcomeIcon(handle: Handle<{ id: string; viewBox: string }>) {
  return () => {
    let { id, viewBox } = handle.props

    return (
      <svg viewBox={viewBox} aria-hidden="true">
        <use href={`/welcome-icons.svg#${id}`} />
      </svg>
    )
  }
}
