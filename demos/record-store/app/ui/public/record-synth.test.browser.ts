import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { composeTrack, hashTrackSeed, playTrack } from './record-synth.ts'

async function renderSamples(seed: number, genre: string, duration = 2) {
  let sampleRate = 22050
  let composition = composeTrack(seed, genre, { duration })
  let context = new OfflineAudioContext(1, Math.ceil(sampleRate * duration), sampleRate)
  let handle = playTrack(context, composition, context.destination)
  let buffer = await context.startRendering()
  await handle.ended
  return buffer.getChannelData(0)
}

function measurePeak(samples: Float32Array): number {
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    let abs = Math.abs(samples[i]!)
    if (abs > peak) peak = abs
  }
  return peak
}

describe('record synth audio rendering', () => {
  it('renders non-silent audio without clipping', async () => {
    let seed = hashTrackSeed('overpass-stereo', 'A', 1)
    let grungeSamples = await renderSamples(seed, 'grunge', 2)
    let grungePeak = measurePeak(grungeSamples)

    assert.ok(grungePeak > 0.05, `Expected non-silent output, got peak ${grungePeak}`)
    assert.ok(grungePeak < 1.0, `Expected no clipping (< 1.0), got peak ${grungePeak}`)

    let skaSamples = await renderSamples(seed, 'ska', 2)
    let skaPeak = measurePeak(skaSamples)

    assert.ok(skaPeak > 0.05, `Expected non-silent ska output, got peak ${skaPeak}`)
    assert.ok(skaPeak < 1.0, `Expected no ska clipping (< 1.0), got peak ${skaPeak}`)
  })

  it('renders identical samples for the same seed', async () => {
    let seed = hashTrackSeed('overpass-stereo', 'A', 2)
    let otherSeed = hashTrackSeed('overpass-stereo', 'A', 3)
    let first = await renderSamples(seed, 'r-and-b', 1.5)
    let second = await renderSamples(seed, 'r-and-b', 1.5)
    let other = await renderSamples(otherSeed, 'r-and-b', 1.5)

    assert.equal(first.length, second.length)
    let maxSameDiff = 0
    let maxOtherDiff = 0
    for (let i = 0; i < first.length; i++) {
      let sameDiff = Math.abs(first[i]! - second[i]!)
      if (sameDiff > maxSameDiff) maxSameDiff = sameDiff
      let otherDiff = Math.abs(first[i]! - other[i]!)
      if (otherDiff > maxOtherDiff) maxOtherDiff = otherDiff
    }

    // Blink sums parallel AudioNode inputs in pointer-hash order, which can vary float32 by ~1e-7.
    assert.ok(maxSameDiff < 1e-5, `Expected identical samples, got max diff ${maxSameDiff}`)
    assert.ok(
      maxOtherDiff > 0.05,
      `Expected different seed to differ, got max diff ${maxOtherDiff}`,
    )
  })

  it('settles ended once on stop() and schedules nothing on later ticks', async (t) => {
    let timers = t.useFakeTimers()
    let context = new AudioContext()
    t.after(async () => {
      if (context.state !== 'closed') await context.close()
    })

    let composition = composeTrack(hashTrackSeed('overpass-stereo', 'A', 1), 'rock')
    let handle = playTrack(context, composition, context.destination)

    let settled = 0
    let done = handle.ended.then(() => {
      settled++
    })

    let oscCallsAfterStop = 0
    let bufferCallsAfterStop = 0
    let origOsc = context.createOscillator.bind(context)
    let origBuffer = context.createBufferSource.bind(context)
    context.createOscillator = () => {
      oscCallsAfterStop++
      return origOsc()
    }
    context.createBufferSource = () => {
      bufferCallsAfterStop++
      return origBuffer()
    }

    handle.stop()
    handle.stop()
    await done
    assert.equal(settled, 1)

    await timers.advanceAsync(2000)
    assert.equal(oscCallsAfterStop, 0)
    assert.equal(bufferCallsAfterStop, 0)
    assert.equal(settled, 1)
  })

  it('settles ended when stopped while the AudioContext is suspended', async (t) => {
    let context = new AudioContext()
    t.after(async () => {
      if (context.state !== 'closed') await context.close()
    })
    await context.suspend()
    assert.equal(context.state, 'suspended')

    let composition = composeTrack(hashTrackSeed('overpass-stereo', 'A', 2), 'r-and-b')
    let handle = playTrack(context, composition, context.destination)
    handle.stop()
    await handle.ended
  })

  it('settles ended when the AudioContext is closed', async () => {
    let context = new AudioContext()
    let composition = composeTrack(hashTrackSeed('overpass-stereo', 'A', 3), 'ska')
    let handle = playTrack(context, composition, context.destination)

    await context.close()
    assert.equal(context.state, 'closed')
    await handle.ended
  })
})
