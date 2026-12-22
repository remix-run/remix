import { expect } from '@remix-run/assert'
import { afterEach, describe, it } from '@remix-run/test'
import { createMixin, Frame, on } from '../index.ts'
import { clientEntry, type EntryComponent } from '../runtime/client-entries.ts'
import type { Handle, RemixNode } from '../runtime/component.ts'
import { invariant } from '../runtime/vnode.ts'
import { run } from '../runtime/run.ts'
import { renderToStream } from '../server/stream.ts'
import { drain } from './utils.ts'

async function expectSingleClick(renderContent: (Inner: EntryComponent) => RemixNode) {
  let clicks = 0
  let updateOuter = () => {}
  let Inner = clientEntry('/inner.js#Inner', function Inner() {
    return () => (
      <button
        mix={[
          on('click', () => {
            clicks++
          }),
        ]}
      >
        Inner
      </button>
    )
  })
  let Outer = clientEntry('/outer.js#Outer', function Outer(handle: Handle) {
    updateOuter = () => {
      void handle.update()
    }
    return () => renderContent(Inner)
  })

  document.body.innerHTML = await drain(renderToStream(<Outer />))
  let app = run({
    loadModule(moduleUrl, exportName) {
      if (moduleUrl === '/outer.js' && exportName === 'Outer') return Outer
      if (moduleUrl === '/inner.js' && exportName === 'Inner') return Inner
      throw new Error(`Unexpected client entry: ${moduleUrl}#${exportName}`)
    },
  })

  try {
    await app.ready()
    let button = document.querySelector('button')
    invariant(button)
    button.click()
    let initialClicks = clicks

    updateOuter()
    app.flush()
    expect(document.querySelector('button')).toBe(button)
    button.click()
    expect([initialClicks, clicks]).toEqual([1, 2])
  } finally {
    app.dispose()
  }
}

async function expectDeferredRemoval(nestedEntry: boolean) {
  let removal = Promise.withResolvers<void>()
  let beforeRemoveCalls = 0
  let removeCalls = 0
  let removed = Promise.withResolvers<void>()
  let hideInner = () => {}
  let withDeferredRemove = createMixin((handle) => {
    handle.addEventListener('beforeRemove', (event) => {
      beforeRemoveCalls++
      event.persistNode(() => removal.promise)
    })
    handle.addEventListener('remove', () => {
      removeCalls++
      removed.resolve()
    })
    return () => {}
  })

  function Content() {
    return () => (
      <div id="deferred-remove" key="inner" mix={[withDeferredRemove()]}>
        Inner
      </div>
    )
  }
  let Inner = nestedEntry ? clientEntry('/inner.js#Inner', Content) : Content
  let Outer = clientEntry('/outer.js#Outer', function Outer(handle: Handle) {
    let visible = true
    hideInner = () => {
      visible = false
      void handle.update()
    }
    return () => <section>{visible ? <Inner /> : null}</section>
  })

  document.body.innerHTML = await drain(renderToStream(<Outer />))
  beforeRemoveCalls = 0
  removeCalls = 0
  let app = run({
    loadModule(moduleUrl, exportName) {
      if (moduleUrl === '/outer.js' && exportName === 'Outer') return Outer
      if (moduleUrl === '/inner.js' && exportName === 'Inner') return Inner
      throw new Error(`Unexpected client entry: ${moduleUrl}#${exportName}`)
    },
  })

  try {
    await app.ready()
    let element = document.getElementById('deferred-remove')
    invariant(element)

    hideInner()
    app.flush()
    let pendingRemoval = {
      beforeRemoveCalls,
      removeCalls,
      retained: document.getElementById('deferred-remove') === element,
    }

    removal.resolve()
    await removed.promise
    expect(pendingRemoval).toEqual({ beforeRemoveCalls: 1, removeCalls: 0, retained: true })
    expect(removeCalls).toBe(1)
    expect(document.getElementById('deferred-remove')).toBe(null)
  } finally {
    removal.resolve()
    app.dispose()
  }
}

describe('nested client entry regressions', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.head.innerHTML = ''
  })

  it('attaches one listener when an imported entry is directly inside a host element', async () => {
    await expectSingleClick((Inner) => (
      <section>
        <Inner />
      </section>
    ))
  })

  it('attaches one listener when an imported entry is returned directly', async () => {
    await expectSingleClick((Inner) => <Inner />)
  })

  it('attaches one listener when an imported entry is inside a fragment', async () => {
    await expectSingleClick((Inner) => (
      <section>
        <>
          <Inner />
        </>
      </section>
    ))
  })

  it('attaches one listener when an imported entry is inside a wrapper component', async () => {
    function Wrapper(handle: Handle<{ children: RemixNode }>) {
      return () => handle.props.children
    }
    await expectSingleClick((Inner) => (
      <section>
        <Wrapper>
          <Inner />
        </Wrapper>
      </section>
    ))
  })

  it('defers removal of an ordinary child component until persistence finishes', async () => {
    await expectDeferredRemoval(false)
  })

  it('defers removal of an imported client entry until persistence finishes', async () => {
    await expectDeferredRemoval(true)
  })

  function loadEntries(entries: Record<string, Function | Promise<Function>>) {
    return (moduleUrl: string, exportName: string) => {
      let key = `${moduleUrl}#${exportName}`
      let entry = entries[key]
      if (entry) return entry
      throw new Error(`Unexpected client entry: ${key}`)
    }
  }

  it('hydrates a client entry passed as a prop to another client entry', async (t) => {
    let outerSetups = 0
    let toggleSetups = 0
    let updateOuter = () => {}
    let Toggle = clientEntry('/toggle.js#Toggle', function Toggle(handle: Handle) {
      toggleSetups++
      let pressed = false
      return () => (
        <button
          mix={on('click', () => {
            pressed = !pressed
            void handle.update()
          })}
        >
          {pressed ? 'On' : 'Off'}
        </button>
      )
    })
    let Outer = clientEntry(
      '/outer.js#Outer',
      function Outer(handle: Handle<{ children: RemixNode }>) {
        outerSetups++
        let count = 0
        updateOuter = () => {
          count++
          void handle.update()
        }
        return () => <section data-count={count}>{handle.props.children}</section>
      },
    )

    document.body.innerHTML = await drain(
      renderToStream(
        <Outer>
          <Toggle />
        </Outer>,
      ),
    )
    expect([outerSetups, toggleSetups]).toEqual([1, 1])

    let app = run({
      loadModule: loadEntries({ '/outer.js#Outer': Outer, '/toggle.js#Toggle': Toggle }),
    })
    t.after(() => app.dispose())
    await app.ready()
    expect([outerSetups, toggleSetups]).toEqual([2, 2])

    let button = document.querySelector('button')
    invariant(button)
    expect(button.textContent).toBe('Off')

    button.click()
    app.flush()
    expect(button.textContent).toBe('On')

    updateOuter()
    app.flush()
    expect(document.querySelector('section')?.getAttribute('data-count')).toBe('1')
    expect(document.querySelector('button')).toBe(button)
    expect(button.textContent).toBe('On')

    button.click()
    app.flush()
    expect(button.textContent).toBe('Off')
  })

  it('dynamically loads and mounts an unrendered client entry passed in props', async (t) => {
    let openDialog = () => {}
    let leafMounted = Promise.withResolvers<void>()
    let clicks = 0
    let Toggle = clientEntry(
      '/toggle.js#Toggle',
      function Toggle(handle: Handle<{ label: string }>) {
        handle.queueTask(() => leafMounted.resolve())
        return () => (
          <button
            mix={on('click', () => {
              clicks++
            })}
          >
            {handle.props.label}
          </button>
        )
      },
    )
    let Dialog = clientEntry(
      '/dialog.js#Dialog',
      function Dialog(handle: Handle<{ children: RemixNode }>) {
        let open = false
        openDialog = () => {
          open = true
          void handle.update()
        }
        return () => <section>{open ? handle.props.children : null}</section>
      },
    )

    document.body.innerHTML = await drain(
      renderToStream(
        <Dialog>
          <Toggle label="Confirm" />
        </Dialog>,
      ),
    )
    expect(document.querySelector('button')).toBe(null)

    let loadModule = loadEntries({ '/dialog.js#Dialog': Dialog, '/toggle.js#Toggle': Toggle })
    let app = run({
      async loadModule(url, name) {
        return loadModule(url, name)
      },
    })
    t.after(() => app.dispose())
    await app.ready()

    openDialog()
    app.flush()
    await leafMounted.promise
    let button = document.querySelector('button')
    invariant(button)
    expect(button.textContent).toBe('Confirm')
    button.click()
    expect(clicks).toBe(1)
  })

  it('replaces a nested client entry boundary when switching to a different client entry in props', async (t) => {
    let switchEntry = () => {}
    let secondMounted = Promise.withResolvers<void>()
    let clicksA = 0
    let clicksB = 0
    let EntryA = clientEntry('/a.js#EntryA', function EntryA(handle: Handle<{ label: string }>) {
      return () => (
        <button
          id="entry-a"
          mix={on('click', () => {
            clicksA++
          })}
        >
          {handle.props.label}
        </button>
      )
    })
    let EntryB = clientEntry('/b.js#EntryB', function EntryB(handle: Handle<{ label: string }>) {
      handle.queueTask(() => secondMounted.resolve())
      return () => (
        <button
          id="entry-b"
          mix={on('click', () => {
            clicksB++
          })}
        >
          {handle.props.label}
        </button>
      )
    })
    let Switcher = clientEntry(
      '/switcher.js#Switcher',
      function Switcher(handle: Handle<{ first: RemixNode; second: RemixNode }>) {
        let showFirst = true
        switchEntry = () => {
          showFirst = false
          void handle.update()
        }
        return () => <section>{showFirst ? handle.props.first : handle.props.second}</section>
      },
    )

    document.body.innerHTML = await drain(
      renderToStream(
        <Switcher first={<EntryA label="First" />} second={<EntryB label="Second" />} />,
      ),
    )
    let app = run({
      loadModule: loadEntries({
        '/switcher.js#Switcher': Switcher,
        '/a.js#EntryA': EntryA,
        '/b.js#EntryB': EntryB,
      }),
    })
    t.after(() => app.dispose())
    await app.ready()

    document.getElementById('entry-a')?.click()
    expect(clicksA).toBe(1)

    switchEntry()
    app.flush()
    await secondMounted.promise

    expect(document.getElementById('entry-a')).toBe(null)
    let buttonB = document.getElementById('entry-b')
    invariant(buttonB)
    expect(buttonB.textContent).toBe('Second')
    buttonB.click()
    expect(clicksB).toBe(1)
  })

  it('preserves context set on a rendered nested client entry across hydration and outer updates', async (t) => {
    let updateOuter = () => {}
    let errorSpy = t.mock.method(console, 'error', () => {})

    function Consumer(handle: Handle) {
      let ctx = handle.context.get(Toggle)
      return () => <span id="ctx-value">{ctx?.id ?? 'NO-CTX'}</span>
    }

    let Toggle = clientEntry(
      '/toggle.js#Toggle',
      function Toggle(handle: Handle<{ children?: RemixNode }, { id: string }>) {
        handle.context.set({ id: 'toggle-ctx' })
        return () => <div className="toggle">{handle.props.children}</div>
      },
    )
    let Outer = clientEntry(
      '/outer.js#Outer',
      function Outer(handle: Handle<{ children?: RemixNode }>) {
        updateOuter = () => void handle.update()
        return () => <section>{handle.props.children}</section>
      },
    )

    document.body.innerHTML = await drain(
      renderToStream(
        <Outer>
          <Toggle>
            <Consumer />
          </Toggle>
        </Outer>,
      ),
    )
    let app = run({
      loadModule: loadEntries({ '/outer.js#Outer': Outer, '/toggle.js#Toggle': Toggle }),
    })
    t.after(() => app.dispose())
    await app.ready()
    expect(document.getElementById('ctx-value')?.textContent).toBe('toggle-ctx')
    expect(errorSpy).not.toHaveBeenCalled()

    updateOuter()
    app.flush()
    expect(document.getElementById('ctx-value')?.textContent).toBe('toggle-ctx')
  })

  it('does not let a different serialized client entry adopt an unrelated hydration boundary', async (t) => {
    let clientOnly = false
    let EntryA = clientEntry('/a.js#EntryA', function EntryA(handle: Handle<{ label: string }>) {
      return () => <b className="a">{`A:${handle.props.label}`}</b>
    })
    let EntryB = clientEntry('/b.js#EntryB', function EntryB(handle: Handle<{ label: string }>) {
      return () => <b className="b">{`B:${handle.props.label}`}</b>
    })
    let Outer = clientEntry(
      '/outer.js#Outer',
      function Outer(handle: Handle<{ a: RemixNode; b: RemixNode }>) {
        return () => (
          <section>
            {clientOnly ? handle.props.b : null}
            {handle.props.a}
          </section>
        )
      },
    )

    document.body.innerHTML = await drain(
      renderToStream(
        <div>
          <EntryB label="preloaded" />
          <Outer a={<EntryA label="from-a" />} b={<EntryB label="from-b" />} />
        </div>,
      ),
    )
    let ssrNodeA = document.querySelector('section .a')
    invariant(ssrNodeA)
    clientOnly = true

    let app = run({
      loadModule: loadEntries({
        '/outer.js#Outer': Outer,
        '/a.js#EntryA': EntryA,
        '/b.js#EntryB': EntryB,
      }),
    })
    t.after(() => app.dispose())
    await app.ready()
    expect(document.querySelector('section')?.textContent).toBe('B:from-bA:from-a')
    expect(document.querySelectorAll('section .a')).toHaveLength(1)
    expect(document.querySelector('section .a')).toBe(ssrNodeA)
  })

  it('updates nested client entry props in place across a frame reload', async (t) => {
    let version = 1
    let toggleSetups = 0
    let Toggle = clientEntry(
      '/toggle.js#Toggle',
      function Toggle(handle: Handle<{ label: string }>) {
        toggleSetups++
        let pressed = false
        return () => (
          <button
            mix={on('click', () => {
              pressed = !pressed
              void handle.update()
            })}
          >
            {`${handle.props.label}:${pressed ? 'On' : 'Off'}`}
          </button>
        )
      },
    )
    let Outer = clientEntry(
      '/outer.js#Outer',
      function Outer(handle: Handle<{ children: RemixNode }>) {
        return () => <section>{handle.props.children}</section>
      },
    )

    let renderPage = (v: number) =>
      drain(
        renderToStream(
          <html>
            <body>
              <Outer>
                <Toggle label={`v${v}`} />
              </Outer>
            </body>
          </html>,
        ),
      )

    let initialDoc = new DOMParser().parseFromString(await renderPage(version), 'text/html')
    document.body.innerHTML = initialDoc.body.innerHTML
    let app = run({
      loadModule: loadEntries({ '/outer.js#Outer': Outer, '/toggle.js#Toggle': Toggle }),
      resolveFrame: () => renderPage(version),
    })
    t.after(() => app.dispose())
    await app.ready()

    let button = document.querySelector('button')
    invariant(button)
    expect(button.textContent).toBe('v1:Off')

    button.click()
    app.flush()
    expect(button.textContent).toBe('v1:On')

    version = 2
    await app.frames.top.reload()
    app.flush()
    expect(document.querySelector('button')).toBe(button)
    expect(button.textContent).toBe('v2:On')
    expect(toggleSetups).toBe(3)
  })

  it('hydrates a cached child client entry inside an SSR frame enclosed by a cached parent client entry', async (t) => {
    let Parent = clientEntry(
      '/cached-parent.js#Parent',
      function Parent(handle: Handle<{ children?: RemixNode }, { label: string }>) {
        handle.context.set({ label: 'parent-context' })
        return () => <section className="parent">{handle.props.children}</section>
      },
    )
    let Child = clientEntry('/cached-child.js#Child', function Child(handle: Handle) {
      let ctx = handle.context.get(Parent)
      return () => <span id="child-ctx">{ctx?.label ?? 'MISSING'}</span>
    })

    let resolveFrame = async (src: string) => {
      if (src === '/child') {
        return await drain(renderToStream(<Child />))
      }
      return ''
    }

    document.body.innerHTML = await drain(
      renderToStream(
        <Parent>
          <Frame src="/child" />
        </Parent>,
        { resolveFrame },
      ),
    )

    let app = run({
      loadModule(moduleUrl, exportName) {
        if (moduleUrl === '/cached-parent.js' && exportName === 'Parent') return Parent
        if (moduleUrl === '/cached-child.js' && exportName === 'Child') return Child
        throw new Error(`Unexpected client entry: ${moduleUrl}#${exportName}`)
      },
      resolveFrame,
    })
    t.after(() => app.dispose())
    await app.ready()

    expect(document.getElementById('child-ctx')?.textContent).toBe('parent-context')
  })
})
