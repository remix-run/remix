import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import ExampleWithControls from './disabled.controls.tsx'
import { button, element, input, mount, waitFor } from '../test-helpers.ts'

describe('Tooltip disabled example', () => {
  it('prevents opening while disabled and opens once re-enabled', async (t) => {
    let result = await mount(
      t,
      <div style="padding: 48px 0">
        <ExampleWithControls />
      </div>,
    )
    let disabled = input(result.container, 'input[value="disabled"]')
    let enabled = input(result.container, 'input[value="enabled"]')
    let trigger = button(result.container, 'Copy link')
    let popup = element(document.body, '[tabindex="-1"][data-state]')

    assert.equal(disabled.checked, true)
    await result.act(() => trigger.focus())
    assert.equal(popup.matches('[data-open]'), false)
    assert.equal(popup.getAttribute('data-state'), 'closed')

    await result.act(() => {
      enabled.focus()
      enabled.click()
    })
    assert.equal(enabled.checked, true)
    assert.equal(disabled.checked, false)
    await result.act(() => trigger.focus())
    await waitFor(() => assert.equal(popup.matches('[data-open]'), true))
    assert.equal(popup.textContent?.trim(), 'Copy link')
  })
})
