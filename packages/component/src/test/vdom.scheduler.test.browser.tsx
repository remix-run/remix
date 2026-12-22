import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot, createScheduler } from '../runtime/vdom.ts'
import { createStyleManager } from '../style/stylesheet.ts'
import type { FrameHandle, Handle, RemixNode } from '../runtime/component.ts'

describe('vnode rendering', () => {
  describe('scheduling', () => {
    it('skips descendant updates if ancestor is scheduled', () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let capturedParentUpdate = () => {}
      let appRenderCount = 0
      function Parent(handle: Handle<{ children?: RemixNode }>) {
        capturedParentUpdate = () => {
          handle.update()
        }
        return () => {
          appRenderCount++
          return handle.props.children
        }
      }

      let childRenderCount = 0
      let capturedChildUpdate = () => {}
      function Child(handle: Handle) {
        capturedChildUpdate = () => {
          handle.update()
        }
        return () => {
          childRenderCount++
          return <div>Hello, world!</div>
        }
      }

      root.render(
        <Parent>
          <Child />
        </Parent>,
      )
      expect(container.innerHTML).toBe('<div>Hello, world!</div>')
      expect(appRenderCount).toBe(1)
      expect(childRenderCount).toBe(1)

      capturedChildUpdate()
      capturedParentUpdate()
      root.flush()

      expect(appRenderCount).toBe(2)
      expect(childRenderCount).toBe(2)

      // swap order
      capturedParentUpdate()
      capturedChildUpdate()
      root.flush()

      expect(appRenderCount).toBe(3)
      expect(childRenderCount).toBe(3)
    })

    it('keeps a commit listener active when another listener is removed twice', () => {
      let scheduler = createScheduler(document, new EventTarget())
      let commits = 0
      let removed = () => {}
      scheduler.addEventListener('commit', () => commits++)
      scheduler.addEventListener('commit', removed)
      scheduler.removeEventListener('commit', removed)
      scheduler.removeEventListener('commit', removed)
      scheduler.enqueueWork([() => {}])
      scheduler.dequeue()
      expect(commits).toBe(1)
    })

    it('only runs tasks once', async () => {
      let container = document.createElement('div')
      let root = createRoot(container)

      let taskCount = 0
      let capturedUpdate = () => {}
      function App(handle: Handle) {
        handle.queueTask(() => {
          taskCount++
        })

        capturedUpdate = () => {
          handle.queueTask(() => {
            taskCount++
          })
          handle.update()
        }
        return () => null
      }

      root.render(<App />)
      root.flush()
      expect(taskCount).toBe(1)

      capturedUpdate()
      root.flush()
      expect(taskCount).toBe(2)
    })

    it('releases scheduler frame batch references when a VirtualRoot is disposed', () => {
      let scheduler = createScheduler(document, new EventTarget())
      let styleManager = createStyleManager()
      let beginBatchCalls = 0
      let origBeginBatch = styleManager.beginBatch?.bind(styleManager)
      if (origBeginBatch) {
        styleManager.beginBatch = () => {
          beginBatchCalls++
          origBeginBatch()
        }
      }

      let el1 = document.createElement('div')
      let root1 = createRoot(el1, { scheduler, styleManager })
      root1.render(<div>First</div>)
      root1.flush()

      root1.dispose()
      root1.flush()
      let callsAfterDispose = beginBatchCalls

      let el2 = document.createElement('div')
      let root2 = createRoot(el2, { scheduler })
      root2.render(<div>Second</div>)
      root2.flush()

      expect(beginBatchCalls).toBe(callsAfterDispose)
      root2.dispose()
      styleManager.dispose()
    })

    it('keeps scheduler frame batching accurate across repeated dispose() and post-dispose render()', () => {
      let scheduler = createScheduler(document, new EventTarget())
      let styleManager = createStyleManager()
      let beginBatchCalls = 0
      let origBeginBatch = styleManager.beginBatch?.bind(styleManager)
      if (origBeginBatch) {
        styleManager.beginBatch = () => {
          beginBatchCalls++
          origBeginBatch()
        }
      }
      let sharedFrame = { $runtime: { styleManager } } as unknown as FrameHandle

      let el1 = document.createElement('div')
      let el2 = document.createElement('div')
      let root1 = createRoot(el1, { scheduler, frame: sharedFrame, styleManager })
      let root2 = createRoot(el2, { scheduler, frame: sharedFrame, styleManager })

      root1.render(<div>One</div>)
      root2.render(<div>Two</div>)
      root1.flush()

      // Calling dispose() twice on root1 must not unregister root2's shared frame reference.
      root1.dispose()
      root1.dispose()
      let callsBeforeRoot2Update = beginBatchCalls

      root2.render(<div>Two updated</div>)
      root2.flush()
      expect(beginBatchCalls).toBeGreaterThan(callsBeforeRoot2Update)

      root2.dispose()
      let callsAfterBothDisposed = beginBatchCalls

      // Re-rendering a disposed root must re-register it for scheduler style batching.
      root1.render(<div>One again</div>)
      root1.flush()
      expect(beginBatchCalls).toBeGreaterThan(callsAfterBothDisposed)

      root1.dispose()
      styleManager.dispose()
    })

    it('cancels queued render work when dispose() is called during a scheduler flush', () => {
      let scheduler = createScheduler(document, new EventTarget())
      let outerEl = document.createElement('div')
      let innerEl = document.createElement('div')
      let innerRoot = createRoot(innerEl, { scheduler })

      function Outer() {
        return () => {
          innerRoot.render(<p>inner</p>)
          innerRoot.dispose()
          return <div>outer</div>
        }
      }

      let outerRoot = createRoot(outerEl, { scheduler })
      outerRoot.render(<Outer />)
      outerRoot.flush()

      expect(innerEl.textContent).toBe('')
      outerRoot.dispose()
    })
  })
})
