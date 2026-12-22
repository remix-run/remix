import { expect } from '@remix-run/assert'
import { afterEach, beforeEach, describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import { invariant } from '../runtime/vnode.ts'
import type { Handle } from '../runtime/component.ts'

describe('vnode rendering', () => {
  beforeEach(() => {
    // The test runner's page starts with its own <title>, so every test needs an empty head.
    document.head.replaceChildren()
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  describe('components', () => {
    it('updates and removes an own __proto__ prop without changing the props prototype', () => {
      let container = document.createElement('div')
      let received: Record<string, unknown> = {}
      function App(handle: Handle<{ __proto__?: { label: string } }>) {
        received = handle.props
        return () => <p>Content</p>
      }
      let root = createRoot(container)
      root.render(<App {...{ ['__proto__']: { label: 'first' } }} />)
      expect(Object.hasOwn(received, '__proto__')).toBe(true)
      expect(received.__proto__).toEqual({ label: 'first' })
      expect(Object.getPrototypeOf(received)).toBe(Object.prototype)

      root.render(<App {...{ ['__proto__']: { label: 'second' } }} />)
      expect(received.__proto__).toEqual({ label: 'second' })
      expect(Object.getPrototypeOf(received)).toBe(Object.prototype)

      root.render(<App />)
      expect(Object.hasOwn(received, '__proto__')).toBe(false)
      expect(Object.getPrototypeOf(received)).toBe(Object.prototype)
      root.dispose()
    })

    it('updates from a task queued during the initial render', () => {
      let container = document.createElement('div')

      function App(handle: Handle) {
        let value = 'initial'
        let queued = false
        return () => {
          if (!queued) {
            queued = true
            handle.queueTask(() => {
              value = 'updated'
              handle.update()
            })
          }
          return <p>{value}</p>
        }
      }

      let root = createRoot(container)
      root.render(<App />)
      root.flush()

      expect(container.innerHTML).toBe('<p>updated</p>')
    })

    it('inserts a component', () => {
      let container = document.createElement('div')
      function App() {
        return () => <div>Hello, world!</div>
      }
      let { render } = createRoot(container)
      render(<App />)
      expect(container.innerHTML).toBe('<div>Hello, world!</div>')
    })

    it('does not pass props to the component render function', () => {
      let container = document.createElement('div')
      let renderArg: unknown = 'unset'

      function App(handle: Handle<{ label: string }>) {
        return (...args: unknown[]) => {
          renderArg = args[0]
          return <div>{handle.props.label}</div>
        }
      }

      let { render } = createRoot(container)
      render(<App label="Count" />)

      expect(container.innerHTML).toBe('<div>Count</div>')
      expect(renderArg).toBeUndefined()
    })

    it('updates a component', () => {
      let container = document.createElement('div')

      let capturedUpdate = () => {}
      function App(handle: Handle) {
        let count = 1
        capturedUpdate = () => {
          count++
          handle.update()
        }
        return () => <div>{count}</div>
      }

      let root = createRoot(container)
      root.render(<App />)
      expect(container.innerHTML).toBe('<div>1</div>')
      let div = container.querySelector('div')
      invariant(div instanceof HTMLDivElement)

      capturedUpdate()
      root.flush()
      expect(container.innerHTML).toBe('<div>2</div>')
      expect(container.querySelector('div')).toBe(div)

      capturedUpdate()
      root.flush()
      expect(container.innerHTML).toBe('<div>3</div>')
      expect(container.querySelector('div')).toBe(div)
    })

    it('updates a component with a fragment', () => {
      let container = document.createElement('div')

      let capturedUpdate = () => {}
      function App(handle: Handle) {
        let count = 1
        capturedUpdate = () => {
          count++
          handle.update()
        }
        return () => (
          <>
            {Array.from({ length: count }).map((_, i) => (
              <span>{i}</span>
            ))}
          </>
        )
      }

      let root = createRoot(container)
      root.render(<App />)
      expect(container.innerHTML).toBe('<span>0</span>')
      let span = container.querySelector('span')
      invariant(span)

      capturedUpdate()
      root.flush()
      expect(container.innerHTML).toBe('<span>0</span><span>1</span>')
      let newSpanTags = container.querySelectorAll('span')
      expect(newSpanTags.length).toBe(2)
      expect(newSpanTags[0]).toBe(span)

      capturedUpdate()
      root.flush()
      expect(container.innerHTML).toBe('<span>0</span><span>1</span><span>2</span>')
    })

    it('renders head-like elements in place on client updates', () => {
      let container = document.createElement('div')
      document.body.appendChild(container)

      let rerender = () => {}

      function App(handle: Handle) {
        let phase = 0
        rerender = () => {
          phase++
          handle.update()
        }

        return () => {
          if (phase === 0) {
            return (
              <>
                <title>Page A</title>
                <meta name="description" content="A" />
                <script type="application/ld+json">{'{"name":"A"}'}</script>
                <script type="text/javascript">window.__regular = "A"</script>
                <div>Phase A</div>
              </>
            )
          }

          if (phase === 1) {
            return (
              <>
                <title>Page B</title>
                <meta name="description" content="B" />
                <script type="application/ld+json">{'{"name":"B"}'}</script>
                <div>Phase B</div>
              </>
            )
          }

          return <div>Phase C</div>
        }
      }

      let root = createRoot(container)
      root.render(<App />)
      root.flush()

      expect(container.querySelector('title')?.textContent).toBe('Page A')
      expect(container.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('A')
      expect(container.querySelector('script[type="application/ld+json"]')?.textContent).toBe(
        '{"name":"A"}',
      )
      expect(container.querySelector('script[type="text/javascript"]')?.textContent).toBe(
        'window.__regular = "A"',
      )
      expect(document.head.querySelector('title')).toBeNull()
      expect(document.head.querySelector('meta[name="description"]')).toBeNull()
      expect(document.head.querySelector('script[type="application/ld+json"]')).toBeNull()

      rerender()
      root.flush()

      expect(container.querySelector('title')?.textContent).toBe('Page B')
      expect(container.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('B')
      expect(container.querySelectorAll('meta[name="description"]')).toHaveLength(1)
      expect(container.querySelector('script[type="application/ld+json"]')?.textContent).toBe(
        '{"name":"B"}',
      )
      expect(container.querySelector('script[type="text/javascript"]')).toBeNull()
      expect(container.querySelector('div')?.textContent).toBe('Phase B')
      expect(document.head.querySelector('title')).toBeNull()
      expect(document.head.querySelector('meta[name="description"]')).toBeNull()
      expect(document.head.querySelector('script[type="application/ld+json"]')).toBeNull()

      rerender()
      root.flush()

      expect(container.querySelector('title')).toBeNull()
      expect(container.querySelector('meta[name="description"]')).toBeNull()
      expect(container.querySelector('script[type="application/ld+json"]')).toBeNull()
      expect(container.innerHTML).toBe('<div>Phase C</div>')
    })

    it('dispose cleans up explicit head subtree', () => {
      let container = document.createElement('div')
      document.body.appendChild(container)

      let root = createRoot(container)
      root.render(
        <>
          <head>
            <title>Dispose title</title>
            <meta name="dispose-description" content="dispose" />
            <script type="application/ld+json">{'{"dispose":true}'}</script>
          </head>
          <div>Content</div>
        </>,
      )
      root.flush()

      expect(document.head.querySelector('title')?.textContent).toBe('Dispose title')
      expect(
        document.head.querySelector('meta[name="dispose-description"]')?.getAttribute('content'),
      ).toBe('dispose')
      expect(document.head.querySelector('script[type="application/ld+json"]')?.textContent).toBe(
        '{"dispose":true}',
      )

      root.dispose()

      expect(document.head.querySelector('title')).toBeNull()
      expect(document.head.querySelector('meta[name="dispose-description"]')).toBeNull()
      expect(document.head.querySelector('script[type="application/ld+json"]')).toBeNull()
      expect(container.innerHTML).toBe('')
    })
  })
})
