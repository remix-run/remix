import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './disabled-trigger.example.tsx'
import { button, element, key, mount, waitFor } from '../test-helpers.ts'

describe('Tooltip disabled trigger example', () => {
  it('stays focusable and reveals the tooltip while the button is disabled', async (t) => {
    let result = await mount(
      t,
      <div style="padding: 48px 0">
        <Example />
      </div>,
    )
    let publish = button(result.container, 'Publish')
    let popup = element(document.body, '[tabindex="-1"][data-state]')

    assert.equal(publish.hasAttribute('disabled'), false)
    assert.equal(publish.getAttribute('aria-disabled'), 'true')
    assert.equal(publish.hasAttribute('data-disabled'), true)

    await result.act(() => publish.focus())
    await waitFor(() => assert.equal(popup.matches('[data-open]'), true))
    assert.equal(popup.textContent?.trim(), 'Add a title before publishing')

    await result.act(() => key(publish, 'Escape'))
    await waitFor(() => assert.equal(popup.matches('[data-open]'), false))
    assert.equal(document.activeElement, publish)
  })
})
