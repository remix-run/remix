import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'
import Example from './feedback.example.tsx'
import { button, mount } from '../test-helpers.ts'

function pointer(target: HTMLElement, type: 'pointerdown' | 'pointerup' | 'pointerleave') {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: type !== 'pointerleave',
      cancelable: true,
      button: 0,
      isPrimary: true,
      pointerType: 'mouse',
      pointerId: 1,
    }),
  )
}

describe('Press drum pad example', () => {
  it('plays on press and clears the pad on release without playing twice', async (t) => {
    let sounds = t.mock.method(AudioContext.prototype, 'createOscillator')
    let result = await mount(t, <Example />)
    let pad = button(result.container, 'Kick')
    assert.equal(sounds.mock.calls.length, 0)

    await result.act(() => pointer(pad, 'pointerdown'))
    assert.equal(sounds.mock.calls.length, 1)
    assert.equal(pad.hasAttribute('data-pressed'), true)
    assert.ok(sounds.mock.calls[0].result instanceof OscillatorNode)
    await result.act(() => {
      pointer(pad, 'pointerup')
      pad.click()
    })
    assert.equal(pad.hasAttribute('data-pressed'), false)
    assert.equal(sounds.mock.calls.length, 1)

    await result.act(() => pad.click())
    assert.equal(sounds.mock.calls.length, 2)
  })

  it('clears a cancelled press and supports keyboard presses without auto-repeat', async (t) => {
    let sounds = t.mock.method(AudioContext.prototype, 'createOscillator')
    let result = await mount(t, <Example />)
    let pad = button(result.container, 'Kick')
    await result.act(() => pointer(pad, 'pointerdown'))
    assert.equal(pad.hasAttribute('data-pressed'), true)
    await result.act(() => pointer(pad, 'pointerleave'))
    assert.equal(pad.hasAttribute('data-pressed'), false)
    await result.act(() => pointer(pad, 'pointerup'))

    await result.act(() =>
      pad.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    )
    assert.equal(pad.hasAttribute('data-pressed'), true)
    await result.act(() => pad.click())
    assert.equal(sounds.mock.calls.length, 2)
    let repeat = new KeyboardEvent('keydown', {
      key: 'Enter',
      repeat: true,
      bubbles: true,
      cancelable: true,
    })
    await result.act(() => pad.dispatchEvent(repeat))
    assert.equal(repeat.defaultPrevented, true)
    assert.equal(sounds.mock.calls.length, 2)
    await result.act(() =>
      pad.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    )
    assert.equal(pad.hasAttribute('data-pressed'), false)
  })

  it('plays snare and hi-hat independently without duplicate release sounds', async (t) => {
    let kicks = t.mock.method(AudioContext.prototype, 'createOscillator')
    let snares = t.mock.method(AudioContext.prototype, 'createBufferSource')
    let samples = t.mock.method(AudioContext.prototype, 'createBuffer')
    let result = await mount(t, <Example />)
    let kick = button(result.container, 'Kick')
    let snare = button(result.container, 'Snare')
    let hiHat = button(result.container, 'Hi-hat')
    assert.equal(samples.mock.calls.length, 1)

    await result.act(() => pointer(snare, 'pointerdown'))
    assert.equal(snare.hasAttribute('data-pressed'), true)
    assert.equal(kick.hasAttribute('data-pressed'), false)
    assert.equal(kicks.mock.calls.length, 0)
    assert.equal(snares.mock.calls.length, 1)
    let source = snares.mock.calls[0].result
    assert.ok(source instanceof AudioBufferSourceNode)
    assert.ok(source.buffer instanceof AudioBuffer)
    assert.ok(source.buffer.getChannelData(0).some((sample) => sample !== 0))

    await result.act(() => {
      pointer(snare, 'pointerup')
      snare.click()
    })
    assert.equal(snare.hasAttribute('data-pressed'), false)
    assert.equal(snares.mock.calls.length, 1)
    await result.act(() => pointer(hiHat, 'pointerdown'))
    assert.equal(hiHat.hasAttribute('data-pressed'), true)
    assert.equal(snare.hasAttribute('data-pressed'), false)
    assert.equal(kick.hasAttribute('data-pressed'), false)
    assert.equal(snares.mock.calls.length, 2)
    assert.equal(snares.mock.calls[1].result?.buffer, source.buffer)
    await result.act(() => {
      pointer(hiHat, 'pointerup')
      hiHat.click()
    })
    assert.equal(hiHat.hasAttribute('data-pressed'), false)
    assert.equal(snares.mock.calls.length, 2)
    await result.act(() => kick.click())
    assert.equal(kicks.mock.calls.length, 1)
    assert.equal(snares.mock.calls.length, 2)
    assert.equal(samples.mock.calls.length, 1)
    assert.equal(kicks.mock.calls[0].result?.context, source.context)
  })
})
