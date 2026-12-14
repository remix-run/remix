interface AnimationBackend {
  sample(): number
  stop(): void
  pause?(): void
  resume?(): void
  finished: Promise<unknown>
}

type Priority = 'animation' | 'gesture' | 'exit'
const priorityOrder: Record<Priority, number> = { animation: 0, gesture: 1, exit: 2 }
type AnimationValueKey = 'x' | 'y' | 'z' | 'layoutX' | 'layoutY' | 'layoutScaleX' | 'layoutScaleY'
type PositionAxis = 'x' | 'y' | 'z'

const hosts = new WeakMap<HTMLElement, ReturnType<typeof createHost>>()

interface Owner {
  token: symbol
  priority: Priority
  cancel?: () => void
}
type ValueState =
  | { status: 'idle'; owner?: undefined }
  | { status: 'claimed'; owner: Owner }
  | { status: 'playing' | 'paused'; owner: Owner; backend: AnimationBackend }

function createAnimatedValue(render: (value: number, active: boolean) => void, initial = 0) {
  let current = initial
  let state: ValueState = { status: 'idle' }
  let playbacks = 0
  function read() {
    return state.status === 'playing' || state.status === 'paused'
      ? state.backend.sample()
      : current
  }
  function write(value: number) {
    current = value
    render(value, playbacks > 0)
  }
  function stop(replaced = false) {
    let previous = state
    if (!previous.owner) return
    let value = read()
    state = { status: 'idle' }
    if (previous.status === 'playing' || previous.status === 'paused') previous.backend.stop()
    write(value)
    if (replaced) previous.owner.cancel?.()
  }
  return {
    read,
    isOwnedByOther(token: symbol) {
      return state.owner !== undefined && state.owner.token !== token
    },
    release(token: symbol) {
      if (state.owner?.token === token) stop()
    },
    pause(token: symbol) {
      if (state.status === 'playing' && state.owner.token === token && state.backend.pause) {
        state.backend.pause()
        state.status = 'paused'
      }
    },
    resume(token: symbol) {
      if (state.status === 'paused' && state.owner.token === token) {
        state.backend.resume?.()
        state.status = 'playing'
      }
    },
    track() {
      playbacks++
      render(current, true)
      let activity: 'active' | 'released' = 'active'
      return () => {
        if (activity === 'released') return
        activity = 'released'
        playbacks--
        render(current, playbacks > 0)
      }
    },
    claim(token: symbol, priority: Priority, cancel?: () => void) {
      if (state.owner && priorityOrder[priority] < priorityOrder[state.owner.priority]) return
      stop(true)
      let owner: Owner = { token, priority, cancel }
      state = { status: 'claimed', owner }
      return {
        read,
        set(value: number) {
          if (state.owner === owner) write(value)
        },
        start(backend: AnimationBackend) {
          if (state.owner !== owner) {
            backend.stop()
            return
          }
          state = { status: 'playing', owner, backend }
          void backend.finished
            .then(() => {
              if (
                (state.status === 'playing' || state.status === 'paused') &&
                state.owner === owner &&
                state.backend === backend
              )
                stop()
            })
            .catch(() => {})
        },
        release() {
          if (state.owner === owner) stop()
        },
      }
    },
  }
}

function axisTranslate(axis: PositionAxis, value: number) {
  if (axis === 'x') return `${value}px 0px`
  if (axis === 'y') return `0px ${value}px`
  return `0px 0px ${value}px`
}

function createHost(node: HTMLElement) {
  let count = 0
  let originalTranslate = node.style.translate
  let translatePriority = node.style.getPropertyPriority('translate')
  let rendered = { x: 0, y: 0, z: 0 }
  let playingAxes = new Set<string>()
  let ownedTranslate: string | undefined
  let stylePlaybacks = new Map<string, { owner: symbol; animation: Animation }>()
  let values = new Map<string, ReturnType<typeof createAnimatedValue>>()

  function setStyle(property: string, value: string, priority = '') {
    if (
      node.style.getPropertyValue(property) !== value ||
      node.style.getPropertyPriority(property) !== priority
    )
      node.style.setProperty(property, value, priority)
  }

  function renderTranslate() {
    let rx = playingAxes.has('x') ? 0 : rendered.x
    let ry = playingAxes.has('y') ? 0 : rendered.y
    let rz = playingAxes.has('z') ? 0 : rendered.z
    if (rx || ry || rz) {
      let value = rz ? `${rx}px ${ry}px ${rz}px` : `${rx}px ${ry}px`
      setStyle('translate', value, translatePriority)
      ownedTranslate = node.style.translate
    } else if (node.style.translate === ownedTranslate) {
      setStyle('translate', originalTranslate, translatePriority)
      ownedTranslate = undefined
    }
  }

  function defineValues<key extends AnimationValueKey>(
    target: Record<key, number>,
    onChange?: (active: boolean) => void,
  ) {
    let playing = new Set<string>()
    for (let key in target) {
      if (values.has(key)) throw new Error(`Animation value already registered: ${key}`)
      let initial = target[key]
      let value = createAnimatedValue((current, active) => {
        target[key] = current
        if (active) playing.add(key)
        else playing.delete(key)
        onChange?.(playing.size > 0)
      }, initial)
      values.set(key, value)
    }
  }

  for (let axis of ['x', 'y', 'z'] as const) {
    let value = createAnimatedValue((current, active) => {
      rendered[axis] = current
      if (active) playingAxes.add(axis)
      else playingAxes.delete(axis)
      renderTranslate()
    }, 0)
    values.set(axis, value)
  }

  function trackPlayback(key: string) {
    return values.get(key)?.track()
  }

  return {
    trackPlayback,
    defineValues,
    retain() {
      count++
      let owner = Symbol('animation feature')
      let state: 'active' | 'disposing' | 'disposed' = 'active'
      function stop() {
        for (let [property, playback] of stylePlaybacks) {
          if (playback.owner !== owner) continue
          playback.animation.cancel()
          stylePlaybacks.delete(property)
        }
        for (let channel of values.values()) channel.release(owner)
      }
      let host = this
      return {
        host,
        read(key: AnimationValueKey) {
          return values.get(key)?.read() ?? 0
        },
        isOwnedByOther(key: AnimationValueKey) {
          return values.get(key)?.isOwnedByOther(owner) ?? false
        },
        claim(key: AnimationValueKey, priority: Priority, cancel?: () => void) {
          if (state !== 'active') return
          return values.get(key)?.claim(owner, priority, cancel)
        },
        playStyle(property: string, frames: Keyframe[], options: KeyframeAnimationOptions) {
          if (state !== 'active') throw new Error('Animation owner disposed')
          let previous = stylePlaybacks.get(property)
          if (previous) {
            let current = getComputedStyle(node).getPropertyValue(
              property.includes('-')
                ? property
                : property.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`),
            )
            previous.animation.cancel()
            if (frames[0][property] === undefined)
              frames = [{ ...frames[0], [property]: current }, ...frames.slice(1)]
          }
          let animation = node.animate(frames, options)
          let token = { owner, animation }
          stylePlaybacks.set(property, token)
          return {
            animation,
            stop() {
              if (stylePlaybacks.get(property) !== token) return
              animation.cancel()
              stylePlaybacks.delete(property)
            },
          }
        },
        pause() {
          for (let channel of values.values()) channel.pause(owner)
        },
        resume() {
          for (let channel of values.values()) channel.resume(owner)
        },
        stop,
        dispose() {
          if (state !== 'active') return
          state = 'disposing'
          try {
            stop()
          } finally {
            state = 'disposed'
          }
          count--
          if (count !== 0) return
          if (node.style.translate === ownedTranslate)
            setStyle('translate', originalTranslate, translatePriority)
          hosts.delete(node)
        },
      }
    },
  }
}

export type AnimationHost = ReturnType<typeof createHost>
export function retainAnimationHost(node: HTMLElement) {
  let host = hosts.get(node)
  if (!host) {
    host = createHost(node)
    hosts.set(node, host)
  }
  return host.retain()
}

export function createNativeAnimationPlayback(
  node: HTMLElement,
  key: PositionAxis,
  from: number,
  to: number,
  options: KeyframeAnimationOptions,
) {
  let host = hosts.get(node)
  if (!host) throw new Error('Animation host not retained')
  let animation = node.animate(
    [{ translate: axisTranslate(key, from) }, { translate: axisTranslate(key, to) }],
    {
      ...options,
      composite: 'add',
      fill: 'both',
    },
  )
  let releasePlayback = host.trackPlayback(key)
  let backend: AnimationBackend = {
    sample() {
      return from + (to - from) * (animation.effect?.getComputedTiming().progress ?? 0)
    },
    stop() {
      animation.cancel()
      releasePlayback?.()
    },
    finished: animation.finished,
  }
  return { animation, backend }
}
