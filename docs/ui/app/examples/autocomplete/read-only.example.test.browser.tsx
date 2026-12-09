import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './read-only.example.tsx'
import { input, key, mount } from '../test-helpers.ts'

describe('Autocomplete read-only example', () => {
  it('stays focusable and selectable without opening suggestions', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')

    assert.equal(search.readOnly, true)
    assert.equal(search.value, 'Cache-Control')

    await result.act(() => {
      search.focus()
      search.click()
      key(search, 'ArrowDown')
    })

    assert.equal(document.activeElement, search)
    assert.equal(search.getAttribute('aria-expanded'), 'false')
  })
})
