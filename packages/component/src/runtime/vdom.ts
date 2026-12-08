import type { PortalNodeRenderer, PortalRanges } from './portal.ts'
import type { NonceManager, ResourceNonces } from './nonce.ts'
import type {
  ComponentConfig,
  ComponentErrorEvent,
  ComponentHandle,
  Context,
  FrameHandle,
  FrameHandleEventMap,
  FrameProps,
  FrameReloadStartEvent,
  FrameReloadStartEventInit,
  Handle,
  NoContext,
  PortalProps,
  RenderFn,
  Task,
  UpdateQueue,
} from './component.ts'
import type { ClientEntryBoundaryRuntime, FrameMountState, ResolveFrame } from './frame-runtime.ts'
import {
  componentStalenessCheck,
  defaultMixinDriver,
  DIRECT_CSS,
  DIRECT_EVENT,
  DIRECT_REF,
  Fragment,
  FRAME_NODE,
  invariant,
  isEmptyChild,
  isMixinDescriptor,
  isPrimitiveChild,
  isRemixElement,
  isRemixNode,
  jsx,
  MIXIN_RUNTIME,
  normalizeChildren,
  normalizeUnsafeHTMLProps,
  Portal,
  PORTAL_NODE,
  REMIX_ELEMENT,
  roots,
  setActiveSchedulerUpdateParents,
  TypedEventTarget,
  type ElementFunction,
  type ElementProps,
  type ElementType,
  type Key,
  type RemixElement,
  type RemixNode,
} from './vnode.ts'
import type { MixinDriver, MixinRuntime, MixinRuntimeValue } from './mixins/mixin.ts'
import type { DirectEventState, DirectEventSync, OnMixinDescriptor } from './mixins/on-mixin.ts'
import type { DirectRefState, DirectRefSync, RefMixinDescriptor } from './mixins/ref-mixin.ts'
import type {
  CssMixinRuntimeDescriptor,
  DirectCssState,
  DirectCssSync,
} from '../style/css-mixin.ts'
import type { StyleManager } from '../style/stylesheet.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

function registerRoot(root: VirtualRoot): void {
  roots.add(root)
}

function unregisterRoot(root: VirtualRoot): void {
  roots.delete(root)
}

// -- Component runtime & handle helpers --

export function createComponentErrorEvent(error: unknown): ComponentErrorEvent {
  return new ErrorEvent('error', { error }) as ComponentErrorEvent
}

export function getComponentError(event: Event): unknown {
  return (event as { error?: unknown }).error
}

export function createFrameReloadStartEvent(
  init: FrameReloadStartEventInit,
): FrameReloadStartEvent {
  return Object.assign(new Event('reloadStart'), {
    src: init.src,
    method: init.method,
    encType: init.encType,
    formData: init.formData ?? null,
    element: init.element ?? null,
    submitter: init.submitter ?? null,
    finished: init.finished,
  })
}

export function createComponent<C = NoContext>(config: ComponentConfig): ComponentHandle<C> {
  return new ComponentInstance<C>(
    config.type,
    config.frame,
    undefined,
    config.id,
    config.getContext,
    config.frames,
    config.signal,
  )
}

class ComponentContext<C> implements Context<C> {
  #instance: ComponentInstance<C>

  constructor(instance: ComponentInstance<C>) {
    this.#instance = instance
  }

  set(value: C): void {
    this.#instance.setContextValue(value)
  }

  get(type: ElementType | symbol): any {
    return typeof type === 'function'
      ? this.#instance.lookupContext(type as ElementFunction)
      : undefined
  }
}

class ComponentInstance<C = NoContext> implements ComponentHandle<C> {
  frame: FrameHandle
  props: ElementProps = {}
  #type: ElementFunction
  #id: string | undefined
  #vParent: VNodeParent | undefined
  #getContextOverride: ((type: ElementFunction) => unknown) | undefined
  #framesOverride: Handle['frames'] | undefined
  #signalOverride: AbortSignal | undefined
  #connectedController: AbortController | undefined
  #contextValue: C | undefined
  #hasContext = false
  #renderController: AbortController | undefined
  #renderFn: RenderFn | undefined
  #removed = false
  #phase: 0 | 1 | 2 = 0 // 0=idle, 1=setup, 2=render
  #updateQueue: UpdateQueue | undefined
  #updateVNode: CommittedComponentNode | undefined
  #updateDomParent: ParentNode | undefined
  #tasks: Task[] | undefined
  #updateBound: (() => Promise<AbortSignal>) | undefined
  #queueTaskBound: ((task: Task) => void) | undefined
  #contextObj: ComponentContext<C> | undefined
  #lastRawProps: ElementProps | undefined

  constructor(
    type: ElementFunction,
    frame: FrameHandle,
    vParent?: VNodeParent,
    id?: string,
    getContextOverride?: (type: ElementFunction) => unknown,
    framesOverride?: Handle['frames'],
    signalOverride?: AbortSignal,
  ) {
    this.#type = type
    this.frame = frame
    this.#vParent = vParent
    this.#id = id
    this.#getContextOverride = getContextOverride
    this.#framesOverride = framesOverride
    this.#signalOverride = signalOverride
  }

  get id(): string {
    return (this.#id ??= `c${++idCounter}`)
  }

  get frames(): Handle['frames'] {
    return this.#framesOverride ?? getFrameFrames(this.frame)
  }

  get context(): Context<C> {
    return (this.#contextObj ??= new ComponentContext(this))
  }

  get signal(): AbortSignal {
    return this.#signalOverride ?? (this.#connectedController ??= new AbortController()).signal
  }

  get update(): () => Promise<AbortSignal> {
    return (this.#updateBound ??= () => this.#doUpdate())
  }

  get queueTask(): (task: Task) => void {
    return (this.#queueTaskBound ??= (task: Task) => {
      ;(this.#tasks ??= []).push(task)
    })
  }

  #doUpdate(): Promise<AbortSignal> {
    if (this.#removed) return Promise.resolve((sharedAbortedSignal ??= AbortSignal.abort()))
    let name = this.#type.name || 'Anonymous'
    if (this.#phase === 1) {
      console.warn(
        `Ignored handle.update() while ${name} is running its setup function. The initial render includes setup changes.`,
      )
      return new Promise((resolve) => (this.#tasks ??= []).push(resolve))
    }
    if (this.#phase !== 0 || !this.#updateQueue || !this.#updateVNode || !this.#updateDomParent) {
      let when =
        this.#phase !== 0
          ? `while ${name} is running its render function`
          : `before ${name}'s initial render commits`
      throw new Error(
        `Cannot call handle.update() ${when}. Call it from an event handler or handle.queueTask() instead.`,
      )
    }
    let queue = this.#updateQueue
    let vnode = this.#updateVNode
    let domParent = this.#updateDomParent
    return new Promise((resolve) => {
      ;(this.#tasks ??= []).push(resolve)
      queue.enqueue(vnode, domParent)
    })
  }

  setVParent(vParent: VNodeParent): void {
    this.#vParent = vParent
  }

  setContextValue(value: C): void {
    this.#contextValue = value
    this.#hasContext = true
  }

  hasContextValue(): boolean {
    return this.#hasContext
  }

  lookupContext(type: ElementFunction): unknown {
    if (this.#getContextOverride) return this.#getContextOverride(type)
    return this.#vParent ? findContextFromAncestry(this.#vParent, type) : undefined
  }

  #dequeueTasks(signal?: AbortSignal): Array<() => void> {
    let tasks = this.#tasks
    if (!tasks || tasks.length === 0) return EMPTY_TASKS
    if (signal === undefined) {
      for (let i = 0; i < tasks.length; i++) {
        if (tasks[i].length >= 1) {
          this.#renderController ??= new AbortController()
          break
        }
      }
    }
    let resolved =
      signal ?? this.#renderController?.signal ?? (sharedAbortedSignal ??= AbortSignal.abort())
    let out = new Array<() => void>(tasks.length)
    for (let i = 0; i < tasks.length; i++) {
      let task = tasks[i]
      out[i] = () => task(resolved)
    }
    tasks.length = 0
    return out
  }

  renderValue(nextProps: ElementProps): RemixNode {
    if (this.#removed) {
      console.warn('render called after component was removed, potential application memory leak')
      return null
    }
    if (this.#renderController) {
      this.#renderController.abort()
      this.#renderController = undefined
    }
    if (this.#lastRawProps !== nextProps) {
      syncProps(this.props, nextProps, this.#renderFn === undefined)
      this.#lastRawProps = nextProps
    }

    let element: RemixNode
    try {
      if (!this.#renderFn) {
        this.#phase = 1
        let result = (this.#type as unknown as (h: Handle<ElementProps, C>) => unknown)(
          this as unknown as Handle<ElementProps, C>,
        )
        if (typeof result !== 'function') {
          throw new Error(
            `${this.#type.name || 'Anonymous'} must return a render function, received ${typeof result}`,
          )
        }
        this.#renderFn = result as RenderFn
      }
      this.#phase = 2
      element = this.#renderFn()
    } finally {
      this.#phase = 0
    }
    return element
  }

  flushTasks(): Array<() => void> {
    return this.#tasks && this.#tasks.length > 0 ? this.#dequeueTasks() : EMPTY_TASKS
  }

  render(nextProps: ElementProps): [RemixNode, Array<() => void>] {
    let element = this.renderValue(nextProps)
    return [element, this.flushTasks()]
  }

  remove(): Array<() => void> {
    if (this.#removed) return EMPTY_TASKS
    this.#removed = true
    this.#connectedController?.abort()
    if (this.#renderController) {
      this.#renderController.abort()
      this.#renderController = undefined
    }
    return this.#tasks && this.#tasks.length > 0
      ? this.#dequeueTasks((sharedAbortedSignal ??= AbortSignal.abort()))
      : EMPTY_TASKS
  }

  setScheduleUpdate(queue: UpdateQueue, vnode: object, domParent: ParentNode): void {
    this.#updateQueue = queue
    this.#updateVNode = vnode as CommittedComponentNode
    this.#updateDomParent = domParent
  }

  getContextValue(): C | undefined {
    return this.#contextValue
  }

  isRemoved(): boolean {
    return this.#removed
  }
}

// Shared empty result and aborted signal so the common no-task removal path
// (large subtree teardowns dispose many components at once) allocates nothing.
const EMPTY_TASKS: Array<() => void> = []
let sharedAbortedSignal: AbortSignal | undefined

function syncProps(target: ElementProps, next: ElementProps, isInitial = false): void {
  if (!isInitial) {
    for (let key in target) {
      if (!Object.hasOwn(next, key)) {
        delete target[key]
      }
    }
  }

  for (let key in next) {
    if (key === '__proto__') {
      Object.defineProperty(target, key, {
        value: next[key],
        writable: true,
        enumerable: true,
        configurable: true,
      })
    } else {
      target[key] = next[key]
    }
  }
}

/**
 * Creates a frame handle with default no-op implementations for testing and internal wiring.
 *
 * @param def Partial frame-handle implementation to merge with the defaults.
 * @returns A frame handle object.
 */
export function createFrameHandle(
  def?: Partial<{
    src: string
    replace: FrameHandle['replace']
    reload: FrameHandle['reload']
    $runtime: FrameHandle['$runtime']
  }>,
): FrameHandle {
  return Object.assign(
    new TypedEventTarget<FrameHandleEventMap>(),
    {
      src: '/',
      replace: notImplemented('replace not implemented'),
      reload: notImplemented('reload not implemented'),
    },
    def,
  )
}

function notImplemented(msg: string) {
  return (): never => {
    throw new Error(msg)
  }
}

// -- Virtual roots & scheduler --

/**
 * Events emitted by virtual roots.
 */
export type VirtualRootEventMap = {
  /** A component render or queued task failed. */
  error: ComponentErrorEvent
}

/**
 * Root controller returned by {@link createRoot} and {@link createRangeRoot}.
 */
export type VirtualRoot = TypedEventTarget<VirtualRootEventMap> & {
  /**
   * Renders a tree, reusing existing DOM and component instances where possible.
   * The first render hydrates existing container or range content.
   *
   * @param element Tree to render, or `null` to remove the current tree.
   */
  render: (element: RemixNode) => void
  /** Renders the most recently supplied tree again, or does nothing before the first render. */
  reconcile: () => void
  /**
   * Removes the rendered tree and releases root listeners and component resources.
   * Host removal can remain pending while mixin teardown callbacks finish.
   */
  dispose: () => void
  /** Synchronously drains pending DOM work and tasks without waiting for asynchronous work. */
  flush: () => void
}

/**
 * Options for creating a virtual DOM root with {@link createRoot} or {@link createRangeRoot}.
 */
export type VirtualRootOptions = {
  /** Existing frame runtime to share with this root instead of creating one from `frameInit`. */
  frame?: FrameHandle
  /** Resolves context from outside this root when no matching provider exists inside it. */
  getContext?: (type: ElementFunction) => unknown
  /** Scheduler to share with related roots (defaults to a new scheduler). */
  scheduler?: Scheduler
  /** Style manager used to adopt server styles and manage generated CSS. */
  styleManager?: StyleManager
  /** Frame resolution for standalone roots that render `<Frame>` without calling `run()`. */
  frameInit?: {
    /** Source URL for the root's frame context (defaults to `'/'`). */
    src?: string
    /** Resolves content for frames rendered inside this root. */
    resolveFrame: ResolveFrame
    /** Loads client entries encountered in resolved frame content. */
    loadModule?: (moduleUrl: string, exportName: string) => Promise<Function> | Function
  }
}

/**
 * Creates a virtual root bounded by two DOM nodes.
 *
 * @param boundaries Start and end nodes sharing a parent. Only the content between them is owned.
 * @param options Root configuration.
 * @returns A virtual root controller.
 */
export function createRangeRoot(
  boundaries: [Node, Node],
  options: VirtualRootOptions = {},
): VirtualRoot {
  let [start, end] = boundaries
  let container = end.parentNode
  invariant(container, 'Expected parent node')
  invariant(start.parentNode === container, 'Boundaries must share parent')
  let markerData = start.nodeType === 8 ? (start as Comment).data.trim() : ''
  let hydrationId = markerData.startsWith('rmx:h:') ? markerData.slice(6) : undefined
  return createVirtualRoot(container, start.nextSibling, options, start, end, hydrationId)
}

/**
 * Creates a virtual root for a host container element.
 *
 * @param container Host element to render into.
 * @param options Root configuration.
 * @returns A virtual root controller.
 */
export function createRoot(container: HTMLElement, options: VirtualRootOptions = {}): VirtualRoot {
  let start: ChildNode | null = null
  let styleRoot: HTMLElement | undefined
  if (hasServerContent(container)) {
    if (options.styleManager) {
      options.styleManager.adoptServerStyles(container)
      // Adoption can remove or replace the first node.
      if (hasServerContent(container)) start = container.firstChild
    } else {
      start = container.firstChild
      styleRoot = container
    }
  }
  return createVirtualRoot(container, start, options, undefined, undefined, undefined, styleRoot)
}

function hasServerContent(container: HTMLElement): boolean {
  // Templates serialize their content fragment. For ordinary elements, a child tag
  // proves there is markup without serializing the entire subtree.
  if (container.localName !== 'template' && container.firstElementChild) return true
  return container.innerHTML.trim() !== ''
}

function createVirtualRoot(
  parent: ParentNode,
  hydrationStart: Node | null,
  options: VirtualRootOptions,
  rangeStart?: Node,
  rangeEnd?: Node,
  pendingHydrationId?: string,
  styleRoot?: HTMLElement,
): VirtualRoot {
  let vroot: CommittedVNode | null = null
  let currentElement: RemixNode | undefined
  let styles = options.styleManager

  let eventTarget = new TypedEventTarget<VirtualRootEventMap>()
  let scheduler =
    options.scheduler ?? createScheduler(parent.ownerDocument ?? document, eventTarget)
  let frameStub =
    options.frame ??
    createRootFrameHandle(options.frameInit, eventTarget, scheduler, styles, styleRoot)
  let context: ReconcileContext = {
    frame: frameStub,
    scheduler,
    styles,
    rootTarget: eventTarget,
  }

  function forwardDomError(event: Event) {
    eventTarget.dispatchEvent(createComponentErrorEvent(getComponentError(event)))
  }
  parent.addEventListener('error', forwardDomError)

  let root = Object.assign(eventTarget, {
    render(element: RemixNode) {
      if (currentElement === undefined) parent.addEventListener('error', forwardDomError)
      currentElement = element

      let nonceManager = (frameStub.$runtime as { nonceManager?: NonceManager } | undefined)
        ?.nonceManager
      if (!isComponentElement(element)) validateRawRoot(element)
      let vParent: RootVNode = {
        kind: 'root',
        type: ROOT_VNODE,
        _children: [],
        _svg: false,
        _nonces: nonceManager?.getRootResourceNonces(root),
        _getContext: options.getContext,
        _rangeStart: rangeStart,
        _rangeEnd: rangeEnd,
        _hid: pendingHydrationId,
      }
      scheduler.enqueueWork([
        () => {
          let cursor = hydrationStart === null ? undefined : acquireCursor(hydrationStart)
          try {
            let committed = diffRawNodes(
              vroot,
              element,
              parent,
              vParent,
              context,
              rangeEnd ?? null,
              cursor,
            )
            vParent._children = [committed]
            vroot = committed
            hydrationStart = null
            restoreAncestorSelect(parent)
          } finally {
            if (cursor) releaseCursor()
          }
        },
      ])
      scheduler.dequeue()
    },

    reconcile() {
      if (currentElement === undefined) return
      root.render(currentElement)
    },

    dispose() {
      parent.removeEventListener('error', forwardDomError)
      unregisterRoot(root)
      currentElement = undefined

      if (!vroot) return
      let current = vroot
      vroot = null
      scheduler.enqueueWork([
        () => {
          remove(current, parent, context)
          restoreAncestorSelect(parent)
        },
      ])
      scheduler.dequeue()
    },

    flush() {
      scheduler.dequeue()
    },
  })

  registerRoot(root)
  return root
}

function createRootFrameHandle(
  init: VirtualRootOptions['frameInit'],
  errorTarget: EventTarget,
  scheduler: Scheduler,
  styleManager: StyleManager | undefined,
  styleRoot: HTMLElement | undefined,
): FrameHandle {
  let frame = createFrameHandle({ src: init?.src ?? '/' })
  frame.$runtime = {
    styleManager,
    styleRoot,
    frameInit: init,
    errorTarget,
    scheduler,
    resolveFrame: missingFrameRuntime,
  }
  return frame
}

export function missingFrameRuntime(): never {
  throw new Error(
    'Cannot render <Frame /> without frame runtime. Use run() or pass frameInit to createRoot/createRangeRoot.',
  )
}

type EmptyFn = () => void
type CommitTarget = { flushBind(): void }
type CommitQueueEntry = EmptyFn | CommitTarget
type SchedulerPhaseType = 'beforeUpdate' | 'commit'
type SchedulerPhaseListener = EventListenerOrEventListenerObject | null

/**
 * Scheduler API used by the reconciler and frame runtime.
 */
export interface Scheduler {
  enqueue(vnode: CommittedComponentNode, domParent: ParentNode): void
  enqueueWork(newTasks: EmptyFn[]): void
  enqueueCommitPhase(newTasks: EmptyFn[]): void
  enqueueCommitTarget(target: CommitTarget): void
  enqueueTasks(newTasks: EmptyFn[]): void
  addEventListener(
    type: SchedulerPhaseType,
    listener: SchedulerPhaseListener,
    options?: AddEventListenerOptions | boolean,
  ): void
  removeEventListener(
    type: SchedulerPhaseType,
    listener: SchedulerPhaseListener,
    options?: EventListenerOptions | boolean,
  ): void
  dequeue(): void
}

const CASCADING_UPDATE_LIMIT = 50

export type SchedulerPhaseEvent = Event & {
  parents: ParentNode[]
}

/**
 * Creates the DOM update scheduler used by the component runtime.
 *
 * @param doc Document associated with the rendered tree.
 * @param rootTarget Event target that receives runtime errors.
 * @returns A scheduler instance.
 */
export function createScheduler(doc: Document, rootTarget: EventTarget): Scheduler {
  void doc
  let scheduled = new Map<CommittedComponentNode, ParentNode>()
  let workTasks: EmptyFn[] = []
  let commitPhaseTasks: CommitQueueEntry[] = []
  let postCommitTasks: EmptyFn[] = []
  let flushState = 0 // 0=idle, 1=scheduled, 2=flushing
  let cascading:
    | {
        total: number
        byNode: WeakMap<CommittedComponentNode, number>
        byName: Map<string, number>
      }
    | undefined
  let phaseEvents: EventTarget | undefined

  function dispatchError(error: unknown) {
    console.error(error)
    rootTarget.dispatchEvent(createComponentErrorEvent(error))
  }

  function formatCounts(counts: Map<string, number>) {
    return Array.from(counts, ([name, count]) => `${name} x${count}`).join(', ')
  }

  function trackCascadingUpdate(vnode: CommittedComponentNode): boolean {
    if (!cascading) {
      cascading = { total: 0, byNode: new WeakMap(), byName: new Map() }
      setTimeout(() => {
        cascading = undefined
      }, 0)
    }
    let name = vnode.type.name || 'Anonymous'
    let nodeCount = (cascading.byNode.get(vnode) ?? 0) + 1
    cascading.byNode.set(vnode, nodeCount)
    cascading.byName.set(name, (cascading.byName.get(name) ?? 0) + 1)

    if (++cascading.total === CASCADING_UPDATE_LIMIT) {
      console.warn(
        `${cascading.total} cascading component updates detected in one event loop turn. Consider reducing hydration regions. Components: ${formatCounts(cascading.byName)}`,
      )
    }
    if (nodeCount > CASCADING_UPDATE_LIMIT) {
      dispatchError(
        new Error(
          `handle.update() infinite loop detected in ${name} after ${nodeCount} cascading updates. Components: ${formatCounts(cascading.byName)}`,
        ),
      )
      return false
    }
    return true
  }

  function flushCommitQueue(queue: CommitQueueEntry[]) {
    if (queue.length === 0) return
    let index = 0
    try {
      while (index < queue.length) {
        let task = queue[index++]
        try {
          if (typeof task === 'function') task()
          else task.flushBind()
        } catch (error) {
          dispatchError(error)
        }
      }
    } finally {
      if (index < queue.length) queue.splice(0, index)
      else queue.length = 0
    }
  }

  function flushQueue(queue: EmptyFn[]) {
    if (queue.length === 0) return
    let index = 0
    try {
      while (index < queue.length) {
        let task = queue[index++]
        try {
          task()
        } catch (error) {
          dispatchError(error)
        }
      }
    } finally {
      if (index < queue.length) queue.splice(0, index)
      else queue.length = 0
    }
  }

  function dispatchPhase(type: SchedulerPhaseType, parents: ParentNode[]) {
    phaseEvents?.dispatchEvent(Object.assign(new Event(type), { parents }))
  }

  function flush() {
    if (flushState === 2) return
    flushState = 2
    try {
      while (
        scheduled.size ||
        workTasks.length ||
        commitPhaseTasks.length ||
        postCommitTasks.length
      ) {
        let batch = scheduled
        scheduled = new Map()

        let updateParents = batch.size ? Array.from(new Set(batch.values())) : []
        setActiveSchedulerUpdateParents(updateParents)
        dispatchPhase('beforeUpdate', updateParents)

        for (let [vnode, domParent] of batch) {
          let skipped = false
          for (let p = vnode._parent; p.kind !== 'root'; p = p._parent) {
            if (p.kind === 'component' && batch.has(p as CommittedComponentNode)) {
              skipped = true
              break
            }
          }
          if (skipped) continue
          if (!trackCascadingUpdate(vnode)) return
          try {
            renderComponent(vnode._content, vnode, domParent, vnode._context)
            restoreAncestorSelect(domParent)
          } catch (error) {
            dispatchError(error)
          }
        }

        flushQueue(workTasks)
        setActiveSchedulerUpdateParents(undefined)

        flushCommitQueue(commitPhaseTasks)
        dispatchPhase('commit', updateParents)
        flushQueue(postCommitTasks)
      }
    } finally {
      setActiveSchedulerUpdateParents(undefined)
      flushState = 0
    }
  }

  function scheduleFlush() {
    if (flushState) return
    flushState = 1
    queueMicrotask(flush)
  }

  return {
    enqueue(vnode, domParent) {
      scheduled.set(vnode, domParent)
      scheduleFlush()
    },
    enqueueWork(tasks) {
      workTasks.push(...tasks)
      scheduleFlush()
    },
    enqueueCommitPhase(tasks) {
      commitPhaseTasks.push(...tasks)
      scheduleFlush()
    },
    enqueueCommitTarget(target) {
      commitPhaseTasks.push(target)
      scheduleFlush()
    },
    enqueueTasks(tasks) {
      postCommitTasks.push(...tasks)
      scheduleFlush()
    },
    addEventListener(type, listener, options) {
      ;(phaseEvents ??= new EventTarget()).addEventListener(type, listener, options)
    },
    removeEventListener(type, listener, options) {
      phaseEvents?.removeEventListener(type, listener, options)
    },
    dequeue: flush,
  }
}

// -- Reconciler --

export const ROOT_VNODE = Symbol('ROOT_VNODE')

export type VNodeKind =
  | 'root'
  | 'empty'
  | 'text'
  | 'fragment'
  | 'host'
  | 'component'
  | 'client-entry'
  | 'frame'
  | 'portal'

export type RuntimeElementProps = { [name: string]: unknown }

export type RuntimeHostProps = RuntimeElementProps & {
  children?: RemixNode
  innerHTML?: string
  srcDoc?: string
  srcdoc?: string
  mix?: MixinRuntimeValue
}

type PortalComponent = ElementFunction & { readonly [PORTAL_NODE]: PortalNodeRenderer }

type InputNodeBase<kind extends VNodeKind, type> = {
  kind: kind
  type: type
  key?: Key
  _parent?: never
}

export type NonRenderNode = InputNodeBase<'empty', false>
export type TextNode = InputNodeBase<'text', null> & { _text: string }
export type FragmentNode = InputNodeBase<'fragment', typeof Fragment> & { _children: VNodeInput[] }

export class HostAux {
  mix: MixinRuntime | undefined = undefined
  evSync: DirectEventSync | undefined = undefined
  evState: DirectEventState | undefined = undefined
  evList: OnMixinDescriptor | OnMixinDescriptor[] | undefined = undefined
  evOwned = false
  css: DirectCssState | undefined = undefined
  cssClass: string | undefined = undefined
  ref: DirectRefState | undefined = undefined
  ctrl: ControlledState | undefined = undefined
  persisted: HostPersistenceState | undefined = undefined
}

type HostMixState = {
  _mp: RuntimeHostProps
  _aux?: HostAux
}

export type HostNode = InputNodeBase<'host', string> &
  Partial<HostMixState> & {
    props: RuntimeHostProps
    _children: VNodeInput[]
  }

export type ComponentNode = InputNodeBase<'component', ElementFunction> & {
  props: RuntimeElementProps
}

export type FrameNode = InputNodeBase<'frame', FrameComponent> & {
  props: RuntimeElementProps & FrameProps
}

export type PortalNode = InputNodeBase<'portal', PortalComponent> & {
  props: RuntimeElementProps & PortalProps
}

export type VNodeInput =
  | NonRenderNode
  | TextNode
  | FragmentNode
  | HostNode
  | ComponentNode
  | FrameNode
  | PortalNode

const CLEANUP_NONE = 0
const CLEANUP_HAS_WORK = 1
const CLEANUP_NO_BULK = 2

type MountedNodeBase = {
  _parent: VNodeParent
  _svg: boolean
  _ctx?: Map<ElementFunction, ComponentHandle>
  _cleanup?: number
}
type CommittedNodeBase<kind extends VNodeKind, type> = {
  kind: kind
  type: type
  key?: Key
} & MountedNodeBase

export type CommittedNonRenderNode = CommittedNodeBase<'empty', false>
export type CommittedTextNode = CommittedNodeBase<'text', null> & { _text: string; _dom: Text }
export type HostPersistenceState = { parent: ParentNode; token: number }

type ControlledState = {
  update(type: string, props: RuntimeHostProps): void
  dispose(detach: boolean): void
}

export type CommittedHostNode = CommittedNodeBase<'host', string> &
  HostMixState & {
    props: RuntimeHostProps
    _children: CommittedVNode[]
    _dom: Element
  }

export type CommittedFragmentNode = CommittedNodeBase<'fragment', typeof Fragment> & {
  _children: CommittedVNode[]
}

export type MountingComponentNode = CommittedNodeBase<'component', ElementFunction> & {
  props: RuntimeElementProps
  _handle: ComponentHandle
  _context: ReconcileContext
}

export type CommittedComponentNode = MountingComponentNode & { _content: CommittedVNode }

export type CommittedClientEntryNode = CommittedNodeBase<'client-entry', ElementFunction> & {
  props: RuntimeElementProps
  _rangeStart: Comment
  _rangeEnd: Comment
}

export type CommittedFrameNode = CommittedNodeBase<'frame', FrameComponent> & {
  props: RuntimeElementProps & FrameProps
  _rangeStart: Comment
  _rangeEnd: Comment
  _state: FrameMountState
}

export type CommittedPortalNode = CommittedNodeBase<'portal', PortalComponent> & {
  props: RuntimeElementProps & PortalProps
  _container: HTMLElement
  _rangeStart: Comment
  _rangeEnd: Comment
  _children: CommittedVNode[]
  _removed?: boolean
}

export type CommittedVNode =
  | CommittedNonRenderNode
  | CommittedTextNode
  | CommittedFragmentNode
  | CommittedHostNode
  | CommittedComponentNode
  | CommittedClientEntryNode
  | CommittedFrameNode
  | CommittedPortalNode

export type RootVNode = {
  kind: 'root'
  type: typeof ROOT_VNODE
  _children: CommittedVNode[]
  _svg: boolean
  _ctx?: Map<ElementFunction, ComponentHandle>
  _getContext?: (type: ElementFunction) => unknown
  _rangeStart?: Node
  _rangeEnd?: Node
  _hid?: string
  _nonces?: ResourceNonces
}

export interface ReconcileContext {
  frame: FrameHandle
  scheduler: Scheduler
  styles?: StyleManager
  rootTarget: EventTarget
  _portals?: Set<CommittedPortalNode> | null
}

export type VNodeParent =
  | RootVNode
  | CommittedFragmentNode
  | CommittedHostNode
  | CommittedPortalNode
  | MountingComponentNode
  | CommittedComponentNode

export type VNode = VNodeInput | CommittedVNode | RootVNode | MountingComponentNode
export type HydrationCursor = { current: Node | null | undefined }

/**
 * Renders `<Frame>` nodes. The frame runtime attaches it to the built-in `Frame` component so the
 * reconciler can render frames without importing the frame runtime.
 */
export interface FrameNodeRenderer {
  insert(
    node: FrameNode,
    domParent: ParentNode,
    vParent: VNodeParent,
    context: ReconcileContext,
    svg: boolean,
    anchor?: Node,
    cursor?: HydrationCursor,
  ): CommittedFrameNode
  diff(
    curr: CommittedFrameNode,
    next: FrameNode,
    domParent: ParentNode,
    vParent: VNodeParent,
    context: ReconcileContext,
    svg: boolean,
    anchor?: Node,
  ): CommittedFrameNode
  dispose(node: CommittedFrameNode): void
}

export type FrameComponent = ElementFunction & { readonly [FRAME_NODE]: FrameNodeRenderer }

type OptionalFrameRuntime = {
  topFrame?: FrameHandle
  registry?: { get(name: string): FrameHandle | undefined }
  nonceManager?: NonceManager
  clientEntries?: ClientEntryBoundaryRuntime
}

const EMPTY_DIRECT_EVENTS: OnMixinDescriptor[] = []
const EMPTY_CHILDREN: CommittedVNode[] = []
const EMPTY_VNODE_INPUTS: VNodeInput[] = []
const EMPTY_PROPS: RuntimeHostProps = {}
const controlledSelectValues = new WeakMap<HTMLSelectElement, unknown>()
let controlledSelectCount = 0
const frameFramesCache = new WeakMap<FrameHandle, Handle['frames']>()

function getFrameFrames(frame: FrameHandle): Handle['frames'] {
  let cached = frameFramesCache.get(frame)
  if (cached) return cached
  cached = {
    get top() {
      return (frame.$runtime as OptionalFrameRuntime | undefined)?.topFrame ?? frame
    },
    get(name) {
      return (frame.$runtime as OptionalFrameRuntime | undefined)?.registry?.get(name)
    },
  }
  frameFramesCache.set(frame, cached)
  return cached
}

let idCounter = 0
export let portalRanges: PortalRanges | undefined

export function setPortalRanges(ranges: PortalRanges): PortalRanges {
  return (portalRanges = ranges)
}

export function excludePortalRanges(nodes: Node[], parent?: Node): Node[] {
  return portalRanges?.exclude(nodes, parent) ?? nodes
}

export function insertDomNode(dom: Node, domParent: ParentNode, anchor?: Node): void {
  domParent.insertBefore(dom, anchor ?? null)
}

export function findContextFromAncestry(node: VNodeParent, type: ElementFunction): unknown {
  let provider = node._ctx?.get(type)
  if (provider) return provider.getContextValue()
  let cur = node
  while (cur.kind !== 'root') {
    if (cur.kind === 'component' && cur.type === type) return cur._handle.getContextValue()
    cur = cur._parent
  }
  return cur._getContext?.(type)
}

export function childrenToVNodes(children: RemixNode, hostChild = true): VNodeInput[] {
  if (children === undefined) return EMPTY_VNODE_INPUTS
  if (!Array.isArray(children)) return [toVNode(children, hostChild)]
  let list = normalizeChildren(children)
  let len = list.length
  if (len === 0) return EMPTY_VNODE_INPUTS
  // When every child is a primitive (e.g. `$${amount}`), merge into one text node so hydration
  // matches the single server text node without calling splitText().
  if (len > 1 && isPrimitiveChild(list[0])) {
    let allPrimitives = true
    for (let i = 1; i < len; i++) {
      if (!isPrimitiveChild(list[i])) {
        allPrimitives = false
        break
      }
    }
    if (allPrimitives) {
      let text = String(list[0])
      for (let i = 1; i < len; i++) text += String(list[i])
      return [{ kind: 'text', type: null, _text: text }]
    }
  }
  let out: VNodeInput[] = new Array(len)
  for (let i = 0; i < len; i++) out[i] = toVNode(list[i], hostChild)
  return out
}

export function toVNode(node: unknown, hostChild = false): VNodeInput {
  if (isEmptyChild(node)) return { kind: 'empty', type: false }
  if (isPrimitiveChild(node)) return { kind: 'text', type: null, _text: String(node) }
  if (Array.isArray(node)) {
    return { kind: 'fragment', type: Fragment, _children: childrenToVNodes(node, hostChild) }
  }
  if (isRemixElement(node)) {
    let { type, props, key } = node
    if (type === Fragment || typeof type === 'string') {
      let hostProps = parseHostProps(props)
      if (type === Fragment) {
        return {
          kind: 'fragment',
          type: Fragment,
          key,
          _children: childrenToVNodes(hostProps.children),
        }
      }
      let children: VNodeInput[]
      if (hostProps.innerHTML != null) {
        invariant(isRemixNode(hostProps.children), 'Invalid host children')
        children = []
      } else {
        children = childrenToVNodes(hostProps.children)
      }
      return { kind: 'host', type: type as string, key, props: hostProps, _children: children }
    }
    invariant(typeof type === 'function', 'Expected component element type')
    let fn = type as ElementFunction
    if (fn === Portal && Object.hasOwn(fn, PORTAL_NODE)) {
      let p = fn as PortalComponent
      return { kind: 'portal', type: p, key, props: p[PORTAL_NODE].parseProps(props) }
    }
    if (Object.hasOwn(fn, FRAME_NODE)) {
      invariant(
        typeof props.src === 'string' && props.src.length > 0,
        '<Frame /> requires a src prop',
      )
      return {
        kind: 'frame',
        type: fn as FrameComponent,
        key,
        props: props as RuntimeElementProps & FrameProps,
      }
    }
    return { kind: 'component', type: fn, key, props }
  }
  invariant(false, hostChild ? 'Invalid host children' : 'Unexpected RemixNode')
}

export function parseHostProps(props: RuntimeElementProps): RuntimeHostProps {
  let normalized: RuntimeHostProps =
    props.outerHTML === undefined &&
    props.innerHTML === undefined &&
    props.srcDoc === undefined &&
    props.srcdoc === undefined
      ? (props as RuntimeHostProps)
      : normalizeUnsafeHTMLProps(props)
  let mix = normalized.mix
  if (mix !== undefined) {
    if (Array.isArray(mix)) {
      for (let i = 0; i < mix.length; i++) {
        let item = mix[i] as { type?: Record<PropertyKey, unknown> } | null | undefined
        let type = item && typeof item === 'object' ? item.type : undefined
        if (type && (DIRECT_EVENT in type || DIRECT_CSS in type || DIRECT_REF in type)) {
          continue
        }
        invariant(isMixinDescriptor(item), 'Invalid mix prop')
      }
    } else {
      let type =
        mix && typeof mix === 'object'
          ? (mix as unknown as { type?: Record<PropertyKey, unknown> }).type
          : undefined
      if (!(type && (DIRECT_EVENT in type || DIRECT_CSS in type || DIRECT_REF in type))) {
        invariant(isMixinDescriptor(mix), 'Invalid mix prop')
      }
    }
  }
  return normalized
}

function createControlledState(node: CommittedHostNode, scheduler: Scheduler): ControlledState {
  let element = node._dom
  let select = element instanceof HTMLSelectElement ? element : null
  let version: number | null = 0
  let value: unknown
  let checked: unknown

  let listener = {
    handleEvent(event: Event) {
      if (version === null || (event.type === 'input' && (checked !== undefined || select))) return
      let v = ++version
      queueMicrotask(() => {
        if (v !== version) return
        let el = element as Element & Record<string, unknown>
        if (value !== undefined && 'value' in el && el.value !== value) {
          if (select) setSelectValue(select, value)
          else el.value = value ?? ''
        }
        if (checked !== undefined && 'checked' in el && el.checked !== checked) {
          el.checked = checked === '' ? true : (checked ?? '')
        }
      })
    },
  }

  scheduler.enqueueTasks([
    () => {
      if (version === null) return
      element.addEventListener('input', listener)
      element.addEventListener('change', listener)
    },
  ])

  return {
    update(type, props) {
      if (version === null) return
      value = type !== 'progress' && 'value' in element ? props.value : undefined
      checked = 'checked' in element ? props.checked : undefined
      version++
      if (select) {
        if (value === undefined) {
          if (controlledSelectValues.delete(select)) controlledSelectCount--
        } else {
          if (!controlledSelectValues.has(select)) controlledSelectCount++
          controlledSelectValues.set(select, value)
          setSelectValue(select, value)
        }
      }
    },
    dispose(detach) {
      if (detach) {
        element.removeEventListener('input', listener)
        element.removeEventListener('change', listener)
      }
      version = null
      if (select && controlledSelectValues.delete(select)) controlledSelectCount--
    },
  }
}

function isElementNode(node: Node | null | undefined): node is Element {
  return node != null && node.nodeType === 1
}

export function restoreAncestorSelect(parent: ParentNode): void {
  if (controlledSelectCount === 0) return
  let select = isElementNode(parent) ? parent.closest('select') : null
  if (select instanceof HTMLSelectElement) {
    let value = controlledSelectValues.get(select)
    if (value !== undefined) setSelectValue(select, value)
  }
}

function setDirectEv(
  node: HostNode | CommittedHostNode,
  aux: HostAux | undefined,
  list: OnMixinDescriptor | OnMixinDescriptor[],
  owned = false,
): HostAux | undefined {
  if (!Array.isArray(list) || list.length > 0) {
    let first = Array.isArray(list) ? list[0] : list
    let sync = (first.type as unknown as Record<PropertyKey, DirectEventSync>)[DIRECT_EVENT]
    let target = aux ?? (node._aux = new HostAux())
    target.evSync = sync
    target.evList = list
    target.evOwned = owned
    return target
  }
  if (aux && aux.evSync) {
    aux.evList = EMPTY_DIRECT_EVENTS
    aux.evOwned = false
  }
  return aux
}

function needsDirectEventCleanup(state: DirectEventState | undefined): boolean {
  if (!state) return false
  if (Array.isArray(state)) {
    for (let i = 0; i < state.length; i++) {
      let b = state[i]
      if (b.handler.length >= 2 || b.controller !== undefined) return true
    }
    return false
  }
  return state.handler.length >= 2 || state.controller !== undefined
}

const cursorStack: HydrationCursor[] = []
let cursorDepth = 0

function acquireCursor(node: Node | null | undefined): HydrationCursor {
  let cursor = cursorStack[cursorDepth]
  if (!cursor) {
    cursor = { current: node }
    cursorStack[cursorDepth] = cursor
  } else {
    cursor.current = node
  }
  cursorDepth++
  return cursor
}

function releaseCursor(): void {
  cursorDepth--
  cursorStack[cursorDepth].current = null
}

class CommittedEmptyVNode implements CommittedNonRenderNode {
  kind = 'empty' as const
  type = false as const
  key: Key | undefined
  _parent: VNodeParent
  _svg: boolean
  _ctx: Map<ElementFunction, ComponentHandle> | undefined
  _cleanup = CLEANUP_NONE

  constructor(parent: VNodeParent, svg: boolean) {
    this.key = undefined
    this._parent = parent
    this._svg = svg
    this._ctx = parent._ctx
  }
}

class CommittedTextVNode implements CommittedTextNode {
  kind = 'text' as const
  type = null
  key: Key | undefined
  _text: string
  _dom: Text
  _parent: VNodeParent
  _svg: boolean
  _ctx: Map<ElementFunction, ComponentHandle> | undefined
  _cleanup = CLEANUP_NONE

  constructor(text: string, dom: Text, parent: VNodeParent, svg: boolean) {
    this.key = undefined
    this._text = text
    this._dom = dom
    this._parent = parent
    this._svg = svg
    this._ctx = parent._ctx
  }
}

class CommittedHostVNode implements CommittedHostNode {
  kind = 'host' as const
  type: string
  key: Key | undefined
  props: RuntimeHostProps
  _mp: RuntimeHostProps
  _dom: Element
  _children: CommittedVNode[]
  _parent: VNodeParent
  _svg: boolean
  _ctx: Map<ElementFunction, ComponentHandle> | undefined
  _aux: HostAux | undefined
  _cleanup = CLEANUP_NONE

  constructor(
    type: string,
    key: Key | undefined,
    props: RuntimeHostProps,
    dom: Element,
    parent: VNodeParent,
    svg: boolean,
  ) {
    this.type = type
    this.key = key
    this.props = props
    this._mp = props
    this._dom = dom
    this._children = EMPTY_CHILDREN
    this._parent = parent
    this._svg = svg
    this._ctx = parent._ctx
    this._aux = undefined
  }
}

class CommittedFragmentVNode implements CommittedFragmentNode {
  kind = 'fragment' as const
  type = Fragment
  key: Key | undefined
  _children: CommittedVNode[]
  _parent: VNodeParent
  _svg: boolean
  _ctx: Map<ElementFunction, ComponentHandle> | undefined
  _cleanup = CLEANUP_NONE

  constructor(key: Key | undefined, parent: VNodeParent, svg: boolean) {
    this.key = key
    this._children = EMPTY_CHILDREN
    this._parent = parent
    this._svg = svg
    this._ctx = parent._ctx
  }
}

class CommittedComponentVNode implements CommittedComponentNode {
  kind = 'component' as const
  type: ElementFunction
  key: Key | undefined
  props: RuntimeElementProps
  _handle: ComponentHandle
  _context: ReconcileContext
  _content: CommittedVNode
  _parent: VNodeParent
  _svg: boolean
  _ctx: Map<ElementFunction, ComponentHandle> | undefined
  _cleanup = CLEANUP_HAS_WORK

  constructor(
    type: ElementFunction,
    key: Key | undefined,
    props: RuntimeElementProps,
    handle: ComponentHandle,
    context: ReconcileContext,
    parent: VNodeParent,
    svg: boolean,
  ) {
    this.type = type
    this.key = key
    this.props = props
    this._handle = handle
    this._context = context
    this._content = undefined as unknown as CommittedVNode
    this._parent = parent
    this._svg = svg
    this._ctx = parent._ctx
  }
}

function isBrandedElement(node: unknown): node is RemixElement {
  return (
    typeof node === 'object' &&
    node !== null &&
    (node as Partial<RemixElement>)[REMIX_ELEMENT] === true
  )
}

function isComponentElement(node: unknown): boolean {
  if (!isBrandedElement(node)) return false
  let type = node.type
  return (
    typeof type === 'function' &&
    type !== Fragment &&
    !(type === Portal && Object.hasOwn(type, PORTAL_NODE)) &&
    !Object.hasOwn(type, FRAME_NODE)
  )
}

function validateRawRoot(node: unknown, hostChild = false): void {
  if (isEmptyChild(node) || isPrimitiveChild(node)) return
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) validateRawRoot(node[i], hostChild)
    return
  }
  if (isRemixElement(node)) {
    let { type, props } = node
    if (type === Fragment || typeof type === 'string') {
      let hostProps = parseHostProps(props)
      if (type !== Fragment && hostProps.innerHTML != null) {
        invariant(isRemixNode(hostProps.children), 'Invalid host children')
      } else if (hostProps.children !== undefined) {
        validateRawRoot(hostProps.children, true)
      }
      return
    }
    invariant(typeof type === 'function', 'Expected component element type')
    let fn = type as ElementFunction
    if (fn === Portal && Object.hasOwn(fn, PORTAL_NODE)) {
      ;(fn as PortalComponent)[PORTAL_NODE].parseProps(props)
      return
    }
    if (Object.hasOwn(fn, FRAME_NODE)) {
      invariant(
        typeof props.src === 'string' && props.src.length > 0,
        '<Frame /> requires a src prop',
      )
      return
    }
    return
  }
  invariant(false, hostChild ? 'Invalid host children' : 'Unexpected RemixNode')
}

const scratchCssList: CssMixinRuntimeDescriptor[] = []
const scratchRefList: RefMixinDescriptor[] = []

function resolveNodeMixProps(
  node: HostNode | CommittedHostNode,
  parent: VNodeParent,
  frame: FrameHandle,
  scheduler: Scheduler,
  curr?: CommittedHostNode | null,
): RuntimeHostProps {
  let mix = node.props.mix
  let props = node.props
  let aux = curr?._aux
  let prevState = aux?.mix
  let prevCss = aux?.css
  let prevRef = aux?.ref

  if (mix || prevState || aux?.evSync || prevCss || prevRef) {
    if (!mix) {
      if (aux) {
        prevState?.teardown()
        prevCss?.teardown()
        prevRef?.teardown()
        aux.mix = undefined
        aux.css = undefined
        aux.cssClass = undefined
        aux.ref = undefined
        if (aux.evSync) {
          aux.evList = EMPTY_DIRECT_EVENTS
          aux.evOwned = false
        }
      }
    } else if (!Array.isArray(mix)) {
      let type = (mix as unknown as { type: Record<PropertyKey, unknown> }).type
      if (DIRECT_EVENT in type) {
        if (aux) {
          prevState?.teardown()
          prevCss?.teardown()
          prevRef?.teardown()
          aux.mix = undefined
          aux.css = undefined
          aux.cssClass = undefined
          aux.ref = undefined
        }
        setDirectEv(node, aux, mix as unknown as OnMixinDescriptor)
      } else if (DIRECT_CSS in type) {
        if (aux) {
          prevState?.teardown()
          prevRef?.teardown()
          aux.mix = undefined
          aux.ref = undefined
          if (aux.evSync) {
            aux.evList = EMPTY_DIRECT_EVENTS
            aux.evOwned = false
          }
        }
        let cssSync = type[DIRECT_CSS] as DirectCssSync
        let nextCss = cssSync(frame, prevCss, mix as unknown as CssMixinRuntimeDescriptor)
        if (nextCss) {
          let target = aux ?? (node._aux = new HostAux())
          target.css = nextCss
          target.cssClass = nextCss.className || undefined
        } else if (aux) {
          aux.css = undefined
          aux.cssClass = undefined
        }
      } else if (DIRECT_REF in type) {
        if (aux) {
          prevState?.teardown()
          prevCss?.teardown()
          aux.mix = undefined
          aux.css = undefined
          aux.cssClass = undefined
          if (aux.evSync) {
            aux.evList = EMPTY_DIRECT_EVENTS
            aux.evOwned = false
          }
        }
        let refSync = type[DIRECT_REF] as DirectRefSync
        let nextRef = refSync(prevRef, mix as unknown as RefMixinDescriptor)
        if (nextRef) {
          let target = aux ?? (node._aux = new HostAux())
          target.ref = nextRef
        } else if (aux) {
          aux.ref = undefined
        }
      } else {
        if (aux) {
          prevCss?.teardown()
          prevRef?.teardown()
          aux.css = undefined
          aux.cssClass = undefined
          aux.ref = undefined
          if (aux.evSync) {
            aux.evList = undefined
            aux.evOwned = false
          }
        }
        let driver =
          (type[MIXIN_RUNTIME] as MixinDriver | undefined) ??
          (defaultMixinDriver as MixinDriver | undefined)
        invariant(driver, 'Invalid mix prop')
        props = driver.resolve(node, parent, frame, scheduler, prevState)
      }
    } else {
      let len = mix.length
      if (len === 1) {
        let single = mix[0]
        let type = (single as { type: Record<PropertyKey, unknown> }).type
        if (DIRECT_EVENT in type) {
          if (aux) {
            prevState?.teardown()
            prevCss?.teardown()
            prevRef?.teardown()
            aux.mix = undefined
            aux.css = undefined
            aux.cssClass = undefined
            aux.ref = undefined
          }
          setDirectEv(node, aux, single as unknown as OnMixinDescriptor)
        } else if (DIRECT_CSS in type) {
          if (aux) {
            prevState?.teardown()
            prevRef?.teardown()
            aux.mix = undefined
            aux.ref = undefined
            if (aux.evSync) {
              aux.evList = EMPTY_DIRECT_EVENTS
              aux.evOwned = false
            }
          }
          let cssSync = type[DIRECT_CSS] as DirectCssSync
          let nextCss = cssSync(frame, prevCss, single as unknown as CssMixinRuntimeDescriptor)
          if (nextCss) {
            let target = aux ?? (node._aux = new HostAux())
            target.css = nextCss
            target.cssClass = nextCss.className || undefined
          } else if (aux) {
            aux.css = undefined
            aux.cssClass = undefined
          }
        } else if (DIRECT_REF in type) {
          if (aux) {
            prevState?.teardown()
            prevCss?.teardown()
            aux.mix = undefined
            aux.css = undefined
            aux.cssClass = undefined
            if (aux.evSync) {
              aux.evList = EMPTY_DIRECT_EVENTS
              aux.evOwned = false
            }
          }
          let refSync = type[DIRECT_REF] as DirectRefSync
          let nextRef = refSync(prevRef, single as unknown as RefMixinDescriptor)
          if (nextRef) {
            let target = aux ?? (node._aux = new HostAux())
            target.ref = nextRef
          } else if (aux) {
            aux.ref = undefined
          }
        } else {
          if (aux) {
            prevCss?.teardown()
            prevRef?.teardown()
            aux.css = undefined
            aux.cssClass = undefined
            aux.ref = undefined
            if (aux.evSync) {
              aux.evList = undefined
              aux.evOwned = false
            }
          }
          let driver =
            (type[MIXIN_RUNTIME] as MixinDriver | undefined) ??
            (defaultMixinDriver as MixinDriver | undefined)
          invariant(driver, 'Invalid mix prop')
          props = driver.resolve(node, parent, frame, scheduler, prevState)
        }
      } else {
        let evCount = 0
        let cssCount = 0
        let refCount = 0
        let allDirect = true
        for (let i = 0; i < len; i++) {
          let type = (mix[i] as { type: Record<PropertyKey, unknown> }).type
          if (DIRECT_EVENT in type) evCount++
          else if (DIRECT_CSS in type) cssCount++
          else if (DIRECT_REF in type) refCount++
          else {
            allDirect = false
            break
          }
        }

        if (allDirect) {
          if (aux) {
            prevState?.teardown()
            aux.mix = undefined
          }
          if (evCount === len) {
            if (aux) {
              prevCss?.teardown()
              prevRef?.teardown()
              aux.css = undefined
              aux.cssClass = undefined
              aux.ref = undefined
            }
            setDirectEv(node, aux, mix as unknown as OnMixinDescriptor[])
          } else if (cssCount === len) {
            if (aux) {
              prevRef?.teardown()
              aux.ref = undefined
              if (aux.evSync) {
                aux.evList = EMPTY_DIRECT_EVENTS
                aux.evOwned = false
              }
            }
            let cssSync = (mix[0].type as unknown as Record<PropertyKey, DirectCssSync>)[DIRECT_CSS]
            let nextCss = cssSync(frame, prevCss, mix as unknown as CssMixinRuntimeDescriptor[])
            if (nextCss) {
              let target = aux ?? (node._aux = new HostAux())
              target.css = nextCss
              target.cssClass = nextCss.className || undefined
            } else if (aux) {
              aux.css = undefined
              aux.cssClass = undefined
            }
          } else if (refCount === len) {
            if (aux) {
              prevCss?.teardown()
              aux.css = undefined
              aux.cssClass = undefined
              if (aux.evSync) {
                aux.evList = EMPTY_DIRECT_EVENTS
                aux.evOwned = false
              }
            }
            let refSync = (mix[0].type as unknown as Record<PropertyKey, DirectRefSync>)[DIRECT_REF]
            let nextRef = refSync(prevRef, mix as unknown as RefMixinDescriptor[])
            if (nextRef) {
              let target = aux ?? (node._aux = new HostAux())
              target.ref = nextRef
            } else if (aux) {
              aux.ref = undefined
            }
          } else {
            let singleEv: OnMixinDescriptor | undefined
            let evList: OnMixinDescriptor[] | undefined =
              evCount > 1
                ? aux && aux.evOwned && Array.isArray(aux.evList)
                  ? aux.evList
                  : new Array<OnMixinDescriptor>(evCount)
                : undefined
            let evIdx = 0
            let cssIdx = 0
            let refIdx = 0
            let cssSync: DirectCssSync | undefined
            let refSync: DirectRefSync | undefined
            for (let i = 0; i < len; i++) {
              let d = mix[i]
              let type = (d as { type: Record<PropertyKey, unknown> }).type
              if (DIRECT_EVENT in type) {
                if (evCount === 1) singleEv = d as unknown as OnMixinDescriptor
                else evList![evIdx++] = d as unknown as OnMixinDescriptor
              } else if (DIRECT_CSS in type) {
                cssSync ??= type[DIRECT_CSS] as DirectCssSync
                scratchCssList[cssIdx++] = d as unknown as CssMixinRuntimeDescriptor
              } else {
                refSync ??= type[DIRECT_REF] as DirectRefSync
                scratchRefList[refIdx++] = d as unknown as RefMixinDescriptor
              }
            }
            if (singleEv) {
              aux = setDirectEv(node, aux, singleEv, false)
            } else if (evList) {
              evList.length = evIdx
              aux = setDirectEv(node, aux, evList, true)
            } else if (aux && aux.evSync) {
              aux.evList = EMPTY_DIRECT_EVENTS
              aux.evOwned = false
            }
            if (cssIdx > 0 && cssSync) {
              let nextCss: DirectCssState | undefined
              if (cssIdx === 1) {
                let singleCss = scratchCssList[0]
                scratchCssList.length = 0
                nextCss = cssSync(frame, prevCss, singleCss)
              } else {
                scratchCssList.length = cssIdx
                nextCss = cssSync(frame, prevCss, scratchCssList)
                scratchCssList.length = 0
              }
              if (nextCss) {
                let target = aux ?? (node._aux = new HostAux())
                aux = target
                target.css = nextCss
                target.cssClass = nextCss.className || undefined
              } else if (aux) {
                aux.css = undefined
                aux.cssClass = undefined
              }
            } else if (aux) {
              prevCss?.teardown()
              aux.css = undefined
              aux.cssClass = undefined
            }
            if (refIdx > 0 && refSync) {
              let nextRef: DirectRefState | undefined
              if (refIdx === 1) {
                let singleRef = scratchRefList[0]
                scratchRefList.length = 0
                nextRef = refSync(prevRef, singleRef)
              } else {
                scratchRefList.length = refIdx
                nextRef = refSync(prevRef, scratchRefList)
                scratchRefList.length = 0
              }
              if (nextRef) {
                let target = aux ?? (node._aux = new HostAux())
                aux = target
                target.ref = nextRef
              } else if (aux) {
                aux.ref = undefined
              }
            } else if (aux) {
              prevRef?.teardown()
              aux.ref = undefined
            }
          }
        } else {
          if (aux) {
            prevCss?.teardown()
            prevRef?.teardown()
            aux.css = undefined
            aux.cssClass = undefined
            aux.ref = undefined
            if (aux.evSync) {
              aux.evList = undefined
              aux.evOwned = false
            }
          }
          let driver: MixinDriver | undefined
          for (let i = 0; i < len; i++) {
            driver = (mix[i].type as Record<PropertyKey, MixinDriver | undefined>)[MIXIN_RUNTIME]
            if (driver) break
          }
          driver ??= defaultMixinDriver as MixinDriver | undefined
          invariant(driver, 'Invalid mix prop')
          props = driver.resolve(node, parent, frame, scheduler, prevState)
        }
      }
    }
  }
  let nm = (frame.$runtime as OptionalFrameRuntime | undefined)?.nonceManager
  return (node._mp = nm ? nm.resolveResourceNonce(node.type, props, parent) : props)
}

export function syncHostControls(node: CommittedHostNode, scheduler: Scheduler): void {
  let aux = node._aux
  if (aux?.evSync) {
    aux.evState = aux.evSync(node._dom, aux.evState, aux.evList, true)
    if (!aux.evState) {
      aux.evSync = undefined
      aux.evList = undefined
      aux.evOwned = false
    }
  }
  let props = node._mp
  if (aux?.ctrl || props.value !== undefined || props.checked !== undefined) {
    let target = aux ?? (node._aux = new HostAux())
    ;(target.ctrl ??= createControlledState(node, scheduler)).update(node.type, props)
  }
}

export function diffRawNodes(
  curr: CommittedVNode | null,
  next: unknown,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  anchor?: Node | null,
  cursor?: HydrationCursor,
): CommittedVNode {
  if (context._portals !== undefined) {
    return reconcileRaw(curr, next, domParent, vParent, context, anchor, cursor)
  }
  context._portals = null
  try {
    return reconcileRaw(curr, next, domParent, vParent, context, anchor, cursor)
  } catch (error) {
    for (let portal of context._portals ?? []) remove(portal, null, context)
    throw error
  } finally {
    context._portals = undefined
  }
}

export function replace(
  curr: CommittedVNode,
  next: unknown,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  anchor?: Node | null,
  hostChild = false,
): CommittedVNode {
  let first = findEdgeDomNode(curr, false)
  let marker: Comment | undefined
  if (first?.parentNode === domParent) {
    domParent.insertBefore((marker = document.createComment('rmx:replace')), first)
    anchor = marker
  } else {
    anchor = findNextSiblingDomAnchor(curr, anchor)
  }
  try {
    remove(curr, domParent, context)
    return reconcileRaw(null, next, domParent, vParent, context, anchor, undefined, hostChild)
  } finally {
    marker?.remove()
  }
}

function isEntryType(type: unknown): boolean {
  return typeof type === 'function' && (type as { $entry?: boolean }).$entry === true
}

function advanceHydrationCursor(
  cursor: HydrationCursor,
  preserveClientEntry: boolean,
  anchor: Node | undefined,
): Node | null {
  let cur = cursor.current ?? null
  if (
    cur === null ||
    cur === anchor ||
    (cur.nodeType !== 3 && (!isElementNode(cur) || cur.localName === 'style'))
  ) {
    let hydrationNode = nextHydrationNode(cur, preserveClientEntry, anchor)
    cursor.current = hydrationNode
    return hydrationNode
  }
  return cur
}

function reconcileRaw(
  curr: CommittedVNode | null,
  raw: unknown,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  fragmentEnd?: Node | null,
  cursor?: HydrationCursor,
  hostChild = false,
): CommittedVNode {
  let anchor = fragmentEnd ?? undefined

  if (isEmptyChild(raw)) {
    if (curr) {
      if (curr.kind === 'empty') {
        curr._parent = vParent
        curr._svg = vParent._svg
        curr._ctx = vParent._ctx
        return curr
      }
      return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
    }
    if (cursor) advanceHydrationCursor(cursor, true, anchor)
    return new CommittedEmptyVNode(vParent, vParent._svg)
  }

  if (isPrimitiveChild(raw)) {
    let text = typeof raw === 'string' ? raw : String(raw)
    if (curr) {
      if (curr.kind === 'text') {
        if (curr._text !== text) {
          curr._text = text
          curr._dom.data = text
        }
        curr._parent = vParent
        curr._svg = vParent._svg
        curr._ctx = vParent._ctx
        return curr
      }
      return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
    }
    if (cursor) {
      let c = cursor.current
      if (!c || c === anchor || c.nodeType !== 3) {
        advanceHydrationCursor(cursor, text === '', anchor)
      }
    }
    return mountRawText(text, domParent, vParent, anchor, cursor)
  }

  if (Array.isArray(raw)) {
    if (curr && curr.kind !== 'fragment') {
      return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
    }
    if (!curr && cursor) advanceHydrationCursor(cursor, true, anchor)
    return reconcileRawFragment(
      curr as CommittedFragmentNode | null,
      undefined,
      raw,
      domParent,
      vParent,
      context,
      fragmentEnd,
      cursor,
      hostChild,
    )
  }

  if (isBrandedElement(raw)) {
    let { type, props, key } = raw
    if (typeof type === 'string') {
      if (curr && (curr.kind !== 'host' || curr.type !== type)) {
        return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
      }
      let hostProps = parseHostProps(props)
      let svg = type === 'svg' ? true : type === 'foreignObject' ? false : vParent._svg
      if (!curr && cursor) {
        let c = cursor.current
        if (!c || c === anchor || c.nodeType !== 1 || (c as Element).localName === 'style') {
          advanceHydrationCursor(cursor, false, anchor)
        }
      }
      return reconcileRawHost(
        curr as CommittedHostNode | null,
        type,
        key,
        hostProps,
        domParent,
        vParent,
        context,
        svg,
        anchor,
        cursor,
      )
    }

    if (type === Fragment) {
      if (curr && curr.kind !== 'fragment') {
        return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
      }
      let hostProps = parseHostProps(props)
      if (!curr && cursor) advanceHydrationCursor(cursor, true, anchor)
      return reconcileRawFragment(
        curr as CommittedFragmentNode | null,
        key,
        hostProps.children,
        domParent,
        vParent,
        context,
        fragmentEnd,
        cursor,
        true,
      )
    }

    invariant(typeof type === 'function', 'Expected component element type')
    let fn = type as ElementFunction

    if (fn === Portal && Object.hasOwn(fn, PORTAL_NODE)) {
      if (curr && (curr.kind !== 'portal' || curr.type !== fn)) {
        return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
      }
      let p = fn as PortalComponent
      let portalNode: PortalNode = {
        kind: 'portal',
        type: p,
        key,
        props: p[PORTAL_NODE].parseProps(props),
      }
      if (!curr && cursor) advanceHydrationCursor(cursor, true, anchor)
      let committed = p[PORTAL_NODE].reconcile(
        curr as CommittedPortalNode | null,
        portalNode,
        domParent,
        vParent,
        context,
        fragmentEnd,
      )
      committed._cleanup = CLEANUP_HAS_WORK | CLEANUP_NO_BULK
      return committed
    }

    if (Object.hasOwn(fn, FRAME_NODE)) {
      if (curr && (curr.kind !== 'frame' || curr.type !== fn)) {
        return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
      }
      invariant(
        typeof props.src === 'string' && props.src.length > 0,
        '<Frame /> requires a src prop',
      )
      let frameComp = fn as FrameComponent
      let frameNode: FrameNode = {
        kind: 'frame',
        type: frameComp,
        key,
        props: props as RuntimeElementProps & FrameProps,
      }
      let svg = vParent._svg
      let linked = frameNode as unknown as MountedNodeBase
      linked._parent = vParent
      linked._svg = svg
      linked._ctx = vParent._ctx
      let committed: CommittedFrameNode
      if (curr?.kind === 'frame') {
        if (fragmentEnd === undefined) anchor = findNextSiblingDomAnchor(curr) ?? undefined
        committed = frameComp[FRAME_NODE].diff(
          curr,
          frameNode,
          domParent,
          vParent,
          context,
          svg,
          anchor,
        )
      } else {
        if (cursor) advanceHydrationCursor(cursor, false, anchor)
        committed = frameComp[FRAME_NODE].insert(
          frameNode,
          domParent,
          vParent,
          context,
          svg,
          anchor,
          cursor,
        )
      }
      committed._cleanup = CLEANUP_HAS_WORK | CLEANUP_NO_BULK
      return committed
    }

    // Regular component
    let { frame } = context
    if (curr) {
      if (curr.kind === 'client-entry' && curr.type === fn && isEntryType(fn)) {
        return renderClientEntryBoundary(
          fn,
          key,
          props,
          vParent,
          curr._svg,
          curr._rangeStart,
          curr._rangeEnd,
          context,
        )
      }
      if (
        (componentStalenessCheck &&
          curr.kind === 'component' &&
          componentStalenessCheck(curr.type) === true) ||
        curr.kind !== 'component' ||
        curr.type !== fn
      ) {
        return replace(curr, raw, domParent, vParent, context, fragmentEnd, hostChild)
      }
      curr.key = key
      curr.props = props
      curr._parent = vParent
      curr._svg = vParent._svg
      curr._ctx = vParent._ctx
      curr._context = context
      if (curr._handle instanceof ComponentInstance) curr._handle.setVParent(vParent)
      return renderComponent(curr._content, curr, domParent, context, fragmentEnd, cursor)
    }

    if (cursor) {
      let hydrationNode = advanceHydrationCursor(cursor, true, anchor)
      if (vParent.kind !== 'root' && isEntryType(fn) && hydrationNode?.nodeType === 8) {
        let clientEntries = (frame.$runtime as OptionalFrameRuntime | undefined)?.clientEntries
        if (clientEntries) {
          let end = clientEntries.getEnd(hydrationNode as Comment, fn)
          if (end) {
            let committed = renderClientEntryBoundary(
              fn,
              key,
              props,
              vParent,
              vParent._svg,
              hydrationNode as Comment,
              end,
              context,
            )
            cursor.current = end.nextSibling
            return committed
          }
          if ((hydrationNode as Comment).data.trim().startsWith('rmx:h:')) {
            fragmentEnd = hydrationNode
            cursor = undefined
          }
        }
      }
    }

    let id = vParent.kind === 'root' ? vParent._hid : undefined
    if (id && vParent.kind === 'root') vParent._hid = undefined
    let handle = new ComponentInstance(fn, frame, vParent, id)
    let mounting = new CommittedComponentVNode(
      fn,
      key,
      props,
      handle,
      context,
      vParent,
      vParent._svg,
    )
    return renderComponent(null, mounting, domParent, context, fragmentEnd, cursor)
  }

  invariant(false, hostChild ? 'Invalid host children' : 'Unexpected RemixNode')
}

function reconcileRawFragment(
  curr: CommittedFragmentNode | null,
  key: Key | undefined,
  rawChildren: RemixNode,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  fragmentEnd: Node | null | undefined,
  cursor: HydrationCursor | undefined,
  hostChild: boolean,
): CommittedFragmentNode {
  let anchor = fragmentEnd ?? undefined
  let childAnchor = anchor
  let committed: CommittedFragmentNode
  let prevChildren: CommittedVNode[] | null = null
  if (curr) {
    let last = findEdgeDomNode(curr, true)
    childAnchor =
      last?.parentNode === domParent
        ? (last.nextSibling ?? undefined)
        : (findNextSiblingDomAnchor(curr, fragmentEnd) ?? undefined)
    prevChildren = curr._children
    curr.key = key
    curr._parent = vParent
    curr._svg = vParent._svg
    curr._ctx = vParent._ctx
    committed = curr
  } else {
    committed = new CommittedFragmentVNode(key, vParent, vParent._svg)
  }

  let nextChildren = diffRawChildren(
    prevChildren,
    rawChildren,
    domParent,
    committed,
    context,
    curr ? undefined : cursor,
    childAnchor,
    hostChild,
  )
  committed._children = nextChildren
  let cleanup = CLEANUP_NONE
  for (let i = 0; i < nextChildren.length; i++) {
    cleanup |= nextChildren[i]._cleanup ?? CLEANUP_HAS_WORK | CLEANUP_NO_BULK
  }
  committed._cleanup = cleanup
  return committed
}

function isHeadTag(type: string): boolean {
  if (type === 'head') return true
  if (type.length !== 4) return false
  let c0 = type.charCodeAt(0)
  return (c0 === 72 || c0 === 104) && type.toLowerCase() === 'head'
}

function reconcileRawHost(
  curr: CommittedHostNode | null,
  tag: string,
  key: Key | undefined,
  hostProps: RuntimeHostProps,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  svg: boolean,
  anchor: Node | undefined,
  cursor: HydrationCursor | undefined,
): CommittedHostNode {
  let { frame, scheduler } = context
  let targetHead =
    tag.length === 4 && isHeadTag(tag)
      ? domParent instanceof Document
        ? domParent.head
        : domParent instanceof Node
          ? (domParent.ownerDocument?.head ?? null)
          : null
      : null
  let reclaimed = false

  if (!curr && !targetHead && key != null) {
    let driver = defaultMixinDriver as MixinDriver | undefined
    if (driver && driver.persistedNodes.size > 0) {
      curr = driver.reclaim(tag, key, domParent, vParent)
      reclaimed = !!curr
    }
  }

  let hasInnerHtml = hostProps.innerHTML != null
  if (hasInnerHtml) {
    invariant(isRemixNode(hostProps.children), 'Invalid host children')
  }

  let dom: Element | undefined
  let childCursor: HydrationCursor | undefined
  let acquiredCursor = false
  let hydratedMatch = false
  let shouldInsertDom = false
  let bindParent: ParentNode | undefined
  let editedBeforeHydration: 'value' | 'checked' | undefined
  let prevProps: RuntimeHostProps = curr ? curr._mp : EMPTY_PROPS
  let currExtraClass = curr?._aux?.cssClass
  let dispatchInline = false
  let committed: CommittedHostNode

  if (curr) {
    dom = curr._dom
    curr.key = key
    curr.props = hostProps
    curr._parent = vParent
    curr._svg = svg
    curr._ctx = vParent._ctx
    committed = curr
  } else {
    if (targetHead) {
      dom = targetHead
      let h = cursor?.current
      if (cursor) {
        childCursor = acquireCursor(h)
        acquiredCursor = true
      }
      if (h != null && h.nodeType === 1 && (h as Element).localName === 'head') {
        if (childCursor) childCursor.current = h.firstChild
        let next = h.nextSibling
        if (h !== targetHead) {
          while (h.firstChild) targetHead.appendChild(h.firstChild)
          ;(h as Element).remove()
        }
        if (cursor) cursor.current = next
      }
    } else {
      let h = cursor?.current
      if (h != null && h.nodeType === 1) {
        let el = h as Element
        let cursorTag = svg ? el.tagName : el.localName
        let match: Element | null = cursorTag === tag ? el : null
        if (!match) {
          let sib = nextHydrationNode(el.nextSibling, false, anchor)
          if (sib != null && sib.nodeType === 1) {
            let sibEl = sib as Element
            if ((svg ? sibEl.tagName : sibEl.localName) === tag) match = sibEl
          }
        }
        if (match) {
          dom = match
          hydratedMatch = true
          if (hostProps.children !== undefined && !hasInnerHtml) {
            childCursor = acquireCursor(match.firstChild)
            acquiredCursor = true
          }
          if (cursor) cursor.current = match.nextSibling
        } else {
          console.error('Hydration mismatch:', 'tag', cursorTag, tag)
          if (cursor) cursor.current = undefined
        }
      }
      if (!dom) {
        dom = svg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag)
        shouldInsertDom = true
        bindParent = domParent
      }
    }
    committed = new CommittedHostVNode(tag, key, hostProps, dom, vParent, svg)
  }

  try {
    let resolved: RuntimeHostProps
    let nextExtraClass: string | undefined
    if (
      hostProps.mix !== undefined ||
      curr?._aux !== undefined ||
      (frame.$runtime as OptionalFrameRuntime | undefined)?.nonceManager !== undefined
    ) {
      resolved = resolveNodeMixProps(committed, vParent, frame, scheduler, curr)
      nextExtraClass = committed._aux?.cssClass
    } else {
      resolved = hostProps
      if (curr) committed._mp = hostProps
    }
    let patchTargetProps = resolved
    let aux = committed._aux

    if (curr) {
      if (aux?.mix) {
        dispatchInline = !!(
          (reclaimed || aux.mix.hasSlots) &&
          aux.mix.driver.shouldDispatchInline(dom)
        )
        if (dispatchInline) aux.mix.dispatchUpdate('beforeUpdate')
      }
    } else if (hydratedMatch && (tag === 'option' || tag === 'input' || tag === 'textarea')) {
      if (tag === 'option' && dom instanceof HTMLOptionElement) {
        patchTargetProps = { ...resolved, selected: undefined }
      }
      if (
        tag === 'input' &&
        dom instanceof HTMLInputElement &&
        (dom.type === 'checkbox' || dom.type === 'radio')
      ) {
        if (dom.checked !== dom.defaultChecked) editedBeforeHydration = 'checked'
      } else if (
        (dom instanceof HTMLInputElement || dom instanceof HTMLTextAreaElement) &&
        dom.value !== dom.defaultValue
      ) {
        let pristine = dom.cloneNode() as HTMLInputElement | HTMLTextAreaElement
        pristine.value = dom.defaultValue
        if (pristine.value !== dom.value) editedBeforeHydration = 'value'
      }
      if (editedBeforeHydration) {
        patchTargetProps = { ...patchTargetProps, [editedBeforeHydration]: undefined }
      }
    }

    let patchBeforeChildren = (!curr && !targetHead) || reclaimed
    if (patchBeforeChildren) {
      patchHostProps(
        prevProps,
        patchTargetProps,
        dom,
        svg,
        hydratedMatch,
        tag,
        currExtraClass,
        nextExtraClass,
      )
      if (reclaimed) syncHostControls(committed, scheduler)
    }

    if (curr) {
      if (prevProps.innerHTML != resolved.innerHTML) {
        let html = resolved.innerHTML ?? ''
        if (portalRanges?.has(dom)) portalRanges.setInnerHTML(dom, html)
        else dom.innerHTML = html
      }
      if (resolved.innerHTML != null) {
        committed._children = diffRawChildren(curr._children, undefined, dom, committed, context)
      } else {
        committed._children = diffRawChildren(
          curr._children,
          hostProps.children,
          dom,
          committed,
          context,
        )
      }
    } else if (resolved.innerHTML != null) {
      dom.innerHTML = resolved.innerHTML
    } else if (hostProps.children !== undefined) {
      committed._children = diffRawChildren(
        null,
        hostProps.children,
        dom,
        committed,
        context,
        childCursor,
      )
    }

    if (!curr && !targetHead && !hydratedMatch && (tag === 'select' || tag === 'option')) {
      if (dom instanceof HTMLSelectElement) {
        let value = resolved.value ?? resolved.defaultValue
        if (value != null) {
          setSelectDefaultValue(
            dom,
            value,
            !dom.multiple || (resolved.value != null && !Array.isArray(value)),
          )
        }
      } else if (dom instanceof HTMLOptionElement) {
        dom.defaultSelected = resolved.selected === '' || Boolean(resolved.selected)
      }
    }

    if (!patchBeforeChildren) {
      patchHostProps(
        prevProps,
        patchTargetProps,
        dom,
        svg,
        false,
        tag,
        currExtraClass,
        nextExtraClass,
      )
    }
    if (
      !reclaimed &&
      (aux?.evSync || aux?.ctrl || resolved.value !== undefined || resolved.checked !== undefined)
    ) {
      syncHostControls(committed, scheduler)
      aux = committed._aux
    }
    if (aux) {
      aux.ref?.bind(dom, scheduler)
      aux.mix?.bind(committed, context, reclaimed, bindParent)
      if (curr && (reclaimed ? aux.mix?.driver.shouldDispatchInline(dom) : dispatchInline)) {
        let mixRuntime = aux.mix
        scheduler.enqueueCommitPhase([() => mixRuntime?.dispatchUpdate('commit')])
      }
    }

    if (editedBeforeHydration) {
      let el = dom
      scheduler.enqueueTasks([
        () => {
          if (
            !el.isConnected ||
            (el instanceof HTMLInputElement && el.type === 'radio' && !el.checked)
          )
            return
          el.dispatchEvent(new Event('input', { bubbles: true }))
          if (
            el.ownerDocument.activeElement !== el ||
            (el instanceof HTMLInputElement &&
              /^(?:checkbox|radio|range|color|file)$/.test(el.type))
          ) {
            el.dispatchEvent(new Event('change', { bubbles: true }))
          }
        },
      ])
    }

    let cleanup = CLEANUP_NONE
    if (aux) {
      if (aux.mix || aux.css || aux.ref || aux.ctrl || needsDirectEventCleanup(aux.evState)) {
        cleanup = CLEANUP_HAS_WORK
      }
      if (aux.mix?.hasBeforeRemove) cleanup |= CLEANUP_NO_BULK
    }
    let children = committed._children
    for (let i = 0; i < children.length; i++) {
      cleanup |= children[i]._cleanup ?? CLEANUP_HAS_WORK | CLEANUP_NO_BULK
    }
    committed._cleanup = cleanup

    if (shouldInsertDom) {
      if (anchor) domParent.insertBefore(dom, anchor)
      else domParent.appendChild(dom)
    }
    return committed
  } finally {
    if (acquiredCursor) releaseCursor()
  }
}

function mountRawText(
  text: string,
  domParent: ParentNode,
  vParent: VNodeParent,
  anchor: Node | undefined,
  cursor: HydrationCursor | undefined,
): CommittedTextNode {
  let h = cursor?.current
  let dom: Text
  if (h && h.nodeType === 3) {
    dom = h as Text
    if (dom.data !== text) {
      if (dom.data.startsWith(text)) {
        dom.splitText(text.length)
      } else {
        if (text.startsWith(dom.data)) {
          let rem = text.slice(dom.length)
          let sib = dom.nextSibling
          while (rem && sib && sib !== anchor && sib.nodeType === 3) {
            let sibText = sib as Text
            if (!rem.startsWith(sibText.data)) {
              if (sibText.data.startsWith(rem)) sibText.deleteData(0, rem.length)
              break
            }
            rem = rem.slice(sibText.length)
            sibText.remove()
            sib = dom.nextSibling
          }
        } else {
          console.error('Hydration mismatch:', 'text mismatch', dom.data, text)
        }
        dom.data = text
      }
    }
    if (cursor) cursor.current = dom.nextSibling
  } else {
    dom = document.createTextNode(text)
    let before = h?.parentNode === domParent ? h : anchor
    if (before) domParent.insertBefore(dom, before)
    else domParent.appendChild(dom)
  }
  return new CommittedTextVNode(text, dom, vParent, vParent._svg)
}

function removeDomRange(start: Node, end: Node, domParent: ParentNode): void {
  for (let cur: Node | null = start; cur; ) {
    let next: Node | null = cur.nextSibling
    if (cur.parentNode === domParent) domParent.removeChild(cur)
    if (cur === end) break
    cur = next
  }
}

function nextHydrationNode(
  cursor: Node | null,
  preserveClientEntry: boolean,
  anchor?: Node,
): Node | null {
  while (cursor && cursor !== anchor) {
    if (cursor.nodeType === 8) {
      let portalEnd = portalRanges?.ends.get(cursor)
      if (portalEnd) {
        cursor = portalEnd.nextSibling
        continue
      }
      let data = (cursor as Comment).data.trim()
      if (data.startsWith('rmx:f:') || (preserveClientEntry && data.startsWith('rmx:h:'))) {
        return cursor
      }
      cursor = cursor.nextSibling
      continue
    }
    if (
      cursor.nodeType === 1 &&
      (cursor as Element).localName === 'style' &&
      (cursor as Element).hasAttribute('data-rmx-style')
    ) {
      cursor = cursor.nextSibling
      continue
    }
    break
  }
  return cursor === anchor ? null : cursor
}

export function renderComponent(
  currContent: CommittedVNode | null,
  next: MountingComponentNode | CommittedComponentNode,
  domParent: ParentNode,
  context: ReconcileContext,
  anchor?: Node | null,
  cursor?: HydrationCursor,
): CommittedComponentNode {
  let { scheduler } = context
  let handle = next._handle
  if (handle.isRemoved()) {
    invariant('_content' in next, 'Expected removed component to be committed')
    return next
  }
  let element: RemixNode
  let tasks: Array<() => void>
  if (handle instanceof ComponentInstance) {
    element = handle.renderValue(next.props)
    tasks = handle.flushTasks()
    if (handle.hasContextValue()) {
      let parentCtx = next._parent._ctx
      if (!next._ctx || next._ctx === parentCtx) {
        let map = new Map(parentCtx)
        map.set(next.type, handle)
        next._ctx = map
      } else {
        next._ctx.set(next.type, handle)
      }
    } else {
      next._ctx = next._parent._ctx
    }
  } else {
    ;[element, tasks] = handle.render(next.props)
  }
  let committed = next as CommittedComponentNode
  committed._content = diffRawNodes(currContent, element, domParent, next, context, anchor, cursor)
  committed._cleanup =
    CLEANUP_HAS_WORK | (committed._content._cleanup ?? CLEANUP_HAS_WORK | CLEANUP_NO_BULK)
  handle.setScheduleUpdate(scheduler, committed, domParent)
  if (tasks.length > 0) scheduler.enqueueTasks(tasks)
  return committed
}

function renderClientEntryBoundary(
  type: ElementFunction,
  key: Key | undefined,
  props: RuntimeElementProps,
  parent: VNodeParent,
  svg: boolean,
  start: Comment,
  end: Comment,
  context: ReconcileContext,
): CommittedClientEntryNode {
  let committed: CommittedClientEntryNode = {
    kind: 'client-entry',
    type,
    key,
    props,
    _parent: parent,
    _svg: svg,
    _ctx: parent._ctx,
    _cleanup: CLEANUP_HAS_WORK | CLEANUP_NO_BULK,
    _rangeStart: start,
    _rangeEnd: end,
  }
  ;(context.frame.$runtime as OptionalFrameRuntime | undefined)?.clientEntries?.render(
    start,
    end,
    jsx(type, props, key),
    parent,
  )
  return committed
}

export function remove(
  node: CommittedVNode,
  domParent: ParentNode | null,
  context: ReconcileContext,
): void {
  switch (node.kind) {
    case 'text':
      if (domParent) node._dom.remove()
      return
    case 'host':
      if (
        domParent &&
        node._aux?.mix?.deferRemoval(node, domParent, context, performHostNodeRemoval)
      ) {
        return
      }
      performHostNodeRemoval(node, domParent, context)
      return
    case 'fragment':
      for (let child of node._children) remove(child, domParent, context)
      return
    case 'component': {
      remove(node._content, domParent, context)
      let removeTasks = node._handle.remove()
      if (removeTasks.length > 0) context.scheduler.enqueueTasks(removeTasks)
      return
    }
    case 'client-entry': {
      let disposed =
        (context.frame.$runtime as OptionalFrameRuntime | undefined)?.clientEntries?.dispose(
          node._rangeStart,
        ) ?? false
      if (!domParent) return
      if (disposed) {
        node._rangeStart.remove()
        node._rangeEnd.remove()
      } else {
        removeDomRange(node._rangeStart, node._rangeEnd, domParent)
      }
      return
    }
    case 'portal':
      node.type[PORTAL_NODE].dispose(node, context)
      return
    case 'frame':
      node.type[FRAME_NODE].dispose(node)
      if (domParent) removeDomRange(node._rangeStart, node._rangeEnd, domParent)
      return
  }
}

function performHostNodeRemoval(
  node: CommittedHostNode,
  domParent: ParentNode | null,
  context: ReconcileContext,
): void {
  let isHead = domParent !== null && node.type.length === 4 && isHeadTag(node.type)
  if (isHead || ((node._cleanup ?? CLEANUP_HAS_WORK) & CLEANUP_HAS_WORK) !== 0) {
    let children = node._children
    for (let i = 0; i < children.length; i++) {
      let child = children[i]
      if (isHead || ((child._cleanup ?? CLEANUP_HAS_WORK) & CLEANUP_HAS_WORK) !== 0) {
        remove(child, isHead ? node._dom : null, context)
      }
    }
    let aux = node._aux
    if (aux) {
      aux.mix?.teardown()
      aux.css?.teardown()
      aux.ref?.teardown()
      if (aux.evSync) {
        aux.evState = aux.evSync(node._dom, aux.evState, undefined, isHead)
      }
      aux.ctrl?.dispose(isHead)
    }
  }
  if (domParent && !isHead) node._dom.remove()
}

function getRawKey(raw: unknown): Key | undefined {
  return isBrandedElement(raw) ? raw.key : undefined
}

function getRawType(raw: unknown): CommittedVNode['type'] | undefined {
  if (isBrandedElement(raw)) return raw.type as CommittedVNode['type']
  if (isEmptyChild(raw)) return false
  if (isPrimitiveChild(raw)) return null
  if (Array.isArray(raw)) return Fragment
  return undefined
}

function clearChildren(
  curr: CommittedVNode[],
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  anchor?: Node,
): CommittedVNode[] {
  if (
    anchor === undefined &&
    vParent.kind !== 'fragment' &&
    !portalRanges?.has(domParent) &&
    !(vParent.kind === 'host' && vParent._mp.innerHTML != null) &&
    canBulkClearList(curr)
  ) {
    for (let i = 0; i < curr.length; i++) {
      let child = curr[i]
      if (((child._cleanup ?? CLEANUP_HAS_WORK) & CLEANUP_HAS_WORK) !== 0) {
        remove(child, null, context)
      }
    }
    domParent.textContent = ''
    return EMPTY_CHILDREN
  }
  for (let i = 0; i < curr.length; i++) remove(curr[i], domParent, context)
  return EMPTY_CHILDREN
}

function canBulkClearList(list: CommittedVNode[]): boolean {
  for (let i = 0; i < list.length; i++) {
    if (!canBulkClearNode(list[i])) return false
  }
  return true
}

export function diffRawChildren(
  curr: CommittedVNode[] | null,
  rawChildren: RemixNode,
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  cursor?: HydrationCursor,
  anchor?: Node,
  hostChild = true,
): CommittedVNode[] {
  if (rawChildren === undefined) {
    return curr?.length ? clearChildren(curr, domParent, vParent, context, anchor) : EMPTY_CHILDREN
  }

  if (!Array.isArray(rawChildren)) {
    if (curr) {
      let currLen = curr.length
      if (currLen === 1) {
        let only = curr[0]
        if (only.kind === 'text' && isPrimitiveChild(rawChildren)) {
          let text = typeof rawChildren === 'string' ? rawChildren : String(rawChildren)
          if (only._text !== text) {
            only._text = text
            only._dom.data = text
          }
          only._parent = vParent
          only._svg = vParent._svg
          only._ctx = vParent._ctx
          return curr
        }
        let nextKey = getRawKey(rawChildren)
        if (nextKey == null || only.key === nextKey) {
          curr[0] = reconcileRaw(
            only,
            rawChildren,
            domParent,
            vParent,
            context,
            anchor ?? null,
            cursor,
            hostChild,
          )
          return curr
        }
        return patchKeyedRawChildren(
          curr,
          [rawChildren],
          domParent,
          vParent,
          context,
          cursor,
          anchor,
          hostChild,
        )
      }
      if (currLen > 1 && getRawKey(rawChildren) != null) {
        return patchKeyedRawChildren(
          curr,
          [rawChildren],
          domParent,
          vParent,
          context,
          cursor,
          anchor,
          hostChild,
        )
      }
      let committed = reconcileRaw(
        curr[0] ?? null,
        rawChildren,
        domParent,
        vParent,
        context,
        anchor ?? null,
        cursor,
        hostChild,
      )
      for (let i = 1; i < currLen; i++) remove(curr[i], domParent, context)
      return [committed]
    }
    return [
      reconcileRaw(
        null,
        rawChildren,
        domParent,
        vParent,
        context,
        anchor ?? null,
        cursor,
        hostChild,
      ),
    ]
  }

  let list = normalizeChildren(rawChildren)
  let newLen = list.length
  if (newLen === 0) {
    return curr?.length ? clearChildren(curr, domParent, vParent, context, anchor) : EMPTY_CHILDREN
  }

  // Merge adjacent primitive-only arrays into one text node for hydration parity without splitText().
  if (newLen > 1 && isPrimitiveChild(list[0])) {
    let allPrimitives = true
    for (let i = 1; i < newLen; i++) {
      if (!isPrimitiveChild(list[i])) {
        allPrimitives = false
        break
      }
    }
    if (allPrimitives) {
      let text = String(list[0])
      for (let i = 1; i < newLen; i++) text += String(list[i])
      return diffRawChildren(curr, text, domParent, vParent, context, cursor, anchor, hostChild)
    }
  }

  let hasKeys = false
  for (let i = 0; i < newLen; i++) {
    if (getRawKey(list[i]) != null) {
      hasKeys = true
      break
    }
  }

  if (hasKeys) {
    if (curr) {
      let oldLen = curr.length
      let start = 0
      while (start < oldLen && start < newLen) {
        let o = curr[start]
        let n = list[start]
        let nk = getRawKey(n)
        if (nk == null || o.key !== nk || o.type !== getRawType(n)) break
        start++
      }
      if (start === oldLen && start === newLen) {
        for (let i = 0; i < newLen; i++) {
          curr[i] = reconcileRaw(
            curr[i],
            list[i],
            domParent,
            vParent,
            context,
            anchor ?? null,
            cursor,
            hostChild,
          )
        }
        return curr
      }
      let oldEnd = oldLen - 1
      let newEnd = newLen - 1
      while (oldEnd >= start && newEnd >= start) {
        let o = curr[oldEnd]
        let n = list[newEnd]
        let nk = getRawKey(n)
        if (nk == null || o.key !== nk || o.type !== getRawType(n)) break
        oldEnd--
        newEnd--
      }
      if (start > newEnd && start <= oldEnd) {
        for (let i = start; i <= oldEnd; i++) remove(curr[i], domParent, context)
        let committed = new Array<CommittedVNode>(newLen)
        let delta = oldLen - newLen
        for (let i = 0; i < start; i++) {
          committed[i] = reconcileRaw(
            curr[i],
            list[i],
            domParent,
            vParent,
            context,
            anchor ?? null,
            cursor,
            hostChild,
          )
        }
        for (let i = start; i < newLen; i++) {
          committed[i] = reconcileRaw(
            curr[i + delta],
            list[i],
            domParent,
            vParent,
            context,
            anchor ?? null,
            cursor,
            hostChild,
          )
        }
        return committed
      }
      if (start > oldEnd && start <= newEnd) {
        let suffixAnchor: Node | null | undefined =
          oldEnd + 1 < oldLen ? findEdgeDomNode(curr[oldEnd + 1], false) : anchor
        if (oldEnd + 1 === oldLen || suffixAnchor != null) {
          let committed = new Array<CommittedVNode>(newLen)
          let delta = newLen - oldLen
          for (let i = 0; i < start; i++) {
            committed[i] = reconcileRaw(
              curr[i],
              list[i],
              domParent,
              vParent,
              context,
              anchor ?? null,
              cursor,
              hostChild,
            )
          }
          for (let i = start; i <= newEnd; i++) {
            committed[i] = reconcileRaw(
              null,
              list[i],
              domParent,
              vParent,
              context,
              suffixAnchor ?? null,
              cursor,
              hostChild,
            )
          }
          for (let i = newEnd + 1; i < newLen; i++) {
            committed[i] = reconcileRaw(
              curr[i - delta],
              list[i],
              domParent,
              vParent,
              context,
              anchor ?? null,
              cursor,
              hostChild,
            )
          }
          return committed
        }
      }
      return patchKeyedRawChildren(
        curr,
        list,
        domParent,
        vParent,
        context,
        cursor,
        anchor,
        hostChild,
      )
    } else if (vParent.kind !== 'fragment') {
      warnDuplicateRawKeys(list)
    }
  }

  if (curr && curr.length === newLen) {
    for (let i = 0; i < newLen; i++) {
      curr[i] = reconcileRaw(
        curr[i],
        list[i],
        domParent,
        vParent,
        context,
        anchor ?? null,
        cursor,
        hostChild,
      )
    }
    return curr
  }

  let prev = curr ?? EMPTY_CHILDREN
  let isPortalMount = !curr && vParent.kind === 'portal'
  let committed =
    !curr && vParent.kind === 'portal'
      ? (vParent._children = [])
      : new Array<CommittedVNode>(newLen)
  for (let i = 0; i < newLen; i++) {
    let child = reconcileRaw(
      prev[i] ?? null,
      list[i],
      domParent,
      vParent,
      context,
      anchor ?? null,
      cursor,
      hostChild,
    )
    if (isPortalMount) committed.push(child)
    else committed[i] = child
  }
  for (let i = newLen; i < prev.length; i++) remove(prev[i], domParent, context)
  return committed
}

function canBulkClearNode(node: CommittedVNode): boolean {
  return ((node._cleanup ?? CLEANUP_HAS_WORK | CLEANUP_NO_BULK) & CLEANUP_NO_BULK) === 0
}

const seenKeysSet = new Set<Key>()
const oldKeysMap = new Map<Key, number>()

function warnDuplicateRawKeys(children: readonly RemixNode[]): void {
  let len = children.length
  if (len <= 1) return
  let dups: Set<Key> | undefined
  try {
    for (let i = 0; i < len; i++) {
      let key = getRawKey(children[i])
      if (key == null) continue
      let prevSize = seenKeysSet.size
      seenKeysSet.add(key)
      if (seenKeysSet.size === prevSize) (dups ??= new Set()).add(key)
    }
  } finally {
    seenKeysSet.clear()
  }
  if (dups?.size) {
    console.warn(
      `Duplicate keys detected in siblings: ${Array.from(dups, (k) => `"${String(k)}"`).join(', ')}. Keys should be unique.`,
    )
  }
}

function patchKeyedRawChildren(
  curr: CommittedVNode[],
  next: readonly RemixNode[],
  domParent: ParentNode,
  vParent: VNodeParent,
  context: ReconcileContext,
  cursor?: HydrationCursor,
  anchor?: Node,
  hostChild = true,
): CommittedVNode[] {
  let oldLen = curr.length
  let newLen = next.length
  let lastUnkeyed: Map<CommittedVNode['type'], number> | undefined
  let nextUnkeyed = 0
  let inserted = 0
  let lastOldIndex = -1
  let needsPlacement = false
  let usedOld = new Uint8Array(oldLen)
  let matches = new Int32Array(newLen)
  let dups: Set<Key> | undefined

  try {
    for (let i = 0; i < oldLen; i++) {
      let key = curr[i].key
      if (key != null) oldKeysMap.set(key, i)
      else (lastUnkeyed ??= new Map()).set(curr[i].type, i)
    }

    for (let i = 0; i < newLen; i++) {
      let raw = next[i]
      let key = getRawKey(raw)
      let type = getRawType(raw)
      let oldIndex = -1
      if (key != null) {
        if (newLen > 1) {
          let prevSize = seenKeysSet.size
          seenKeysSet.add(key)
          if (seenKeysSet.size === prevSize) (dups ??= new Set()).add(key)
        }
        let candidate = oldKeysMap.get(key)
        if (candidate !== undefined && curr[candidate].type === type) {
          oldKeysMap.delete(key)
          oldIndex = candidate
        }
      } else if (
        lastUnkeyed &&
        type !== undefined &&
        (lastUnkeyed.get(type) ?? -1) >= nextUnkeyed
      ) {
        for (let j = nextUnkeyed; j < oldLen; j++) {
          if (curr[j].key == null && curr[j].type === type) {
            nextUnkeyed = j + 1
            oldIndex = j
            break
          }
        }
      }
      matches[i] = oldIndex
      if (oldIndex < 0) inserted++
      else {
        usedOld[oldIndex] = 1
        if (inserted > 0 || oldIndex < lastOldIndex) needsPlacement = true
        lastOldIndex = oldIndex
      }
    }
  } finally {
    seenKeysSet.clear()
    oldKeysMap.clear()
  }

  if (dups?.size) {
    console.warn(
      `Duplicate keys detected in siblings: ${Array.from(dups, (k) => `"${String(k)}"`).join(', ')}. Keys should be unique.`,
    )
  }

  if (newLen - inserted < oldLen) {
    if (
      inserted === newLen &&
      oldLen > 0 &&
      anchor === undefined &&
      vParent.kind !== 'fragment' &&
      !portalRanges?.has(domParent) &&
      !(vParent.kind === 'host' && vParent._mp.innerHTML != null) &&
      canBulkClearList(curr)
    ) {
      for (let i = 0; i < oldLen; i++) {
        let child = curr[i]
        if (((child._cleanup ?? CLEANUP_HAS_WORK) & CLEANUP_HAS_WORK) !== 0) {
          remove(child, null, context)
        }
      }
      domParent.textContent = ''
    } else {
      for (let i = 0; i < oldLen; i++) {
        if (!usedOld[i]) remove(curr[i], domParent, context)
      }
    }
  }

  let stableIndexes = needsPlacement
    ? getStableIndexes(matches, (oldIndex) => !!findEdgeDomNode(curr[oldIndex], false))
    : null
  let stableCursor = 0
  let cachedStableIndex = -1
  let stableAnchor: Node | undefined
  let result = new Array<CommittedVNode>(newLen)

  for (let i = 0; i < newLen; i++) {
    let oldIndex = matches[i]
    let oldNode = oldIndex < 0 ? null : curr[oldIndex]
    let insertAnchor = anchor
    if (stableIndexes) {
      let nextStable = stableIndexes[stableCursor]
      if (i === nextStable) {
        stableCursor++
      } else if (!oldNode && !cursor && nextStable !== undefined) {
        if (cachedStableIndex !== nextStable) {
          cachedStableIndex = nextStable
          stableAnchor = findEdgeDomNode(curr[matches[nextStable]], false) ?? anchor
        }
        insertAnchor = stableAnchor
      }
    }
    result[i] = reconcileRaw(
      oldNode,
      next[i],
      domParent,
      vParent,
      context,
      insertAnchor ?? null,
      cursor,
      hostChild,
    )
  }

  if (!stableIndexes) return result

  stableCursor = stableIndexes.length - 1
  let placementAnchor: Node | null = anchor ?? null
  let focused = getDeepActiveElement(domParent.getRootNode())
  let body = domParent.ownerDocument?.body
  let checkFocus = !!(focused && focused !== body && domParent.contains(focused))
  for (let i = newLen - 1; i >= 0; i--) {
    let nextNode = result[i]
    if (stableIndexes[stableCursor] === i) stableCursor--
    else placeVNode(nextNode, domParent, placementAnchor, checkFocus)
    placementAnchor = findEdgeDomNode(nextNode, false) ?? placementAnchor
  }
  return result
}

// Return positions of the longest increasing subsequence of reusable old indexes.
export function getStableIndexes(
  matches: ArrayLike<number>,
  hasAnchor?: (oldIndex: number) => boolean,
): number[] {
  let predecessors: number[] = []
  let tails: number[] = []
  for (let i = 0; i < matches.length; i++) {
    let value = matches[i]
    if (value < 0 || (hasAnchor && !hasAnchor(value))) continue
    let high = tails.length
    let low = high > 1 && matches[tails[high - 1]] < value ? high : 0
    while (low < high) {
      let mid = (low + high) >> 1
      if (matches[tails[mid]] < value) low = mid + 1
      else high = mid
    }
    if (low) predecessors[i] = tails[low - 1]
    tails[low] = i
  }
  let cursor = tails[tails.length - 1]
  for (let i = tails.length - 1; i >= 0; i--) {
    tails[i] = cursor
    cursor = predecessors[cursor]
  }
  return tails
}

function placeVNode(
  node: CommittedVNode,
  domParent: ParentNode,
  anchor: Node | null,
  checkFocus = true,
): void {
  let first = findEdgeDomNode(node, false)
  let last = first && first.parentNode === domParent ? findEdgeDomNode(node, true) : null
  if (!first || !last || last.nextSibling === anchor) return
  if (anchor) {
    for (let cur: Node | null = first; cur; cur = cur.nextSibling) {
      if (cur === anchor) return
      if (cur === last) break
    }
  }
  if (first === last) {
    placeNodeBefore(domParent, first, anchor, checkFocus)
    return
  }
  let ends = portalRanges?.has(domParent) ? portalRanges.ends : undefined
  for (let cur: Node | null = first; cur; ) {
    let portalEnd: Comment | undefined = ends?.get(cur)
    if (portalEnd) {
      if (cur === last || portalEnd === last) break
      cur = portalEnd.nextSibling
      continue
    }
    let next: Node | null = cur === last ? null : cur.nextSibling
    if (cur.parentNode === domParent) placeNodeBefore(domParent, cur, anchor, checkFocus)
    if (cur === last) break
    cur = next
  }
}

function getDeepActiveElement(root: Node): Element | null {
  let active = 'activeElement' in root ? (root as Document | ShadowRoot).activeElement : null
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return active
}

export function placeNodeBefore(
  parent: ParentNode,
  node: Node,
  before: Node | null,
  checkFocus = true,
): void {
  if (node.parentNode !== parent) {
    parent.insertBefore(node, before)
    return
  }

  let useMoveBefore =
    node.nodeType === Node.ELEMENT_NODE &&
    parent.nodeType !== Node.DOCUMENT_NODE &&
    typeof parent.moveBefore === 'function'

  if (!checkFocus) {
    if (useMoveBefore) parent.moveBefore(node, before)
    else parent.insertBefore(node, before)
    return
  }

  // Only snapshot focus, selection, and scroll when the moved node contains the active element.
  // Even when moveBefore() is used, some engines (e.g. Firefox on <textarea>) can still drop focus,
  // so verify activeElement after the move and restore only if focus was actually lost.
  let root = parent.getRootNode()
  let focused = getDeepActiveElement(root)
  let body = parent.ownerDocument?.body
  if (!focused || focused === body || !node.contains(focused)) {
    if (useMoveBefore) parent.moveBefore(node, before)
    else parent.insertBefore(node, before)
    return
  }

  // Duck-type selection and focus so iframe documents and focusable SVG elements work cross-realm.
  let control =
    'selectionStart' in focused && 'selectionEnd' in focused
      ? (focused as HTMLInputElement | HTMLTextAreaElement)
      : null
  let start: number | null | undefined
  let end: number | null | undefined
  let direction: 'forward' | 'backward' | 'none' | null | undefined
  if (control) {
    try {
      start = control.selectionStart
      end = control.selectionEnd
      direction = control.selectionDirection
    } catch {}
  }

  let positions: [Element, number, number][] = []
  for (let p: Element | null = focused; p; p = p.parentElement) {
    positions.push([p, p.scrollLeft, p.scrollTop])
  }

  if (useMoveBefore) parent.moveBefore(node, before)
  else parent.insertBefore(node, before)

  if (getDeepActiveElement(root) !== focused && focused.isConnected) {
    if (control && start != null && end != null) {
      try {
        if (typeof control.setSelectionRange === 'function') {
          control.setSelectionRange(start, end, direction ?? undefined)
        } else {
          control.selectionStart = start
          control.selectionEnd = end
        }
      } catch {
        // The input type can change during this render.
      }
    }
    if ('focus' in focused && typeof (focused as HTMLElement).focus === 'function') {
      ;(focused as HTMLElement).focus()
    }
    for (let [ancestor, left, top] of positions) {
      ancestor.scrollLeft = left
      ancestor.scrollTop = top
    }
  }
}

function findEdgeDomNode(node: CommittedVNode | null | undefined, last: boolean): Node | null {
  if (!node) return null
  if (node.kind === 'text' || node.kind === 'host') return node._dom
  if (node.kind === 'component' && '_content' in node) return findEdgeDomNode(node._content, last)
  if (node.kind === 'client-entry' || node.kind === 'frame') {
    return last ? node._rangeEnd : node._rangeStart
  }
  if (node.kind === 'fragment') {
    let children = node._children
    for (let i = 0; i < children.length; i++) {
      let dom = findEdgeDomNode(children[last ? children.length - 1 - i : i], last)
      if (dom) return dom
    }
  }
  return null
}

function findNextSiblingDomAnchor(
  curr: CommittedVNode | MountingComponentNode,
  fragmentEnd?: Node | null,
): Node | null {
  let vParent = curr._parent
  if (vParent.kind === 'component') return findNextSiblingDomAnchor(vParent, fragmentEnd)
  let children = vParent._children
  let idx = children.indexOf(curr as CommittedVNode)
  if (idx === -1 && children.length > 0) return fragmentEnd ?? null
  for (let i = idx + 1; i < children.length; i++) {
    let dom = findEdgeDomNode(children[i], false)
    if (dom?.parentNode) return dom
  }
  if (vParent.kind === 'fragment') {
    return fragmentEnd === undefined ? findNextSiblingDomAnchor(vParent) : fragmentEnd
  }
  if (vParent.kind === 'root' || vParent.kind === 'portal') {
    return vParent._rangeEnd ?? fragmentEnd ?? null
  }
  return fragmentEnd ?? null
}

// -- Host props & styles --

const XML_NS = 'http://www.w3.org/XML/1998/namespace'
const XLINK_NS = 'http://www.w3.org/1999/xlink'
const ATTR_FALLBACK = new Set([
  'width',
  'height',
  'href',
  'list',
  'form',
  'tabIndex',
  'download',
  'rowSpan',
  'colSpan',
  'role',
  'popover',
  'translate',
])
const BOOLEANISH_ATTR = new Set([
  'accent',
  'accentunder',
  'autoReverse',
  'contenteditable',
  'displaystyle',
  'draggable',
  'externalResourcesRequired',
  'fence',
  'focusable',
  'largeop',
  'movablelimits',
  'preserveAlpha',
  'separator',
  'spellcheck',
  'stretchy',
  'symmetric',
])
const UNSAFE_PROP = /^on|[\0\t\n\f\r "'/>=]/i
export const EXEC_URL_ATTR = new Set(['href', 'src', 'action', 'formaction', 'xlink:href'])
const BLOCKED_JS_URL =
  "javascript:throw new Error('Remix has blocked a javascript: URL as a security precaution.')"
const VENDOR_STYLE_PREFIX = /^(?:-?(?:webkit|moz|ms|o)-|(?:[Ww]ebkit|[Mm]oz|[Mm]s|[Oo])(?=[A-Z]))/
// Properties whose grammar accepts a standalone number, including shorthands and number/length unions.
const NUMERIC_CSS_PROP =
  /^(?:animation(?:iterationcount)?|aspectratio|basepalette|bookmarklevel|(?:borderimage|mask(?:border|boximage))(?:outset|slice|width)?|box(?:flex(?:group)?|ordinalgroup)|column(?:s|count|span)|flex(?:grow|linecount|negative|order|positive|shrink)?|floatdefer|font(?:sizeadjust|weight)|forcebrokenimageicon|grid(?:area|(?:column|row)(?:end|span|start)?)|hyphenatelimit(?:chars|lines)|initialletter|line(?:clamp|height)|mathdepth|maxlines|(?:fill|flood|stop|stroke)?opacity|order|orphans|readingorder|scale|shapeimagethreshold|tabsize|voicebalance|widows|zindex|zoom|stroke(?:dash(?:array|offset)|miterlimit|width))$/i

const htmlAttrCache = new Map<string, string | null>()
const svgAttrCache = new Map<string, string | null>()
const unitlessCssCache = new Map<string, boolean>()
const BLOCKED_STYLE_PROPS = new Set([
  'cssText',
  'length',
  'parentRule',
  'item',
  'getPropertyValue',
  'getPropertyPriority',
  'setProperty',
  'removeProperty',
])

function resolveHostAttr(name: string, isSvg: boolean): string | null {
  let cache = isSvg ? svgAttrCache : htmlAttrCache
  let cached = cache.get(name)
  if (cached !== undefined) return cached
  let resolved = isAllowedHostPropName(name)
    ? name === 'style'
      ? 'style'
      : normalizeAttributeName(name, isSvg)
    : null
  if (cache.size < 512) cache.set(name, resolved)
  return resolved
}

function isSkippedHostProp(name: string, select: HTMLSelectElement | null): boolean {
  return (
    name === 'children' ||
    name === 'class' ||
    name === 'className' ||
    name === 'key' ||
    name === 'mix' ||
    name === 'animate' ||
    name === 'innerHTML' ||
    (select !== null && name === 'defaultValue')
  )
}

/**
 * Patches DOM attributes and selected properties from old props to new props.
 *
 * @param curr Previous host props.
 * @param next Next host props.
 * @param dom Element to patch.
 * @param isSvg Whether the element is in the SVG namespace.
 * @param hydrating Whether the element is adopting existing server-rendered DOM.
 * @param tag Optional host tag name to avoid reading `dom.localName`.
 * @param currExtraClass Optional previous generated class suffix from direct `css()` mixins.
 * @param nextExtraClass Optional next generated class suffix from direct `css()` mixins.
 */
export function patchHostProps(
  curr: ElementProps,
  next: ElementProps,
  dom: Element,
  isSvg = dom.namespaceURI === SVG_NS,
  hydrating = false,
  tag?: string,
  currExtraClass?: string,
  nextExtraClass?: string,
): void {
  if (curr === next && curr !== EMPTY_PROPS && currExtraClass === nextExtraClass) return

  let select =
    !isSvg && (tag ?? dom.localName) === 'select' && dom instanceof HTMLSelectElement ? dom : null
  let wasMultiple = select?.multiple

  let currClass: string | undefined
  if (curr !== EMPTY_PROPS) {
    let c = curr.class
    let cn = curr.className
    currClass =
      cn === undefined ? (typeof c === 'string' && c ? c : undefined) : getMergedClassName(curr)
    if (currExtraClass) currClass = currClass ? `${currClass} ${currExtraClass}` : currExtraClass
  }
  let nc = next.class
  let ncn = next.className
  let nextClass =
    ncn === undefined ? (typeof nc === 'string' && nc ? nc : undefined) : getMergedClassName(next)
  if (nextExtraClass) nextClass = nextClass ? `${nextClass} ${nextExtraClass}` : nextExtraClass

  if (currClass !== nextClass) {
    if (nextClass) {
      if (!hydrating) {
        if (isSvg) dom.setAttribute('class', nextClass)
        else (dom as HTMLElement).className = nextClass
      } else if (
        isSvg
          ? dom.getAttribute('class') !== nextClass
          : (dom as HTMLElement).className !== nextClass
      ) {
        dom.setAttribute('class', nextClass)
      }
    } else {
      dom.removeAttribute('class')
    }
  }

  let localTag = tag ?? ''
  if (curr === EMPTY_PROPS) {
    for (let name in next) {
      if (name === 'children' || name === 'class' || name === 'mix') continue
      let value = next[name]
      if (value == null) continue
      if (isSkippedHostProp(name, select)) continue
      let attr = resolveHostAttr(name, isSvg)
      if (attr === null) continue
      patchHostProp(dom, name, attr, value, undefined, isSvg, select, hydrating, localTag)
    }
  } else {
    for (let name in curr) {
      if (name === 'children' || name === 'class' || name === 'mix') continue
      let value = next[name]
      if (value != null) continue
      if (isSkippedHostProp(name, select)) continue
      let attr = resolveHostAttr(name, isSvg)
      if (attr === null) continue
      patchHostProp(dom, name, attr, value, curr[name], isSvg, select, false, localTag)
    }
    for (let name in next) {
      if (name === 'children' || name === 'class' || name === 'mix') continue
      let value = next[name]
      if (value == null) continue
      let prev = curr[name]
      if (value === prev) continue
      if (isSkippedHostProp(name, select)) continue
      let attr = resolveHostAttr(name, isSvg)
      if (attr === null) continue
      patchHostProp(dom, name, attr, value, prev, isSvg, select, hydrating, localTag)
    }
  }

  if (select && wasMultiple !== select.multiple && next.value == null) {
    setSelectDefaultValue(select, next.defaultValue)
  }
}

function canUseProperty(
  dom: Element,
  name: string,
  isSvg: boolean,
  attr: string,
): dom is Element & Record<string, unknown> {
  return !isSvg && name in dom && !ATTR_FALLBACK.has(name) && !BOOLEANISH_ATTR.has(attr)
}

// The HTML parser places `xml:*` and `xlink:*` attributes in their namespaces. Match it for
// elements created in the browser.
function getSvgAttributeNamespace(attr: string, isSvg: boolean): string | null {
  if (!isSvg) return null
  if (attr.startsWith('xml:')) return XML_NS
  return attr.startsWith('xlink:') ? XLINK_NS : null
}

function removeHostAttribute(dom: Element, attr: string, isSvg: boolean): void {
  let ns = getSvgAttributeNamespace(attr, isSvg)
  if (ns) dom.removeAttributeNS(ns, attr.slice(attr.indexOf(':') + 1))
  else dom.removeAttribute(attr)
}

function isHydrationPropertyProp(localName: string, name: string): boolean {
  if (
    localName.includes('-') ||
    name === 'textContent' ||
    name === 'innerText' ||
    name === 'scrollTop' ||
    name === 'scrollLeft'
  ) {
    return true
  }
  if (
    localName === 'input' ||
    localName === 'textarea' ||
    localName === 'select' ||
    localName === 'option' ||
    localName === 'output'
  ) {
    return (
      name === 'value' ||
      name === 'checked' ||
      name === 'indeterminate' ||
      name === 'defaultValue' ||
      name === 'defaultChecked' ||
      name === 'selected' ||
      name === 'selectedIndex' ||
      name === 'multiple'
    )
  }
  if (localName === 'audio' || localName === 'video') {
    return (
      name === 'volume' ||
      name === 'muted' ||
      name === 'playbackRate' ||
      name === 'defaultPlaybackRate' ||
      name === 'currentTime' ||
      name === 'srcObject'
    )
  }
  return false
}

function patchHostProp(
  dom: Element,
  name: string,
  attr: string,
  value: unknown,
  prev: unknown,
  isSvg: boolean,
  select: HTMLSelectElement | null,
  hydrating: boolean,
  localTag: string,
): void {
  if (value == null) {
    if (
      (name === 'value' || name === 'checked') &&
      prev === undefined &&
      (value === undefined || (name === 'value' && select !== null))
    ) {
      return
    }
    if (canUseProperty(dom, name, isSvg, attr)) {
      try {
        if (name === 'value' || name === 'defaultValue') dom[name] = ''
        else if (name === 'checked' || name === 'defaultChecked' || name === 'selected') {
          dom[name] = false
        } else if (name === 'selectedIndex') {
          dom[name] = -1
        }
      } catch {}
    }
    removeHostAttribute(dom, attr, isSvg)
    return
  }

  if (attr === 'style') {
    if (typeof value === 'string') {
      if (!hydrating || dom.getAttribute('style') !== value) {
        dom.setAttribute('style', value)
      }
      return
    }
    if (isStyleObject(value)) {
      if (hydrating && dom.getAttribute('style') === serializeStyleObject(value)) {
        return
      }
      let prevStyle = name === 'style' && isStyleObject(prev) ? prev : undefined
      if (prev !== undefined && !prevStyle && name === 'style') dom.removeAttribute('style')
      patchStyleObject(dom, prevStyle, value)
      return
    }
  }

  if (isSvg) {
    value = sanitizeUrlAttribute(localTag || dom.localName, attr, value)
  } else if (
    attr === 'href' ||
    attr === 'src' ||
    attr === 'action' ||
    attr === 'formaction' ||
    (attr === 'data' && (localTag || dom.localName) === 'object')
  ) {
    value = sanitizeUrlValue(value)
  }

  if (select && name === 'value') {
    setSelectValue(select, value)
    return
  }

  if (hydrating && typeof value !== 'function') {
    let localName = localTag || dom.localName
    if (!isHydrationPropertyProp(localName, name)) {
      let stringify = typeof value !== 'boolean' || shouldStringifyBooleanAttribute(attr)
      let ns = getSvgAttributeNamespace(attr, isSvg)
      let localAttr = ns ? attr.slice(attr.indexOf(':') + 1) : attr
      if (stringify) {
        let current = ns ? dom.getAttributeNS(ns, localAttr) : dom.getAttribute(localAttr)
        if (current === String(value)) return
      } else {
        let present = ns ? dom.hasAttributeNS(ns, localAttr) : dom.hasAttribute(localAttr)
        if (present === value) return
      }
    }
  }

  if (canUseProperty(dom, name, isSvg, attr)) {
    // An empty attribute means present, and the server renders `""` as one. As a boolean property,
    // `""` would mean false. `hidden` can currently hold the string "until-found".
    if (value === '') {
      try {
        if (
          name === 'hidden' ||
          ((!dom.localName.includes('-') || name in HTMLElement.prototype) &&
            typeof dom[name] === 'boolean')
        ) {
          value = true
        }
      } catch {}
    }
    try {
      dom[name] = value
      return
    } catch {}
  }

  if (typeof value === 'function') return

  // Match server rendering: booleans render as "true"/"false" only for attributes that read them as
  // strings; otherwise `true` renders an empty attribute and `false` omits it.
  let stringify = typeof value !== 'boolean' || shouldStringifyBooleanAttribute(attr)
  if (stringify || value) {
    let str = stringify ? String(value) : ''
    let ns = getSvgAttributeNamespace(attr, isSvg)
    if (ns) dom.setAttributeNS(ns, attr, str)
    else dom.setAttribute(attr, str)
  } else {
    removeHostAttribute(dom, attr, isSvg)
  }
}

export function isStyleObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUnitlessCssProp(key: string): boolean {
  let cached = unitlessCssCache.get(key)
  if (cached !== undefined) return cached
  let unitless =
    key.startsWith('--') ||
    NUMERIC_CSS_PROP.test(key.replace(VENDOR_STYLE_PREFIX, '').replace(/-/g, ''))
  if (unitlessCssCache.size < 256) unitlessCssCache.set(key, unitless)
  return unitless
}

export function normalizeCssValue(key: string, value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value == null) return undefined
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined
    if (value !== 0 && !isUnitlessCssProp(key)) {
      return `${value}px`
    }
  }
  return String(value)
}

function toInlineStyleValue(name: string, value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value == null || typeof value === 'boolean') return undefined
  if (Array.isArray(value)) return value.join(', ')
  return normalizeCssValue(name, value)
}

function setInlineStyle(style: CSSStyleDeclaration, name: string, value: string): void {
  if (name.includes('-')) {
    if (value) style.setProperty(name, value)
    else style.removeProperty(name)
  } else {
    if (BLOCKED_STYLE_PROPS.has(name)) return
    let record = style as unknown as Record<string, unknown>
    try {
      record[name] = value
    } catch {}
  }
}

const camelToKebabCache = new Map<string, string>()

export function camelToKebab(str: string): string {
  if (str.startsWith('--')) return str
  let cached = camelToKebabCache.get(str)
  if (cached === undefined) {
    cached = str
      .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      .replace(/^(webkit|moz|ms|o)-/, '-$1-')
    if (camelToKebabCache.size >= 256) {
      let oldest = camelToKebabCache.keys().next()
      if (!oldest.done) camelToKebabCache.delete(oldest.value)
    }
    camelToKebabCache.set(str, cached)
  }
  return cached
}

export function serializeStyleObject(style: Record<string, unknown>): string {
  let out = ''
  for (let key in style) {
    if (!Object.hasOwn(style, key)) continue
    let value = style[key]
    if (value == null || typeof value === 'boolean') continue
    let cssValue =
      typeof value === 'string'
        ? value
        : Array.isArray(value)
          ? value.join(', ')
          : normalizeCssValue(key, value)
    if (cssValue !== undefined) {
      out += (out ? ' ' : '') + camelToKebab(key) + ': ' + cssValue + ';'
    }
  }
  return out
}

function patchStyleObject(
  dom: Element,
  curr: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): void {
  let style = 'style' in dom ? (dom as HTMLElement).style : undefined
  if (!(style instanceof CSSStyleDeclaration)) {
    dom.setAttribute('style', serializeStyleObject(next))
    return
  }

  if (!curr) {
    for (let name in next) {
      let value = toInlineStyleValue(name, next[name])
      if (value !== undefined) setInlineStyle(style, name, value)
    }
    return
  }

  for (let name in curr) {
    if (
      next[name] !== curr[name] &&
      toInlineStyleValue(name, next[name]) === undefined &&
      toInlineStyleValue(name, curr[name]) !== undefined
    ) {
      setInlineStyle(style, name, '')
    }
  }

  for (let name in next) {
    let nextRaw = next[name]
    let currRaw = curr[name]
    if (nextRaw === currRaw) continue
    let value = toInlineStyleValue(name, nextRaw)
    if (value !== undefined && value !== toInlineStyleValue(name, currRaw)) {
      setInlineStyle(style, name, value)
    }
  }
}

export function getSelectValues(value: unknown): Set<string> | undefined {
  return value == null
    ? undefined
    : new Set(Array.isArray(value) ? value.map(String) : [String(value)])
}

export function setSelectDefaultValue(
  select: HTMLSelectElement,
  value: unknown,
  scalar = !select.multiple,
): void {
  let values = getSelectValues(value)
  let matched = false
  let firstEnabled: HTMLOptionElement | undefined
  for (let option of select.options) {
    if (!firstEnabled && !option.disabled) firstEnabled = option
    let selected = (values?.has(option.value) ?? false) && !(scalar && matched)
    if (selected) matched = true
    option.defaultSelected = selected
    option.selected = selected
  }
  if (!select.multiple && !matched && firstEnabled) firstEnabled.selected = true
}

export function setSelectValue(select: HTMLSelectElement, value: unknown): void {
  if (!select.multiple || !Array.isArray(value)) {
    select.value = value == null ? '' : String(value)
    return
  }
  let values = getSelectValues(value)
  for (let option of select.options) option.selected = values?.has(option.value) ?? false
}

export function isAllowedHostPropName(name: string): boolean {
  return !!name && name !== '__proto__' && name !== 'outerHTML' && !UNSAFE_PROP.test(name)
}

function sanitizeUrlValue(value: unknown): unknown {
  let str = String(value)
  if (str.length > 0) {
    let c = str.charCodeAt(0)
    // Leading non-whitespace ASCII other than 'j'/'J' cannot start with "javascript:".
    if (c > 32 && c !== 106 && c !== 74) return value
  }
  // Browsers ignore leading C0 controls and spaces, plus tabs and newlines within URL schemes.
  return /^javascript:/i.test(str.replace(/^[\0- ]+|[\r\n\t]/g, '')) ? BLOCKED_JS_URL : value
}

export function sanitizeUrlAttribute(tagName: string, attrName: string, value: unknown): unknown {
  let lower = attrName.toLowerCase()
  if (!EXEC_URL_ATTR.has(lower) && !(lower === 'data' && tagName.toLowerCase() === 'object')) {
    return value
  }
  return sanitizeUrlValue(value)
}

const HTML_RENAMES: Record<string, string> = {
  className: 'class',
  htmlFor: 'for',
  acceptCharset: 'accept-charset',
  httpEquiv: 'http-equiv',
}

// React-style camelCase SVG props (e.g. strokeWidth, fillOpacity, stopColor) that correspond to
// kebab-case SVG attributes. Canonical camelCase SVG attributes (viewBox, clipPathUnits,
// stdDeviation, etc.) and standard kebab-case attributes do not match and pass through verbatim.
const SVG_KEBAB_PROP =
  /^(?:(?:stroke|fill|font|color|horiz|vert|overline|strikethrough|underline|unicode|v)[A-Z]|glyph[NO]|(?:marker(?:Start|Mid|End)|clip(?:Path|Rule)|whiteSpace)$)|(?:Baseline|Color|Opacity|Rendering|Spacing|Origin|Shift|Form|Rule|Background|Order|Events|Intent|Anchor|Decoration|Em|Effect|writingMode|capHeight|xHeight)$/

// camelCase props for prefixed `xml:`, `xmlns:`, and `xlink:` SVG attributes, such as xlinkTitle.
const PREFIXED_SVG_PROP =
  /^(?:xml(?:Lang|Space|Base|nsXlink)|xlink(?:Actuate|Arcrole|Role|Show|Title|Type))$/

export function normalizeAttributeName(name: string, isSvg: boolean): string {
  if (isSvg) {
    if (name === 'className') return 'class'
    if (/^xlink(?:Href|:href)$/i.test(name)) return 'href'
    if (PREFIXED_SVG_PROP.test(name)) {
      return name.replace(/([A-Z])/, (_, c: string) => `:${c.toLowerCase()}`)
    }
    return SVG_KEBAB_PROP.test(name)
      ? name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()
      : name
  }
  if (name.startsWith('data-') || name.startsWith('aria-')) return name
  return Object.hasOwn(HTML_RENAMES, name) ? HTML_RENAMES[name] : name.toLowerCase()
}

export function shouldStringifyBooleanAttribute(name: string): boolean {
  return (
    name.startsWith('aria-') ||
    (name.startsWith('data-') &&
      name !== 'data-rmx-document' &&
      name !== 'data-rmx-preserve-dom') ||
    BOOLEANISH_ATTR.has(name) ||
    name === 'value'
  )
}

function getMergedClassName(props: ElementProps): string | undefined {
  let classAttr = typeof props.class === 'string' ? props.class : ''
  let className = typeof props.className === 'string' ? props.className : ''
  return classAttr && className ? `${classAttr} ${className}` : classAttr || className || undefined
}
