import type { FrameHandle, FrameResolution, ReloadOrigin } from './component.ts'
import type { EntryComponent } from './client-entries.ts'
import { invariant, jsx, type ElementFunction, type RemixElement, type RemixNode } from './vnode.ts'
import type { FrameInstance, ProcessClientEntryPreloads } from './frame.ts'
import type { StyleManager } from '../style/stylesheet.ts'
import { getNonceManager, type NonceManager, type ResourceNonces } from './nonce.ts'
import type { Scheduler, VirtualRoot, VNodeParent } from './vdom.ts'

// Unlike `from`, this marker must not propagate to nested frame loads.
export const navigationRequest = Symbol('navigationRequest')

/**
 * Loads a named client-entry export for hydration.
 *
 * Module specifiers from trusted document metadata are passed through unchanged. The loader
 * controls resolution, including import maps, CDN URLs, and development server URLs.
 *
 * @param moduleUrl Module specifier for the client entry, as serialized by the server.
 * @param exportName Named export to read from the loaded module.
 * @returns The exported component function, or a promise for it.
 *
 * @example
 * ```ts
 * run({
 *   async loadModule(moduleUrl, exportName) {
 *     let mod = await import(moduleUrl)
 *     return mod[exportName]
 *   },
 * })
 * ```
 */
export type LoadModule = (moduleUrl: string, exportName: string) => Promise<Function> | Function

/**
 * Resolves content for a browser-loaded frame.
 *
 * Only return trusted application content. Remix does not sanitize HTML strings, streams, or
 * response bodies before parsing and reconciling them into the current document. Frame HTML can
 * select client-entry modules and contribute import maps, styles, and nested frames.
 *
 * @param src Frame source or destination URL for a top-frame navigation.
 * @param options Information about the active frame load or form submission.
 * @returns Frame content or a response whose body should be rendered into the frame.
 */
export type ResolveFrame = (
  src: string,
  options?: ResolveFrameOptions,
) => Promise<FrameResolution> | FrameResolution

/**
 * Information available while resolving browser-loaded frame content.
 */
export interface ResolveFrameOptions {
  /**
   * Effective history behavior of the navigation that caused this load.
   * Inherited by client frames within its response; absent for independent loads and reloads.
   */
  navigationType?: NavigationType
  /**
   * Original history entry being left, inherited by client frames within the response.
   * Absent for independent loads and reloads. Redirects preserve the original entry.
   */
  from?: NavigationHistoryEntry
  /** Frame name, absent for both the top-level document and unnamed `<Frame>` loads. */
  target?: string
  /** Form values submitted to the frame source for a POST reload or navigation. */
  formData?: FormData
  /** HTTP method selected by the reload options or the form and its submitter. */
  method?: string
  /** Body encoding selected by the reload options or the form and its submitter. */
  encType?: string
  /** Cancels the active frame request. Custom resolvers should forward this to `fetch()`. */
  signal?: AbortSignal
}

type PendingClientEntries = Map<
  Comment,
  [Comment, RemixElement | undefined, ResourceNonces?, string?]
>

export type FrameNavigationOptions = Omit<ResolveFrameOptions, 'target'> & {
  /**
   * Marks a navigation's frame request. The frame replaces `true` with the reload's abort signal
   * before calling `resolveFrame`, which `defaultResolveFrame` uses for the navigation referrer and
   * the failed-GET document load.
   */
  [navigationRequest]?: true | AbortSignal
  /** The initiating anchor, area, or owning form. */
  element?: HTMLAnchorElement | HTMLAreaElement | SVGAElement | HTMLFormElement
  /** The actual submitter captured by the native submit event. */
  submitter?: HTMLElement | null
  /** The owning form for a submission, even when its submitter has been detached. */
  form?: HTMLFormElement
}

export type FrameReloadResult = {
  signal: AbortSignal
  redirectedTo?: string
}

export type FrameReloadTransition = {
  signal: AbortSignal
  committed: Promise<void>
  finished: Promise<FrameReloadResult>
}

export type ReconciliationTracker = {
  waitFor: (task: Promise<void>) => void
  finish: () => Promise<void>
}

export interface FrameFallbackRoot {
  render(element: RemixNode): void
  dispose(): void
}

export type FrameMountState = {
  instance: FrameInstance
  // Only client-inserted frames own a fallback root, until replacement content starts rendering.
  fallbackRoot?: FrameFallbackRoot
}

export class FrameRegistry {
  entries: PendingClientEntries = new Map()
  modules = new Map<string, ElementFunction | Promise<ElementFunction | undefined>>()
  serializedEntries = new Map<string, { entry: EntryComponent; identity: ClientEntryIdentity }>()
  instances = new WeakMap<Comment, FrameInstance>()

  #framesByName = new Map<string, FrameHandle[]>()
  #onNameChange: ((name: string) => void) | undefined

  constructor(onNameChange?: (name: string) => void) {
    this.#onNameChange = onNameChange
  }

  register(name: string, frame: FrameHandle): void {
    let frames = this.#framesByName.get(name)
    if (frames) {
      frames.push(frame)
    } else {
      this.#framesByName.set(name, [frame])
      this.#onNameChange?.(name)
    }
  }

  get(name: string): FrameHandle | undefined {
    return this.#framesByName.get(name)?.at(-1)
  }

  unregister(name: string, frame: FrameHandle): void {
    let frames = this.#framesByName.get(name)
    if (!frames) return

    let index = frames.lastIndexOf(frame)
    if (index === -1) return
    frames.splice(index, 1)

    if (frames.length === 0) {
      this.#framesByName.delete(name)
      this.#onNameChange?.(name)
    }
  }
}

const FRAME_RUNTIME = Symbol('FrameRuntime')

export type SharedFrameRuntime = {
  errorTarget: EventTarget
  loadModule: LoadModule
  resolveFrame: ResolveFrame
  scheduler: Scheduler
  styleManager: StyleManager
  registry: FrameRegistry
  processClientEntryPreloads?: ProcessClientEntryPreloads
}

export type ClientEntryBoundaryRuntime = {
  getEnd(marker: Comment, type: ElementFunction): Comment | undefined
  render(marker: Comment, end: Comment, element: RemixElement, parent: VNodeParent): void
  dispose(marker: Comment): boolean
}

export type FrameRuntime = SharedFrameRuntime & {
  [FRAME_RUNTIME]: true
  getContext?: (type: ElementFunction) => unknown
  topFrame?: FrameHandle
  readonly nonceManager: NonceManager
  clientEntries: ClientEntryBoundaryRuntime
  serverFrameReload:
    | {
        signal: AbortSignal
        origin?: ReloadOrigin
        navigationType?: NavigationType
        from?: NavigationHistoryEntry
        reconciliationTracker?: ReconciliationTracker
        blockingFrameTracker?: ReconciliationTracker
      }
    | undefined
  reloadForNavigation?: (options?: FrameNavigationOptions) => FrameReloadTransition
}

export function getSharedFrameRuntime(source: SharedFrameRuntime): SharedFrameRuntime {
  return {
    errorTarget: source.errorTarget,
    loadModule: source.loadModule,
    resolveFrame: source.resolveFrame,
    scheduler: source.scheduler,
    styleManager: source.styleManager,
    registry: source.registry,
    processClientEntryPreloads: source.processClientEntryPreloads,
  }
}

export function isFrameRuntime(value: unknown): value is FrameRuntime {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Reflect.get(value, FRAME_RUNTIME) === true
  )
}

export function getFrameRuntime(frame: FrameHandle): FrameRuntime | undefined {
  let runtime = frame.$runtime
  return isFrameRuntime(runtime) ? runtime : undefined
}

export function createFrameRuntime(
  init: SharedFrameRuntime & Pick<FrameRuntime, 'topFrame' | 'getContext' | 'reloadForNavigation'>,
): FrameRuntime {
  return {
    [FRAME_RUNTIME]: true,
    topFrame: init.topFrame,
    getContext: init.getContext,
    ...getSharedFrameRuntime(init),
    get nonceManager() {
      return getNonceManager()
    },
    clientEntries: {
      getEnd(marker: Comment, type: ElementFunction) {
        let pending = init.registry.entries.get(marker)
        let owner = pending ? undefined : getClientEntryBoundaryOwner(marker)
        let end = pending?.[0] ?? owner?.end
        if (!end) return undefined
        if (isSerializedClientEntry(type)) {
          let expectedKey = pending ? pending[3] : getClientEntryKey(owner!.identity)
          if (expectedKey !== undefined && type.$entryId !== expectedKey) return undefined
        }
        return end
      },
      render(marker: Comment, end: Comment, element: RemixElement, parent: VNodeParent) {
        let owner = getClientEntryBoundaryOwner(marker)
        if (owner) {
          getNonceManager().inheritRootResourceNonces(owner.root, parent)
          let nextElement = element
          if (
            isSerializedClientEntry(element.type) &&
            element.type.$entryId === getClientEntryKey(owner.identity)
          ) {
            let loaded = init.registry.modules.get(element.type.$entryId)
            if (typeof loaded === 'function') {
              nextElement = jsx(loaded, element.props, element.key)
            }
          }
          owner.root.render(nextElement)
          return
        }
        let pending = init.registry.entries.get(marker)
        invariant(pending?.[0] === end, 'Expected pending client entry boundary')
        init.registry.entries.set(marker, [
          end,
          element,
          getNonceManager().getResourceNonces(parent),
          pending[3],
        ])
      },
      dispose(marker: Comment) {
        init.registry.entries.delete(marker)
        return disposeClientEntryBoundary(marker)
      },
    },
    serverFrameReload: undefined,
    reloadForNavigation: init.reloadForNavigation,
  }
}

export type ClientEntryIdentity = {
  moduleUrl: string
  exportName: string
}

const HMR_TIMESTAMP_QUERY_SEGMENT_PATTERN = /^t=\d{13}$/

export function getClientEntryKey(identity: ClientEntryIdentity): string {
  return JSON.stringify([getClientEntryComparisonUrl(identity.moduleUrl), identity.exportName])
}

function getClientEntryComparisonUrl(moduleUrl: string): string {
  return moduleUrl.replace(/^([^?#]*)\?([^#]*)/, (prefix: string, path: string, query: string) => {
    let segments = query.split('&')
    let kept = segments.filter((segment) => !HMR_TIMESTAMP_QUERY_SEGMENT_PATTERN.test(segment))
    if (kept.length !== segments.length - 1) return prefix
    return kept.length ? path + '?' + kept.join('&') : path
  })
}

type ClientEntryRoot = Pick<VirtualRoot, 'dispose' | 'render'>

export type ClientEntryBoundaryOwner = {
  end: Comment
  identity: ClientEntryIdentity
  root: ClientEntryRoot
}

const CLIENT_ENTRY_BOUNDARY_OWNER = Symbol('ClientEntryBoundaryOwner')
const SERIALIZED_CLIENT_ENTRY = Symbol('SerializedClientEntry')

export function markSerializedClientEntry(component: EntryComponent): EntryComponent {
  Object.defineProperty(component, SERIALIZED_CLIENT_ENTRY, { value: true })
  return component
}

export function isSerializedClientEntry(component: unknown): component is EntryComponent {
  return typeof component === 'function' && Reflect.get(component, SERIALIZED_CLIENT_ENTRY) === true
}

type ClientEntryBoundaryMarker = Comment & {
  [CLIENT_ENTRY_BOUNDARY_OWNER]?: ClientEntryBoundaryOwner
  $rmx?: ClientEntryRoot
}

export function getClientEntryBoundaryOwner(marker: Comment): ClientEntryBoundaryOwner | undefined {
  return (marker as ClientEntryBoundaryMarker)[CLIENT_ENTRY_BOUNDARY_OWNER]
}

export function setClientEntryBoundaryOwner(
  marker: Comment,
  end: Comment,
  identity: ClientEntryIdentity,
  root: ClientEntryRoot,
): ClientEntryBoundaryOwner {
  let owner = { end, identity, root }
  Object.defineProperties(marker, {
    [CLIENT_ENTRY_BOUNDARY_OWNER]: {
      configurable: true,
      value: owner,
    },
    $rmx: {
      configurable: true,
      value: root,
    },
  })
  return owner
}

export function disposeClientEntryBoundary(marker: Comment): boolean {
  let boundaryMarker = marker as ClientEntryBoundaryMarker
  let owner = boundaryMarker[CLIENT_ENTRY_BOUNDARY_OWNER]
  if (!owner) return false

  delete boundaryMarker[CLIENT_ENTRY_BOUNDARY_OWNER]
  delete boundaryMarker.$rmx
  owner.root.dispose()
  return true
}

export const pendingPrefetchLinks = new WeakSet<Node>()

type SPAResponseData = {
  node: RemixNode
  redirectedTo?: string
}

export const spaResponses = new WeakMap<Response, SPAResponseData>()
