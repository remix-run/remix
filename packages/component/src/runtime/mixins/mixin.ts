import type { Component, Context, FrameHandle } from '../component.ts'
import {
  activeSchedulerUpdateParents,
  DIRECT_EVENT,
  flattenMixInput,
  ignoreAbortedRejection,
  sharedAbortError,
  invariant,
  isMixable,
  isMixinDescriptor,
  isRemixElement,
  jsx,
  MIXIN_RUNTIME,
  setDefaultMixinDriver,
  type ElementProps,
  type Key,
  type RemixElement,
  type toMixin,
  type TypedEventTarget,
} from '../vnode.ts'
import type { DirectEventState, OnBinding } from './on-mixin.ts'
import {
  findContextFromAncestry,
  HostAux,
  patchHostProps,
  portalRanges,
  propagateCleanupUp,
  restoreAncestorSelect,
  syncHostControls,
  type CommittedHostNode,
  type HostNode,
  type ReconcileContext,
  type RuntimeHostProps,
  type Scheduler,
  type SchedulerPhaseEvent,
  type VNodeParent,
} from '../vdom.ts'

type RebindNode<value, baseNode, boundNode> = value extends (
  ...args: infer fnArgs
) => infer fnResult
  ? (...args: RebindTuple<fnArgs, baseNode, boundNode>) => RebindNode<fnResult, baseNode, boundNode>
  : [value] extends [baseNode]
    ? [baseNode] extends [value]
      ? boundNode
      : value
    : value

type RebindTuple<args extends unknown[], baseNode, boundNode> = {
  [index in keyof args]: RebindNode<args[index], baseNode, boundNode>
}

/**
 * Host props available to a mixin, excluding subtree content owned by the host.
 */
export type MixinProps<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = Omit<props, 'children' | 'innerHTML' | 'srcDoc' | 'srcdoc' | 'outerHTML' | 'mix'> & {
  mix?: MixInput<node, props>
}

/**
 * JSX element used by a mixin to forward or patch its existing host props.
 */
export type MixinElement<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = ((
  handle: { update(): Promise<AbortSignal> },
  setup: unknown,
) => (props: MixinProps<node, props>) => RemixElement) & {
  __rmxMixinElementType: string
}

/**
 * Event dispatched after a mixin is bound to its host node in the commit phase.
 */
export type MixinInsertEvent<node extends EventTarget = Element> = Event & {
  /** The bound host node. */
  node: node
  /** The host node's DOM parent. */
  parent: ParentNode
  /** The host's reconciliation key, when provided. */
  key?: Key
}

/**
 * Event dispatched when a persisted keyed host is reused before its removal finishes.
 */
export type MixinReclaimedEvent<node extends EventTarget = Element> = Event & {
  /** The bound host node. */
  node: node
  /** The host node's DOM parent. */
  parent: ParentNode
  /** The host's reconciliation key, when provided. */
  key?: Key
}

/**
 * Event dispatched before DOM updates or after they commit for the host's update scope.
 */
export type MixinUpdateEvent<node extends EventTarget = Element> = Event & {
  /** The host node being measured or updated. */
  node: node
}

/**
 * Event dispatched before host removal, while mixins can still defer that removal.
 */
export type MixinBeforeRemoveEvent = Event & {
  /**
   * Keeps the host in the DOM until all registered teardown callbacks settle.
   *
   * Call synchronously from the `beforeRemove` listener. Callbacks run asynchronously;
   * returning `void`, throwing, or rejecting completes that callback's hold on the node.
   * Callback errors do not prevent removal. The signal aborts when the pending removal
   * is canceled, including keyed-node reclamation, or the host is torn down. Check it
   * before starting work and use it to stop unfinished work. A reclaimed node emits
   * `reclaimed` instead of `remove` and is not removed when the old callbacks settle.
   *
   * @param teardown Work to finish before removing the host, with a cancellation signal.
   */
  persistNode(teardown: (signal: AbortSignal) => void | Promise<void>): void
}

type MixinContext = Pick<Context<Record<string, never>>, 'get'>

type MixinHandleEventMap<node extends EventTarget = Element> = {
  /** Host removal has begun. Register deferred teardown with `event.persistNode()`. */
  beforeRemove: MixinBeforeRemoveEvent
  /** A persisted keyed host was reused without another `insert` event. */
  reclaimed: MixinReclaimedEvent<node>
  /** The mixin is being disposed, including when its slot changes on a retained host. */
  remove: Event
  /** The mixin has been bound to a host, including an already-mounted host. */
  insert: MixinInsertEvent<node>
  /** The host's update scope is about to change the DOM. */
  beforeUpdate: MixinUpdateEvent<node>
  /** DOM changes in the host's update scope have committed. */
  commit: MixinUpdateEvent<node>
}

/**
 * Runtime handle passed to mixin setup functions.
 *
 * The node type is covariant so a handle for a subtype host can be used by a mixin authored for
 * its base type. Mixin render callbacks receive host props with children and raw HTML props
 * removed.
 * Returned mixin elements may patch host attributes and nested `mix`, but cannot replace
 * the host subtree.
 */
export interface MixinHandle<
  out node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> extends TypedEventTarget<MixinHandleEventMap<node>> {
  /** Identifier shared by the mixins bound to this host. */
  id: string
  /** Reads context provided by an ancestor component. */
  context: MixinContext
  /** The frame containing this host. */
  frame: FrameHandle
  /** JSX element for forwarding host props, patching attributes, and composing nested mixins. */
  element: MixinElement<node, props>
  /**
   * Signal aborted when this mixin slot is disposed, even if its host remains mounted.
   * Read it during setup or render and capture it for use in asynchronous callbacks.
   */
  signal: AbortSignal
  /**
   * Schedules an update of the host's mixins without rerendering its owner component.
   *
   * @returns A promise that resolves after the update with the host runtime's lifetime signal.
   */
  update(): Promise<AbortSignal>
  /**
   * Queues work after pending DOM updates and commit-phase callbacks. Async
   * rejections are ignored if the host lifetime signal has aborted by the time
   * the rejection is observed. Other returned rejections are reported through a
   * new unhandled promise rejection. Catch failures inside the callback or return
   * a handled promise chain.
   *
   * @param task Callback receiving the bound host and its runtime lifetime signal.
   */
  queueTask(task: (node: node, signal: AbortSignal) => void): void
}

export function renderMixinElement<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
>(element: MixinElement<node, props>, props?: MixinProps<node, props>): RemixElement {
  let { key, ...rest } = (props ?? {}) as MixinProps<node, props> & { key?: Key }
  return jsx(element, rest, key)
}

type MixinRuntimeType<
  args extends unknown[] = [],
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = (
  handle: MixinHandle<node, props>,
  type: string,
) => ((...args: [...args, currentProps: props]) => MixinReturn<node, props>) | void

type MixinDescriptorType<
  args extends unknown[] = [],
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = <boundNode extends node>(
  handle: MixinHandle<boundNode, props>,
  type: string,
) => ((...args: [...args, currentProps: props]) => MixinReturn<boundNode, props>) | void

/**
 * Setup function called once per mixin slot with its handle and host tag name.
 *
 * The returned render function receives the factory arguments followed by current host props.
 * Return `handle.element` to preserve props, JSX using `handle.element` to patch them, or mixin
 * descriptors to compose more behavior. Returning nothing from setup preserves the host props.
 */
export type MixinType<
  node extends EventTarget = Element,
  args extends unknown[] = [],
  props extends ElementProps = ElementProps,
> = (
  handle: MixinHandle<node, props>,
  type: string,
) => ((...args: [...args, currentProps: props]) => MixinReturn<node, props>) | void

/**
 * Descriptor pairing a mixin setup function with the arguments captured by its factory.
 */
export type MixinDescriptor<
  in node extends EventTarget = Element,
  args extends unknown[] = [],
  props extends ElementProps = ElementProps,
> = {
  /** Setup function identifying this mixin. */
  type: MixinDescriptorType<args, node, props>
  /** Arguments supplied to the mixin factory for this render. */
  args: args
  /** Type-only marker constraining which hosts can accept this descriptor. */
  readonly __node?: (node: node) => void
}

/**
 * Callable factory that captures arguments for a mixin used in a host's `mix` prop.
 */
export type MixinFactory<
  node extends EventTarget = Element,
  args extends unknown[] = [],
  props extends ElementProps = ElementProps,
> = <boundNode extends node = node>(
  ...args: RebindTuple<args, node, boundNode>
) => MixinDescriptor<boundNode, RebindTuple<args, node, boundNode>, props>

type PreviousMixDepth = [0, 0, 1, 2, 3, 4]
type FalsyMixValue = false | 0 | 0n | '' | null | undefined
type NullableMixValue<descriptor> = descriptor | FalsyMixValue
type NestedMixValue<descriptor, depth extends number = 4> = depth extends 0
  ? NullableMixValue<descriptor> | ReadonlyArray<NullableMixValue<descriptor>>
  :
      | NullableMixValue<descriptor>
      | ReadonlyArray<NestedMixValue<descriptor, PreviousMixDepth[depth]>>

type MixinInputDescriptor<
  in node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = {
  type: (handle: MixinHandle<node, props>, type: string) => unknown
  args: readonly unknown[]
  readonly __node?: (node: node) => void
}

/**
 * An object that provides one or more mixins through the {@link toMixin} protocol.
 */
export interface Mixable<
  in node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> {
  /** Returns the mixin input to apply when this object is passed to a host's `mix` prop. */
  [toMixin](): MixInput<node, props>
}

type MixEntry<node extends EventTarget = Element, props extends ElementProps = ElementProps> =
  | MixinInputDescriptor<node, props>
  | Mixable<node, props>

/**
 * Accepted authoring shape for the `mix` prop on host elements.
 * Nested arrays are flattened, falsy entries are ignored, and objects implementing
 * {@link Mixable} via `[toMixin]()` are resolved automatically.
 */
export type MixInput<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = NestedMixValue<MixEntry<node, props>>

/**
 * Descriptor or flat descriptor array after nested and conditional mixin inputs are normalized.
 */
export type MixValue<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = MixinInputDescriptor<node, props> | ReadonlyArray<MixinInputDescriptor<node, props>>

type MixinReturn<node extends EventTarget = Element, props extends ElementProps = ElementProps> =
  | void
  | null
  | RemixElement
  | MixinElement<node, props>
  | MixInput<node, props>

type AnyMixinType = MixinRuntimeType<unknown[], Element, ElementProps>
type AnyMixinDescriptor = MixinDescriptor<Element, unknown[], ElementProps>
export type MixinRuntimeValue = AnyMixinDescriptor | ReadonlyArray<AnyMixinDescriptor>
type AnyMixinRunner = (
  ...args: [...unknown[], currentProps: ElementProps]
) => MixinReturn<Element, ElementProps>
type AnyMixinRunnerResult = ReturnType<AnyMixinRunner>
type AnyMixinSetupResult = ReturnType<AnyMixinType> | AnyMixinRunnerResult
type AnyMixinHandle = MixinHandle<Element, ElementProps>
const LISTEN_INSERT = 1
const LISTEN_RECLAIMED = 2
const LISTEN_REMOVE = 4
const LISTEN_BEFORE_REMOVE = 8
const LISTEN_BEFORE_UPDATE = 16
const LISTEN_COMMIT = 32
const EVENT_BITS: Record<string, number> = Object.assign(Object.create(null), {
  insert: LISTEN_INSERT,
  reclaimed: LISTEN_RECLAIMED,
  remove: LISTEN_REMOVE,
  beforeRemove: LISTEN_BEFORE_REMOVE,
  beforeUpdate: LISTEN_BEFORE_UPDATE,
  commit: LISTEN_COMMIT,
})

function getEventBit(type: string): number {
  return EVENT_BITS[type] ?? 0
}

const noopRunner: AnyMixinRunner = () => {}

const mixinElementCache = new Map<string, MixinElement<Element, ElementProps>>()
function getMixinElement(hostType: string): MixinElement<Element, ElementProps> {
  let cached = mixinElementCache.get(hostType)
  if (!cached) {
    cached = ((_: { update(): Promise<AbortSignal> }, __: unknown) => (props: ElementProps) =>
      jsx(hostType, props, null)) as unknown as MixinElement<Element, ElementProps>
    cached.__rmxMixinElementType = hostType
    mixinElementCache.set(hostType, cached)
  }
  return cached
}

type MixinListenerEntry = {
  listener: EventListenerOrEventListenerObject
  capture: boolean
  once: boolean
  removed?: boolean
  signalCleanup?: () => void
}

// Lightweight lifecycle events passed to mixin `insert`/`remove`/phase listeners
// without allocating native DOM `Event` wrappers or mutating object shapes with `Object.assign`.
class MixinLifecycleEvent {
  readonly type: string
  #stoppedImmediate = false

  constructor(type: string) {
    this.type = type
  }

  get bubbles(): boolean {
    return false
  }

  get cancelable(): boolean {
    return false
  }

  get composed(): boolean {
    return false
  }

  get defaultPrevented(): boolean {
    return false
  }

  get isTrusted(): boolean {
    return false
  }

  get eventPhase(): number {
    return 0
  }

  get target(): EventTarget | null {
    return null
  }

  get currentTarget(): EventTarget | null {
    return null
  }

  get timeStamp(): number {
    return performance.now()
  }

  composedPath(): EventTarget[] {
    return []
  }

  preventDefault(): void {}

  stopPropagation(): void {}

  stopImmediatePropagation(): void {
    this.#stoppedImmediate = true
  }

  static isStoppedImmediate(event: MixinLifecycleEvent): boolean {
    return event.#stoppedImmediate
  }
}

class MixinBindLifecycleEvent extends MixinLifecycleEvent {
  node: Element
  parent: ParentNode
  key: Key | undefined

  constructor(
    type: 'insert' | 'reclaimed',
    node: Element,
    parent: ParentNode,
    key: Key | undefined,
  ) {
    super(type)
    this.node = node
    this.parent = parent
    this.key = key
  }
}

class MixinUpdateLifecycleEvent extends MixinLifecycleEvent {
  node: Element

  constructor(type: SchedulerPhaseType, node: Element) {
    super(type)
    this.node = node
  }
}

class MixinBeforeRemoveLifecycleEvent extends MixinLifecycleEvent {
  persistNode: (teardown: (signal: AbortSignal) => void | Promise<void>) => void

  constructor(persistNode: (teardown: (signal: AbortSignal) => void | Promise<void>) => void) {
    super('beforeRemove')
    this.persistNode = persistNode
  }
}

// Sharing an empty prototype keeps listener tables compact in V8 without inheriting
// names like "constructor" or the __proto__ setter from Object.prototype.
const listenerPrototype = Object.freeze(Object.create(null))

// Plain-JS EventTarget for per-slot mixin lifecycle events: avoids allocating a
// native DOM `EventTarget` wrapper and crossing into C++ on every custom mixin host.
class MixinEventTarget {
  #listeners: Record<
    string,
    EventListener | MixinListenerEntry | MixinListenerEntry[] | undefined
  > = Object.create(listenerPrototype)

  addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ): void {
    let capture = typeof options === 'boolean' ? options : !!options?.capture
    let once = typeof options === 'object' && !!options?.once
    let signal = typeof options === 'object' ? options?.signal : undefined
    if (signal?.aborted) return

    let existing = this.#listeners[type]
    if (!existing && typeof listener === 'function' && !capture && !once && !signal) {
      this.#listeners[type] = listener
      return
    }
    if (typeof existing === 'function') {
      if (existing === listener && !capture) return
      existing = { listener: existing, capture: false, once: false }
    } else if (existing) {
      if (Array.isArray(existing)) {
        for (let i = 0; i < existing.length; i++) {
          if (existing[i].listener === listener && existing[i].capture === capture) return
        }
      } else if (existing.listener === listener && existing.capture === capture) {
        return
      }
    }

    let entry: MixinListenerEntry = { listener, capture, once }
    if (signal) {
      let onAbort = () => this.removeEventListener(type, listener, capture)
      signal.addEventListener('abort', onAbort, { once: true })
      entry.signalCleanup = () => signal.removeEventListener('abort', onAbort)
    }

    if (!existing) {
      this.#listeners[type] = entry
    } else if (Array.isArray(existing)) {
      existing.push(entry)
    } else {
      this.#listeners[type] = [existing, entry]
    }
  }

  removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: EventListenerOptions | boolean,
  ): void {
    if (!listener) return
    let existing = this.#listeners[type]
    if (!existing) return
    let capture = typeof options === 'boolean' ? options : !!options?.capture
    if (typeof existing === 'function') {
      if (existing === listener && !capture) this.#listeners[type] = undefined
      return
    }
    if (!Array.isArray(existing)) {
      if (existing.listener === listener && existing.capture === capture) {
        existing.removed = true
        existing.signalCleanup?.()
        this.#listeners[type] = undefined
      }
      return
    }
    for (let i = 0; i < existing.length; i++) {
      let entry = existing[i]
      if (entry.listener === listener && entry.capture === capture) {
        entry.removed = true
        entry.signalCleanup?.()
        existing.splice(i, 1)
        if (existing.length === 0) this.#listeners[type] = undefined
        else if (existing.length === 1) this.#listeners[type] = existing[0]
        return
      }
    }
  }

  has(type: string): boolean {
    return this.#listeners[type] !== undefined
  }

  dispatchEvent(event: Event | MixinLifecycleEvent): boolean {
    let existing = this.#listeners[event.type]
    if (!existing) return !event.defaultPrevented
    if (typeof existing === 'function') {
      invokeMixinListener(existing, event as Event)
      return !event.defaultPrevented
    }
    if (!Array.isArray(existing)) {
      if (existing.once) {
        existing.removed = true
        existing.signalCleanup?.()
        this.#listeners[event.type] = undefined
      }
      invokeMixinListener(existing.listener, event as Event)
      return !event.defaultPrevented
    }
    let snapshot = existing.slice()
    if (event instanceof MixinLifecycleEvent) {
      for (let i = 0; i < snapshot.length; i++) {
        let entry = snapshot[i]
        if (entry.removed) continue
        if (entry.once) this.removeEventListener(event.type, entry.listener, entry.capture)
        invokeMixinListener(entry.listener, event as unknown as Event)
        if (MixinLifecycleEvent.isStoppedImmediate(event)) break
      }
      return !event.defaultPrevented
    }
    let stopped = false
    let hadOwnStop = Object.hasOwn(event, 'stopImmediatePropagation')
    let originalStop = event.stopImmediatePropagation
    let patched = false
    try {
      event.stopImmediatePropagation = function () {
        stopped = true
        originalStop.call(this)
      }
      patched = true
    } catch {
      // Frozen or non-writable event object
    }
    try {
      for (let i = 0; i < snapshot.length; i++) {
        let entry = snapshot[i]
        if (entry.removed) continue
        if (entry.once) this.removeEventListener(event.type, entry.listener, entry.capture)
        invokeMixinListener(entry.listener, event)
        if (stopped) break
      }
    } finally {
      if (patched) {
        if (hadOwnStop) event.stopImmediatePropagation = originalStop
        else delete (event as { stopImmediatePropagation?: unknown }).stopImmediatePropagation
      }
    }
    return !event.defaultPrevented
  }

  clear(): void {
    for (let type in this.#listeners) {
      let existing = this.#listeners[type]
      if (!existing) continue
      if (Array.isArray(existing)) {
        for (let i = 0; i < existing.length; i++) {
          existing[i].removed = true
          existing[i].signalCleanup?.()
        }
      } else if (typeof existing !== 'function') {
        existing.removed = true
        existing.signalCleanup?.()
      }
      this.#listeners[type] = undefined
    }
  }
}

function invokeMixinListener(listener: EventListenerOrEventListenerObject, event: Event): void {
  try {
    if (typeof listener === 'function') listener(event)
    else listener.handleEvent(event)
  } catch (error) {
    reportError(error)
  }
}

type MixinSlot = {
  type: AnyMixinType
  runner: AnyMixinRunner
  active: boolean
  target?: MixinEventTarget
  controller?: AbortController
  mask: number
}

type PersistedMixinRemoval = {
  controller: AbortController
  done: Promise<void>
}

let mixinHandleId = 0

/**
 * Options for creating a mixin factory.
 */
export interface MixinOptions {
  /**
   * Whether setup and render run during server rendering (true by default).
   * Set to `false` for behavior that does not contribute to the server HTML.
   */
  ssr?: boolean
}

export interface MixinRuntime {
  readonly driver: MixinDriver
  readonly hasSlots: boolean
  readonly hasBeforeRemove: boolean
  readonly removed: boolean
  resolve(hostType: string, props: ElementProps): ElementProps
  bind(
    node: CommittedHostNode,
    context: ReconcileContext,
    reclaimed?: boolean,
    parent?: ParentNode,
  ): void
  cancelRemoval(): void
  teardown(removingHost?: boolean): void
  deferRemoval(
    node: CommittedHostNode,
    domParent: ParentNode,
    context: ReconcileContext,
    performRemoval: (
      node: CommittedHostNode,
      domParent: ParentNode | null,
      context: ReconcileContext,
    ) => void,
  ): boolean
  dispatchUpdate(type: SchedulerPhaseType): void
  enqueueCommitUpdate(): void
}

export interface MixinDriver {
  persistedNodes: Set<CommittedHostNode>
  reclaim(
    type: string,
    key: Key | undefined,
    domParent: ParentNode,
    vParent: VNodeParent,
  ): CommittedHostNode | null
  resolve(
    node: HostNode | CommittedHostNode,
    parent: VNodeParent,
    frame: FrameHandle,
    scheduler: Scheduler,
    prevState?: MixinRuntime,
    prevMix?: MixinRuntimeValue,
    prevEvState?: DirectEventState,
  ): RuntimeHostProps
  shouldDispatchInline(node: Node): boolean
}

type AdoptableEventMixinType = (
  handle: AnyMixinHandle,
  hostType: string,
  adoptedNode?: Element,
  adoptedBinding?: OnBinding,
) => AnyMixinSetupResult

let persistedRemovalToken = 0
const persistedMixinNodes = new Set<CommittedHostNode>()

const mixinDriver: MixinDriver = {
  persistedNodes: persistedMixinNodes,
  reclaim(type, key, domParent, vParent) {
    if (key == null || persistedMixinNodes.size === 0) return null
    for (let p of persistedMixinNodes) {
      if (
        p._aux?.persisted?.parent === domParent &&
        p.type === type &&
        p.key === key &&
        portalRanges?.ownerOf(p._parent) === portalRanges?.ownerOf(vParent)
      ) {
        p._aux.mix?.cancelRemoval()
        p._aux.persisted = undefined
        persistedMixinNodes.delete(p)
        return p
      }
    }
    return null
  },
  resolve(node, parent, frame, scheduler, state, prevMix, prevEvState) {
    if (state) {
      ;(state as HostMixinRuntime).setParent(parent)
      ;(node._aux ??= new HostAux()).mix = state
      return state.resolve(node.type, node.props)
    }
    let runtime = new HostMixinRuntime(node.type, frame, scheduler, parent)
    ;(node._aux ??= new HostAux()).mix = runtime
    if (!prevEvState || !('_dom' in node)) {
      return runtime.resolve(node.type, node.props)
    }
    let dom = node._dom
    let bindings = Array.isArray(prevEvState) ? prevEvState : [prevEvState]
    let adopted: Array<OnBinding | undefined> | undefined
    let evIdx = 0
    if (prevMix) {
      let list = Array.isArray(prevMix) ? prevMix : [prevMix]
      adopted = new Array<OnBinding | undefined>(list.length)
      for (let i = 0; i < list.length && evIdx < bindings.length; i++) {
        let item = list[i]
        if (
          isMixinDescriptor(item) &&
          DIRECT_EVENT in (item.type as unknown as Record<PropertyKey, unknown>)
        ) {
          adopted[i] = bindings[evIdx++]
        }
      }
    }
    try {
      return runtime.resolve(node.type, node.props, dom, adopted)
    } finally {
      if (adopted) {
        for (let i = 0; i < adopted.length; i++) {
          let binding = adopted[i]
          if (binding) {
            binding.detach(dom)
            binding.abort()
          }
        }
      }
      for (let i = evIdx; i < bindings.length; i++) {
        bindings[i].detach(dom)
        bindings[i].abort()
      }
    }
  },
  shouldDispatchInline(node) {
    return (
      !activeSchedulerUpdateParents?.length ||
      !activeSchedulerUpdateParents.some((p) => p instanceof Node && p.contains(node))
    )
  },
}

/**
 * Creates a typed mixin factory that can be passed through the `mix` prop.
 *
 * @param type Mixin setup function.
 * @param options Server rendering options.
 * @returns A function that captures mixin arguments and returns a descriptor.
 */
export function createMixin<
  node extends EventTarget = Element,
  args extends unknown[] = [],
  props extends ElementProps = ElementProps,
>(type: MixinType<node, args, props>, options: MixinOptions = {}): MixinFactory<node, args, props> {
  setDefaultMixinDriver(mixinDriver)
  let mixinType =
    options.ssr === false || '__rmxMixinSsr' in type || !Object.isExtensible(type)
      ? Object.assign(
          function mixinSetup(handle: MixinHandle<node, props>, hostType: string) {
            return type(handle, hostType)
          },
          { __rmxMixinSsr: options.ssr !== false },
        )
      : type
  if (!(MIXIN_RUNTIME in mixinType)) {
    Object.defineProperty(mixinType, MIXIN_RUNTIME, { value: mixinDriver })
  }

  return <boundNode extends node = node>(
    ...args: RebindTuple<args, node, boundNode>
  ): MixinDescriptor<boundNode, RebindTuple<args, node, boundNode>, props> => ({
    type: mixinType as unknown as MixinDescriptorType<
      RebindTuple<args, node, boundNode>,
      boundNode,
      props
    >,
    args: args as RebindTuple<args, node, boundNode>,
  })
}

type SchedulerPhaseType = 'beforeUpdate' | 'commit'

const EMPTY_RUNNERS: MixinSlot[] = []
Object.freeze(EMPTY_RUNNERS)

class HostMixinRuntime implements MixinRuntime {
  readonly driver = mixinDriver
  readonly frame: FrameHandle
  readonly element: MixinElement<Element, ElementProps>
  #scheduler: Scheduler
  #parent: VNodeParent
  #runners: MixinSlot[] = EMPTY_RUNNERS
  #activeCount = 0
  #active: MixinSlot | undefined
  #boundNode: Element | undefined
  #boundParent: ParentNode | undefined
  #boundTarget: CommittedHostNode | undefined
  #controller: AbortController | undefined
  #pendingUpdate: Promise<AbortSignal> | undefined
  #removal: 'active' | 'removing' | 'removed' | PersistedMixinRemoval = 'active'
  #phases: Set<SchedulerPhaseType> | undefined
  #onPhase: EventListener | undefined
  #runtimeMask = 0
  #id: string | undefined
  #context: MixinContext | undefined
  #update: (() => Promise<AbortSignal>) | undefined
  #queueTask: ((task: (node: Element, signal: AbortSignal) => void) => void) | undefined
  #addListener: AnyMixinHandle['addEventListener'] | undefined
  #removeListener: AnyMixinHandle['removeEventListener'] | undefined
  #dispatchEvent: AnyMixinHandle['dispatchEvent'] | undefined

  constructor(hostType: string, frame: FrameHandle, scheduler: Scheduler, parent: VNodeParent) {
    this.frame = frame
    this.#scheduler = scheduler
    this.#parent = parent
    this.element = getMixinElement(hostType)
  }

  setParent(parent: VNodeParent): void {
    this.#parent = parent
  }

  get id(): string {
    return (this.#id ??= `m${++mixinHandleId}`)
  }

  get context(): MixinContext {
    return (this.#context ??= {
      get: (type: Component | string | symbol) =>
        typeof type === 'function' ? findContextFromAncestry(this.#parent, type) : undefined,
    } as MixinContext)
  }

  get signal(): AbortSignal {
    invariant(
      this.#active,
      'handle.signal is only available during mixin setup, render, or lifecycle callbacks',
    )
    return (this.#active.controller ??= new AbortController()).signal
  }

  get update(): () => Promise<AbortSignal> {
    return (this.#update ??= () => this.#doUpdate())
  }

  get queueTask(): (task: (node: Element, signal: AbortSignal) => void) => void {
    return (this.#queueTask ??= (task) => {
      this.#scheduler.enqueueTasks([
        () => {
          invariant(this.#boundNode)
          let signal = this.#getLifetime()
          ignoreAbortedRejection(task(this.#boundNode, signal), signal)
        },
      ])
    })
  }

  get addEventListener(): AnyMixinHandle['addEventListener'] {
    return (this.#addListener ??= ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: AddEventListenerOptions | boolean,
    ) => {
      invariant(this.#active)
      if (!listener || (typeof options === 'object' && options?.signal?.aborted)) return
      ;(this.#active.target ??= new MixinEventTarget()).addEventListener(type, listener, options)
      let bit = getEventBit(type)
      if (bit) {
        this.#active.mask |= bit
        this.#runtimeMask |= bit
        if (bit === LISTEN_BEFORE_REMOVE && this.#boundTarget) {
          propagateCleanupUp(this.#boundTarget, 3)
        }
      }
      if ((type !== 'beforeUpdate' && type !== 'commit') || this.#phases?.has(type)) return
      ;(this.#phases ??= new Set()).add(type)
      this.#onPhase ??= (event: Event) => {
        if (
          this.#boundNode &&
          (event as SchedulerPhaseEvent).parents.some((p) => p.contains(this.#boundNode!))
        ) {
          this.dispatchUpdate(event.type as SchedulerPhaseType)
        }
      }
      let phase = getPhaseListeners(this.#scheduler)[type]
      phase.add(this.#onPhase)
      if (phase.size === 1) this.#scheduler.addEventListener(type, phase)
    }) as AnyMixinHandle['addEventListener'])
  }

  get removeEventListener(): AnyMixinHandle['removeEventListener'] {
    return (this.#removeListener ??= ((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: EventListenerOptions | boolean,
    ) => {
      invariant(this.#active)
      this.#active.target?.removeEventListener(type, listener, options)
    }) as AnyMixinHandle['removeEventListener'])
  }

  get dispatchEvent(): AnyMixinHandle['dispatchEvent'] {
    return (this.#dispatchEvent ??= (event) => {
      invariant(this.#active)
      return this.#active.target?.dispatchEvent(event) ?? !event.defaultPrevented
    })
  }

  get hasSlots(): boolean {
    return this.#runners.length !== 0
  }

  get hasBeforeRemove(): boolean {
    return (this.#runtimeMask & LISTEN_BEFORE_REMOVE) !== 0
  }

  get removed(): boolean {
    return this.#removal === 'removed'
  }

  #canDispatch(slot: MixinSlot, type: string, bit: number): boolean {
    return slot.active && (slot.mask & bit) !== 0 && (slot.target?.has(type) ?? false)
  }

  #dispatchEventObj(slot: MixinSlot, event: MixinLifecycleEvent): void {
    let prev = this.#active
    this.#active = slot
    try {
      slot.target!.dispatchEvent(event)
    } finally {
      this.#active = prev
    }
  }

  #unsubscribePhases(): void {
    if (!this.#phases || !this.#onPhase) return
    let phaseMap = getPhaseListeners(this.#scheduler)
    for (let type of this.#phases) {
      let phase = phaseMap[type]
      phase.delete(this.#onPhase)
      if (!phase.size) this.#scheduler.removeEventListener(type, phase)
    }
    this.#phases = undefined
  }

  #release(slot: MixinSlot): void {
    if (!slot.active) return
    slot.active = false
    slot.target?.clear()
    slot.controller?.abort()
    this.#activeCount--
    if (slot === this.#active) this.#active = undefined
    if (this.#activeCount === 0) this.#unsubscribePhases()
  }

  #removeSlot(slot: MixinSlot): void {
    if (this.#canDispatch(slot, 'remove', LISTEN_REMOVE)) {
      this.#dispatchEventObj(slot, new MixinLifecycleEvent('remove'))
    }
    this.#release(slot)
  }

  #queueBind(slot: MixinSlot, type: 'insert' | 'reclaimed'): void {
    let bit = type === 'insert' ? LISTEN_INSERT : LISTEN_RECLAIMED
    if (!(slot.mask & bit)) return
    enqueueMixinCommit(
      this.#scheduler,
      type === 'insert' ? COMMIT_SLOT_INSERT : COMMIT_SLOT_RECLAIMED,
      this,
      slot,
      this.#boundNode!,
      this.#boundParent!,
      this.#boundTarget?.key,
    )
  }

  #getLifetime(): AbortSignal {
    this.#controller ??= new AbortController()
    if (this.#removal === 'removed') this.#controller.abort()
    return this.#controller.signal
  }

  #prepareRemoval(): Promise<void> | undefined {
    if (typeof this.#removal === 'object') return this.#removal.done
    if (this.#removal !== 'active') return
    this.#removal = 'removing'
    if (!(this.#runtimeMask & LISTEN_BEFORE_REMOVE)) return
    let teardowns: Array<(signal: AbortSignal) => void | Promise<void>> = []
    let persistNode = (fn: (signal: AbortSignal) => void | Promise<void>) => teardowns.push(fn)
    let runners = this.#runners
    for (let i = 0; i < runners.length; i++) {
      let slot = runners[i]
      if (this.#canDispatch(slot, 'beforeRemove', LISTEN_BEFORE_REMOVE)) {
        this.#dispatchEventObj(slot, new MixinBeforeRemoveLifecycleEvent(persistNode))
      }
    }
    if (!teardowns.length) return
    let ac = new AbortController()
    let done = Promise.allSettled(
      teardowns.map((fn) => Promise.resolve().then(() => fn(ac.signal))),
    ).then(() => {})
    this.#removal = { controller: ac, done }
    return done
  }

  #doUpdate(): Promise<AbortSignal> {
    if (!this.#boundNode || !this.#boundTarget || this.#removal !== 'active') {
      return Promise.resolve(this.#getLifetime())
    }
    if (this.#pendingUpdate) return this.#pendingUpdate
    let promise = new Promise<AbortSignal>((resolve) => {
      this.#scheduler.enqueueWork([
        () => {
          this.#pendingUpdate = undefined
          let node = this.#boundNode
          let target = this.#boundTarget
          if (this.#removal !== 'active' || !node || !target) return resolve(this.#getLifetime())
          this.dispatchUpdate('beforeUpdate')
          let prev = target._mp
          let next = mixinDriver.resolve(target, target._parent, this.frame, this.#scheduler, this)
          let nm = (
            this.frame.$runtime as
              | {
                  nonceManager?: {
                    resolveResourceNonce(
                      type: string,
                      props: RuntimeHostProps,
                      parent: VNodeParent,
                    ): RuntimeHostProps
                  }
                }
              | undefined
          )?.nonceManager
          next = target._mp = nm ? nm.resolveResourceNonce(target.type, next, target._parent) : next
          patchHostProps(prev, next, node)
          syncHostControls(target, this.#scheduler)
          if (node.parentNode) restoreAncestorSelect(node.parentNode)
          this.dispatchUpdate('commit')
          resolve(this.#getLifetime())
        },
      ])
    })
    this.#pendingUpdate = promise
    return promise
  }

  resolve(
    type: string,
    props: ElementProps,
    adoptedNode?: Element,
    adoptedEvents?: Array<OnBinding | undefined>,
  ): ElementProps {
    let count = 0
    let mixed = composeMixedProps(type, props, (descriptor, index, mixinProps) => {
      count = index + 1
      let slot = this.#runners[index]
      let isNew = slot?.type !== descriptor.type
      if (isNew) {
        let prev = slot
        slot = {
          type: descriptor.type as AnyMixinType,
          runner: noopRunner,
          active: true,
          mask: 0,
        }
        this.#active = slot
        this.#activeCount++
        try {
          let adopted = adoptedEvents?.[index]
          let setup: AnyMixinSetupResult
          if (adopted && DIRECT_EVENT in descriptor.type) {
            adoptedEvents![index] = undefined
            setup = (descriptor.type as AdoptableEventMixinType)(
              this as unknown as AnyMixinHandle,
              type,
              adoptedNode,
              adopted,
            )
          } else {
            setup = descriptor.type(this as unknown as AnyMixinHandle, type) as AnyMixinSetupResult
          }
          slot.runner =
            typeof setup === 'function' && !isMixinElementFunction(setup)
              ? (setup as AnyMixinRunner)
              : setup === undefined
                ? noopRunner
                : () => setup as AnyMixinRunnerResult
        } catch (error) {
          this.#release(slot)
          throw error
        } finally {
          this.#active = undefined
        }
        if (prev) enqueueMixinCommit(this.#scheduler, COMMIT_SLOT_REMOVE, this, prev)
        // Writing index zero on an empty array reserves extra capacity for every single-mixin host.
        if (this.#runners === EMPTY_RUNNERS) this.#runners = [slot]
        else this.#runners[index] = slot
      }
      this.#active = slot
      let result: unknown
      try {
        result = slot.runner(...descriptor.args, mixinProps)
      } finally {
        this.#active = undefined
      }
      if (isNew && this.#boundNode) this.#queueBind(slot, 'insert')
      return result
    })
    if (count < this.#runners.length) {
      let stale = this.#runners.slice(count)
      this.#runners.length = count
      for (let i = 0; i < stale.length; i++) this.#removeSlot(stale[i])
    }
    return mixed
  }

  bind(
    target: CommittedHostNode,
    _context: ReconcileContext,
    reclaimed = false,
    parent?: ParentNode,
  ): void {
    let domParent = parent ?? target._dom.parentNode
    invariant(domParent, 'Expected mounted host node to have a DOM parent')
    let prevNode = this.#boundNode
    this.#boundNode = target._dom
    this.#boundParent = domParent
    this.#boundTarget = target
    if (this.#boundNode !== prevNode) {
      let bit = reclaimed ? LISTEN_RECLAIMED : LISTEN_INSERT
      if (this.#runtimeMask & bit) {
        enqueueMixinCommit(
          this.#scheduler,
          reclaimed ? COMMIT_BIND_RECLAIMED : COMMIT_BIND_INSERT,
          this,
          undefined,
          this.#boundNode,
          domParent,
          target.key,
        )
      }
    }
  }

  cancelRemoval(): void {
    if (typeof this.#removal !== 'object') return
    this.#removal.controller.abort(sharedAbortError)
    this.#removal = 'active'
  }

  teardown(removingHost = true): void {
    this.#boundNode = this.#boundParent = this.#boundTarget = undefined
    this.#pendingUpdate = undefined
    if (removingHost) {
      this.#prepareRemoval()
      if (typeof this.#removal === 'object') {
        this.#removal.controller.abort(sharedAbortError)
        this.#removal = 'removing'
      }
    } else if (this.#removal === 'active') {
      this.#removal = 'removing'
    }
    enqueueMixinCommit(this.#scheduler, COMMIT_TEARDOWN, this)
  }

  enqueueCommitUpdate(): void {
    if (
      this.#phases?.has('commit') ||
      (this.#runtimeMask & (LISTEN_INSERT | LISTEN_RECLAIMED | LISTEN_REMOVE)) !== 0
    ) {
      enqueueMixinCommit(this.#scheduler, COMMIT_UPDATE, this)
    }
  }

  flushCommitOp(
    kind: CommitOpKind,
    slot: MixinSlot | undefined,
    node: Element | undefined,
    parent: ParentNode | undefined,
    key: Key | undefined,
  ): void {
    if (kind === COMMIT_BIND_INSERT || kind === COMMIT_BIND_RECLAIMED) {
      let type: 'insert' | 'reclaimed' = kind === COMMIT_BIND_RECLAIMED ? 'reclaimed' : 'insert'
      let bit = kind === COMMIT_BIND_RECLAIMED ? LISTEN_RECLAIMED : LISTEN_INSERT
      let runners = this.#runners
      for (let i = 0; i < runners.length; i++) {
        let runner = runners[i]
        if (this.#canDispatch(runner, type, bit)) {
          this.#dispatchEventObj(runner, new MixinBindLifecycleEvent(type, node!, parent!, key))
        }
      }
      return
    }
    if (kind === COMMIT_TEARDOWN) {
      let runners = this.#runners
      if (this.#runtimeMask & LISTEN_REMOVE) {
        for (let i = 0; i < runners.length; i++) {
          let runner = runners[i]
          if (this.#canDispatch(runner, 'remove', LISTEN_REMOVE)) {
            this.#dispatchEventObj(runner, new MixinLifecycleEvent('remove'))
          }
        }
      }
      for (let i = 0; i < runners.length; i++) this.#release(runners[i])
      runners.length = 0
      this.#unsubscribePhases()
      this.#removal = 'removed'
      this.#controller?.abort()
      return
    }
    if (kind === COMMIT_SLOT_REMOVE) {
      this.#removeSlot(slot!)
      return
    }
    if (kind === COMMIT_UPDATE) {
      this.dispatchUpdate('commit')
      return
    }
    let type: 'insert' | 'reclaimed' = kind === COMMIT_SLOT_RECLAIMED ? 'reclaimed' : 'insert'
    let bit = kind === COMMIT_SLOT_RECLAIMED ? LISTEN_RECLAIMED : LISTEN_INSERT
    if (this.#canDispatch(slot!, type, bit)) {
      this.#dispatchEventObj(slot!, new MixinBindLifecycleEvent(type, node!, parent!, key))
    }
  }

  deferRemoval(
    node: CommittedHostNode,
    domParent: ParentNode,
    context: ReconcileContext,
    performRemoval: (
      node: CommittedHostNode,
      domParent: ParentNode | null,
      context: ReconcileContext,
    ) => void,
  ): boolean {
    let aux = (node._aux ??= new HostAux())
    if (aux.persisted) return true
    let persisted = this.#prepareRemoval()
    if (!persisted) return false
    let token = ++persistedRemovalToken
    aux.persisted = { parent: domParent, token }
    persistedMixinNodes.add(node)
    this.#boundNode = this.#boundParent = this.#boundTarget = undefined
    void persisted
      .catch(() => {})
      .finally(() => {
        if (node._aux?.persisted?.token !== token) return
        node._aux.persisted = undefined
        persistedMixinNodes.delete(node)
        performRemoval(node, domParent, context)
        portalRanges?.finishRemovals(domParent)
      })
    return true
  }

  dispatchUpdate(type: SchedulerPhaseType): void {
    let node = this.#boundNode
    if (!node || !this.#phases?.has(type)) return
    let bit = type === 'beforeUpdate' ? LISTEN_BEFORE_UPDATE : LISTEN_COMMIT
    let runners = this.#runners
    for (let i = 0; i < runners.length; i++) {
      let slot = runners[i]
      if (this.#canDispatch(slot, type, bit)) {
        this.#dispatchEventObj(slot, new MixinUpdateLifecycleEvent(type, node))
      }
    }
  }
}

const COMMIT_BIND_INSERT = 0
const COMMIT_BIND_RECLAIMED = 1
const COMMIT_TEARDOWN = 2
const COMMIT_SLOT_REMOVE = 3
const COMMIT_SLOT_INSERT = 4
const COMMIT_SLOT_RECLAIMED = 5
const COMMIT_UPDATE = 6

type CommitOpKind =
  | typeof COMMIT_BIND_INSERT
  | typeof COMMIT_BIND_RECLAIMED
  | typeof COMMIT_TEARDOWN
  | typeof COMMIT_SLOT_REMOVE
  | typeof COMMIT_SLOT_INSERT
  | typeof COMMIT_SLOT_RECLAIMED
  | typeof COMMIT_UPDATE

type MixinCommitBatch = {
  kinds: CommitOpKind[]
  runtimes: HostMixinRuntime[]
  slots: Array<MixinSlot | undefined>
  nodes: Array<Element | undefined>
  parents: Array<ParentNode | undefined>
  keys: Array<Key | undefined>
  scheduled: boolean
  flush: () => void
}

const schedulerCommitBatches = new WeakMap<Scheduler, MixinCommitBatch>()

function getCommitBatch(scheduler: Scheduler): MixinCommitBatch {
  let batch = schedulerCommitBatches.get(scheduler)
  if (!batch) {
    let kinds: CommitOpKind[] = []
    let runtimes: HostMixinRuntime[] = []
    let slots: Array<MixinSlot | undefined> = []
    let nodes: Array<Element | undefined> = []
    let parents: Array<ParentNode | undefined> = []
    let keys: Array<Key | undefined> = []
    batch = {
      kinds,
      runtimes,
      slots,
      nodes,
      parents,
      keys,
      scheduled: false,
      flush() {
        let index = 0
        try {
          while (index < kinds.length) {
            let kind = kinds[index]
            let runtime = runtimes[index]
            let slot = slots[index]
            let node = nodes[index]
            let parent = parents[index]
            let key = keys[index]
            index++
            runtime.flushCommitOp(kind, slot, node, parent, key)
          }
        } finally {
          if (index < kinds.length) {
            kinds.splice(0, index)
            runtimes.splice(0, index)
            slots.splice(0, index)
            nodes.splice(0, index)
            parents.splice(0, index)
            keys.splice(0, index)
            scheduler.enqueueCommitPhase([batch!.flush])
          } else {
            kinds.length = 0
            runtimes.length = 0
            slots.length = 0
            nodes.length = 0
            parents.length = 0
            keys.length = 0
            batch!.scheduled = false
          }
        }
      },
    }
    schedulerCommitBatches.set(scheduler, batch)
  }
  return batch
}

function enqueueMixinCommit(
  scheduler: Scheduler,
  kind: CommitOpKind,
  runtime: HostMixinRuntime,
  slot?: MixinSlot,
  node?: Element,
  parent?: ParentNode,
  key?: Key,
): void {
  let batch = getCommitBatch(scheduler)
  batch.kinds.push(kind)
  batch.runtimes.push(runtime)
  batch.slots.push(slot)
  batch.nodes.push(node)
  batch.parents.push(parent)
  batch.keys.push(key)
  if (!batch.scheduled) {
    batch.scheduled = true
    scheduler.enqueueCommitPhase([batch.flush])
  }
}

// EventTarget scans its listeners on add/remove. Share one listener per scheduler phase.
class PhaseListeners extends Set<EventListener> {
  handleEvent(event: Event) {
    for (let listener of Array.from(this)) {
      if (!this.has(listener)) continue
      try {
        listener(event)
      } catch (error) {
        reportError(error)
      }
    }
  }
}

const schedulerPhases = new WeakMap<Scheduler, Record<SchedulerPhaseType, PhaseListeners>>()

function getPhaseListeners(scheduler: Scheduler) {
  let phases = schedulerPhases.get(scheduler)
  if (!phases) {
    phases = { beforeUpdate: new PhaseListeners(), commit: new PhaseListeners() }
    schedulerPhases.set(scheduler, phases)
  }
  return phases
}

// Stop mixins that return themselves from expanding forever.
const MAX_MIX_DESCRIPTORS = 1024

interface MixDescriptor {
  type: (...args: any[]) => unknown
  args: readonly unknown[]
}

type MixDescriptorRunner = (
  descriptor: MixDescriptor,
  index: number,
  mixinProps: ElementProps,
) => unknown

/**
 * Composes an element's `mix` descriptors into its final props.
 *
 * @param hostType Host element tag name the mixins are composed for.
 * @param props Original element props, including `mix`.
 * @param runDescriptor Runs each mixin using the caller's state and error handling.
 * @returns The composed props.
 */
export function composeMixedProps(
  hostType: string,
  props: ElementProps,
  runDescriptor: MixDescriptorRunner,
): ElementProps {
  let rawMix = props.mix
  if (!rawMix) return rawMix === undefined ? withoutMix(props) : props

  // Fast path: single mixin (JSX normalizes single mixes to a 1-element array).
  let isArr = Array.isArray(rawMix)
  let candidate = isArr ? (rawMix.length === 1 ? rawMix[0] : undefined) : rawMix
  let single =
    candidate && !Array.isArray(candidate) && !isMixable(candidate)
      ? (candidate as MixDescriptor)
      : undefined
  if (isArr && rawMix.length === 1 && !candidate) return props

  let descriptors: MixDescriptor[]
  let descriptorsCopied = true
  let composedProps: ElementProps
  let mixinProps: ElementProps | undefined
  let result: unknown
  let index = 0

  if (single) {
    mixinProps = omitMixAndContentProps(props)
    result = runDescriptor(single, 0, mixinProps)
    if (!result || isMixinElementFunction(result)) return props
    if (
      isRemixElement(result) &&
      !('mix' in result.props) &&
      !hasMixinContentProps(result.props) &&
      (isMixinElementFunction(result.type) ? result.type.__rmxMixinElementType : result.type) ===
        hostType
    ) {
      return { ...props, ...result.props, mix: rawMix }
    }
    descriptors = [single]
    composedProps = hasMixinContentProps(props) ? withoutMix(props) : mixinProps
  } else {
    descriptors = resolveMixDescriptors(props)
    if (descriptors.length === 0) return props
    descriptorsCopied = descriptors !== rawMix
    composedProps = withoutMix(props)
  }

  for (; index < descriptors.length && index < MAX_MIX_DESCRIPTORS; index++) {
    if (index > 0 || !single) {
      mixinProps ??= withoutMixinContentProps(composedProps)
      result = runDescriptor(descriptors[index], index, mixinProps)
    }
    if (!result || isMixinElementFunction(result)) continue

    if (Array.isArray(result) || !isRemixElement(result)) {
      if (!descriptorsCopied) {
        descriptors = descriptors.slice()
        descriptorsCopied = true
      }
      if (!appendMixDescriptors(result, descriptors)) {
        console.error(new Error('mixins must return a remix element'))
      }
      continue
    }

    let resultType = isMixinElementFunction(result.type)
      ? result.type.__rmxMixinElementType
      : result.type
    if (resultType !== hostType) {
      console.error(new Error('mixins must return an element with the same host type'))
      continue
    }

    let nextProps = withoutMixinContentProps(result.props, true)
    let nested = resolveMixDescriptors(nextProps)
    if (nested.length > 0) {
      if (!descriptorsCopied) {
        descriptors = descriptors.slice()
        descriptorsCopied = true
      }
      for (let i = 0; i < nested.length; i++) descriptors.push(nested[i])
    }
    composedProps = { ...composedProps, ...withoutMix(nextProps) }
    mixinProps = undefined
  }

  let nextMix = props.mix
  // A mixin can retain its input props. Do not add `mix` to that same object.
  if (nextMix !== undefined && composedProps === mixinProps) {
    return { ...composedProps, mix: nextMix }
  }
  if (nextMix !== undefined) composedProps.mix = nextMix
  return composedProps
}

function hasMixinContentProps(props: ElementProps): boolean {
  return (
    'children' in props ||
    'innerHTML' in props ||
    'srcDoc' in props ||
    'srcdoc' in props ||
    'outerHTML' in props
  )
}

function omitMixAndContentProps(props: ElementProps): ElementProps {
  let output: ElementProps = {}
  for (let key in props) {
    if (
      !Object.hasOwn(props, key) ||
      key === 'mix' ||
      key === 'children' ||
      key === 'innerHTML' ||
      key === 'srcDoc' ||
      key === 'srcdoc' ||
      key === 'outerHTML'
    ) {
      continue
    }
    if (key === '__proto__') {
      Object.defineProperty(output, key, {
        value: props[key],
        writable: true,
        enumerable: true,
        configurable: true,
      })
    } else {
      output[key] = props[key]
    }
  }
  return output
}

// JSX creation flattens nested mix arrays before composition.
function resolveMixDescriptors(props: ElementProps): MixDescriptor[] {
  let mix = props.mix
  if (!mix) return []
  if (Array.isArray(mix)) {
    let allFlat = true
    for (let i = 0; i < mix.length; i++) {
      let item = mix[i]
      if (!item || Array.isArray(item) || isMixable(item)) {
        allFlat = false
        break
      }
    }
    if (allFlat) return mix as MixDescriptor[]
  } else if (!isMixable(mix)) {
    return [mix] as MixDescriptor[]
  }
  let output: MixDescriptor[] = []
  flattenMixInput(mix, output)
  return output
}

function withoutMix(props: ElementProps): ElementProps {
  if (!('mix' in props)) return props
  let { mix: _mix, ...output } = props
  return output
}

function withoutMixinContentProps(props: ElementProps, returned = false): ElementProps {
  if (!hasMixinContentProps(props)) return props
  if (returned) console.error(new Error('mixins must not return children or raw HTML props'))
  let {
    children: _children,
    innerHTML: _innerHTML,
    srcDoc: _srcDoc,
    srcdoc: _srcdoc,
    outerHTML: _outerHTML,
    ...output
  } = props
  return output
}

function isMixinElementFunction(
  value: unknown,
): value is ((...args: unknown[]) => unknown) & { __rmxMixinElementType: string } {
  return typeof value === 'function' && '__rmxMixinElementType' in value
}

function appendMixDescriptors(value: unknown, output: MixDescriptor[]): boolean {
  let start = output.length
  flattenMixInput(value, output)
  for (let i = start; i < output.length; i++) {
    if (!isMixinDescriptor(output[i])) {
      output.length = start
      return false
    }
  }
  return true
}
