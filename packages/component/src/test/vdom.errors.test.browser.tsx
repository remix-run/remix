import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import type { Handle } from '../runtime/component.ts'
import { createMixin } from '../runtime/mixins/mixin.ts'
import { on } from '../runtime/mixins/on-mixin.ts'
import { ref } from '../runtime/mixins/ref-mixin.ts'
import { trackUnhandledRejections } from './utils.ts'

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

  describe('aborted async work', () => {
    it('ignores rejections from on() handlers superseded by a later event', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectFirst: (error: unknown) => void = () => {}
      let calls = 0

      root.render(
        <button
          mix={[
            on('click', async () => {
              calls++
              if (calls === 1) {
                try {
                  await new Promise((_resolve, reject) => {
                    rejectFirst = reject
                  })
                } finally {
                  workFinished.resolve()
                }
              }
            }),
          ]}
        >
          click
        </button>,
      )
      root.flush()

      let button = container.querySelector('button')!
      button.click()
      button.click()
      rejectFirst(new Error('superseded handler failed'))

      await workFinished.promise
      expect(calls).toBe(2)
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from on() handlers whose element was removed', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectHandler: (error: unknown) => void = () => {}

      root.render(
        <button
          mix={[
            on('click', async () => {
              try {
                await new Promise((_resolve, reject) => {
                  rejectHandler = reject
                })
              } finally {
                workFinished.resolve()
              }
            }),
          ]}
        >
          click
        </button>,
      )
      root.flush()

      container.querySelector('button')!.click()
      root.render(null)
      root.flush()
      rejectHandler(new DOMException('Aborted', 'AbortError'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from on() handlers aborted by rebinding', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectHandler: (error: unknown) => void = () => {}

      root.render(
        <button
          mix={[
            on('click', async () => {
              try {
                await new Promise((_resolve, reject) => {
                  rejectHandler = reject
                })
              } finally {
                workFinished.resolve()
              }
            }),
          ]}
        >
          click
        </button>,
      )
      root.flush()

      container.querySelector('button')!.click()
      root.render(<button mix={[on('keydown', () => {})]}>click</button>)
      root.flush()
      rejectHandler(new Error('rebound handler failed'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from aborted on() handlers combined with other mixins', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let finished = 0
      let rejectHandlers: Array<(error: unknown) => void> = []

      root.render(
        <button
          mix={[
            ref(() => {}),
            on('click', async () => {
              try {
                await new Promise((_resolve, reject) => {
                  rejectHandlers.push(reject)
                })
              } finally {
                if (++finished === 2) workFinished.resolve()
              }
            }),
          ]}
        >
          click
        </button>,
      )
      root.flush()

      let button = container.querySelector('button')!
      button.click()
      button.click()
      root.render(null)
      root.flush()
      for (let reject of rejectHandlers) reject(new DOMException('Aborted', 'AbortError'))

      await workFinished.promise
      expect(rejectHandlers).toHaveLength(2)
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('reports live returned rejections unless the handled chain is returned', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let container = document.createElement('div')
      let root = createRoot(container)
      let error = new Error('handler failed')
      let handled = false
      let returnHandledChain = false
      let handledChainFinished = Promise.withResolvers<void>()

      root.render(
        <button
          mix={[
            on('click', () => {
              let result = Promise.reject(error)
              if (returnHandledChain) {
                return result.catch(() => handledChainFinished.resolve())
              }
              result.catch(() => {
                handled = true
              })
              return result
            }),
          ]}
        >
          click
        </button>,
      )
      root.flush()

      container.querySelector('button')!.click()

      expect(await flushRejections()).toEqual([error])
      expect(handled).toBe(true)

      returnHandledChain = true
      container.querySelector('button')!.click()
      await handledChainFinished.promise
      expect(await flushRejections()).toEqual([error])
      root.dispose()
    })

    it('reports live AbortError rejections when the callback signal has not aborted', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let container = document.createElement('div')
      let root = createRoot(container)
      let handlerError = new DOMException('Unrelated abort', 'AbortError')
      let taskError = new DOMException('Other abort', 'AbortError')

      function Component(handle: Handle) {
        handle.queueTask(async (signal) => {
          expect(signal.aborted).toBe(false)
          throw taskError
        })
        return () => (
          <button
            mix={[
              on('click', async (_event, signal) => {
                expect(signal.aborted).toBe(false)
                throw handlerError
              }),
            ]}
          >
            click
          </button>
        )
      }

      root.render(<Component />)
      root.flush()
      container.querySelector('button')!.click()

      expect(await flushRejections()).toEqual([taskError, handlerError])
      root.dispose()
    })

    it('ignores rejections from queued tasks after the component renders again', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectTask: (error: unknown) => void = () => {}
      let taskSignal: AbortSignal | undefined
      let update = () => {}

      function Component(handle: Handle) {
        handle.queueTask(async (signal) => {
          taskSignal = signal
          try {
            await new Promise((_resolve, reject) => {
              rejectTask = reject
            })
          } finally {
            workFinished.resolve()
          }
        })
        update = () => handle.update()
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()
      update()
      root.flush()
      expect(taskSignal?.aborted).toBe(true)
      rejectTask(new Error('stale task failed'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from zero-parameter queued tasks after the component renders again', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectTask: (error: unknown) => void = () => {}
      let update = () => {}

      function Component(handle: Handle) {
        handle.queueTask(async () => {
          try {
            await new Promise((_resolve, reject) => {
              rejectTask = reject
            })
          } finally {
            workFinished.resolve()
          }
        })
        update = () => handle.update()
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()
      update()
      root.flush()
      rejectTask(new Error('stale zero-param task failed'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from queued tasks after the component is removed', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      let rejectTask: (error: unknown) => void = () => {}
      let taskSignal: AbortSignal | undefined

      function Component(handle: Handle) {
        handle.queueTask(async (signal) => {
          taskSignal = signal
          try {
            await new Promise((_resolve, reject) => {
              rejectTask = reject
            })
          } finally {
            workFinished.resolve()
          }
        })
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()
      root.render(null)
      root.flush()
      expect(taskSignal?.aborted).toBe(true)
      rejectTask(new DOMException('Aborted', 'AbortError'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('ignores rejections from tasks pending when the component is removed', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let workFinished = Promise.withResolvers<void>()
      let root = createRoot(document.createElement('div'))
      let queueTask = () => {}

      function Component(handle: Handle) {
        queueTask = () => {
          handle.queueTask(async () => {
            try {
              throw new Error('removed pending task failed')
            } finally {
              workFinished.resolve()
            }
          })
        }
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()
      queueTask()
      root.render(null)
      root.flush()

      await workFinished.promise
      expect(await flushRejections()).toEqual([])
      root.dispose()
    })

    it('reports live rejections from queued tasks without dispatching root error', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let errorHandler = t.mock.fn()
      let container = document.createElement('div')
      let root = createRoot(container)
      root.addEventListener('error', errorHandler)
      let error = new Error('task failed')

      function Component(handle: Handle) {
        handle.queueTask(async () => {
          await Promise.resolve()
          throw error
        })
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()

      expect(await flushRejections()).toEqual([error])
      expect(errorHandler).not.toHaveBeenCalled()
      root.dispose()
    })

    it('surfaces a synchronously rejected thenable as an unhandled rejection', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let errorHandler = t.mock.fn()
      let root = createRoot(document.createElement('div'))
      root.addEventListener('error', errorHandler)
      let error = new Error('thenable failed')

      function Component(handle: Handle) {
        handle.queueTask((signal) => ({
          then(_resolve: unknown, reject: (reason: unknown) => void) {
            expect(signal.aborted).toBe(false)
            reject(error)
          },
        }))
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()

      expect(await flushRejections()).toEqual([error])
      expect(errorHandler).not.toHaveBeenCalled()
      root.dispose()
    })

    it('surfaces a throwing promise constructor getter as an unhandled rejection', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let errorHandler = t.mock.fn()
      let root = createRoot(document.createElement('div'))
      root.addEventListener('error', errorHandler)
      let error = new Error('promise constructor failed')

      function Component(handle: Handle) {
        handle.queueTask((signal) => {
          expect(signal.aborted).toBe(false)
          let result = Promise.resolve()
          Object.defineProperty(result, 'constructor', {
            get() {
              throw error
            },
          })
          return result
        })
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()

      expect(await flushRejections()).toEqual([error])
      expect(errorHandler).not.toHaveBeenCalled()
      root.dispose()
    })

    it('surfaces a throwing then getter as an unhandled rejection', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let errorHandler = t.mock.fn()
      let root = createRoot(document.createElement('div'))
      root.addEventListener('error', errorHandler)
      let error = new Error('then getter failed')

      function Component(handle: Handle) {
        handle.queueTask((signal) => ({
          get then() {
            expect(signal.aborted).toBe(false)
            throw error
          },
        }))
        return () => <div>ok</div>
      }

      root.render(<Component />)
      root.flush()

      expect(await flushRejections()).toEqual([error])
      expect(errorHandler).not.toHaveBeenCalled()
      root.dispose()
    })

    it('reports live mixin task failures and ignores rejections after host removal', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let errorHandler = t.mock.fn()
      let liveWork = Promise.withResolvers<void>()
      let removedWork = Promise.withResolvers<void>()
      let workFinished = Promise.withResolvers<void>()
      let container = document.createElement('div')
      let root = createRoot(container)
      root.addEventListener('error', errorHandler)
      let error = new Error('mixin task failed')

      let loader = createMixin((handle) => {
        handle.addEventListener('insert', () => {
          handle.queueTask(() => liveWork.promise)
          handle.queueTask(async () => {
            try {
              await removedWork.promise
            } finally {
              workFinished.resolve()
            }
          })
        })
        return () => handle.element
      })

      root.render(<div mix={[loader()]} />)
      root.flush()
      liveWork.reject(error)
      expect(await flushRejections()).toEqual([error])

      root.render(null)
      root.flush()
      removedWork.reject(new DOMException('Aborted', 'AbortError'))

      await workFinished.promise
      expect(await flushRejections()).toEqual([error])
      expect(errorHandler).not.toHaveBeenCalled()
      root.dispose()
    })

    it('reports mixin task rejections after removing one slot on a retained host and ignores them on full mixin teardown', async (t) => {
      let flushRejections = trackUnhandledRejections(t)
      let slotWork = Promise.withResolvers<void>()
      let teardownWork = Promise.withResolvers<void>()
      let teardownFinished = Promise.withResolvers<void>()
      let slotSignal: AbortSignal | undefined
      let hostLifetimeSignal: AbortSignal | undefined
      let container = document.createElement('div')
      let root = createRoot(container)
      let slotError = new Error('removed slot task failed')

      let keeper = createMixin((handle) => {
        handle.addEventListener('insert', () => {
          handle.queueTask(async (_node, signal) => {
            hostLifetimeSignal = signal
            try {
              await teardownWork.promise
            } finally {
              teardownFinished.resolve()
            }
          })
        })
        return () => handle.element
      })

      let transient = createMixin((handle) => {
        slotSignal = handle.signal
        handle.addEventListener('insert', () => {
          handle.queueTask(() => slotWork.promise)
        })
        return () => handle.element
      })

      root.render(<div mix={[keeper(), transient()]} />)
      root.flush()

      // Drop only the second mixin slot while keeping the host and first mixin mounted.
      root.render(<div mix={[keeper()]} />)
      root.flush()
      expect(slotSignal?.aborted).toBe(true)
      expect(hostLifetimeSignal?.aborted).toBe(false)

      slotWork.reject(slotError)
      expect(await flushRejections()).toEqual([slotError])

      // Drop all mixins from the retained host so the host mixin runtime tears down.
      root.render(<div />)
      root.flush()
      expect(hostLifetimeSignal?.aborted).toBe(true)

      teardownWork.reject(new Error('torn-down mixin task failed'))
      await teardownFinished.promise
      expect(await flushRejections()).toEqual([slotError])
      root.dispose()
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
