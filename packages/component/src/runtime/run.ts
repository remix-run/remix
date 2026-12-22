import { getNonceManager } from './nonce.ts'
import {
  createFrame,
  createFormNavigationResolver,
  getFrameCommitNavigation,
  isDocumentReload,
  keepsCurrentDocument,
  reloadCurrentDocument,
  reloadFrameForNavigation,
  setFrameCommitNavigation,
  type FormSubmission,
  type FrameCommitNavigation,
  encodeFormDataAsSearchParams,
  normalizeFormLineBreaks,
  setFrameCommit,
  type FrameCommit,
  type ProcessClientEntryPreloads,
} from './frame.ts'
import { createComponentErrorEvent, createScheduler } from './vdom.ts'
import { createStyleManager } from '../style/stylesheet.ts'
import type { ComponentErrorEvent, FrameHandle, Handle } from './component.ts'
import {
  FrameRegistry,
  navigationRequest,
  type LoadModule,
  type ResolveFrame,
  type ResolveFrameOptions,
} from './frame-runtime.ts'
import {
  getInterceptableNavigation,
  setAppFrames,
  getSameOriginUrl,
  hasNoReferrer,
  isObject,
  isRuntimeNavigation,
  normalizeResetBehavior,
  type NavigationEvent,
  type NavigationState,
} from './navigation.ts'
import { fetchFrame, isHtmlResponse, startPrefetching, type PrefetchFrame } from './prefetch.ts'
import { TypedEventTarget } from './vnode.ts'

/**
 * Options for starting the client runtime with {@link run}.
 */
export interface RunInit {
  /**
   * Loads the named browser module export for a hydrated `clientEntry()`.
   *
   * Implementations usually call dynamic `import(moduleUrl)` and return
   * `mod[exportName]`.
   */
  loadModule: LoadModule

  /**
   * Resolves browser-loaded frame content, including top-frame navigation and reloads.
   *
   * Defaults to {@link defaultResolveFrame}, which fetches HTML with the submitted form data,
   * method, encoding, and abort signal. All requests send `X-Remix-Frame: true`, plus
   * `X-Remix-Target` when named.
   * The default resolver only fetches from the document origin, including
   * redirects, but does not sanitize the returned HTML. Custom resolvers own their request,
   * redirect, and content trust policies. Preserve the Response's `Content-Security-Policy` and
   * `Content-Security-Policy-Report-Only` headers to translate matching resource nonces to the active
   * document nonce when the policy identifies a single shared nonce for script and style elements.
   * The report-only header is used only when the enforcing header is absent.
   */
  resolveFrame?: ResolveFrame

  /** Processes module preloads discovered in late client entry responses before activation. */
  processClientEntryPreloads?: ProcessClientEntryPreloads

  /**
   * Starts loading a page for `data-rmx-prefetch` links and `prefetch()` calls, replacing the
   * default HTML fetch and asset prefetch hints. Use it with `resolveFrame` to reuse uncacheable HTML,
   * for example to hold the response in memory until the next navigation to that URL and target.
   * Named-frame links pass their target and use `data-rmx-src` as the source when specified.
   * Automatic triggers pass their marked link in `options.element`.
   * `options.signal` cancels this caller; custom fetch queues and retries use the shared `init.signal`.
   * Delegate to `defaultPrefetch(src, options, { fetch, processFrame })` to retain Remix's parsing,
   * discovery, and native hints while customizing requests or handling discovered references.
   */
  prefetch?: PrefetchFrame
}

/**
 * Events emitted by the application runtime.
 */
export type AppRuntimeEventMap = {
  error: ComponentErrorEvent
}

/**
 * Client runtime returned by {@link run}.
 */
export type AppRuntime = TypedEventTarget<AppRuntimeEventMap> & {
  /** Access top-level and named frames in the application runtime. */
  frames: Handle['frames']
  /** Resolves after the current document finishes hydrating. */
  ready(): Promise<void>
  /** Flushes any queued component updates synchronously. */
  flush(): void
  /** Stops runtime listeners and disposes the top-level frame. */
  dispose(): void
}

/** Request and rendering overrides used by {@link defaultResolveFrame}. */
export interface DefaultResolveFrameOverrides {
  /**
   * Receives an absolute URL string without a fragment and prepared request settings, including
   * form encoding, frame headers, abort signal, referrer, and `same-origin` mode. Relative sources
   * resolve against `document.baseURI`. Can modify the request or return a cached response
   * (defaults to `globalThis.fetch`).
   */
  fetch?(url: string, init: RequestInit): Promise<Response>
  /** Wraps the frame's default commit when Remix renders the returned response. */
  commit?: FrameCommit
}

// Only the navigation's own failed GET can load the error document.
const serverErrorGetRequests = new WeakMap<Error, AbortSignal>()

/**
 * Fetches frame HTML with default request encoding and response validation.
 *
 * Rejects non-HTML `3xx`/`4xx` responses and all `5xx` responses, including those returned by a
 * custom fetch implementation. The optional commit callback runs when Remix renders the response.
 * Requests initiated by the navigation runtime use the page being left as their referrer.
 * Nested frame loads and independent calls retain the browser's default referrer.
 * Custom resolvers should pass `options` through (or spread it) to preserve navigation referrers.
 * When the request for a top-frame GET link, form, or `navigate()` call that pushes or replaces a
 * history entry receives a `5xx`, the runtime loads its URL as a document after the navigation's
 * error listeners run. Back, Forward, and reloads keep the current document. Rethrow the rejection
 * unchanged to keep this behavior.
 *
 * @param src Frame source to fetch.
 * @param options Frame target, navigation transition, form submission, and cancellation settings.
 * @param overrides Fetch implementation and callback wrapping the default frame commit.
 * @returns The unconsumed response for streaming into the frame. Return it directly to preserve
 * its commit callback; cloning or replacing it does not copy the callback.
 */
export async function defaultResolveFrame(
  src: string,
  options?: ResolveFrameOptions,
  overrides?: DefaultResolveFrameOverrides,
): Promise<Response> {
  let { method, formData } = options ?? {}
  let request: RequestInit = { body: undefined, method, signal: options?.signal }
  // A custom resolver can spread the options and replace the fetch signal with a composite signal.
  let navigationSignal =
    options && navigationRequest in options && options[navigationRequest] instanceof AbortSignal
      ? options[navigationRequest]
      : undefined
  // The Navigation API commits the destination before fetching. Keep the referrer of the page being left.
  if (navigationSignal && options?.from?.url) {
    request.referrer = options.from.url
  }
  if (formData && !['get', 'head'].includes((method ?? 'get').toLowerCase())) {
    let encType = options?.encType?.toLowerCase()
    if (encType === 'multipart/form-data') {
      request.body = formData
    } else if (encType === 'text/plain') {
      let body = ''
      for (let [name, value] of formData) {
        name = normalizeFormLineBreaks(name)
        value = normalizeFormLineBreaks(typeof value === 'string' ? value : value.name)
        body += `${name}=${value}\r\n`
      }
      request.body = new Blob([body], { type: encType })
      request.headers = { 'Content-Type': encType }
    } else {
      request.body = encodeFormDataAsSearchParams(formData)
      request.headers = { 'Content-Type': 'application/x-www-form-urlencoded' }
    }
  }
  let response = await fetchFrame(src, options?.target, request, overrides?.fetch)
  if (response.status >= 500 || (response.status >= 300 && !isHtmlResponse(response))) {
    let error = new Error(
      `Failed to resolve frame: ${response.status} ${response.statusText}`.trimEnd(),
    )
    let requestSignal = navigationSignal ?? options?.signal
    if (response.status >= 500 && requestSignal && (method ?? 'get').toLowerCase() === 'get') {
      serverErrorGetRequests.set(error, requestSignal)
    }
    throw error
  }

  if (overrides?.commit) setFrameCommit(response, overrides.commit)

  return response
}

/**
 * Starts the client-side Remix component runtime for the current document.
 *
 * @param init Runtime options for loading modules and customizing frame resolution.
 * @returns The running application runtime.
 */
export function run(init: RunInit): AppRuntime {
  getNonceManager()
  let styleManager = createStyleManager()
  let errorTarget = new TypedEventTarget<AppRuntimeEventMap>()
  let scheduler = createScheduler(document, errorTarget)

  let resolveFrame = init.resolveFrame ?? defaultResolveFrame
  let onFrameNameChange: ((name: string) => void) | undefined
  let registry = new FrameRegistry((name) => onFrameNameChange?.(name))

  let topFrame = createFrame(document, {
    src: document.location.href,
    errorTarget,
    loadModule: init.loadModule,
    resolveFrame,
    scheduler,
    styleManager,
    data: {},
    registry,
    processClientEntryPreloads: init.processClientEntryPreloads,
  })

  let appController = new AbortController()
  let { signal } = appController
  let frames: Handle['frames'] = {
    top: topFrame.handle,
    get(name) {
      return registry.get(name)
    },
  }
  let clearAppFrames = setAppFrames(frames)
  if (window.navigation) {
    window.navigation.addEventListener(
      'currententrychange',
      (event) => {
        if (event.navigationType === 'traverse') frames.top.src = window.location.href
      },
      { signal },
    )
  } else {
    window.addEventListener('popstate', () => (frames.top.src = window.location.href), {
      signal,
    })
  }
  startNavigationListener(signal, frames)
  onFrameNameChange = startPrefetching(signal, init.prefetch)
  let readyPromise = topFrame.ready().catch((error) => {
    errorTarget.dispatchEvent(createComponentErrorEvent(error))
    throw error
  })

  return Object.assign(errorTarget, {
    frames,
    ready: () => readyPromise,
    flush: () => topFrame.flush(),
    dispose: () => {
      appController.abort()
      topFrame.dispose()
      styleManager.dispose()
      clearAppFrames()
    },
  })
}

type NavigationEventInit = Omit<NavigationEvent, keyof Event>

type SourceElementNavigateEvent = NavigateEvent & {
  sourceElement?: Element | null
}

// The element whose navigation this is, and the owning form for a submission.
type NavigationSource = {
  element: HTMLAnchorElement | HTMLAreaElement | SVGAElement | HTMLFormElement
  form?: HTMLFormElement
  submitter?: HTMLElement | null
  submission?: FormSubmission
}

type RuntimeNavigation = {
  state: NavigationState
  source?: NavigationSource
  getSubmission?: () => Promise<FormSubmission>
  replaceHistory?: boolean
}

// Replacement navigations have no source element. Carry the original source and POST body
// through the Navigation API's in-memory info value.
class HistoryReplacement {
  source?: NavigationSource
  submission?: {
    state: NavigationState
    frame: FrameHandle
    getSubmission(): Promise<FormSubmission>
  }
}

interface FrameRedirectNavigationInfo {
  type: typeof frameRedirectNavigationInfoType
  resetScroll: NonNullable<NavigationInterceptOptions['scroll']>
  resetFocus: NonNullable<NavigationInterceptOptions['focusReset']>
}

interface FrameCommitNavigationState extends FrameCommitNavigation {
  controller: AbortController
  redirecting: boolean
  navigation: NavigationEventInit
  transition?: NavigationTransition | null
  redirectTransition?: NavigationTransition | null
  resolveSuccess: () => void
}

const frameRedirectNavigationInfoType = 'frame-redirect'
const frameRedirectCommitNavigations = new WeakMap<
  FrameRedirectNavigationInfo,
  FrameCommitNavigationState
>()
const frameRedirectEventSignals = new WeakMap<FrameRedirectNavigationInfo, AbortSignal>()

// Lets the navigation handler tell the WebKit workaround once it has reset scroll.
const webKitScrollResets = new WeakMap<NavigateEvent, () => void>()

const webKitScrollResetDuration = 500

// iOS Safari can restore the previous position, or the new page's bottom, for several frames after
// a navigation resets scroll. Undo those restorations until shortly after the navigation finishes,
// the user interacts with the page, or another navigation starts. App code that scrolls to one of
// those positions in that time is undone too.
function resyncWebKitScrollAfterNavigation(
  navigation: Navigation,
  event: NavigateEvent,
  resetScroll: boolean,
  transition: NavigationTransition,
): void {
  if (!isWebKitUserAgent(navigator.userAgent)) return
  if (!resetScroll || !resetsScrollToTop(event)) return

  let startY = window.scrollY
  let controller = new AbortController()
  let { signal } = controller
  let stop = () => controller.abort()
  for (let type of ['pointerdown', 'wheel', 'keydown']) {
    window.addEventListener(type, stop, { capture: true, passive: true, signal })
  }
  navigation.addEventListener('navigate', stop, { signal })

  // Safari clamps the previous position to the page's height when it restores it, and the page can
  // grow before the scroll event runs, so remember every bottom the new page has had.
  let restoredPositions = new Set([startY])
  function rememberBottom() {
    let maxY = document.documentElement.scrollHeight - window.innerHeight
    if (startY > maxY) restoredPositions.add(maxY)
  }
  function scrollTo(top: number) {
    window.scrollTo({ behavior: 'instant', left: 0, top })
  }
  function undoRestoration() {
    rememberBottom()
    let y = window.scrollY
    if (y === 0) return
    for (let position of restoredPositions) {
      if (Math.abs(y - position) < 1) {
        return scrollTo(0)
      }
    }
  }

  let resetApplied = false
  webKitScrollResets.set(event, () => {
    resetApplied = true
    rememberBottom()
  })
  // Scroll events run before the frame paints, so an undone restoration may never be drawn.
  window.addEventListener('scroll', () => resetApplied && undoRestoration(), {
    passive: true,
    signal,
  })

  void transition.finished.then(() => {
    if (!signal.aborted) {
      undoRestoration()
      setTimeout(stop, webKitScrollResetDuration)
    }

    // WebKit can reset its internal scroll position without synchronizing the visual viewport.
    // https://bugs.webkit.org/show_bug.cgi?id=309542
    function resyncScroll() {
      if (event.signal.aborted || window.scrollX !== 0 || window.scrollY !== 0) return
      scrollTo(1)
      requestAnimationFrame(() => {
        if (event.signal.aborted || window.scrollX !== 0 || window.scrollY !== 1) return
        scrollTo(0)
      })
    }

    // A commit hook may pause animation frames for a view-transition snapshot. Wait for frames
    // to resume before nudging, while keeping the repair for hooks that don't animate.
    if (getFrameCommitNavigation(event.signal)?.pendingCommits) {
      requestAnimationFrame(resyncScroll)
    } else {
      resyncScroll()
    }
  }, stop)
}

function dispatchNavigationEvent(init: NavigationEventInit, signal: AbortSignal): void {
  function dispatch(target: EventTarget, bubbles = true) {
    EventTarget.prototype.dispatchEvent.call(
      target,
      Object.assign(new Event('rmx:navigation', { bubbles, composed: true }), init),
    )
  }

  let element = init.element
  let target = element ? (init.submitter ?? element) : null
  if (!target || Node.prototype.getRootNode.call(target, { composed: true }) !== document) {
    dispatch(window)
  }
  if (!element || !target || signal.aborted) return

  // Form controls can shadow methods on their owning form.
  let bubbles = Node.prototype.contains.call(element, target)
  dispatch(target, bubbles)
  // External or detached submitters have no event path through their owning form.
  if (!bubbles && !signal.aborted) dispatch(element)
}

/**
 * Starts listening for Navigation API transitions and routes them through frame reloads.
 *
 * @param signal Abort signal used to remove the listener.
 * @param options Frames of the running app, and an optional reload override for tests.
 * @returns void
 */
export function startNavigationListener(
  signal: AbortSignal,
  options: Handle['frames'] & { reloadFrame?: typeof reloadFrameForNavigation },
) {
  let reloadFrame = options.reloadFrame ?? reloadFrameForNavigation
  let navigation = getInterceptableNavigation()
  if (!navigation) return
  let resolveFormNavigation = createFormNavigationResolver(signal)
  let releaseCurrent: (() => void) | undefined
  let needsFrameReload = false
  // A push or replace can commit before its handler runs. Keep its entry marked until its frame renders.
  let committingFrom: string | undefined
  let unrenderedEntries = new Set<string>()
  // The entry a failed top-frame navigation left showing the previous page. Reloading it loads the
  // document instead of retrying the frame.
  let failedEntry: string | undefined
  // Waits to load the server's document for a failed top-frame GET.
  let pendingErrorDocument: AbortController | undefined
  // Set while the runtime starts a navigation of its own that the listener must leave alone.
  let startingNavigation = false
  // The error document's load, until a later navigation stops it.
  let errorDocumentLoad: NavigateEvent | undefined
  let currentCommitNavigation: FrameCommitNavigationState | undefined
  let userAgent = navigator.userAgent
  let scrollPositions =
    isWebKitUserAgent(userAgent) || isFirefoxUserAgent(userAgent)
      ? new Map<string, { left: number; top: number }>()
      : undefined
  let settledEntryKey = scrollPositions ? navigation.currentEntry?.key : undefined
  // Input can be delivered after the navigation it preceded. Compare timestamps, not delivery order.
  let lastInputTime = 0
  if (scrollPositions) {
    for (let type of ['pointerdown', 'wheel', 'keydown', 'touchmove']) {
      window.addEventListener(
        type,
        (event) => {
          lastInputTime = Math.max(lastInputTime, event.timeStamp)
        },
        { capture: true, passive: true, signal },
      )
    }

    navigation.addEventListener(
      'currententrychange',
      (event) => {
        // Hash changes and URL-only updates keep the displayed content in the new entry.
        if (settledEntryKey !== undefined && settledEntryKey === event.from.key) {
          settledEntryKey = navigation.currentEntry?.key
        }
      },
      { signal },
    )
  }

  navigation.updateCurrentEntry({
    state: {
      target: undefined,
      src: window.location.href,
      resetScroll: 'after-transition',
      resetFocus: 'after-transition',
      $rmx: true,
    },
  })

  // Register once at startup so Remix settles event.finished before user navigatesuccess listeners
  // can start a follow-up navigation that aborts currentCommitNavigation.
  navigation.addEventListener(
    'navigatesuccess',
    () => {
      let operation = currentCommitNavigation
      if (!operation) return
      let transition = navigation.transition
      if (!operation.redirecting && transition && operation.transition === transition) {
        operation.resolveSuccess()
      } else if (
        operation.redirecting &&
        transition &&
        operation.redirectTransition === transition
      ) {
        operation.resolveSuccess()
      }
    },
    { signal },
  )

  navigation.addEventListener(
    'navigate',
    (event) => {
      if (startingNavigation || event.defaultPrevented || event.downloadRequest != null) {
        return
      }
      if (
        event.navigationType === 'traverse' &&
        event.destination.sameDocument &&
        errorDocumentLoad &&
        !errorDocumentLoad.signal.aborted
      ) {
        stopErrorDocumentAfterTraversal(navigation)
      }

      let from = navigation.currentEntry
      let currentKey = from?.key
      if (committingFrom !== undefined) {
        if (from && from.id !== committingFrom) {
          unrenderedEntries.add(from.id)
        }
        committingFrom = undefined
      }
      if (unrenderedEntries.size > 0) {
        let ids = new Set(navigation.entries().map((entry) => entry.id))
        for (let id of unrenderedEntries) {
          if (!ids.has(id)) unrenderedEntries.delete(id)
        }
      }
      if (scrollPositions) {
        if (currentKey !== undefined && currentKey === settledEntryKey) {
          scrollPositions.set(currentKey, { left: window.scrollX, top: window.scrollY })
          let keys = new Set(navigation.entries().map((entry) => entry.key))
          for (let key of scrollPositions.keys()) {
            if (!keys.has(key)) scrollPositions.delete(key)
          }
        } else if (currentKey !== undefined) {
          // A failed, interrupted, or superseded load cannot refresh this entry's snapshot. Forget
          // the old one so the next visit uses native restoration rather than stale coordinates.
          scrollPositions.delete(currentKey)
        }
      }

      let redirect = isFrameRedirectNavigationInfo(event.info) ? event.info : undefined
      let redirectCommit = redirect && frameRedirectCommitNavigations.get(redirect)
      if (redirectCommit !== currentCommitNavigation) redirectCommit = undefined
      if (currentCommitNavigation && currentCommitNavigation !== redirectCommit) {
        currentCommitNavigation.controller.abort(
          new DOMException('Frame navigation was superseded', 'AbortError'),
        )
      }
      if (
        isDocumentReload(event.info) ||
        (!redirect && event.hashChange && !needsFrameReload) ||
        !event.canIntercept ||
        !from ||
        (event.navigationType === 'reload' &&
          failedEntry !== undefined &&
          from.key === failedEntry) ||
        // Safari seems to incorrectly set canIntercept to true for sub-domain navigations, so
        // we do an origin check ourselves. The spec is clear that a different host should prevent
        // interception so this is likely a bug in Safari:
        // https://html.spec.whatwg.org/multipage/nav-history-apis.html#can-have-its-url-rewritten
        !isSameOriginUrl(event.destination.url)
      ) {
        return
      }

      if (redirect) {
        frameRedirectEventSignals.set(redirect, event.signal)
        if (redirectCommit) setFrameCommitNavigation(event.signal, redirectCommit)
        let redirectScroll: NavigationInterceptOptions['scroll'] =
          redirect.resetScroll !== 'manual' &&
          (event.hashChange || Boolean(new URL(event.destination.url).hash))
            ? 'after-transition'
            : 'manual'
        interceptNavigation(navigation, event, redirect.resetScroll !== 'manual', {
          async handler() {
            if (redirectCommit) redirectCommit.redirectTransition = navigation.transition
          },
          scroll: redirectScroll,
          focusReset: redirect.resetFocus,
        })
        return
      }

      let replacement = event.info instanceof HistoryReplacement ? event.info : undefined
      let replayedSubmission = replacement?.submission
      let runtimeNavigation: RuntimeNavigation | undefined =
        replayedSubmission ?? getRuntimeNavigation(navigation, event, resolveFormNavigation)
      if (!runtimeNavigation) return
      let { state } = runtimeNavigation
      let replaceHistory =
        runtimeNavigation.replaceHistory ||
        (event.navigationType === 'push' &&
          navigation.currentEntry != null &&
          unrenderedEntries.has(navigation.currentEntry.id))
      let isTraverse = event.navigationType === 'traverse'
      let scroll = isTraverse ? 'after-transition' : normalizeResetBehavior(state.resetScroll)
      let focusReset = isTraverse ? 'after-transition' : normalizeResetBehavior(state.resetFocus)
      if (!isSameOriginUrl(state.src)) {
        fallbackToDocumentNavigation(navigation, event)
        return
      }

      let topFrame = options.top
      let frame = replayedSubmission?.frame ?? (state.target ? options.get(state.target) : topFrame)
      if (!frame) {
        fallbackToDocumentNavigation(navigation, event)
        return
      }
      let source = replacement?.source ?? runtimeNavigation.source

      if (event.signal.aborted) return

      let shouldReplacePush = event.navigationType === 'push' && replaceHistory
      let usePrecommitReplace =
        shouldReplacePush &&
        !replayedSubmission &&
        typeof Reflect.get(window, 'NavigationPrecommitController') === 'function'
      if (shouldReplacePush && !replayedSubmission && !usePrecommitReplace && event.cancelable) {
        // Earlier engines replay the navigation with the original form or link information before
        // taking ownership of the current navigation state.
        event.preventDefault()
        let info = new HistoryReplacement()
        info.source = source
        if (runtimeNavigation.getSubmission) {
          info.submission = { state, frame, getSubmission: runtimeNavigation.getSubmission }
        }
        void navigation
          .navigate(event.destination.url, { history: 'replace', state, info })
          ?.committed?.catch(() => {})
        return
      }

      let willReplaceHistory = event.navigationType === 'replace' || usePrecommitReplace
      // If this navigation fails, its entry still won't match the page on screen after the URL goes
      // back, when the navigation added the entry or left one that never rendered either.
      let leavesUnrenderedEntry =
        (event.navigationType === 'push' && !willReplaceHistory) ||
        (from != null && unrenderedEntries.has(from.id))
      let reloadSignal: AbortSignal | undefined
      let started = false
      let commitsEntry = event.navigationType === 'push' || event.navigationType === 'replace'

      function isCurrent(): boolean {
        return releaseCurrent === release && !event.signal.aborted && !reloadSignal?.aborted
      }
      function release(): void {
        if (releaseCurrent !== release) return
        releaseCurrent = undefined
        event.signal.removeEventListener('abort', release)
      }

      let savedPosition = isTraverse ? scrollPositions?.get(event.destination.key) : undefined

      // WebKit runs a traversal's handlers before moving its history to the destination entry, which
      // it does later in the task that fires `navigate`. Scrolling before then restores the position
      // of the entry being left.
      let traversalApplied = isTraverse ? afterCurrentTask() : undefined
      let commitNavigation: FrameCommitNavigationState | undefined
      let completion = Promise.withResolvers<AbortSignal>()
      let resolveSuccess = () => completion.resolve(new AbortController().signal)

      let handler = async () => {
        try {
          if (started || !isCurrent()) return
          started = true
          if (commitsEntry) {
            if (navigation.currentEntry) unrenderedEntries.add(navigation.currentEntry.id)
            committingFrom = undefined
          }
          if (!commitNavigation || commitNavigation.signal.aborted) return
          let operation = commitNavigation
          let transition = navigation.transition
          operation.transition = transition
          if (transition) {
            void transition.finished.then(
              () => {
                if (!operation.redirecting) resolveSuccess()
              },
              (error) => {
                if (!operation.redirecting) completion.reject(error)
              },
            )
          }

          let submission = await runtimeNavigation.getSubmission?.()
          if (operation.signal.aborted || !isCurrent()) return

          if (event.navigationType !== 'traverse') {
            // Updating state dispatches currententrychange, whose listeners can navigate again.
            navigation.updateCurrentEntry({ state })
            if (!isCurrent()) return
          }

          topFrame.src = event.destination.url
          if (!isCurrent()) return
          if (frame !== topFrame) {
            frame.src = state.src
            if (!isCurrent()) return
          }
          let reload = reloadFrame(frame, {
            ...submission,
            element: source?.element,
            submitter: source?.submitter,
            form: source?.form,
            signal: event.signal,
            navigationType: operation.navigation.navigationType,
            from: operation.navigation.from,
          })
          let cancelReload = () => operation.controller.abort(reload.signal.reason)
          if (reload.signal.aborted) cancelReload()
          else reload.signal.addEventListener('abort', cancelReload, { once: true })
          let disconnectReload = () => reload.signal.removeEventListener('abort', cancelReload)
          void reload.finished.then(disconnectReload, disconnectReload)
          reloadSignal = reload.signal
          await reload.committed
          if (!isCurrent()) return
          if (navigation.currentEntry) unrenderedEntries.delete(navigation.currentEntry.id)
          if (frame === topFrame) failedEntry = undefined
          if (scroll !== 'manual') {
            await traversalApplied
            if (!isCurrent()) return
            // WebKit restores a traversal's position against the layout from before the commit, so
            // it clamps the position to the old page's height. Reading the height lays out the new
            // content first.
            document.documentElement.scrollHeight
            if (!isCurrent()) return
            event.scroll()
            if (!isCurrent()) return
            // WebKit can overwrite the destination's native position during a slow traversal.
            // Its source documents a scroll-save timer racing with loading and clobbering history:
            // https://github.com/WebKit/WebKit/blob/aa9b09cf670187495dc2426b0c06e5f3c86e52d7/Source/WebKit/WebProcess/WebPage/WebPage.cpp#L8883-L8884
            // Firefox can clamp it to the outgoing document's height before this commit.
            if (
              savedPosition &&
              lastInputTime < event.timeStamp &&
              window.history.scrollRestoration === 'auto'
            ) {
              window.scrollTo({ ...savedPosition, behavior: 'instant' })
              if (!isCurrent()) return
            }
            webKitScrollResets.get(event)?.()
          }

          let { redirectedTo } = await reload.finished
          if (!isCurrent()) return
          needsFrameReload = false
          // Do not adopt independent retries or takeovers, or content whose stream is unfinished.
          // Completing a later navigation makes this entry eligible for snapshots again.
          if (scrollPositions) settledEntryKey = navigation.currentEntry?.key

          if (redirectedTo && frame === topFrame) {
            frame.src = redirectedTo
            if (!isCurrent()) return
            commitNavigation.redirecting = true
            let info: FrameRedirectNavigationInfo = {
              type: frameRedirectNavigationInfoType,
              resetScroll: scroll,
              resetFocus: focusReset,
            }
            frameRedirectCommitNavigations.set(info, commitNavigation)
            // Start the successor navigation without awaiting it: this handler must settle before
            // the replacement navigation can finish.
            let redirected = navigation.navigate(redirectedTo, {
              history: 'replace',
              state: { ...state, src: redirectedTo },
              info,
            })
            void redirected?.committed?.catch(() => {})
            if (redirected?.finished) {
              let redirectSignal = frameRedirectEventSignals.get(info)
              void redirected.finished.then(resolveSuccess, (error) => {
                if (!redirectSignal || operation.signal.aborted || isAbortError(error)) {
                  operation.controller.abort(error)
                } else {
                  completion.reject(error)
                }
              })
            } else {
              resolveSuccess()
            }
          } else if (!transition) {
            resolveSuccess()
          }
        } catch (error) {
          if (commitNavigation) completion.reject(error)
          let leavesFailedEntry =
            frame === topFrame &&
            (event.navigationType === 'push' || event.navigationType === 'replace') &&
            isCurrent()
          if (leavesFailedEntry) failedEntry = navigation.currentEntry?.key
          if (
            leavesFailedEntry &&
            commitNavigation?.navigation.method === 'get' &&
            reloadSignal &&
            error instanceof Error &&
            serverErrorGetRequests.get(error) === reloadSignal &&
            !keepsCurrentDocument(error)
          ) {
            loadErrorDocument(
              navigation,
              event.destination.url,
              commitNavigation.navigation.from?.url,
              leavesUnrenderedEntry,
            )
          }
          throw error
        } finally {
          release()
        }
      }

      let interceptOptions: NavigationInterceptOptions = { handler, scroll, focusReset }

      if (usePrecommitReplace) {
        // Modern browsers can replace the in-flight entry before committing it.
        interceptOptions.precommitHandler = (controller) => {
          controller.redirect(event.destination.url, { history: 'replace' })
        }
      }
      // This navigation replaces any failed page still waiting for its error document.
      pendingErrorDocument?.abort()
      interceptNavigation(navigation, event, scroll !== 'manual', interceptOptions)
      if (event.signal.aborted || signal.aborted) return

      releaseCurrent?.()
      if (commitsEntry) committingFrom = navigation.currentEntry?.id
      needsFrameReload = true
      releaseCurrent = release
      event.signal.addEventListener('abort', release, { once: true })
      // The URL advances before the content. An interrupted or failed load must not save the
      // outgoing viewport as the pending destination's position.
      if (scrollPositions) settledEntryKey = undefined

      let controller = new AbortController()
      // A completed navigation stays successful when another navigation later aborts its controller.
      let cancel = () => completion.resolve(controller.signal)
      controller.signal.addEventListener('abort', cancel, { once: true })
      let finished = completion.promise
      let finishedVoid = finished.then(() => {})
      void finishedVoid.catch(() => {})
      void finished.then(disconnect, disconnect)
      function disconnect() {
        controller.signal.removeEventListener('abort', cancel)
      }
      let submission = source?.submission
      let method = submission?.method.toLowerCase() ?? 'get'
      let operation: FrameCommitNavigationState = {
        controller,
        signal: controller.signal,
        finished: finishedVoid,
        redirecting: false,
        pendingCommits: 0,
        resolveSuccess,
        navigation: {
          frameSrc: frame === topFrame ? event.destination.url : state.src,
          to: event.destination.url,
          navigationType: willReplaceHistory ? 'replace' : event.navigationType,
          from,
          frameTarget: frame === topFrame ? undefined : state.target,
          element: source?.element ?? null,
          method,
          ...(source?.submitter ? { submitter: source.submitter } : {}),
          ...(submission && method === 'post'
            ? { encType: submission.encType, formData: submission.formData }
            : {}),
          finished,
        },
      }
      commitNavigation = operation
      currentCommitNavigation = operation
      setFrameCommitNavigation(event.signal, operation)
      signal.addEventListener('abort', () => controller.abort(signal.reason), {
        once: true,
        signal: controller.signal,
      })
      event.signal.addEventListener(
        'abort',
        () => {
          if (!operation.redirecting) controller.abort(event.signal.reason)
        },
        { once: true, signal: controller.signal },
      )
      dispatchNavigationEvent(operation.navigation, operation.signal)
    },
    { signal },
  )

  // A failed top-frame GET has already committed its URL over the previous page. Once the failure
  // has been reported, load the server's response for that URL as a document, unless the URL has
  // changed or the app has started another navigation. Browsers don't report a navigation that
  // ends without a new page, such as a 204 response, so starting one still takes over.
  function loadErrorDocument(
    navigation: Navigation,
    url: string,
    fromUrl: string | null | undefined,
    restoredEntryUnrendered: boolean,
  ): void {
    pendingErrorDocument?.abort()
    let controller = new AbortController()
    pendingErrorDocument = controller
    let waiting = AbortSignal.any([signal, controller.signal])

    function load() {
      if (waiting.aborted) return
      controller.abort()
      // A fetch override can report a 5xx while offline, when the document can't load either.
      if (location.href !== url || navigator.onLine === false) return

      if (fromUrl && fromUrl !== url) {
        // Leave the failed URL first, so the request's referrer is the page being left, the new
        // document starts at the top or its fragment, and an interrupted load leaves the previous
        // page under its own URL.
        let failedId = navigation.currentEntry?.id
        let state = navigation.currentEntry?.getState()
        startingNavigation = true
        try {
          history.replaceState(history.state, '', fromUrl)
        } catch {
          // Browsers limit how often a page can update history. Load the document anyway.
        } finally {
          startingNavigation = false
        }
        // Replacing the URL gives the entry a new id. Move the unrendered mark to it when the entry
        // still won't match the page on screen, so a navigation that interrupts the load replaces it.
        let restoredId = navigation.currentEntry?.id
        if (
          failedId &&
          restoredId &&
          restoredId !== failedId &&
          unrenderedEntries.delete(failedId) &&
          restoredEntryUnrendered
        ) {
          unrenderedEntries.add(restoredId)
        }
        if (location.href === fromUrl) {
          // The History API clears the entry's navigation state. Traversals back to it need the
          // state to render the previous page.
          if (state !== undefined) {
            navigation.updateCurrentEntry({
              state: isRuntimeNavigation(state)
                ? { ...state, target: undefined, src: fromUrl }
                : state,
            })
          }
          options.top.src = fromUrl
          failedEntry = undefined
        }
      }

      // Navigating to the current URL with a fragment only scrolls, so load the document without it.
      let documentUrl = url
      let fragment = url.indexOf('#')
      if (fragment !== -1 && url.slice(0, fragment) === location.href.split('#')[0]) {
        documentUrl = url.slice(0, fragment)
      }

      let documentLoad: NavigateEvent | undefined
      let captureLoad = (next: NavigateEvent) => (documentLoad = next)
      navigation.addEventListener('navigate', captureLoad)
      startingNavigation = true
      try {
        // Replacing the entry gives the document its own history state. Reloading would share the
        // state of the entries that this document created, so Back would keep the error document.
        // WebKit can crash when an intercepted navigation follows a pending cross-document
        // `navigation.navigate()`, but not a pending `location.replace()`.
        location.replace(documentUrl)
      } finally {
        startingNavigation = false
        navigation.removeEventListener('navigate', captureLoad)
      }
      // Browsers can still commit the document after a later navigation or traversal replaces it.
      // Stop the load as that navigation starts, before it begins loading.
      if (documentLoad && !documentLoad.defaultPrevented) {
        errorDocumentLoad = documentLoad
        documentLoad.signal.addEventListener(
          'abort',
          () => {
            errorDocumentLoad = undefined
            window.stop()
          },
          { once: true },
        )
      }
    }

    navigation.addEventListener(
      'navigate',
      (next) => {
        if (next.downloadRequest != null) return
        // Canceled navigations and history updates leave the failed page in place, and the URL
        // check covers updates to another URL. Navigations Remix intercepts stop the wait directly.
        queueMicrotask(() => {
          if (!next.defaultPrevented && !next.destination.sameDocument) controller.abort()
        })
      },
      { signal: waiting },
    )
    // Navigation error listeners run before the next task.
    void afterCurrentTask().then(load)
  }

  // WebKit keeps loading the error document through a same-document traversal, then replaces the
  // page the traversal reached. Stopping the load before the traversal commits would cancel the
  // traversal too, so stop it after the commit and render the reached entry again.
  function stopErrorDocumentAfterTraversal(navigation: Navigation): void {
    navigation.addEventListener(
      'currententrychange',
      () => {
        if (!errorDocumentLoad || errorDocumentLoad.signal.aborted) return
        errorDocumentLoad = undefined
        window.stop()
        void navigation.reload().finished?.catch(() => {})
      },
      { once: true, signal },
    )
  }
}

function afterCurrentTask(): Promise<void> {
  let { port1, port2 } = new MessageChannel()
  return new Promise((resolve) => {
    port1.onmessage = () => {
      port1.close()
      resolve()
    }
    port2.postMessage(null)
  })
}

function isFrameRedirectNavigationInfo(value: unknown): value is FrameRedirectNavigationInfo {
  return (
    isObject(value) &&
    value.type === frameRedirectNavigationInfoType &&
    isResetBehavior(value.resetScroll) &&
    isResetBehavior(value.resetFocus)
  )
}

function isResetBehavior(value: unknown): boolean {
  return value === 'after-transition' || value === 'manual'
}

function isSameOriginUrl(src: string): boolean {
  return getSameOriginUrl(src) != null
}

function fallbackToDocumentNavigation(navigation: Navigation, event: NavigateEvent): void {
  if (event.navigationType !== 'traverse') return

  interceptNavigation(navigation, event, false, {
    scroll: 'manual',
    handler() {
      if (!event.signal.aborted) reloadCurrentDocument(document)
    },
  })
}

function interceptNavigation(
  navigation: Navigation,
  event: NavigateEvent,
  resetScroll: boolean,
  options: NavigationInterceptOptions,
): void {
  let scrollStyleWorkarounds = installNavigationScrollStyleWorkarounds(event, resetScroll)

  let transitionBound = false
  function bindTransition() {
    if (transitionBound) return
    if (event.signal.aborted) return scrollStyleWorkarounds?.remove()

    // The Navigation API creates the transition before running interception handlers.
    let transition = navigation.transition
    if (!transition) return scrollStyleWorkarounds?.remove()
    transitionBound = true

    resyncWebKitScrollAfterNavigation(navigation, event, resetScroll, transition)
    if (scrollStyleWorkarounds) scheduleNavigationScrollCleanup(transition, scrollStyleWorkarounds)
  }

  let interceptOptions: NavigationInterceptOptions = {
    ...options,
    async handler() {
      bindTransition()
      try {
        await options.handler?.()
      } catch (error) {
        if (options.focusReset !== 'manual') keepFocusAfterFailure(navigation, event)
        throw error
      }
    },
  }
  let precommitHandler = options.precommitHandler
  if (precommitHandler) {
    interceptOptions.precommitHandler = function precommit(controller) {
      bindTransition()
      return precommitHandler(controller)
    }
  }

  try {
    event.intercept(interceptOptions)
  } catch (error) {
    scrollStyleWorkarounds?.remove()
    throw error
  }
}

// The Navigation API resets focus once a navigation settles, even when its handler fails and the
// page stays as it was, which would take the visitor away from a form whose save failed. The reset
// runs before the signal aborts. Restore focus then, before `navigateerror` listeners run, unless
// an earlier abort listener has already moved focus or started another navigation. A navigation
// that was already replaced leaves focus to its successor.
function keepFocusAfterFailure(navigation: Navigation, event: NavigateEvent): void {
  let focused = document.activeElement
  if (event.signal.aborted || focused === document.body) return
  if (!(focused instanceof HTMLElement || focused instanceof SVGElement)) return

  let controller = new AbortController()
  let { signal } = controller
  function stop() {
    controller.abort()
  }
  function onFocusChange() {
    // The browser's reset happens before abort; focus changes during abort belong to app code.
    if (event.signal.aborted) stop()
  }
  document.addEventListener('focus', onFocusChange, { capture: true, signal })
  document.addEventListener('blur', onFocusChange, { capture: true, signal })
  navigation.addEventListener('navigate', stop, { signal })
  event.signal.addEventListener(
    'abort',
    () => {
      stop()
      if (focused.isConnected && document.activeElement !== focused) {
        focused.focus({ preventScroll: true })
      }
    },
    { once: true, signal },
  )
}

const disableScrollAnchoringCssText = 'html, body { overflow-anchor: none !important; }'

function getNavigationScrollStyles(event: NavigateEvent, resetScroll: boolean): string | undefined {
  if (!resetScroll) return

  if (event.navigationType === 'traverse') {
    // Full-document reconciliation can temporarily shrink the page or trigger scroll anchoring
    // before the Navigation API performs its deferred restoration. Preserve the starting scroll
    // range and position until the navigation finishes so native restoration remains authoritative.
    // Root scroll height includes page-level effects such as body padding.
    //
    // Re-enabling scroll anchoring while the page shrinks back to its own height lets Chromium
    // move the restored scroll position, so anchoring stays disabled until after the next paint.

    // We think this is a bug in Chromium where they are incorrectly classifying a
    // DOM-modification-driven scroll change as a user scroll action, causing it to skip restoration
    // after the transition. The intended user-scroll behavior is tested here:
    // https://github.com/web-platform-tests/wpt/blob/master/navigation-api/scroll-behavior/after-transition-skips-restore-when-scrolled.html
    let { scrollHeight, clientHeight } = document.documentElement
    return (
      `html { min-height: ${scrollHeight + clientHeight}px !important; overflow-anchor: none !important; }` +
      'body { overflow-anchor: none !important; }'
    )
  }

  if (!resetsScrollToTop(event) || !isChromiumUserAgent(navigator.userAgent)) return

  // Chromium can treat reconciliation-driven scroll anchoring as user scrolling and preserve an
  // offset after NavigateEvent.scroll() resets the destination. Suppress anchoring before
  // interception and keep it disabled through the first post-navigation paint.
  return disableScrollAnchoringCssText
}

function resetsScrollToTop(event: NavigateEvent): boolean {
  return (
    (event.navigationType === 'push' || event.navigationType === 'replace') &&
    !new URL(event.destination.url).hash
  )
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError'
  )
}

function isChromiumUserAgent(userAgent: string): boolean {
  return userAgent.includes('Chrome') || userAgent.includes('Chromium')
}

function isWebKitUserAgent(userAgent: string): boolean {
  return userAgent.includes('AppleWebKit') && !isChromiumUserAgent(userAgent)
}

function isFirefoxUserAgent(userAgent: string): boolean {
  return userAgent.includes('Firefox')
}

type NavigationScrollStylesheet = {
  remove(): void
  settle(): void
}

function installNavigationScrollStyleWorkarounds(
  event: NavigateEvent,
  resetScroll: boolean,
): NavigationScrollStylesheet | undefined {
  let cssText = getNavigationScrollStyles(event, resetScroll)
  if (!cssText) return

  let stylesheet = new CSSStyleSheet()
  stylesheet.replaceSync(cssText)
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, stylesheet]

  let removed = false
  function remove() {
    event.signal.removeEventListener('abort', remove)
    if (removed) return
    removed = true
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
      (current) => current !== stylesheet,
    )
  }

  // Drop everything but the scroll anchoring suppression once the navigation has finished.
  function settle() {
    if (!removed && cssText !== disableScrollAnchoringCssText) {
      stylesheet.replaceSync(disableScrollAnchoringCssText)
    }
  }

  if (event.signal.aborted) remove()
  else event.signal.addEventListener('abort', remove, { once: true })
  return { remove, settle }
}

function scheduleNavigationScrollCleanup(
  transition: NavigationTransition,
  scrollStyles: NavigationScrollStylesheet,
): void {
  function settleAfterSuccess() {
    scrollStyles.settle()
    // The first callback runs before the first post-navigation paint. The second removes the
    // stylesheet before the following frame.
    requestAnimationFrame(() => requestAnimationFrame(scrollStyles.remove))
  }

  void transition.finished.then(settleAfterSuccess, scrollStyles.remove)
}

function getRuntimeNavigation(
  navigation: Navigation,
  event: NavigateEvent,
  resolveFormNavigation: ReturnType<typeof createFormNavigationResolver>,
): RuntimeNavigation | undefined {
  let traverse = event.navigationType === 'traverse'
  if (!traverse) {
    let source = getSourceElementNavigation(navigation, event, resolveFormNavigation)
    if (source) return source
  }
  let state = event.destination.getState()
  if (traverse && !isRuntimeNavigation(state)) {
    // Safari sometimes exposes traversal state only on the matching history entry.
    state = navigation
      .entries()
      .find((entry) => entry.key === event.destination.key)
      ?.getState()
  }
  if (isRuntimeNavigation(state)) return { state }
}

function getSourceElementNavigation(
  navigation: Navigation,
  event: NavigateEvent,
  resolveFormNavigation: ReturnType<typeof createFormNavigationResolver>,
): RuntimeNavigation | undefined {
  let sourceEvent = event as SourceElementNavigateEvent
  let sourceElement = sourceEvent.sourceElement
  if (!(sourceElement instanceof Element)) return

  let linkElement = sourceElement.closest('a, area')
  if (linkElement instanceof Element) {
    if (
      linkElement.matches('[data-rmx-document],[download],[referrerpolicy]') ||
      hasNoReferrer(linkElement)
    )
      return

    return {
      ...getElementNavigation(linkElement, event, false),
      source:
        linkElement instanceof HTMLAnchorElement ||
        linkElement instanceof HTMLAreaElement ||
        linkElement instanceof SVGAElement
          ? { element: linkElement }
          : undefined,
    }
  }

  let formNavigation = resolveFormNavigation(event)
  if (
    !formNavigation ||
    formNavigation.hasAttribute('data-rmx-document') ||
    hasNoReferrer(formNavigation.form)
  )
    return

  let replaceHistoryByDefault =
    formNavigation.getSubmission !== undefined &&
    event.destination.url === navigation.currentEntry?.url

  return {
    ...getElementNavigation(formNavigation, event, replaceHistoryByDefault),
    source: {
      element: formNavigation.form,
      form: formNavigation.form,
      submitter: formNavigation.submitter,
      submission: formNavigation.submission,
    },
    getSubmission: formNavigation.getSubmission,
  }
}

function getElementNavigation(
  element: { getAttribute(name: string): string | null },
  event: NavigateEvent,
  replaceHistoryByDefault: boolean,
): RuntimeNavigation {
  return {
    state: {
      target: element.getAttribute('data-rmx-target') ?? undefined,
      src: element.getAttribute('data-rmx-src') ?? event.destination.url,
      resetScroll: normalizeResetBehavior(element.getAttribute('data-rmx-reset-scroll')),
      resetFocus: normalizeResetBehavior(element.getAttribute('data-rmx-reset-focus')),
      $rmx: true,
    },
    replaceHistory: getReplaceHistory(
      element.getAttribute('data-rmx-history'),
      replaceHistoryByDefault,
    ),
  }
}

function getReplaceHistory(value: string | null, defaultValue: boolean): boolean {
  if (value === 'replace') return true
  if (value === 'push') return false
  return defaultValue
}
