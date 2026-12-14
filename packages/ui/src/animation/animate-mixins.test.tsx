import assert, { expect } from '@remix-run/assert'
import { describe, it, mock } from '@remix-run/test'
import type { TestContext } from '@remix-run/test'
import { createMixin, createRoot } from '@remix-run/component'
import type { Handle } from '@remix-run/component'
import { animateLayout } from './animate-layout-mixin.ts'
import { spring } from './spring.ts'
import { animateEntrance, animateExit } from './animate-mixins.ts'

describe('animate entrance/exit mixins', () => {
  it('passes zero-duration entrance properties to WAAPI', (t) => {
    let animations: Animation[] = []
    let animate = HTMLElement.prototype.animate
    let spy = mock.method(
      HTMLElement.prototype,
      'animate',
      function (
        this: HTMLElement,
        frames: Keyframe[] | PropertyIndexedKeyframes | null,
        options?: number | KeyframeAnimationOptions,
      ) {
        let animation = animate.call(this, frames, options)
        animations.push(animation)
        return animation
      },
    )
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
      spy.mock.restore?.()
    })
    root.render(<div mix={animateEntrance({ opacity: 0, duration: 0 })} />)
    root.flush()
    expect(animations.length).toBe(1)
    let effect = animations[0].effect
    assert(effect instanceof KeyframeEffect)
    expect(effect.getTiming().duration).toBe(0)
    expect(effect.getKeyframes()[0].opacity).toBe('0')
  })

  it('inherits shared entrance timing and compositing for a property duration override', (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        style={{ opacity: 0.4 }}
        mix={animateEntrance({
          opacity: 0.2,
          duration: 1000,
          easing: 'ease-in',
          delay: 100,
          composite: 'add',
          transition: {
            opacity: { duration: 500, easing: undefined, delay: undefined },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    let animations = node.getAnimations()
    expect(animations.length).toBe(1)
    let animation = animations[0]
    animation.pause()
    animation.currentTime = 0
    let effect = animation.effect
    assert(effect instanceof KeyframeEffect)
    expect(effect.getTiming().duration).toBe(500)
    expect(effect.getTiming().easing).toBe('ease-in')
    expect(effect.getTiming().delay).toBe(100)
    expect(effect.getTiming().fill).toBe('backwards')
    expect(effect.composite).toBe('add')
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.6)
  })

  it('preserves flat exit timing and accumulating compositing', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        key="item"
        style={{ opacity: 0.4 }}
        mix={animateExit({
          opacity: 0.2,
          duration: 1000,
          easing: 'ease-out',
          delay: 100,
          composite: 'accumulate',
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    root.render(null)
    root.flush()
    await Promise.resolve()
    let animations = node.getAnimations()
    expect(animations.length).toBe(1)
    let animation = animations[0]
    animation.pause()
    animation.currentTime = 1100
    let effect = animation.effect
    assert(effect instanceof KeyframeEffect)
    expect(effect.getTiming().duration).toBe(1000)
    expect(effect.getTiming().easing).toBe('ease-out')
    expect(effect.getTiming().delay).toBe(100)
    expect(effect.getTiming().fill).toBe('forwards')
    expect(effect.composite).toBe('accumulate')
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.6)
  })

  it('reclaims persisted nodes by type/key and reuses the same DOM element', () => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)

    root.render(
      <div
        key="item"
        id="reclaim-target"
        mix={[
          animateExit({
            opacity: 0,
            duration: 150,
          }),
        ]}
      />,
    )
    root.flush()

    let first = container.querySelector('#reclaim-target')
    assert(first)

    root.render(null)
    root.flush()
    expect(container.querySelector('#reclaim-target')).toBe(first)

    root.render(
      <div
        key="item"
        id="reclaim-target"
        mix={[
          animateExit({
            opacity: 0,
            duration: 150,
          }),
        ]}
      />,
    )
    root.flush()

    let second = container.querySelector('#reclaim-target')
    expect(second).toBe(first)
  })

  it('retargets reclaim from visible exit opacity to natural styles', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    function show() {
      root.render(
        <div key="item" style={{ opacity: 1 }} mix={animateExit({ opacity: 0, duration: 1000 })} />,
      )
      root.flush()
    }
    show()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    let exit = node.getAnimations()[0]
    exit.pause()
    exit.currentTime = 400
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.6)
    show()
    expect(container.firstElementChild).toBe(node)
    let reclaim = node.getAnimations()[0]
    reclaim.pause()
    reclaim.currentTime = 0
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.6)
    reclaim.currentTime = 500
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.8)
    reclaim.finish()
    await reclaim.finished
    expect(getComputedStyle(node).opacity).toBe('1')
  })

  it('does not reverse on initial insert when entrance and exit mixins are both present', () => {
    let reverse = mock.fn()
    let animateSpy = mock.method(
      HTMLElement.prototype,
      'animate',
      () =>
        ({
          playState: 'running',
          reverse,
          finished: new Promise(() => {}),
        }) as unknown as Animation,
    )

    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    root.render(
      <div
        key="both"
        id="both-mixins-target"
        mix={[
          animateEntrance({
            opacity: 0,
            duration: 150,
          }),
          animateExit({
            opacity: 0,
            duration: 150,
          }),
        ]}
      />,
    )
    root.flush()

    expect(animateSpy).toHaveBeenCalledTimes(1)
    expect(reverse).toHaveBeenCalledTimes(0)
    animateSpy.mock.restore!()
  })

  it('keeps persist behavior after reclaim interruption completes', async () => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    let mix = [
      animateEntrance({
        opacity: 0,
        duration: 40,
      }),
      animateExit({
        opacity: 0,
        duration: 40,
      }),
    ]

    root.render(<div key="item" id="persist-after-interrupt" mix={mix} />)
    root.flush()

    root.render(null)
    root.flush()
    expect(container.querySelector('#persist-after-interrupt')).not.toBe(null)

    root.render(<div key="item" id="persist-after-interrupt" mix={mix} />)
    root.flush()
    let node = container.firstElementChild
    assert(node)
    let returning = node.getAnimations()[0]
    assert(returning)
    returning.finish()
    await returning.finished

    root.render(null)
    root.flush()
    expect(container.querySelector('#persist-after-interrupt')).not.toBe(null)
  })

  it('skips first entrance when initial is false, but animates on reclaimed add', async () => {
    let animated = Promise.withResolvers<void>()
    let animateSpy = mock.method(HTMLElement.prototype, 'animate', () => {
      animated.resolve()
      return {
        playState: 'running',
        reverse: mock.fn(),
        commitStyles: mock.fn(),
        cancel: mock.fn(),
        finished: new Promise(() => {}),
      } as unknown as Animation
    })

    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    let mix = [
      animateEntrance({
        initial: false,
        opacity: 0,
        duration: 100,
      }),
      animateExit({
        opacity: 0,
        duration: 100,
      }),
    ]

    root.render(<div key="initial-false" id="initial-false-target" mix={mix} />)
    root.flush()
    expect(animateSpy).toHaveBeenCalledTimes(0)

    root.render(null)
    root.flush()
    // Exit teardowns registered with `persistNode()` start in a later microtask.
    await animated.promise
    expect(animateSpy).toHaveBeenCalledTimes(1)

    root.render(<div key="initial-false" id="initial-false-target" mix={mix} />)
    root.flush()
    expect(animateSpy).toHaveBeenCalledTimes(2)

    animateSpy.mock.restore!()
  })
  it('uses independent property transitions and waits for the longest exit', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        key="item"
        style={{ opacity: 1, translate: '0px', position: 'relative', zIndex: 2 }}
        mix={animateExit({
          opacity: 0,
          translate: '32px 0',
          position: 'absolute',
          zIndex: 101,
          duration: 1000,
          easing: 'ease-in',
          transition: {
            opacity: {
              duration: 500,
              delay: 100,
            },
            position: {
              duration: 0,
            },
            zIndex: {
              duration: 0,
            },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    expect(getComputedStyle(node).position).toBe('absolute')
    expect(getComputedStyle(node).zIndex).toBe('101')
    await Promise.resolve()
    let animations = node.getAnimations()
    expect(node.style.position).toBe('relative')
    expect(node.style.zIndex).toBe('2')
    expect(
      animations.filter((animation) => animation.effect?.getTiming().duration === 0).length,
    ).toBe(2)
    let fade = animations.find((animation) => animation.effect?.getTiming().duration === 500)
    let movement = animations.find((animation) => animation.effect?.getTiming().duration === 1000)
    assert(fade && movement)
    expect(fade.effect?.getTiming().easing).toBe('ease-in')
    expect(fade.effect?.getTiming().delay).toBe(100)
    expect(movement.effect?.getTiming().easing).toBe('ease-in')
    fade.finish()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(node.isConnected).toBe(true)
    for (let animation of animations) animation.finish()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(node.isConnected).toBe(false)
    expect(node.style.position).toBe('relative')
    expect(node.style.zIndex).toBe('2')
  })

  it('keeps authored styles intact during immediate exits, including when the mixin is dropped', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => root.dispose())
    function render() {
      root.render(
        <div
          key="item"
          style={{ position: 'relative', '--card-height': 'auto' }}
          mix={animateExit({
            opacity: 0,
            position: 'absolute',
            '--card-height': '100%',
            duration: 1000,
            transition: {
              position: {
                duration: 0,
              },
              '--card-height': {
                duration: 0,
              },
            },
          })}
        />,
      )
      root.flush()
    }
    render()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    expect(getComputedStyle(node).position).toBe('absolute')
    expect(node.style.position).toBe('relative')
    expect(getComputedStyle(node).getPropertyValue('--card-height')).toBe('100%')
    expect(node.style.getPropertyValue('--card-height')).toBe('auto')
    render()
    expect(node.style.position).toBe('relative')
    expect(node.style.getPropertyValue('--card-height')).toBe('auto')
    await Promise.resolve()
    expect(
      node.getAnimations().some((animation) => {
        let effect = animation.effect
        return (
          effect instanceof KeyframeEffect &&
          effect.getKeyframes().some((frame) => 'position' in frame || '--card-height' in frame)
        )
      }),
    ).toBe(false)
    root.render(null)
    root.flush()
    await Promise.resolve()
    root.render(<div key="item" style={{ position: 'fixed', '--card-height': '48px' }} />)
    root.flush()
    expect(container.firstElementChild).toBe(node)
    expect(node.style.position).toBe('fixed')
    expect(node.style.getPropertyValue('--card-height')).toBe('48px')
    expect(node.getAnimations().length).toBe(0)
  })

  it('does not reapply instant exit styles when a returning node changes its transition', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        key="item"
        style={{ position: 'relative', opacity: 1 }}
        mix={animateExit({
          position: 'absolute',
          opacity: 0,
          duration: 1000,
          transition: {
            position: { duration: 0 },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    await Promise.resolve()
    root.render(
      <div
        key="item"
        style={{ position: 'fixed', opacity: 1 }}
        mix={animateExit({ opacity: 0, duration: 1000 })}
      />,
    )
    root.flush()
    for (let animation of node.getAnimations()) {
      animation.pause()
      animation.currentTime = 0
    }
    expect(getComputedStyle(node).position).toBe('fixed')
    expect(node.style.position).toBe('fixed')
  })

  it('supports shared and per-property springs on entrance', (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    let movement = spring('snappy')
    let scale = spring('bouncy')
    root.render(
      <div
        style={{ opacity: 1, scale: 1, translate: '0px' }}
        mix={animateEntrance({
          opacity: 0,
          scale: 0.9,
          translate: '0 24px',
          ...movement,
          transition: {
            scale,
            opacity: {
              duration: 0,
            },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    let animations = node.getAnimations()
    expect(animations.length).toBe(4)
    expect(getComputedStyle(node).opacity).toBe('1')
    expect(
      animations.some((animation) => animation.effect?.getTiming().duration === movement.duration),
    ).toBe(true)
    expect(
      animations.some((animation) => animation.effect?.getTiming().duration === scale.duration),
    ).toBe(true)
  })

  it('runs the configured exit from an interrupted entrance and reclaims every property', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    function render() {
      root.render(
        <div
          key="item"
          style={{ opacity: 1, translate: '0px', zIndex: 2 }}
          mix={[
            animateEntrance({
              opacity: 0,
              translate: '0 24px',
              duration: 1000,
            }),
            animateExit({
              opacity: 0,
              translate: '32px 0',
              zIndex: 101,
              duration: 800,
              transition: {
                opacity: {
                  duration: 400,
                },
                zIndex: {
                  duration: 0,
                },
              },
            }),
          ]}
        />,
      )
      root.flush()
    }
    render()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    let entrance = node.getAnimations()[0]
    entrance.pause()
    entrance.currentTime = 500
    let opacity = getComputedStyle(node).opacity
    let translate = getComputedStyle(node).translate
    root.render(null)
    root.flush()
    expect(getComputedStyle(node).zIndex).toBe('101')
    expect(node.style.zIndex).toBe('2')
    await Promise.resolve()
    let exits = node.getAnimations()
    expect(exits.filter((animation) => animation.effect?.getTiming().duration === 0).length).toBe(1)
    expect(exits.filter((animation) => animation.effect?.getTiming().duration !== 0).length).toBe(4)
    for (let exit of exits) {
      exit.pause()
      exit.currentTime = 0
    }
    expect(getComputedStyle(node).opacity).toBe(opacity)
    expect(getComputedStyle(node).translate).toBe(translate)
    let movement = exits.find((animation) => animation.effect?.getTiming().duration === 800)
    assert(movement?.effect instanceof KeyframeEffect)
    expect(
      exits.some(
        (animation) =>
          animation.effect instanceof KeyframeEffect &&
          animation.effect.getKeyframes().some((frame) => frame['--rmx-animation-x'] === '32'),
      ),
    ).toBe(true)
    for (let exit of exits) exit.currentTime = 100
    render()
    expect(container.firstElementChild).toBe(node)
    expect(node.style.zIndex).toBe('2')
    expect(exits.every((animation) => animation.playState === 'idle')).toBe(true)
    for (let animation of node.getAnimations()) animation.finish()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(getComputedStyle(node).opacity).toBe('1')
    expect(getComputedStyle(node).translate).toBe('0px')
  })
  it('preserves additive compositing for immediate exit properties', (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    function render() {
      root.render(
        <div
          key="item"
          style={{ opacity: 0.4 }}
          mix={animateExit({
            opacity: 0.2,
            duration: 0,
            composite: 'add',
          })}
        />,
      )
      root.flush()
    }
    render()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.6)
    expect(node.style.opacity).toBe('0.4')
    expect(node.getAnimations().length).toBe(1)
    render()
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.4)
  })

  it('inherits shared delay for an instant property and lets another property override it with zero', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        key="item"
        style={{ opacity: 1, zIndex: 2 }}
        mix={animateExit({
          opacity: 0,
          zIndex: 101,
          duration: 1000,
          delay: 200,
          transition: {
            zIndex: { duration: 0 },
            opacity: { delay: 0 },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    expect(getComputedStyle(node).zIndex).toBe('2')
    await Promise.resolve()
    let animations = node.getAnimations()
    expect(animations.length).toBe(2)
    let instant = animations.find((animation) => animation.effect?.getTiming().duration === 0)
    let fade = animations.find((animation) => animation.effect?.getTiming().duration === 1000)
    assert(instant && fade)
    expect(instant.effect?.getTiming().delay).toBe(200)
    expect(fade.effect?.getTiming().delay).toBe(0)
    instant.pause()
    fade.pause()
    instant.currentTime = 100
    fade.currentTime = 100
    expect(getComputedStyle(node).zIndex).toBe('2')
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.9)
    instant.currentTime = 200
    expect(getComputedStyle(node).zIndex).toBe('101')
    instant.finish()
    fade.finish()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(node.isConnected).toBe(false)
  })
  it('runs the configured exit when removal interrupts entrance', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    root.render(
      <div
        key="item"
        style={{ opacity: 1 }}
        mix={[
          animateEntrance({ opacity: 0, duration: 1000 }),
          animateExit({ opacity: 0.2, duration: 800 }),
        ]}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    let entrance = node.getAnimations()[0]
    entrance.pause()
    entrance.currentTime = 500
    root.render(null)
    root.flush()
    await Promise.resolve()
    let exit = node.getAnimations()[0]
    exit.pause()
    exit.currentTime = 0
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.5)
    expect(exit.effect?.getTiming().duration).toBe(800)
    exit.currentTime = 800
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.2)
  })

  it('cancels timing-only retention playback when the element is reclaimed', async (t) => {
    let container = document.createElement('div')
    document.body.append(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })
    function show() {
      root.render(<div key="item" mix={animateExit({ duration: 1000 })} />)
      root.flush()
    }
    show()
    let node = container.firstElementChild
    assert(node instanceof HTMLElement)
    root.render(null)
    root.flush()
    await Promise.resolve()
    let exit = node.getAnimations()[0]
    expect(exit).not.toBe(undefined)
    show()
    expect(container.firstElementChild).toBe(node)
    expect(exit.playState).toBe('idle')
  })
})

function createTestRoot(t: TestContext) {
  let container = document.createElement('div')
  document.body.append(container)
  let root = createRoot(container)
  t.after(() => {
    root.dispose()
    container.remove()
  })
  return { root, container }
}

function animationFor(node: Element, property: string): Animation {
  let nativeProperty =
    property === 'translate'
      ? '--rmx-animation-x'
      : property === 'transform'
        ? '--rmx-animation-layout-y'
        : property
  let animation = node.getAnimations().find((animation) => {
    let effect = animation.effect
    return (
      effect instanceof KeyframeEffect &&
      effect.getKeyframes().some((frame) => nativeProperty in frame)
    )
  })
  assert(animation, `Missing animation for ${property}`)
  return animation
}

describe('per-property animation transitions', () => {
  it('uses per-property entrance overrides while other properties inherit shared settings', (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <div
        style={{ opacity: 1, translate: '10px 0' }}
        mix={animateEntrance({
          opacity: 0,
          translate: '20px 0',
          duration: 1000,
          delay: 100,
          easing: 'ease-in',
          composite: 'replace',
          transition: {
            opacity: { duration: undefined },
            translate: { duration: 500, delay: 0, easing: 'linear', composite: 'add' },
          },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    let fade = animationFor(node, 'opacity')
    let slide = animationFor(node, 'translate')
    fade.pause()
    slide.pause()
    fade.currentTime = 600
    slide.currentTime = 250
    expect(Number(getComputedStyle(node).opacity)).toBeCloseTo(0.315, 2)
    expect(getComputedStyle(node).translate).toBe('20px')
  })

  it('applies zero-duration exits immediately and waits for longer animations', async (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <>
        <div
          style={{ position: 'relative', translate: '10px 0' }}
          mix={animateExit({
            position: 'absolute',
            translate: '5px 0',
            opacity: 0,
            scale: 0.5,
            duration: 1000,
            transition: {
              position: { duration: 0 },
              translate: { duration: 0, composite: 'add' },
              opacity: { duration: 500 },
            },
          })}
        />
        <div mix={animateExit({ position: 'absolute', duration: 0 })} />
      </>,
    )
    root.flush()
    let [node, immediate] = container.children
    root.render(null)
    root.flush()
    expect(getComputedStyle(node).position).toBe('absolute')
    expect(getComputedStyle(immediate).position).toBe('absolute')
    expect(getComputedStyle(node).translate).toBe('15px')
    let fade = animationFor(node, 'opacity')
    let scale = animationFor(node, 'scale')
    fade.pause()
    scale.pause()
    fade.currentTime = 500
    scale.currentTime = 500
    expect(getComputedStyle(node).opacity).toBe('0')
    expect(getComputedStyle(node).scale).toBe('0.75')
    fade.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(true)
    expect(immediate.isConnected).toBe(false)
    scale.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })

  it('inherits a positive exit delay and allows a property to override it', async (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <div
        mix={animateExit({
          position: 'absolute',
          opacity: 0,
          duration: 1000,
          delay: 10000,
          transition: { position: { duration: 0 }, opacity: { delay: 0 } },
        })}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    root.render(null)
    root.flush()
    let position = animationFor(node, 'position')
    let fade = animationFor(node, 'opacity')
    position.pause()
    fade.pause()
    position.currentTime = 9999
    fade.currentTime = 500
    expect(getComputedStyle(node).position).toBe('static')
    expect(getComputedStyle(node).opacity).toBe('0.5')
    fade.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(true)
    position.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })
})

describe('interrupted exit animations', () => {
  it('returns smoothly from the current exit appearance to updated styles', async (t) => {
    let { root, container } = createTestRoot(t)
    let exit = animateExit({
      position: 'absolute',
      opacity: 0,
      duration: 1000,
      transition: { position: { duration: 0 } },
    })
    root.render(<div key="item" style={{ position: 'relative', opacity: 1 }} mix={exit} />)
    root.flush()
    let node = container.firstElementChild
    assert(node)
    root.render(null)
    root.flush()
    await Promise.resolve()
    let fade = animationFor(node, 'opacity')
    fade.pause()
    fade.currentTime = 500
    let opacity = getComputedStyle(node).opacity
    root.render(<div key="item" style={{ position: 'fixed', opacity: 0.8 }} mix={exit} />)
    root.flush()
    let returning = animationFor(node, 'opacity')
    returning.pause()
    returning.currentTime = 0
    expect(getComputedStyle(node).position).toBe('fixed')
    expect(getComputedStyle(node).opacity).toBe(opacity)
    returning.finish()
    await new Promise(requestAnimationFrame)
    expect(container.firstElementChild).toBe(node)
    expect(getComputedStyle(node).opacity).toBe('0.8')
  })
})

describe('exit animations with other mixins', () => {
  it('removes elements even when another removal listener cancels their animations', async (t) => {
    let { root, container } = createTestRoot(t)
    let cancelAnimations = createMixin((handle) => {
      let node: Element | undefined
      handle.addEventListener('insert', (event) => {
        node = event.node
      })
      handle.addEventListener('beforeRemove', () => {
        for (let animation of node?.getAnimations() ?? []) animation.cancel()
      })
    })
    root.render(
      <>
        <div mix={[animateExit({ opacity: 0, duration: 1000 }), cancelAnimations()]} />
        <div mix={[animateExit({ opacity: 0, duration: 0 }), cancelAnimations()]} />
      </>,
    )
    root.flush()
    root.render(null)
    root.flush()
    await new Promise(requestAnimationFrame)
    expect(container.childElementCount).toBe(0)
  })

  it('measures sibling layout after a negative exit delay changes height', (t) => {
    let { root, container } = createTestRoot(t)
    let visible = true
    let update: (() => void) | undefined
    function List(handle: Handle) {
      update = () => {
        handle.update()
      }
      return () => (
        <section>
          {visible && (
            <div
              key="exiting"
              style={{ height: '60px' }}
              mix={animateExit({ height: '0px', duration: 1000, delay: -500 })}
            />
          )}
          <div key="remaining" style={{ height: '60px' }} mix={animateLayout({ duration: 1000 })} />
        </section>
      )
    }
    root.render(<List />)
    root.flush()
    let exiting = container.firstElementChild?.firstElementChild
    let remaining = exiting?.nextElementSibling
    assert(exiting && remaining && update)
    let previousTop = remaining.getBoundingClientRect().top
    visible = false
    update()
    root.flush()
    let layout = animationFor(remaining, 'transform')
    layout.pause()
    layout.currentTime = 0
    expect(remaining.getBoundingClientRect().top).toBe(previousTop)
    layout.finish()
    expect(remaining.getBoundingClientRect().top).toBe(previousTop - 30)
  })

  it('cancels exit effects when their parent is removed', async (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <section>
        <div mix={animateExit({ opacity: 0, duration: 1000 })} />
      </section>,
    )
    root.flush()
    let node = container.firstElementChild?.firstElementChild
    assert(node)
    root.render(<section />)
    root.flush()
    let exiting = animationFor(node, 'opacity')
    root.render(null)
    root.flush()
    await Promise.resolve()
    expect(node.isConnected).toBe(false)
    expect(exiting.playState).toBe('idle')
  })

  it("cleans up failed exit setup without ending another mixin's deferred removal", async (t) => {
    let { root, container } = createTestRoot(t)
    let removal = Promise.withResolvers<void>()
    t.after(() => removal.resolve())
    let retain = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => event.persistNode(() => removal.promise))
    })
    root.render(
      <div
        mix={[
          animateExit({
            position: 'absolute',
            opacity: 0,
            scale: 0.5,
            duration: 1000,
            transition: { position: { duration: 0 }, scale: { easing: 'invalid-easing' } },
          }),
          retain(),
        ]}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    root.render(null)
    root.flush()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(true)
    expect(getComputedStyle(node).position).toBe('static')
    expect(getComputedStyle(node).opacity).toBe('1')
    removal.resolve()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })
})

describe('exit animation callbacks', () => {
  it('evaluates the callback lazily at exit time with the exiting node and latest state', async (t) => {
    let { root, container } = createTestRoot(t)
    let activeTab = 'a'
    let direction = 1
    let update: (() => void) | undefined
    let receivedNode: HTMLDivElement | undefined
    let callCount = 0

    function Tabs(handle: Handle) {
      update = () => {
        handle.update()
      }
      return () => (
        <div>
          {activeTab === 'a' && (
            <div
              key="a"
              style={{ width: '40px' }}
              mix={animateExit((node) => {
                callCount += 1
                receivedNode = node
                return {
                  translate: `${direction * node.offsetWidth}px 0`,
                  duration: 1000,
                }
              })}
            />
          )}
          {activeTab === 'b' && <div key="b" />}
        </div>
      )
    }

    root.render(<Tabs />)
    root.flush()
    let panelA = container.firstElementChild?.firstElementChild
    assert(panelA instanceof HTMLDivElement && update)
    expect(callCount).toBe(0)

    direction = -1
    activeTab = 'b'
    update()
    root.flush()

    expect(callCount).toBe(1)
    expect(receivedNode).toBe(panelA)
    expect(panelA.isConnected).toBe(true)

    let slide = animationFor(panelA, 'translate')
    slide.pause()
    slide.currentTime = 500
    expect(getComputedStyle(panelA).translate).toBe('-20px')

    slide.finish()
    await slide.finished
    expect(panelA.isConnected).toBe(true)
    for (let animation of panelA.getAnimations()) animation.finish()
    await new Promise(requestAnimationFrame)
    expect(panelA.isConnected).toBe(false)
  })

  it('skips exit animation when callback returns false, null, or undefined', (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <>
        <div mix={animateExit(() => false)} />
        <div mix={animateExit(() => null)} />
        <div mix={animateExit(() => undefined)} />
      </>,
    )
    root.flush()
    let nodes = [...container.children]
    expect(nodes.length).toBe(3)

    root.render(null)
    root.flush()

    for (let node of nodes) {
      expect(node.isConnected).toBe(false)
      expect(node.getAnimations().length).toBe(0)
    }
  })

  it('uses the default exit animation when callback returns true', async (t) => {
    let { root, container } = createTestRoot(t)
    root.render(<div mix={animateExit(() => true)} />)
    root.flush()
    let node = container.firstElementChild
    assert(node)

    root.render(null)
    root.flush()
    expect(node.isConnected).toBe(true)

    let fade = animationFor(node, 'opacity')
    expect(fade.effect?.getTiming().duration).toBe(150)
    fade.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })

  it('reuses the resolved exit timing on reclaim without calling the exit callback again', async (t) => {
    let { root, container } = createTestRoot(t)
    let callCount = 0
    let exit = animateExit(() => {
      callCount += 1
      return { opacity: 0, duration: 1000 }
    })

    root.render(<div key="item" style={{ opacity: 1 }} mix={exit} />)
    root.flush()
    let node = container.firstElementChild
    assert(node)
    expect(callCount).toBe(0)

    root.render(null)
    root.flush()
    expect(callCount).toBe(1)

    let fade = animationFor(node, 'opacity')
    fade.currentTime = 500
    let midOpacity = getComputedStyle(node).opacity

    root.render(<div key="item" style={{ opacity: 1 }} mix={exit} />)
    root.flush()
    expect(callCount).toBe(1)

    let returning = animationFor(node, 'opacity')
    expect(returning.effect?.getTiming().duration).toBe(1000)
    returning.pause()
    returning.currentTime = 0
    expect(getComputedStyle(node).opacity).toBe(midOpacity)

    returning.finish()
    await new Promise(requestAnimationFrame)
    expect(container.firstElementChild).toBe(node)
    expect(getComputedStyle(node).opacity).toBe('1')
  })

  it("handles callback errors without ending another mixin's deferred removal", async (t) => {
    let { root, container } = createTestRoot(t)
    let removal = Promise.withResolvers<void>()
    t.after(() => removal.resolve())
    let retain = createMixin((handle) => {
      handle.addEventListener('beforeRemove', (event) => event.persistNode(() => removal.promise))
    })

    root.render(
      <div
        mix={[
          animateExit(() => {
            throw new Error('exit callback failed')
          }),
          retain(),
        ]}
      />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)

    root.render(null)
    root.flush()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(true)

    removal.resolve()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })

  it('infers element node types in array, conditional, and SVG mixes and allows early return', (t) => {
    let { root, container } = createTestRoot(t)
    let enabled = true
    let skip = true
    let divNode: HTMLDivElement | undefined
    let svgNode: SVGSVGElement | undefined

    root.render(
      <>
        <div
          style={{ width: '32px' }}
          mix={[
            animateEntrance({ opacity: 0, duration: 100 }),
            enabled &&
              animateExit((node) => {
                divNode = node
                if (skip) return
                return { translate: `${node.offsetWidth}px 0`, duration: 150 }
              }),
          ]}
        />
        <svg
          mix={animateExit((node) => {
            svgNode = node
            return false
          })}
        />
      </>,
    )
    root.flush()
    let [div, svg] = container.children
    assert(div instanceof HTMLDivElement && svg instanceof SVGSVGElement)

    root.render(null)
    root.flush()
    expect(divNode).toBe(div)
    expect(svgNode).toBe(svg)
    expect(div.isConnected).toBe(false)
    expect(svg.isConnected).toBe(false)
  })

  it('handles repeated exit, reclaim, and subsequent exit with updated state and transitions', async (t) => {
    let { root, container } = createTestRoot(t)
    let direction = 1
    let callCount = 0
    let exit = animateExit(() => {
      callCount += 1
      return {
        position: 'absolute',
        opacity: 0,
        translate: `${direction * 40}px 0`,
        duration: 1000,
        transition: { position: { duration: 0 } },
      }
    })

    root.render(<div key="item" style={{ position: 'relative', opacity: 1 }} mix={exit} />)
    root.flush()
    let node = container.firstElementChild
    assert(node)

    // First exit (+40px)
    root.render(null)
    root.flush()
    await Promise.resolve()
    expect(callCount).toBe(1)
    expect(getComputedStyle(node).position).toBe('absolute')
    let firstSlide = animationFor(node, 'translate')
    firstSlide.pause()
    firstSlide.currentTime = 500
    expect(getComputedStyle(node).translate).toBe('20px')

    // Reclaim mid-exit: should not re-invoke callback and should restore position
    root.render(<div key="item" style={{ position: 'relative', opacity: 1 }} mix={exit} />)
    root.flush()
    expect(callCount).toBe(1)
    expect(getComputedStyle(node).position).toBe('relative')
    let returning = animationFor(node, 'translate')
    expect(returning.effect?.getTiming().duration).toBe(1000)
    for (let animation of node.getAnimations()) animation.finish()
    await new Promise(requestAnimationFrame)

    // Second exit with updated direction (-40px)
    direction = -1
    root.render(null)
    root.flush()
    expect(callCount).toBe(2)
    let secondSlide = animationFor(node, 'translate')
    secondSlide.pause()
    secondSlide.currentTime = 500
    expect(getComputedStyle(node).translate).toBe('-20px')

    for (let animation of node.getAnimations()) animation.finish()
    await new Promise(requestAnimationFrame)
    expect(node.isConnected).toBe(false)
  })

  it('uses the latest config when updated between renders before exit', (t) => {
    let { root, container } = createTestRoot(t)
    let firstCalls = 0
    let secondCalls = 0

    root.render(
      <>
        <div
          key="swap-cb"
          mix={animateExit(() => {
            firstCalls += 1
            return { opacity: 0, duration: 1000 }
          })}
        />
        <div
          key="disable-cb"
          mix={animateExit(() => {
            firstCalls += 1
            return { opacity: 0, duration: 1000 }
          })}
        />
        <div key="static-to-cb" mix={animateExit({ opacity: 0, duration: 1000 })} />
      </>,
    )
    root.flush()

    root.render(
      <>
        <div
          key="swap-cb"
          mix={animateExit(() => {
            secondCalls += 1
            return false
          })}
        />
        <div key="disable-cb" mix={animateExit(false)} />
        <div key="static-to-cb" mix={animateExit(() => false)} />
      </>,
    )
    root.flush()

    let nodes = [...container.children]
    root.render(null)
    root.flush()

    expect(firstCalls).toBe(0)
    expect(secondCalls).toBe(1)
    for (let node of nodes) {
      expect(node.isConnected).toBe(false)
    }
  })

  it('skips reversing an active entrance animation when the exit callback returns false', (t) => {
    let { root, container } = createTestRoot(t)
    root.render(
      <div mix={[animateEntrance({ opacity: 0, duration: 1000 }), animateExit(() => false)]} />,
    )
    root.flush()
    let node = container.firstElementChild
    assert(node)
    expect(node.getAnimations().length).toBe(1)

    root.render(null)
    root.flush()
    expect(node.isConnected).toBe(false)
  })
})
