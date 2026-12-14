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

const hosts = new WeakMap<HTMLElement, ReturnType<typeof createHost>>()
const registered = new Set<string>()
function valueProperty(key: string) {
  return `--rmx-animation-${key.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)}`
}
const baseTransformName = '--rmx-animation-base-transform'
function register(name: string, syntax = '<number>', initialValue = '0') {
  if (registered.has(name)) return
  CSS.registerProperty({ name, syntax, inherits: false, initialValue })
  registered.add(name)
}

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
    write(value)
    if (previous.status === 'playing' || previous.status === 'paused') previous.backend.stop()
    if (replaced) previous.owner.cancel?.()
  }
  return {
    read,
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

function formatTranslate(parts: [string, string, string]) {
  return parts
    .map((part, index) => `calc(${part} + var(--rmx-animation-${'xyz'[index]}) * 1px)`)
    .join(' ')
}

function createHost(node: HTMLElement) {
  let count = 0
  let originalTranslate = node.style.translate
  let translatePriority = node.style.getPropertyPriority('translate')
  let originalTransform = node.style.transform
  let transformPriority = node.style.getPropertyPriority('transform')
  let originalOrigin = node.style.transformOrigin
  let originPriority = node.style.getPropertyPriority('transform-origin')
  let baseTransform = 'none'
  let baseTranslate = 'none'
  let translateInitialized = false
  let baseParts: [string, string, string] = ['0px', '0px', '0px']
  let transformUsers = 0
  let rendered = { x: 0, y: 0, z: 0 }
  let activeTranslation = false
  let transformLayers: Array<{ value: string; origin?: string; detach?: () => void } | undefined> =
    []
  let ownedTranslate: string | undefined
  let ownedTransform: string | undefined
  let stylePlaybacks = new Map<string, { owner: symbol; animation: Animation }>()
  let translation = formatTranslate(baseParts)
  let originalVariables = new Map(
    [baseTransformName].map((name) => [name, node.style.getPropertyValue(name)]),
  )
  let values = new Map<string, ReturnType<typeof createAnimatedValue>>()
  function defineValues<key extends AnimationValueKey>(
    rendered: Record<key, number>,
    render: (active: boolean) => void,
  ) {
    let playing = new Set<string>()
    for (let key in rendered) {
      if (values.has(key)) throw new Error(`Animation value already registered: ${key}`)
      let property = valueProperty(key)
      let initial = rendered[key]
      register(property, '<number>', String(initial))
      originalVariables.set(property, node.style.getPropertyValue(property))
      let value = createAnimatedValue((current, active) => {
        rendered[key] = current
        if (current !== initial || node.style.getPropertyValue(property) !== '')
          setStyle(property, String(current))
        if (active) playing.add(key)
        else playing.delete(key)
        render(playing.size > 0)
      }, initial)
      values.set(key, value)
    }
  }
  defineValues(rendered, (active) => {
    activeTranslation = active
    render()
  })
  register(baseTransformName, '<transform-list>', 'translateX(0px)')
  setStyle(valueProperty('x'), '0')
  setStyle(valueProperty('y'), '0')

  function setStyle(property: string, value: string, priority = '') {
    if (
      node.style.getPropertyValue(property) !== value ||
      node.style.getPropertyPriority(property) !== priority
    )
      node.style.setProperty(property, value, priority)
  }

  function render() {
    if (rendered.x || rendered.y || rendered.z || activeTranslation) {
      setStyle('translate', translation, translatePriority)
      ownedTranslate = node.style.translate
    } else if (node.style.translate === ownedTranslate) {
      setStyle('translate', originalTranslate, translatePriority)
      ownedTranslate = undefined
    }
    let layers = transformLayers.filter((layer) => layer !== undefined)
    if (layers.length === 1 && layers[0].detach) {
      if (node.style.transform === ownedTransform) {
        setStyle('transform', originalTransform, transformPriority)
        setStyle('transform-origin', originalOrigin, originPriority)
        ownedTransform = undefined
      }
      return
    }
    for (let layer of layers) {
      if (!layer.detach) continue
      let detach = layer.detach
      layer.detach = undefined
      detach()
    }
    let transform = layers.map((layer) => layer.value).join(' ')
    if (transform) {
      setStyle('transform', transform, transformPriority)
      ownedTransform = node.style.transform
      let origin = layers.find((layer) => layer.origin !== undefined)?.origin
      setStyle('transform-origin', origin ?? originalOrigin, originPriority)
    } else if (node.style.transform === ownedTransform) {
      setStyle('transform', originalTransform, transformPriority)
      setStyle('transform-origin', originalOrigin, originPriority)
      ownedTransform = undefined
    }
  }

  function trackPlayback(key: string) {
    return values.get(key)?.track()
  }

  return {
    trackPlayback,
    defineValues,
    // Layout precedes the authored transform; new transform features can add an ordered layer.
    setTransform(order: number, value: string, origin?: string, detach?: () => void) {
      transformLayers[order] = { value, origin, detach }
      render()
    },
    removeTransform(order: number) {
      delete transformLayers[order]
      render()
    },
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
        getBaseTranslate(parse: (text: string) => [string, string, string]) {
          if (!translateInitialized) {
            // Presence explicitly animates this property. Read its CSS endpoint
            // once, rather than discovering unrelated transforms on each update.
            baseTranslate =
              ownedTranslate !== undefined
                ? originalTranslate || 'none'
                : getComputedStyle(node).translate
            baseParts = parse(baseTranslate)
            translateInitialized = true
            translation = formatTranslate(baseParts)
          }
          return baseTranslate
        },
        read(key: AnimationValueKey) {
          return values.get(key)?.read() ?? 0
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
        useTransform() {
          if (!transformUsers)
            baseTransform =
              ownedTransform !== undefined || transformLayers.some((layer) => layer?.detach)
                ? originalTransform || 'none'
                : getComputedStyle(node).transform
          transformUsers++
          setStyle(baseTransformName, baseTransform === 'none' ? 'translateX(0px)' : baseTransform)
          host.setTransform(1, `var(${baseTransformName})`)
          let retained = true
          return () => {
            if (!retained) return
            retained = false
            if (--transformUsers === 0) host.removeTransform(1)
          }
        },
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
          if (node.style.transform === ownedTransform) {
            setStyle('transform', originalTransform, transformPriority)
            setStyle('transform-origin', originalOrigin, originPriority)
          }
          for (let [name, previous] of originalVariables) {
            if (previous) setStyle(name, previous)
            else node.style.removeProperty(name)
          }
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

export function transformProperty() {
  return baseTransformName
}

export function createNativeAnimationPlayback(
  node: HTMLElement,
  key: AnimationValueKey,
  from: number,
  to: number,
  options: KeyframeAnimationOptions,
) {
  let host = hosts.get(node)
  if (!host) throw new Error('Animation host not retained')
  let property = valueProperty(key)
  let animation = node.animate([{ [property]: from }, { [property]: to }], {
    ...options,
    composite: 'replace',
    fill: 'both',
  })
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
