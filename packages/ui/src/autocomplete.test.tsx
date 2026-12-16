import { expect, ok } from '@remix-run/assert'
import { afterEach, describe, it, mock } from '@remix-run/test'
import { createRoot, on, type Handle, type RemixNode } from '@remix-run/component'
import { renderToString } from '@remix-run/component/server'

import {
  onAutocompleteQueryChange,
  onAutocompleteValueChange,
  type AutocompleteQueryChangeEvent,
  type AutocompleteValueChangeEvent,
  type AutocompleteContextProps,
  type AutocompleteHandle,
  type AutocompleteHighlightChangeReason,
  type AutocompleteOpenChangeReason,
  type AutocompletePopoverOptions,
  type AutocompleteValueChangeReason,
} from './autocomplete.tsx'
import * as autocomplete from './autocomplete.tsx'
import { settle } from './test/settle.ts'

let roots: ReturnType<typeof createRoot>[] = []

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

afterEach(() => {
  for (let root of roots) {
    root.dispose()
  }
  roots = []
  document.body.innerHTML = ''
})

function typeIntoInput(input: HTMLInputElement, value: string) {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function getInput(container: HTMLElement) {
  let input = container.querySelector<HTMLInputElement>('input[role="combobox"]')
  ok(input, 'expected autocomplete input')
  return input
}

function getListbox(container: HTMLElement) {
  let list = container.querySelector<HTMLElement>('[role="listbox"]')
  ok(list, 'expected autocomplete listbox')
  return list
}

function getOptionByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (option) => option.textContent?.trim() === text,
  )
}

interface FilterableItem {
  disabled?: boolean
  value: string
}

const DEFAULT_ITEMS: FilterableItem[] = [
  { value: 'Remix' },
  { disabled: true, value: 'Archived' },
  { value: 'React Router' },
  { value: 'React' },
]

type TestAutocompleteProps = Omit<AutocompleteContextProps, 'children'> & {
  items?: FilterableItem[]
  name?: string
  popoverOptions?: AutocompletePopoverOptions
  readOnly?: boolean
  showClear?: boolean
  showEmpty?: boolean
  showStatus?: string | null
  withPortal?: boolean
}

function FilterableAutocomplete(handle: Handle<TestAutocompleteProps>): () => RemixNode {
  let query = handle.props.defaultValue ?? ''

  return () => {
    let {
      items = DEFAULT_ITEMS,
      name,
      onValueChange,
      popoverOptions,
      readOnly = false,
      showClear = false,
      showEmpty = false,
      showStatus = null,
      value,
      withPortal = false,
      ...contextProps
    } = handle.props

    let activeQuery = value ?? query
    let matches = items.filter((item) =>
      item.value.toLowerCase().includes(activeQuery.toLowerCase()),
    )

    let popup = (
      <autocomplete.PopoverContext>
        <div data-testid="popover" mix={autocomplete.popover(popoverOptions)}>
          {showStatus !== null && <div data-testid="status">{showStatus}</div>}
          {showEmpty && matches.length === 0 && <div data-testid="empty">No results found.</div>}
          <div mix={autocomplete.list()}>
            {matches.map((item) => (
              <div
                key={item.value}
                mix={autocomplete.option({ disabled: item.disabled, value: item.value })}
              >
                {item.value}
              </div>
            ))}
          </div>
        </div>
      </autocomplete.PopoverContext>
    )

    return (
      <autocomplete.Context
        {...contextProps}
        value={value}
        onValueChange={(nextValue, reason) => {
          query = nextValue
          onValueChange?.(nextValue, reason)
          void handle.update()
        }}
      >
        <div>
          <input
            mix={autocomplete.input()}
            name={name}
            placeholder="Search"
            readOnly={readOnly || undefined}
          />
          {showClear && (
            <button data-testid="clear" mix={autocomplete.clear()}>
              Clear
            </button>
          )}

          {withPortal ? <autocomplete.Portal>{popup}</autocomplete.Portal> : popup}
        </div>
      </autocomplete.Context>
    )
  }
}

describe('autocomplete', () => {
  it('applies defaultValue, submits directly from the input name, and exposes a stable ref handle', async () => {
    let refCalls = 0
    let api: AutocompleteHandle | undefined

    let { container, root } = renderApp(
      <form>
        <FilterableAutocomplete
          defaultValue="Remix"
          name="framework"
          ref={(handle) => {
            refCalls++
            api = handle
          }}
        />
      </form>,
    )
    await settle(root)

    let input = getInput(container)
    let form = container.querySelector('form')
    ok(form)

    expect(refCalls).toBe(1)
    expect(input.value).toBe('Remix')
    expect(input.getAttribute('name')).toBe('framework')
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(new FormData(form).get('framework')).toBe('Remix')
    expect(api?.value).toBe('Remix')
    expect(api?.isOpen).toBe(false)
    expect(api?.listId).toBe(getListbox(container).id)

    await api?.open('first')
    await settle(root)
    expect(api?.isOpen).toBe(true)
    expect(api?.highlightedOptionId).not.toBeNull()

    api?.close()
    await settle(root)
    expect(api?.isOpen).toBe(false)
    expect(refCalls).toBe(1)
  })

  it('preserves free-form text on blur and Escape, and lets Enter submit when nothing is highlighted', async () => {
    let submitted = 0
    let { container, root } = renderApp(
      <form
        mix={on('submit', (event) => {
          event.preventDefault()
          submitted++
        })}
      >
        <FilterableAutocomplete name="framework" />
      </form>,
    )

    let input = getInput(container)
    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)

    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-activedescendant')).toBeNull()

    // Enter with no highlighted option closes the popup without preventing default form submission
    let enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(enterEvent)
    await settle(root)
    expect(enterEvent.defaultPrevented).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.value).toBe('Re')

    // Reopen and verify Escape closes the popup without clearing free-form text
    typeIntoInput(input, 'Re')
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    let escapeEvent = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(escapeEvent)
    await settle(root)

    expect(escapeEvent.defaultPrevented).toBe(true)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.value).toBe('Re')

    // Escape while closed does not preventDefault
    let closedEscape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
    input.dispatchEvent(closedEscape)
    expect(closedEscape.defaultPrevented).toBe(false)

    // Blur keeps non-matching free-form text
    typeIntoInput(input, 'Custom value')
    await settle(root)
    input.dispatchEvent(new FocusEvent('blur'))
    await settle(root)

    expect(input.value).toBe('Custom value')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(submitted).toBe(0)
  })

  it('loops keyboard navigation through the input and skips disabled options', async () => {
    let changes: AutocompleteValueChangeEvent[] = []
    let { container, root } = renderApp(
      <div
        mix={onAutocompleteValueChange((event) => {
          changes.push(event)
        })}
      >
        <FilterableAutocomplete />
      </div>,
    )

    let input = getInput(container)
    input.focus()

    // ArrowDown from closed opens and highlights first enabled option ("Remix")
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)

    let remix = getOptionByText(container, 'Remix')
    let reactRouter = getOptionByText(container, 'React Router')
    let react = getOptionByText(container, 'React')
    ok(remix && reactRouter && react)

    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-activedescendant')).toBe(remix.id)

    // Next skips disabled "Archived" -> "React Router"
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(reactRouter.id)

    // Next -> "React"
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(react.id)

    // Next loops back to input (no active descendant)
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBeNull()

    // ArrowUp from input goes to last enabled option ("React")
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(react.id)

    // Enter selects highlighted option and fires bubbling change event
    let enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    input.dispatchEvent(enterEvent)
    await settle(root)

    expect(enterEvent.defaultPrevented).toBe(true)
    expect(input.value).toBe('React')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(changes.map((c) => [c.value, c.reason])).toEqual([['React', 'option-select']])
  })

  it('supports inline preview with inlinePreview without firing onValueChange until committed', async () => {
    let valueChanges: Array<[string, AutocompleteValueChangeReason]> = []
    let { container, root } = renderApp(
      <FilterableAutocomplete
        inlinePreview
        onValueChange={(value, reason) => {
          valueChanges.push([value, reason])
        }}
      />,
    )

    let input = getInput(container)
    expect(input.getAttribute('aria-autocomplete')).toBe('both')

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)
    expect(valueChanges).toEqual([['Re', 'input']])

    // ArrowDown previews "Remix" in input without firing onValueChange or collapsing matches
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(input.value).toBe('Remix')
    expect(valueChanges).toEqual([['Re', 'input']])
    expect(container.querySelectorAll('[role="option"]').length).toBe(3)

    // Pointer hover clears keyboard inline preview so input matches what Enter commits
    let react = getOptionByText(container, 'React')
    ok(react)
    react.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await settle(root)
    expect(input.value).toBe('Re')

    // Escape restores original typed text ("Re")
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(input.value).toBe('Re')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(valueChanges).toEqual([['Re', 'input']])

    // ArrowDown again and Enter commits "Remix"
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.value).toBe('Remix')

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(input.value).toBe('Remix')
    expect(valueChanges).toEqual([
      ['Re', 'input'],
      ['Remix', 'option-select'],
    ])
  })

  it('restores original text on blur or outside close during inlinePreview', async () => {
    let api: AutocompleteHandle | undefined
    let { container, root } = renderApp(
      <FilterableAutocomplete
        inlinePreview
        ref={(handle) => {
          api = handle
        }}
      />,
    )

    let input = getInput(container)
    expect(input.getAttribute('aria-autocomplete')).toBe('both')

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.value).toBe('Remix')

    // Imperative close restores original text
    api?.close()
    await settle(root)
    expect(input.value).toBe('Re')

    // Blur during preview also restores original text
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.value).toBe('Remix')

    input.dispatchEvent(new FocusEvent('blur'))
    await settle(root)
    expect(input.value).toBe('Re')
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('closes automatically when filtering leaves no options and no fallback content is rendered', async () => {
    let { container, root } = renderApp(<FilterableAutocomplete />)
    let input = getInput(container)

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('true')

    typeIntoInput(input, 'Rezzz')
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('selects an option on pointer click without blurring the input', async () => {
    let changes: AutocompleteValueChangeEvent[] = []
    let { container, root } = renderApp(
      <div
        mix={onAutocompleteValueChange((event) => {
          changes.push(event)
        })}
      >
        <FilterableAutocomplete openOnInputClick />
      </div>,
    )

    let input = getInput(container)
    input.focus()
    input.click()
    await settle(root)

    let reactRouter = getOptionByText(container, 'React Router')
    ok(reactRouter)

    let pointerDown = new MouseEvent('pointerdown', {
      button: 0,
      bubbles: true,
      cancelable: true,
    })
    reactRouter.dispatchEvent(pointerDown)
    expect(pointerDown.defaultPrevented).toBe(true)

    reactRouter.click()
    await settle(root)

    expect(input.value).toBe('React Router')
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(changes.map((c) => [c.value, c.reason])).toEqual([['React Router', 'option-select']])
  })

  it('supports controlled value and open state', async () => {
    let openChanges: Array<[boolean, AutocompleteOpenChangeReason]> = []
    let currentValue = ''
    let currentOpen = false
    let updateParent: (() => void) | undefined

    function Controlled(handle: Handle) {
      updateParent = () => {
        void handle.update()
      }
      return () => (
        <FilterableAutocomplete
          open={currentOpen}
          value={currentValue}
          onOpenChange={(nextOpen, reason) => {
            openChanges.push([nextOpen, reason])
            currentOpen = nextOpen
            void handle.update()
          }}
          onValueChange={(nextValue) => {
            currentValue = nextValue
            void handle.update()
          }}
        />
      )
    }

    let { container, root } = renderApp(<Controlled />)
    let input = getInput(container)

    typeIntoInput(input, 'Re')
    await settle(root)

    expect(currentValue).toBe('Re')
    expect(currentOpen).toBe(true)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(openChanges).toEqual([[true, 'input']])

    // External value reset syncs DOM input
    currentValue = 'Externally set'
    currentOpen = false
    updateParent?.()
    await settle(root)

    expect(input.value).toBe('Externally set')
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('supports clear() and respects openOnInputClick default false', async () => {
    let reasons: AutocompleteValueChangeReason[] = []
    let { container, root } = renderApp(
      <FilterableAutocomplete
        showClear
        onValueChange={(_value, reason) => {
          reasons.push(reason)
        }}
      />,
    )

    let input = getInput(container)
    let clearButton = container.querySelector<HTMLButtonElement>('[data-testid="clear"]')
    ok(clearButton)

    // Default openOnInputClick is false
    input.click()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(clearButton.hidden).toBe(true)

    // Typing shows clear button; clicking clear resets value, closes popup, and keeps focus on input
    input.focus()
    typeIntoInput(input, 'Rem')
    await settle(root)
    expect(clearButton.hidden).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('true')

    clearButton.dispatchEvent(
      new MouseEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }),
    )
    clearButton.click()
    await settle(root)
    expect(input.value).toBe('')
    expect(clearButton.hidden).toBe(true)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(input)
    expect(reasons).toEqual(['input', 'clear'])
  })

  it('opens on input click when openOnInputClick is enabled', async () => {
    let { container, root } = renderApp(<FilterableAutocomplete openOnInputClick />)
    let input = getInput(container)

    input.click()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('true')
  })

  it('sets data-empty on list(), keeps popup open for fallback content, and announces via announcement', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete announcement="No results found." showEmpty />,
    )
    let input = getInput(container)
    let list = getListbox(container)
    let liveRegion = container.querySelector<HTMLElement>('[role="status"]')
    ok(liveRegion)

    expect(liveRegion.getAttribute('aria-live')).toBe('polite')
    expect(liveRegion.textContent).toBe('No results found.')

    typeIntoInput(input, 'zzz')
    await settle(root)

    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelector('[data-testid="empty"]')?.textContent).toBe('No results found.')
    expect(list.hasAttribute('data-empty')).toBe(true)

    typeIntoInput(input, 'Rem')
    await settle(root)

    expect(container.querySelector('[data-testid="empty"]')).toBeNull()
    expect(list.hasAttribute('data-empty')).toBe(false)
  })

  it('keeps popup open during async loading with fallback content and auto-highlights when results arrive', async () => {
    let resolveFetch: ((items: string[]) => void) | undefined
    let fetchCalls: string[] = []

    function AsyncAutocomplete(handle: Handle) {
      let query = ''
      let loading = false
      let results: string[] = []

      function search(nextQuery: string) {
        fetchCalls.push(nextQuery)
        loading = true
        results = []
        void handle.update()

        void new Promise<string[]>((resolve) => {
          resolveFetch = resolve
        }).then((nextResults) => {
          loading = false
          results = nextResults
          void handle.update()
        })
      }

      return () => (
        <autocomplete.Context
          announcement={
            loading ? 'Searching…' : results.length === 0 && query ? 'No movies found' : ''
          }
          autoHighlight
          value={query}
          onValueChange={(nextValue, reason) => {
            query = nextValue
            if (reason === 'input' && nextValue !== '') {
              search(nextValue)
            } else {
              loading = false
              results = []
              void handle.update()
            }
          }}
        >
          <div>
            <input mix={autocomplete.input()} placeholder="Search movies" />
            <autocomplete.PopoverContext>
              <div mix={autocomplete.popover()}>
                <div data-testid="status">
                  {loading ? 'Searching…' : results.length === 0 && query ? 'No movies found' : ''}
                </div>
                <div mix={autocomplete.list()}>
                  {results.map((movie) => (
                    <div key={movie} mix={autocomplete.option({ value: movie })}>
                      {movie}
                    </div>
                  ))}
                </div>
              </div>
            </autocomplete.PopoverContext>
          </div>
        </autocomplete.Context>
      )
    }

    let { container, root } = renderApp(<AsyncAutocomplete />)
    let input = getInput(container)
    let status = container.querySelector<HTMLElement>('[data-testid="status"]')
    ok(status)

    input.focus()
    typeIntoInput(input, 'Pulp')
    await settle(root)

    // Popup stays open with 0 options while loading
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(status.textContent).toBe('Searching…')
    expect(fetchCalls).toEqual(['Pulp'])

    // Results arrive -> autoHighlight activates the first result
    resolveFetch?.(['Pulp Fiction', 'Pulp (1972)'])
    await Promise.resolve()
    await settle(root)

    let pulpFiction = getOptionByText(container, 'Pulp Fiction')
    ok(pulpFiction)
    expect(input.getAttribute('aria-activedescendant')).toBe(pulpFiction.id)

    // Selecting with Enter does NOT trigger another fetch because reason is 'option-select'
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(input.value).toBe('Pulp Fiction')
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(fetchCalls).toEqual(['Pulp'])
  })

  it('stays closed while empty and opens automatically when async results arrive', async () => {
    let resolveFetch: ((items: string[]) => void) | undefined

    function SilentAsyncAutocomplete(handle: Handle) {
      let results: string[] = []

      return () => (
        <div
          mix={onAutocompleteQueryChange((event) => {
            if (event.query === '') return
            void new Promise<string[]>((resolve) => {
              resolveFetch = resolve
            }).then((nextResults) => {
              results = nextResults
              void handle.update()
            })
          })}
        >
          <autocomplete.Context>
            <input mix={autocomplete.input()} placeholder="Search" />
            <autocomplete.PopoverContext>
              <div mix={autocomplete.popover()}>
                <div mix={autocomplete.list()}>
                  {results.map((item) => (
                    <div key={item} mix={autocomplete.option({ value: item })}>
                      {item}
                    </div>
                  ))}
                </div>
              </div>
            </autocomplete.PopoverContext>
          </autocomplete.Context>
        </div>
      )
    }

    let { container, root } = renderApp(<SilentAsyncAutocomplete />)
    let input = getInput(container)

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)

    // No options and empty status() -> stays closed instead of showing an empty box
    expect(input.getAttribute('aria-expanded')).toBe('false')

    // Results arrive -> opens automatically
    resolveFetch?.(['Remix', 'React'])
    await Promise.resolve()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(container.querySelectorAll('[role="option"]').length).toBe(2)

    // If user blurs while waiting for a second search, late results do not reopen the popup
    typeIntoInput(input, 'Vu')
    await settle(root)
    input.dispatchEvent(new FocusEvent('blur'))
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')

    resolveFetch?.(['Vue'])
    await Promise.resolve()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('supports autoHighlight="always" when opened on input click', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete autoHighlight="always" openOnInputClick />,
    )
    let input = getInput(container)

    input.click()
    await settle(root)

    let remix = getOptionByText(container, 'Remix')
    ok(remix)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('aria-activedescendant')).toBe(remix.id)
  })

  it('ignores keyboard navigation and dismissal while composing with an IME', async () => {
    let { container, root } = renderApp(<FilterableAutocomplete />)
    let input = getInput(container)

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)

    let arrowDown = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    })
    input.dispatchEvent(arrowDown)
    await settle(root)

    expect(arrowDown.defaultPrevented).toBe(false)
    expect(input.getAttribute('aria-activedescendant')).toBeNull()

    let escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    })
    input.dispatchEvent(escape)
    await settle(root)

    expect(escape.defaultPrevented).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('true')
  })

  it('portals the popup into document.body via autocomplete.Portal', async () => {
    let { container, root } = renderApp(<FilterableAutocomplete withPortal openOnInputClick />)
    let input = getInput(container)

    input.click()
    await settle(root)

    let popover = document.body.querySelector<HTMLElement>('[data-testid="popover"]')
    ok(popover)
    expect(container.contains(popover)).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(input.getAttribute('data-popover-side')).toBe('bottom')

    popover.setAttribute('data-anchor-placement', 'top-start')
    await Promise.resolve()
    expect(input.getAttribute('data-popover-side')).toBe('top')

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('data-popover-side')).toBeNull()
  })

  it('prevents editing and opening while readOnly while keeping the input focusable', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete defaultValue="Remix" openOnInputClick readOnly showClear />,
    )
    let input = getInput(container)
    let clearButton = container.querySelector<HTMLButtonElement>('[data-testid="clear"]')
    ok(clearButton)

    expect(input.readOnly).toBe(true)
    expect(input.disabled).toBe(false)
    expect(clearButton.disabled).toBe(true)

    input.focus()
    expect(document.activeElement).toBe(input)

    input.click()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.value).toBe('Remix')
  })

  it('reports highlight changes with their reason via onHighlightChange', async () => {
    let highlights: Array<[string | null, AutocompleteHighlightChangeReason]> = []
    let { container, root } = renderApp(
      <FilterableAutocomplete
        onHighlightChange={(value, reason) => {
          highlights.push([value, reason])
        }}
      />,
    )
    let input = getInput(container)
    input.focus()

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)

    let react = getOptionByText(container, 'React')
    ok(react)
    react.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await settle(root)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(highlights).toEqual([
      ['Remix', 'keyboard'],
      ['React', 'pointer'],
      [null, 'none'],
    ])
  })

  it('applies custom placement and offset options passed to autocomplete.popover()', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete
        openOnInputClick
        popoverOptions={{ offset: 8, placement: 'top-start' }}
      />,
    )
    let input = getInput(container)
    let popover = container.querySelector<HTMLElement>('[data-testid="popover"]')
    ok(popover)

    input.click()
    await settle(root)

    expect(input.getAttribute('aria-expanded')).toBe('true')
    expect(popover.getAttribute('data-anchor-placement')).toMatch(/^(top|bottom)-start$/)
  })

  it('does not loop when controlled open={true} becomes disabled or readOnly', async () => {
    let openChanges: Array<[boolean, AutocompleteOpenChangeReason]> = []
    let readOnly = false
    let updateParent: (() => void) | undefined

    function Controlled(handle: Handle) {
      updateParent = () => {
        void handle.update()
      }
      return () => (
        <FilterableAutocomplete
          open
          readOnly={readOnly}
          onOpenChange={(nextOpen, reason) => {
            openChanges.push([nextOpen, reason])
          }}
        />
      )
    }

    let { container, root } = renderApp(<Controlled />)
    let input = getInput(container)
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('true')

    readOnly = true
    updateParent?.()
    await settle(root)
    await settle(root)

    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(openChanges).toEqual([[false, 'programmatic']])
  })

  it('does not mutate highlight, inline preview, or surface visibility when a controlled open is declined', async () => {
    let openRequests: Array<[boolean, AutocompleteOpenChangeReason]> = []
    let { container, root } = renderApp(
      <FilterableAutocomplete
        inlinePreview
        open={false}
        onOpenChange={(nextOpen, reason) => {
          openRequests.push([nextOpen, reason])
        }}
      />,
    )
    let input = getInput(container)
    input.focus()

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)

    expect(openRequests).toEqual([[true, 'arrow-key']])
    expect(input.getAttribute('aria-expanded')).toBe('false')
    expect(input.getAttribute('aria-activedescendant')).toBeNull()
    expect(input.getAttribute('data-popover-side')).toBeNull()
    expect(input.value).toBe('')
  })

  it('cancels a pending async open when Escape or ref.close() is called while closed', async () => {
    let resolveFetch: ((items: string[]) => void) | undefined
    let api: AutocompleteHandle | undefined

    function PendingAsync(handle: Handle) {
      let results: string[] = []
      return () => (
        <div
          mix={onAutocompleteQueryChange((event) => {
            if (event.query === '') return
            void new Promise<string[]>((resolve) => {
              resolveFetch = resolve
            }).then((next) => {
              results = next
              void handle.update()
            })
          })}
        >
          <autocomplete.Context
            ref={(h) => {
              api = h
            }}
          >
            <input mix={autocomplete.input()} />
            <autocomplete.PopoverContext>
              <div mix={autocomplete.popover()}>
                <div mix={autocomplete.list()}>
                  {results.map((item) => (
                    <div key={item} mix={autocomplete.option({ value: item })}>
                      {item}
                    </div>
                  ))}
                </div>
              </div>
            </autocomplete.PopoverContext>
          </autocomplete.Context>
        </div>
      )
    }

    let { container, root } = renderApp(<PendingAsync />)
    let input = getInput(container)

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)

    // Escape while closed does not preventDefault, but cancels pendingOpen
    let esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    input.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(false)

    resolveFetch?.(['Remix'])
    await Promise.resolve()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')

    // ref.close() while closed also cancels pendingOpen
    typeIntoInput(input, 'Rea')
    await settle(root)
    api?.close()

    resolveFetch?.(['React'])
    await Promise.resolve()
    await settle(root)
    expect(input.getAttribute('aria-expanded')).toBe('false')
  })

  it('allows keyboard wrap back to the input even when autoHighlight="always"', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete
        autoHighlight="always"
        items={[{ value: 'Remix' }, { value: 'React' }]}
        openOnInputClick
      />,
    )
    let input = getInput(container)

    input.click()
    await settle(root)
    let remix = getOptionByText(container, 'Remix')
    let react = getOptionByText(container, 'React')
    ok(remix && react)
    expect(input.getAttribute('aria-activedescendant')).toBe(remix.id)

    // ArrowDown to "React"
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(react.id)

    // ArrowDown past last option wraps back to the input (stays null across render)
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBeNull()
  })

  it('updates aria-activedescendant if the active option remounts with a new id', async () => {
    let prefix = 'v1'
    let updateParent: (() => void) | undefined

    function RemountingOptions(handle: Handle) {
      updateParent = () => {
        void handle.update()
      }
      return () => (
        <autocomplete.Context openOnInputClick>
          <input mix={autocomplete.input()} />
          <autocomplete.PopoverContext>
            <div mix={autocomplete.popover()}>
              <div mix={autocomplete.list()}>
                <div key={`${prefix}-remix`} mix={autocomplete.option({ value: 'Remix' })}>
                  Remix
                </div>
              </div>
            </div>
          </autocomplete.PopoverContext>
        </autocomplete.Context>
      )
    }

    let { container, root } = renderApp(<RemountingOptions />)
    let input = getInput(container)
    input.focus()
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)

    let firstOption = getOptionByText(container, 'Remix')
    ok(firstOption)
    let firstId = firstOption.id
    expect(input.getAttribute('aria-activedescendant')).toBe(firstId)

    prefix = 'v2'
    updateParent?.()
    await settle(root)

    let remountedOption = getOptionByText(container, 'Remix')
    ok(remountedOption)
    expect(remountedOption.id).not.toBe(firstId)
    expect(input.getAttribute('aria-activedescendant')).toBe(remountedOption.id)
  })

  it('emits initial defaultValue in SSR and restores it on native form reset', async () => {
    let html = await renderToString(
      <autocomplete.Context defaultValue="Cache-Control">
        <input mix={autocomplete.input()} name="header" readOnly />
      </autocomplete.Context>,
    )
    expect(html).toContain('value="Cache-Control"')
    expect(html).toContain('readonly')

    let { container, root } = renderApp(
      <form>
        <FilterableAutocomplete defaultValue="Remix" name="framework" />
      </form>,
    )
    let form = container.querySelector('form')
    let input = getInput(container)
    ok(form)

    typeIntoInput(input, 'Custom')
    await settle(root)
    expect(input.value).toBe('Custom')

    form.reset()
    await Promise.resolve()
    await settle(root)
    expect(input.value).toBe('Remix')
  })

  it('ignores modifier-assisted arrow keys and respects host input readOnly', async () => {
    let { container, root } = renderApp(
      <autocomplete.Context openOnInputClick>
        <input mix={autocomplete.input()} readOnly />
        <autocomplete.PopoverContext>
          <div mix={autocomplete.popover()}>
            <div mix={autocomplete.list()}>
              <div mix={autocomplete.option({ value: 'Remix' })}>Remix</div>
            </div>
          </div>
        </autocomplete.PopoverContext>
      </autocomplete.Context>,
    )
    let input = getInput(container)
    input.focus()

    let arrow = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    input.dispatchEvent(arrow)
    await settle(root)
    expect(arrow.defaultPrevented).toBe(false)
    expect(input.getAttribute('aria-expanded')).toBe('false')

    // Modifier-assisted ArrowDown on an editable input is not prevented
    let editable = renderApp(<FilterableAutocomplete />)
    let editableInput = getInput(editable.container)
    editableInput.focus()
    let shiftArrow = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
    editableInput.dispatchEvent(shiftArrow)
    await settle(editable.root)
    expect(shiftArrow.defaultPrevented).toBe(false)
    expect(editableInput.getAttribute('aria-expanded')).toBe('false')
  })

  it('fires onQueryChange and onAutocompleteQueryChange on typing and clear, aborts superseded signals, and skips option selection', async () => {
    let queries: string[] = []
    let signals: AbortSignal[] = []
    let events: AutocompleteQueryChangeEvent[] = []
    let { container, root } = renderApp(
      <div
        mix={onAutocompleteQueryChange((event) => {
          events.push(event)
        })}
      >
        <FilterableAutocomplete
          showClear
          onQueryChange={(nextQuery, signal) => {
            queries.push(nextQuery)
            signals.push(signal)
          }}
        />
      </div>,
    )
    let input = getInput(container)
    let clearButton = container.querySelector<HTMLButtonElement>('[data-testid="clear"]')
    ok(clearButton)

    input.focus()
    typeIntoInput(input, 'Re')
    await settle(root)
    expect(queries).toEqual(['Re'])

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
    )
    await settle(root)

    // Option selection commits the value without firing a query change, and aborts the in-flight query signal
    expect(input.value).toBe('Remix')
    expect(queries).toEqual(['Re'])
    expect(events.map((event) => event.query)).toEqual(['Re'])
    expect(events[0].signal).toBe(signals[0])
    expect(signals[0].aborted).toBe(true)

    // Clearing fires an empty query change with a fresh signal
    clearButton.click()
    await settle(root)
    expect(queries).toEqual(['Re', ''])
    expect(events.map((event) => event.query)).toEqual(['Re', ''])
    expect(events[1].signal).toBe(signals[1])
    expect(signals[1].aborted).toBe(false)

    // Unmounting aborts the active query signal
    root.dispose()
    expect(signals[1].aborted).toBe(true)
  })

  it('clamps keyboard navigation at the first and last enabled options when loopHighlight is false', async () => {
    let { container, root } = renderApp(
      <FilterableAutocomplete
        items={[{ value: 'Remix' }, { disabled: true, value: 'Archived' }, { value: 'React' }]}
        loopHighlight={false}
        openOnInputClick
      />,
    )
    let input = getInput(container)
    input.focus()
    input.click()
    await settle(root)

    let remix = getOptionByText(container, 'Remix')
    let react = getOptionByText(container, 'React')
    ok(remix && react)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(remix.id)

    // ArrowUp on first option stays on first option instead of looping to input
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(remix.id)

    // ArrowDown to last enabled option, then ArrowDown again stays on last option
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(react.id)

    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }),
    )
    await settle(root)
    expect(input.getAttribute('aria-activedescendant')).toBe(react.id)
  })

  it('lets host aria-autocomplete override the default list and both values', () => {
    let inline = renderApp(
      <autocomplete.Context inlinePreview>
        <input aria-autocomplete="inline" mix={autocomplete.input()} />
      </autocomplete.Context>,
    )
    expect(getInput(inline.container).getAttribute('aria-autocomplete')).toBe('inline')

    let none = renderApp(
      <autocomplete.Context>
        <input aria-autocomplete="none" mix={autocomplete.input()} />
      </autocomplete.Context>,
    )
    expect(getInput(none.container).getAttribute('aria-autocomplete')).toBe('none')
  })

  it('throws when autocomplete.PopoverContext or autocomplete.popover() is used without its required ancestor', () => {
    let onError = mock.fn()
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    roots.push(root)
    root.addEventListener('error', (event) => onError(event.error))

    root.render(
      <autocomplete.Context>
        <div mix={autocomplete.popover()} />
      </autocomplete.Context>,
    )
    root.flush()

    expect(onError.mock.callCount()).toBe(1)
    let error = onError.mock.calls[0].arguments[0]
    expect(error instanceof Error && error.message).toBe(
      'autocomplete.popover() requires a matching autocomplete.PopoverContext ancestor',
    )
  })
})
