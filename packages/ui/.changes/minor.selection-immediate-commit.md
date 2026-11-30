BREAKING CHANGE: `select`, `combobox` and `listbox` now commit a selection immediately. The `select` trigger label, the `combobox` input text, the hidden input value, and `SelectChangeEvent` / `ComboboxChangeEvent` update as soon as an option is selected, and the popup then closes with its exit transition, so there is no longer a delay before the selected value appears. The popup also starts closing immediately instead of holding open for a selection flash, so the `data-select-flash`, `data-combobox-flash` and `data-listbox-flash` option attributes are no longer set; style the selected option with `aria-selected` instead.

`listbox.Context` no longer accepts `flashSelection`, `selectionFlashAttribute` or `onSelectSettled`, and `select.Context` no longer accepts `labelSwapDelayMs`. `onSelect` is the only selection callback and runs synchronously, so move any work from `onSelectSettled` into it. `ListboxRef.select()` and `ListboxRef.selectActive()` now return `void` instead of a promise.

```diff
-<select.Context defaultLabel="Select a type" labelSwapDelayMs={100} name="issueType">
+<select.Context defaultLabel="Select a type" name="issueType">
```

```diff
 <listbox.Context
   value={value}
   activeValue={activeValue}
-  flashSelection
-  onSelect={onSelect}
-  onSelectSettled={(value, option) => saveSelection(value, option?.label)}
+  onSelect={(value, option) => {
+    onSelect(value, option)
+    saveSelection(value, option?.label)
+  }}
   onHighlight={onHighlight}
 >
```

`onSelect` receives the new selection before your component renders the updated value. Use its `value` and `option` arguments for selection-dependent work, as above. If your old `onSelectSettled` callback read rendered DOM or form fields, wait for your component's update before reading them:

```diff
 <listbox.Context
   value={value}
   activeValue={activeValue}
-  onSelect={(nextValue) => {
+  onSelect={async (nextValue) => {
     value = nextValue
-    handle.update()
+    await handle.update()
+    saveForm(new FormData(form))
   }}
-  onSelectSettled={() => saveForm(new FormData(form))}
   onHighlight={onHighlight}
 >
```

`listbox` does not wait for async callbacks or ignore highlight and selection requests after a selection. If selecting closes your custom popup, mark it as closing before any awaited work and ignore further selection and highlight requests until it reopens.

`combobox` selects the input text as soon as an option is selected, rather than after the popup closes.

Replace flash selectors for `select`, `combobox` and `listbox` options with the selected-state attribute:

```diff
 css({
-  '&[data-select-flash]': { background: 'var(--selected-background)' },
+  '&[aria-selected="true"]': { background: 'var(--selected-background)' },
 })
```
