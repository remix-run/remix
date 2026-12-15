import assert, { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import type { TestContext } from '@remix-run/test'
import { createMixin, createRoot } from '@remix-run/component'
import type { Handle } from '@remix-run/component'
import { animateEntrance, animateExit } from './animate-mixins.ts'
import { animateLayout } from './animate-layout-mixin.ts'

describe('animate entrance/exit mixins', () => {
  it('reclaims persisted nodes by type/key and reuses the same DOM element', (t) => {
    let { root, container } = createTestRoot(t)

    root.render(
      <div key="item" id="reclaim-target" mix={[animateExit({ opacity: 0, duration: 150 })]} />,
    )
    root.flush()

    let first = container.querySelector('#reclaim-target')
    assert(first)

    root.render(null)
    root.flush()
    expect(container.querySelector('#reclaim-target')).toBe(first)

    root.render(
      <div key="item" id="reclaim-target" mix={[animateExit({ opacity: 0, duration: 150 })]} />,
    )
    root.flush()

    let second = container.querySelector('#reclaim-target')
    expect(second).toBe(first)
  })

  it('retargets reclaim to natural styles instead of reversing exit animation', async (t) => {
    let reverse = t.mock.fn()
    let commitStyles = t.mock.fn()
    let cancel = t.mock.fn()
    let animated = Promise.withResolvers<void>()
    let animateSpy = t.mock.method(HTMLElement.prototype, 'animate', () => {
      animated.resolve()
      return {
        playState: 'running',
        reverse,
        commitStyles,
        cancel,
        finished: new Promise(() => {}),
      } as unknown as Animation
    })

    let { root } = createTestRoot(t)

    root.render(
      <div key="item" id="reverse-target" mix={[animateExit({ opacity: 0, duration: 150 })]} />,
    )
    root.flush()

    root.render(null)
    root.flush()
    // Exit teardowns registered with `persistNode()` start in a later microtask.
    await animated.promise
    expect(animateSpy).toHaveBeenCalledTimes(1)

    root.render(
      <div key="item" id="reverse-target" mix={[animateExit({ opacity: 0, duration: 150 })]} />,
    )
    root.flush()

    expect(reverse).toHaveBeenCalledTimes(0)
    expect(commitStyles).toHaveBeenCalledTimes(1)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(animateSpy).toHaveBeenCalledTimes(2)
  })

  it('does not reverse on initial insert when entrance and exit mixins are both present', (t) => {
    let reverse = t.mock.fn()
    let animateSpy = t.mock.method(
      HTMLElement.prototype,
      'animate',
      () =>
        ({
          playState: 'running',
          reverse,
          finished: new Promise(() => {}),
        }) as unknown as Animation,
    )

    let { root } = createTestRoot(t)
    root.render(
      <div
        key="both"
        id="both-mixins-target"
        mix={[
          animateEntrance({ opacity: 0, duration: 150 }),
          animateExit({ opacity: 0, duration: 150 }),
        ]}
      />,
    )
    root.flush()

    expect(animateSpy).toHaveBeenCalledTimes(1)
    expect(reverse).toHaveBeenCalledTimes(0)
  })

  it('keeps persist behavior after reclaim interruption completes', async (t) => {
    let { root, container } = createTestRoot(t)
    let mix = [
      animateEntrance({ opacity: 0, duration: 1000 }),
      animateExit({ opacity: 0, duration: 1000 }),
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

  it('skips first entrance when initial is false, but animates on reclaimed add', async (t) => {
    let animated = Promise.withResolvers<void>()
    let animateSpy = t.mock.method(HTMLElement.prototype, 'animate', () => {
      animated.resolve()
      return {
        playState: 'running',
        reverse: t.mock.fn(),
        commitStyles: t.mock.fn(),
        cancel: t.mock.fn(),
        finished: new Promise(() => {}),
      } as unknown as Animation
    })

    let { root } = createTestRoot(t)
    let mix = [
      animateEntrance({ initial: false, opacity: 0, duration: 100 }),
      animateExit({ opacity: 0, duration: 100 }),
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

function waitForDisconnect(container: Element, node: Element): Promise<void> {
  if (!node.isConnected) return Promise.resolve()
  return new Promise((resolve) => {
    let observer = new MutationObserver(() => {
      if (!node.isConnected) {
        observer.disconnect()
        resolve()
      }
    })
    observer.observe(container, { childList: true, subtree: true })
  })
}

function animationFor(node: Element, property: string): Animation {
  let animation = node.getAnimations().find((animation) => {
    let effect = animation.effect
    return (
      effect instanceof KeyframeEffect && effect.getKeyframes().some((frame) => property in frame)
    )
  })
  assert(animation, `Missing animation for ${property}`)
  return animation
}

function nextAnimationFor(t: TestContext, node: Element, property: string): Promise<Animation> {
  let deferred = Promise.withResolvers<Animation>()
  let nativeAnimate = node.animate
  let spy = t.mock.method(
    node,
    'animate',
    function (
      this: Element,
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ) {
      let animation = nativeAnimate.call(this, keyframes, options)
      let effect = animation.effect
      if (
        effect instanceof KeyframeEffect &&
        effect.getKeyframes().some((frame) => property in frame)
      ) {
        spy.mock.restore!()
        deferred.resolve(animation)
      }
      return animation
    },
  )
  return deferred.promise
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
    await fade.finished
    await waitForDisconnect(container, immediate)
    expect(node.isConnected).toBe(true)
    expect(immediate.isConnected).toBe(false)
    scale.finish()
    await waitForDisconnect(container, node)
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
    await fade.finished
    expect(node.isConnected).toBe(true)
    position.finish()
    await waitForDisconnect(container, node)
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
    let fadePromise = nextAnimationFor(t, node, 'opacity')
    root.render(null)
    root.flush()
    let fade = await fadePromise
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
    await returning.finished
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
    let nodes = [...container.children]
    root.render(null)
    root.flush()
    await Promise.all(nodes.map((node) => waitForDisconnect(container, node)))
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
    expect(node.isConnected).toBe(true)
    expect(getComputedStyle(node).position).toBe('static')
    expect(getComputedStyle(node).opacity).toBe('1')
    removal.resolve()
    await waitForDisconnect(container, node)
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
    await waitForDisconnect(container, panelA)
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
    await waitForDisconnect(container, node)
    expect(node.isConnected).toBe(false)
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
    expect(node.isConnected).toBe(true)

    removal.resolve()
    await waitForDisconnect(container, node)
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
    let firstSlidePromise = nextAnimationFor(t, node, 'translate')
    root.render(null)
    root.flush()
    let firstSlide = await firstSlidePromise
    expect(callCount).toBe(1)
    expect(getComputedStyle(node).position).toBe('absolute')
    let firstFade = animationFor(node, 'opacity')
    firstSlide.pause()
    firstFade.pause()
    firstSlide.currentTime = 500
    firstFade.currentTime = 500
    let midOpacity = getComputedStyle(node).opacity
    expect(getComputedStyle(node).translate).toBe('20px')

    // Reclaim mid-exit: should not re-invoke callback, should reuse timing and restore position
    root.render(<div key="item" style={{ position: 'relative', opacity: 1 }} mix={exit} />)
    root.flush()
    expect(callCount).toBe(1)
    expect(getComputedStyle(node).position).toBe('relative')
    let returning = animationFor(node, 'translate')
    let returningFade = animationFor(node, 'opacity')
    expect(returning.effect?.getTiming().duration).toBe(1000)
    returningFade.pause()
    returningFade.currentTime = 0
    expect(getComputedStyle(node).opacity).toBe(midOpacity)
    returning.finish()
    returningFade.finish()
    await Promise.all([returning.finished, returningFade.finished])

    // Second exit with updated direction (-40px)
    direction = -1
    root.render(null)
    root.flush()
    expect(callCount).toBe(2)
    let secondSlide = animationFor(node, 'translate')
    let secondFade = animationFor(node, 'opacity')
    secondSlide.pause()
    secondFade.pause()
    secondSlide.currentTime = 500
    expect(getComputedStyle(node).translate).toBe('-20px')

    secondSlide.finish()
    secondFade.finish()
    await waitForDisconnect(container, node)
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
