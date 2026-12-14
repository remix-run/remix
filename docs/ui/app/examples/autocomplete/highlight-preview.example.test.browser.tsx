import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './highlight-preview.example.tsx'
import { element, enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete highlight preview example', () => {
  it('previews highlighted colors in the swatch and reverts on Escape', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')
    let swatch = element(document.body, '[data-preview-color]')

    assert.equal(swatch.getAttribute('data-preview-color'), 'cornflowerblue')

    await result.act(() => {
      search.focus()
      enterText(search, 'blue')
    })

    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="option"]').length, 3))

    await result.act(() => key(search, 'ArrowDown'))
    assert.equal(search.value, 'cornflowerblue')
    assert.equal(swatch.getAttribute('data-preview-color'), 'cornflowerblue')

    await result.act(() => key(search, 'ArrowDown'))
    assert.equal(search.value, 'dodgerblue')
    assert.equal(swatch.getAttribute('data-preview-color'), 'dodgerblue')

    // Pointer hover clears keyboard preview so swatch stays in sync with input text
    let options = document.body.querySelectorAll('[role="option"]')
    await result.act(() =>
      options[2].dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }),
      ),
    )
    assert.equal(search.value, 'blue')
    assert.equal(swatch.getAttribute('data-preview-color'), 'blue')

    await result.act(() => key(search, 'Escape'))
    assert.equal(search.value, 'blue')
    assert.equal(swatch.getAttribute('data-preview-color'), 'blue')

    // Valid CSS color renders in the swatch; typing an invalid suffix clears it
    await result.act(() => enterText(search, 'gold'))
    assert.equal(swatch.style.backgroundColor, 'gold')
    await result.act(() => enterText(search, 'golddd'))
    assert.equal(swatch.style.backgroundColor, '')
  })
})
