# combobox

`combobox` provides headless input-first popup value-picker primitives. Use it when the user should type draft text, filter a popup list, and still commit one stable form value. If you just need a button-triggered picker, use `select` instead.

## Usage

```tsx
import * as combobox from '@remix-run/ui/combobox'
import { inputStyle, listStyle, optionStyle, popoverStyle } from './combobox.styles'

let frameworks = [
  { label: 'Remix', searchValue: ['remix', 'rmx'], value: 'remix' },
  { label: 'React Router', value: 'react-router' },
]

export function FrameworkCombobox() {
  return (
    <combobox.Context name="framework">
      <input mix={[inputStyle, combobox.input()]} placeholder="Search frameworks" />
      <combobox.PopoverContext>
        <div mix={[popoverStyle, combobox.popover()]}>
          <div mix={[listStyle, combobox.list()]}>
            {frameworks.map((option) => (
              <div key={option.value} mix={[optionStyle, combobox.option(option)]}>
                {option.label}
              </div>
            ))}
          </div>
        </div>
      </combobox.PopoverContext>
      <input mix={combobox.hiddenInput()} />
    </combobox.Context>
  )
}
```

Listen for committed-value changes on the combobox root or an ancestor:

```tsx
<combobox.PopoverContext>
  <div
    mix={combobox.onComboboxChange((event) => {
      console.log(event.value, event.label, event.optionId)
    })}
  >
    {/* combobox */}
  </div>
</combobox.PopoverContext>
```

## `@remix-run/ui/combobox`

### `onComboboxChange(...)`

Listens for bubbled committed-value changes. The event includes:

- `event.value`: the committed value or `null`
- `event.label`: the committed option label or `null`
- `event.optionId`: the generated option id or `null`

`ComboboxChangeEvent` is the event class dispatched for committed value changes.

### `combobox.Context`

Coordinates the shared popover and listbox behavior. It owns the draft text, committed value, and popup state. Pass `defaultValue` for an initial selection, `disabled` to disable the control, `name` for form participation, and `ref` for imperative access.

### `combobox.input()`

Turns the host input into the combobox input.

- Keeps focus on the input during list navigation and pointer selection.
- Wires `role="combobox"`, `aria-expanded`, `aria-controls`, and `aria-activedescendant`.
- Opens from typing, click, and arrow-key navigation.

### `combobox.PopoverContext`

Wrap the element with `combobox.popover()` in `combobox.PopoverContext` within the same `combobox.Context` instance. Keep this wrapper inside `combobox.Portal` when portaled, or omit the Portal for inline rendering.

`ComboboxPopoverContextProps` accepts the popup surface as `children`.

### `combobox.popover()`

Turns the host into the combobox popover surface.

- Uses the shared popover primitive.
- Keeps anchor clicks inside the session so the input stays interactive while open.
- Applies the combobox open and close reason contract.

### `combobox.list()`

Turns the host into the popup listbox root and applies the generated list id.

### `combobox.option(options)`

Registers one option with the combobox and listbox layers.

- Accepts `label`, `value`, optional `searchValue`, and optional `disabled`.
- Hides non-matching options from the current draft filter.
- Prevents pointer selection from blurring the input before the click commits.

### `combobox.hiddenInput()`

Mirrors the committed value into a hidden input for forms. Apply it to an `<input type="hidden" />` inside the same `combobox.Context`.

### Types

- `ComboboxOpenStrategy`: initial active-option strategy when the popup opens.
- `ComboboxHandle`: imperative ref for reading current state and opening or closing the popup.
- `ComboboxContextProps` and `ComboboxOptionOptions`: provider props and option mixin options for custom composition.

## Behavior Notes

- Typing opens the popup in hint mode when there are matches.
- If typing leaves no matches, the popup closes immediately without the navigation fade-out.
- Selecting from the list commits immediately: the visible input label, hidden form value, and `ComboboxChangeEvent` update right away, the input text is selected, and the popup then closes with its exit transition. Style the selected option with `aria-selected`.
- Typing clears the committed value immediately. The hidden form value becomes empty until the user commits again.
- Blur commits an exact `label` or `searchValue` match. A non-matching blur clears the draft text and committed value.
- Escape keeps exact-match draft text but clears non-matching draft text and selection.
- Draft text continues filtering options during IME composition. Enter, Escape, ArrowDown, and ArrowUp stay available to the IME without selecting options, dismissing the popup, or moving the active option. Normal combobox keyboard behavior resumes after composition is confirmed.
- Disabled options can stay visible in filtered results, but they are skipped by keyboard navigation and selection.

## When To Use Something Else

Use `select` when you want a button-triggered single-select control.

Use `listbox` when you need listbox semantics without an editable text input.

Use `popover` directly for custom floating panels that are not value-picking controls.

## Portal

`combobox.Portal` renders the surface in the document body and coordinates focus with its originating controls. Pass `container` to choose another element in the same document's light DOM. `combobox.Portal` must be declared outside a shadow root and use a container outside shadow roots. Keep `combobox.PopoverContext` inside it. You can omit the Portal for inline rendering while keeping the surface context.
