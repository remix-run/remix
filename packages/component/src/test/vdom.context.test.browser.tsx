import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import type { Handle, RemixNode } from '../runtime/component.ts'

describe('vnode rendering', () => {
  describe('context', () => {
    it('provides and reads context', () => {
      let container = document.createElement('div')

      function App(handle: Handle<{ children?: RemixNode }, { value: string }>) {
        handle.context.set({ value: 'test' })
        return () => <div>{handle.props.children}</div>
      }

      function Child(handle: Handle) {
        let { value } = handle.context.get(App)
        return () => <main>Child: {value}</main>
      }

      let root = createRoot(container)
      root.render(
        <App>
          <Child />
        </App>,
      )
      expect(container.innerHTML).toBe('<div><main>Child: test</main></div>')
    })

    it('provides context on updates', () => {
      let container = document.createElement('div')

      let capturedUpdate = () => {}
      function App(handle: Handle<{ children?: RemixNode }, { value: string }>) {
        handle.context.set({ value: 'test' })
        capturedUpdate = () => {
          handle.context.set({ value: 'test2' })
          handle.update()
        }
        return () => <div>{handle.props.children}</div>
      }

      function Child(handle: Handle) {
        return () => {
          let { value } = handle.context.get(App)
          return <main>Child: {value}</main>
        }
      }

      let root = createRoot(container)
      root.render(
        <App>
          <Child />
        </App>,
      )
      expect(container.innerHTML).toBe('<div><main>Child: test</main></div>')

      capturedUpdate()
      root.flush()
      expect(container.innerHTML).toBe('<div><main>Child: test2</main></div>')
    })

    it('renders descendants in order of appearance', () => {
      let container = document.createElement('div')

      let options: string[] = []
      let renderListbox = () => {}

      function Listbox(
        handle: Handle<{ children?: RemixNode }, { registerOption: (option: string) => void }>,
      ) {
        handle.context.set({
          registerOption: (option: string) => {
            options.push(option)
          },
        })

        renderListbox = handle.update

        return () => {
          options = []
          return <div>{handle.props.children}</div>
        }
      }

      function Option(handle: Handle<{ value: string }>) {
        let { registerOption } = handle.context.get(Listbox)
        return () => {
          registerOption(handle.props.value)
          return <div>Option</div>
        }
      }

      function App() {
        return () => (
          <Listbox>
            <Option value="Option 1" />
            <Option value="Option 2" />
            <Option value="Option 3" />
          </Listbox>
        )
      }

      let root = createRoot(container)

      root.render(<App />)
      expect(options).toEqual(['Option 1', 'Option 2', 'Option 3'])

      renderListbox()
      root.flush()
      expect(options).toEqual(['Option 1', 'Option 2', 'Option 3'])
    })

    it('shadows outer providers of the same type and supports destructured context methods', () => {
      let container = document.createElement('div')
      function Theme(handle: Handle<{ value?: string; children?: RemixNode }, string>) {
        let { set } = handle.context
        if (handle.props.value !== undefined) set(handle.props.value)
        return () => handle.props.children
      }

      function Consumer(handle: Handle) {
        let { get } = handle.context
        return () => <span>{String(get(Theme))}</span>
      }

      let root = createRoot(container)
      root.render(
        <Theme value="outer">
          <Theme>
            <Consumer />
          </Theme>
        </Theme>,
      )
      root.flush()
      expect(container.textContent).toBe('undefined')
      root.dispose()
    })
  })
})
