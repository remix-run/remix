import { expect } from '@remix-run/assert'
import { describe, it, type TestContext } from '@remix-run/test'
import { clientEntry, Frame, Portal, navigate, on, run } from '@remix-run/component'
import type { Handle, RemixNode } from '@remix-run/component'
import { renderToStream } from '@remix-run/component/server'
import * as dialog from './dialog.ts'
import * as popover from './popover.ts'
import * as toast from './toast.tsx'

const App = clientEntry('/js/app.js#App', function App(handle: Handle<{ label: string }>) {
  let manager = toast.createToastManager()
  return () => (
    <>
      <dialog.Context>
        <button id="trigger" mix={dialog.trigger()}>
          {handle.props.label}
        </button>
        <dialog.Portal>
          <dialog.SurfaceContext>
            <div mix={dialog.backdrop()} />
            <section aria-label="Dialog" mix={dialog.surface()}>
              <input id="field" aria-label="Field" />
              <Popup />
              <button
                id="publish"
                mix={on('click', () => {
                  manager.add({ title: 'Saved' })
                })}
              >
                Publish notification
              </button>
              <dialog.Context>
                <button id="child-trigger" mix={dialog.trigger()}>
                  Open child
                </button>
                <dialog.Portal>
                  <dialog.SurfaceContext>
                    <section id="child" aria-label="Child" mix={dialog.surface()}>
                      <input id="child-field" aria-label="Child field" />
                    </section>
                  </dialog.SurfaceContext>
                </dialog.Portal>
              </dialog.Context>
              <button id="close" mix={dialog.close()}>
                Close
              </button>
            </section>
          </dialog.SurfaceContext>
        </dialog.Portal>
      </dialog.Context>
      <Portal>
        <toast.Context manager={manager}>
          {(items) => (
            <section id="notifications" mix={toast.root({ label: 'Notifications' })}>
              {items.map((item) => (
                <toast.ItemContext key={item.id} value={item.id}>
                  <article mix={toast.item()}>
                    <h2 mix={toast.title()}>{item.title}</h2>
                    <button id="dismiss" mix={toast.close()}>
                      Dismiss notification
                    </button>
                  </article>
                </toast.ItemContext>
              ))}
            </section>
          )}
        </toast.Context>
      </Portal>
    </>
  )
})

function get(selector: string) {
  let node = document.querySelector<HTMLElement>(selector)
  if (!node) throw new Error(`Missing ${selector}`)
  return node
}

function supportsFrameNavigation() {
  return (
    !!window.navigation &&
    typeof NavigateEvent !== 'undefined' &&
    'sourceElement' in NavigateEvent.prototype
  )
}

// Hydrates a server-rendered document, then opens the modal dialog with focus in its field.
async function openModal(t: TestContext, { framed = false } = {}) {
  let original = document.documentElement.innerHTML
  let url = location.href
  let historyState = history.state
  let parsed = new DOMParser().parseFromString(
    await toHtml(<Document label="Initial" framed={framed} />),
    'text/html',
  )
  document.documentElement.innerHTML = parsed.documentElement.innerHTML

  let app = run({
    loadModule: () => App,
    async resolveFrame(src: string) {
      let pathname = new URL(src, location.href).pathname
      if (pathname === '/frame') {
        return await toHtml(
          <>
            <section id="frame-sibling">Frame sibling</section>
            <App label="Reloaded frame" />
          </>,
        )
      }
      if (pathname === '/next') return await toHtml(<Document label="Reloaded" />)
      throw new Error(`Unexpected frame source ${src}`)
    },
  })
  t.after(() => {
    app.dispose()
    history.replaceState(historyState, '', url)
    document.documentElement.innerHTML = original
  })
  await app.ready()

  get('#trigger').click()
  app.flush()
  await t.waitFor(() => expect(get('[role="dialog"]').hasAttribute('data-open')).toBe(true))
  get('#field').focus()
  return app
}

function expectModalIntact(shielded: string[]) {
  expect(getComputedStyle(document.documentElement).overflow).toBe('hidden')
  for (let selector of shielded) {
    expect(get(selector).hasAttribute('inert')).toBe(true)
    expect(get(selector).getAttribute('aria-hidden')).toBe('true')
  }
  expect(document.activeElement).toBe(get('#field'))
  expect(get('[role="dialog"]').hasAttribute('data-open')).toBe(true)
}

async function expectCloseReleases(
  t: TestContext,
  app: Awaited<ReturnType<typeof openModal>>,
  shielded: string[],
) {
  get('#close').click()
  app.flush()
  await t.waitFor(() => expect(get('[role="dialog"]').hasAttribute('data-open')).toBe(false))
  expect(getComputedStyle(document.documentElement).overflow).toBe('visible')
  for (let selector of shielded) {
    expect(get(selector).hasAttribute('inert')).toBe(false)
    expect(get(selector).hasAttribute('aria-hidden')).toBe(false)
  }
  expect(document.activeElement).toBe(get('#trigger'))
}

describe('modal dialog during frame reloads and client navigation', () => {
  it('blocks background interaction and scrolling and keeps focus in the dialog after a top-frame reload', async (t) => {
    let app = await openModal(t)
    let shielded = ['#header', '#main', '#footer']
    expectModalIntact(shielded)

    let field = get('#field')
    app.frames.top.src = '/next'
    await app.frames.top.reload()

    expect(get('#field')).toBe(field)
    expect(document.activeElement).toBe(get('#field'))
    expect(get('#header').textContent).toBe('Reloaded')
    await t.waitFor(() => expectModalIntact(shielded))
    await expectCloseReleases(t, app, shielded)
  })

  it('keeps background content blocked and hidden from screen readers after a named frame reload', async (t) => {
    let app = await openModal(t, { framed: true })
    let shielded = ['#header', '#footer', '#frame-sibling']
    expectModalIntact(shielded)

    let frame = app.frames.get('content')
    if (!frame) throw new Error('Missing content frame')
    let field = get('#field')
    await frame.reload()
    expect(get('#field')).toBe(field)

    await t.waitFor(() => expectModalIntact(shielded))
    await expectCloseReleases(t, app, shielded)
  })

  it('blocks background interaction and scrolling and keeps focus in the dialog after client navigation', async (t) => {
    if (!supportsFrameNavigation()) return
    let app = await openModal(t)
    let shielded = ['#header', '#main', '#footer']

    let field = get('#field')
    await navigate('/next')

    expect(get('#field')).toBe(field)
    expect(document.activeElement).toBe(get('#field'))
    expect(get('#header').textContent).toBe('Reloaded')
    await t.waitFor(() => expectModalIntact(shielded))
    await expectCloseReleases(t, app, shielded)
  })

  it('restores focus to the innermost modal after navigation', async (t) => {
    if (!supportsFrameNavigation()) return
    let app = await openModal(t)
    get('#child-trigger').click()
    app.flush()
    await t.waitFor(() => expect(document.activeElement).toBe(get('#child-field')))

    await navigate('/next?nested')

    expect(document.activeElement).toBe(get('#child-field'))
  })

  it("returns focus to the dialog's popover input after navigation, even when rendered outside the dialog", async (t) => {
    if (!supportsFrameNavigation()) return
    let app = await openModal(t)
    get('#popup-trigger').click()
    app.flush()
    await t.waitFor(() => expect(document.activeElement).toBe(get('#popup-field')))
    let field = get('#popup-field')

    await navigate('/next?popup')

    expect(document.activeElement).toBe(field)
    expect(field.closest('[inert], [aria-hidden="true"]')).toBe(null)
  })

  it('does not move focus back to the dialog after navigating from a toast notification', async (t) => {
    if (!supportsFrameNavigation()) return
    let app = await openModal(t)
    get('#publish').click()
    app.flush()
    get('#dismiss').focus()
    expect(document.activeElement).toBe(get('#dismiss'))

    await navigate('/next?toast-reset')

    expect(document.activeElement).toBe(document.body)
    expect(get('[role="dialog"]').hasAttribute('data-open')).toBe(true)
    expect(get('#notifications').closest('[inert], [aria-hidden="true"]')).toBe(null)

    get('#field').focus()
    await navigate('/next?modal-again')
    expect(document.activeElement).toBe(get('#field'))
  })
})

function Popup(handle: Handle) {
  let open = false
  return () => (
    <popover.Context>
      <button
        id="popup-trigger"
        mix={[
          popover.anchor({}),
          on('click', () => {
            open = true
            void handle.update()
          }),
        ]}
      >
        Open popup
      </button>
      <popover.Portal>
        <popover.SurfaceContext>
          <div
            id="popup"
            mix={popover.surface({
              open,
              onHide() {
                open = false
                void handle.update()
              },
            })}
          >
            <input id="popup-field" aria-label="Popup field" mix={popover.focusOnShow()} />
          </div>
        </popover.SurfaceContext>
      </popover.Portal>
    </popover.Context>
  )
}

function Document(handle: Handle<{ label: string; framed?: boolean }>) {
  return () => (
    <html>
      <head />
      <body>
        <header id="header">{handle.props.label}</header>
        {handle.props.framed ? (
          <Frame name="content" src="/frame" />
        ) : (
          <main id="main">
            <App label={handle.props.label} />
          </main>
        )}
        <footer id="footer">{handle.props.label}</footer>
      </body>
    </html>
  )
}

async function toHtml(node: RemixNode) {
  let reader = renderToStream(node, {
    resolveFrame: async () =>
      await toHtml(
        <>
          <section id="frame-sibling">Frame sibling</section>
          <App label="Frame" />
        </>,
      ),
  }).getReader()
  let decoder = new TextDecoder()
  let html = ''
  for (;;) {
    let { done, value } = await reader.read()
    if (done) return html
    html += decoder.decode(value)
  }
}
