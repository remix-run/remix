import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import type { Handle } from '../runtime/component.ts'

describe('vnode rendering', () => {
  it('runs update tasks after updates', () => {
    let container = document.createElement('div')
    let root = createRoot(container)

    let taskRan = false
    let capturedUpdate = () => {}
    function App(handle: Handle) {
      capturedUpdate = () => {
        handle.queueTask(() => {
          taskRan = true
        })
        handle.update()
      }

      return () => <div>Hello, world!</div>
    }

    root.render(<App />)
    root.flush()
    expect(taskRan).toBe(false)

    capturedUpdate()
    expect(taskRan).toBe(false)
    root.flush()
    expect(taskRan).toBe(true)
  })

  it('handle.update() returns a promise that resolves with a signal', async () => {
    let container = document.createElement('div')
    let root = createRoot(container)

    let capturedSignal: AbortSignal | undefined
    let capturedUpdate = async () => {}
    function App(handle: Handle) {
      capturedUpdate = () =>
        handle.update().then((signal) => {
          capturedSignal = signal
        })

      return () => <div>Hello, world!</div>
    }

    root.render(<App />)
    root.flush()
    expect(capturedSignal).toBe(undefined)

    let updated = capturedUpdate()
    expect(capturedSignal).toBe(undefined)
    root.flush()
    await updated
    expect(capturedSignal).toBeInstanceOf(AbortSignal)
    expect(capturedSignal?.aborted).toBe(false)
  })

  it('coalesces concurrent handle.update() calls on a component and resolves both callers', async () => {
    let container = document.createElement('div')
    let root = createRoot(container)
    let renders = 0
    let trigger: (() => Promise<AbortSignal>) | undefined

    function App(handle: Handle) {
      trigger = handle.update
      return () => {
        renders++
        return <div>renders: {renders}</div>
      }
    }

    root.render(<App />)
    root.flush()
    expect(renders).toBe(1)

    let first = trigger!()
    let second = trigger!()
    expect(first).toBe(second)

    let [s1, s2] = await Promise.all([first, second])
    expect(s1).toBe(s2)
    expect(s1.aborted).toBe(false)
    expect(renders).toBe(2)
    expect(container.innerHTML).toBe('<div>renders: 2</div>')

    root.dispose()
    expect(s1.aborted).toBe(true)
  })
})
