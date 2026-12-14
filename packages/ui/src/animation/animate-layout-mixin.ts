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

const layoutKeys = ['layoutX', 'layoutY', 'layoutScaleX', 'layoutScaleY'] as const
const layoutIdle: Record<(typeof layoutKeys)[number], number> = {
  layoutX: 0,
  layoutY: 0,
  layoutScaleX: 1,
  layoutScaleY: 1,
}

const projections = new WeakSet<AnimationHost>()
function ensureProjection(host: AnimationHost) {
  if (projections.has(host)) return
  projections.add(host)
  host.defineValues({ ...layoutIdle })
}

function buildProjectionTransform(x: number, y: number, scaleX: number, scaleY: number): string {
  let transform = ''
  if (x || y) transform = `translate3d(${x}px, ${y}px, 0)`
  if (scaleX !== 1 || scaleY !== 1) {
    transform += transform ? ' ' : ''
    transform += `scale(${scaleX}, ${scaleY})`
  }
  return transform || 'none'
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
      ensureProjection(registration.host)
    }

    function cancel() {
      let activeReleases = releases
      releases = []
      animations = []
      for (let release of activeReleases) release()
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
        let idle = layoutIdle[key]
        if (registration.read(key) === idle) continue
        let claim = registration.claim(key, 'animation')
        claim?.set(idle)
        claim?.release()
      }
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
      ensureProjection(registration.host)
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
      function startProjection(
        values: Record<(typeof layoutKeys)[number], number>,
        origin: string,
        duration: number,
        easing: string,
      ) {
        let invert = buildProjectionTransform(
          values.layoutX,
          values.layoutY,
          values.layoutScaleX,
          values.layoutScaleY,
        )
        if (invert === 'none') return
        let animation = htmlNode.animate(
          [
            { transform: invert, transformOrigin: origin },
            { transform: 'none', transformOrigin: origin },
          ],
          { duration, easing, composite: 'replace', fill: 'both' },
        )
        let retargeting = false
        let stopped = false
        let stoppedProgress = 0
        let stoppedLocalTime = 0
        function progress() {
          return stopped ? stoppedProgress : (animation.effect?.getComputedTiming().progress ?? 0)
        }
        function sampleKey(key: (typeof layoutKeys)[number]) {
          let from = values[key]
          let to = layoutIdle[key]
          return from + (to - from) * progress()
        }
        function stopAnimation() {
          if (stopped) return
          let timing = animation.effect?.getComputedTiming()
          stoppedProgress = timing?.progress ?? 0
          stoppedLocalTime = Number(timing?.localTime ?? 0)
          stopped = true
          animation.cancel()
        }
        function onStolen(stolenKey: (typeof layoutKeys)[number]) {
          if (retargeting) return
          retargeting = true
          let activeDuration = Number(
            animation.effect?.getComputedTiming().activeDuration ?? duration,
          )
          let remaining = Math.max(0, activeDuration - stoppedLocalTime)
          let next: Record<(typeof layoutKeys)[number], number> = {
            layoutX: stolenKey === 'layoutX' ? 0 : sampleKey('layoutX'),
            layoutY: stolenKey === 'layoutY' ? 0 : sampleKey('layoutY'),
            layoutScaleX: stolenKey === 'layoutScaleX' ? 1 : sampleKey('layoutScaleX'),
            layoutScaleY: stolenKey === 'layoutScaleY' ? 1 : sampleKey('layoutScaleY'),
          }
          cancel()
          if (
            remaining > 0 &&
            (next.layoutX || next.layoutY || next.layoutScaleX !== 1 || next.layoutScaleY !== 1)
          ) {
            startProjection(next, origin, remaining, easing)
          } else {
            clearLayoutState()
          }
        }
        let claims: Array<{
          key: (typeof layoutKeys)[number]
          claim: NonNullable<ReturnType<NonNullable<typeof registration>['claim']>>
        }> = []
        for (let key of layoutKeys) {
          let claim = registration?.claim(key, 'animation', () => onStolen(key))
          if (claim) claims.push({ key, claim })
        }
        if (!claims.length) {
          stopAnimation()
          return
        }
        for (let { key, claim } of claims) {
          claim.start({
            sample: () => sampleKey(key),
            stop: stopAnimation,
            finished: animation.finished,
          })
          releases.push(() => claim.release())
        }
        animations = [animation]
        let active = animations
        Promise.allSettled(active.map((item) => item.finished))
          .then(() => {
            if (animations !== active) return
            cancel()
            clearProjectionStyles()
            clearLayoutState()
          })
          .catch(() => {})
      }

      projectionOrigin = layoutConfig.size === false ? 0 : 0.5
      let origin = `${projectionOrigin * 100}% ${projectionOrigin * 100}%`
      let duration = layoutConfig.duration ?? DEFAULT_DURATION
      let easing = layoutConfig.easing ?? DEFAULT_EASING
      animationTarget = latest
      snapshot = null
      startProjection(
        {
          layoutX: targetDelta.x.translate,
          layoutY: targetDelta.y.translate,
          layoutScaleX: layoutConfig.size === false ? 1 : targetDelta.x.scale,
          layoutScaleY: layoutConfig.size === false ? 1 : targetDelta.y.scale,
        },
        origin,
        duration,
        easing,
      )
    }

    handle.addEventListener('remove', () => {
      cancelMeasurement?.()
      cancelMeasurement = undefined
      cancel()
      clearLayoutState()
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
