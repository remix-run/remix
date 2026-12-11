import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './basic.example.tsx'
import { element, enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete basic example', () => {
  it('filters headers, highlights matches, keeps custom text, and clears via the clear button', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')
    let clear = element(document.body, 'button[aria-label="Clear header"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'Control')
    })

    await waitFor(() => assert.equal(search.getAttribute('aria-expanded'), 'true'))
    let options = document.body.querySelectorAll('[role="option"]')
    assert.equal(options.length, 2)
    assert.equal(options[0].textContent, 'Access-Control-Allow-Origin')
    assert.equal(element(options[0] as HTMLElement, 'mark').textContent, 'Control')

    // Unmatched free-form header shows the empty state and persists after Escape
    await result.act(() => enterText(search, 'X-Request-Id'))
    await waitFor(() =>
      assert.equal(
        element(document.body, '[role="status"]').textContent,
        'No standard headers match.',
      ),
    )
    await result.act(() => key(search, 'Escape'))
    assert.equal(search.value, 'X-Request-Id')
    assert.equal(search.getAttribute('aria-expanded'), 'false')

    // Clear button resets the value
    await result.act(() => clear.click())
    assert.equal(search.value, '')
  })
})
