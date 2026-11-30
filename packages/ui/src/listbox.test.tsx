import { expect, ok } from '@remix-run/assert'
import { afterEach, describe, it, mock } from '@remix-run/test'

import { createRoot, type Handle, type RemixNode } from '@remix-run/component'

import * as listbox from './listbox.ts'
import type { ListboxOption, ListboxRef, ListboxValue } from './listbox.ts'
import { pointer } from './test/pointer.ts'

let roots: ReturnType<typeof createRoot>[] = []

type RenderListboxOptions = {
  activeValue?: ListboxValue
  onHighlight?: (value: ListboxValue, option?: ListboxOption) => void
  onSelect?: (value: ListboxValue, option?: ListboxOption) => void
  options?: Array<Omit<ListboxOption, 'id'>>
  ref?: (ref: ListboxRef) => void
  tabIndex?: number
  value?: ListboxValue
}

type ControlledListboxOptions = RenderListboxOptions & {
  initialActiveValue?: ListboxValue
  initialValue?: ListboxValue
}

type SelectionCall = {
  option?: ListboxOption
  value: ListboxValue
}

const frameworkOptions: Array<Omit<ListboxOption, 'id'>> = [
  { label: 'Remix', value: 'remix' },
  { disabled: true, label: 'React Router', value: 'react-router' },
  { label: 'React', value: 'react' },
  { label: 'Preact', value: 'preact' },
]

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

function renderListbox({
  activeValue = null,
  onHighlight = () => {},
  onSelect = () => {},
  options = frameworkOptions,
  ref,
  tabIndex,
  value = null,
}: RenderListboxOptions = {}) {
  return (
    <listbox.Context
      activeValue={activeValue}
      onHighlight={onHighlight}
      onSelect={onSelect}
      ref={ref}
      value={value}
    >
      <div aria-label="Frameworks" tabIndex={tabIndex} mix={listbox.list()}>
        {options.map((option) => (
          <div key={option.value} mix={listbox.option(option)}>
            {option.label}
          </div>
        ))}
      </div>
    </listbox.Context>
  )
}

function renderControlledListbox({
  initialActiveValue = null,
  initialValue = null,
  onHighlight = () => {},
  onSelect = () => {},
  options,
  ref,
  tabIndex,
}: ControlledListboxOptions = {}) {
  function App(handle: Handle) {
    let value = initialValue
    let activeValue = initialActiveValue

    return () =>
      renderListbox({
        activeValue,
        onHighlight(nextActiveValue, option) {
          activeValue = nextActiveValue
          onHighlight(nextActiveValue, option)
          void handle.update()
        },
        onSelect(nextValue, option) {
          value = nextValue
          onSelect(nextValue, option)
          void handle.update()
        },
        options,
        ref,
        tabIndex,
        value,
      })
  }

  return renderApp(<App />)
}

function getList(container: HTMLElement) {
  return container.querySelector('[role="listbox"]') as HTMLElement
}

function getOptionByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (option) => option.textContent?.trim() === text,
  ) as HTMLElement
}

function stubScrollIntoView(node: HTMLElement) {
  let spy = mock.fn()

  Object.defineProperty(node, 'scrollIntoView', {
    configurable: true,
    value: spy,
  })

  return spy
}

function key(target: HTMLElement, key: string) {
  let event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key })
  target.dispatchEvent(event)
  return event
}

function click(target: HTMLElement, options: { button?: number } = {}) {
  target.dispatchEvent(
    new MouseEvent('click', {
      bubbles: true,
      button: options.button ?? 0,
    }),
  )
}

function mouse(
  target: HTMLElement,
  type: 'pointerleave' | 'pointermove',
  pointerType: 'mouse' | 'pen' | 'touch' = 'mouse',
) {
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType }))
}

async function settle(root: ReturnType<typeof createRoot>) {
  root.flush()
}

afterEach(() => {
  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
})

describe('listbox', () => {
  it('renders listbox roles, generated option ids, and the list tabIndex contract', async () => {
    let firstRender = renderApp(renderListbox())
    let secondRender = renderApp(renderListbox({ tabIndex: 0 }))

    await settle(firstRender.root)
    await settle(secondRender.root)

    let list = getList(firstRender.container)
    let remix = getOptionByText(firstRender.container, 'Remix')
    let reactRouter = getOptionByText(firstRender.container, 'React Router')
    let secondList = getList(secondRender.container)

    expect(list.getAttribute('role')).toBe('listbox')
    expect(list.tabIndex).toBe(-1)
    expect(secondList.tabIndex).toBe(0)

    expect(remix.getAttribute('role')).toBe('option')
    expect(remix.id).not.toBe('')
    expect(remix.getAttribute('aria-selected')).toBe('false')
    expect(remix.dataset.highlighted).toBe('false')
    expect(reactRouter.getAttribute('aria-disabled')).toBe('true')
  })

  it('calls onHighlight without changing DOM until the parent rerenders', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderApp(
      renderListbox({
        onHighlight(value, option) {
          highlights.push({ option, value })
        },
      }),
    )

    let list = getList(container)
    let remix = getOptionByText(container, 'Remix')

    key(list, 'ArrowDown')
    await settle(root)

    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.value).toBe('remix')
    expect(highlights[0]?.option).toEqual(
      expect.objectContaining({
        id: remix.id,
        label: 'Remix',
        value: 'remix',
      }),
    )
    expect(remix.dataset.highlighted).toBe('false')
  })

  it('calls onSelect without changing selection state until the parent rerenders', async () => {
    let selections: SelectionCall[] = []
    let { container, root } = renderApp(
      renderListbox({
        activeValue: 'react',
        onSelect(value, option) {
          selections.push({ option, value })
        },
      }),
    )

    let list = getList(container)
    let react = getOptionByText(container, 'React')

    key(list, 'Enter')
    await settle(root)

    expect(selections).toHaveLength(1)
    expect(selections[0]?.value).toBe('react')
    expect(selections[0]?.option).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(react.getAttribute('aria-selected')).toBe('false')
  })

  it('selects an option on the click, not on mouse press', async () => {
    let selections: string[] = []
    let { container, root } = renderApp(
      renderListbox({
        onSelect(value) {
          selections.push(String(value))
        },
      }),
    )
    let react = getOptionByText(container, 'React')

    pointer(react, 'pointerdown')
    await settle(root)
    expect(selections).toEqual([])

    pointer(react, 'pointerup')
    click(react)
    await settle(root)
    expect(selections).toEqual(['react'])
  })

  it('calls ref once with a live object exposing active and selected options', async () => {
    let refs: ListboxRef[] = []
    let { container, root } = renderControlledListbox({
      initialActiveValue: 'react',
      initialValue: 'remix',
      ref(ref) {
        refs.push(ref)
      },
    })

    await settle(root)

    let list = getList(container)
    let remix = getOptionByText(container, 'Remix')
    let react = getOptionByText(container, 'React')
    let preact = getOptionByText(container, 'Preact')

    expect(refs).toHaveLength(1)
    expect(refs[0]?.active).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(refs[0]?.selected).toEqual(
      expect.objectContaining({
        id: remix.id,
        label: 'Remix',
        value: 'remix',
      }),
    )

    key(list, 'End')
    await settle(root)
    key(list, 'Enter')
    await settle(root)

    expect(refs).toHaveLength(1)
    expect(refs[0]?.active).toEqual(
      expect.objectContaining({
        id: preact.id,
        label: 'Preact',
        value: 'preact',
      }),
    )
    expect(refs[0]?.selected).toEqual(
      expect.objectContaining({
        id: preact.id,
        label: 'Preact',
        value: 'preact',
      }),
    )
  })

  it('selects synchronously through the ref and accepts another selection immediately', async () => {
    let listboxRef: ListboxRef | undefined
    let selections: SelectionCall[] = []
    let { root } = renderControlledListbox({
      initialActiveValue: 'react',
      ref(ref) {
        listboxRef = ref
      },
      onSelect(value, option) {
        selections.push({ value, option })
      },
    })
    await settle(root)
    ok(listboxRef)

    expect(listboxRef.selectActive()).toBe(undefined)
    expect(selections.map((selection) => selection.value)).toEqual(['react'])
    expect(listboxRef.select('preact')).toBe(undefined)
    expect(selections.map((selection) => selection.value)).toEqual(['react', 'preact'])
    expect(listboxRef.select('react-router')).toBe(undefined)
    expect(selections.map((selection) => selection.value)).toEqual(['react', 'preact'])
  })

  it('returns undefined ref values when the current values do not match an option', async () => {
    let refs: ListboxRef[] = []
    let { root } = renderApp(
      renderListbox({
        activeValue: 'missing',
        ref(ref) {
          refs.push(ref)
        },
        value: null,
      }),
    )

    await settle(root)

    expect(refs).toHaveLength(1)
    expect(refs[0]?.active).toBe(undefined)
    expect(refs[0]?.selected).toBe(undefined)
  })

  it('ArrowDown and ArrowUp update the controlled highlight and skip disabled options', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
    })

    let list = getList(container)
    let reactRouter = getOptionByText(container, 'React Router')
    let react = getOptionByText(container, 'React')

    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'ArrowUp')
    await settle(root)

    expect(highlights.map((highlight) => highlight.value)).toEqual([
      'remix',
      'react',
      'preact',
      'react',
    ])
    expect(reactRouter.dataset.highlighted).toBe('false')
    expect(react.dataset.highlighted).toBe('true')
  })

  it('ArrowUp with no active option and Home and End target enabled boundary options', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
    })

    let list = getList(container)
    let remix = getOptionByText(container, 'Remix')
    let preact = getOptionByText(container, 'Preact')

    key(list, 'ArrowUp')
    await settle(root)
    expect(preact.dataset.highlighted).toBe('true')

    key(list, 'Home')
    await settle(root)
    expect(remix.dataset.highlighted).toBe('true')

    key(list, 'End')
    await settle(root)
    expect(preact.dataset.highlighted).toBe('true')

    expect(highlights.map((highlight) => highlight.value)).toEqual(['preact', 'remix', 'preact'])
  })

  it('prevents default ArrowDown and ArrowUp handling', async () => {
    let { container, root } = renderControlledListbox({
      initialActiveValue: 'react',
    })

    let list = getList(container)
    let arrowDown = key(list, 'ArrowDown')
    await settle(root)

    let arrowUp = key(list, 'ArrowUp')
    await settle(root)

    expect(arrowDown.defaultPrevented).toBe(true)
    expect(arrowUp.defaultPrevented).toBe(true)
  })

  it('scrolls the active option into view on focus and keyboard navigation', async () => {
    let { container, root } = renderControlledListbox({
      initialActiveValue: 'react',
    })

    let list = getList(container)
    let react = getOptionByText(container, 'React')
    let preact = getOptionByText(container, 'Preact')
    let scrollReact = stubScrollIntoView(react)
    let scrollPreact = stubScrollIntoView(preact)

    list.focus()
    await settle(root)

    expect(scrollReact).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest',
    })

    key(list, 'ArrowDown')
    await settle(root)

    expect(preact.dataset.highlighted).toBe('true')
    expect(scrollPreact).toHaveBeenCalledWith({
      block: 'nearest',
      inline: 'nearest',
    })
  })

  it('Enter and Space select the active option and pass option metadata', async () => {
    let selections: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onSelect(value, option) {
        selections.push({ option, value })
      },
    })

    let list = getList(container)
    let react = getOptionByText(container, 'React')
    let preact = getOptionByText(container, 'Preact')

    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'Enter')
    await settle(root)

    expect(selections).toHaveLength(1)
    expect(selections[0]?.value).toBe('react')
    expect(selections[0]?.option).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(react.getAttribute('aria-selected')).toBe('true')

    key(list, 'ArrowDown')
    await settle(root)
    key(list, ' ')
    await settle(root)

    expect(selections).toHaveLength(2)
    expect(selections[1]?.value).toBe('preact')
    expect(selections[1]?.option).toEqual(
      expect.objectContaining({
        id: preact.id,
        label: 'Preact',
        value: 'preact',
      }),
    )
    expect(preact.getAttribute('aria-selected')).toBe('true')
    expect(react.getAttribute('aria-selected')).toBe('false')
  })

  it('Tab prevents default and highlights the first enabled option', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      initialActiveValue: 'preact',
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
    })

    let list = getList(container)
    let remix = getOptionByText(container, 'Remix')
    let event = key(list, 'Tab')
    await settle(root)

    expect(event.defaultPrevented).toBe(true)
    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.value).toBe('remix')
    expect(remix.dataset.highlighted).toBe('true')
  })

  it('typeahead on the list highlights the next matching enabled option without selecting it', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      initialActiveValue: 'remix',
      initialValue: 'remix',
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
    })

    let list = getList(container)
    let remix = getOptionByText(container, 'Remix')
    let react = getOptionByText(container, 'React')

    key(list, 'r')
    await settle(root)

    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.value).toBe('react')
    expect(highlights[0]?.option).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(react.dataset.highlighted).toBe('true')
    expect(remix.getAttribute('aria-selected')).toBe('true')
    expect(react.getAttribute('aria-selected')).toBe('false')
  })

  it('typeahead on the list matches option textValue values without selecting', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
      options: [
        { label: 'Production', value: 'production' },
        { label: 'Staging', textValue: 'beta', value: 'staging' },
        { label: 'Local', value: 'local' },
      ],
    })

    let list = getList(container)
    let production = getOptionByText(container, 'Production')
    let staging = getOptionByText(container, 'Staging')

    key(list, 'b')
    await settle(root)

    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.value).toBe('staging')
    expect(staging.dataset.highlighted).toBe('true')
    expect(production.getAttribute('aria-selected')).toBe('false')
    expect(staging.getAttribute('aria-selected')).toBe('false')
  })

  it('exposes matchSearchText on the ref and skips disabled options', async () => {
    let refs: ListboxRef[] = []
    let { container, root } = renderApp(
      renderListbox({
        ref(ref) {
          refs.push(ref)
        },
      }),
    )

    await settle(root)

    let remix = getOptionByText(container, 'Remix')
    let react = getOptionByText(container, 'React')

    expect(refs).toHaveLength(1)
    expect(refs[0]?.matchSearchText('r')).toEqual(
      expect.objectContaining({
        id: remix.id,
        label: 'Remix',
        value: 'remix',
      }),
    )
    expect(refs[0]?.matchSearchText('r', 'remix')).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(refs[0]?.matchSearchText('zz')).toBeNull()
  })

  it('pointermove and pointerleave update the controlled highlight for enabled options', async () => {
    let highlights: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
    })

    let react = getOptionByText(container, 'React')

    mouse(react, 'pointermove')
    await settle(root)

    expect(highlights).toHaveLength(1)
    expect(highlights[0]?.value).toBe('react')
    expect(highlights[0]?.option).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(react.dataset.highlighted).toBe('true')

    mouse(react, 'pointerleave')
    await settle(root)

    expect(highlights).toHaveLength(2)
    expect(highlights[1]).toEqual({ option: undefined, value: null })
    expect(react.dataset.highlighted).toBe('false')
  })

  it('highlights on pen movement and ignores touch movement and leaving', async () => {
    let { container, root } = renderControlledListbox({})
    let react = getOptionByText(container, 'React')

    mouse(react, 'pointermove', 'touch')
    await settle(root)
    expect(react.dataset.highlighted).toBe('false')

    mouse(react, 'pointermove', 'pen')
    await settle(root)
    expect(react.dataset.highlighted).toBe('true')

    mouse(react, 'pointerleave', 'touch')
    await settle(root)
    expect(react.dataset.highlighted).toBe('true')
  })

  it('highlights while a mouse button is held, as in a press-and-drag selection', async () => {
    let { container, root } = renderControlledListbox({})
    let react = getOptionByText(container, 'React')

    react.dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 1 }),
    )
    await settle(root)
    expect(react.dataset.highlighted).toBe('true')
  })

  it('keeps text unselectable with a default cursor on enabled and disabled options', () => {
    let { container } = renderControlledListbox({})

    for (let text of ['React', 'React Router']) {
      let style = getComputedStyle(getOptionByText(container, text))
      expect(style.cursor).toBe('default')
      expect(style.userSelect).toBe('none')
    }
  })

  it('ignores pointermove and click interactions on disabled options', async () => {
    let highlights: SelectionCall[] = []
    let selections: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
      onSelect(value, option) {
        selections.push({ option, value })
      },
    })

    let reactRouter = getOptionByText(container, 'React Router')

    mouse(reactRouter, 'pointermove')
    await settle(root)
    click(reactRouter)
    await settle(root)

    expect(highlights).toHaveLength(0)
    expect(selections).toHaveLength(0)
    expect(reactRouter.dataset.highlighted).toBe('false')
    expect(reactRouter.getAttribute('aria-selected')).toBe('false')
  })

  it('selects with click-only activation', async () => {
    let selections: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onSelect(value, option) {
        selections.push({ option, value })
      },
    })

    let react = getOptionByText(container, 'React')

    click(react)
    await settle(root)

    expect(selections).toHaveLength(1)
    expect(selections[0]?.value).toBe('react')
    expect(selections[0]?.option).toEqual(
      expect.objectContaining({
        id: react.id,
        label: 'React',
        value: 'react',
      }),
    )
    expect(react.getAttribute('aria-selected')).toBe('true')
  })

  it('tracks hover with pointermove and selects the clicked option after moving between options', async () => {
    let highlights: SelectionCall[] = []
    let selections: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
      onSelect(value, option) {
        selections.push({ option, value })
      },
    })

    let react = getOptionByText(container, 'React')
    let preact = getOptionByText(container, 'Preact')

    mouse(react, 'pointermove')
    await settle(root)
    mouse(preact, 'pointermove')
    await settle(root)
    click(preact)
    await settle(root)

    expect(highlights.map((highlight) => highlight.value)).toEqual(['react', 'preact'])
    expect(selections).toHaveLength(1)
    expect(selections[0]?.value).toBe('preact')
    expect(selections[0]?.option).toEqual(
      expect.objectContaining({
        id: preact.id,
        label: 'Preact',
        value: 'preact',
      }),
    )
    expect(preact.getAttribute('aria-selected')).toBe('true')
  })

  it('highlights another option when the pointer moves after selection', async () => {
    let highlights: SelectionCall[] = []
    let selections: SelectionCall[] = []
    let { container, root } = renderControlledListbox({
      onHighlight(value, option) {
        highlights.push({ option, value })
      },
      onSelect(value, option) {
        selections.push({ option, value })
      },
    })

    let list = getList(container)
    let react = getOptionByText(container, 'React')
    let preact = getOptionByText(container, 'Preact')

    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'ArrowDown')
    await settle(root)
    key(list, 'Enter')
    await settle(root)

    expect(selections.map((selection) => selection.value)).toEqual(['react'])
    expect(react.getAttribute('aria-selected')).toBe('true')

    mouse(preact, 'pointermove')
    await settle(root)

    expect(highlights.map((highlight) => highlight.value)).toEqual(['remix', 'react', 'preact'])
    expect(preact.dataset.highlighted).toBe('true')
  })
})
