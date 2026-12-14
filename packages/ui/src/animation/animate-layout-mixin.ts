import { createMixin } from '@remix-run/component'
import type { ElementProps, LayoutAnimationConfig, MixinDescriptor } from '@remix-run/component'

import { retainAnimationHost } from './animation-host.ts'
import type { AnimationHost } from './animation-host.ts'

import {
  rebaseLayout,
  measureTransformSpace,
  measureUntransformed,
  resetTransforms,
} from './layout-measurement.ts'

const layoutTransform =
  'translate3d(calc(var(--rmx-animation-layout-x) * 1px), calc(var(--rmx-animation-layout-y) * 1px), 0) scale(var(--rmx-animation-layout-scale-x), var(--rmx-animation-layout-scale-y))'

const layoutKeys = ['layoutX', 'layoutY', 'layoutScaleX', 'layoutScaleY'] as const
const layoutProperties: Record<(typeof layoutKeys)[number], string> = {
  layoutX: '--rmx-animation-layout-x',
  layoutY: '--rmx-animation-layout-y',
  layoutScaleX: '--rmx-animation-layout-scale-x',
  layoutScaleY: '--rmx-animation-layout-scale-y',
}

const projections = new WeakMap<AnimationHost, ReturnType<typeof createProjection>>()
function projection(host: AnimationHost) {
  let value = projections.get(host)
  if (!value) projections.set(host, (value = createProjection(host)))
  return value
}

function createProjection(host: AnimationHost) {
  let values = { layoutX: 0, layoutY: 0, layoutScaleX: 1, layoutScaleY: 1 }
  let origin: string | undefined
  let detach: (() => void) | undefined
  let active = false
  function render() {
    if (
      active ||
      values.layoutX ||
      values.layoutY ||
      values.layoutScaleX !== 1 ||
      values.layoutScaleY !== 1
    ) {
      host.setTransform(
        0,
        layoutTransform,
        origin,
        detach
          ? () => {
              let callback = detach
              detach = undefined
              callback?.()
            }
          : undefined,
      )
    } else host.removeTransform(0)
  }
  host.defineValues(values, (playing) => {
    if (
      active === playing &&
      !values.layoutX &&
      !values.layoutY &&
      values.layoutScaleX === 1 &&
      values.layoutScaleY === 1
    )
      return
    active = playing
    render()
  })
  return {
    setOrigin(value: string | undefined, detachTransform?: () => void) {
      if (origin === value && detach === detachTransform) return
      origin = value
      detach = detachTransform
      render()
    },
  }
}

type LayoutConfig = true | false | null | undefined | LayoutAnimationConfig

type Axis = { min: number; max: number }
type Box = { x: Axis; y: Axis }
type AxisDelta = { translate: number; scale: number }
type Delta = { x: AxisDelta; y: AxisDelta }

const DEFAULT_DURATION = 200
const DEFAULT_EASING = 'ease-out'
const SCALE_PRECISION = 0.0001
const TRANSLATE_PRECISION = 0.01

function createAxisDelta(): AxisDelta {
  return { translate: 0, scale: 1 }
}

function createDelta(): Delta {
  return { x: createAxisDelta(), y: createAxisDelta() }
}

function mix(from: number, to: number, progress: number): number {
  return from + (to - from) * progress
}

function isNear(value: number, target: number, threshold: number): boolean {
  return Math.abs(value - target) <= threshold
}

function calcLength(axis: Axis): number {
  return axis.max - axis.min
}

function calcAxisDelta(delta: AxisDelta, source: Axis, target: Axis, origin: number = 0.5): void {
  let sourceOriginPoint = mix(source.min, source.max, origin)

  let sourceLength = calcLength(source)
  let targetLength = calcLength(target)
  delta.scale = sourceLength !== 0 ? targetLength / sourceLength : 1

  let targetOriginPoint = mix(target.min, target.max, origin)
  delta.translate = targetOriginPoint - sourceOriginPoint

  if (isNear(delta.scale, 1, SCALE_PRECISION) || Number.isNaN(delta.scale)) {
    delta.scale = 1
  }
  if (isNear(delta.translate, 0, TRANSLATE_PRECISION) || Number.isNaN(delta.translate)) {
    delta.translate = 0
  }
}

function calcBoxDelta(delta: Delta, source: Box, target: Box, layoutConfig: LayoutAnimationConfig) {
  let origin = layoutConfig.size === false ? 0 : 0.5
  calcAxisDelta(delta.x, source.x, target.x, origin)
  calcAxisDelta(delta.y, source.y, target.y, origin)
}

function rectToBox(rect: DOMRect): Box {
  return {
    x: { min: rect.left, max: rect.right },
    y: { min: rect.top, max: rect.bottom },
  }
}

function measureNaturalBox(node: HTMLElement): Box {
  return rectToBox(measureUntransformed(node))
}

function resolveLayoutConfig(config: LayoutConfig): LayoutAnimationConfig | null {
  if (!config) return null
  if (config === true) return {}
  return config
}

function isVisualDeltaZero(delta: Delta, layoutConfig: LayoutAnimationConfig): boolean {
  return (
    isNear(delta.x.translate, 0, TRANSLATE_PRECISION) &&
    isNear(delta.y.translate, 0, TRANSLATE_PRECISION) &&
    (layoutConfig.size === false ||
      (isNear(delta.x.scale, 1, SCALE_PRECISION) && isNear(delta.y.scale, 1, SCALE_PRECISION)))
  )
}

function isTargetBoxSame(source: Box, target: Box, layoutConfig: LayoutAnimationConfig): boolean {
  return (
    isNear(source.x.min, target.x.min, TRANSLATE_PRECISION) &&
    isNear(source.y.min, target.y.min, TRANSLATE_PRECISION) &&
    (layoutConfig.size === false ||
      (isNear(source.x.max, target.x.max, TRANSLATE_PRECISION) &&
        isNear(source.y.max, target.y.max, TRANSLATE_PRECISION)))
  )
}

// Nodes at the same depth cannot be each other's ancestors. Reset and read
// that group together, then restore it before measuring descendants.
export function measureUntransformedBatch(
  nodes: Iterable<HTMLElement>,
  read: (node: HTMLElement, rect: DOMRect) => () => void,
) {
  let groups = new Map<number, HTMLElement[]>()
  for (let node of nodes) {
    let depth = 0
    for (let parent = node.parentElement; parent; parent = parent.parentElement) depth++
    let group = groups.get(depth)
    if (group) group.push(node)
    else groups.set(depth, [node])
  }
  for (let [, group] of [...groups].sort(([a], [b]) => a - b)) {
    let restores: Array<() => void> = []
    let writes: Array<() => void> = []
    try {
      for (let node of group) restores.push(resetTransforms(node))
      for (let node of group) writes.push(read(node, node.getBoundingClientRect()))
    } finally {
      for (let restore of restores) restore()
      // Flush restored inline styles before writes start custom-property WAAPI
      // animations so WebKit does not drop active var() CSS transitions.
      for (let node of group) void getComputedStyle(node).transform
    }
    // Descendants must measure the projection just applied to their ancestors.
    for (let write of writes) write()
  }
}

type LayoutRead = (rect: DOMRect) => () => void
type LayoutBatch = Map<HTMLElement, Map<symbol, LayoutRead>>
const pendingMeasurements = new WeakMap<Document, LayoutBatch>()

function flushLayoutMeasurements(pending: LayoutBatch) {
  measureUntransformedBatch(pending.keys(), (node, rect) => {
    let writes = [...(pending.get(node)?.values() ?? [])].map((read) => read(rect))
    return () => {
      for (let write of writes) write()
    }
  })
}

const animateLayoutMixin = createMixin<Element, [config?: LayoutConfig], ElementProps>(
  (handle) => {
    let snapshot: Box | null = null
    let currentConfig: LayoutConfig = true
    let animations: Animation[] = []
    let releases: Array<() => void> = []
    let registration: ReturnType<typeof retainAnimationHost> | undefined
    let projectionOrigin = 0.5
    let measurementKey = Symbol('layout measurement')
    let cancelMeasurement: (() => void) | undefined

    function attach(node: HTMLElement) {
      registration ??= retainAnimationHost(node)
      projection(registration.host)
    }

    function cancel() {
      for (let release of releases) release()
      releases = []
      animations = []
    }

    function projectedBox(node: HTMLElement) {
      let box = measureNaturalBox(node)
      if (!registration) return box
      let space = measureTransformSpace(node)
      let projected = space.toClient({
        x: registration.read('layoutX'),
        y: registration.read('layoutY'),
      })
      for (let axis of ['x', 'y'] as const) {
        let position = projected[axis]
        let scale = registration.read(axis === 'x' ? 'layoutScaleX' : 'layoutScaleY')
        let length = calcLength(box[axis])
        box[axis].min += position + (1 - scale) * projectionOrigin * length
        box[axis].max = box[axis].min + length * scale
      }
      return box
    }
    let animationTarget: Box | null = null

    let clearActiveAnimationState = () => {
      animations = []
      animationTarget = null
    }

    let clearLayoutState = () => {
      clearActiveAnimationState()
      snapshot = null
    }

    let clearProjectionStyles = () => {
      if (!registration) return
      for (let key of layoutKeys) {
        let idle = key.includes('Scale') ? 1 : 0
        if (registration.read(key) === idle) continue
        let claim = registration.claim(key, 'animation')
        claim?.set(idle)
        claim?.release()
      }
      projection(registration.host).setOrigin(undefined)
    }

    handle.addEventListener('insert', ({ node }) => {
      if (node instanceof HTMLElement) attach(node)
    })

    handle.addEventListener('beforeUpdate', (event) => {
      let layoutConfig = resolveLayoutConfig(currentConfig)
      if (!layoutConfig) return
      let htmlNode = event.node as HTMLElement
      // Capture the live on-screen position so the next animation can pick up
      // where this one was interrupted if this update changes the target box.
      if (
        animations.some(
          (animation) => animation.playState === 'running' || animation.playState === 'paused',
        )
      ) {
        snapshot = projectedBox(htmlNode)
      } else {
        snapshot = measureNaturalBox(htmlNode)
      }
    })

    handle.addEventListener('commit', (event) => {
      let htmlNode = event.node as HTMLElement
      registration ??= retainAnimationHost(htmlNode)
      projection(registration.host)
      let layoutConfig = resolveLayoutConfig(currentConfig)
      cancelMeasurement?.()
      let document = htmlNode.ownerDocument
      let pending = pendingMeasurements.get(document)
      if (!pending) {
        pending = new Map()
        pendingMeasurements.set(document, pending)
        let batch = pending
        handle.queueTask(() => {
          pendingMeasurements.delete(document)
          flushLayoutMeasurements(batch)
        })
      }
      let batch = pending
      let readers = batch.get(htmlNode)
      if (!readers) batch.set(htmlNode, (readers = new Map()))
      let group = readers
      cancelMeasurement = () => {
        group.delete(measurementKey)
        if (!group.size && batch.get(htmlNode) === group) batch.delete(htmlNode)
      }
      group.set(measurementKey, (rect) => {
        let latest = rectToBox(rect)
        let space = measureTransformSpace(htmlNode)
        return () => commitProjection(htmlNode, latest, space, layoutConfig)
      })
    })

    function commitProjection(
      htmlNode: HTMLElement,
      latest: Box,
      space: ReturnType<typeof measureTransformSpace>,
      layoutConfig: LayoutAnimationConfig | null,
    ) {
      let runningAnimation = animations.some(
        (animation) => animation.playState === 'running' || animation.playState === 'paused',
      )

      if (runningAnimation && animationTarget && layoutConfig) {
        if (isTargetBoxSame(latest, animationTarget, layoutConfig)) {
          snapshot = null
          return
        }
      }

      // Defensive cleanup for cases where beforeUpdate didn't run (e.g. the
      // mixin was just attached, layoutConfig was disabled this render, or an
      // in-flight animation needs to retarget to a new final box).
      cancel()
      clearActiveAnimationState()
      clearProjectionStyles()

      if (!layoutConfig) {
        clearLayoutState()
        return
      }

      if (!snapshot) {
        snapshot = null
        return
      }

      let targetDelta = createDelta()
      calcBoxDelta(targetDelta, latest, snapshot, layoutConfig)

      if (isVisualDeltaZero(targetDelta, layoutConfig)) {
        snapshot = null
        return
      }

      let local = space.toLocal({ x: targetDelta.x.translate, y: targetDelta.y.translate })
      targetDelta.x.translate = local.x
      targetDelta.y.translate = local.y
      let remaining =
        registration &&
        rebaseLayout(registration.host, targetDelta.x.translate, targetDelta.y.translate)
      if (remaining) {
        targetDelta.x.translate = remaining.x
        targetDelta.y.translate = remaining.y
      }
      projectionOrigin = layoutConfig.size === false ? 0 : 0.5
      let origin = `${projectionOrigin * 100}% ${projectionOrigin * 100}%`

      let duration = layoutConfig.duration ?? DEFAULT_DURATION
      let easing = layoutConfig.easing ?? DEFAULT_EASING
      let values = {
        layoutX: targetDelta.x.translate,
        layoutY: targetDelta.y.translate,
        layoutScaleX: layoutConfig.size === false ? 1 : targetDelta.x.scale,
        layoutScaleY: layoutConfig.size === false ? 1 : targetDelta.y.scale,
      }
      let targets = { layoutX: 0, layoutY: 0, layoutScaleX: 1, layoutScaleY: 1 }
      let claims: Array<{
        key: (typeof layoutKeys)[number]
        claim: NonNullable<ReturnType<NonNullable<typeof registration>['claim']>>
      }> = []
      for (let key of layoutKeys) {
        let claim = registration?.claim(key, 'animation', cancel)
        if (claim) claims.push({ key, claim })
      }
      if (!claims.length) {
        snapshot = null
        return
      }
      let fromFrame: Keyframe = {}
      let toFrame: Keyframe = {}
      for (let { key } of claims) {
        fromFrame[layoutProperties[key]] = values[key]
        toFrame[layoutProperties[key]] = targets[key]
      }
      let animation = htmlNode.animate(
        [
          { ...fromFrame, transform: layoutTransform, transformOrigin: origin },
          { ...toFrame, transform: layoutTransform, transformOrigin: origin },
        ],
        { duration, easing, composite: 'replace', fill: 'both' },
      )
      // WebKit drops running CSS transitions on var() properties when inline styles mutate
      // alongside a custom-property WAAPI animation, so keep transform in keyframes unless
      // another transform layer composes on this host.
      let detachTransform = () => {
        if (animation.effect instanceof KeyframeEffect)
          animation.effect.setKeyframes([fromFrame, toFrame])
      }
      registration && projection(registration.host).setOrigin(origin, detachTransform)
      let trackReleases = claims.map(({ key }) => registration?.host.trackPlayback(key))
      let activeOwners = claims.length
      function stopAnimation() {
        if (--activeOwners > 0) return
        animation.cancel()
        for (let release of trackReleases) release?.()
      }
      for (let { key, claim } of claims) {
        let from = values[key]
        let to = targets[key]
        claim.start({
          sample() {
            return from + (to - from) * (animation.effect?.getComputedTiming().progress ?? 0)
          },
          stop: stopAnimation,
          finished: animation.finished,
        })
        releases.push(() => claim.release())
      }
      animations = [animation]
      let active = animations
      animationTarget = latest
      snapshot = null
      Promise.allSettled(active.map((animation) => animation.finished))
        .then(() => {
          if (animations !== active) return
          // Release only this projection's playbacks; gesture and presence owners survive.
          cancel()
          clearProjectionStyles()
          clearLayoutState()
        })
        .catch(() => {})
    }

    handle.addEventListener('remove', () => {
      cancelMeasurement?.()
      cancelMeasurement = undefined
      cancel()
      clearLayoutState()
      registration && projection(registration.host).setOrigin(undefined)
      registration?.dispose()
      registration = undefined
    })

    return (config = true) => {
      currentConfig = config
      return handle.element
    }
  },
  { ssr: false },
)

/**
 * Animates layout changes for an element using FLIP-style transforms.
 * Can share an element with entrance, exit and drag mixins. Layout changes
 * during a drag preserve the held position.
 *
 * @param config Layout animation configuration.
 * @returns A mixin descriptor for the target element.
 */
export function animateLayout<target extends EventTarget = Element>(
  config: LayoutConfig = true,
): MixinDescriptor<target, [LayoutConfig?], ElementProps> {
  return animateLayoutMixin(config) as unknown as MixinDescriptor<
    target,
    [LayoutConfig?],
    ElementProps
  >
}
