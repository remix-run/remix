import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import { getAbortError, invariant } from '../runtime/vnode.ts'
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

    it('releases component references on removal without retaining teardown stacks', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      function Provider(handle: Handle<{}, { label: string }>) {
        handle.context.set({ label: 'active' })
        return () => <Child />
      }

      let removedHandle: Handle | undefined
      let contextDuringAbort: { label: string } | undefined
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
      expect(removedHandle.context.get(Provider)).toEqual({ label: 'active' })

      root.render(null)
      root.flush()

      expect(contextDuringAbort).toEqual({ label: 'active' })
      expect(removedHandle.context.get(Provider)).toBe(undefined)

      let signal = await removedHandle.update()
      expect(signal.aborted).toBe(true)
      expect(signal.reason).toBeInstanceOf(DOMException)
      expect((signal.reason as DOMException).name).toBe('AbortError')
      expect((signal.reason as DOMException).stack ?? '').not.toContain('ComponentInstance')
    })

    it('uses pre-initialized abort and reentry DOMExceptions that do not capture handler stacks', () => {
      let container = document.createElement('div')
      let root = createRoot(container)
      let reasons: unknown[] = []

      function App() {
        return () => (
          <button
            mix={on('click', (_event, signal) => {
              signal.addEventListener('abort', () => {
                reasons.push(signal.reason)
              })
            })}
          >
            Click
          </button>
        )
      }

      root.render(<App />)
      root.flush()

      let button = container.querySelector('button')
      invariant(button)
      button.click()
      button.click()

      root.render(null)
      root.flush()

      expect(reasons.length).toBe(2)
      expect(reasons[0]).toBeInstanceOf(DOMException)
      expect((reasons[0] as DOMException).name).toBe('EventReentry')
      expect((reasons[0] as DOMException).stack ?? '').not.toContain('handleEvent')

      expect(reasons[1]).toBe(getAbortError())
      expect((reasons[1] as DOMException).name).toBe('AbortError')
      expect((reasons[1] as DOMException).stack ?? '').not.toContain('teardown')
    })
  })
})
