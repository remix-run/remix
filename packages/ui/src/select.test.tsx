import { expect } from '@remix-run/assert'
import { afterEach, beforeEach, describe, it, mock } from '@remix-run/test'

import { createRoot, on, type Handle, type Props, type RemixNode } from '@remix-run/component'

import * as popover from '@remix-run/ui/popover'
import { onSelectChange, SelectChangeEvent } from './select.tsx'
import * as select from './select.tsx'
import { holdAnimationFrames } from './test/animation-frames.ts'
import { settle } from './test/settle.ts'
import { mouseClick, pointer } from './test/pointer.ts'

let roots: ReturnType<typeof createRoot>[] = []
const unsetDefaultValue = undefined

type RenderSelectOptions = {
  defaultLabel?: string
  defaultValue?: string
  name?: string
}

function SelectLabel(handle: Handle): () => RemixNode {
  let context = handle.context.get(select.Context)

  return () => <>{context.displayedLabel}</>
}

function TestSelect(
  handle: Handle<{
    children?: RemixNode
    defaultLabel: string
    defaultValue?: string | null
    disabled?: boolean
    id?: string
    mix?: Props<'button'>['mix']
    name?: string
    type?: 'button' | 'submit' | 'reset'
  }>,
): () => RemixNode {
  return () => {
    let { children, defaultLabel, defaultValue, disabled, id, mix, name, type } = handle.props

    return (
      <select.Context
        defaultLabel={defaultLabel}
        defaultValue={defaultValue}
        disabled={disabled}
        name={name}
      >
        <button id={id} type={type ?? 'button'} mix={[select.trigger(), mix]}>
          <SelectLabel />
        </button>
        <select.PopoverContext>
          <div mix={select.popover()}>
            <div mix={select.list()}>{children}</div>
          </div>
        </select.PopoverContext>
        {name && <input mix={select.hiddenInput()} />}
      </select.Context>
    )
  }
}

function TestOption(
  handle: Handle<Props<'div'> & Parameters<typeof select.option>[0]>,
): () => RemixNode {
  return () => {
    let { children, disabled, label, textValue, value } = handle.props

    return <div mix={select.option({ disabled, label, textValue, value })}>{children ?? label}</div>
  }
}

function renderApp(node: RemixNode) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  root.render(node)
  root.flush()
  roots.push(root)
  return { container, root }
}

function renderSelect(props: RenderSelectOptions = {}) {
  let { defaultLabel = 'Select a framework', defaultValue, name } = props

  return (
    <TestSelect defaultLabel={defaultLabel} defaultValue={defaultValue} name={name}>
      <TestOption label="Remix framework" value="remix">
        Remix
      </TestOption>
      <TestOption disabled label="React Router framework" value="react-router">
        React Router
      </TestOption>
      <TestOption label="React framework" value="react">
        React
      </TestOption>
    </TestSelect>
  )
}

function getTrigger(container: HTMLElement) {
  return container.querySelector('button') as HTMLButtonElement
}

function getSurface(container: HTMLElement) {
  return container.querySelector('[data-popover]') as HTMLElement
}

function getHiddenInput(container: HTMLElement) {
  return container.querySelector('input[type="hidden"]') as HTMLInputElement
}

function getList(container: HTMLElement) {
  return container.querySelector('[role="listbox"]') as HTMLElement
}

function getOptionByText(container: HTMLElement, text: string) {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="option"]')).find(
    (option) => option.textContent?.trim() === text,
  ) as HTMLElement
}

function click(target: HTMLElement) {
  target.dispatchEvent(new MouseEvent('click', { bubbles: true }))
}

function key(target: HTMLElement, key: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }))
}

async function openSelect(
  container: HTMLElement,
  root: ReturnType<typeof createRoot>,
  keyToOpen?: 'ArrowDown' | 'ArrowUp',
) {
  let trigger = getTrigger(container)

  if (keyToOpen) {
    key(trigger, keyToOpen)
  } else {
    click(trigger)
  }

  await settle(root)
}

async function finishCloseTransition(surface: HTMLElement) {
  surface.dispatchEvent(new TransitionEvent('transitionrun', { propertyName: 'opacity' }))
  surface.dispatchEvent(new TransitionEvent('transitionend', { propertyName: 'opacity' }))
}

let scrollIntoViewSpy: ReturnType<typeof mock.method>

async function finishSelectUpdate(surface: HTMLElement, root: ReturnType<typeof createRoot>) {
  await finishCloseTransition(surface)
  await settle(root)
}

beforeEach(() => {
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('style')
  scrollIntoViewSpy = mock.method(HTMLElement.prototype, 'scrollIntoView', () => {})
})

afterEach(() => {
  scrollIntoViewSpy.mock.restore!()

  for (let root of roots) {
    root.render(null)
    root.flush()
  }

  roots = []
  document.body.innerHTML = ''
  document.body.removeAttribute('style')
  document.documentElement.removeAttribute('style')
})

describe('Select', () => {
  it('applies defaultValue to the selected option while keeping defaultLabel on the trigger and wiring aria-describedby', async () => {
    let { container, root } = renderApp(renderSelect({ defaultValue: 'react' }))

    await settle(root)

    let trigger = getTrigger(container)
    let react = getOptionByText(container, 'React')

    expect(trigger.textContent).toContain('Select a framework')
    expect(trigger.getAttribute('aria-describedby')).toBe(react.id)
    expect(react.getAttribute('aria-selected')).toBe('true')
  })

  it('shows the chosen label when options are rendered by a nested component', async (t) => {
    holdAnimationFrames(t)
    function SelectValue(handle: Handle) {
      let context = handle.context.get(select.Context)

      return () => <>{context.displayedLabel}</>
    }

    function Indirection() {
      return () => (
        <>
          <div mix={select.option({ label: 'Bug', value: 'bug' })}>Bug</div>
          <div mix={select.option({ label: 'Feature', value: 'feature' })}>Feature</div>
        </>
      )
    }

    let { container, root } = renderApp(
      <select.Context defaultLabel="Select a type" defaultValue={unsetDefaultValue}>
        <button type="button" mix={select.trigger()}>
          <SelectValue />
        </button>
        <select.PopoverContext>
          <div mix={select.popover()}>
            <div mix={select.list()}>
              <Indirection />
            </div>
          </div>
        </select.PopoverContext>
      </select.Context>,
    )
    let trigger = getTrigger(container)
    let surface = getSurface(container)

    expect(trigger.textContent).toContain('Select a type')

    await openSelect(container, root)

    let feature = getOptionByText(container, 'Feature')
    click(feature)
    await settle(root)

    expect(trigger.textContent).toContain('Feature')

    await finishSelectUpdate(surface, root)

    expect(trigger.textContent).toContain('Feature')
  })

  it('shows the chosen label before the popup finishes closing', async (t) => {
    holdAnimationFrames(t)
    let changes: SelectChangeEvent[] = []
    let { container, root } = renderApp(
      <form>
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect({ name: 'framework' })}
        </div>
      </form>,
    )
    let form = container.querySelector('form') as HTMLFormElement
    let trigger = getTrigger(container)
    let surface = getSurface(container)
    let hiddenInput = getHiddenInput(container)

    expect(trigger.textContent).toContain('Select a framework')
    expect(surface.matches('[data-open]')).toBe(false)

    await openSelect(container, root)

    let react = getOptionByText(container, 'React')
    click(react)
    await settle(root)

    expect(surface.matches('[data-open]')).toBe(false)
    expect(trigger.textContent).toContain('React framework')
    expect(trigger.textContent).not.toContain('React Router framework')
    expect(trigger.getAttribute('aria-describedby')).toBe(react.id)
    expect(hiddenInput.value).toBe('react')
    expect(new FormData(form).get('framework')).toBe('react')
    expect(changes).toHaveLength(1)
    expect(changes[0]?.label).toBe('React framework')
    expect(changes[0]?.value).toBe('react')

    await finishSelectUpdate(surface, root)

    expect(trigger.textContent).toContain('React framework')
    expect(surface.matches('[data-open]')).toBe(false)
    expect(changes).toHaveLength(1)
  })

  it('opens on click, syncs min-width, moves focus into the list, and restores focus on escape', async () => {
    let { container, root } = renderApp(renderSelect())
    let trigger = getTrigger(container)
    let surface = getSurface(container)

    Object.defineProperty(trigger, 'offsetWidth', {
      configurable: true,
      value: 212,
    })

    expect(surface.style.minWidth).toBe('')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await openSelect(container, root)

    let list = getList(container)

    expect(trigger.getAttribute('aria-haspopup')).toBe('listbox')
    expect(trigger.getAttribute('aria-controls')).toBe(list.id)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(surface.style.minWidth).toBe('212px')
    expect(surface.matches('[data-open]')).toBe(true)
    expect(document.activeElement).toBe(list)

    key(list, 'Escape')
    await settle(root)

    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(surface.matches('[data-open]')).toBe(false)
    expect(document.activeElement).toBe(trigger)
  })

  describe('mouse press and drag selection', () => {
    it('opens on mouse pointerdown and stays open through the release and its click', async () => {
      let { container, root } = renderApp(renderSelect())
      let trigger = getTrigger(container)
      let surface = getSurface(container)

      pointer(trigger, 'pointerdown')
      await settle(root)

      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(surface.matches('[data-open]')).toBe(true)
      expect(document.activeElement).toBe(getList(container))

      pointer(trigger, 'pointerup')
      click(trigger)
      await settle(root)

      expect(surface.matches('[data-open]')).toBe(true)
    })

    it('closes on the next mouse click of the trigger', async (t) => {
      let pressTimers = t.useFakeTimers()
      let { container, root } = renderApp(renderSelect())
      let trigger = getTrigger(container)
      let surface = getSurface(container)

      mouseClick(trigger)
      await settle(root)
      expect(surface.matches('[data-open]')).toBe(true)
      await pressTimers.advanceAsync(0)

      mouseClick(trigger)
      await settle(root)

      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(surface.matches('[data-open]')).toBe(false)
    })

    it('waits for the click on touch and pen presses', async () => {
      let { container, root } = renderApp(renderSelect())
      let trigger = getTrigger(container)
      let surface = getSurface(container)

      for (let pointerType of ['touch', 'pen']) {
        pointer(trigger, 'pointerdown', { pointerType })
        await settle(root)
        expect(surface.matches('[data-open]')).toBe(false)
      }

      click(trigger)
      await settle(root)

      expect(surface.matches('[data-open]')).toBe(true)
    })

    it('still opens and closes from clicks without a mouse press, like the keyboard', async () => {
      let { container, root } = renderApp(renderSelect())
      let surface = getSurface(container)

      await openSelect(container, root)
      expect(surface.matches('[data-open]')).toBe(true)

      click(getTrigger(container))
      await settle(root)

      expect(surface.matches('[data-open]')).toBe(false)
    })

    it('does not open from a press when disabled', async () => {
      let { container, root } = renderApp(
        <TestSelect defaultLabel="Select a framework" disabled>
          <TestOption label="Remix framework" value="remix" />
        </TestSelect>,
      )

      pointer(getTrigger(container), 'pointerdown')
      await settle(root)

      expect(getSurface(container).matches('[data-open]')).toBe(false)
    })

    it('selects the option the mouse is released over after pressing the trigger and dragging', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      let surface = getSurface(container)

      pointer(getTrigger(container), 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      pointer(getOptionByText(container, 'React'), 'pointerup', { clientX: 10, clientY: 60 })
      await settle(root)
      await finishSelectUpdate(surface, root)

      expect(changes.map((change) => change.value)).toEqual(['react'])
      expect(surface.matches('[data-open]')).toBe(false)
    })

    it('highlights the option under the mouse while the trigger press is still held', async () => {
      let { container, root } = renderApp(renderSelect())
      let react = getOptionByText(container, 'React')

      pointer(getTrigger(container), 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      react.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', buttons: 1 }),
      )
      await settle(root)

      expect(react.getAttribute('data-highlighted')).toBe('true')
    })

    it('keeps the popup open without selecting when the trigger press is released without a drag', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      let surface = getSurface(container)

      pointer(getTrigger(container), 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      pointer(getOptionByText(container, 'Remix'), 'pointerup', { clientX: 12, clientY: 11 })
      click(container)
      await settle(root)

      expect(changes).toEqual([])
      expect(surface.matches('[data-open]')).toBe(true)
    })

    it('does not dismiss when the popup opened under the cursor and the click lands outside it', async () => {
      let { container, root } = renderApp(renderSelect())
      let surface = getSurface(container)

      pointer(getTrigger(container), 'pointerdown')
      await settle(root)

      pointer(getOptionByText(container, 'Remix'), 'pointerup')
      click(container)
      await settle(root)

      expect(surface.matches('[data-open]')).toBe(true)
    })

    it('does not select a disabled option on release', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )

      pointer(getTrigger(container), 'pointerdown', { clientX: 10, clientY: 10 })
      await settle(root)

      pointer(getOptionByText(container, 'React Router'), 'pointerup', { clientX: 10, clientY: 60 })
      await settle(root)

      expect(changes).toEqual([])
      expect(getSurface(container).matches('[data-open]')).toBe(true)
    })

    it('selects an option on release, not on press, once', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      let surface = getSurface(container)
      await openSelect(container, root)

      let react = getOptionByText(container, 'React')
      pointer(react, 'pointerdown')
      await settle(root)
      expect(changes).toEqual([])
      expect(surface.matches('[data-open]')).toBe(true)

      pointer(react, 'pointerup')
      react.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      await finishSelectUpdate(surface, root)

      expect(changes.map((change) => change.value)).toEqual(['react'])
      expect(surface.matches('[data-open]')).toBe(false)
    })

    it('selects the option under the mouse when a drag from another option is released', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      let surface = getSurface(container)
      await openSelect(container, root)

      pointer(getOptionByText(container, 'Remix'), 'pointerdown')
      pointer(getOptionByText(container, 'React'), 'pointerup')
      await finishSelectUpdate(surface, root)

      expect(changes.map((change) => change.value)).toEqual(['react'])
    })

    it('does not select an option when a drag from it is released outside the list', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      await openSelect(container, root)

      pointer(getOptionByText(container, 'React'), 'pointerdown')
      pointer(container, 'pointerup')
      click(container)
      await settle(root)

      expect(changes).toEqual([])
      expect(getSurface(container).matches('[data-open]')).toBe(true)
    })

    it('does not select a disabled option on a mouse click', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      await openSelect(container, root)

      mouseClick(getOptionByText(container, 'React Router'))
      await settle(root)

      expect(changes).toEqual([])
      expect(getSurface(container).matches('[data-open]')).toBe(true)
    })

    it('still selects an option from a touch tap', async () => {
      let changes: SelectChangeEvent[] = []
      let { container, root } = renderApp(
        <div
          mix={onSelectChange((event) => {
            changes.push(event)
          })}
        >
          {renderSelect()}
        </div>,
      )
      await openSelect(container, root)
      let react = getOptionByText(container, 'React')
      pointer(react, 'pointerdown', { pointerType: 'touch' })
      await settle(root)
      expect(changes).toEqual([])

      click(react)
      await settle(root)
      expect(changes.map((change) => change.value)).toEqual(['react'])
    })
  })

  it('lets an outer popover focus the select trigger with popover.focusOnShow()', async () => {
    function OuterPopoverWithSelect(handle: Handle) {
      let open = false

      return () => (
        <popover.Context>
          <button
            id="outer-trigger"
            mix={[
              popover.anchor({ placement: 'bottom-start' }),
              popover.focusOnHide(),
              on('click', () => {
                open = true
                void handle.update()
              }),
            ]}
          >
            Open filters
          </button>

          <popover.SurfaceContext>
            <div
              id="outer-surface"
              mix={popover.surface({
                open,
                onHide() {
                  open = false
                  void handle.update()
                },
              })}
            >
              <TestSelect
                id="grouping"
                defaultLabel="No grouping"
                defaultValue="none"
                mix={popover.focusOnShow()}
              >
                <TestOption label="No grouping" value="none" />
                <TestOption label="Status" value="status" />
                <TestOption label="Priority" value="priority" />
              </TestSelect>
            </div>
          </popover.SurfaceContext>
        </popover.Context>
      )
    }

    let { container, root } = renderApp(<OuterPopoverWithSelect />)
    let outerTrigger = container.querySelector('#outer-trigger') as HTMLButtonElement
    let selectTrigger = container.querySelector('#grouping') as HTMLButtonElement

    outerTrigger.focus()
    click(outerTrigger)
    await settle(root)

    expect(document.activeElement).toBe(selectTrigger)
  })

  it('typeahead on the closed trigger selects a matching option immediately', async () => {
    let changes: SelectChangeEvent[] = []

    let { container, root } = renderApp(
      <div
        mix={onSelectChange((event) => {
          changes.push(event)
        })}
      >
        {renderSelect()}
      </div>,
    )
    let trigger = getTrigger(container)
    let surface = getSurface(container)
    let remix = getOptionByText(container, 'Remix')

    trigger.focus()
    key(trigger, 'r')
    await settle(root)

    expect(surface.matches('[data-open]')).toBe(false)
    expect(trigger.textContent).toContain('Remix framework')
    expect(trigger.getAttribute('aria-describedby')).toBe(remix.id)
    expect(remix.getAttribute('aria-selected')).toBe('true')
    expect(changes).toHaveLength(1)
    expect(changes[0]?.value).toBe('remix')
    expect(changes[0]?.target).toBe(trigger)
  })

  it('typeahead on the closed trigger matches option textValue values', async () => {
    let { container, root } = renderApp(
      <TestSelect defaultLabel="Select an environment" defaultValue={unsetDefaultValue}>
        <TestOption label="Production environment" value="production">
          Production
        </TestOption>
        <TestOption label="Staging environment" textValue="beta" value="staging">
          Staging
        </TestOption>
        <TestOption label="Local environment" textValue="dev" value="local">
          Local
        </TestOption>
      </TestSelect>,
    )
    let trigger = getTrigger(container)
    let staging = getOptionByText(container, 'Staging')

    trigger.focus()
    key(trigger, 'b')
    await settle(root)

    expect(trigger.textContent).toContain('Staging environment')
    expect(trigger.getAttribute('aria-describedby')).toBe(staging.id)
    expect(staging.getAttribute('aria-selected')).toBe('true')
  })

  it('ArrowDown and ArrowUp reopen from the selected value', async () => {
    let { container, root } = renderApp(
      <TestSelect defaultLabel="Select an environment" defaultValue="staging">
        <TestOption label="Local" value="local" />
        <TestOption label="Staging" value="staging" />
        <TestOption label="Production" value="production" />
      </TestSelect>,
    )
    let trigger = getTrigger(container)

    await settle(root)
    await openSelect(container, root, 'ArrowDown')

    let list = getList(container)
    let staging = getOptionByText(container, 'Staging')

    expect(document.activeElement).toBe(list)
    expect(staging.getAttribute('data-highlighted')).toBe('true')

    key(list, 'Escape')
    await settle(root)

    expect(document.activeElement).toBe(trigger)

    await openSelect(container, root, 'ArrowUp')

    list = getList(container)
    staging = getOptionByText(container, 'Staging')

    expect(document.activeElement).toBe(list)
    expect(staging.getAttribute('data-highlighted')).toBe('true')
  })

  it('participates in formdata with hidden input', async (t) => {
    holdAnimationFrames(t)
    let { container, root } = renderApp(
      <form>
        <TestSelect defaultLabel="Select a framework" name="framework" type="button">
          <TestOption label="Remix framework" value="remix">
            Remix
          </TestOption>
          <TestOption disabled label="React Router framework" value="react-router">
            React Router
          </TestOption>
          <TestOption label="React framework" value="react">
            React
          </TestOption>
        </TestSelect>
      </form>,
    )
    let form = container.querySelector('form') as HTMLFormElement
    let hiddenInput = getHiddenInput(container)
    let surface = getSurface(container)

    expect(hiddenInput.name).toBe('framework')
    expect(hiddenInput.value).toBe('')

    await openSelect(container, root)

    let react = getOptionByText(container, 'React')
    click(react)
    await settle(root)
    await finishSelectUpdate(surface, root)

    let formData = new FormData(form)

    expect(hiddenInput.value).toBe('react')
    expect(formData.get('framework')).toBe('react')
  })
  it('dispatches change event', async (t) => {
    holdAnimationFrames(t)
    let changes: SelectChangeEvent[] = []
    let { container, root } = renderApp(
      <div
        mix={onSelectChange((event) => {
          changes.push(event)
        })}
      >
        {renderSelect()}
      </div>,
    )
    let trigger = getTrigger(container)
    let surface = getSurface(container)

    await openSelect(container, root)

    let react = getOptionByText(container, 'React')
    click(react)
    await settle(root)
    await finishSelectUpdate(surface, root)

    expect(changes).toHaveLength(1)
    expect(changes[0]).toBeInstanceOf(SelectChangeEvent)
    expect(changes[0]?.label).toBe('React framework')
    expect(changes[0]?.optionId).toBe(react.id)
    expect(changes[0]?.value).toBe('react')
    expect(changes[0]?.target).toBe(trigger)
  })

  it('lets change handlers read the new form value before the popup finishes closing', async (t) => {
    let snapshots: Array<{ value: FormDataEntryValue | null; label: string | null }> = []
    let { container, root } = renderApp(
      <form
        mix={onSelectChange((event) => {
          snapshots.push({
            value: new FormData(event.currentTarget).get('framework'),
            label: event.currentTarget.querySelector('button')?.textContent ?? null,
          })
        })}
      >
        {renderSelect({ name: 'framework' })}
      </form>,
    )
    await openSelect(container, root)
    let surface = getSurface(container)
    await t.waitFor(() => expect(surface.getAttribute('data-state')).toBe('open'))
    let animation = surface.animate({ opacity: [1, 0] }, { duration: 10000 })
    animation.pause()
    t.after(() => animation.cancel())

    click(getOptionByText(container, 'React'))
    await settle(root)
    await t.waitFor(() => expect(surface.getAttribute('data-state')).toBe('closed'))

    expect(snapshots).toEqual([{ value: 'react', label: 'React framework' }])
    expect(surface.hasAttribute('data-open')).toBe(true)
    animation.finish()
    await animation.finished
    await t.waitFor(() => expect(surface.hasAttribute('data-open')).toBe(false))
    expect(snapshots).toHaveLength(1)
  })

  it('does not fire a change event when the selected option is chosen again', async (t) => {
    holdAnimationFrames(t)
    let changes: SelectChangeEvent[] = []
    let { container, root } = renderApp(
      <div
        mix={onSelectChange((event) => {
          changes.push(event)
        })}
      >
        {renderSelect({ defaultValue: 'react' })}
      </div>,
    )
    let trigger = getTrigger(container)
    let surface = getSurface(container)

    await openSelect(container, root)

    click(getOptionByText(container, 'React'))
    await settle(root)
    await finishSelectUpdate(surface, root)

    expect(trigger.textContent).toContain('React framework')
    expect(surface.matches('[data-open]')).toBe(false)
    expect(changes).toHaveLength(0)
  })
  it.todo('arrow down/up selects first last when there is no selection')
  it.todo('aria-activedescendant is correctly on open')
})
