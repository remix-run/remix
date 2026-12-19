import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './iterator.example.tsx'
import { button, element, mount } from '../../test-helpers.ts'

describe('Spring iterator example', () => {
  it('slides between highlights with intermediate positions and bounded navigation', async (t) => {
    let timers = t.useFakeTimers()
    let pending = new Map<number, FrameRequestCallback>()
    let id = 0
    t.mock.method(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
      pending.set(++id, callback)
      return id
    })
    t.mock.method(window, 'cancelAnimationFrame', (id: number) => pending.delete(id))
    let result = await mount(t, <Example />)
    let previous = button(result.container, 'Previous slide')
    let next = button(result.container, 'Next slide')
    let track = element(result.container, '[inert]').parentElement
    assert.ok(track)
    assert.equal(previous.disabled, true)
    assert.ok(track.clientWidth > 0)
    assert.ok(Math.abs(track.children[0].getBoundingClientRect().width - track.clientWidth) < 1)
    let x = () => new DOMMatrixReadOnly(getComputedStyle(track).transform).m41

    async function frame() {
      assert.ok(pending.size > 0, 'The animation must request its next frame')
      // Let the component scheduler reset its per-task update count between frames.
      timers.advance(1000 / 60)
      let callbacks = [...pending.values()]
      pending.clear()
      await result.act(() => {
        for (let callback of callbacks) callback(performance.now())
      })
    }

    async function finish() {
      for (let count = 0; pending.size > 0; count++) {
        assert.ok(count < 1000, 'The animation must finish within 1000 frames')
        await frame()
      }
    }

    await result.act(() => next.click())
    assert.equal(x(), 0)
    await frame()
    await frame()
    assert.ok(
      x() < 0 && x() > -track.clientWidth,
      `intermediate x=${x()} width=${track.clientWidth} style=${track.style.transform}`,
    )
    await finish()
    assert.ok(
      Math.abs(x() + track.clientWidth) < 1,
      `destination x=${x()} width=${track.clientWidth} style=${track.style.transform}`,
    )
    assert.equal(previous.disabled, false)
    assert.equal(track.children[1].getAttribute('aria-hidden'), 'false')
    await result.act(() => next.click())
    await finish()
    assert.ok(
      Math.abs(x() + track.clientWidth * 2) < 1,
      `second destination x=${x()} width=${track.clientWidth}`,
    )
    assert.equal(next.disabled, true)
    await result.act(() => previous.click())
    await finish()
    assert.ok(
      Math.abs(x() + track.clientWidth) < 1,
      `destination x=${x()} width=${track.clientWidth} style=${track.style.transform}`,
    )
    assert.equal(next.disabled, false)
  })
})
