import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './trigger.example.tsx'
import { element, input, mount, waitFor } from '../test-helpers.ts'

describe('Autocomplete trigger example', () => {
  it('toggles suggestions from the trigger button while keeping focus on the input', async (t) => {
    let result = await mount(t, <Example />)
    let search = input(document.body, '[role="combobox"]')
    let trigger = element(document.body, 'button[aria-label="Toggle header suggestions"]')

    await result.act(() => trigger.click())
    await waitFor(() => assert.equal(search.getAttribute('aria-expanded'), 'true'))
    assert.equal(trigger.getAttribute('aria-expanded'), 'true')
    assert.equal(document.activeElement, search)
    assert.equal(document.body.querySelectorAll('[role="option"]').length, 16)

    await result.act(() => trigger.click())
    await waitFor(() => assert.equal(search.getAttribute('aria-expanded'), 'false'))
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  })
})
