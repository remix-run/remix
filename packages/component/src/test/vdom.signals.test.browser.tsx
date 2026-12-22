import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import { invariant } from '../runtime/vnode.ts'
import { on } from '../runtime/mixins/on-mixin.ts'
import type { Handle } from '../runtime/component.ts'

describe('vnode rendering', () => {
  describe('signals', () => {
    it('provides mounted signal on handle.signal', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedSignal: AbortSignal | undefined
      function App(handle: Handle) {
        capturedSignal = handle.signal
        return () => null
      }

      root.render(<App />)
      invariant(capturedSignal)
      expect(capturedSignal).toBeInstanceOf(AbortSignal)
      expect(capturedSignal.aborted).toBe(false)

      root.render(null)
      root.flush()
      expect(capturedSignal.aborted).toBe(true)
    })

    it('provides render signal to tasks and aborts on re-render', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let signals: AbortSignal[] = []
      function App(handle: Handle) {
        handle.queueTask((signal) => {
          signals.push(signal)
        })
        return () => null
      }

      root.render(<App />)
      root.flush()

      expect(signals.length).toBe(1)
      invariant(signals[0])
      expect(signals[0]).toBeInstanceOf(AbortSignal)
      expect(signals[0].aborted).toBe(false)

      root.render(<App />)
      root.flush()
      expect(signals.length).toBe(1)
      invariant(signals[0])
      expect(signals[0].aborted).toBe(true)
    })

    it('provides a live render signal to queueTask callbacks with length 0', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let restSignal: AbortSignal | undefined
      let defaultSignal: AbortSignal | undefined
      let fallback = new AbortController().signal

      function App(handle: Handle) {
        handle.queueTask((...args) => {
          restSignal = args[0]
        })
        handle.queueTask((signal = fallback) => {
          defaultSignal = signal
        })
        return () => null
      }

      root.render(<App />)
      root.flush()

      invariant(restSignal)
      invariant(defaultSignal)
      expect(restSignal).toBeInstanceOf(AbortSignal)
      expect(restSignal.aborted).toBe(false)
      expect(defaultSignal).toBe(restSignal)
      expect(defaultSignal).not.toBe(fallback)

      root.render(<App />)
      root.flush()
      expect(restSignal.aborted).toBe(true)
    })

    it('aborts render signal for zero-arity queueTask callbacks on removal', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedSignal: AbortSignal | undefined
      function spy(signal: AbortSignal) {
        capturedSignal = signal
      }
      function wrapper(...args: [AbortSignal]) {
        spy(...args)
      }

      function App(handle: Handle) {
        handle.queueTask(wrapper)
        return () => null
      }

      root.render(<App />)
      root.flush()

      invariant(capturedSignal)
      expect(capturedSignal).toBeInstanceOf(AbortSignal)
      expect(capturedSignal.aborted).toBe(false)

      root.render(null)
      root.flush()
      expect(capturedSignal.aborted).toBe(true)
    })

    it('aborts handle.update() signal on next update', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedSignal: AbortSignal | undefined
      let capturedUpdate = async () => {}
      function App(handle: Handle) {
        capturedUpdate = () =>
          handle.update().then((signal) => {
            capturedSignal = signal
          })
        return () => null
      }

      root.render(<App />)
      root.flush()

      let updated = capturedUpdate()
      root.flush()
      await updated
      invariant(capturedSignal)
      let firstSignal = capturedSignal
      expect(firstSignal.aborted).toBe(false)

      capturedUpdate()
      root.flush()
      expect(firstSignal.aborted).toBe(true)
    })

    it('aborts queueTask signal when component is removed', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedSignal: AbortSignal | undefined
      function App(handle: Handle) {
        handle.queueTask((signal) => {
          capturedSignal = signal
        })
        return () => null
      }

      root.render(<App />)
      root.flush()
      invariant(capturedSignal)
      expect(capturedSignal.aborted).toBe(false)

      root.render(null)
      root.flush()
      expect(capturedSignal.aborted).toBe(true)
    })

    it('aborts handle.update() signal when component is removed', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedSignal: AbortSignal | undefined
      let capturedUpdate = async () => {}
      function App(handle: Handle) {
        capturedUpdate = () =>
          handle.update().then((signal) => {
            capturedSignal = signal
          })
        return () => null
      }

      root.render(<App />)
      root.flush()

      let updated = capturedUpdate()
      root.flush()
      await updated
      invariant(capturedSignal)
      expect(capturedSignal.aborted).toBe(false)

      root.render(null)
      root.flush()
      expect(capturedSignal.aborted).toBe(true)
    })

    it('releases parent context after aborting the component signal', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      function Provider(handle: Handle<{}, string>) {
        handle.context.set('active')
        return () => <Child />
      }

      let removedHandle: Handle | undefined
      let contextDuringAbort: string | undefined
      function Child(handle: Handle) {
        removedHandle = handle
        handle.signal.addEventListener('abort', () => {
          contextDuringAbort = handle.context.get(Provider)
        })
        return () => <div />
      }

      root.render(<Provider />)
      root.flush()
      invariant(removedHandle)
      expect(removedHandle.context.get(Provider)).toBe('active')

      root.render(null)
      root.flush()

      expect(contextDuringAbort).toBe('active')
      expect(removedHandle.context.get(Provider)).toBe(undefined)

      let signal = await removedHandle.update()
      expect(signal.aborted).toBe(true)
      invariant(signal.reason instanceof DOMException)
      expect(signal.reason.name).toBe('AbortError')
      expect(signal.reason.stack ?? '').not.toContain('ComponentInstance')
    })

    it('keeps event handlers and teardown out of shared abort stacks', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let signals: AbortSignal[] = []
      root.render(
        <button
          mix={on('click', (_, signal) => {
            signals.push(signal)
          })}
        />,
      )
      root.flush()

      let button = container.querySelector('button')
      invariant(button)
      button.click()
      button.click()
      root.render(null)
      root.flush()

      let [first, second] = signals
      invariant(first.reason instanceof DOMException)
      expect(first.reason.name).toBe('EventReentry')
      expect(first.reason.stack ?? '').not.toContain('handleEvent')
      invariant(second.reason instanceof DOMException)
      expect(second.reason.name).toBe('AbortError')
      expect(second.reason.stack ?? '').not.toContain('OnBinding.abort')
    })
  })
})
