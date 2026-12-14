# autocomplete

`autocomplete` provides headless free-text input primitives with popup suggestions. Use it when the input can hold any user-typed text and suggestions only optionally fill the input. If the user must pick one committed option from a fixed set of values, use `combobox` instead.

## Usage

```tsx
import { type Handle } from 'remix/component'
import * as autocomplete from '@remix-run/ui/autocomplete'

let tags = ['feature', 'fix', 'bug', 'docs', 'component: popover', 'component: select']

export function TagAutocomplete(handle: Handle) {
  let query = ''

  return () => {
    let matches = tags.filter((tag) => tag.toLowerCase().includes(query.toLowerCase()))

    return (
      <autocomplete.Context
        announcement={matches.length === 0 ? 'No tags found.' : ''}
        onQueryChange={(nextQuery) => {
          query = nextQuery
          void handle.update()
        }}
      >
        <label for="tag-input">Tag</label>
        <input id="tag-input" mix={autocomplete.input()} name="tag" placeholder="Search tags" />
        <button aria-label="Clear" mix={autocomplete.clear()}>
          ×
        </button>

        <autocomplete.Portal>
          <autocomplete.PopoverContext>
            <div mix={autocomplete.popover()}>
              {matches.length === 0 && <div>No tags found.</div>}
              <div aria-label="Tags" mix={autocomplete.list()}>
                {matches.map((tag) => (
                  <div key={tag} mix={autocomplete.option({ value: tag })}>
                    {tag}
                  </div>
                ))}
              </div>
            </div>
          </autocomplete.PopoverContext>
        </autocomplete.Portal>
      </autocomplete.Context>
    )
  }
}
```

Filtering is consumer-owned, so async server-side search uses the same `onQueryChange` prop with its abort `signal` to cancel superseded requests automatically:

```tsx
<autocomplete.Context
  announcement={state.status === 'loading' ? 'Searching…' : ''}
  onQueryChange={async (nextQuery, signal) => {
    let query = nextQuery.trim()
    if (query === '') {
      state = { status: 'idle' }
      void handle.update()
      return
    }
    state = { status: 'loading' }
    void handle.update()
    let results = await fetchSuggestions(query, signal)
    if (signal.aborted) return
    state = { status: 'ready', results }
    void handle.update()
  }}
>
  <label for="city-input">City</label>
  <input id="city-input" mix={autocomplete.input()} placeholder="Search cities" />
  <autocomplete.Portal>
    <autocomplete.PopoverContext>
      <div mix={autocomplete.popover()}>
        <div aria-label="Cities" mix={autocomplete.list()}>
          {(state.status === 'ready' ? state.results : []).map((city) => (
            <div key={city.id} mix={autocomplete.option({ value: city.name })}>
              {city.name}
            </div>
          ))}
        </div>
      </div>
    </autocomplete.PopoverContext>
  </autocomplete.Portal>
</autocomplete.Context>
```

Listen for bubbled value or query changes on an ancestor:

```tsx
<div
  mix={[
    autocomplete.onAutocompleteValueChange((event) => {
      console.log(event.value, event.reason)
    }),
    autocomplete.onAutocompleteQueryChange((event) => {
      console.log(event.query)
    }),
  ]}
>
  {/* autocomplete */}
</div>
```

## `@remix-run/ui/autocomplete`

### `autocomplete.Context`

Coordinates the input, popover, listbox, and optional helper controls. Supports both controlled and uncontrolled `value` (`value`, `defaultValue`, `onValueChange`) and `open` (`open`, `defaultOpen`, `onOpenChange`), plus `onQueryChange` for filtering.

Options:

- `onQueryChange`: called with `(query, signal)` when the query changes from typing, clearing, or form reset. Does not fire when an option is selected. The `signal` aborts automatically on the next query change, option selection, or unmount.
- `announcement`: `string`. Spoken politely to screen readers via an always-mounted visually hidden `role="status"` live region owned by `Context`. Derive it from your current state so announcements fire whenever the message changes.
- `inlinePreview`: `boolean` (default `false`). Enables temporary inline input previews on keyboard navigation and sets `aria-autocomplete="both"` (host `aria-autocomplete` can override).
- `autoHighlight`: `boolean | 'always'` (default `false`). Pass `true` to highlight the first enabled option when typing, including when async results arrive later. Pass `'always'` to highlight the first enabled option whenever the popup is open.
- `loopHighlight`: `boolean` (default `true`). Loops `ArrowDown` and `ArrowUp` through the input when reaching either end of the list. Pass `false` to stop at the first and last enabled options.
- `openOnInputClick`: `boolean` (default `false`). Opens the popup when clicking the input.
- `disabled`: disables the input and clear controls.
- `onHighlightChange`: called with `(value, reason)` when the highlighted option changes (`'keyboard' | 'pointer' | 'auto' | 'none'`).
- `ref`: receives an `AutocompleteHandle` with `value`, `isOpen`, `highlightedOptionId`, `listId`, `open()`, and `close()`.

### `autocomplete.input()`

Turns the host `<input>` into the autocomplete combobox input.

- Keeps focus on the input during list navigation and pointer selection.
- Wires `role="combobox"`, `aria-autocomplete`, `aria-expanded`, `aria-controls`, `aria-activedescendant`, and `autocomplete="off"`.

### `autocomplete.PopoverContext`

Wrap the element with `autocomplete.popover()` in `autocomplete.PopoverContext` within the same `autocomplete.Context` instance. Keep this wrapper inside `autocomplete.Portal` when portaled, or omit `Portal` for inline rendering.

### `autocomplete.popover(options?)`

Turns the host into the anchored autocomplete popover surface and sets the `--autocomplete-input-width` CSS variable to the input's width so you can size the popover with `width` or `min-width`. Accepts optional `AnchorOptions` (defaulting to `{ placement: 'bottom-start', preferStablePlacement: true }`). While open, the input also receives `data-popover-side` (`'bottom'` or `'top'`) reflecting the popover's resolved placement.

### `autocomplete.list()`

Turns the host into the popup listbox root, applies the generated list id, and sets `data-empty` when no options are rendered.

### `autocomplete.option(options)`

Registers one suggestion with the listbox layer.

- Accepts `{ value: string, disabled?: boolean }`.
- Prevents pointer selection from blurring the input before the click commits.

### `autocomplete.clear()`

Turns a `<button>` into a clear control that hides when `value === ''`, resets the value with reason `'clear'`, closes the popup, and keeps focus on the input.

### `autocomplete.Portal`

Portals the popup surface into `document.body` (or a custom light-DOM `container`) while coordinating focus navigation. Keep `autocomplete.PopoverContext` inside it.

### `onAutocompleteValueChange(handler)`

Listens for bubbling `AutocompleteValueChangeEvent` (`rmx:autocomplete-value-change`) events with `event.value` and `event.reason` (`'input' | 'option-select' | 'clear'`).

### `onAutocompleteQueryChange(handler)`

Listens for bubbling `AutocompleteQueryChangeEvent` (`rmx:autocomplete-query-change`) events with `event.query` and `event.signal` (the query's abort signal, canceled on the next query change, option selection, or unmount).

## Behavior Notes

- Filtering is consumer-owned. Render whichever options match your local filter or async search results.
- Blur and Escape preserve whatever free-form text the user typed. When `inlinePreview` is enabled, Escape, blur, outside click, and arrowing back to the input restore the user's typed text from any temporary inline preview.
- `ArrowDown` and `ArrowUp` loop through the input (`aria-activedescendant` cleared) so keyboard users can return to their typed text without closing the popup.
- `Enter` selects the highlighted option and prevents form submission. When no option is highlighted, `Enter` closes the popup without preventing default so forms submit normally.
- Keyboard navigation and dismissal are ignored during IME composition.
- If your suggestion list is static and does not filter as the user types, set `aria-autocomplete="none"` (or `"inline"` with `inlinePreview`) on the `<input>`.
- Selecting an option fires `onValueChange` / `onAutocompleteValueChange` with `reason: 'option-select'`, and does not fire `onQueryChange` / `onAutocompleteQueryChange`.

## When To Use Something Else

Use `combobox` when the user must commit one discrete option value (with a separate display label and hidden form value).

Use `select` when you want a button-triggered single-select control without text input.
