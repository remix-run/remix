import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { spring } from './spring.ts'

describe('spring', () => {
  it('exposes WAAPI options, CSS serialization, and an iterator', () => {
    let s = spring()

    expect(s.duration).toBeGreaterThan(0)
    expect(s.duration).toBeLessThan(20000)
    expect(s.easing).toMatch(/^linear\(.*\)$/)
    expect(s.toString()).toBe(`${s.duration}ms ${s.easing}`)
    expect(`transform ${s}`).toBe(`transform ${s.duration}ms ${s.easing}`)
    expect({ ...s }).toEqual({ duration: s.duration, easing: s.easing })

    let first = s.next()
    expect(first.done).toBe(false)
    expect(first.value).toBeCloseTo(0, 1)
  })

  it('defaults to snappy, exposes preset defaults, and supports overrides', () => {
    expect(spring.presets).toHaveProperty('smooth')
    expect(spring.presets).toHaveProperty('snappy')
    expect(spring.presets.bouncy).toEqual({ duration: 400, bounce: 0.3 })

    expect(spring().duration).toBe(spring('snappy').duration)
    expect(spring().easing).toBe(spring('snappy').easing)
    expect(spring('bouncy', { duration: 1000 }).duration).toBeGreaterThan(spring('bouncy').duration)
    expect(spring({ duration: 500 }).duration).toBeGreaterThan(spring({ duration: 100 }).duration)
  })

  describe('physics invariants', () => {
    it('starts near 0 and ends at 1 when iteration completes', () => {
      let s = spring()
      let first = s.next().value
      let last = first
      for (let value of s) {
        last = value
      }
      expect(first).toBeCloseTo(0, 1)
      expect(last).toBe(1)
    })

    it('underdamped (bounce > 0) overshoots target', () => {
      let s = spring({ bounce: 0.5 })
      let maxValue = 0
      for (let value of s) {
        maxValue = Math.max(maxValue, value)
      }
      expect(maxValue).toBeGreaterThan(1)
    })

    it('critically damped (bounce = 0) and overdamped (bounce < 0) never overshoot', () => {
      for (let value of spring({ bounce: 0 })) {
        expect(value).toBeLessThanOrEqual(1.001)
      }
      for (let value of spring({ bounce: -0.5 })) {
        expect(value).toBeLessThanOrEqual(1.001)
      }
    })

    it('higher bounce means longer settling time', () => {
      let low = spring({ duration: 300, bounce: 0.1 })
      let high = spring({ duration: 300, bounce: 0.7 })
      expect(high.duration).toBeGreaterThan(low.duration)
    })

    it('positive velocity causes faster initial movement', () => {
      let noVelocity = spring({ duration: 300, bounce: 0 })
      let withVelocity = spring({ duration: 300, bounce: 0, velocity: 10 })

      // Get position at early time (second frame)
      noVelocity.next()
      withVelocity.next()
      let posNoVel = noVelocity.next().value
      let posWithVel = withVelocity.next().value

      expect(posWithVel).toBeGreaterThan(posNoVel)
    })
  })

  it('formats single, multiple, and custom spring.transition declarations', () => {
    expect(spring.transition('transform', 'bouncy')).toBe(`transform ${spring('bouncy')}`)
    expect(spring.transition(['transform', 'opacity'], 'snappy')).toBe(
      `transform ${spring('snappy')}, opacity ${spring('snappy')}`,
    )
    expect(spring.transition('width', { duration: 500, bounce: 0.2 })).toBe(
      `width ${spring({ duration: 500, bounce: 0.2 })}`,
    )
  })
})
