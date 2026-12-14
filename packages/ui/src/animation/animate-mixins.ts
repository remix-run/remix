import { createMixin } from '@remix-run/component'
import type { ElementProps, MixinDescriptor } from '@remix-run/component'
import type { AnimationTransition, TransitionOptions } from './transition.ts'

import { createNativeAnimationPlayback, retainAnimationHost } from './animation-host.ts'

type AnimateTiming = {
  duration: number
  easing?: string
  delay?: number
  composite?: CompositeOperation
  initial?: boolean
}

type AnimateStyleProps = {
  [property: string]: unknown
}

/** Style values and shared timing for entrance and exit animations. */
export type AnimateMixinConfig = AnimateTiming &
  AnimateStyleProps & {
    /** Per-property overrides inherit the shared timing and compositing settings. */
    transition?: AnimationTransition
  }

type AnimationConfig = true | false | null | undefined | AnimateMixinConfig

type AnimateExitConfig<target extends EventTarget = Element> =
  | AnimationConfig
  | ((node: target) => AnimationConfig)

const DEFAULT_ENTER: AnimateMixinConfig = {
  opacity: 0,
  duration: 150,
  easing: 'ease-out',
}

const DEFAULT_EXIT: AnimateMixinConfig = {
  opacity: 0,
  duration: 150,
  easing: 'ease-in',
}

type AnimationState = {
  animations: Animation[]
  properties: string[]
  stop(): void
  finished: Promise<unknown>
}

const animatingNodes = new WeakMap<Element, AnimationState>()
const initialEntranceSeenByParent = new WeakMap<ParentNode, Set<unknown>>()

function extractStyleProps(config: AnimateMixinConfig): Keyframe {
  let result: Keyframe = {}
  for (let [key, value] of Object.entries(config)) {
    if (
      key === 'duration' ||
      key === 'easing' ||
      key === 'delay' ||
      key === 'composite' ||
      key === 'transition' ||
      key === 'initial'
    )
      continue
    if (typeof value !== 'string' && typeof value !== 'number') continue
    result[key] = value
  }
  return result
}

function resolveEnterConfig(config: AnimationConfig): AnimateMixinConfig | null {
  if (!config) return null
  if (config === true) return DEFAULT_ENTER
  return config
}

function resolveExitConfig(
  config: AnimateExitConfig<Element>,
  node: Element,
): AnimateMixinConfig | null {
  let resolved = typeof config === 'function' ? config(node) : config
  if (!resolved) return null
  if (resolved === true) return DEFAULT_EXIT
  return resolved
}

function toCssPropertyName(property: string): string {
  return property.includes('-')
    ? property
    : property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
}

function captureAnimation(node: Element): Keyframe | undefined {
  let current = animatingNodes.get(node)
  if (!current) return
  let computed = getComputedStyle(node)
  let from: Keyframe = {}
  for (let property of current.properties) {
    from[property] = computed.getPropertyValue(toCssPropertyName(property))
  }
  current.stop()
  animatingNodes.delete(node)
  return from
}

function propertyTransition(config: AnimateMixinConfig, property: string): TransitionOptions {
  let { duration, easing, delay, composite } = config
  let override = config.transition?.[property]
  return {
    duration: override?.duration ?? duration,
    easing: override?.easing ?? easing,
    delay: override?.delay ?? delay,
    composite: override?.composite ?? composite,
  }
}

function startAnimation(
  node: Element,
  config: AnimateMixinConfig,
  direction: 'entrance' | 'exit' | 'reclaim',
  from?: Keyframe,
): AnimationState {
  let registration = node instanceof HTMLElement ? retainAnimationHost(node) : undefined
  let releases: Array<() => void> = []
  let styles = extractStyleProps(config)
  let properties = new Set([...Object.keys(styles), ...Object.keys(from ?? {})])
  let animations: Animation[] = []
  let animatedProperties: string[] = []
  // Keep property playback independent so gestures can take over one position
  // axis without cancelling opacity, the other axis or layout projection.
  let playbackProperties = [...properties].map((property) => {
    let timing = propertyTransition(config, property)
    let immediate = direction === 'exit' && timing.duration === 0 && (timing.delay ?? 0) <= 0
    return { property, timing, immediate }
  })
  playbackProperties.sort((a, b) => Number(b.immediate) - Number(a.immediate))
  try {
    for (let { property, timing, immediate } of playbackProperties) {
      let firstAnimation = animations.length
      if (!immediate) animatedProperties.push(property)
      let options: KeyframeAnimationOptions = {
        duration: timing.duration ?? 150,
        easing: timing.easing ?? 'linear',
        delay: timing.delay ?? 0,
        composite: timing.composite ?? 'replace',
        fill: direction === 'exit' ? 'forwards' : 'backwards',
      }
      let frames: Keyframe[] = [{}, {}]
      let start = from?.[property] ?? (direction === 'entrance' ? styles[property] : undefined)
      let end = direction === 'exit' ? styles[property] : undefined
      if (start !== undefined && !immediate) frames[0][property] = start
      if (end !== undefined) frames[1][property] = end
      if (immediate && property !== 'translate') frames = [frames[1]]
      if (property === 'translate' && registration && node instanceof HTMLElement) {
        let element = node
        let additive = options.composite !== 'replace'
        let baseTranslate =
          element.style.translate === '' &&
          !registration.read('x') &&
          !registration.read('y') &&
          !registration.read('z')
            ? getComputedStyle(element).translate
            : element.style.translate || 'none'
        // When authored translate is present and no drag offset is active, baseTranslate
        // holds the element's natural CSS translate; replace targets subtract it so additive
        // per-axis WAAPI animations still land on the authored translate.
        let activeOffset = {
          x: registration.read('x'),
          y: registration.read('y'),
          z: registration.read('z'),
        }
        let hasActiveOffset = Boolean(activeOffset.x || activeOffset.y || activeOffset.z)
        let naturalTranslate = hasActiveOffset ? 'none' : baseTranslate
        function resolveTranslate(text: string, isAdditive: boolean) {
          let position = resolveTranslation(element, text)
          let base = isAdditive
            ? { x: 0, y: 0, z: 0 }
            : resolveTranslation(element, naturalTranslate)
          return { x: position.x - base.x, y: position.y - base.y, z: position.z - base.z }
        }
        let fromPosition =
          hasActiveOffset || frames[0].translate === undefined
            ? activeOffset
            : resolveTranslate(String(frames[0].translate), direction === 'entrance' && additive)
        let toPosition =
          frames[1].translate === undefined
            ? { x: 0, y: 0, z: 0 }
            : additive
              ? (() => {
                  let delta = resolveTranslate(String(frames[1].translate), true)
                  return {
                    x: fromPosition.x + delta.x,
                    y: fromPosition.y + delta.y,
                    z: fromPosition.z + delta.z,
                  }
                })()
              : resolveTranslate(String(frames[1].translate), false)
        let axesToAnimate = (['x', 'y', 'z'] as const).filter(
          (axis) => fromPosition[axis] !== 0 || toPosition[axis] !== 0,
        )
        if (!axesToAnimate.length) axesToAnimate = ['x']
        for (let axis of axesToAnimate) {
          let claim = registration.claim(axis, direction === 'exit' ? 'exit' : 'animation')
          if (!claim) continue
          let playback = createNativeAnimationPlayback(
            node,
            axis,
            fromPosition[axis],
            toPosition[axis],
            options,
          )
          claim.start(playback.backend)
          releases.push(() => claim.release())
          animations.push(playback.animation)
        }
      } else if (registration) {
        let playback = registration.playStyle(property, frames, options)
        releases.push(playback.stop)
        animations.push(playback.animation)
      } else {
        animations.push(node.animate(frames, options))
      }
      if (immediate) {
        for (let animation of animations.slice(firstAnimation)) animation.finish()
      }
    }
    // Timing-only exits still retain the element for the configured duration.
    if (
      properties.size === 0 &&
      (direction !== 'exit' || config.duration !== 0 || (config.delay ?? 0) > 0)
    ) {
      let animation = node.animate([{}, {}], {
        duration: config.duration ?? 150,
        easing: config.easing,
        delay: config.delay,
        composite: config.composite,
      })
      animations.push(animation)
      releases.push(() => animation.cancel())
    }
  } catch (error) {
    for (let release of releases) release()
    for (let animation of animations) animation.cancel()
    registration?.dispose()
    throw error
  }
  let state = {
    animations,
    // Capture before other removal listeners can replace Animation.finished by cancelling playback.
    finished: Promise.allSettled(animations.map((animation) => animation.finished)),
    properties: animatedProperties,
    stop() {
      for (let release of releases) release()
      if (!registration) for (let animation of animations) animation.cancel()
      registration?.dispose()
    },
  }
  animatingNodes.set(node, state)
  void state.finished.then(() => {
    if (animatingNodes.get(node) === state && direction !== 'exit') {
      state.stop()
      animatingNodes.delete(node)
    }
  })
  return state
}

type PendingExitAnimation = {
  config: AnimateMixinConfig
  from?: Keyframe
  cancel(capture?: boolean): void
  waitForFinish(signal: AbortSignal): Promise<void>
}

function createPendingExitAnimation(
  node: Element,
  state: AnimationState,
  config: AnimateMixinConfig,
): PendingExitAnimation {
  let wasConnected = node.isConnected
  let cancelled = false
  let retentionSignal: AbortSignal | undefined
  let abort = () => pending.cancel(true)
  let pending: PendingExitAnimation = {
    config,
    cancel(capture = false) {
      if (cancelled) return
      cancelled = true
      retentionSignal?.removeEventListener('abort', abort)
      if (capture) pending.from = captureAnimation(node)
      else {
        state.stop()
        if (animatingNodes.get(node) === state) animatingNodes.delete(node)
      }
    },
    async waitForFinish(signal) {
      retentionSignal = signal
      if (signal.aborted || (wasConnected && !node.isConnected)) {
        pending.cancel(true)
        return
      }
      // Keep cleanup active after playback while another mixin still retains the node.
      signal.addEventListener('abort', abort, { once: true })
      await new Promise<void>((resolve) => {
        let settle = () => {
          signal.removeEventListener('abort', settle)
          resolve()
        }
        signal.addEventListener('abort', settle, { once: true })
        void state.finished.then(settle, settle)
      })
    },
  }
  return pending
}

function shouldSkipInitialEntrance(
  event: { key?: unknown; parent: ParentNode },
  config: AnimateMixinConfig,
): boolean {
  if (config.initial !== false) return false
  if (event.key == null) return false
  let seenForParent = initialEntranceSeenByParent.get(event.parent)
  if (!seenForParent) {
    seenForParent = new Set<unknown>()
    initialEntranceSeenByParent.set(event.parent, seenForParent)
  }
  if (seenForParent.has(event.key)) return false
  seenForParent.add(event.key)
  return true
}

const animateEntranceMixin = createMixin<Element, [config: AnimationConfig], ElementProps>(
  (handle) => {
    let currentConfig: AnimationConfig = true
    let active: { node: Element; state: AnimationState } | undefined

    handle.addEventListener('insert', (event) => {
      let node = event.node
      let current = animatingNodes.get(node)
      if (current?.animations.some((animation) => animation.playState === 'running')) {
        return
      }

      let config = resolveEnterConfig(currentConfig)
      if (!config) return
      if (shouldSkipInitialEntrance(event, config)) return
      active = { node, state: startAnimation(node, config, 'entrance') }
    })

    handle.addEventListener('remove', () => {
      if (!active) return
      let { node, state } = active
      active = undefined
      if (animatingNodes.get(node) === state) {
        state.stop()
        animatingNodes.delete(node)
      }
    })

    return (config) => {
      currentConfig = config
      return handle.element
    }
  },
  { ssr: false },
)

const animateExitMixin = createMixin<Element, [config: AnimateExitConfig<Element>], ElementProps>(
  (handle) => {
    let currentConfig: AnimateExitConfig<Element> = true
    let node: Element | null = null
    let pendingExit: PendingExitAnimation | undefined

    handle.addEventListener('beforeUpdate', () => {
      pendingExit?.cancel(true)
    })

    handle.addEventListener('insert', (event) => {
      node = event.node
    })

    handle.addEventListener('reclaimed', (event) => {
      node = event.node
      let exitConfig = pendingExit?.config
      pendingExit?.cancel(true)
      let from = pendingExit?.from ?? captureAnimation(node)
      pendingExit = undefined
      if (from) {
        let config =
          (typeof currentConfig === 'function' ? exitConfig : resolveEnterConfig(currentConfig)) ??
          DEFAULT_ENTER
        startAnimation(node, config, 'reclaim', from)
      }
    })

    handle.addEventListener('beforeRemove', (event) => {
      if (!node) return
      pendingExit?.cancel()
      pendingExit = undefined
      try {
        let config = resolveExitConfig(currentConfig, node)
        if (!config) return
        let from = captureAnimation(node)
        // Start during removal so layout measurements include immediate and negative-delay effects.
        let state = startAnimation(node, config, 'exit', from)
        let exit = createPendingExitAnimation(node, state, config)
        pendingExit = exit
        event.persistNode((signal) => exit.waitForFinish(signal))
      } catch (error) {
        // Preserve persistence callback error handling when exit setup fails.
        event.persistNode(() => {
          throw error
        })
      }
    })

    handle.addEventListener('remove', () => {
      pendingExit?.cancel()
      pendingExit = undefined
    })

    return (config) => {
      currentConfig = config
      return handle.element
    }
  },
  { ssr: false },
)

/**
 * Animates an element when it is inserted into the DOM.
 * Can share an element with layout, drag and exit mixins. Use `translate` for
 * position animation that drag can take over; `transform` plays independently.
 *
 * @param config Entrance animation configuration.
 * @returns A mixin descriptor for the target element.
 */
export function animateEntrance<target extends EventTarget = Element>(
  config: AnimationConfig = true,
): MixinDescriptor<target, [AnimationConfig], ElementProps> {
  return animateEntranceMixin(config) as unknown as MixinDescriptor<
    target,
    [AnimationConfig],
    ElementProps
  >
}

/**
 * Animates an element when it is removed from the DOM.
 * Removal during entrance starts the configured exit from the current appearance. Can share
 * an element with entrance, layout and drag mixins.
 *
 * @param config Exit animation configuration or callback evaluated at removal time.
 * @returns A mixin descriptor for the target element.
 */
export function animateExit<target extends EventTarget = Element>(
  config: AnimateExitConfig<target> = true,
): MixinDescriptor<target, [AnimateExitConfig<target>], ElementProps> {
  return animateExitMixin(config as AnimateExitConfig<Element>) as unknown as MixinDescriptor<
    target,
    [AnimateExitConfig<target>],
    ElementProps
  >
}

// Resolve the existing CSS translate syntax against the host's border box. This
// slow path runs at animation boundaries, never during pointer tracking.
function resolveTranslation(node: HTMLElement, text: string) {
  if (!text || text === 'none') return { x: 0, y: 0, z: 0 }
  let parts = translateParts(text)
  let reference = node.ownerDocument.createElement('div')
  let point = node.ownerDocument.createElement('div')
  reference.style.cssText = `position:fixed;visibility:hidden;pointer-events:none;contain:strict;left:0;top:0;width:${node.offsetWidth}px;height:${node.offsetHeight}px;`
  let computed = getComputedStyle(node)
  reference.style.fontSize = computed.fontSize
  for (let name of computed)
    if (name.startsWith('--')) reference.style.setProperty(name, computed.getPropertyValue(name))
  point.style.cssText = 'position:absolute;width:0;height:0;'
  point.style.left = parts[0] ?? '0px'
  point.style.top = parts[1] ?? '0px'
  reference.append(point)
  node.ownerDocument.body.append(reference)
  try {
    let resolved = getComputedStyle(point)
    let x = parseFloat(resolved.left)
    let y = parseFloat(resolved.top)
    point.style.left = parts[2]
    let z = parseFloat(getComputedStyle(point).left)
    return { x, y, z }
  } finally {
    reference.remove()
  }
}

function translateParts(text: string): [string, string, string] {
  if (!text || text === 'none') return ['0px', '0px', '0px']
  let parts: string[] = []
  let part = ''
  let depth = 0
  for (let char of text) {
    if (char === '(') depth++
    if (char === ')') depth--
    if (/\s/.test(char) && depth === 0) {
      if (part) parts.push(part)
      part = ''
    } else part += char
  }
  if (part) parts.push(part)
  return [parts[0] ?? '0px', parts[1] ?? '0px', parts[2] ?? '0px']
}
