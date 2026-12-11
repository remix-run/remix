import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './inline.example.tsx'
import { element, enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete inline example', () => {
  it('previews highlighted MIME types in the input and restores typed text on Escape', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'image/')
    })

    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="option"]').length, 5))
    let firstOption = document.body.querySelector('[role="option"]') as HTMLElement | null
    assert.ok(firstOption)
    assert.equal(element(firstOption, 'mark').textContent, 'image/')

    await result.act(() => key(search, 'ArrowDown'))
    assert.equal(search.value, 'image/avif')
    assert.equal(document.body.querySelectorAll('[role="option"]').length, 5)

    await result.act(() => key(search, 'Escape'))
    assert.equal(search.value, 'image/')
    assert.equal(search.getAttribute('aria-expanded'), 'false')
  })
})
