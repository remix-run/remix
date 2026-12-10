import type { PortalRanges } from './portal.ts'
import type {
  ComponentErrorEvent,
  ComponentHandle,
  Context,
  FrameHandle,
  FrameHandleEventMap,
  Handle,
  NoContext,
  RenderFn,
  Task,
  UpdateQueue,
} from './component.ts'
import {
  defaultVdomBridge,
  setActiveSchedulerUpdateParents,
  TypedEventTarget,
  type ElementFunction,
  type ElementProps,
  type ElementType,
  type RemixNode,
} from './vnode.ts'
import type {
  CommittedComponentNode,
  CommittedVNode,
  HydrationCursor,
  ReconcileContext,
  RuntimeHostProps,
  Scheduler,
  SchedulerPhaseEvent,
  VirtualRoot,
  VirtualRootOptions,
  VNodeParent,
} from './vdom.ts'

export const SVG_NS = 'http://www.w3.org/2000/svg'
export const ROOT_VNODE = Symbol('ROOT_VNODE')
export const EMPTY_PROPS: RuntimeHostProps = {}

export type ControlledState = {
  update(type: string, props: RuntimeHostProps): void
  dispose(detach: boolean): void
}

export type VdomBridge = {
  createRoot(container: HTMLElement, options?: VirtualRootOptions): VirtualRoot
  renderComponent(
    currContent: CommittedVNode | null,
    next: CommittedComponentNode,
    domParent: ParentNode,
    context: ReconcileContext,
  ): CommittedComponentNode
  diffRawNodes(
    curr: CommittedVNode | null,
    next: unknown,
    domParent: ParentNode,
    vParent: VNodeParent,
    context: ReconcileContext,
    anchor?: Node | null,
    cursor?: HydrationCursor,
  ): CommittedVNode
  remove(node: CommittedVNode, domParent: ParentNode | null, context: ReconcileContext): void
  placeVNode(
    node: CommittedVNode,
    domParent: ParentNode,
    anchor: Node | null,
    checkFocus?: boolean,
  ): void
  findEdgeDomNode(node: CommittedVNode | null | undefined, last: boolean): Node | null
  findNextSiblingDomAnchor(curr: CommittedVNode, fragmentEnd?: Node | null): Node | null
  findContextFromAncestry(node: VNodeParent, type: ElementFunction): unknown
}

type OptionalFrameRuntime = {
  topFrame?: FrameHandle
  registry?: { get(name: string): FrameHandle | undefined }
}

const controlledSelectValues = new WeakMap<HTMLSelectElement, unknown>()
let controlledSelectCount = 0
const frameFramesCache = new WeakMap<FrameHandle, Handle['frames']>()
let idCounter = 0

export let portalRanges: PortalRanges | undefined

export function setPortalRanges(ranges: PortalRanges): PortalRanges {
  return (portalRanges = ranges)
}

export function excludePortalRanges(nodes: Node[], parent?: Node): Node[] {
  return portalRanges?.exclude(nodes, parent) ?? nodes
}

// -- Component runtime & handle helpers --

export function createComponentErrorEvent(error: unknown): ComponentErrorEvent {
  return new ErrorEvent('error', { error }) as ComponentErrorEvent
}

export class ComponentInstance<C = NoContext> implements ComponentHandle<C> {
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
  #contextObj: Context<C> | undefined
  #hasSyncedProps = false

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
    return (this.#contextObj ??= {
      set: (value: C) => this.setContextValue(value),
      get: (type: ElementType | symbol) =>
        typeof type === 'function' ? this.lookupContext(type as ElementFunction) : undefined,
    })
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

  ensureSetup(nextProps?: ElementProps): RenderFn {
    if (nextProps !== undefined) {
      syncProps(this.props, nextProps, !this.#hasSyncedProps)
      this.#hasSyncedProps = true
    }
    if (!this.#renderFn) {
      this.#phase = 1
      try {
        let result = (this.#type as unknown as (h: Handle<ElementProps, C>) => unknown)(
          this as unknown as Handle<ElementProps, C>,
        )
        if (typeof result !== 'function') {
          throw new Error(
            `${this.#type.name || 'Anonymous'} must return a render function, received ${typeof result}`,
          )
        }
        this.#renderFn = result as RenderFn
      } finally {
        this.#phase = 0
      }
    }
    return this.#renderFn
  }

  pausePhase(): 0 | 1 | 2 {
    let prev = this.#phase
    this.#phase = 0
    return prev
  }

  restorePhase(phase: 0 | 1 | 2): void {
    this.#phase = phase
  }

  #beginRender(): boolean {
    if (this.#removed) {
      console.warn('render called after component was removed, potential application memory leak')
      return false
    }
    if (this.#renderController) {
      this.#renderController.abort()
      this.#renderController = undefined
    }
    return true
  }

  renderCompiled<slot>(slot: slot, fn: (slot: slot) => void): void {
    if (!this.#beginRender()) return
    this.#phase = 2
    try {
      fn(slot)
    } finally {
      this.#phase = 0
    }
  }

  renderValue(nextProps?: ElementProps): RemixNode {
    if (!this.#beginRender()) return null
    let fn = this.ensureSetup(nextProps)
    this.#phase = 2
    try {
      return fn()
    } finally {
      this.#phase = 0
    }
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
    return this.#vParent
      ? (defaultVdomBridge as VdomBridge | undefined)?.findContextFromAncestry(this.#vParent, type)
      : undefined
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

  flushTasks(): Array<() => void> {
    return this.#tasks && this.#tasks.length > 0 ? this.#dequeueTasks() : EMPTY_TASKS
  }

  render(nextProps: ElementProps): [RemixNode, Array<() => void>] {
    if (this.#removed) {
      console.warn('render called after component was removed, potential application memory leak')
      return [null, EMPTY_TASKS]
    }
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

export function syncProps(target: ElementProps, next: ElementProps, isInitial = false): void {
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

// -- Scheduler --

type EmptyFn = () => void
type CommitTarget = { flushBind(): void }
type CommitQueueEntry = EmptyFn | CommitTarget
type SchedulerPhaseType = 'beforeUpdate' | 'commit'
type SchedulerPhaseListener = EventListenerOrEventListenerObject | null

const CASCADING_UPDATE_LIMIT = 50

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

  function flushQueue(queue: CommitQueueEntry[]) {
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
          for (
            let p: { kind: string; _parent?: any; _blockParent?: any } | null | undefined =
              vnode._parent;
            p;
            p = p.kind === 'root' ? p._blockParent : p._parent
          ) {
            if (p.kind === 'component' && batch.has(p as CommittedComponentNode)) {
              skipped = true
              break
            }
          }
          if (skipped) continue
          if (!trackCascadingUpdate(vnode)) return
          try {
            let blockTarget = vnode as unknown as { _blockUpdate?: () => void }
            if (blockTarget._blockUpdate) {
              blockTarget._blockUpdate()
            } else {
              defaultVdomBridge?.renderComponent(vnode._content, vnode, domParent, vnode._context)
            }
            restoreAncestorSelect(domParent)
          } catch (error) {
            dispatchError(error)
          }
        }

        flushQueue(workTasks)
        setActiveSchedulerUpdateParents(undefined)

        flushQueue(commitPhaseTasks)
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

export function getFrameFrames(frame: FrameHandle): Handle['frames'] {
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

export function createControlledStateForElement(
  element: Element,
  scheduler: Scheduler,
): ControlledState {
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

export function isElementNode(node: Node | null | undefined): node is Element {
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

export function nextHydrationNode(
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

export function getDeepActiveElement(root: Node): Element | null {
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

  let move = () =>
    node.nodeType === Node.ELEMENT_NODE &&
    parent.nodeType !== Node.DOCUMENT_NODE &&
    typeof parent.moveBefore === 'function'
      ? parent.moveBefore(node, before)
      : parent.insertBefore(node, before)

  if (!checkFocus) {
    move()
    return
  }

  // Only snapshot focus, selection, and scroll when the moved node contains the active element.
  // Even when moveBefore() is used, some engines (e.g. Firefox on <textarea>) can still drop focus,
  // so verify activeElement after the move and restore only if focus was actually lost.
  let root = parent.getRootNode()
  let focused = getDeepActiveElement(root)
  let body = parent.ownerDocument?.body
  if (!focused || focused === body || !node.contains(focused)) {
    move()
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

  move()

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
export const EXEC_URL_ATTR: ReadonlySet<string> = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'xlink:href',
])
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
  'getPropertyCSSValue',
  'setProperty',
  'removeProperty',
])

export function resolveHostAttr(name: string, isSvg: boolean): string | null {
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

const HYDRATE_FORM_PROPS =
  /^(?:value|checked|indeterminate|defaultValue|defaultChecked|selected|selectedIndex|multiple)$/
const HYDRATE_MEDIA_PROPS =
  /^(?:volume|muted|playbackRate|defaultPlaybackRate|currentTime|srcObject)$/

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
  if (/^(?:input|textarea|select|option|output)$/.test(localName)) {
    return HYDRATE_FORM_PROPS.test(name)
  }
  return (localName === 'audio' || localName === 'video') && HYDRATE_MEDIA_PROPS.test(name)
}

export function patchHostProp(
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
      if (!prevStyle && name === 'style' && (prev !== undefined || dom.hasAttribute('style'))) {
        dom.removeAttribute('style')
      }
      patchStyleObject(dom, prevStyle, value)
      return
    }
  }

  if (isSvg) {
    value = sanitizeUrlAttribute(localTag || dom.localName, attr, value)
  } else if (
    EXEC_URL_ATTR.has(attr) ||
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

export function toInlineStyleValue(name: string, value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (value == null || typeof value === 'boolean') return undefined
  if (Array.isArray(value)) return value.join(', ')
  return normalizeCssValue(name, value)
}

export function setInlineStyle(style: CSSStyleDeclaration, name: string, value: string): void {
  if (name.includes('-')) {
    if (value) style.setProperty(name, value)
    else style.removeProperty(name)
  } else {
    if (BLOCKED_STYLE_PROPS.has(name) || name in Object.prototype) return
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

export function patchStyleObject(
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

export function hasFocusedDescendant(parent: ParentNode): boolean {
  let focused = getDeepActiveElement(parent.getRootNode())
  return focused !== null && focused !== parent.ownerDocument?.body && parent.contains(focused)
}

export function hasServerContent(container: HTMLElement): boolean {
  if (container.localName !== 'template' && container.firstElementChild) return true
  return container.innerHTML.trim() !== ''
}

export function detectHydrateEdit(el: Element, lowerTag: string): 'value' | 'checked' | undefined {
  if (
    lowerTag === 'input' &&
    el instanceof HTMLInputElement &&
    (el.type === 'checkbox' || el.type === 'radio')
  ) {
    return el.checked !== el.defaultChecked ? 'checked' : undefined
  }
  if (
    (lowerTag === 'input' || lowerTag === 'textarea') &&
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) &&
    el.value !== el.defaultValue
  ) {
    let pristine = el.cloneNode() as HTMLInputElement | HTMLTextAreaElement
    pristine.value = el.defaultValue
    if (pristine.value !== el.value) return 'value'
  }
  return undefined
}

export function enqueueHydrateEditReplay(el: Element, scheduler: Scheduler): void {
  scheduler.enqueueTasks([
    () => {
      if (!el.isConnected || (el instanceof HTMLInputElement && el.type === 'radio' && !el.checked))
        return
      el.dispatchEvent(new Event('input', { bubbles: true }))
      if (
        el.ownerDocument.activeElement !== el ||
        (el instanceof HTMLInputElement && /^(?:checkbox|radio|range|color|file)$/.test(el.type))
      ) {
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
    },
  ])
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
