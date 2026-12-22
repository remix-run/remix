import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createElement } from '../runtime/create-element.ts'
import { createRoot, createScheduler } from '../runtime/vdom.ts'
import {
  attrs,
  createMixin,
  css,
  on,
  ref,
  toMixin,
  unsafeHTML,
  type Mixable,
  type MixInput,
} from '../index.ts'
import { invariant } from '../runtime/vnode.ts'
import type { Handle, RemixNode } from '../runtime/component.ts'
import type { Props } from '../index.ts'

describe('vnode mixins', () => {
  it('does not add mix to props retained by a mixin on an empty host', () => {
    let seenProps: Array<Record<string, unknown>> = []
    let inspect = createMixin((_handle) => (props: Record<string, unknown>) => {
      seenProps.push(props)
    })
    let element = <input title="unchanged" mix={[inspect()]} />
    Object.freeze(element.props)

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(element)
    root.flush()

    expect(container.innerHTML).toBe('<input title="unchanged">')
    expect(seenProps).toEqual([{ title: 'unchanged' }])
  })

  it('keeps original props and earlier mixin inputs intact', () => {
    let seenProps: Array<Record<string, unknown>> = []
    let append = createMixin((handle) => (suffix: string, props: { title?: string }) => {
      seenProps.push(props)
      return <handle.element {...props} title={`${props.title}${suffix}`} />
    })
    let element = (
      <div title="base" mix={[append('-one'), append('-two')]}>
        Child
      </div>
    )
    Object.freeze(element.props)
    Object.freeze(element.props.mix)

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(element)
    root.flush()

    expect(container.innerHTML).toBe('<div title="base-one-two">Child</div>')
    expect(element.props.title).toBe('base')
    expect(element.props.children).toBe('Child')
    expect(seenProps).toEqual([{ title: 'base' }, { title: 'base-one' }])
  })

  it('ignores all returned descriptors when a nested descriptor is invalid', (t) => {
    let errors = t.mock.method(console, 'error', () => {})
    let title = createMixin((handle) => () => <handle.element title="unexpected" />)
    let invalid = title()
    Reflect.set(invalid, 'type', null)
    let group = createMixin(() => () => [title(), [invalid]])

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={group()} />)
    expect(errors).toHaveBeenCalledTimes(1)
    expect(container.innerHTML).toBe('<div></div>')
  })

  it('composes mixins in order and does not leak mix to the DOM', () => {
    let withTitle = createMixin((handle) => (title: string, props: { title?: string }) => (
      <handle.element {...props} title={title} />
    ))
    let appendTitle = createMixin((handle) => (suffix: string, props: { title?: string }) => (
      <handle.element {...props} title={`${props.title ?? ''}${suffix}`} />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withTitle('hello'), appendTitle('-world')]} />)

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('title')).toBe('hello-world')
    expect(div.hasAttribute('mix')).toBe(false)
  })

  it('supports nested mix descriptors via handle.element', () => {
    let withData = createMixin((handle) => (value: string, props: { ['data-mixed']?: string }) => (
      <handle.element {...props} data-mixed={value} />
    ))
    let withNested = createMixin(
      (handle) => (value: string, props: { ['data-mixed']?: string }) => (
        <handle.element {...props} mix={[withData(value)]} />
      ),
    )

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withNested('nested')]} />)

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('data-mixed')).toBe('nested')
  })

  it('supports createElement(handle.element, props) inside mixins', () => {
    let withData = createMixin(
      (handle) => (value: string, props: { ['data-mixed']?: string }) =>
        createElement(handle.element, { ...props, 'data-mixed': value }),
    )

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withData('created')]}>child</div>)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('data-mixed')).toBe('created')
    expect(div.textContent).toBe('child')
  })

  it('strips children and raw HTML props before passing props to mixins', () => {
    let seenProps: Array<Record<string, unknown>> = []
    let inspect = createMixin((_handle) => (props: Record<string, unknown>) => {
      seenProps.push(props)
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[inspect()]}>child</div>)
    root.flush()
    root.render(<div innerHTML={unsafeHTML('<strong>html</strong>')} mix={[inspect()]} />)
    root.flush()
    root.render(<iframe srcDoc={unsafeHTML('<p>html</p>')} mix={[inspect()]} />)
    root.flush()

    expect('children' in seenProps[0]!).toBe(false)
    expect('innerHTML' in seenProps[0]!).toBe(false)
    expect('children' in seenProps[1]!).toBe(false)
    expect('innerHTML' in seenProps[1]!).toBe(false)
    expect('srcDoc' in seenProps[2]!).toBe(false)
  })

  it('ignores children returned from mixins while preserving host content', (t) => {
    let withChildren = createMixin(
      (handle) => () =>
        createElement(handle.element as any, { 'data-mode': 'children' }, 'blocked'),
    )

    let errorSpy = t.mock.method(console, 'error', () => {})
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(<div mix={[withChildren()]}>safe</div>)
    root.flush()

    expect(container.querySelector('div')?.dataset.mode).toBe('children')
    expect(container.querySelector('div')?.textContent).toBe('safe')
    expect(errorSpy).toHaveBeenCalledTimes(1)
    let error = errorSpy.mock.calls[0]?.arguments[0]
    invariant(error instanceof Error)
    expect(error.message).toBe('mixin elements must not receive children')
  })

  it('ignores innerHTML returned from mixins while preserving host content', (t) => {
    let withInnerHtml = createMixin((_handle) => () => (
      <div data-mode="innerHTML" innerHTML={unsafeHTML('<strong>blocked</strong>')} />
    ))

    let errorSpy = t.mock.method(console, 'error', () => {})
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(<div mix={[withInnerHtml()]}>safe</div>)
    root.flush()

    expect(container.querySelector('div')?.dataset.mode).toBe('innerHTML')
    expect(container.querySelector('div')?.textContent).toBe('safe')
    expect(errorSpy).toHaveBeenCalledTimes(1)
    let error = errorSpy.mock.calls[0]?.arguments[0]
    invariant(error instanceof Error)
    expect(error.message).toBe('mixins must not return children or raw HTML props')
  })

  it('ignores iframe document and outerHTML props returned from mixins', (t) => {
    let withRawHtml = createMixin(
      (_handle) => () =>
        createElement('iframe', {
          srcDoc: '<p>camel</p>',
          srcdoc: '<p>lowercase</p>',
          outerHTML: '<p>replacement</p>',
        }),
    )

    let errorSpy = t.mock.method(console, 'error', () => {})
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(<iframe mix={[withRawHtml()]} />)
    root.flush()

    let iframe = container.querySelector('iframe')
    invariant(iframe)
    expect(iframe.hasAttribute('srcdoc')).toBe(false)
    expect(container.innerHTML).toBe('<iframe></iframe>')
    expect(errorSpy).toHaveBeenCalledTimes(1)
    let error = errorSpy.mock.calls[0]?.arguments[0]
    invariant(error instanceof Error)
    expect(error.message).toBe('mixins must not return children or raw HTML props')
  })

  it('supports mixins returning nested descriptors directly', () => {
    let withData = createMixin((handle) => (value: string, props: { ['data-mixed']?: string }) => (
      <handle.element {...props} data-mixed={value} />
    ))
    let withReturnedMix = createMixin<Element, [value: string]>((_handle) => (value) => [
      false,
      [withData(value)],
      undefined,
    ])

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withReturnedMix('returned')]} />)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('data-mixed')).toBe('returned')
  })

  it('normalizes component mix props so wrapped hosts can compose them', () => {
    let withTitle = createMixin((handle) => (title: string, props: { title?: string }) => (
      <handle.element {...props} title={title} />
    ))
    let appendTitle = createMixin((handle) => (suffix: string, props: { title?: string }) => (
      <handle.element {...props} title={`${props.title ?? ''}${suffix}`} />
    ))

    function Button(handle: Handle<Props<'button'>>) {
      return () => (
        <button {...handle.props} mix={[withTitle('base'), ...(handle.props.mix ?? [])]}>
          {handle.props.children}
        </button>
      )
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<Button mix={appendTitle('-override')}>Click</Button>)
    root.flush()

    let button = container.querySelector('button')
    invariant(button)
    expect(button.getAttribute('title')).toBe('base-override')
    expect(button.hasAttribute('mix')).toBe(false)
  })

  it('shares one handle instance across mixins on the same host node', () => {
    let handles: unknown[] = []
    let one = createMixin((handle) => {
      handles.push(handle)
    })
    let two = createMixin((handle) => {
      handles.push(handle)
    })
    let three = createMixin((handle) => {
      handles.push(handle)
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[one(), two(), three()]} />)
    root.flush()

    expect(handles.length).toBe(3)
    expect(handles[0]).toBe(handles[1])
    expect(handles[1]).toBe(handles[2])
  })

  it('reads ancestor component context from mixins', () => {
    function Provider(handle: Handle<{ children?: RemixNode }, { value: string }>) {
      handle.context.set({ value: 'from-context' })
      return () => <section>{handle.props.children}</section>
    }

    let withContextValue = createMixin((handle) => (props: { ['data-value']?: string }) => {
      let provider = handle.context.get(Provider)
      return <handle.element {...props} data-value={provider.value} />
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <Provider>
        <div mix={[withContextValue()]} />
      </Provider>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.dataset.value).toBe('from-context')
  })

  it('aborts handle.signal when the host node is removed', () => {
    let signal = AbortSignal.abort()
    let withSignal = createMixin((handle) => {
      signal = handle.signal
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withSignal()]} />)
    root.flush()
    expect(signal.aborted).toBe(false)

    root.render(null)
    root.flush()
    expect(signal.aborted).toBe(true)
  })

  it('aborts handle.signal when a mixin slot is removed while the host stays mounted', () => {
    let keptSignal = AbortSignal.abort()
    let removedSignal = AbortSignal.abort()

    let keepSignal = createMixin((handle) => {
      keptSignal = handle.signal
    })

    let removeSignal = createMixin((handle) => {
      removedSignal = handle.signal
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[keepSignal(), removeSignal()]} />)
    root.flush()

    expect(keptSignal.aborted).toBe(false)
    expect(removedSignal.aborted).toBe(false)

    root.render(<div mix={[keepSignal()]} />)
    root.flush()

    expect(keptSignal.aborted).toBe(false)
    expect(removedSignal.aborted).toBe(true)
    expect(container.querySelector('div')).toBeInstanceOf(HTMLDivElement)
  })

  it('supports setup-only passthrough mixins', () => {
    let withPassthrough = createMixin((_handle) => {})
    let withTitle = createMixin((handle) => (title: string, props: { title?: string }) => (
      <handle.element {...props} title={title} />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withPassthrough(), withTitle('ok')]} />)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('title')).toBe('ok')
  })

  it('does not duplicate on handlers for passthrough mixins', () => {
    let clicks = 0
    let passthrough = createMixin((_handle) => {})

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <button
        mix={[
          passthrough(),
          on('click', () => {
            clicks++
          }),
        ]}
      />,
    )
    root.flush()

    let button = container.querySelector('button')
    invariant(button)
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    root.flush()

    expect(clicks).toBe(1)
  })

  it('runs remove lifecycle when descriptor type changes and on unmount', () => {
    let removedA = 0
    let removedB = 0
    let persistApiSeenOnRemoveA = false
    let persistApiSeenOnRemoveB = false

    let a = createMixin((handle) => {
      handle.addEventListener('remove', (event) => {
        removedA++
        persistApiSeenOnRemoveA = 'persistNode' in event
      })
      return (props: { id?: string }) => <handle.element {...props} id="a" />
    })

    let b = createMixin((handle) => {
      handle.addEventListener('remove', (event) => {
        removedB++
        persistApiSeenOnRemoveB = 'persistNode' in event
      })
      return (props: { id?: string }) => <handle.element {...props} id="b" />
    })

    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(<div mix={[a()]} />)
    root.render(<div mix={[b()]} />)
    root.render(null)

    expect(removedA).toBe(1)
    expect(removedB).toBe(1)
    expect(persistApiSeenOnRemoveA).toBe(false)
    expect(persistApiSeenOnRemoveB).toBe(false)
  })

  it('exposes persistNode in beforeRemove lifecycle', () => {
    let beforeRemoveCalls = 0
    let persistApiSeen = false

    let withBeforeRemove = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        beforeRemoveCalls++
        persistApiSeen = typeof event.persistNode === 'function'
      })
      return (props: { id?: string }) => <handle.element {...props} id="before-remove" />
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withBeforeRemove()]} />)
    root.flush()
    root.render(null)
    root.flush()

    expect(beforeRemoveCalls).toBe(1)
    expect(persistApiSeen).toBe(true)
  })

  it('runs insert lifecycle with the bound host node', () => {
    let insertedNode: Element | null = null
    let insertCount = 0

    let withInsert = createMixin((handle) => {
      handle.addEventListener('insert', (event) => {
        insertedNode = event.node
        insertCount++
      })
      return (props: { id?: string }) => <handle.element {...props} id="inserted" />
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withInsert()]} />)
    root.flush()
    root.render(<div mix={[withInsert()]} />)
    root.flush()

    let div = container.querySelector('#inserted')
    invariant(div)
    expect(insertedNode).toBe(div)
    expect(insertCount).toBe(1)
  })

  it('runs beforeUpdate and commit lifecycle events in update order', () => {
    let calls: string[] = []
    let withUpdateLifecycle = createMixin((handle) => {
      handle.addEventListener('beforeUpdate', (event) => {
        calls.push(`before:${(event.node as HTMLElement).dataset.step}`)
      })
      handle.addEventListener('commit', (event) => {
        calls.push(`commit:${(event.node as HTMLElement).dataset.step}`)
      })
      return (step: string, props: { ['data-step']?: string }) => (
        <handle.element {...props} data-step={step} />
      )
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[withUpdateLifecycle('0')]} />)
    root.flush()
    root.render(<div mix={[withUpdateLifecycle('1')]} />)
    root.flush()

    expect(calls).toEqual(['before:0', 'commit:1'])
  })

  it('exposes each mixin slot signal during its owner’s scheduled update', async () => {
    let signals: AbortSignal[] = []
    let matches: boolean[] = []
    let observe = createMixin((handle) => {
      let signal = handle.signal
      signals.push(signal)
      handle.addEventListener('beforeUpdate', () => matches.push(handle.signal === signal))
      handle.addEventListener('commit', () => matches.push(handle.signal === signal))
    })

    let update: (() => Promise<AbortSignal>) | undefined
    function Owner(handle: Handle) {
      update = () => handle.update()
      return () => <div mix={[observe(), observe()]} />
    }

    let root = createRoot(document.createElement('div'))
    root.render(<Owner />)
    invariant(update)
    await update()
    expect(matches).toEqual([true, true, true, true])
    expect(signals[0]).not.toBe(signals[1])
    root.dispose()
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true])
  })

  it('keeps running commit listeners after removing a listener that was never added', () => {
    let commits = 0
    let withCommit = createMixin((handle) => {
      handle.addEventListener('commit', () => commits++)
      handle.removeEventListener('commit', () => {})
    })

    let root = createRoot(document.createElement('div'))
    root.render(<div mix={withCommit()} />)
    root.flush()
    root.render(<div mix={withCommit()} />)
    root.flush()

    expect(commits).toBe(1)
  })

  it('runs beforeUpdate and commit for every mixin handle in render order', () => {
    let calls: string[] = []
    let withPhases = createMixin((handle) => {
      handle.addEventListener('beforeUpdate', (event) => calls.push(`before:${event.node.id}`))
      handle.addEventListener('commit', (event) => calls.push(`commit:${event.node.id}`))
    })

    let update = () => {}
    function List(handle: Handle<{ items: string[] }>) {
      update = () => handle.update()
      return () => (
        <div>
          {handle.props.items.map((id) => (
            <span key={id} id={id} mix={withPhases()} />
          ))}
        </div>
      )
    }

    let root = createRoot(document.createElement('div'))
    root.render(<List items={['a', 'b', 'c']} />)
    root.flush()
    update()
    root.flush()
    expect(calls).toEqual(['before:a', 'before:b', 'before:c', 'commit:a', 'commit:b', 'commit:c'])

    root.render(<List items={['a']} />)
    root.flush()
    calls = []
    update()
    root.flush()
    expect(calls).toEqual(['before:a', 'commit:a'])
  })

  it('adds one scheduler listener per phase however many mixin handles subscribe', (t) => {
    let scheduler = createScheduler(document, new EventTarget())
    let add = t.mock.method(scheduler, 'addEventListener')
    let remove = t.mock.method(scheduler, 'removeEventListener')
    let withPhases = createMixin((handle) => {
      handle.addEventListener('beforeUpdate', () => {})
      handle.addEventListener('commit', () => {})
    })

    let root = createRoot(document.createElement('div'), { scheduler })
    root.render(
      <div>
        <span mix={withPhases()} />
        <span mix={withPhases()} />
        <span mix={withPhases()} />
      </div>,
    )
    root.flush()
    expect(add.mock.calls.map((call) => call.arguments[0])).toEqual(['beforeUpdate', 'commit'])

    root.render(null)
    root.flush()
    expect(remove.mock.calls.map((call) => call.arguments[0])).toEqual(['beforeUpdate', 'commit'])
  })

  it('composes ref callbacks across mixins and base mix', () => {
    let calls: string[] = []

    let withConnectA = createMixin((handle) => (props: {}) => (
      <handle.element
        {...props}
        mix={[
          ref((node: Element) => {
            calls.push('a')
            if (node instanceof HTMLElement) {
              node.dataset.a = '1'
            }
          }),
        ]}
      />
    ))

    let withConnectB = createMixin((handle) => (props: {}) => (
      <handle.element
        {...props}
        mix={[
          ref((node: Element) => {
            calls.push('b')
            if (node instanceof HTMLElement) {
              node.dataset.b = '1'
            }
          }),
        ]}
      />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div
        mix={[
          withConnectA(),
          withConnectB(),
          ref((node: Element) => {
            calls.push('base')
            if (node instanceof HTMLElement) {
              node.dataset.base = '1'
            }
          }),
        ]}
      />,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.dataset.a).toBe('1')
    expect(div.dataset.b).toBe('1')
    expect(div.dataset.base).toBe('1')
    expect(new Set(calls)).toEqual(new Set(['a', 'b', 'base']))
  })

  it('composes on mixins across nested mixins', () => {
    let calls: string[] = []

    let withOnA = createMixin<HTMLElement>((handle) => (props: {}) => (
      <handle.element
        {...props}
        mix={[
          on('click', () => {
            calls.push('a')
          }),
        ]}
      />
    ))

    let withOnB = createMixin<HTMLElement>((handle) => (props: {}) => (
      <handle.element
        {...props}
        mix={[
          on('click', () => {
            calls.push('b')
          }),
        ]}
      />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <button
        mix={[
          withOnA(),
          withOnB(),
          on('click', () => {
            calls.push('base')
          }),
        ]}
      >
        click
      </button>,
    )
    root.flush()

    let button = container.querySelector('button')
    invariant(button)
    button.click()
    root.flush()
    expect(calls).toEqual(['base', 'a', 'b'])
  })

  it('supports on mixin helper composition standalone', () => {
    let calls: string[] = []
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(
      <button
        mix={[
          on('click', () => {
            calls.push('first')
          }),
          on('click', () => {
            calls.push('second')
          }),
        ]}
      >
        click
      </button>,
    )
    root.flush()

    let button = container.querySelector('button')
    invariant(button)
    button.click()
    root.flush()
    expect(calls).toEqual(['first', 'second'])
  })

  it('updates only host props when mixin calls handle.update', () => {
    let appRenderCount = 0

    let withCounter = createMixin<HTMLButtonElement>((handle) => {
      let count = 0
      return (props: { ['data-count']?: string }) => (
        <handle.element
          {...props}
          data-count={String(count)}
          mix={[
            on('click', () => {
              count++
              handle.update()
            }),
          ]}
        />
      )
    })

    function App(_handle: Handle) {
      appRenderCount++
      return () => <button mix={[withCounter()]}>click</button>
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<App />)
    root.flush()

    let button = container.querySelector('button')
    invariant(button)
    expect(button.getAttribute('data-count')).toBe('0')
    expect(appRenderCount).toBe(1)

    button.click()
    root.flush()

    expect(button.getAttribute('data-count')).toBe('1')
    expect(appRenderCount).toBe(1)
  })

  it('dispatches reclaimed on persisted reuse without rerunning insert or remove', async () => {
    let setupCalls = 0
    let insertCalls = 0
    let reclaimedCalls = 0
    let removeCalls = 0
    let beforeRemoveCalls = 0
    let pending = Promise.withResolvers<void>()

    let withReclaimLifecycle = createMixin((handle) => {
      setupCalls++
      handle.addEventListener('insert', () => {
        insertCalls++
      })
      handle.addEventListener('reclaimed', () => {
        reclaimedCalls++
      })
      handle.addEventListener('beforeRemove', (event) => {
        beforeRemoveCalls++
        event.persistNode((signal) => {
          signal.addEventListener('abort', () => pending.resolve(), { once: true })
          return pending.promise
        })
      })
      handle.addEventListener('remove', () => {
        removeCalls++
      })
      return (props: { id?: string }) => <handle.element {...props} id="reclaimed-target" />
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div key="reclaimed" mix={[withReclaimLifecycle()]} />)
    root.flush()
    expect(insertCalls).toBe(1)
    expect(reclaimedCalls).toBe(0)
    expect(removeCalls).toBe(0)

    root.render(null)
    root.flush()
    expect(beforeRemoveCalls).toBe(1)
    expect(removeCalls).toBe(0)

    root.render(<div key="reclaimed" mix={[withReclaimLifecycle()]} />)
    root.flush()

    expect(insertCalls).toBe(1)
    expect(reclaimedCalls).toBe(1)
    expect(setupCalls).toBe(1)
    expect(removeCalls).toBe(0)

    pending.resolve()
  })

  it('updates raw HTML when a keyed element returns during removal', () => {
    let pending = Promise.withResolvers<void>()
    let keep = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => event.persistNode(() => pending.promise))
      return () => {}
    })
    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div key="item" mix={keep()} innerHTML={unsafeHTML('<b>First</b>')} />)
    let item = container.firstElementChild
    invariant(item)

    root.render(null)
    root.render(<div key="item" mix={keep()} innerHTML={unsafeHTML('<i>Second</i>')} />)
    pending.resolve()

    expect(container.firstElementChild).toBe(item)
    expect(item.innerHTML).toBe('<i>Second</i>')
    root.dispose()
  })

  it('defers host removal when beforeRemove.persistNode is used', async () => {
    let removal = Promise.withResolvers<void>()
    let beforeRemoveCalls = 0
    let removeCalls = 0
    let removed = Promise.withResolvers<void>()
    let withDeferredRemove = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        beforeRemoveCalls++
        event.persistNode(() => removal.promise)
      })
      handle.addEventListener('remove', () => {
        removeCalls++
        removed.resolve()
      })
      return (props: { id?: string }) => <handle.element {...props} id="deferred-remove" />
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div key="deferred" mix={[withDeferredRemove()]} />)
    root.flush()

    let beforeRemove = container.querySelector('#deferred-remove')
    invariant(beforeRemove)

    root.render(null)
    root.flush()
    expect(beforeRemoveCalls).toBe(1)
    expect(removeCalls).toBe(0)
    expect(container.querySelector('#deferred-remove')).toBe(beforeRemove)

    removal.resolve()
    await removed.promise
    expect(removeCalls).toBe(1)
    expect(container.querySelector('#deferred-remove')).toBe(null)
  })

  it('transitions cleanly between direct on() events, mixed mixins, and no mixins', () => {
    let calls: string[] = []
    let withLabel = createMixin((handle) => (label: string, props: { ['data-label']?: string }) => (
      <handle.element {...props} data-label={label} />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)

    // Direct on() only
    root.render(
      <button
        mix={[
          on('click', () => {
            calls.push('direct-1')
          }),
        ]}
      >
        click
      </button>,
    )
    root.flush()
    let button = container.querySelector('button')
    invariant(button)
    button.click()
    expect(calls).toEqual(['direct-1'])

    // Direct -> mixed [on(), createMixin()]
    root.render(
      <button
        mix={[
          on('click', () => {
            calls.push('mixed')
          }),
          withLabel('hi'),
        ]}
      >
        click
      </button>,
    )
    root.flush()
    expect(button.getAttribute('data-label')).toBe('hi')
    button.click()
    expect(calls).toEqual(['direct-1', 'mixed'])

    // Mixed -> direct on() only
    root.render(
      <button
        mix={[
          on('click', () => {
            calls.push('direct-2')
          }),
        ]}
      >
        click
      </button>,
    )
    root.flush()
    expect(button.getAttribute('data-label')).toBe(null)
    button.click()
    expect(calls).toEqual(['direct-1', 'mixed', 'direct-2'])

    // Direct -> no mixins
    root.render(<button>click</button>)
    root.flush()
    button.click()
    expect(calls).toEqual(['direct-1', 'mixed', 'direct-2'])

    root.dispose()
  })

  it('does not dispatch beforeRemove when a retained host drops custom mixins for undefined or direct mixins', () => {
    let beforeRemoveCalls = 0
    let persistCalls = 0
    let removeCalls = 0
    let signals: AbortSignal[] = []

    let withBeforeRemove = createMixin((handle) => {
      signals.push(handle.signal)
      handle.addEventListener('beforeRemove', (event) => {
        beforeRemoveCalls++
        event.persistNode(() => {
          persistCalls++
        })
      })
      handle.addEventListener('remove', () => {
        removeCalls++
      })
      return () => handle.element
    })

    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    try {
      // Custom -> mix={undefined}
      root.render(<button mix={withBeforeRemove()}>ok</button>)
      root.flush()
      let button = container.querySelector('button')
      invariant(button)

      root.render(<button mix={undefined}>ok</button>)
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(beforeRemoveCalls).toBe(0)
      expect(persistCalls).toBe(0)
      expect(removeCalls).toBe(1)
      expect(signals[0].aborted).toBe(true)

      // Custom -> direct on()
      let clicks = 0
      root.render(<button mix={withBeforeRemove()}>ok</button>)
      root.flush()
      root.render(
        <button
          mix={on('click', () => {
            clicks++
          })}
        >
          ok
        </button>,
      )
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(beforeRemoveCalls).toBe(0)
      expect(persistCalls).toBe(0)
      expect(removeCalls).toBe(2)
      expect(signals[1].aborted).toBe(true)
      button.click()
      expect(clicks).toBe(1)

      // Custom -> direct css()
      root.render(<button mix={withBeforeRemove()}>ok</button>)
      root.flush()
      root.render(<button mix={css({ color: 'rgb(12, 34, 56)' })}>ok</button>)
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(beforeRemoveCalls).toBe(0)
      expect(persistCalls).toBe(0)
      expect(removeCalls).toBe(3)
      expect(signals[2].aborted).toBe(true)
      expect(getComputedStyle(button).color).toBe('rgb(12, 34, 56)')

      // Actual host removal still dispatches beforeRemove
      root.render(<button mix={withBeforeRemove()}>ok</button>)
      root.flush()
      root.render(null)
      root.flush()
      expect(beforeRemoveCalls).toBe(1)
    } finally {
      root.dispose()
      container.remove()
    }
  })

  it('preserves in-flight on() AbortSignal and single listener across direct and custom mixin transitions', () => {
    let signals: AbortSignal[] = []
    let clicks = 0
    let refNodes: Element[] = []
    let refSignals: AbortSignal[] = []

    let recordClick = (signal: AbortSignal) => {
      clicks++
      signals.push(signal)
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      // Start in direct on() fast path
      let button: HTMLButtonElement | null = null
      let clickDuringRender = false
      function Sibling() {
        return () => {
          if (clickDuringRender) {
            clickDuringRender = false
            button?.click()
          }
          return null
        }
      }

      root.render(
        <>
          <button mix={[on('click', (_event, signal) => recordClick(signal)), false]}>ok</button>
          <Sibling />
        </>,
      )
      root.flush()
      button = container.querySelector('button')
      invariant(button)

      button.click()
      expect(clicks).toBe(1)
      expect(signals[0].aborted).toBe(false)

      // Direct -> driver: adding ref() at slot 1 keeps slot 0 on() alive
      root.render(
        <>
          <button
            mix={[
              on('click', (_event, signal) => recordClick(signal)),
              ref((node, signal) => {
                refNodes.push(node)
                refSignals.push(signal)
              }),
            ]}
          >
            ok
          </button>
          <Sibling />
        </>,
      )
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(signals[0].aborted).toBe(false)
      expect(refNodes).toEqual([button])
      expect(refSignals[0].aborted).toBe(false)

      // Driver -> direct-only: removing ref() at slot 1 keeps slot 0 on() alive
      root.render(
        <>
          <button mix={[on('click', (_event, signal) => recordClick(signal)), false]}>ok</button>
          <Sibling />
        </>,
      )
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(signals[0].aborted).toBe(false)
      expect(refSignals[0].aborted).toBe(true)

      // Toggling ref() back on then off never leaves two listeners attached before commit phase
      root.render(
        <>
          <button mix={[on('click', (_event, signal) => recordClick(signal)), ref(() => {})]}>
            ok
          </button>
          <Sibling />
        </>,
      )
      root.flush()
      expect(signals[0].aborted).toBe(false)

      clickDuringRender = true
      root.render(
        <>
          <button mix={[on('click', (_event, signal) => recordClick(signal)), false]}>ok</button>
          <Sibling />
        </>,
      )
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      // Only the reentry click aborted signals[0]; handler fired once (not twice)
      expect(clicks).toBe(2)
      expect(signals[0].aborted).toBe(true)
      expect(signals[1].aborted).toBe(false)

      // Removing on() completely aborts the in-flight signal and detaches the listener
      root.render(
        <>
          <button mix={undefined}>ok</button>
          <Sibling />
        </>,
      )
      root.flush()
      expect(container.querySelector('button')).toBe(button)
      expect(signals[1].aborted).toBe(true)
      button.click()
      expect(clicks).toBe(2)
    } finally {
      root.dispose()
    }
  })

  it('preserves on() at non-zero slot index and aborts when on() changes slot index across direct -> driver', () => {
    let signals: AbortSignal[] = []
    let clicks = 0

    let recordClick = (signal: AbortSignal) => {
      clicks++
      signals.push(signal)
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      // Slot 0 = css, Slot 1 = on (direct mode)
      root.render(
        <button mix={[css({ color: 'rgb(10, 20, 30)' }), on('click', (_e, s) => recordClick(s))]}>
          ok
        </button>,
      )
      root.flush()
      let button = container.querySelector('button')
      invariant(button)

      button.click()
      expect(clicks).toBe(1)
      expect(signals[0].aborted).toBe(false)

      // Direct -> driver with on() still at slot 1: signal preserved
      root.render(
        <button
          mix={[
            css({ color: 'rgb(10, 20, 30)' }),
            on('click', (_e, s) => recordClick(s)),
            ref(() => {}),
          ]}
        >
          ok
        </button>,
      )
      root.flush()
      expect(signals[0].aborted).toBe(false)

      // Reset to direct mode with on() at slot 0
      root.render(<button mix={undefined}>ok</button>)
      root.flush()
      expect(signals[0].aborted).toBe(true)

      root.render(<button mix={[on('click', (_e, s) => recordClick(s))]}>ok</button>)
      root.flush()
      button.click()
      expect(clicks).toBe(2)
      expect(signals[1].aborted).toBe(false)

      // Direct -> driver with on() shifted from slot 0 to slot 1: old slot 0 aborted & detached
      root.render(<button mix={[ref(() => {}), on('click', (_e, s) => recordClick(s))]}>ok</button>)
      root.flush()
      expect(signals[1].aborted).toBe(true)
      button.click()
      expect(clicks).toBe(3)
      expect(signals[2].aborted).toBe(false)
    } finally {
      root.dispose()
    }
  })

  it('runs beforeRemove persistence after a child component enables it via handle.update()', async () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let exitGate = Promise.withResolvers<void>()
    let removed = Promise.withResolvers<void>()
    let persisted = false
    let enableExit!: () => void

    let exitMixin = createMixin<Element>((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        persisted = true
        event.persistNode(async () => {
          await exitGate.promise
        })
      })
      handle.addEventListener('remove', () => {
        removed.resolve()
      })
      return () => handle.element
    })

    function Child(handle: Handle) {
      let active = false
      enableExit = () => {
        active = true
        handle.update()
      }
      return () => <li mix={active ? [exitMixin()] : undefined}>child</li>
    }

    function Wrapper(_handle: Handle) {
      return () => <Child />
    }

    let root = createRoot(container)
    root.render(
      <ul>
        <Wrapper />
      </ul>,
    )
    root.flush()

    enableExit()
    root.flush()

    root.render(<ul />)
    root.flush()
    expect(persisted).toBe(true)
    expect(container.querySelector('li')).not.toBeNull()

    exitGate.resolve()
    await removed.promise
    expect(container.querySelector('li')).toBeNull()
    root.dispose()
    container.remove()
  })

  it('reclaims a persisted exiting sibling when replacing remaining keyed siblings', async () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let exitGate = Promise.withResolvers<void>()

    let exitMixin = createMixin<Element>((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        event.persistNode(async () => {
          await exitGate.promise
        })
      })
      return () => handle.element
    })

    let root = createRoot(container)
    root.render(
      <ul>
        <li key="a" mix={[exitMixin()]}>
          A
        </li>
        <li key="b">B</li>
      </ul>,
    )
    root.flush()
    let liA = container.querySelector('li')
    invariant(liA)

    root.render(
      <ul>
        <li key="b">B</li>
      </ul>,
    )
    root.flush()

    // While li#a is still exiting, re-add "a" and remove "b"
    root.render(
      <ul>
        <li key="a" mix={[exitMixin()]}>
          A
        </li>
      </ul>,
    )
    root.flush()
    expect(container.querySelector('li')).toBe(liA)
    expect(liA.isConnected).toBe(true)

    exitGate.resolve()
    await Promise.resolve()
    root.dispose()
    container.remove()
  })

  it('supports destructured and unbound mixin handle methods', () => {
    function ThemeProvider(handle: Handle<{ children?: any }, string>) {
      handle.context.set('dark')
      return () => handle.props.children
    }

    let seenTheme: string | undefined
    let tasksRun = 0
    let count = 0
    let triggerUpdate: (() => Promise<AbortSignal>) | undefined

    let withDestructured = createMixin((handle) => {
      let { update, queueTask, addEventListener, context } = handle
      let { get } = context
      seenTheme = get(ThemeProvider)
      triggerUpdate = update
      addEventListener('insert', () => {
        queueTask(() => {
          tasksRun++
        })
      })
      return (props: { ['data-count']?: string }) => (
        <handle.element {...props} data-count={String(count)} />
      )
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <ThemeProvider>
        <div mix={withDestructured()} />
      </ThemeProvider>,
    )
    root.flush()

    expect(seenTheme).toBe('dark')
    expect(tasksRun).toBe(1)
    expect(container.firstElementChild?.getAttribute('data-count')).toBe('0')

    count = 1
    void triggerUpdate?.()
    root.flush()
    expect(container.firstElementChild?.getAttribute('data-count')).toBe('1')
    root.dispose()
  })

  it('preserves remove-before-insert commit order when replacing multiple mixin slots', () => {
    let events: string[] = []
    let make = (name: string) =>
      createMixin((handle) => {
        handle.addEventListener('insert', () => events.push(`insert:${name}`))
        handle.addEventListener('remove', () => events.push(`remove:${name}`))
        return () => handle.element
      })

    let a = make('a')
    let b = make('b')
    let c = make('c')
    let d = make('d')

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[a(), b()]} />)
    root.flush()
    events.length = 0

    root.render(<div mix={[c(), d()]} />)
    root.flush()

    expect(events).toEqual(['remove:a', 'insert:c', 'remove:b', 'insert:d'])
    root.dispose()
  })

  it('preserves EventTarget semantics including stopImmediatePropagation and mid-dispatch removal', () => {
    let calls: string[] = []
    let withListeners = createMixin((handle) => {
      let second = () => calls.push('second')
      let ac = new AbortController()
      handle.addEventListener('insert', () => {
        calls.push('first')
        handle.removeEventListener('insert', second)
        ac.abort()
      })
      handle.addEventListener('insert', second)
      handle.addEventListener('insert', () => calls.push('aborted-mid-dispatch'), {
        signal: ac.signal,
      })
      handle.addEventListener('insert', () => calls.push('pre-aborted'), {
        signal: AbortSignal.abort(),
      })

      handle.addEventListener('remove', (event) => {
        calls.push('remove-1')
        event.stopImmediatePropagation()
      })
      handle.addEventListener('remove', () => calls.push('remove-2'))
      return () => handle.element
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={withListeners()} />)
    root.flush()
    expect(calls).toEqual(['first'])

    root.render(null)
    root.flush()
    expect(calls).toEqual(['first', 'remove-1'])
    root.dispose()
  })

  it('updates mixin context lookup when a persisted host is reclaimed under a new provider', () => {
    let pending = Promise.withResolvers<void>()
    let seen: Array<string | undefined> = []

    function ValueProvider(handle: Handle<{ value: string; children?: any }, string>) {
      handle.context.set(handle.props.value)
      return () => handle.props.children
    }

    let withCtxAndExit = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        event.persistNode((signal) => {
          signal.addEventListener('abort', () => pending.resolve(), { once: true })
          return pending.promise
        })
      })
      return () => {
        seen.push(handle.context.get(ValueProvider))
        return handle.element
      }
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <ValueProvider key="a" value="A">
        <div key="host" mix={withCtxAndExit()} />
      </ValueProvider>,
    )
    root.flush()
    expect(seen).toEqual(['A'])

    root.render(null)
    root.flush()

    root.render(
      <ValueProvider key="b" value="B">
        <div key="host" mix={withCtxAndExit()} />
      </ValueProvider>,
    )
    root.flush()
    expect(seen).toEqual(['A', 'B'])

    pending.resolve()
    root.dispose()
  })

  it('cleans up active state and signal if mixin setup throws', () => {
    let capturedSignal: AbortSignal | undefined
    let capturedHandle: any
    let errors: unknown[] = []
    let throwing = createMixin((handle) => {
      capturedHandle = handle
      capturedSignal = handle.signal
      handle.addEventListener('commit', () => {})
      throw new Error('setup boom')
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.addEventListener('error', (event) => {
      errors.push((event as ErrorEvent).error)
    })
    root.render(<div mix={throwing()} />)
    root.flush()

    expect(errors.length).toBe(1)
    expect((errors[0] as Error).message).toBe('setup boom')
    expect(capturedSignal?.aborted).toBe(true)
    expect(() => capturedHandle.signal).toThrow()
    root.dispose()
  })

  it('skips queued handle.update() once host enters teardown or deferred removal', async () => {
    let renders = 0
    let pending = Promise.withResolvers<void>()
    let triggerUpdate: (() => Promise<AbortSignal>) | undefined
    let hideChild: (() => void) | undefined

    let withExit = createMixin((handle) => {
      triggerUpdate = handle.update
      handle.addEventListener('beforeRemove', (event) => {
        event.persistNode(() => pending.promise)
      })
      return () => {
        renders++
        return <handle.element data-renders={String(renders)} />
      }
    })

    function App(handle: Handle) {
      let show = true
      hideChild = () => {
        show = false
        handle.update()
      }
      return () => (show ? <div key="exiting" mix={withExit()} /> : null)
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<App />)
    root.flush()
    expect(renders).toBe(1)

    // Queue a mixin update and a parent unmount in the same flush; parent unmount runs first
    // and starts deferred removal, so the queued mixin update must not run on the exiting node.
    void triggerUpdate?.()
    hideChild?.()
    root.flush()
    expect(renders).toBe(1)

    pending.resolve()
    await Promise.resolve()
    root.dispose()
  })

  it('single-mixin fast path handles plain patches, passthroughs, and nested mixes cleanly', () => {
    let seenProps: Record<string, unknown> | undefined
    let patch = createMixin((handle) => (label: string, props: Record<string, unknown>) => {
      seenProps = props
      return <handle.element data-label={label} />
    })
    let passthrough = createMixin((handle) => (props: Record<string, unknown>) => {
      seenProps = props
      return handle.element
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <button id="fast-btn" mix={patch('save')}>
        Save
      </button>,
    )
    root.flush()

    let button = container.querySelector('#fast-btn')
    invariant(button)
    expect(button.getAttribute('data-label')).toBe('save')
    expect(button.textContent).toBe('Save')
    expect(seenProps).toEqual({ id: 'fast-btn' })
    expect('mix' in seenProps!).toBe(false)
    expect('children' in seenProps!).toBe(false)

    root.render(
      <button id="fast-btn" mix={passthrough()}>
        Save
      </button>,
    )
    root.flush()
    expect('mix' in seenProps!).toBe(false)
    root.dispose()
  })

  it('keeps capture and once separate when a second listener joins the first', () => {
    let calls: string[] = []
    let listen = createMixin((handle) => {
      let record = () => calls.push('called')
      handle.addEventListener('custom', record)
      handle.removeEventListener('custom', record, { capture: true })
      handle.addEventListener('custom', record, { once: true })
      handle.addEventListener('custom', record, { capture: true, once: true })
      handle.dispatchEvent(new Event('custom'))
      calls.push('again')
      handle.dispatchEvent(new Event('custom'))
      handle.removeEventListener('custom', record)
      handle.dispatchEvent(new Event('custom'))
    })

    let root = createRoot(document.createElement('div'))
    root.render(<div mix={listen()} />)
    expect(calls).toEqual(['called', 'called', 'again', 'called'])
    root.dispose()
  })

  it('handles event names that also exist on Object.prototype', () => {
    let calls: string[] = []
    let listen = createMixin((handle) => {
      let record = (event: Event) => calls.push(event.type)
      handle.addEventListener('__proto__', record)
      handle.addEventListener('constructor', record)
      handle.dispatchEvent(new Event('__proto__'))
      handle.removeEventListener('__proto__', record)
      handle.dispatchEvent(new Event('__proto__'))
      handle.dispatchEvent(new Event('constructor'))
    })

    let root = createRoot(document.createElement('div'))
    root.render(<div mix={listen()} />)
    expect(calls).toEqual(['__proto__', 'constructor'])
    root.dispose()
  })

  it('preserves EventTarget semantics for custom mixin lifecycle and dispatched events', () => {
    let calls: string[] = []
    let ac = new AbortController()
    let dispatchedResult: boolean | undefined

    let withEventTargetSemantics = createMixin((handle) => {
      let duplicate = () => calls.push('dup')
      handle.addEventListener('insert', duplicate)
      handle.addEventListener('insert', duplicate)
      handle.addEventListener(
        'insert',
        { handleEvent: () => calls.push('object-listener') },
        { once: true },
      )
      handle.addEventListener('insert', () => calls.push('aborted-before-insert'), {
        signal: ac.signal,
      })
      let removed = () => calls.push('removed')
      handle.addEventListener('insert', removed)
      handle.removeEventListener('insert', removed)

      handle.addEventListener('remove', (event) => {
        calls.push('remove-first')
        event.stopImmediatePropagation()
      })
      handle.addEventListener('remove', () => calls.push('remove-skipped'))

      // Test handle.dispatchEvent with a native cancelable Event and stopImmediatePropagation
      let nativeType = 'custom' as unknown as 'insert'
      handle.addEventListener(nativeType, (event) => {
        calls.push('custom-1')
        event.preventDefault()
        event.stopImmediatePropagation()
      })
      handle.addEventListener(nativeType, () => calls.push('custom-2'))
      dispatchedResult = handle.dispatchEvent(new Event('custom', { cancelable: true }))

      ac.abort()
      return () => handle.element
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={withEventTargetSemantics()} />)
    root.flush()

    expect(dispatchedResult).toBe(false)
    expect(calls).toEqual(['custom-1', 'dup', 'object-listener'])

    root.render(null)
    root.flush()
    expect(calls).toEqual(['custom-1', 'dup', 'object-listener', 'remove-first'])
    root.dispose()
  })

  it('isolates listener errors and still completes sibling listeners and teardown cleanup', () => {
    let calls: string[] = []
    let reported: unknown[] = []
    let firstSignal: AbortSignal | undefined
    let secondSignal: AbortSignal | undefined
    let onWindowError = (event: ErrorEvent) => {
      event.preventDefault()
      reported.push(event.error)
    }
    window.addEventListener('error', onWindowError)

    try {
      let firstMixin = createMixin((handle) => {
        firstSignal = handle.signal
        handle.addEventListener('insert', () => {
          calls.push('first-insert-throws')
          throw new Error('insert boom')
        })
        handle.addEventListener('insert', () => calls.push('first-insert-sibling'))
        handle.addEventListener('remove', () => {
          calls.push('first-remove-throws')
          throw new Error('remove boom')
        })
        handle.addEventListener('remove', () => calls.push('first-remove-sibling'))
        return () => handle.element
      })

      let secondMixin = createMixin((handle) => {
        secondSignal = handle.signal
        handle.addEventListener('insert', () => calls.push('second-insert'))
        handle.addEventListener('remove', () => calls.push('second-remove'))
        return () => handle.element
      })

      let container = document.createElement('div')
      let root = createRoot(container)
      root.render(<div mix={[firstMixin(), secondMixin()]} />)
      root.flush()

      expect(calls).toEqual(['first-insert-throws', 'first-insert-sibling', 'second-insert'])
      expect(reported.map((e) => (e as Error).message)).toEqual(['insert boom'])

      root.render(null)
      root.flush()

      expect(calls).toEqual([
        'first-insert-throws',
        'first-insert-sibling',
        'second-insert',
        'first-remove-throws',
        'first-remove-sibling',
        'second-remove',
      ])
      expect(reported.map((e) => (e as Error).message)).toEqual(['insert boom', 'remove boom'])
      expect(firstSignal?.aborted).toBe(true)
      expect(secondSignal?.aborted).toBe(true)
      root.dispose()
    } finally {
      window.removeEventListener('error', onWindowError)
    }
  })

  it('handles edge cases in dispatchEvent, non-cancelable lifecycle events, and re-entrant once listeners', () => {
    let results: Record<string, unknown> = {}
    let onceCalls = 0
    let frozenCalls = 0

    let edgeCases = createMixin((handle) => {
      // dispatchEvent before any listeners are registered returns !event.defaultPrevented
      results.noListenersFresh = handle.dispatchEvent(new Event('empty'))
      let canceled = new Event('empty', { cancelable: true })
      canceled.preventDefault()
      results.noListenersPrevented = handle.dispatchEvent(canceled)

      // Lifecycle events are non-cancelable and do not leak internal own properties
      handle.addEventListener('insert', (event) => {
        event.preventDefault()
        results.insertCancelable = event.cancelable
        results.insertDefaultPrevented = event.defaultPrevented
        results.insertOwnKeys = Object.keys(event)
      })

      // Re-entrant dispatch does not fire a { once: true } listener twice when the list shrinks to 1
      let reentrant = 'reentrant' as unknown as 'insert'
      let first = () => {
        handle.removeEventListener(reentrant, first)
        handle.dispatchEvent(new Event('reentrant'))
      }
      handle.addEventListener(reentrant, first)
      handle.addEventListener(
        reentrant,
        () => {
          onceCalls++
        },
        { once: true },
      )
      handle.dispatchEvent(new Event('reentrant'))

      // Native Event dispatch does not leave own stopImmediatePropagation property and handles frozen events
      let nativeType = 'native-clean' as unknown as 'insert'
      handle.addEventListener(nativeType, () => {
        frozenCalls++
      })
      handle.addEventListener(nativeType, () => {
        frozenCalls++
      })
      let cleanEvent = new Event('native-clean')
      handle.dispatchEvent(cleanEvent)
      results.hasOwnStopAfterDispatch = Object.hasOwn(cleanEvent, 'stopImmediatePropagation')

      let frozenEvent = Object.freeze(new Event('native-clean'))
      handle.dispatchEvent(frozenEvent)

      return () => handle.element
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={edgeCases()} />)
    root.flush()

    expect(results.noListenersFresh).toBe(true)
    expect(results.noListenersPrevented).toBe(false)
    expect(results.insertCancelable).toBe(false)
    expect(results.insertDefaultPrevented).toBe(false)
    expect(results.insertOwnKeys).not.toContain('stoppedImmediate')
    expect(onceCalls).toBe(1)
    expect(results.hasOwnStopAfterDispatch).toBe(false)
    expect(frozenCalls).toBe(4)
    root.dispose()
  })

  it('preserves FIFO insert and remove commit order across batched sibling hosts', () => {
    let events: string[] = []
    let track = createMixin<HTMLDivElement, [label: string]>((handle) => {
      let current = ''
      handle.addEventListener('insert', (event) => {
        events.push(`insert:${current}:${event.node.tagName}:${event.key ?? ''}`)
      })
      handle.addEventListener('remove', () => {
        events.push(`remove:${current}`)
      })
      return (label) => {
        current = label
        return handle.element
      }
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div>
        <div key="a" mix={track('a')} />
        <div key="b" mix={track('b')} />
        <div key="c" mix={track('c')} />
      </div>,
    )
    root.flush()

    expect(events).toEqual(['insert:a:DIV:a', 'insert:b:DIV:b', 'insert:c:DIV:c'])

    events = []
    root.render(<div />)
    root.flush()

    expect(events).toEqual(['remove:a', 'remove:b', 'remove:c'])
    root.dispose()
  })

  it('coalesces concurrent handle.update() calls on a mixin host and resolves both callers', async () => {
    let renders = 0
    let trigger: (() => Promise<AbortSignal>) | undefined

    let counter = createMixin<HTMLDivElement>((handle) => {
      trigger = handle.update
      return () => {
        renders++
        return <handle.element data-renders={String(renders)} />
      }
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={counter()} />)
    root.flush()

    expect(renders).toBe(1)
    invariant(trigger)
    let first = trigger()
    let second = trigger()
    expect(first).toBe(second)

    let [s1, s2] = await Promise.all([first, second])
    expect(s1).toBe(s2)
    expect(s1.aborted).toBe(false)
    expect(renders).toBe(2)
    expect(container.querySelector('div')?.getAttribute('data-renders')).toBe('2')

    root.dispose()
    expect(s1.aborted).toBe(true)
  })

  it('preserves FIFO order across interleaved insert, inline commit, and remove ops', () => {
    let events: string[] = []
    let track = createMixin<HTMLDivElement, [label: string]>((handle) => {
      let current = ''
      handle.addEventListener('insert', () => {
        events.push(`insert:${current}`)
      })
      handle.addEventListener('commit', () => {
        events.push(`commit:${current}`)
      })
      handle.addEventListener('remove', () => {
        events.push(`remove:${current}`)
      })
      return (label) => {
        current = label
        return handle.element
      }
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div>
        <div key="b" mix={track('b')} />
        <div key="d" mix={track('d')} />
      </div>,
    )
    root.flush()

    events = []
    root.render(
      <div>
        <div key="a" mix={track('a')} />
        <div key="b" mix={track('b')} />
        <div key="c" mix={track('c')} />
      </div>,
    )
    root.flush()

    expect(events).toEqual(['remove:d', 'insert:a', 'commit:b', 'insert:c'])
    root.dispose()
  })

  it('fires inline commit when a newly added mixin slot registers a commit listener in insert', () => {
    let events: string[] = []
    let passive = createMixin<HTMLDivElement>((handle) => () => handle.element)
    let dynamicCommit = createMixin<HTMLDivElement>((handle) => {
      handle.addEventListener('insert', () => {
        events.push('insert')
        handle.addEventListener('commit', () => {
          events.push('commit')
        })
      })
      return () => handle.element
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={passive()} />)
    root.flush()

    root.render(<div mix={dynamicCommit()} />)
    root.flush()

    expect(events).toEqual(['insert', 'commit'])
    root.dispose()
  })

  it('omits inherited prototype properties and preserves own __proto__ in mixin props', () => {
    let seen: Record<string, unknown> | undefined
    let inspect = createMixin<HTMLDivElement>((handle) => (props) => {
      seen = props
      return handle.element
    })

    let protoPayload = { safe: true }
    let props = Object.create({ inherited: 'should-not-copy' }) as Record<string, unknown>
    props.title = 'ok'
    props.mix = inspect()
    Object.defineProperty(props, '__proto__', {
      value: protoPayload,
      writable: true,
      enumerable: true,
      configurable: true,
    })

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(createElement('div', props))
    root.flush()

    invariant(seen)
    expect(seen.title).toBe('ok')
    expect('inherited' in seen).toBe(false)
    expect(Object.getPrototypeOf(seen)).toBe(Object.prototype)
    expect(Object.hasOwn(seen, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(seen, '__proto__')?.value).toBe(protoPayload)
    root.dispose()
  })

  it('resolves objects implementing the toMixin protocol', () => {
    let clicks = 0
    let withRole = createMixin<HTMLElement, [role: string]>((handle) => (role, props) => (
      <handle.element {...props} role={role} />
    ))

    class Part implements Mixable<HTMLButtonElement> {
      #role: string

      constructor(role: string) {
        this.#role = role
      }

      [toMixin](): MixInput<HTMLButtonElement> {
        return [
          withRole(this.#role),
          attrs({ 'data-part': 'trigger' }),
          on('click', () => {
            clicks++
          }),
          css({ color: 'rgb(10, 20, 30)' }),
        ]
      }
    }

    let part = new Part('tab')
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    try {
      root.render(<button mix={part}>Account</button>)
      root.flush()

      let button = container.querySelector('button')
      invariant(button)
      expect(button.getAttribute('role')).toBe('tab')
      expect(button.getAttribute('data-part')).toBe('trigger')
      expect(button.hasAttribute('mix')).toBe(false)
      expect(getComputedStyle(button).color).toBe('rgb(10, 20, 30)')
      button.click()
      expect(clicks).toBe(1)
    } finally {
      root.dispose()
      container.remove()
    }
  })

  it('composes Mixable objects in arrays, falsy returns, and delegated Mixable chains', () => {
    let order: string[] = []
    let push = createMixin<HTMLElement, [label: string]>((handle) => (label, props) => {
      order.push(label)
      return <handle.element {...props} data-order={`${props['data-order'] ?? ''}${label}`} />
    })

    let inner: Mixable<HTMLElement> = {
      [toMixin]() {
        return [false, push('b'), null]
      },
    }
    let outer: Mixable<HTMLElement> = {
      [toMixin]() {
        return inner
      },
    }
    let empty: Mixable<HTMLElement> = {
      [toMixin]() {
        return null
      },
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[push('a'), empty, outer, push('c')]} />)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(order).toEqual(['a', 'b', 'c'])
    expect(div.getAttribute('data-order')).toBe('abc')
    root.dispose()
  })

  it('omits mix when a single Mixable resolves to empty', () => {
    let empty: Mixable<HTMLElement> = {
      [toMixin]() {
        return false
      },
    }
    let element = <div mix={empty} />
    expect('mix' in element.props).toBe(false)
  })

  it('resolves Mixable objects returned from another mixin directly and via handle.element', () => {
    let withAttr = createMixin<HTMLElement, [name: string, value: string]>(
      (handle) => (name, value, props) => <handle.element {...props} {...{ [name]: value }} />,
    )
    let partA: Mixable<HTMLElement> = {
      [toMixin]() {
        return withAttr('data-a', '1')
      },
    }
    let partB: Mixable<HTMLElement> = {
      [toMixin]() {
        return withAttr('data-b', '2')
      },
    }
    let returnDirectly = createMixin<HTMLElement>(() => () => partA)
    let returnOnElement = createMixin<HTMLElement>((handle) => (props) => (
      <handle.element {...props} mix={partB} />
    ))

    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(<div mix={[returnDirectly(), returnOnElement()]} />)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.getAttribute('data-a')).toBe('1')
    expect(div.getAttribute('data-b')).toBe('2')
    root.dispose()
  })

  it('backs toMixin with Symbol.for(remix.toMixin)', () => {
    expect(toMixin).toBe(Symbol.for('remix.toMixin'))

    let clicks = 0
    let foreignPart = {
      [Symbol.for('remix.toMixin')]() {
        return on<HTMLButtonElement>('click', () => {
          clicks++
        })
      },
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      root.render(createElement('button', { mix: foreignPart }, 'Go'))
      root.flush()
      let button = container.querySelector('button')
      invariant(button)
      button.click()
      expect(clicks).toBe(1)
    } finally {
      root.dispose()
    }
  })

  it('supports direct on() and css() fast paths via Mixable', () => {
    let clicks = 0
    let enabled = true
    let eventOnly: Mixable<HTMLButtonElement> = {
      [toMixin]() {
        return (
          enabled &&
          on('click', () => {
            clicks++
          })
        )
      },
    }
    let styleOnly: Mixable<HTMLButtonElement> = {
      [toMixin]() {
        return css({ color: 'rgb(1, 2, 3)' })
      },
    }
    let bothDirect: Mixable<HTMLButtonElement> = {
      [toMixin]() {
        return [
          on('click', () => {
            clicks += 10
          }),
          css({ backgroundColor: 'rgb(4, 5, 6)' }),
        ]
      },
    }

    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    try {
      root.render(
        <div>
          <button id="ev" mix={eventOnly} />
          <button id="css" mix={styleOnly} />
          <button id="both" mix={bothDirect} />
        </div>,
      )
      root.flush()

      let evBtn = container.querySelector<HTMLButtonElement>('#ev')
      let cssBtn = container.querySelector<HTMLButtonElement>('#css')
      let bothBtn = container.querySelector<HTMLButtonElement>('#both')
      invariant(evBtn && cssBtn && bothBtn)

      evBtn.click()
      bothBtn.click()
      expect(clicks).toBe(11)
      expect(getComputedStyle(cssBtn).color).toBe('rgb(1, 2, 3)')
      expect(getComputedStyle(bothBtn).backgroundColor).toBe('rgb(4, 5, 6)')

      enabled = false
      root.render(
        <div>
          <button id="ev" mix={eventOnly} />
          <button id="css" mix={styleOnly} />
          <button id="both" mix={bothDirect} />
        </div>,
      )
      root.flush()

      evBtn.click()
      expect(clicks).toBe(11)
    } finally {
      root.dispose()
      container.remove()
    }
  })

  it('preserves mixin slot identity across re-renders and cleans up when Mixable returns falsy', () => {
    let inserts = 0
    let removes = 0
    let withLabel = createMixin<HTMLElement, [label: string]>((handle) => {
      handle.addEventListener('insert', () => {
        inserts++
      })
      handle.addEventListener('remove', () => {
        removes++
      })
      return (label, props) => <handle.element {...props} data-label={label} />
    })

    class StatefulPart implements Mixable<HTMLElement> {
      label: string
      active = true

      constructor(label: string) {
        this.label = label
      }

      [toMixin](): MixInput<HTMLElement> {
        return this.active && withLabel(this.label)
      }
    }

    let part = new StatefulPart('first')
    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      root.render(<div mix={part} />)
      root.flush()
      let div = container.querySelector('div')
      invariant(div)
      expect(div.getAttribute('data-label')).toBe('first')
      expect(inserts).toBe(1)
      expect(removes).toBe(0)

      part.label = 'second'
      root.render(<div mix={part} />)
      root.flush()
      expect(div.getAttribute('data-label')).toBe('second')
      expect(inserts).toBe(1)
      expect(removes).toBe(0)

      part.active = false
      root.render(<div mix={part} />)
      root.flush()
      expect(div.hasAttribute('data-label')).toBe(false)
      expect(removes).toBe(1)
    } finally {
      root.dispose()
    }
  })

  it('resolves Mixable once when forwarded through a component mix prop', () => {
    let calls = 0
    let withAttr = createMixin<HTMLButtonElement, [name: string, value: string]>(
      (handle) => (name, value, props) => <handle.element {...props} {...{ [name]: value }} />,
    )

    function ActionButton(handle: Handle<Props<'button'>>) {
      return () => {
        let { mix, ...props } = handle.props
        return <button {...props} mix={[withAttr('data-local', '1'), mix]} />
      }
    }

    let part: Mixable<HTMLButtonElement> = {
      [toMixin]() {
        calls++
        return withAttr('data-part', '2')
      },
    }

    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      root.render(<ActionButton mix={part}>Save</ActionButton>)
      root.flush()
      let button = container.querySelector('button')
      invariant(button)
      expect(button.getAttribute('data-local')).toBe('1')
      expect(button.getAttribute('data-part')).toBe('2')
      expect(calls).toBe(1)
    } finally {
      root.dispose()
    }
  })

  it('guards against recursive Mixable cycles and rejects invalid protocol returns', (t) => {
    let cyclic: Mixable<HTMLElement> = {
      [toMixin]() {
        return cyclic
      },
    }
    expect(() => <div mix={cyclic} />).toThrow('Mixin protocol exceeded maximum depth')

    let bad = {
      [toMixin]() {
        return { notAMixin: true }
      },
    }
    let container = document.createElement('div')
    let root = createRoot(container)
    try {
      expect(() => {
        root.render(createElement('div', { mix: bad }))
        root.flush()
      }).toThrow('Invalid mix prop')

      let rootErrors: unknown[] = []
      root.addEventListener('error', (event) => {
        rootErrors.push((event as ErrorEvent).error)
      })
      let cyclicWrapper = createMixin<HTMLElement>(() => () => cyclic)
      root.render(<div mix={cyclicWrapper()} />)
      root.flush()
      expect(rootErrors).toHaveLength(1)
      invariant(rootErrors[0] instanceof Error)
      expect(rootErrors[0].message).toContain('Mixin protocol exceeded maximum depth')

      let withAttr = createMixin<HTMLElement>((handle) => (props) => (
        <handle.element {...props} data-rolled-back="no" />
      ))
      let errors = t.mock.method(console, 'error', () => {})
      let badWrapper = createMixin<HTMLElement>(() => () => [withAttr(), bad as never])
      root.render(<div mix={badWrapper()} />)
      root.flush()
      let div = container.querySelector('div')
      invariant(div)
      expect(div.hasAttribute('data-rolled-back')).toBe(false)
      expect(errors).toHaveBeenCalledTimes(1)

      let elementWithProtocol = Object.assign(<span />, {
        [toMixin]() {
          return withAttr()
        },
      })
      expect(() => {
        root.render(createElement('div', { mix: elementWithProtocol }))
        root.flush()
      }).toThrow('Invalid mix prop')
    } finally {
      root.dispose()
    }
  })

  it('detaches and aborts unadopted direct on() bindings when a custom mixin throws during upgrade', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let errors: unknown[] = []
    root.addEventListener('error', (event) => errors.push((event as ErrorEvent).error))

    let clicks = 0
    let activeSignal: AbortSignal | undefined
    let handler = (_event: Event, signal: AbortSignal) => {
      clicks++
      activeSignal = signal
    }
    let throwingMixin = createMixin<HTMLElement>(() => {
      throw new Error('upgrade setup failed')
    })

    try {
      root.render(<button mix={on<HTMLButtonElement, 'click'>('click', handler)}>Go</button>)
      root.flush()

      let button = container.querySelector('button')
      invariant(button)
      button.click()
      expect(clicks).toBe(1)
      invariant(activeSignal)
      expect(activeSignal.aborted).toBe(false)

      // Slot 0 throws before slot 1 can adopt the direct on() binding.
      root.render(
        <button mix={[throwingMixin(), on<HTMLButtonElement, 'click'>('click', handler)]}>
          Go
        </button>,
      )
      root.flush()

      expect(errors).toHaveLength(1)
      expect(activeSignal.aborted).toBe(true)

      button.click()
      expect(clicks).toBe(1)
    } finally {
      root.dispose()
      container.remove()
    }
  })
})
