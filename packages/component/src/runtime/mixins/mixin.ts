import type { Component, ComponentHandle, Context, FrameHandle } from '../component.ts'
import {
  activeSchedulerUpdateParents,
  getAbortError,
  invariant,
  isMixinDescriptor,
  isRemixElement,
  jsx,
  MIXIN_RUNTIME,
  normalizeElementProps,
  setDefaultMixinDriver,
  type ElementFunction,
  type ElementProps,
  type Key,
  type RemixElement,
  type TypedEventTarget,
} from '../vnode.ts'
import { EMPTY_PROPS, ROOT_VNODE } from '../core.ts'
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
  type RootVNode,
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
  mix?: MixValue<node, props>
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
   * Queues work after pending DOM updates and commit-phase callbacks.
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
 * Accepted authoring shape for the `mix` prop on host elements.
 * Nested arrays are flattened and falsy entries are ignored, allowing conditional mixins.
 */
export type MixInput<
  node extends EventTarget = Element,
  props extends ElementProps = ElementProps,
> = NestedMixValue<MixinInputDescriptor<node, props>>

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

type MixinSlot = {
  type: AnyMixinType
  runner: AnyMixinRunner
  active: boolean
  target?: EventTarget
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
  teardown(): void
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
}

export interface BlockMixState {
  node: CommittedHostNode
  parent: RootVNode
  bound: boolean
  disposed: boolean
  dispose(detach: boolean, removeDom?: () => void): boolean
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
  ): RuntimeHostProps
  shouldDispatchInline(node: Node): boolean
  syncBlockHost(
    prev: BlockMixState | undefined,
    el: Element,
    tag: string,
    rawProps: ElementProps,
    context: ReconcileContext,
    ctxMap: Map<ElementFunction, ComponentHandle> | undefined,
    getContext: ((type: ElementFunction) => unknown) | undefined,
    blockParent: { kind: string; _parent?: any } | null,
    isSvg: boolean,
    hydrating: boolean,
  ): BlockMixState
}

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
  resolve(node, parent, frame, scheduler, state) {
    if (state) {
      ;(state as HostMixinRuntime).setParent(parent)
    } else {
      state = new HostMixinRuntime(node.type, frame, scheduler, parent)
    }
    ;(node._aux ??= new HostAux()).mix = state
    return state.resolve(node.type, node.props)
  },
  shouldDispatchInline(node) {
    return (
      !activeSchedulerUpdateParents?.length ||
      !activeSchedulerUpdateParents.some((p) => p instanceof Node && p.contains(node))
    )
  },
  syncBlockHost(
    prev,
    el,
    tag,
    rawProps,
    context,
    ctxMap,
    getContext,
    blockParent,
    isSvg,
    hydrating,
  ) {
    let props = normalizeElementProps(rawProps)
    let state = prev
    if (!state) {
      let parent: RootVNode = {
        kind: 'root',
        type: ROOT_VNODE,
        _children: [],
        _svg: isSvg,
        _ctx: ctxMap,
        _getContext: getContext,
        _blockParent: blockParent,
      }
      let node: CommittedHostNode = {
        kind: 'host',
        type: tag,
        key: undefined,
        props,
        _mp: EMPTY_PROPS,
        _children: [],
        _dom: el,
        _parent: parent,
        _svg: isSvg,
        _ctx: ctxMap,
        _cleanup: 0,
      }
      state = {
        node,
        parent,
        bound: false,
        disposed: false,
        dispose(detach, removeDom) {
          if (state!.disposed) return false
          state!.disposed = true
          let mix = node._aux?.mix
          if (detach && removeDom && mix?.hasBeforeRemove && el.parentNode) {
            let deferred = mix.deferRemoval(node, el.parentNode, context, () => {
              node._aux?.ctrl?.dispose(false)
              mix.teardown()
              removeDom()
            })
            if (deferred) return true
          }
          node._aux?.ctrl?.dispose(false)
          mix?.teardown()
          return false
        },
      }
    } else {
      state.parent._ctx = ctxMap
      state.parent._getContext = getContext
      state.parent._blockParent = blockParent
      state.node._ctx = ctxMap
      state.node.props = props
    }

    let node = state.node
    let prevMp = node._mp
    let next = mixinDriver.resolve(
      node,
      state.parent,
      context.frame,
      context.scheduler,
      node._aux?.mix,
    )
    let nm = (
      context.frame.$runtime as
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
    if (nm) next = nm.resolveResourceNonce(tag, next, state.parent)
    patchHostProps(prevMp, next, el, isSvg, hydrating, tag)
    node._mp = next
    syncHostControls(node, context.scheduler)
    if (!state.bound && node._aux?.mix) {
      state.bound = true
      let st = state
      context.scheduler.enqueueCommitPhase([
        () => {
          if (!st.disposed && el.parentNode) {
            node._aux?.mix?.bind(node, context, false, el.parentNode)
          }
        },
      ])
    }
    return state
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

class HostMixinRuntime implements MixinRuntime {
  readonly driver = mixinDriver
  readonly frame: FrameHandle
  readonly element: MixinElement<Element, ElementProps>
  #scheduler: Scheduler
  #parent: VNodeParent
  #runners: MixinSlot[] = []
  #activeCount = 0
  #active: MixinSlot | undefined
  #boundNode: Element | undefined
  #boundParent: ParentNode | undefined
  #boundTarget: CommittedHostNode | undefined
  #controller: AbortController | undefined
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
          task(this.#boundNode, this.#getLifetime())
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
      ;(this.#active.target ??= new EventTarget()).addEventListener(type, listener, options)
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
      return this.#active.target?.dispatchEvent(event) ?? false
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

  #dispatch(slot: MixinSlot, type: keyof MixinHandleEventMap<Element>, props?: object): void {
    if (!slot.target || !slot.active) return
    let bit = getEventBit(type)
    if (bit && !(slot.mask & bit)) return
    let prev = this.#active
    this.#active = slot
    try {
      slot.target.dispatchEvent(props ? Object.assign(new Event(type), props) : new Event(type))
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
    slot.controller?.abort()
    this.#activeCount--
    if (slot === this.#active) this.#active = undefined
    if (this.#activeCount === 0) this.#unsubscribePhases()
  }

  #removeSlot(slot: MixinSlot): void {
    this.#dispatch(slot, 'remove')
    this.#release(slot)
  }

  #queueBind(slot: MixinSlot, type: 'insert' | 'reclaimed'): void {
    let bit = type === 'insert' ? LISTEN_INSERT : LISTEN_RECLAIMED
    if (!(slot.mask & bit)) return
    let node = this.#boundNode!
    let parent = this.#boundParent!
    let key = this.#boundTarget?.key
    this.#scheduler.enqueueCommitPhase([() => this.#dispatch(slot, type, { node, parent, key })])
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
      if (slot.mask & LISTEN_BEFORE_REMOVE) this.#dispatch(slot, 'beforeRemove', { persistNode })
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
    let node = this.#boundNode
    let target = this.#boundTarget
    return new Promise<AbortSignal>((resolve) => {
      this.#scheduler.enqueueWork([
        () => {
          if (this.#removal !== 'active') return resolve(this.#getLifetime())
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
  }

  resolve(type: string, props: ElementProps): ElementProps {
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
          let setup = descriptor.type(
            this as unknown as AnyMixinHandle,
            type,
          ) as AnyMixinSetupResult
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
        if (prev) this.#scheduler.enqueueCommitPhase([() => this.#removeSlot(prev)])
        this.#runners[index] = slot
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
        let type: 'insert' | 'reclaimed' = reclaimed ? 'reclaimed' : 'insert'
        let node = this.#boundNode
        let key = target.key
        this.#scheduler.enqueueCommitPhase([
          () => {
            let runners = this.#runners
            let payload: { node: Element; parent: ParentNode; key?: Key } | undefined
            for (let i = 0; i < runners.length; i++) {
              let slot = runners[i]
              if (slot.mask & bit) {
                this.#dispatch(slot, type, (payload ??= { node, parent: domParent, key }))
              }
            }
          },
        ])
      }
    }
  }

  cancelRemoval(): void {
    if (typeof this.#removal !== 'object') return
    this.#removal.controller.abort(getAbortError())
    this.#removal = 'active'
  }

  teardown(): void {
    this.#boundNode = this.#boundParent = this.#boundTarget = undefined
    this.#prepareRemoval()
    if (typeof this.#removal === 'object') {
      this.#removal.controller.abort(getAbortError())
      this.#removal = 'removing'
    }
    this.#scheduler.enqueueCommitPhase([
      () => {
        let runners = this.#runners
        if (this.#runtimeMask & LISTEN_REMOVE) {
          for (let i = 0; i < runners.length; i++) this.#dispatch(runners[i], 'remove')
        }
        for (let i = 0; i < runners.length; i++) this.#release(runners[i])
        runners.length = 0
        this.#unsubscribePhases()
        this.#removal = 'removed'
        this.#controller?.abort()
      },
    ])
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
    let payload: { node: Element } | undefined
    let runners = this.#runners
    for (let i = 0; i < runners.length; i++) {
      let slot = runners[i]
      if (slot.mask & bit) this.#dispatch(slot, type, (payload ??= { node }))
    }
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
  let single = isArr
    ? rawMix.length === 1
      ? (rawMix[0] as MixDescriptor | undefined)
      : undefined
    : (rawMix as MixDescriptor)
  if (isArr && rawMix.length === 1 && !single) return props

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
      let previousLength = descriptors.length
      if (!appendMixDescriptors(result, descriptors)) {
        descriptors.length = previousLength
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
  let {
    mix: _mix,
    children: _children,
    innerHTML: _innerHTML,
    srcDoc: _srcDoc,
    srcdoc: _srcdoc,
    outerHTML: _outerHTML,
    ...output
  } = props
  return output
}

// JSX creation flattens nested mix arrays before composition.
function resolveMixDescriptors(props: ElementProps): MixDescriptor[] {
  let mix = props.mix
  if (!mix) return []
  if (Array.isArray(mix)) {
    let allTruthy = true
    for (let i = 0; i < mix.length; i++) {
      if (!mix[i]) {
        allTruthy = false
        break
      }
    }
    return allTruthy ? (mix as MixDescriptor[]) : (mix.filter(Boolean) as MixDescriptor[])
  }
  return [mix] as MixDescriptor[]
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
  if (!value) return true
  if (Array.isArray(value)) {
    for (let item of value) {
      if (!appendMixDescriptors(item, output)) return false
    }
    return true
  }
  if (!isMixinDescriptor(value)) return false
  output.push(value)
  return true
}
