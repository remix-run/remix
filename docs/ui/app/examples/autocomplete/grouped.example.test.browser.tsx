import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './grouped.example.tsx'
import { enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete grouped example', () => {
  it('omits empty groups when filtering and navigates across group boundaries', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'Encoding')
    })

    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="group"]').length, 2))
    let groups = Array.from(document.body.querySelectorAll<HTMLElement>('[role="group"]'))
    let labels = groups.map((group) => {
      let id = group.getAttribute('aria-labelledby')
      return id ? document.getElementById(id)?.textContent : null
    })
    assert.deepEqual(labels, ['Request', 'Content'])

    // ArrowDown moves from Request's option to Content's option without focusing headings
    await result.act(() => key(search, 'ArrowDown'))
    await result.act(() => key(search, 'ArrowDown'))
    await result.act(() => key(search, 'Enter'))

    assert.equal(search.value, 'Content-Encoding')
    assert.equal(search.getAttribute('aria-expanded'), 'false')
  })
})
