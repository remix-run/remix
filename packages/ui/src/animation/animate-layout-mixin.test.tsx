import assert, { expect } from '@remix-run/assert'
import { afterEach, beforeEach, describe, it, mock } from '@remix-run/test'
import { createRoot } from '@remix-run/component'
import { animateLayout } from './animate-layout-mixin.ts'

interface MockAnimation {
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions
  currentTime: number | null
  playState: AnimationPlayState
  finished: Promise<Animation>
  pause: () => void
  play: () => void
  commitStyles: () => void
  cancel: () => void
}

type Rect = { left: number; top: number; right: number; bottom: number }

let animateSpy: ReturnType<typeof mock.method>
let rafSpy: ReturnType<typeof mock.method>
let mockAnimations: MockAnimation[] = []
let roots: ReturnType<typeof createRoot>[] = []

function createMockAnimation(
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): MockAnimation {
  let finished = Promise.withResolvers<Animation>()
  return {
    keyframes,
    options,
    currentTime: 0,
    playState: 'running',
    finished: finished.promise,
    pause() {
      this.playState = 'paused'
    },
    play() {
      this.playState = 'running'
    },
    commitStyles() {},
    cancel() {
      this.playState = 'idle'
      finished.resolve({} as Animation)
    },
  }
}

function toDomRect(rect: Rect) {
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
    width: rect.right - rect.left,
    height: rect.bottom - rect.top,
    x: rect.left,
    y: rect.top,
    toJSON() {
      return this
    },
  } as DOMRect
}

function mockBoundingRect(el: Element, rect: Rect) {
  el.getBoundingClientRect = () => toDomRect(rect)
}

function mockBoundingRectSequence(el: Element, rects: Rect[]) {
  let index = 0
  el.getBoundingClientRect = () => {
    let next = rects[Math.min(index, rects.length - 1)]
    index++
    return toDomRect(next)
  }
}

function mountLayoutTarget(
  options?: Parameters<typeof animateLayout>[0],
  initialRect: Rect = { left: 0, top: 0, right: 100, bottom: 100 },
) {
  let container = document.createElement('div')
  let root = createRoot(container)
  roots.push(root)
  let tick = 0

  function render(nextOptions = options) {
    root.render(<div data-tick={String(tick++)} mix={[animateLayout(nextOptions)]} />)
    root.flush()
  }

  render()
  let node = container.querySelector('div')
  assert(node)

  mockBoundingRect(node, initialRect)
  render()
  mockAnimations = []

  return { root, node, render }
}

describe('animateLayout mixin', () => {
  beforeEach(() => {
    mockAnimations = []
    rafSpy = mock.method(globalThis, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
      queueMicrotask(() => callback(performance.now() + 1000))
      return 0
    })
    animateSpy = mock.method(
      Element.prototype,
      'animate',
      (
        keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ) => {
        let animation = createMockAnimation(
          keyframes as Keyframe[],
          options as KeyframeAnimationOptions,
        ) as unknown as Animation
        mockAnimations.push(animation as unknown as MockAnimation)
        return animation
      },
    )
  })

  afterEach(() => {
    for (let root of roots) root.dispose()
    roots = []
    animateSpy.mock.restore!()
    rafSpy.mock.restore!()
    document.body.innerHTML = ''
  })

  it('animates when layout geometry changes', () => {
    let { node, render } = mountLayoutTarget({ duration: 350, easing: 'linear' })

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 40, top: 10, right: 140, bottom: 110 },
    ])
    render()

    expect(mockAnimations).toHaveLength(1)
    let animation = mockAnimations[0]
    expect(animation.options.duration).toBe(350)
    expect(animation.options.easing).toBe('linear')
  })

  it('can animate translation without scale projection', () => {
    let { node, render } = mountLayoutTarget({ size: false })

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 20, top: 30, right: 160, bottom: 170 },
    ])
    render()

    expect(mockAnimations).toHaveLength(1)
    let animation = mockAnimations[0]
    expect(String(animation.keyframes[0].transform)).toContain('translate3d(')
    expect(String(animation.keyframes[0].transform)).not.toContain('scale(')
  })

  it('does not invent translation for size-only changes when size projection is disabled', () => {
    let { node, render } = mountLayoutTarget(
      { size: false },
      { left: 0, top: 0, right: 100, bottom: 40 },
    )

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 40 },
      { left: 0, top: 0, right: 100, bottom: 120 },
    ])
    render()

    expect(mockAnimations).toHaveLength(0)
  })

  it('does not animate when geometry does not change', () => {
    let { node, render } = mountLayoutTarget(undefined, {
      left: 5,
      top: 5,
      right: 105,
      bottom: 105,
    })

    mockBoundingRectSequence(node, [
      { left: 5, top: 5, right: 105, bottom: 105 },
      { left: 5, top: 5, right: 105, bottom: 105 },
    ])
    render()

    expect(mockAnimations).toHaveLength(0)
  })

  it('starts interrupted layout animations from the current visual position', () => {
    let { node, render } = mountLayoutTarget()

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 30, top: 0, right: 130, bottom: 100 },
    ])
    render()
    let firstAnimation = mockAnimations[0]
    expect(firstAnimation.playState).toBe('running')

    mockBoundingRectSequence(node, [
      { left: 45, top: 0, right: 145, bottom: 100 },
      { left: 60, top: 0, right: 160, bottom: 100 },
    ])
    render()

    expect(firstAnimation.playState).toBe('idle')
    expect(mockAnimations).toHaveLength(2)

    let secondAnimation = mockAnimations[1]
    expect(String(secondAnimation.keyframes[0].transform)).toBe('translate3d(-15px, 0px, 0)')
  })

  it('keeps active layout animations when the target geometry does not change', () => {
    let { node, render } = mountLayoutTarget()

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 30, top: 0, right: 130, bottom: 100 },
    ])
    render()
    let active = mockAnimations[0]
    expect(active.playState).toBe('running')

    mockBoundingRectSequence(node, [
      { left: 45, top: 0, right: 145, bottom: 100 },
      { left: 30, top: 0, right: 130, bottom: 100 },
    ])
    render()

    expect(active.playState).toBe('running')
    expect(mockAnimations).toHaveLength(1)
  })

  it('does not reuse completed animation geometry when beforeUpdate is skipped', async () => {
    let { node, render } = mountLayoutTarget()

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 30, top: 0, right: 130, bottom: 100 },
    ])
    render()
    let active = mockAnimations[0]
    active.cancel()
    await active.finished
    mockAnimations = []

    mockBoundingRect(node, { left: 30, top: 0, right: 130, bottom: 100 })
    render(false)

    mockBoundingRect(node, { left: 80, top: 0, right: 180, bottom: 100 })
    render()

    expect(mockAnimations).toHaveLength(0)
  })

  it('cancels active animation on remove', () => {
    let { root, node, render } = mountLayoutTarget()

    mockBoundingRectSequence(node, [
      { left: 0, top: 0, right: 100, bottom: 100 },
      { left: 30, top: 0, right: 130, bottom: 100 },
    ])
    render()
    let active = mockAnimations[0]
    expect(active.playState).toBe('running')

    root.render(null)
    root.flush()

    expect(active.playState).toBe('idle')
  })
})
