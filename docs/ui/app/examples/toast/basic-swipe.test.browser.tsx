import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import type { TestContext } from 'remix/test'
import { pointer, position } from '../animation/drag/drag-test-helpers.ts'
import Example, { toastManager, ToastRegion } from './basic.example.tsx'
import { button, element, finishAnimations, mount, waitFor } from '../test-helpers.ts'

async function showToast(t: TestContext) {
  toastManager.closeAll()
  let result = await mount(
    t,
    <>
      <Example />
      <ToastRegion />
    </>,
  )
  t.after(() => toastManager.closeAll())
  await result.act(() => button(result.container, 'Show toast').click())
  let card = element(result.container, 'article')
  await finishAnimations(card)
  return { result, card }
}

describe('Toast swipe intent', () => {
  it('returns after a meaningful reversal even while beyond the dismissal distance', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 220, 100)
    await result.act(() => pointer(card, 'pointerup', 220, 100))
    assert.equal(toastManager.items.length, 1)
    await waitFor(() => assert.equal(position(card).x, 0))
    assert.equal(card.inert, false)
  })

  it('dismisses after renewed forward movement without returning to the earlier peak', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    pointer(card, 'pointermove', 200, 100)
    await result.act(() => pointer(card, 'pointerup', 200, 100))
    assert.equal(toastManager.items.length, 0)
    assert.equal(card.inert, true)
    await waitFor(() => assert.equal(card.isConnected, false))
  })

  it('requires meaningful renewed movement and resets intent for the next gesture', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    pointer(card, 'pointermove', 170, 100)
    await result.act(() => pointer(card, 'pointerup', 170, 100))
    assert.equal(toastManager.items.length, 1)
    await waitFor(() => assert.equal(position(card).x, 0))
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 180, 100)
    await result.act(() => pointer(card, 'pointerup', 180, 100))
    assert.equal(toastManager.items.length, 0)
  })

  it('tolerates small reverse jitter when releasing a forward swipe', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 180, 100)
    pointer(card, 'pointermove', 176, 100)
    await result.act(() => pointer(card, 'pointerup', 176, 100))
    assert.equal(toastManager.items.length, 0)
  })

  it('reevaluates intent after multiple reversals within one gesture', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    pointer(card, 'pointermove', 200, 100)
    pointer(card, 'pointermove', 180, 100)
    pointer(card, 'pointermove', 190, 100)
    await result.act(() => pointer(card, 'pointerup', 190, 100))
    assert.equal(toastManager.items.length, 1)
    await waitFor(() => assert.equal(position(card).x, 0))
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    pointer(card, 'pointermove', 200, 100)
    pointer(card, 'pointermove', 180, 100)
    pointer(card, 'pointermove', 230, 100)
    await result.act(() => pointer(card, 'pointerup', 228, 100))
    assert.equal(toastManager.items.length, 0)
  })

  it('includes the final release sample when deciding whether intent has changed', async (t) => {
    let { result, card } = await showToast(t)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 200, 100)
    await result.act(() => pointer(card, 'pointerup', 180, 100))
    assert.equal(toastManager.items.length, 1)
    await waitFor(() => assert.equal(position(card).x, 0))
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    await result.act(() => pointer(card, 'pointerup', 200, 100))
    assert.equal(toastManager.items.length, 0)
  })

  it('keeps intent independent for separate toasts and ignores cancelled gestures', async (t) => {
    let { result, card } = await showToast(t)
    await result.act(() => toastManager.add({ title: 'Another toast title' }))
    let other = element(result.container, 'article[data-toast-index="0"]')
    await finishAnimations(other)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 260, 100)
    pointer(card, 'pointermove', 140, 100)
    await result.act(() => pointer(card, 'pointercancel', 0, 0))
    assert.equal(toastManager.items.length, 2)
    await waitFor(() => assert.equal(position(card).x, 0))
    pointer(other, 'pointerdown', 100, 100)
    pointer(other, 'pointermove', 180, 100)
    await result.act(() => pointer(other, 'pointerup', 180, 100))
    assert.equal(toastManager.items.length, 1)
    assert.equal(toastManager.items[0].title, 'Toast 1 created')
    assert.equal(card.inert, false)
  })

  it('hands a swipe during entrance to the exit without jumping back to the stack', async (t) => {
    toastManager.closeAll()
    let result = await mount(t, <ToastRegion />)
    t.after(() => toastManager.closeAll())
    await result.act(() => toastManager.add({ title: 'Entering toast' }))
    let card = element(result.container, 'article')
    let entrance = card
      .getAnimations()
      .find(
        (animation) =>
          animation.effect instanceof KeyframeEffect &&
          animation.effect.getKeyframes().some((keyframe) => keyframe.translate !== undefined),
      )
    assert.ok(entrance)
    entrance.pause()
    entrance.currentTime = 40
    let enteringY = position(card).y
    assert.ok(enteringY > 0)
    pointer(card, 'pointerdown', 100, 100)
    pointer(card, 'pointermove', 180, 100)
    assert.equal(position(card).x, 80)
    assert.ok(Math.abs(position(card).y - enteringY) < 1)
    let swiped = card.getBoundingClientRect()
    await result.act(() => pointer(card, 'pointerup', 180, 100))
    for (let animation of card.getAnimations()) {
      animation.pause()
      animation.currentTime = 0
    }
    assert.equal(toastManager.items.length, 0)
    assert.ok(Math.abs(card.getBoundingClientRect().left - swiped.left) < 1)
    assert.ok(Math.abs(card.getBoundingClientRect().top - swiped.top) < 1)
    for (let animation of card.getAnimations()) animation.finish()
    await waitFor(() => assert.equal(card.isConnected, false))
  })

  it('keeps native dismissal available and makes the retained exit inert', async (t) => {
    toastManager.closeAll()
    let result = await mount(
      t,
      <>
        <Example />
        <ToastRegion />
      </>,
    )
    t.after(() => toastManager.closeAll())
    await result.act(() => button(result.container, 'Show toast').click())
    let card = element(result.container, 'article')
    let dismiss = button(card, 'Dismiss notification')
    dismiss.focus()
    await result.act(() => dismiss.click())
    assert.equal(toastManager.items.length, 0)
    assert.equal(card.inert, true)
    assert.equal(card.getAttribute('aria-hidden'), 'true')
    assert.equal(card.contains(document.activeElement), false)
    await waitFor(() => assert.equal(card.isConnected, false))
  })
})
