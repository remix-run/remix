import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './auto-highlight.example.tsx'
import { enterText, input, key, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete auto-highlight example', () => {
  it('highlights the first matching header as you type and commits it on Enter', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    await result.act(() => {
      search.focus()
      enterText(search, 'cache')
    })

    await waitFor(() => assert.equal(document.body.querySelectorAll('[role="option"]').length, 1))
    let option = document.body.querySelector('[role="option"]') as HTMLElement | null
    assert.ok(option)
    assert.equal(search.getAttribute('aria-activedescendant'), option.id)

    await result.act(() => key(search, 'Enter'))
    assert.equal(search.value, 'Cache-Control')
    assert.equal(search.getAttribute('aria-expanded'), 'false')
  })
})
