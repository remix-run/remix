import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import ExampleWithControls from './track-cursor.controls.tsx'
import { button, element, input, mount, waitFor } from '../test-helpers.ts'

describe('Tooltip track cursor example', () => {
  it('follows the pointer horizontally by default and switches axis with controls', async (t) => {
    let result = await mount(
      t,
      <div style="padding: 64px 0">
        <ExampleWithControls />
      </div>,
    )
    let trigger = button(result.container, 'Inspect timeline region')
    let popup = element(document.body, '[tabindex="-1"][data-state]')
    let xAxis = input(result.container, 'input[value="x"]')
    let bothAxis = input(result.container, 'input[value="both"]')
    assert.equal(xAxis.checked, true)

    let rect = trigger.getBoundingClientRect()
    await result.act(() =>
      trigger.dispatchEvent(
        new PointerEvent('pointerenter', {
          pointerType: 'mouse',
          clientX: rect.left + 20,
          clientY: rect.top + 20,
        }),
      ),
    )
    await waitFor(() => assert.equal(popup.matches('[data-open]'), true))
    let initialLeft = popup.getBoundingClientRect().left

    await result.act(() =>
      trigger.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerType: 'mouse',
          clientX: rect.right - 20,
          clientY: rect.top + 20,
        }),
      ),
    )
    await waitFor(() => assert.ok(popup.getBoundingClientRect().left > initialLeft + 100))

    await result.act(() =>
      trigger.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' })),
    )
    await waitFor(() => assert.equal(popup.matches('[data-open]'), false))

    await result.act(() => bothAxis.click())
    assert.equal(bothAxis.checked, true)
  })
})
