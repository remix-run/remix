import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import { on } from '../index.ts'
import type { Handle } from '../runtime/component.ts'

describe('vdom error handling', () => {
  describe('root event forwarding', () => {
    it('forwards bubbling DOM error events to root listeners', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let forwarded: unknown

      root.addEventListener('error', (event) => {
        forwarded = (event as ErrorEvent).error
      })

      let expected = new Error('createRoot forwarded error')
      container.dispatchEvent(new ErrorEvent('error', { bubbles: true, error: expected }))

      expect(forwarded).toBe(expected)
    })

    it('stops forwarding bubbling DOM error events after dispose', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let forwarded: unknown

      root.addEventListener('error', (event) => {
        forwarded = (event as ErrorEvent).error
      })

      root.dispose()

      container.dispatchEvent(
        new ErrorEvent('error', { bubbles: true, error: new Error('after dispose') }),
      )

      expect(forwarded).toBeUndefined()
    })

    it('dispose is a no-op before first render', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      root.dispose()
      root.flush()

      expect(container.innerHTML).toBe('')
    })
  })

  describe('setup errors', () => {
    it('dispatches error event when setup throws', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let error = new Error('setup error')
      function BadComponent() {
        throw error
        return () => <div>ok</div>
      }

      root.render(<BadComponent />)

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })

    it('dispatches error event when nested component setup throws', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let error = new Error('nested setup error')
      function BadChild() {
        throw error
        return () => null
      }

      function Parent() {
        return () => (
          <div>
            <BadChild />
          </div>
        )
      }

      root.render(<Parent />)

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })

    it('warns and ignores handle.update() calls during setup', async (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      let warnSpy = t.mock.method(console, 'warn', () => {})
      root.addEventListener('error', errorHandler)
      let updatePromise: Promise<AbortSignal> | undefined

      function SetupUpdate(handle: Handle) {
        updatePromise = handle.update()
        return () => <div>ok</div>
      }

      root.render(<SetupUpdate />)

      expect(errorHandler).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy.mock.calls[0]?.arguments[0]).toBe(
        'Ignored handle.update() while SetupUpdate is running its setup function. The initial render includes setup changes.',
      )
      expect(container.innerHTML).toBe('<div>ok</div>')

      if (updatePromise === undefined) throw new Error('Expected setup update promise')
      let signal = await updatePromise
      expect(signal.aborted).toBe(false)
    })

    it("reports updates to a parent before the parent's initial render commits", (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      function Child(handle: Handle<{ updateParent(): void }>) {
        handle.props.updateParent()
        return () => null
      }

      function Parent(handle: Handle) {
        return () => <Child updateParent={() => handle.update()} />
      }

      root.render(<Parent />)

      expect(errorHandler).toHaveBeenCalledTimes(1)
      let error = (errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error as Error
      expect(error.message).toBe(
        "Cannot call handle.update() before Parent's initial render commits. Call it from an event handler or handle.queueTask() instead.",
      )
    })
  })

  describe('render errors', () => {
    it('dispatches error event when render function throws', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let error = new Error('render error')
      function BadComponent() {
        return () => {
          throw error
        }
      }

      root.render(<BadComponent />)

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })

    it('dispatches error event when render throws on update', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let shouldThrow = false
      let error = new Error('render update error')
      let update: () => void

      function Component(handle: Handle) {
        update = () => handle.update()
        return () => {
          if (shouldThrow) throw error
          return <div>ok</div>
        }
      }

      root.render(<Component />)
      expect(container.innerHTML).toBe('<div>ok</div>')
      expect(errorHandler).not.toHaveBeenCalled()

      shouldThrow = true
      update!()
      root.flush()

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })

    it('reports handle.update() calls during render', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      function RenderUpdate(handle: Handle) {
        return () => {
          handle.update()
          return <div>ok</div>
        }
      }

      root.render(<RenderUpdate />)

      expect(errorHandler).toHaveBeenCalledTimes(1)
      let error = (errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error as Error
      expect(error.message).toBe(
        'Cannot call handle.update() while RenderUpdate is running its render function. Call it from an event handler or handle.queueTask() instead.',
      )
    })
  })

  describe('event handler errors', () => {
    it('runs sync event handlers attached via on() mixin', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let clicks = 0

      root.render(
        <button
          mix={[
            on('click', () => {
              clicks++
            }),
          ]}
        >
          Click
        </button>,
      )
      root.flush()

      let button = container.querySelector('button')!
      button.click()

      expect(clicks).toBe(1)
    })

    it('runs async event handlers attached via on() mixin', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let calls = 0
      let handled = Promise.withResolvers<void>()

      root.render(
        <button
          mix={[
            on('click', async () => {
              await Promise.resolve()
              calls++
              handled.resolve()
            }),
          ]}
        >
          Click
        </button>,
      )
      root.flush()

      let button = container.querySelector('button')!
      button.click()
      await handled.promise

      expect(calls).toBe(1)
    })
  })

  describe('queueTask errors', () => {
    it('dispatches error event when sync queueTask throws', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let error = new Error('sync task error')

      function Component(handle: Handle) {
        handle.queueTask(() => {
          throw error
        })
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })

    it('dispatches error event when queueTask from update throws', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let error = new Error('update task error')
      let update: () => void

      function Component(handle: Handle) {
        update = () => {
          handle.queueTask(() => {
            throw error
          })
          handle.update()
        }
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()
      expect(errorHandler).not.toHaveBeenCalled()

      update!()
      root.flush()

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect((errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error).toBe(error)
    })
  })

  describe('error does not prevent other work', () => {
    it('continues running tasks after task error', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let taskRan = false

      function Bad(handle: Handle) {
        handle.queueTask(() => {
          throw new Error('bad task')
        })
        return () => <div>bad</div>
      }

      function Good(handle: Handle) {
        handle.queueTask(() => {
          taskRan = true
        })
        return () => <div>good</div>
      }

      root.render(
        <>
          <Bad />
          <Good />
        </>,
      )
      root.flush()

      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect(taskRan).toBe(true)
    })
  })

  describe('DOM state after errors', () => {
    it('leaves DOM empty when initial render throws', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      root.addEventListener('error', () => {})

      function Bad() {
        throw new Error('bad')
        return () => <div>ok</div>
      }

      root.render(<Bad />)

      expect(container.innerHTML).toBe('')
    })

    it('preserves previous DOM when update throws', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      root.addEventListener('error', () => {})

      let shouldThrow = false
      let update: () => void

      function Component(handle: Handle) {
        update = () => handle.update()
        return () => {
          if (shouldThrow) throw new Error('update error')
          return <div>ok</div>
        }
      }

      root.render(<Component />)
      expect(container.innerHTML).toBe('<div>ok</div>')

      shouldThrow = true
      update!()
      root.flush()

      // Previous DOM is preserved
      expect(container.innerHTML).toBe('<div>ok</div>')
    })

    it('preserves DOM when event handler runs', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      root.addEventListener('error', () => {})

      root.render(
        <button
          mix={[
            on('click', () => {
              // no-op
            }),
          ]}
        >
          Click
        </button>,
      )
      root.flush()

      expect(container.innerHTML).toBe('<button>Click</button>')

      let button = container.querySelector('button')!
      button.click()

      // DOM unchanged after event error
      expect(container.innerHTML).toBe('<button>Click</button>')
    })
  })

  describe('cascading updates protection', () => {
    it('dispatches error for a cascading queued update loop', async (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorDispatched = Promise.withResolvers<void>()
      let errorHandler = t.mock.fn((_event: Event) => errorDispatched.resolve())
      root.addEventListener('error', errorHandler)

      let renderCount = 0
      let shouldLoop = false
      let triggerUpdate: () => void

      function InfiniteLoop(handle: Handle) {
        triggerUpdate = () => {
          handle.update()
        }
        return () => {
          renderCount++
          if (shouldLoop) {
            handle.queueTask(() => handle.update())
          }
          return <div>count: {renderCount}</div>
        }
      }

      root.render(<InfiniteLoop />)
      root.flush()
      expect(container.innerHTML).toBe('<div>count: 1</div>')
      expect(renderCount).toBe(1)

      shouldLoop = true
      triggerUpdate!()
      await errorDispatched.promise

      let error = (errorHandler.mock.calls[0]!.arguments[0] as ErrorEvent).error as Error
      expect(error.message).toContain('infinite loop detected')
      expect(renderCount).toBeLessThan(100)
    })

    it('allows legitimate multiple updates within same event loop turn', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let count = 0
      let update: () => void

      function Counter(handle: Handle) {
        update = () => handle.update()
        return () => <div>count: {count}</div>
      }

      root.render(<Counter />)
      root.flush()

      count++
      update!()
      root.flush()

      count++
      update!()
      root.flush()

      count++
      update!()
      root.flush()

      expect(container.innerHTML).toBe('<div>count: 3</div>')
      expect(errorHandler).not.toHaveBeenCalled()
    })

    it('warns instead of erroring when many component instances update in one event loop turn', (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorHandler = t.mock.fn()
      let warnSpy = t.mock.method(console, 'warn', () => {})
      root.addEventListener('error', errorHandler)

      let updateCount = 60
      let counts = Array.from({ length: updateCount }, () => 0)
      let updates: Array<() => void> = []

      function Counter(handle: Handle<{ index: number }>) {
        let index = handle.props.index
        updates[index] = () => {
          handle.update()
        }
        return () => <div data-index={index}>count: {counts[index] ?? 0}</div>
      }

      root.render(
        <>
          {Array.from({ length: updateCount }, (_, index) => (
            <Counter key={index} index={index} />
          ))}
        </>,
      )
      root.flush()

      for (let index = 0; index < updateCount; index++) {
        counts[index] = (counts[index] ?? 0) + 1
        let update = updates[index]
        if (!update) throw new Error(`Missing update for component ${index}`)
        update()
        root.flush()
      }

      expect(errorHandler).not.toHaveBeenCalled()
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(String(warnSpy.mock.calls[0]!.arguments[0])).toContain(
        '50 cascading component updates',
      )
      expect(String(warnSpy.mock.calls[0]!.arguments[0])).toContain('Counter x50')
      expect(container.querySelector('[data-index="59"]')?.textContent).toBe('count: 1')
    })

    it('allows a skipped child component to update after its parent throws in the same batch', async (t) => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorSpy = t.mock.method(console, 'error', () => {})
      let errorHandler = t.mock.fn()
      root.addEventListener('error', errorHandler)

      let shouldParentThrow = false
      let childCount = 0
      let updateParent: (() => Promise<AbortSignal>) | undefined
      let updateChild: (() => Promise<AbortSignal>) | undefined

      function Child(handle: Handle) {
        updateChild = handle.update
        return () => <span>child: {childCount}</span>
      }

      function Parent(handle: Handle) {
        updateParent = handle.update
        return () => {
          if (shouldParentThrow) throw new Error('parent boom')
          return (
            <div>
              <Child />
            </div>
          )
        }
      }

      root.render(<Parent />)
      root.flush()
      expect(container.innerHTML).toBe('<div><span>child: 0</span></div>')

      shouldParentThrow = true
      childCount = 1
      void updateParent!()
      let skippedUpdate = updateChild!()
      root.flush()

      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(errorHandler).toHaveBeenCalledTimes(1)
      expect(container.innerHTML).toBe('<div><span>child: 0</span></div>')

      childCount = 2
      let recoveredUpdate = updateChild!()
      expect(recoveredUpdate).not.toBe(skippedUpdate)
      root.flush()

      let [s1, s2] = await Promise.all([skippedUpdate, recoveredUpdate])
      expect(s1).toBe(s2)
      expect(s1.aborted).toBe(false)
      expect(container.innerHTML).toBe('<div><span>child: 2</span></div>')
      root.dispose()
    })

    it('allows a component to update again after hitting the cascading update limit', async (t) => {
      let timers = t.useFakeTimers()
      let container = document.createElement('div')
      let root = createRoot(container)
      let errorSpy = t.mock.method(console, 'error', () => {})
      let warnSpy = t.mock.method(console, 'warn', () => {})
      let errorDispatched = Promise.withResolvers<void>()
      let errorHandler = t.mock.fn((_event: Event) => errorDispatched.resolve())
      root.addEventListener('error', errorHandler)

      let renderCount = 0
      let shouldLoop = false
      let triggerUpdate: (() => Promise<AbortSignal>) | undefined

      function InfiniteLoop(handle: Handle) {
        triggerUpdate = handle.update
        return () => {
          renderCount++
          if (shouldLoop) {
            handle.queueTask(() => {
              void handle.update()
            })
          }
          return <div>count: {renderCount}</div>
        }
      }

      root.render(<InfiniteLoop />)
      root.flush()
      expect(renderCount).toBe(1)

      shouldLoop = true
      void triggerUpdate!()
      await errorDispatched.promise
      expect(errorSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledTimes(1)

      let countAfterLoop = renderCount
      shouldLoop = false
      timers.advance(1)

      let recovered = triggerUpdate!()
      root.flush()
      let signal = await recovered

      expect(signal.aborted).toBe(false)
      expect(renderCount).toBe(countAfterLoop + 1)
      expect(container.innerHTML).toBe(`<div>count: ${countAfterLoop + 1}</div>`)
      root.dispose()
    })
  })
})
