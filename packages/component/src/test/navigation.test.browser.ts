import { expect } from '@remix-run/assert'
import { afterEach, describe, it, mock, type TestContext } from '@remix-run/test'
import { navigate } from '../runtime/navigation.ts'
import { startNavigationListener } from '../runtime/run.ts'
import type { FrameHandle } from '../runtime/component.ts'
import type { NavigationEvent } from '../runtime/navigation.ts'
import type { FrameNavigationOptions, ResolveFrameOptions } from '../runtime/frame-runtime.ts'
import { withResolvers } from './utils.ts'
import { reloadDocument } from '../runtime/frame.ts'
import { defaultResolveFrame, run } from '../runtime/run.ts'
import { updateUrl } from '../runtime/update-url.ts'

type StubFrameReloadResult = { signal: AbortSignal; redirectedTo?: string }

function createReloadTransition(result: StubFrameReloadResult | Promise<StubFrameReloadResult>) {
  let signal = new AbortController().signal
  let finished = Promise.resolve(result).then((result) => ({ ...result, signal }))
  return { signal, committed: finished.then(() => {}), finished }
}

// Stand-in frame the navigation handler can call without starting the app
// runtime. Only `src` and `reload` are touched on the path under test.
const stubFrame = {
  src: '',
  reload: async () => new AbortController().signal,
} as unknown as FrameHandle

const stubFrames = {
  top: stubFrame,
  get: () => stubFrame,
  reloadFrame: (frame: FrameHandle) =>
    createReloadTransition(frame.reload().then((signal) => ({ signal }))),
}

function stubGlobalMethod(t: TestContext, api: string, method: string, impl: any) {
  return t.mock.method((globalThis as any)[api], method, impl)
}

// Replaces a property on `globalThis` and returns a function that restores the
// previous value. Used for tests that swap `navigation` for a fake instance.
function stubGlobalField(t: TestContext, name: string, value: unknown): void {
  let key = name as keyof typeof globalThis
  let hadOwn = Object.prototype.hasOwnProperty.call(globalThis, name)
  let previous = (globalThis as any)[key]
  ;(globalThis as any)[key] = value
  t.after(() => {
    if (hadOwn) (globalThis as any)[key] = previous
    else delete (globalThis as any)[key]
  })
}

function stubNavigatorUserAgent(t: TestContext, userAgent: string): void {
  let descriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent')
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: userAgent })
  t.after(() => {
    if (descriptor) Object.defineProperty(navigator, 'userAgent', descriptor)
    else Reflect.deleteProperty(navigator, 'userAgent')
  })
}

function stubWindowScrollPosition(t: TestContext) {
  let x = 0
  let y = 0
  let scrollXDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollX')
  let scrollYDescriptor = Object.getOwnPropertyDescriptor(window, 'scrollY')
  Object.defineProperties(window, {
    scrollX: { configurable: true, get: () => x },
    scrollY: { configurable: true, get: () => y },
  })
  t.after(() => {
    if (scrollXDescriptor) Object.defineProperty(window, 'scrollX', scrollXDescriptor)
    else Reflect.deleteProperty(window, 'scrollX')
    if (scrollYDescriptor) Object.defineProperty(window, 'scrollY', scrollYDescriptor)
    else Reflect.deleteProperty(window, 'scrollY')
  })

  return (xPosition: number, yPosition: number) => {
    x = xPosition
    y = yPosition
  }
}

function stubAnimationFrames(t: TestContext) {
  let callbacks: FrameRequestCallback[] = []
  t.mock.method(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
    callbacks.push(callback)
    return callbacks.length
  })
  return {
    pending: () => callbacks.length,
    // Runs a frame: the callbacks queued so far, but not the ones they request.
    next() {
      for (let callback of callbacks.splice(0)) callback(0)
    },
    flush() {
      while (callbacks.length > 0) this.next()
    },
  }
}

type StubNavigationTransition = {
  runHandler(): Promise<void>
  succeed(): Promise<void>
  fail(reason?: unknown): Promise<void>
}

function startStubNavigationListener(
  t: TestContext,
  options: Parameters<typeof startNavigationListener>[1] = stubFrames,
): (event: Event) => StubNavigationTransition {
  let stubNavigation = Object.assign(new EventTarget(), {
    currentEntry: window.navigation.currentEntry,
    updateCurrentEntry: mock.fn(),
    navigate: mock.fn(),
    reload: mock.fn(),
    entries: mock.fn(() => []),
    transition: null as NavigationTransition | null,
  })
  stubGlobalField(t, 'navigation', stubNavigation)

  let controller = new AbortController()
  startNavigationListener(controller.signal, options)
  t.after(() => controller.abort())
  // Ends navigation workarounds that are still running, as the next navigation would.
  t.after(() => stubNavigation.dispatchEvent(new Event('navigate')))

  return (event) => {
    let intercept = Reflect.get(event, 'intercept')
    if (typeof intercept !== 'function') throw new Error('Expected an intercept method')

    let [finished, resolveFinished, rejectFinished] = withResolvers<void>()
    let transition = { finished } as NavigationTransition
    let interceptOptions: NavigationInterceptOptions | undefined
    Reflect.set(event, 'intercept', (options?: NavigationInterceptOptions) => {
      stubNavigation.transition = transition
      interceptOptions = options
      intercept.call(event, options)
    })
    stubNavigation.dispatchEvent(event)

    function clearTransition() {
      if (stubNavigation.transition === transition) stubNavigation.transition = null
    }

    return {
      async runHandler() {
        await interceptOptions?.handler?.()
      },
      async succeed() {
        resolveFinished()
        await finished
        clearTransition()
      },
      async fail(reason = new Error('Navigation failed')) {
        rejectFinished(reason)
        await finished.catch(() => {})
        clearTransition()
      },
    }
  }
}

function createTraverseNavigateEvent(state: unknown) {
  return Object.assign(new Event('navigate'), {
    canIntercept: true,
    navigationType: 'traverse',
    signal: new AbortController().signal,
    destination: {
      url: new URL('/previous', window.location.origin).href,
      key: 'previous',
      getState: () => state,
    },
    intercept: mock.fn(),
    scroll: mock.fn(),
  })
}

describe('navigate', () => {
  afterEach(() => {
    document.body.textContent = ''
  })

  it('loads a fresh document without intercepting the replacement navigation', (t) => {
    let intercept = mock.fn()
    let navigation = Object.assign(new EventTarget(), {
      updateCurrentEntry: mock.fn(),
      navigate: mock.fn((href: string, options: NavigationNavigateOptions) => {
        navigation.dispatchEvent(
          Object.assign(new Event('navigate'), {
            canIntercept: true,
            info: options.info,
            destination: { url: href },
            intercept,
          }),
        )
      }),
    })
    stubGlobalField(t, 'navigation', navigation)
    let controller = new AbortController()
    t.after(() => controller.abort())
    startNavigationListener(controller.signal, stubFrames)

    let destination = new URL('/next', document.location.href).href
    reloadDocument(document, destination)

    expect(navigation.navigate).toHaveBeenCalledTimes(1)
    expect(navigation.navigate.mock.calls[0]?.arguments[0]).toBe(destination)
    expect(navigation.navigate.mock.calls[0]?.arguments[1].history).toBe('replace')
    expect(intercept).not.toHaveBeenCalled()
  })

  it('passes runtime state via navigate history state', async (t) => {
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))

    await navigate('/login', {
      src: '/partials/login',
      target: 'auth',
      history: 'replace',
    })

    expect(navigateMock).toHaveBeenCalledWith('/login', {
      state: {
        target: 'auth',
        src: '/partials/login',
        resetScroll: 'after-transition',
        resetFocus: 'after-transition',
        $rmx: true,
      },
      history: 'replace',
    })
  })

  it('normalizes resetScroll=false to manual history state', async (t) => {
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))

    await navigate('/login', {
      resetScroll: false,
    })

    expect(navigateMock).toHaveBeenCalledWith('/login', {
      state: {
        target: undefined,
        src: '/login',
        resetScroll: 'manual',
        resetFocus: 'after-transition',
        $rmx: true,
      },
      history: undefined,
    })
  })

  it('normalizes resetFocus=false to manual history state', async (t) => {
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))

    await navigate('/login', { resetFocus: false })

    expect(navigateMock).toHaveBeenCalledWith('/login', {
      state: {
        target: undefined,
        src: '/login',
        resetScroll: 'after-transition',
        resetFocus: 'manual',
        $rmx: true,
      },
      history: undefined,
    })
  })

  it('accepts manual scroll and focus options', async (t) => {
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))

    await navigate('/login', { resetScroll: 'manual', resetFocus: 'manual' })

    expect(navigateMock).toHaveBeenCalledWith('/login', {
      state: {
        target: undefined,
        src: '/login',
        resetScroll: 'manual',
        resetFocus: 'manual',
        $rmx: true,
      },
      history: undefined,
    })
  })

  it('accepts after-transition scroll and focus options', async (t) => {
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))

    await navigate('/login', { resetScroll: 'after-transition', resetFocus: 'after-transition' })

    expect(navigateMock).toHaveBeenCalledWith('/login', {
      state: {
        target: undefined,
        src: '/login',
        resetScroll: 'after-transition',
        resetFocus: 'after-transition',
        $rmx: true,
      },
      history: undefined,
    })
  })

  it('resets focus after the transition by default', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let [finished, resolveFinished] = withResolvers<StubFrameReloadResult>()
    let [committed, resolveCommitted] = withResolvers<void>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({ signal: controller.signal, committed, finished }),
    })
    let input = document.createElement('input')
    document.body.append(input)
    input.focus()

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    resolveCommitted()
    await committed
    expect(document.activeElement).toBe(input)

    resolveFinished({ signal: controller.signal })
    await navigated
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps focus when a failed navigation resets it to the body or an autofocus element', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let reload = Promise.withResolvers<StubFrameReloadResult>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({
        signal: controller.signal,
        committed: Promise.resolve(),
        finished: reload.promise,
      }),
    })
    let input = document.createElement('input')
    document.body.append(input)
    input.focus()

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    let failure = new Error('save failed')
    reload.reject(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(input)

    let autofocusInput = document.createElement('input')
    autofocusInput.autofocus = true
    document.body.append(autofocusInput)
    reload = Promise.withResolvers<StubFrameReloadResult>()

    navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    reload.reject(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(input)
  })

  it('leaves focus where the visitor moved it while a failing navigation ran', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let [finished, , rejectFinished] = withResolvers<StubFrameReloadResult>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({ signal: controller.signal, committed: Promise.resolve(), finished }),
    })
    let first = document.createElement('input')
    let second = document.createElement('input')
    document.body.append(first, second)
    first.focus()

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    second.focus()
    let failure = new Error('save failed')
    rejectFinished(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(second)
  })

  it('leaves focus set by a navigation error handler', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let [finished, , rejectFinished] = withResolvers<StubFrameReloadResult>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({ signal: controller.signal, committed: Promise.resolve(), finished }),
    })
    let input = document.createElement('input')
    let errorSummary = document.createElement('p')
    errorSummary.tabIndex = -1
    document.body.append(input, errorSummary)
    input.focus()
    navigation.addEventListener('navigateerror', () => errorSummary.focus(), {
      signal: controller.signal,
    })

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    let failure = new Error('save failed')
    rejectFinished(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(errorSummary)
  })

  it('leaves abort-handler focus changes intact with automatic or manual focus reset', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let reload = Promise.withResolvers<StubFrameReloadResult>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({
        signal: controller.signal,
        committed: Promise.resolve(),
        finished: reload.promise,
      }),
    })
    let input = document.createElement('input')
    let errorSummary = document.createElement('p')
    errorSummary.tabIndex = -1
    document.body.append(input, errorSummary)
    input.focus()
    navigation.addEventListener(
      'navigate',
      (event) => event.signal.addEventListener('abort', () => errorSummary.focus(), { once: true }),
      { signal: controller.signal },
    )

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    let failure = new Error('save failed')
    reload.reject(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(errorSummary)

    reload = Promise.withResolvers<StubFrameReloadResult>()
    input.focus()

    navigated = navigate(window.location.href, {
      history: 'replace',
      resetScroll: false,
      resetFocus: 'manual',
    })
    reload.reject(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(errorSummary)
  })

  it('leaves focus cleared by an earlier navigation abort handler', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let [finished, , rejectFinished] = withResolvers<StubFrameReloadResult>()
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame: () => ({ signal: controller.signal, committed: Promise.resolve(), finished }),
    })
    let input = document.createElement('input')
    let autofocusInput = document.createElement('input')
    autofocusInput.autofocus = true
    document.body.append(input, autofocusInput)
    input.focus()
    navigation.addEventListener(
      'navigate',
      (event) =>
        event.signal.addEventListener('abort', () => autofocusInput.blur(), { once: true }),
      { signal: controller.signal },
    )

    let navigated = navigate(window.location.href, { history: 'replace', resetScroll: false })
    let failure = new Error('save failed')
    rejectFinished(failure)
    await expect(navigated).rejects.toBe(failure)
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves focus to a navigation started by an earlier abort handler', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let [finished, , rejectFinished] = withResolvers<StubFrameReloadResult>()
    let dispatchNavigation = startStubNavigationListener(t, {
      ...stubFrames,
      reloadFrame: () => ({ signal: controller.signal, committed: Promise.resolve(), finished }),
    })
    let input = document.createElement('input')
    document.body.append(input)
    input.focus()
    let event = createTraverseNavigateEvent({ target: undefined, src: '/previous', $rmx: true })
    event.signal = controller.signal
    controller.signal.addEventListener(
      'abort',
      () => navigation.dispatchEvent(new Event('navigate')),
      { once: true },
    )
    let transition = dispatchNavigation(event)
    let handled = transition.runHandler()
    let failure = new Error('save failed')
    rejectFinished(failure)
    await expect(handled).rejects.toBe(failure)

    // The browser resets focus before aborting the failed navigation.
    input.blur()
    controller.abort(failure)
    await transition.fail()
    expect(document.activeElement).toBe(document.body)
  })

  it('lets a later navigation reset focus after a replaced one fails', async (t) => {
    let controller = new AbortController()
    t.after(() => controller.abort())
    let reloads = [
      withResolvers<StubFrameReloadResult>(),
      withResolvers<StubFrameReloadResult>(),
      withResolvers<StubFrameReloadResult>(),
    ]
    let [reloading, startReloading] = withResolvers<void>()
    let replacedHandler: Promise<void> | undefined
    let originalIntercept = NavigateEvent.prototype.intercept
    t.mock.method(
      NavigateEvent.prototype,
      'intercept',
      function (this: NavigateEvent, options?: NavigationInterceptOptions) {
        if (!replacedHandler && options?.handler) {
          let handler = options.handler
          return originalIntercept.call(this, {
            ...options,
            handler() {
              replacedHandler = Promise.resolve(handler())
              return replacedHandler
            },
          })
        }
        return originalIntercept.call(this, options)
      },
    )
    let calls = 0
    startNavigationListener(controller.signal, {
      ...stubFrames,
      reloadFrame() {
        let [finished] = reloads[calls++]!
        startReloading()
        return { signal: controller.signal, committed: finished.then(() => {}), finished }
      },
    })
    let input = document.createElement('input')
    let link = document.createElement('a')
    link.href = window.location.href
    document.body.append(input, link)
    input.focus()

    let replaced = navigate(window.location.href, { history: 'replace', resetScroll: false })
    await reloading
    let replacing = navigate(window.location.href, { history: 'replace', resetScroll: false })
    await replaced.catch(() => {})
    let [, , failReplaced] = reloads[0]!
    failReplaced(new DOMException('The frame reload was replaced.', 'AbortError'))
    await replacedHandler?.catch(() => {})

    link.focus()
    let latest = navigate(window.location.href, { history: 'replace', resetScroll: false })
    await replacing.catch(() => {})
    let [, finishLatest] = reloads[2]!
    finishLatest({ signal: controller.signal })
    await latest
    expect(document.activeElement).toBe(document.body)
  })

  it('falls back to document navigation when the Navigation API is unavailable', async (t) => {
    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.hash = 'document-navigation-fallback'
    stubGlobalField(t, 'navigation', undefined)

    try {
      let navigated = new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true })
      })
      await navigate(destination.href)
      await navigated
      expect(window.location.href).toBe(destination.href)
    } finally {
      let wentBack = new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true })
      })
      window.history.back()
      await wentBack
      expect(window.location.href).toBe(originalUrl)

      let wentForward = new Promise<void>((resolve) => {
        window.addEventListener('popstate', () => resolve(), { once: true })
      })
      window.history.forward()
      await wentForward
      expect(window.location.href).toBe(destination.href)
      window.history.replaceState(window.history.state, '', originalUrl)
    }
  })

  it('falls back to document navigation when sourceElement is unavailable', async (t) => {
    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.hash = 'source-element-fallback'
    let navigation = { navigate: mock.fn() }
    stubGlobalField(t, 'navigation', navigation)
    stubGlobalField(t, 'NavigateEvent', class extends Event {})

    try {
      let navigated = new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true })
      })
      await navigate(destination.href, { history: 'replace' })
      await navigated
      expect(window.location.href).toBe(destination.href)
      expect(navigation.navigate).not.toHaveBeenCalled()
    } finally {
      window.history.replaceState(window.history.state, '', originalUrl)
    }
  })

  it('replaces document history when the Navigation API is unavailable', async (t) => {
    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.hash = 'replace-document-navigation-fallback'
    let originalHistoryLength = window.history.length
    stubGlobalField(t, 'navigation', undefined)

    try {
      let navigated = new Promise<void>((resolve) => {
        window.addEventListener('hashchange', () => resolve(), { once: true })
      })
      await navigate(destination.href, { history: 'replace' })
      await navigated
      expect(window.location.href).toBe(destination.href)
      expect(window.history.length).toBe(originalHistoryLength)
    } finally {
      window.history.replaceState(window.history.state, '', originalUrl)
    }
  })

  it('skips navigation listeners when the Navigation API is unavailable', (t) => {
    stubGlobalField(t, 'navigation', undefined)
    let addDocumentListener = t.mock.method(document, 'addEventListener')
    let controller = new AbortController()

    startNavigationListener(controller.signal, stubFrames)

    expect(addDocumentListener).not.toHaveBeenCalled()
    controller.abort()
  })

  it('skips navigation listeners when sourceElement is unavailable', (t) => {
    let navigation = {
      updateCurrentEntry: mock.fn(),
      addEventListener: mock.fn(),
    }
    stubGlobalField(t, 'navigation', navigation)
    stubGlobalField(t, 'NavigateEvent', class extends Event {})
    let addDocumentListener = t.mock.method(document, 'addEventListener')
    let controller = new AbortController()

    startNavigationListener(controller.signal, stubFrames)

    expect(addDocumentListener).not.toHaveBeenCalled()
    expect(navigation.updateCurrentEntry).not.toHaveBeenCalled()
    expect(navigation.addEventListener).not.toHaveBeenCalled()
    controller.abort()
  })

  it('uses browser scrolling after the frame content commits', async (t) => {
    stubNavigatorUserAgent(t, 'Mozilla/5.0 Gecko/20100101 Firefox/142.0')
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    let scroll = mock.fn()
    let intercept = mock.fn()

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: new URL('/login', window.location.origin).href,
        info: { resetScroll: true },
        scroll,
      }),
    )

    let interceptOptions = intercept.mock.calls[0]?.arguments[0]
    expect(interceptOptions?.scroll).toBe('after-transition')
    await interceptOptions?.handler?.()
    expect(scroll).toHaveBeenCalledTimes(1)
    await transition.succeed()
  })

  it('suppresses Chromium scroll anchoring until after a push navigation paints', async (t) => {
    stubNavigatorUserAgent(t, 'Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36')
    let animationFrames = stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    let eventController = new AbortController()
    t.after(() => eventController.abort())

    let adoptedStyleSheetCount = document.adoptedStyleSheets.length
    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept: mock.fn(),
        destinationUrl: new URL('/login', window.location.origin).href,
        info: { resetScroll: true },
        signal: eventController.signal,
      }),
    )

    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
    let stylesheet = document.adoptedStyleSheets[adoptedStyleSheetCount]
    let overflowRule = stylesheet?.cssRules[0]
    if (!(overflowRule instanceof CSSStyleRule)) {
      throw new Error('Expected a scroll anchoring rule')
    }
    expect(overflowRule.selectorText).toBe('html, body')
    expect(overflowRule.style.overflowAnchor).toBe('none')
    expect(overflowRule.style.getPropertyPriority('overflow-anchor')).toBe('important')

    await transition.runHandler()
    await transition.succeed()
    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
    expect(animationFrames.pending()).toBe(1)

    animationFrames.next()
    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
    expect(animationFrames.pending()).toBe(1)

    animationFrames.next()
    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount)
  })

  it('does not scroll for a superseded frame reload', async (t) => {
    stubNavigatorUserAgent(t, 'Mozilla/5.0 Gecko/20100101 Firefox/142.0')
    let reloadController = new AbortController()
    let [committed, resolveCommitted] = withResolvers<void>()
    let [finished, resolveFinished] = withResolvers<StubFrameReloadResult>()
    let [reloadStarted, startReload] = withResolvers<void>()
    let frame = { src: '' } as FrameHandle
    let dispatchNavigation = startStubNavigationListener(t, {
      top: frame,
      get: () => frame,
      reloadFrame() {
        startReload()
        return { signal: reloadController.signal, committed, finished }
      },
    })
    let anchor = document.createElement('a')
    anchor.href = '/login'
    let scroll = mock.fn()
    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept: mock.fn(),
        destinationUrl: new URL('/login', window.location.origin).href,
        info: { resetScroll: true },
        scroll,
      }),
    )

    let handler = transition.runHandler()
    await reloadStarted
    reloadController.abort()
    resolveCommitted()
    resolveFinished({ signal: reloadController.signal })
    await handler

    expect(scroll).not.toHaveBeenCalled()
    await transition.succeed()
  })

  it('resynchronizes WebKit scroll state after a navigation scroll reset', async (t) => {
    stubNavigatorUserAgent(
      t,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
    )
    let dispatchNavigation = startStubNavigationListener(t)
    let setScrollPosition = stubWindowScrollPosition(t)
    let scrollTo = t.mock.method(window, 'scrollTo', () => {})
    let animationFrameCallbacks: FrameRequestCallback[] = []
    t.mock.method(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrameCallbacks.push(callback)
      return 1
    })
    let anchor = document.createElement('a')
    anchor.href = '/login'

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept: mock.fn(),
        destinationUrl: new URL('/login', window.location.origin).href,
      }),
    )
    expect(scrollTo).not.toHaveBeenCalled()

    await transition.runHandler()
    await transition.succeed()
    expect(scrollTo).toHaveBeenNthCalledWith(1, {
      behavior: 'instant',
      left: 0,
      top: 1,
    })
    setScrollPosition(0, 1)

    let animationFrameCallback = animationFrameCallbacks[0]
    if (!animationFrameCallback) throw new Error('Expected an animation frame callback')
    animationFrameCallback(0)
    expect(scrollTo).toHaveBeenNthCalledWith(2, {
      behavior: 'instant',
      left: 0,
      top: 0,
    })
  })

  it('preserves scrolling that occurs after WebKit scroll resynchronization', async (t) => {
    stubNavigatorUserAgent(
      t,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
    )
    let dispatchNavigation = startStubNavigationListener(t)
    let setScrollPosition = stubWindowScrollPosition(t)
    let scrollTo = t.mock.method(window, 'scrollTo', () => {})
    let animationFrameCallbacks: FrameRequestCallback[] = []
    t.mock.method(window, 'requestAnimationFrame', (callback: FrameRequestCallback) => {
      animationFrameCallbacks.push(callback)
      return 1
    })
    let anchor = document.createElement('a')
    anchor.href = '/login'

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept: mock.fn(),
        destinationUrl: new URL('/login', window.location.origin).href,
      }),
    )
    await transition.runHandler()
    await transition.succeed()
    setScrollPosition(0, 200)

    let animationFrameCallback = animationFrameCallbacks[0]
    if (!animationFrameCallback) throw new Error('Expected an animation frame callback')
    animationFrameCallback(0)

    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('undoes an iOS restoration of the previous position after the scroll reset', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    page.scroll(2400)

    expect(window.scrollY).toBe(0)
    await transition.succeed()
  })

  it('undoes an iOS restoration at the bottom the page had before it grew', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setPageHeight(3000)
    let bottom = page.maxScrollY()
    page.setScrollPosition(0, bottom + 1000)

    let transition = page.navigate()
    await transition.runHandler()
    page.setPageHeight(3100)
    page.scroll(bottom)

    expect(window.scrollY).toBe(0)
    await transition.succeed()
  })

  it('undoes an iOS restoration that is still in place when a frame redirect finishes', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.dispatchNavigation(
      Object.assign(new Event('navigate'), {
        canIntercept: true,
        navigationType: 'replace',
        signal: new AbortController().signal,
        destination: { url: new URL('/redirected', window.location.origin).href },
        info: {
          type: 'frame-redirect',
          resetScroll: 'after-transition',
          resetFocus: 'after-transition',
        },
        intercept: mock.fn(),
      }),
    )
    await transition.runHandler()
    await transition.succeed()
    page.animationFrames.next()

    expect(window.scrollY).toBe(0)
  })

  it('leaves the previous page in place until the new page resets scroll', async (t) => {
    let [reloaded, finishReload] = withResolvers<StubFrameReloadResult>()
    let page = setupWebKitScrollReset(t, {
      ...stubFrames,
      reloadFrame: () => createReloadTransition(reloaded),
    })
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    let handler = transition.runHandler()
    page.scroll(2400)

    expect(window.scrollY).toBe(2400)
    finishReload({ signal: new AbortController().signal })
    await handler
    await transition.succeed()
  })

  it('leaves positions other code scrolls to after the scroll reset', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    page.scroll(500)

    expect(window.scrollY).toBe(500)
    await transition.succeed()
  })

  it('stops undoing iOS restorations once the user interacts with the page', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    window.dispatchEvent(new Event('pointerdown'))
    page.scroll(2400)

    expect(window.scrollY).toBe(2400)
    await transition.succeed()
  })

  it('stops undoing iOS restorations when the next navigation starts', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    await transition.succeed()
    window.navigation.dispatchEvent(new Event('navigate'))
    // A traversal back restores the previous page's position.
    page.scroll(2400)

    expect(window.scrollY).toBe(2400)
  })

  it('stops undoing iOS restorations shortly after the navigation finishes', async (t) => {
    let page = setupWebKitScrollReset(t)
    let timers = t.useFakeTimers()
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    await transition.succeed()
    timers.advance(500)
    page.scroll(2400)

    expect(window.scrollY).toBe(2400)
  })

  it('stops undoing iOS restorations when the navigation fails', async (t) => {
    let page = setupWebKitScrollReset(t)
    page.setScrollPosition(0, 2400)

    let transition = page.navigate()
    await transition.runHandler()
    await transition.fail()
    page.scroll(2400)

    expect(window.scrollY).toBe(2400)
  })

  it('does not resynchronize WebKit scroll state for fragment navigations', async (t) => {
    stubNavigatorUserAgent(
      t,
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.6 Safari/605.1.15',
    )
    let dispatchNavigation = startStubNavigationListener(t)
    let scrollTo = t.mock.method(window, 'scrollTo', () => {})
    let anchor = document.createElement('a')
    anchor.href = '/login#details'

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept: mock.fn(),
        destinationUrl: new URL('/login#details', window.location.origin).href,
      }),
    )
    await transition.runHandler()
    await transition.succeed()

    expect(scrollTo).not.toHaveBeenCalled()
  })

  it('opts out of browser scrolling when data-rmx-reset-scroll is false', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    anchor.setAttribute('data-rmx-reset-scroll', 'false')
    let intercept = mock.fn()

    dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: new URL('/login', window.location.origin).href,
      }),
    )

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
  })

  it('opts out of scrolling and focus reset for manual link attributes', async (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    anchor.setAttribute('data-rmx-reset-scroll', 'manual')
    anchor.setAttribute('data-rmx-reset-focus', 'manual')
    let intercept = mock.fn()
    let event = createAnchorNavigateEvent(anchor, { intercept, destinationUrl: anchor.href })
    let scroll = mock.fn()
    Object.assign(event, { scroll })

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
    expect(scroll).not.toHaveBeenCalled()
  })

  it('uses default scrolling and focus reset for after-transition link attributes', async (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    anchor.setAttribute('data-rmx-reset-scroll', 'after-transition')
    anchor.setAttribute('data-rmx-reset-focus', 'after-transition')
    let intercept = mock.fn()
    let event = createAnchorNavigateEvent(anchor, { intercept, destinationUrl: anchor.href })
    let scroll = mock.fn()
    Object.assign(event, { scroll })

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
    expect(scroll).toHaveBeenCalledTimes(1)
  })

  it('accepts manual scroll and focus attributes on GET forms', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.action = '/search'
    form.setAttribute('data-rmx-reset-scroll', 'manual')
    form.setAttribute('data-rmx-reset-focus', 'manual')
    let intercept = mock.fn()

    dispatchNavigation(createFormNavigateEvent(form, { intercept, destinationUrl: form.action }))

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
  })

  it('lets after-transition submitters override manual POST form attributes', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.action = '/save'
    form.method = 'post'
    form.setAttribute('data-rmx-reset-scroll', 'manual')
    form.setAttribute('data-rmx-reset-focus', 'manual')
    let button = document.createElement('button')
    button.setAttribute('data-rmx-reset-scroll', 'after-transition')
    button.setAttribute('data-rmx-reset-focus', 'after-transition')
    form.append(button)
    document.body.append(form)
    let intercept = mock.fn()

    dispatchNavigation(
      createFormNavigateEvent(form, { intercept, destinationUrl: form.action, submitter: button }),
    )

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
  })

  it('opts out of browser focus reset when data-rmx-reset-focus is false', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/login'
    anchor.setAttribute('data-rmx-reset-focus', 'false')
    let intercept = mock.fn()

    dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: anchor.href,
      }),
    )

    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
  })

  it('opts out of browser focus reset for GET forms', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.action = '/search'
    form.setAttribute('data-rmx-reset-focus', 'false')
    let intercept = mock.fn()

    dispatchNavigation(createFormNavigateEvent(form, { intercept, destinationUrl: form.action }))

    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
  })

  it('lets submitters disable browser focus reset for POST forms', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.action = '/save'
    form.method = 'post'
    form.setAttribute('data-rmx-reset-focus', 'true')
    let button = document.createElement('button')
    button.setAttribute('data-rmx-reset-focus', 'false')
    form.append(button)
    document.body.append(form)
    let intercept = mock.fn()

    dispatchNavigation(
      createFormNavigateEvent(form, { intercept, destinationUrl: form.action, submitter: button }),
    )

    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
  })

  it('lets submitters restore browser focus reset for forms', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.action = '/search'
    form.setAttribute('data-rmx-reset-focus', 'false')
    let button = document.createElement('button')
    button.setAttribute('data-rmx-reset-focus', 'true')
    form.append(button)
    document.body.append(form)
    let intercept = mock.fn()

    dispatchNavigation(
      createFormNavigateEvent(form, { intercept, destinationUrl: form.action, submitter: button }),
    )

    expect(intercept).toHaveBeenCalledTimes(1)
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
  })

  it('ignores legacy boolean scroll and focus settings on traverse navigations', async (t) => {
    let animationFrames = stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'traverse',
      signal: new AbortController().signal,
      destination: {
        url: new URL('/previous', window.location.origin).href,
        getState: () => ({
          target: undefined,
          src: '/previous',
          resetScroll: false,
          resetFocus: false,
          $rmx: true,
        }),
      },
      intercept,
      scroll: mock.fn(),
    })

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()
    animationFrames.flush()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
    expect(event.scroll).toHaveBeenCalledTimes(1)
  })

  it('ignores manual scroll and focus settings on traverse navigations', async (t) => {
    let animationFrames = stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    let event = createTraverseNavigateEvent({
      target: undefined,
      src: '/previous',
      resetScroll: 'manual',
      resetFocus: 'manual',
      $rmx: true,
    })
    let intercept = event.intercept

    let adoptedStyleSheetCount = document.adoptedStyleSheets.length
    let transition = dispatchNavigation(event)
    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
    await transition.runHandler()
    await transition.succeed()
    animationFrames.flush()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
    expect(event.scroll).toHaveBeenCalledTimes(1)
  })

  it('honors legacy true settings on traverse navigations', async (t) => {
    let animationFrames = stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    let event = createTraverseNavigateEvent({
      target: undefined,
      src: '/previous',
      resetScroll: true,
      resetFocus: true,
      $rmx: true,
    })
    let intercept = event.intercept

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()
    animationFrames.flush()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
    expect(event.scroll).toHaveBeenCalledTimes(1)
  })

  it('defaults missing reset settings when Safari reads traversal state from entries', async (t) => {
    let animationFrames = stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    stubGlobalMethod(t, 'navigation', 'entries', () => [
      { key: 'previous', getState: () => ({ target: undefined, src: '/previous', $rmx: true }) },
    ])
    let event = createTraverseNavigateEvent(null)
    let intercept = event.intercept

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()
    animationFrames.flush()

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('after-transition')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('after-transition')
    expect(event.scroll).toHaveBeenCalledTimes(1)
  })

  it('preserves manual scrolling and focus across frame redirects', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      destination: {
        url: new URL('/redirected', window.location.origin).href,
      },
      info: { type: 'frame-redirect', resetScroll: 'manual', resetFocus: 'manual' },
      intercept,
    })

    dispatchNavigation(event)

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
    expect(intercept.mock.calls[0]?.arguments[0]?.focusReset).toBe('manual')
  })

  it('preserves legacy history state while using default reset settings for traversal redirects', async (t) => {
    let animationFrames = stubAnimationFrames(t)
    let redirectedTo = new URL('/redirected', window.location.origin).href
    let dispatchNavigation = startStubNavigationListener(t, {
      ...stubFrames,
      reloadFrame: () =>
        createReloadTransition({ signal: new AbortController().signal, redirectedTo }),
    })
    let navigateMock = stubGlobalMethod(t, 'navigation', 'navigate', () => ({
      finished: Promise.resolve(),
    }))
    let updateCurrentEntry = stubGlobalMethod(t, 'navigation', 'updateCurrentEntry', () => {})
    let state = {
      target: undefined,
      src: '/previous',
      resetScroll: false,
      resetFocus: false,
      $rmx: true,
    }
    let event = createTraverseNavigateEvent(state)

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()
    animationFrames.flush()

    expect(navigateMock).toHaveBeenCalledWith(redirectedTo, {
      history: 'replace',
      state: { ...state, src: redirectedTo },
      info: {
        type: 'frame-redirect',
        resetScroll: 'after-transition',
        resetFocus: 'after-transition',
      },
    })
    expect(state.resetScroll).toBe(false)
    expect(state.resetFocus).toBe(false)
    expect(updateCurrentEntry).not.toHaveBeenCalled()
  })

  it('does not scroll again when synchronizing a frame redirect URL', (t) => {
    stubNavigatorUserAgent(t, 'Mozilla/5.0 Gecko/20100101 Firefox/142.0')
    let dispatchNavigation = startStubNavigationListener(t)
    let eventController = new AbortController()
    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'replace',
      signal: eventController.signal,
      destination: {
        url: new URL('/redirected', window.location.origin).href,
      },
      info: {
        type: 'frame-redirect',
        resetScroll: 'after-transition',
        resetFocus: 'after-transition',
      },
      intercept,
    })

    dispatchNavigation(event)

    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
    eventController.abort()
  })

  it('leaves traversal restoration to the browser after frame reconciliation', async (t) => {
    let navigateListener: EventListener | undefined
    let [transitionFinished, resolveTransitionFinished] = withResolvers<void>()
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      transition: { finished: transitionFinished } as NavigationTransition,
      updateCurrentEntry() {},
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let [committed, resolveCommitted] = withResolvers<void>()
    let [finished, resolveFinished] = withResolvers<{ signal: AbortSignal }>()
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame() {
        return { signal: eventController.signal, committed, finished }
      },
    })

    let animationFrames = stubAnimationFrames(t)
    let [scrolled, resolveScrolled] = withResolvers<void>()
    let scroll = mock.fn(resolveScrolled)
    let intercept = mock.fn()
    let eventController = new AbortController()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'traverse',
      info: { resetScroll: true },
      signal: eventController.signal,
      destination: {
        url: new URL('/collection', window.location.origin).href,
        key: 'collection',
        getState: () => ({
          target: undefined,
          src: '/collection',
          resetScroll: true,
          $rmx: true,
        }),
      },
      scroll,
      intercept,
    })

    let adoptedStyleSheetCount = document.adoptedStyleSheets.length
    let startingDocumentHeight = document.documentElement.scrollHeight
    let startingViewportHeight = document.documentElement.clientHeight
    let startingMinHeight = getComputedStyle(document.documentElement).minHeight
    try {
      navigateListener?.(event)
      let interceptOptions = intercept.mock.calls[0]?.arguments[0]
      if (!interceptOptions?.handler) throw new Error('Expected navigation interception handler')
      let handlerSettled = false
      let handler = interceptOptions.handler().then(() => {
        handlerSettled = true
      })

      expect(interceptOptions.scroll).toBe('after-transition')
      expect(handlerSettled).toBe(false)
      expect(scroll).not.toHaveBeenCalled()
      expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
      let stylesheet = document.adoptedStyleSheets[adoptedStyleSheetCount]
      let htmlRule = stylesheet?.cssRules[0]
      if (!(htmlRule instanceof CSSStyleRule)) throw new Error('Expected html scroll state rule')
      expect(htmlRule.selectorText).toBe('html')
      expect(htmlRule.style.minHeight).toBe(`${startingDocumentHeight + startingViewportHeight}px`)
      expect(htmlRule.style.getPropertyPriority('min-height')).toBe('important')
      expect(htmlRule.style.overflowAnchor).toBe('none')
      expect(htmlRule.style.getPropertyPriority('overflow-anchor')).toBe('important')
      let bodyRule = stylesheet?.cssRules[1]
      if (!(bodyRule instanceof CSSStyleRule)) throw new Error('Expected body scroll state rule')
      expect(bodyRule.selectorText).toBe('body')
      expect(bodyRule.style.overflowAnchor).toBe('none')
      expect(bodyRule.style.getPropertyPriority('overflow-anchor')).toBe('important')

      resolveCommitted()
      await scrolled

      expect(handlerSettled).toBe(false)
      expect(scroll).toHaveBeenCalledTimes(1)

      resolveFinished({ signal: event.signal })
      await handler

      expect(scroll).toHaveBeenCalledTimes(1)
      expect(document.adoptedStyleSheets).toContain(stylesheet)
      resolveTransitionFinished()
      await transitionFinished
      // Scroll anchoring stays disabled while the page shrinks back to its own height.
      expect(getComputedStyle(document.documentElement).minHeight).toBe(startingMinHeight)
      expect(getComputedStyle(document.documentElement).overflowAnchor).toBe('none')
      expect(getComputedStyle(document.body).overflowAnchor).toBe('none')

      animationFrames.next()
      expect(document.adoptedStyleSheets).toContain(stylesheet)
      animationFrames.next()
      expect(document.adoptedStyleSheets).not.toContain(stylesheet)
    } finally {
      eventController.abort()
      controller.abort()
    }
  })

  it('removes traversal scroll styles as soon as the navigation fails', async (t) => {
    // Hold animation frames so stylesheet removal must happen when the failure settles.
    stubAnimationFrames(t)
    let dispatchNavigation = startStubNavigationListener(t)
    let adoptedStyleSheetCount = document.adoptedStyleSheets.length

    let transition = dispatchNavigation(
      createTraverseNavigateEvent({
        target: undefined,
        src: '/previous',
        resetScroll: true,
        $rmx: true,
      }),
    )
    expect(document.adoptedStyleSheets).toHaveLength(adoptedStyleSheetCount + 1)
    let stylesheet = document.adoptedStyleSheets[adoptedStyleSheetCount]

    await transition.runHandler()
    expect(document.adoptedStyleSheets).toContain(stylesheet)

    await transition.fail()

    expect(document.adoptedStyleSheets).not.toContain(stylesheet)
  })

  it('does not intercept anchors marked for document navigation', (t) => {
    let navigateMethodMock = mock.fn(() => ({ finished: Promise.resolve() }))
    let updateCurrentEntryMock = mock.fn()
    let stubNavigation = Object.assign(new EventTarget(), {
      currentEntry: window.navigation.currentEntry,
      navigate: navigateMethodMock,
      updateCurrentEntry: updateCurrentEntryMock,
    })
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)

    let anchor = document.createElement('a')
    anchor.href = '/login'
    anchor.setAttribute('data-rmx-document', '')
    document.body.append(anchor)
    anchor.addEventListener('click', (event) => event.preventDefault())

    let clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor.dispatchEvent(clickEvent)

    expect(navigateMethodMock).not.toHaveBeenCalled()
    expect(clickEvent.defaultPrevented).toBe(true)

    anchor.remove()
    controller.abort()
  })

  it('does not intercept navigations to a cross-origin destination', (t) => {
    let navigateListener: EventListener | undefined
    let navigateMethodMock = mock.fn(() => ({ finished: Promise.resolve() }))
    let updateCurrentEntryMock = mock.fn()
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      navigate: navigateMethodMock,
      updateCurrentEntry: updateCurrentEntryMock,
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') {
          navigateListener = listener
        }
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)

    let anchor = document.createElement('a')
    anchor.href = 'https://example.com/login'
    document.body.append(anchor)

    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'push',
      sourceElement: anchor,
      destination: {
        url: 'https://example.com/login',
        key: 'next',
        getState: () => undefined,
      },
      intercept,
    })

    navigateListener?.(event)

    expect(intercept).not.toHaveBeenCalled()

    anchor.remove()
    controller.abort()
  })

  it('does not intercept hash-only navigations', async (t) => {
    let reloadFrame = mock.fn(stubFrames.reloadFrame)
    let dispatchNavigation = startStubNavigationListener(t, { ...stubFrames, reloadFrame })
    let anchor = document.createElement('a')
    anchor.href = '#details'
    let intercept = mock.fn()

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: anchor.href,
        hashChange: true,
      }),
    )
    await transition.runHandler()
    await transition.succeed()

    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('finishes loading the destination when a hash navigation interrupts its frame load', async () => {
    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'pending-hash')
    let [started, resolveStarted] = withResolvers<AbortSignal>()
    let [pending, resolvePending] = withResolvers<void>()
    let requests = 0
    document.body.innerHTML = '<h1>Initial page</h1><a href="#details">Details</a>'

    let app = run({
      loadModule: mock.fn(),
      async resolveFrame(_src, options) {
        requests++
        if (requests === 1) {
          if (!options?.signal) throw new Error('Expected a navigation abort signal')
          resolveStarted(options.signal)
          await pending
        }
        return '<html><head></head><body><h1 id="details">Destination page</h1></body></html><!-- rmx:flush document -->'
      },
    })

    try {
      await app.ready()
      let interrupted = navigate(destination.href).catch(() => {})
      let firstSignal = await started
      expect(window.location.href).toBe(destination.href)
      expect(document.querySelector('h1')?.textContent).toBe('Initial page')

      let hashNavigation = waitForNavigationSuccess()
      document.querySelector('a')?.click()
      await hashNavigation
      resolvePending()
      await interrupted

      expect(firstSignal.aborted).toBe(true)
      expect(window.location.href).toBe(`${destination.href}#details`)
      expect(document.querySelector('h1')?.textContent).toBe('Destination page')
      expect(requests).toBe(2)

      await navigate('#other')
      expect(requests).toBe(2)
    } finally {
      resolvePending()
      app.dispose()
      window.history.replaceState(window.history.state, '', originalUrl)
    }
  })

  it('does not intercept download requests with filenames', async (t) => {
    let reloadFrame = mock.fn(stubFrames.reloadFrame)
    let dispatchNavigation = startStubNavigationListener(t, { ...stubFrames, reloadFrame })
    let anchor = document.createElement('a')
    anchor.href = '/report.csv'
    let intercept = mock.fn()

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: anchor.href,
        downloadRequest: 'report.csv',
      }),
    )
    await transition.runHandler()
    await transition.succeed()

    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('does not intercept download requests with empty filenames', async (t) => {
    let reloadFrame = mock.fn(stubFrames.reloadFrame)
    let dispatchNavigation = startStubNavigationListener(t, { ...stubFrames, reloadFrame })
    let anchor = document.createElement('a')
    anchor.href = '/report.csv'
    let intercept = mock.fn()

    let transition = dispatchNavigation(
      createAnchorNavigateEvent(anchor, {
        intercept,
        destinationUrl: anchor.href,
        downloadRequest: '',
      }),
    )
    await transition.runHandler()
    await transition.succeed()

    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('does not intercept anchors marked for download', (t) => {
    let navigateMethodMock = mock.fn(() => ({ finished: Promise.resolve() }))
    let updateCurrentEntryMock = mock.fn()
    let stubNavigation = Object.assign(new EventTarget(), {
      currentEntry: window.navigation.currentEntry,
      navigate: navigateMethodMock,
      updateCurrentEntry: updateCurrentEntryMock,
    })
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)

    let anchor = document.createElement('a')
    anchor.href = '/report.csv'
    anchor.setAttribute('download', '')
    document.body.append(anchor)
    anchor.addEventListener('click', (event) => event.preventDefault())

    let clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true })
    anchor.dispatchEvent(clickEvent)

    expect(navigateMethodMock).not.toHaveBeenCalled()
    expect(clickEvent.defaultPrevented).toBe(true)

    anchor.remove()
    controller.abort()
  })

  it('leaves noreferrer links to native navigation', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/public'
    anchor.rel = 'noopener NOREFERRER'
    let intercept = mock.fn()

    dispatchNavigation(
      createAnchorNavigateEvent(anchor, { intercept, destinationUrl: anchor.href }),
    )

    expect(intercept).not.toHaveBeenCalled()
  })

  it('leaves explicit link referrer policies to native navigation', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let anchor = document.createElement('a')
    anchor.href = '/public'
    anchor.referrerPolicy = 'origin'
    let intercept = mock.fn()

    dispatchNavigation(
      createAnchorNavigateEvent(anchor, { intercept, destinationUrl: anchor.href }),
    )

    expect(intercept).not.toHaveBeenCalled()
  })

  it('intercepts SVG anchors without exposing them as HTML origin elements', async (t) => {
    let reloadFrame = mock.fn((frame: FrameHandle, _options?: FrameNavigationOptions) =>
      stubFrames.reloadFrame(frame),
    )
    let namedFrame = { ...stubFrames.top, src: '/initial-frame' }
    let dispatchNavigation = startStubNavigationListener(t, {
      ...stubFrames,
      get: () => namedFrame,
      reloadFrame,
    })
    let anchor = document.createElementNS('http://www.w3.org/2000/svg', 'a')
    anchor.setAttribute('href', '/logo')
    anchor.setAttribute('data-rmx-src', '/logo-frame')
    anchor.setAttribute('data-rmx-target', 'details')
    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'push',
      signal: new AbortController().signal,
      sourceElement: anchor,
      destination: {
        url: new URL('/logo', window.location.origin).href,
        key: 'next',
        getState: () => undefined,
      },
      intercept,
      scroll() {},
    })

    let transition = dispatchNavigation(event)
    await transition.runHandler()
    await transition.succeed()

    expect(intercept).toHaveBeenCalledTimes(1)
    expect(reloadFrame).toHaveBeenCalledTimes(1)
    expect(reloadFrame.mock.calls[0]?.arguments[0]).toBe(namedFrame)
    expect(new URL(namedFrame.src, document.baseURI).pathname).toBe('/logo-frame')
    expect(reloadFrame.mock.calls[0]?.arguments[1]?.element).toBe(anchor)
  })

  it('intercepts anchors when sourceElement is a nested svg node', (t) => {
    let navigateListener: EventListener | undefined
    let navigateMethodMock = mock.fn(() => ({ finished: Promise.resolve() }))
    let updateCurrentEntryMock = mock.fn()
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      navigate: navigateMethodMock,
      updateCurrentEntry: updateCurrentEntryMock,
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') {
          navigateListener = listener
        }
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)

    let anchor = document.createElement('a')
    anchor.href = '/logo'
    let svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    let path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    svg.append(path)
    anchor.append(svg)

    let intercept = mock.fn()
    let eventController = new AbortController()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'push',
      signal: eventController.signal,
      sourceElement: path,
      destination: {
        url: new URL('/logo', window.location.origin).href,
        key: 'next',
        getState: () => undefined,
      },
      intercept,
    })

    navigateListener?.(event)

    expect(intercept).toHaveBeenCalledTimes(1)

    eventController.abort()
    controller.abort()
  })

  it('replaces marked anchor history before commit when supported', async () => {
    expect(typeof Reflect.get(window, 'NavigationPrecommitController')).toBe('function')

    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'replace-link')
    let reload = mock.fn(async (_options?: FrameNavigationOptions) => new AbortController().signal)
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) =>
        createReloadTransition(reload(options).then((signal) => ({ signal }))),
    })

    let anchor = document.createElement('a')
    anchor.href = destination.href
    anchor.setAttribute('data-rmx-history', 'replace')
    anchor.setAttribute('data-rmx-reset-focus', 'false')
    document.body.append(anchor)
    anchor.focus()

    let entryCountBeforeNavigation = window.navigation.entries().length
    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      anchor.click()
      await navigationSucceeded
      didNavigate = true

      let entryAfterNavigation = getCurrentNavigationEntry()
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation)
      expect(entryAfterNavigation.url).toBe(destination.href)
      expect(topFrame.src).toBe(destination.href)
      expect(reload).toHaveBeenCalledTimes(1)
      // The replacement navigation has no source element of its own.
      expect(reload.mock.calls[0]?.arguments[0]?.element).toBe(anchor)
      expect(reload.mock.calls[0]?.arguments[0]?.form).toBeUndefined()
      expect(document.activeElement).toBe(anchor)
    } finally {
      if (didNavigate) await navigate(originalUrl, { history: 'replace' })
      controller.abort()
    }
  })

  it('replaces marked anchor history without precommit support', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let originalUrl = window.location.href
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'replace-link')
    let reload = mock.fn(async (_options?: ResolveFrameOptions) => new AbortController().signal)
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) =>
        createReloadTransition(reload(options).then((signal) => ({ signal }))),
    })

    let anchor = document.createElement('a')
    anchor.href = destination.href
    anchor.setAttribute('data-rmx-history', 'replace')
    anchor.setAttribute('data-rmx-reset-focus', 'false')
    document.body.append(anchor)
    anchor.focus()

    let entryCountBeforeNavigation = window.navigation.entries().length
    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      anchor.click()
      await navigationSucceeded
      didNavigate = true

      let entryAfterNavigation = getCurrentNavigationEntry()
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation)
      expect(entryAfterNavigation.url).toBe(destination.href)
      expect(topFrame.src).toBe(destination.href)
      expect(reload).toHaveBeenCalledTimes(1)
      expect(document.activeElement).toBe(anchor)
    } finally {
      if (didNavigate) await navigate(originalUrl, { history: 'replace' })
      controller.abort()
    }
  })

  it('replaces the entry of a push navigation that a link click interrupts before it renders', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted')
    let interruptingUrl = new URL(originalUrl)
    interruptingUrl.searchParams.set('frame-navigation', 'interrupting')
    let topFrame = { src: originalUrl } as FrameHandle
    let { reloadFrame, started } = stubReloadFrameInterruptedAt(interruptedUrl.href)
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame,
    })

    let interrupted = document.createElement('a')
    interrupted.href = interruptedUrl.href
    let interrupting = document.createElement('a')
    interrupting.href = interruptingUrl.href
    document.body.append(interrupted, interrupting)

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      interrupted.click()
      await started
      expect(window.navigation.currentEntry?.url).toBe(interruptedUrl.href)

      let navigationSucceeded = waitForNavigationSuccess()
      interrupting.click()
      await navigationSucceeded

      expect(window.navigation.currentEntry?.url).toBe(interruptingUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)

      await window.navigation.back().finished
      expect(window.navigation.currentEntry?.url).toBe(originalUrl)
      await window.navigation.forward().finished
    } finally {
      interrupted.remove()
      interrupting.remove()
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('replaces the entry of a push navigation that navigate() interrupts before it renders', async () => {
    expect(typeof Reflect.get(window, 'NavigationPrecommitController')).toBe('function')

    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted')
    let interruptingUrl = new URL(originalUrl)
    interruptingUrl.searchParams.set('frame-navigation', 'interrupting')
    let topFrame = { src: originalUrl } as FrameHandle
    let { reloadFrame, started } = stubReloadFrameInterruptedAt(interruptedUrl.href)
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame,
    })

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      void navigate(interruptedUrl.href).catch(() => {})
      await started
      expect(window.navigation.currentEntry?.url).toBe(interruptedUrl.href)

      // The interrupting navigation is redirected before it commits, so its promise still settles.
      await navigate(interruptingUrl.href)

      expect(window.navigation.currentEntry?.url).toBe(interruptingUrl.href)
      expect(topFrame.src).toBe(interruptingUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)

      await window.navigation.back().finished
      expect(window.navigation.currentEntry?.url).toBe(originalUrl)
      await window.navigation.forward().finished
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('replaces an unrendered push interrupted from currententrychange', async () => {
    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted-at-commit')
    let interruptingUrl = new URL(originalUrl)
    interruptingUrl.searchParams.set('frame-navigation', 'interrupting-at-commit')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: () => createReloadTransition({ signal: new AbortController().signal }),
    })

    let interrupting: Promise<void> | undefined
    window.navigation.addEventListener(
      'currententrychange',
      (event) => {
        if (
          event.navigationType === 'push' &&
          window.navigation.currentEntry?.url === interruptedUrl.href
        ) {
          interrupting = navigate(interruptingUrl.href)
        }
      },
      { signal: controller.signal },
    )

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      await navigate(interruptedUrl.href).catch(() => {})
      expect(interrupting).toBeDefined()
      await interrupting

      expect(window.navigation.currentEntry?.url).toBe(interruptingUrl.href)
      expect(topFrame.src).toBe(interruptingUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)

      await window.navigation.back().finished
      expect(window.navigation.currentEntry?.url).toBe(originalUrl)
      await window.navigation.forward().finished
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('replaces the entry of a replace navigation that navigate() interrupts before it renders', async () => {
    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted-replace')
    let interruptingUrl = new URL(originalUrl)
    interruptingUrl.searchParams.set('frame-navigation', 'interrupting-replace')
    let topFrame = { src: originalUrl } as FrameHandle
    let { reloadFrame, started } = stubReloadFrameInterruptedAt(interruptedUrl.href)
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame,
    })

    let entryCountBeforeNavigation = window.navigation.entries().length
    let entryKeyBeforeNavigation = window.navigation.currentEntry?.key
    try {
      void navigate(interruptedUrl.href, { history: 'replace' }).catch(() => {})
      await started
      expect(window.navigation.currentEntry?.url).toBe(interruptedUrl.href)

      await navigate(interruptingUrl.href)

      expect(window.navigation.currentEntry?.url).toBe(interruptingUrl.href)
      expect(window.navigation.currentEntry?.key).toBe(entryKeyBeforeNavigation)
      expect(topFrame.src).toBe(interruptingUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('replaces the entry of a replace navigation that fails before it renders', async () => {
    let originalUrl = window.location.href
    let failedUrl = new URL(originalUrl)
    failedUrl.searchParams.set('frame-navigation', 'failed-replace')
    let recoveryUrl = new URL(originalUrl)
    recoveryUrl.searchParams.set('frame-navigation', 'recovery-after-failed-replace')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame(frame, options) {
        let signal = options?.signal ?? new AbortController().signal
        if (frame.src === failedUrl.href) {
          return createReloadTransition(Promise.reject(new Error('Failed to load page')))
        }
        return createReloadTransition({ signal })
      },
    })

    let entryCountBeforeNavigation = window.navigation.entries().length
    let entryKeyBeforeNavigation = window.navigation.currentEntry?.key
    try {
      await navigate(failedUrl.href, { history: 'replace' }).catch(() => {})
      expect(window.navigation.currentEntry?.url).toBe(failedUrl.href)

      await navigate(recoveryUrl.href)

      expect(window.navigation.currentEntry?.url).toBe(recoveryUrl.href)
      expect(window.navigation.currentEntry?.key).toBe(entryKeyBeforeNavigation)
      expect(topFrame.src).toBe(recoveryUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('replaces an unrendered replace interrupted from currententrychange', async () => {
    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted-replace-at-commit')
    let interruptingUrl = new URL(originalUrl)
    interruptingUrl.searchParams.set('frame-navigation', 'interrupting-replace-at-commit')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: () => createReloadTransition({ signal: new AbortController().signal }),
    })

    let interrupting: Promise<void> | undefined
    window.navigation.addEventListener(
      'currententrychange',
      (event) => {
        if (
          event.navigationType === 'replace' &&
          window.navigation.currentEntry?.url === interruptedUrl.href
        ) {
          interrupting = navigate(interruptingUrl.href)
        }
      },
      { signal: controller.signal },
    )

    let entryCountBeforeNavigation = window.navigation.entries().length
    let entryKeyBeforeNavigation = window.navigation.currentEntry?.key
    try {
      await navigate(interruptedUrl.href, { history: 'replace' }).catch(() => {})
      expect(interrupting).toBeDefined()
      await interrupting

      expect(window.navigation.currentEntry?.url).toBe(interruptingUrl.href)
      expect(window.navigation.currentEntry?.key).toBe(entryKeyBeforeNavigation)
      expect(topFrame.src).toBe(interruptingUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('tracks multiple unrendered entries across push, back, replace, and forward', async () => {
    let originalUrl = window.location.href
    let failedPushUrl = new URL(originalUrl)
    failedPushUrl.searchParams.set('frame-navigation', 'multi-unrendered-push')
    let failedReplaceUrl = new URL(originalUrl)
    failedReplaceUrl.searchParams.set('frame-navigation', 'multi-unrendered-replace')
    let recoveryUrl = new URL(originalUrl)
    recoveryUrl.searchParams.set('frame-navigation', 'multi-unrendered-recovery')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (frame) => {
        if (frame.src === failedPushUrl.href || frame.src === failedReplaceUrl.href) {
          let failed = Promise.reject(new Error('Reload failed'))
          return createReloadTransition(failed)
        }
        return createReloadTransition({ signal: new AbortController().signal })
      },
    })

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      // 1. Push a new entry whose reload fails (leaves forward entry e1 unrendered).
      await expect(navigate(failedPushUrl.href)).rejects.toThrow('Reload failed')
      let failedPushKey = window.navigation.currentEntry?.key
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)

      // 2. Traverse back to e0, then fail a replace on e0 (also unrendered).
      await window.navigation.back().finished
      await expect(navigate(failedReplaceUrl.href, { history: 'replace' })).rejects.toThrow(
        'Reload failed',
      )

      // 3. Traverse forward to e1 (still unrendered) and push recoveryUrl -> must replace e1.
      await expect(window.navigation.forward().finished).rejects.toThrow('Reload failed')
      expect(window.navigation.currentEntry?.key).toBe(failedPushKey)

      await navigate(recoveryUrl.href)

      expect(window.navigation.currentEntry?.url).toBe(recoveryUrl.href)
      expect(window.navigation.currentEntry?.key).toBe(failedPushKey)
      expect(topFrame.src).toBe(recoveryUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)
    } finally {
      if (window.navigation.entries().length > entryCountBeforeNavigation) {
        await window.navigation.back().finished?.catch(() => {})
      }
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' }).catch(() => {})
      }
      controller.abort()
    }
  })

  it('clears an unrendered marker when updateUrl() replaces the entry before a push', async () => {
    let originalUrl = window.location.href
    let brokenUrl = new URL(originalUrl)
    brokenUrl.searchParams.set('frame-navigation', 'broken-replace-before-update-url')
    let recoveredUrl = new URL(originalUrl)
    recoveredUrl.searchParams.set('frame-navigation', 'recovered-via-update-url')
    let nextUrl = new URL(originalUrl)
    nextUrl.searchParams.set('frame-navigation', 'next-after-update-url')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (frame) => {
        if (frame.src === brokenUrl.href) {
          return createReloadTransition(Promise.reject(new Error('Reload failed')))
        }
        return createReloadTransition({ signal: new AbortController().signal })
      },
    })

    let entryIndexBeforeNavigation = window.navigation.currentEntry!.index
    try {
      await expect(navigate(brokenUrl.href, { history: 'replace' })).rejects.toThrow(
        'Reload failed',
      )

      let updateSignal = await updateUrl(recoveredUrl.href)
      expect(updateSignal.aborted).toBe(false)
      expect(window.navigation.currentEntry?.url).toBe(recoveredUrl.href)

      await navigate(nextUrl.href)

      expect(window.navigation.currentEntry?.url).toBe(nextUrl.href)
      expect(window.navigation.currentEntry?.index).toBe(entryIndexBeforeNavigation + 1)
      expect(window.navigation.entries()[entryIndexBeforeNavigation]?.url).toBe(recoveredUrl.href)
    } finally {
      if (window.navigation.currentEntry!.index > entryIndexBeforeNavigation) {
        await window.navigation.back().finished?.catch(() => {})
      }
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' }).catch(() => {})
      }
      controller.abort()
    }
  })

  it('replaces a failed replace entry without precommit support', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let originalUrl = window.location.href
    let failedUrl = new URL(originalUrl)
    failedUrl.searchParams.set('frame-navigation', 'failed-replace-no-precommit')
    let recoveryUrl = new URL(originalUrl)
    recoveryUrl.searchParams.set('frame-navigation', 'recovery-after-failed-replace-no-precommit')
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (frame) => {
        if (frame.src === failedUrl.href) {
          return createReloadTransition(Promise.reject(new Error('Reload failed')))
        }
        return createReloadTransition({ signal: new AbortController().signal })
      },
    })

    let entryIndexBeforeNavigation = window.navigation.currentEntry!.index
    let entryKeyBeforeNavigation = window.navigation.currentEntry?.key
    try {
      await expect(navigate(failedUrl.href, { history: 'replace' })).rejects.toThrow(
        'Reload failed',
      )

      let navigationSucceeded = waitForNavigationSuccess()
      await navigate(recoveryUrl.href).catch(() => {})
      await navigationSucceeded

      expect(window.navigation.currentEntry?.url).toBe(recoveryUrl.href)
      expect(window.navigation.currentEntry?.key).toBe(entryKeyBeforeNavigation)
      expect(window.navigation.currentEntry?.index).toBe(entryIndexBeforeNavigation)
      expect(topFrame.src).toBe(recoveryUrl.href)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' }).catch(() => {})
      }
      controller.abort()
    }
  })

  it('does not reload a navigation superseded while updating its history state', async () => {
    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted-state-update')
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'successor-state-update')
    let topFrame = { src: originalUrl } as FrameHandle
    let reloads: { src: string; aborted: boolean | undefined }[] = []
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame(frame, options) {
        reloads.push({ src: frame.src, aborted: options?.signal?.aborted })
        return createReloadTransition({ signal: new AbortController().signal })
      },
    })

    let successor: Promise<void> | undefined
    window.navigation.addEventListener(
      'currententrychange',
      (event) => {
        if (
          event.navigationType === null &&
          window.navigation.currentEntry?.url === interruptedUrl.href
        ) {
          successor = navigate(destination.href)
        }
      },
      { signal: controller.signal },
    )

    try {
      await navigate(interruptedUrl.href).catch(() => {})
      expect(successor).toBeDefined()
      await successor

      expect(reloads).toEqual([{ src: destination.href, aborted: false }])
      expect(topFrame.src).toBe(destination.href)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('does not reload a navigation superseded during its state update without precommit', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let originalUrl = window.location.href
    let interruptedUrl = new URL(originalUrl)
    interruptedUrl.searchParams.set('frame-navigation', 'interrupted-state-without-precommit')
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'successor-state-without-precommit')
    let topFrame = { src: originalUrl } as FrameHandle
    let reloads: { src: string; aborted: boolean | undefined }[] = []
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame(frame, options) {
        reloads.push({ src: frame.src, aborted: options?.signal?.aborted })
        return createReloadTransition({ signal: new AbortController().signal })
      },
    })

    let successor: Promise<void> | undefined
    window.navigation.addEventListener(
      'currententrychange',
      (event) => {
        if (
          event.navigationType === null &&
          window.navigation.currentEntry?.url === interruptedUrl.href
        ) {
          successor = waitForNavigationSuccess()
          void navigate(destination.href).catch(() => {})
        }
      },
      { signal: controller.signal },
    )

    try {
      await navigate(interruptedUrl.href).catch(() => {})
      expect(successor).toBeDefined()
      await successor

      expect(reloads).toEqual([{ src: destination.href, aborted: false }])
      expect(topFrame.src).toBe(destination.href)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('reuses an unrendered history slot across repeated interruptions', async () => {
    let originalUrl = window.location.href
    let firstUrl = new URL(originalUrl)
    firstUrl.searchParams.set('frame-navigation', 'first-pending')
    let secondUrl = new URL(originalUrl)
    secondUrl.searchParams.set('frame-navigation', 'second-pending')
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'finally-rendered')
    let [firstStarted, resolveFirstStarted] = withResolvers<void>()
    let [secondStarted, resolveSecondStarted] = withResolvers<void>()
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame(frame, options) {
        let signal = options?.signal ?? new AbortController().signal
        if (frame.src !== firstUrl.href && frame.src !== secondUrl.href) {
          return createReloadTransition({ signal })
        }
        if (frame.src === firstUrl.href) resolveFirstStarted()
        else resolveSecondStarted()
        return createReloadTransition(
          new Promise<StubFrameReloadResult>((resolve) =>
            signal.addEventListener('abort', () => resolve({ signal }), { once: true }),
          ),
        )
      },
    })

    let entryCount = window.navigation.entries().length
    try {
      let first = navigate(firstUrl.href).catch(() => {})
      await firstStarted
      let second = navigate(secondUrl.href).catch(() => {})
      await secondStarted
      await navigate(destination.href)
      await Promise.all([first, second])

      expect(window.navigation.entries()).toHaveLength(entryCount + 1)
      expect(window.location.href).toBe(destination.href)
      expect(topFrame.src).toBe(destination.href)
      await window.navigation.back().finished
      expect(window.location.href).toBe(originalUrl)
      await window.navigation.forward().finished
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('preserves a rendered page in history before its response stream finishes', async (t) => {
    let originalUrl = window.location.href
    let streamedUrl = new URL(originalUrl)
    streamedUrl.searchParams.set('frame-navigation', 'streamed-page')
    let destination = new URL(originalUrl)
    destination.searchParams.set('frame-navigation', 'after-streamed-page')
    let [committed, resolveCommitted] = withResolvers<void>()
    let streamDelivered = false
    let stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            '<html><head></head><body><h1>Streamed page</h1></body></html><!-- rmx:flush document -->',
          ),
        )
      },
    })
    document.body.innerHTML = '<h1>Initial page</h1>'
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src) {
        if (src === streamedUrl.href && !streamDelivered) {
          streamDelivered = true
          return stream
        }
        let title = src === streamedUrl.href ? 'Streamed page' : 'Final page'
        return `<html><head></head><body><h1>${title}</h1></body></html><!-- rmx:flush document -->`
      },
    })
    let observer = new AbortController()
    window.navigation.addEventListener(
      'navigate',
      (event) => {
        if (event.destination.url !== streamedUrl.href || streamDelivered) return
        let scroll = event.scroll.bind(event)
        t.mock.method(event, 'scroll', () => {
          scroll()
          resolveCommitted()
        })
      },
      { signal: observer.signal },
    )

    try {
      await app.ready()
      let entryCount = window.navigation.entries().length
      let finished = false
      let first = navigate(streamedUrl.href).then(
        () => {
          finished = true
        },
        () => {},
      )
      await committed
      expect(document.querySelector('h1')?.textContent).toBe('Streamed page')
      expect(finished).toBe(false)

      await navigate(destination.href)
      await first
      expect(document.querySelector('h1')?.textContent).toBe('Final page')
      expect(window.navigation.entries()).toHaveLength(entryCount + 2)

      await window.navigation.back().finished
      expect(window.location.href).toBe(streamedUrl.href)
      expect(document.querySelector('h1')?.textContent).toBe('Streamed page')
      await window.navigation.forward().finished
    } finally {
      observer.abort()
      app.dispose()
      window.history.replaceState(window.history.state, '', originalUrl)
    }
  })

  it('replaces the navigation URL when the top frame reload follows a redirect', async () => {
    let originalUrl = window.location.href
    let requestedUrl = new URL(originalUrl)
    requestedUrl.searchParams.set('frame-navigation', 'requested')
    let redirectedUrl = new URL(originalUrl)
    redirectedUrl.searchParams.set('frame-navigation', 'redirected')
    let topFrame = { src: '' } as FrameHandle
    let shouldRedirect = true
    let reloadFrame = mock.fn(() => {
      if (shouldRedirect) {
        shouldRedirect = false
        return createReloadTransition({
          signal: new AbortController().signal,
          redirectedTo: redirectedUrl.href,
        })
      }
      return createReloadTransition({ signal: new AbortController().signal })
    })
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame,
    })

    let input = document.createElement('input')
    document.body.append(input)
    input.focus()

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      let redirected = waitForNavigationUrl(redirectedUrl.href)
      void navigate(requestedUrl.href, { resetFocus: false }).catch(() => {})
      await redirected
      expect(document.activeElement).toBe(input)

      expect(reloadFrame).toHaveBeenCalledTimes(1)
      expect(topFrame.src).toBe(redirectedUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)
      expect(window.navigation.currentEntry?.url).toBe(redirectedUrl.href)
      expect(window.navigation.currentEntry?.getState()).toEqual({
        target: undefined,
        src: redirectedUrl.href,
        resetScroll: 'after-transition',
        resetFocus: 'manual',
        $rmx: true,
      })

      await window.navigation.back().finished
      expect(topFrame.src).toBe(originalUrl)
      expect(document.activeElement).toBe(document.body)
      input.focus()

      await window.navigation.forward().finished
      expect(document.activeElement).toBe(document.body)
      expect(window.navigation.currentEntry?.url).toBe(redirectedUrl.href)
      expect(topFrame.src).toBe(redirectedUrl.href)
      expect(reloadFrame).toHaveBeenCalledTimes(3)
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })

  it('does not replace the navigation URL when a non-top frame reload follows a redirect', async () => {
    let originalUrl = window.location.href
    let navigationUrl = new URL(originalUrl)
    navigationUrl.searchParams.set('frame-navigation', 'named')
    let requestedFrameUrl = new URL('/requested-frame', originalUrl)
    let redirectedFrameUrl = new URL('/redirected-frame', originalUrl)
    let topFrame = { src: originalUrl } as FrameHandle
    let childFrame = { src: '' } as FrameHandle
    let reloadFrame = mock.fn((frame: FrameHandle) =>
      createReloadTransition({
        signal: new AbortController().signal,
        redirectedTo: frame === childFrame ? redirectedFrameUrl.href : undefined,
      }),
    )
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => childFrame,
      reloadFrame,
    })

    let entryCountBeforeNavigation = window.navigation.entries().length
    try {
      let navigated = waitForNextNavigation()
      void navigate(navigationUrl.href, {
        src: requestedFrameUrl.href,
        target: 'details',
      }).catch(() => {})
      await navigated

      expect(reloadFrame).toHaveBeenCalledTimes(1)
      expect(childFrame.src).toBe(requestedFrameUrl.href)
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeNavigation + 1)
      expect(window.navigation.currentEntry?.url).toBe(navigationUrl.href)
      expect(window.navigation.currentEntry?.getState()).toEqual({
        target: 'details',
        src: requestedFrameUrl.href,
        resetScroll: 'after-transition',
        resetFocus: 'after-transition',
        $rmx: true,
      })
    } finally {
      if (window.location.href !== originalUrl) {
        await navigate(originalUrl, { history: 'replace' })
      }
      controller.abort()
    }
  })
})

describe('frame navigation sources', () => {
  function setup(t: TestContext) {
    let topFrame = { src: window.location.href } as FrameHandle
    let namedFrame = { src: '/initial-frame' } as FrameHandle
    let reloadFrame = mock.fn((_frame: FrameHandle) =>
      createReloadTransition({ signal: new AbortController().signal }),
    )
    let dispatch = startStubNavigationListener(t, {
      top: topFrame,
      get: (name) => (name === 'details' ? namedFrame : undefined),
      reloadFrame,
    })
    let anchor = document.createElement('a')
    anchor.href = new URL('/destination', window.location.href).href
    anchor.setAttribute('data-rmx-target', 'details')
    let intercept = mock.fn()
    let event = createAnchorNavigateEvent(anchor, {
      destinationUrl: anchor.href,
      intercept,
    })
    return { topFrame, namedFrame, reloadFrame, dispatch, anchor, intercept, event }
  }

  async function expectDocumentNavigation(
    t: TestContext,
    src: string,
    target: string | null = 'details',
  ) {
    let { anchor, event, dispatch, intercept, reloadFrame, topFrame, namedFrame } = setup(t)
    anchor.setAttribute('data-rmx-src', src)
    if (target === null) anchor.removeAttribute('data-rmx-target')
    else anchor.setAttribute('data-rmx-target', target)
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
    expect(topFrame.src).toBe(window.location.href)
    expect(namedFrame.src).toBe('/initial-frame')
  }

  it('leaves cross-origin named-frame link sources to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'https://frames.example/partial')
  })

  it('leaves protocol-relative cross-origin sources to document navigation', async (t) => {
    await expectDocumentNavigation(t, '//frames.example/partial')
  })

  it('leaves malformed named-frame sources to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'https://[')
  })

  it('leaves cross-origin sources without a target to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'https://frames.example/partial', null)
  })

  it('leaves malformed sources with a missing target to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'https://[', 'missing')
  })

  it('leaves data URL frame sources to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'data:text/html,<p>Frame</p>')
  })

  it('leaves javascript URL frame sources to document navigation', async (t) => {
    await expectDocumentNavigation(t, 'javascript:void(0)')
  })

  it('checks relative named-frame sources against the document base URL', async (t) => {
    let base = document.createElement('base')
    base.href = 'https://frames.example/partials/'
    document.head.prepend(base)
    t.after(() => base.remove())
    await expectDocumentNavigation(t, 'details')
  })

  it('preserves same-origin relative sources for custom frame resolvers', async (t) => {
    let { anchor, event, dispatch, intercept, reloadFrame, topFrame, namedFrame } = setup(t)
    let base = document.createElement('base')
    base.href = new URL('/partials/', window.location.href).href
    document.head.prepend(base)
    t.after(() => base.remove())
    anchor.setAttribute('data-rmx-src', '../details?tab=one#summary')
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).toHaveBeenCalledTimes(1)
    expect(reloadFrame.mock.calls[0]?.arguments[0]).toBe(namedFrame)
    expect(namedFrame.src).toBe('../details?tab=one#summary')
    expect(topFrame.src).toBe(anchor.href)
  })

  it('uses the public destination when the top frame ignores a source override', async (t) => {
    let { anchor, event, dispatch, intercept, topFrame, namedFrame } = setup(t)
    anchor.removeAttribute('data-rmx-target')
    anchor.setAttribute('data-rmx-src', '/partial')
    let events: NavigationEvent[] = []
    window.addEventListener('rmx:navigation', (event) => events.push(event), { signal: t.signal })
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).toHaveBeenCalledTimes(1)
    expect(topFrame.src).toBe(anchor.href)
    expect(events[0]?.frameSrc).toBe(topFrame.src)
    expect(namedFrame.src).toBe('/initial-frame')
  })

  it('leaves links with a missing named target to document navigation', async (t) => {
    let { anchor, event, dispatch, intercept, reloadFrame, topFrame, namedFrame } = setup(t)
    anchor.setAttribute('data-rmx-target', 'missing')
    anchor.setAttribute('data-rmx-src', '/partial')
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
    expect(topFrame.src).toBe(window.location.href)
    expect(namedFrame.src).toBe('/initial-frame')
  })

  it('reloads the destination document when traversing to a missing named target', async (t) => {
    let navigateListener: EventListener | undefined
    let reload = mock.fn()
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      transition: { finished: Promise.resolve() } as NavigationTransition,
      updateCurrentEntry() {},
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
      reload,
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let topFrame = { src: window.location.href } as FrameHandle
    let reloadFrame = mock.fn(() =>
      createReloadTransition({ signal: new AbortController().signal }),
    )
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => undefined,
      reloadFrame,
    })

    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'traverse',
      signal: new AbortController().signal,
      destination: {
        url: new URL('/previous', window.location.origin).href,
        key: 'previous',
        getState: () => ({
          target: 'missing',
          src: '/previous-frame',
          resetScroll: false,
          $rmx: true,
        }),
      },
      intercept,
    })

    navigateListener?.(event)
    expect(intercept).toHaveBeenCalledTimes(1)
    let interceptOptions = intercept.mock.calls[0]?.arguments[0]
    expect(interceptOptions?.scroll).toBe('manual')
    await interceptOptions?.handler?.()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(reload.mock.calls[0]?.arguments[0]).toEqual({ info: 'remix-document-reload' })
    expect(reloadFrame).not.toHaveBeenCalled()
    controller.abort()
  })

  it('reloads the destination document when traversal restores an unsafe frame source', async (t) => {
    let navigateListener: EventListener | undefined
    let reload = mock.fn()
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      transition: { finished: Promise.resolve() } as NavigationTransition,
      updateCurrentEntry() {},
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
      reload,
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let reloadFrame = mock.fn(() =>
      createReloadTransition({ signal: new AbortController().signal }),
    )
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: { src: window.location.href } as FrameHandle,
      get: () => stubFrame,
      reloadFrame,
    })

    let intercept = mock.fn()
    let event = Object.assign(new Event('navigate'), {
      canIntercept: true,
      navigationType: 'traverse',
      signal: new AbortController().signal,
      destination: {
        url: new URL('/previous', window.location.origin).href,
        key: 'previous',
        getState: () => ({
          target: 'details',
          src: 'https://frames.example/partial',
          resetScroll: true,
          $rmx: true,
        }),
      },
      intercept,
    })

    navigateListener?.(event)
    let interceptOptions = intercept.mock.calls[0]?.arguments[0]
    expect(interceptOptions?.scroll).toBe('manual')
    await interceptOptions?.handler?.()

    expect(reload).toHaveBeenCalledTimes(1)
    expect(reloadFrame).not.toHaveBeenCalled()
    controller.abort()
  })

  it('checks sources supplied by programmatic navigate calls', async (t) => {
    let { anchor, dispatch, intercept, reloadFrame } = setup(t)
    stubGlobalMethod(
      t,
      'navigation',
      'navigate',
      (href: string, options: NavigationNavigateOptions) => {
        let event = createAnchorNavigateEvent(anchor, { destinationUrl: href, intercept })
        Object.assign(event, {
          sourceElement: null,
          destination: { url: href, getState: () => options.state },
        })
        let transition = dispatch(event)
        return { finished: transition.runHandler().then(() => transition.succeed()) }
      },
    )
    await navigate(anchor.href, { src: 'https://frames.example/partial' })
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('leaves programmatic navigations with a missing named target to document navigation', async (t) => {
    let { anchor, dispatch, intercept, reloadFrame } = setup(t)
    stubGlobalMethod(
      t,
      'navigation',
      'navigate',
      (href: string, options: NavigationNavigateOptions) => {
        let event = createAnchorNavigateEvent(anchor, { destinationUrl: href, intercept })
        Object.assign(event, {
          sourceElement: null,
          destination: { url: href, getState: () => options.state },
        })
        let transition = dispatch(event)
        return { finished: transition.runHandler().then(() => transition.succeed()) }
      },
    )
    await navigate(anchor.href, { target: 'missing' })
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('does not reconcile unsafe frame sources restored from navigation history', async (t) => {
    let { event, anchor, dispatch, intercept, reloadFrame } = setup(t)
    Object.assign(event, {
      navigationType: 'traverse',
      sourceElement: null,
      destination: {
        url: anchor.href,
        getState: () => ({
          target: 'details',
          src: 'https://frames.example/partial',
          resetScroll: true,
          $rmx: true,
        }),
      },
    })
    let transition = dispatch(event)
    await transition.succeed()
    expect(intercept).toHaveBeenCalledTimes(1)
    expect(intercept.mock.calls[0]?.arguments[0]?.scroll).toBe('manual')
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('checks form sources before intercepting a POST submission', async (t) => {
    let { anchor, dispatch, intercept, reloadFrame } = setup(t)
    let form = document.createElement('form')
    form.action = anchor.href
    form.method = 'post'
    form.setAttribute('data-rmx-target', 'details')
    form.setAttribute('data-rmx-src', 'https://frames.example/partial')
    let event = createFormNavigateEvent(form, { destinationUrl: form.action, intercept })
    Object.assign(event, { scroll() {} })
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })

  it('checks GET form sources overridden by the submitter', async (t) => {
    let { anchor, dispatch, intercept, reloadFrame } = setup(t)
    let form = document.createElement('form')
    form.action = anchor.href
    form.setAttribute('data-rmx-target', 'details')
    form.setAttribute('data-rmx-src', '/partial')
    let button = document.createElement('button')
    button.setAttribute('data-rmx-src', 'https://frames.example/partial')
    form.append(button)
    document.body.append(form)
    t.after(() => form.remove())
    let event = createFormNavigateEvent(form, {
      destinationUrl: form.action,
      submitter: button,
      intercept,
    })
    Object.assign(event, { scroll() {} })
    let transition = dispatch(event)
    await transition.runHandler()
    await transition.succeed()
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
  })
})

describe('form navigation', () => {
  afterEach(() => {
    document.body.textContent = ''
  })

  it('replaces same-location POST submission history before commit when supported', async (t) => {
    expect(typeof Reflect.get(window, 'NavigationPrecommitController')).toBe('function')

    let reload = mock.fn(async (_options?: FrameNavigationOptions) => ({
      signal: new AbortController().signal,
    }))
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    t.after(() => controller.abort())
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) => createReloadTransition(reload(options)),
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'post'
    form.setAttribute('data-rmx-reset-focus', 'false')
    let input = document.createElement('input')
    input.name = 'displayName'
    input.value = 'Ada'
    form.append(input)
    document.body.append(form)
    input.focus()

    let entryBeforeSubmission = getCurrentNavigationEntry()
    let entryCountBeforeSubmission = window.navigation.entries().length
    let navigationSucceeded = waitForNavigationSuccess()
    form.requestSubmit()
    await navigationSucceeded
    expect(document.activeElement).toBe(input)

    let entryAfterSubmission = getCurrentNavigationEntry()
    expect(window.navigation.entries()).toHaveLength(entryCountBeforeSubmission)
    expect(entryAfterSubmission.url).toBe(entryBeforeSubmission.url)
    expect(reload.mock.calls[0]?.arguments[0]?.method).toBe('post')
    expect(reload.mock.calls[0]?.arguments[0]?.formData?.get('displayName')).toBe('Ada')
    expect(reload.mock.calls[0]?.arguments[0]?.element).toBe(form)
    expect(reload.mock.calls[0]?.arguments[0]?.form).toBe(form)
  })

  it('replays same-location POST submissions as replace navigations without precommit support', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let reload = mock.fn(async (_options?: FrameNavigationOptions) => ({
      signal: new AbortController().signal,
    }))
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    t.after(() => controller.abort())
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) => createReloadTransition(reload(options)),
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'post'
    form.setAttribute('data-rmx-reset-focus', 'false')
    let input = document.createElement('input')
    input.name = 'displayName'
    input.value = 'Ada'
    form.append(input)
    document.body.append(form)
    input.focus()

    let entryBeforeSubmission = getCurrentNavigationEntry()
    let entryCountBeforeSubmission = window.navigation.entries().length
    let navigationSucceeded = waitForNavigationSuccess()
    form.requestSubmit()
    await navigationSucceeded
    expect(document.activeElement).toBe(input)

    let entryAfterSubmission = getCurrentNavigationEntry()
    expect(window.navigation.entries()).toHaveLength(entryCountBeforeSubmission)
    expect(entryAfterSubmission.url).toBe(entryBeforeSubmission.url)
    expect(reload.mock.calls[0]?.arguments[0]?.method).toBe('post')
    expect(reload.mock.calls[0]?.arguments[0]?.formData?.get('displayName')).toBe('Ada')
    expect(reload.mock.calls[0]?.arguments[0]?.element).toBe(form)
    expect(reload.mock.calls[0]?.arguments[0]?.form).toBe(form)
  })

  it('replays a POST submission in the frame selected before cancelling it', async (t) => {
    stubGlobalField(t, 'NavigationPrecommitController', undefined)

    let topFrame = { src: '' } as FrameHandle
    let namedFrame = { src: '' } as FrameHandle
    let lookupCount = 0
    let getNamedFrame = mock.fn(
      () => (++lookupCount === 1 ? namedFrame : undefined) as FrameHandle | undefined,
    )
    let reloadFrame = mock.fn((_frame: FrameHandle, _options?: ResolveFrameOptions) =>
      createReloadTransition({ signal: new AbortController().signal }),
    )
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get(name) {
        expect(name).toBe('account')
        return getNamedFrame()
      },
      reloadFrame,
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'post'
    form.setAttribute('data-rmx-target', 'account')
    let input = document.createElement('input')
    input.name = 'displayName'
    input.value = 'Ada'
    form.append(input)
    document.body.append(form)

    let navigationSucceeded = waitForNavigationSuccess()
    form.requestSubmit()
    await navigationSucceeded

    expect(getNamedFrame).toHaveBeenCalledTimes(1)
    expect(reloadFrame).toHaveBeenCalledTimes(1)
    expect(reloadFrame.mock.calls[0]?.arguments[0]).toBe(namedFrame)
    let options = reloadFrame.mock.calls[0]?.arguments[1]
    expect(options?.method).toBe('post')
    expect(options?.formData?.get('displayName')).toBe('Ada')
    expect(topFrame.src).toBe(window.location.href)
    controller.abort()
  })

  it('pushes same-location POST history when data-rmx-history is push', async () => {
    let reload = mock.fn(async (_options?: ResolveFrameOptions) => new AbortController().signal)
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) =>
        createReloadTransition(reload(options).then((signal) => ({ signal }))),
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'post'
    form.setAttribute('data-rmx-history', 'push')
    document.body.append(form)

    let entryBeforeSubmission = getCurrentNavigationEntry()
    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      form.requestSubmit()
      await navigationSucceeded
      didNavigate = true

      let entryAfterSubmission = getCurrentNavigationEntry()
      expect(entryAfterSubmission.index).toBe(entryBeforeSubmission.index + 1)
      expect(entryAfterSubmission.url).toBe(entryBeforeSubmission.url)
      expect(reload.mock.calls[0]?.arguments[0]?.method).toBe('post')
    } finally {
      if (didNavigate) await window.navigation.back().finished
      controller.abort()
    }
  })

  it('pushes POST submission history and traverses without replaying submission metadata', async (t) => {
    let reload = mock.fn(async (_options?: ResolveFrameOptions) => ({
      signal: new AbortController().signal,
    }))
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) => createReloadTransition(reload(options)),
    })

    let destination = new URL(window.location.href)
    destination.searchParams.set('form-navigation', 'post')
    let form = document.createElement('form')
    form.action = destination.href
    form.method = 'post'
    document.body.append(form)
    let events: NavigationEvent[] = []
    window.addEventListener('rmx:navigation', (event) => events.push(event), { signal: t.signal })

    let entryBeforeSubmission = getCurrentNavigationEntry()
    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      form.requestSubmit()
      await navigationSucceeded
      didNavigate = true

      let entryAfterSubmission = getCurrentNavigationEntry()
      expect(entryAfterSubmission.index).toBe(entryBeforeSubmission.index + 1)
      expect(entryAfterSubmission.url).toBe(destination.href)
      expect(reload.mock.calls[0]?.arguments[0]?.method).toBe('post')
    } finally {
      if (didNavigate) await window.navigation.back().finished
      controller.abort()
    }
    expect(events).toHaveLength(2)
    expect(events[0]?.formData).toBeInstanceOf(FormData)
    expect(events[1]?.navigationType).toBe('traverse')
    expect(events[1]?.element).toBe(null)
    expect(events[1]?.formData).toBe(undefined)
    expect((await events[0]?.finished)?.aborted).toBe(false)
  })

  it('reloads a targeted frame with submitter-overridden submission metadata', async () => {
    let topReload = mock.fn(async () => ({ signal: new AbortController().signal }))
    let namedReload = mock.fn(async (_options?: ResolveFrameOptions) => ({
      signal: new AbortController().signal,
    }))
    let topFrame = { src: '' } as FrameHandle
    let namedFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get(name) {
        expect(name).toBe('account')
        return namedFrame
      },
      reloadFrame: (frame, options) =>
        createReloadTransition(frame === namedFrame ? namedReload(options) : topReload()),
    })

    let destinationUrl = window.location.href
    let form = document.createElement('form')
    form.action = destinationUrl
    form.method = 'get'
    form.enctype = 'application/x-www-form-urlencoded'
    let input = document.createElement('input')
    input.name = 'displayName'
    input.value = 'Ada'
    let button = document.createElement('button')
    button.name = 'intent'
    button.value = 'save'
    button.setAttribute('formmethod', 'post')
    button.setAttribute('formenctype', 'multipart/form-data')
    button.setAttribute('data-rmx-target', 'account')
    form.append(input, button)
    document.body.append(form)
    let event: NavigationEvent | undefined
    form.addEventListener('rmx:navigation', (navigation) => (event = navigation))

    let navigationSucceeded = waitForNavigationSuccess()
    form.requestSubmit(button)
    await navigationSucceeded

    expect(topReload).not.toHaveBeenCalled()
    expect(namedFrame.src).toBe(destinationUrl)
    expect(namedReload).toHaveBeenCalledTimes(1)
    let options = namedReload.mock.calls[0]?.arguments[0]
    expect(options?.formData?.get('displayName')).toBe('Ada')
    expect(options?.formData?.get('intent')).toBe('save')
    expect(options?.method).toBe('post')
    expect(options?.encType).toBe('multipart/form-data')
    expect(options?.signal).toBeInstanceOf(AbortSignal)
    expect(event?.element).toBe(form)
    expect(event?.submitter).toBe(button)
    expect(event?.frameTarget).toBe('account')
    expect(event?.method).toBe('post')
    expect(event?.encType).toBe(options?.encType)
    expect(event?.formData).toBe(options?.formData)
    expect(event?.navigationType).toBe(options?.navigationType)
    expect(event?.from).toBe(options?.from)
    expect(window.navigation.currentEntry?.getState()).toEqual({
      target: 'account',
      src: destinationUrl,
      resetScroll: 'after-transition',
      resetFocus: 'after-transition',
      $rmx: true,
    })

    controller.abort()
  })

  it('leaves POST submissions with a missing named target to document navigation', (t) => {
    let navigateListener: EventListener | undefined
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      updateCurrentEntry() {},
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let topFrame = { src: window.location.href } as FrameHandle
    let reloadFrame = mock.fn(() =>
      createReloadTransition({ signal: new AbortController().signal }),
    )
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => undefined,
      reloadFrame,
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'post'
    form.setAttribute('data-rmx-target', 'missing')
    let intercept = mock.fn()
    let event = createFormNavigateEvent(form, {
      cancelable: true,
      destinationUrl: form.action,
      intercept,
    })

    navigateListener?.(event)

    expect(event.defaultPrevented).toBe(false)
    expect(intercept).not.toHaveBeenCalled()
    expect(reloadFrame).not.toHaveBeenCalled()
    controller.abort()
  })

  it('reloads GET form navigations like link navigations', async () => {
    let reload = mock.fn(async (_options?: ResolveFrameOptions) => ({
      signal: new AbortController().signal,
    }))
    let topFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) => createReloadTransition(reload(options)),
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'get'
    let input = document.createElement('input')
    input.name = 'query'
    input.value = 'frames'
    form.append(input)
    document.body.append(form)

    let entryBeforeSubmission = getCurrentNavigationEntry()
    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      form.requestSubmit()
      await navigationSucceeded
      didNavigate = true

      let entryAfterSubmission = getCurrentNavigationEntry()
      expect(entryAfterSubmission.index).toBe(entryBeforeSubmission.index + 1)
      expect(new URL(entryAfterSubmission.url ?? '').searchParams.get('query')).toBe('frames')
      expect(topFrame.src).toBe(entryAfterSubmission.url)
      expect(reload).toHaveBeenCalledTimes(1)
      let options = reload.mock.calls[0]?.arguments[0]
      expect(options && Reflect.has(options, 'method')).toBe(false)
      expect(options && Reflect.has(options, 'encType')).toBe(false)
      expect(options && Reflect.has(options, 'formData')).toBe(false)
    } finally {
      if (didNavigate) await window.navigation.back().finished
      controller.abort()
    }
  })

  it('reloads a targeted frame when a temporary submitter is removed during submission', async () => {
    let topReload = mock.fn(async () => ({ signal: new AbortController().signal }))
    let namedReload = mock.fn(async () => ({ signal: new AbortController().signal }))
    let topFrame = { src: '' } as FrameHandle
    let namedFrame = { src: '' } as FrameHandle
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get(name) {
        expect(name).toBe('items')
        return namedFrame
      },
      reloadFrame: (frame) =>
        createReloadTransition(frame === namedFrame ? namedReload() : topReload()),
    })

    let form = document.createElement('form')
    form.action = window.location.href
    form.method = 'get'
    form.setAttribute('data-rmx-target', 'items')
    let input = document.createElement('input')
    input.name = 'filter'
    input.value = 'example'
    form.append(input)
    document.body.append(form)

    let didNavigate = false
    try {
      let navigationSucceeded = waitForNavigationSuccess()
      // Custom element libraries submit through a temporary native button, then remove it before
      // the `navigate` event fires.
      let submitter = document.createElement('button')
      submitter.type = 'submit'
      submitter.hidden = true
      form.append(submitter)
      submitter.click()
      submitter.remove()
      await navigationSucceeded
      didNavigate = true

      let entryAfterSubmission = getCurrentNavigationEntry()
      expect(new URL(entryAfterSubmission.url ?? '').searchParams.get('filter')).toBe('example')
      expect(topReload).not.toHaveBeenCalled()
      expect(namedReload).toHaveBeenCalledTimes(1)
      expect(namedFrame.src).toBe(entryAfterSubmission.url)
    } finally {
      form.remove()
      if (didNavigate) await window.navigation.back().finished
      controller.abort()
    }
  })

  it('replaces marked GET form history across frame redirects without submission metadata', async () => {
    expect(typeof Reflect.get(window, 'NavigationPrecommitController')).toBe('function')

    let originalUrl = window.location.href
    let redirectedUrl = new URL(originalUrl)
    redirectedUrl.searchParams.set('query', 'redirected-frames')
    let topFrame = { src: '' } as FrameHandle
    let shouldRedirect = true
    let reload = mock.fn(async (_options?: ResolveFrameOptions) => {
      if (shouldRedirect) {
        shouldRedirect = false
        return {
          signal: new AbortController().signal,
          redirectedTo: redirectedUrl.href,
        }
      }
      return { signal: new AbortController().signal }
    })
    let controller = new AbortController()
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame: (_frame, options) => createReloadTransition(reload(options)),
    })

    let form = document.createElement('form')
    form.action = originalUrl
    form.method = 'get'
    form.setAttribute('data-rmx-history', 'replace')
    let input = document.createElement('input')
    input.name = 'query'
    input.value = 'replace-frames'
    form.append(input)
    document.body.append(form)

    let entryCountBeforeSubmission = window.navigation.entries().length
    let didNavigate = false
    try {
      let redirected = waitForNavigationUrl(redirectedUrl.href)
      form.requestSubmit()
      await redirected
      didNavigate = true

      let entryAfterSubmission = getCurrentNavigationEntry()
      expect(window.navigation.entries()).toHaveLength(entryCountBeforeSubmission)
      expect(entryAfterSubmission.url).toBe(redirectedUrl.href)
      expect(reload).toHaveBeenCalledTimes(1)
      let options = reload.mock.calls[0]?.arguments[0]
      expect(options && Reflect.has(options, 'method')).toBe(false)
      expect(options && Reflect.has(options, 'encType')).toBe(false)
      expect(options && Reflect.has(options, 'formData')).toBe(false)
    } finally {
      if (didNavigate) await navigate(originalUrl, { history: 'replace' })
      controller.abort()
    }
  })

  it('leaves invalid forms to native constraint validation', (t) => {
    let submit = mock.fn()
    let form = document.createElement('form')
    form.addEventListener('submit', submit)
    let input = document.createElement('input')
    input.required = true
    form.append(input)
    document.body.append(form)

    form.requestSubmit()

    expect(submit).not.toHaveBeenCalled()
    expect(input.matches(':invalid')).toBe(true)
  })

  it('does not intercept forms that opt into document navigation', (t) => {
    let navigateListener: EventListener | undefined
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      updateCurrentEntry: mock.fn(),
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)
    let form = document.createElement('form')
    form.setAttribute('data-rmx-document', '')
    let intercept = mock.fn()

    navigateListener?.(
      createFormNavigateEvent(form, {
        intercept,
        destinationUrl: new URL('/login', window.location.origin).href,
      }),
    )

    expect(intercept).not.toHaveBeenCalled()
    controller.abort()
  })

  it('leaves noreferrer forms to native navigation', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    form.rel = 'noreferrer'
    let intercept = mock.fn()

    dispatchNavigation(
      createFormNavigateEvent(form, {
        intercept,
        destinationUrl: new URL('/public', window.location.href).href,
      }),
    )

    expect(intercept).not.toHaveBeenCalled()
  })

  it('intercepts forms with a control named getAttribute', (t) => {
    let dispatchNavigation = startStubNavigationListener(t)
    let form = document.createElement('form')
    let input = document.createElement('input')
    input.name = 'getAttribute'
    form.append(input)
    let intercept = mock.fn()

    dispatchNavigation(
      createFormNavigateEvent(form, {
        intercept,
        destinationUrl: new URL('/public', window.location.href).href,
      }),
    )

    expect(intercept).toHaveBeenCalledTimes(1)
  })

  it('does not intercept dialog forms or forms submitted to a new browsing context', (t) => {
    let navigateListener: EventListener | undefined
    let stubNavigation = {
      currentEntry: window.navigation.currentEntry,
      entries: window.navigation.entries.bind(window.navigation),
      updateCurrentEntry: mock.fn(),
      addEventListener(type: string, listener: EventListener) {
        if (type === 'navigate') navigateListener = listener
      },
    }
    stubGlobalField(t, 'navigation', stubNavigation)

    let controller = new AbortController()
    startNavigationListener(controller.signal, stubFrames)
    let form = document.createElement('form')
    form.method = 'dialog'
    let intercept = mock.fn()

    navigateListener?.(
      createFormNavigateEvent(form, {
        intercept,
        destinationUrl: new URL('/dialog', window.location.origin).href,
      }),
    )

    form.method = 'post'
    form.target = '_blank'
    navigateListener?.(
      createFormNavigateEvent(form, {
        intercept,
        destinationUrl: new URL('/report', window.location.origin).href,
      }),
    )

    expect(intercept).not.toHaveBeenCalled()
    controller.abort()
  })
})

describe('failed top-frame GET navigation', () => {
  // The browser's own navigation object, which receives the document loads that the runtime starts.
  let browserNavigation = window.navigation

  // Cancels the document loads that the runtime starts with `location.replace()`, which carry no
  // navigation API state, and records their URLs.
  function captureDocumentLoads(t: TestContext): string[] {
    let loads: string[] = []
    let listener = (event: NavigateEvent) => {
      if (
        event.navigationType !== 'replace' ||
        event.destination.sameDocument ||
        event.destination.getState() !== undefined
      ) {
        return
      }
      loads.push(event.destination.url)
      event.preventDefault()
    }
    browserNavigation.addEventListener('navigate', listener)
    t.after(() => browserNavigation.removeEventListener('navigate', listener))
    return loads
  }

  // The runtime waits one task so navigation error listeners can respond first.
  function nextTask(): Promise<void> {
    let { port1, port2 } = new MessageChannel()
    return new Promise((resolve) => {
      port1.onmessage = () => {
        port1.close()
        resolve()
      }
      port2.postMessage(null)
    })
  }

  // Rejects the way the default resolver does when the request for `signal` gets `status`.
  function resolveFailure(signal: AbortSignal, status = 503): Promise<unknown> {
    return defaultResolveFrame(
      '/unavailable',
      { signal },
      { fetch: async () => new Response(null, { status }) },
    ).then(
      () => {
        throw new Error('Expected the default resolver to reject')
      },
      (error: unknown) => error,
    )
  }

  // Runs the handler of a navigation whose default-resolver GET received a server error.
  async function failNavigation(
    t: TestContext,
    options: {
      event?: Event
      requestSignal?: AbortSignal
      status?: number
      url?: string
      from?: { url: string; state: unknown }
    } = {},
  ) {
    let loads = captureDocumentLoads(t)
    let reloadSignal = new AbortController().signal
    let failure = await resolveFailure(options.requestSignal ?? reloadSignal, options.status)
    let dispatchNavigation = startStubNavigationListener(t, {
      ...stubFrames,
      reloadFrame: () => ({
        signal: reloadSignal,
        committed: Promise.reject(failure),
        finished: Promise.reject(failure),
      }),
    })
    if (options.from) {
      let { url, state } = options.from
      Reflect.set(navigation, 'currentEntry', { url, key: 'previous', getState: () => state })
    }
    let anchor = document.createElement('a')
    anchor.href = options.url ?? window.location.href
    let transition = dispatchNavigation(
      options.event ??
        createAnchorNavigateEvent(anchor, { intercept: mock.fn(), destinationUrl: anchor.href }),
    )
    await expect(transition.runHandler()).rejects.toBe(failure)
    await transition.fail(failure)
    return { loads }
  }

  function dispatchNextNavigation(destination: { sameDocument: boolean; url: string }) {
    navigation.dispatchEvent(
      Object.assign(new Event('navigate', { cancelable: true }), { destination }),
    )
  }

  function runFailingApp(t: TestContext, options: { compose?: boolean } = {}) {
    let app = run({
      loadModule: mock.fn(),
      resolveFrame(src, resolveOptions) {
        if (!resolveOptions?.signal) throw new Error('Expected the frame request signal')
        return defaultResolveFrame(
          src,
          options.compose
            ? { ...resolveOptions, signal: AbortSignal.any([resolveOptions.signal, t.signal]) }
            : resolveOptions,
          { fetch: async () => new Response(null, { status: 503 }) },
        )
      },
    })
    t.after(() => app.dispose())
    return app
  }

  // Starts the runtime's listener on the real navigation API. Its GET to `failedUrl` receives the
  // server error `failure`, a GET to `unrenderedUrl` fails another way, and the current URL is
  // restored when the test ends.
  function startRealNavigationListener(
    t: TestContext,
    failedUrl: string,
    reloadSignal: AbortSignal,
    failure: unknown,
    unrenderedUrl?: string,
  ) {
    let originalUrl = location.href
    let topFrame = { src: originalUrl } as FrameHandle
    let controller = new AbortController()
    t.after(async () => {
      if (location.href !== originalUrl) await navigate(originalUrl, { history: 'replace' })
      controller.abort()
    })
    startNavigationListener(controller.signal, {
      top: topFrame,
      get: () => topFrame,
      reloadFrame(frame, options) {
        if (frame.src === failedUrl) {
          return {
            signal: reloadSignal,
            committed: Promise.reject(failure),
            finished: Promise.reject(failure),
          }
        }
        if (frame.src === unrenderedUrl) {
          return createReloadTransition(Promise.reject(new Error('Failed to load page')))
        }
        return createReloadTransition({ signal: options?.signal ?? new AbortController().signal })
      },
    })
  }

  it('loads the failed URL as a document once navigation error listeners have run', async (t) => {
    let { loads } = await failNavigation(t)
    expect(loads).toEqual([])

    await nextTask()
    expect(loads).toEqual([location.href])
  })

  it('loads the document when a custom resolver composes the navigation signal', async (t) => {
    let loads = captureDocumentLoads(t)
    let app = runFailingApp(t, { compose: true })
    await app.ready()

    await expect(navigate(location.href, { history: 'replace' })).rejects.toThrow(
      'Failed to resolve frame: 503',
    )
    await nextTask()
    expect(loads).toEqual([location.href])
  })

  it('keeps the current document when the app error event is canceled', async (t) => {
    let loads = captureDocumentLoads(t)
    let app = runFailingApp(t)
    let errors: unknown[] = []
    app.addEventListener('error', (event) => {
      errors.push((event as ErrorEvent).error)
      event.preventDefault()
    })
    await app.ready()

    await expect(navigate(location.href, { history: 'replace' })).rejects.toThrow(
      'Failed to resolve frame: 503',
    )
    await nextTask()
    expect(errors.length).toBe(1)
    expect(loads).toEqual([])
  })

  it('keeps the current document when the app is disposed first', async (t) => {
    let loads = captureDocumentLoads(t)
    let app = runFailingApp(t)
    await app.ready()

    await expect(navigate(location.href, { history: 'replace' })).rejects.toThrow(
      'Failed to resolve frame: 503',
    )
    app.dispose()
    await nextTask()
    expect(loads).toEqual([])
  })

  it('leaves the failure to a navigation started before the document loads', async (t) => {
    let { loads } = await failNavigation(t)
    dispatchNextNavigation({ sameDocument: false, url: new URL('/elsewhere', location.href).href })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('leaves the failure to a same-document traversal that Remix intercepts', async (t) => {
    let { loads } = await failNavigation(t)
    let state = { target: undefined, src: location.href, $rmx: true }
    let traversal = Object.assign(createTraverseNavigateEvent(state), {
      destination: {
        url: location.href,
        key: 'previous',
        sameDocument: true,
        getState: () => state,
      },
    })
    navigation.dispatchEvent(traversal)
    expect(traversal.intercept).toHaveBeenCalledTimes(1)

    await nextTask()
    expect(loads).toEqual([])
  })

  it('loads the document when an error listener starts a download', async (t) => {
    let { loads } = await failNavigation(t)
    let link = document.createElement('a')
    link.href = '/report.csv'
    navigation.dispatchEvent(
      createAnchorNavigateEvent(link, {
        intercept: mock.fn(),
        destinationUrl: link.href,
        downloadRequest: '',
      }),
    )

    await nextTask()
    expect(loads).toEqual([location.href])
  })

  it('loads the document after a canceled navigation or a same-URL history update', async (t) => {
    let { loads } = await failNavigation(t)
    navigation.addEventListener('navigate', (event) => event.preventDefault(), { once: true })
    dispatchNextNavigation({ sameDocument: false, url: new URL('/elsewhere', location.href).href })
    dispatchNextNavigation({ sameDocument: true, url: location.href })

    await nextTask()
    expect(loads).toEqual([location.href])
  })

  it('keeps the current document when the URL no longer matches the failed navigation', async (t) => {
    let { loads } = await failNavigation(t, { url: new URL('/elsewhere', location.href).href })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('keeps the current document while the browser is offline', async (t) => {
    let descriptor = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
    t.after(() => {
      if (descriptor) Object.defineProperty(navigator, 'onLine', descriptor)
      else Reflect.deleteProperty(navigator, 'onLine')
    })
    let { loads } = await failNavigation(t)

    await nextTask()
    expect(loads).toEqual([])
  })

  it('restores the navigation state of the page it leaves for later traversals', async (t) => {
    let href = location.href
    t.after(() => history.replaceState(history.state, '', href))
    let fromUrl = new URL('/previous-page', href).href
    let state = { target: 'list', src: href, resetScroll: 'after-transition', $rmx: true }
    let { loads } = await failNavigation(t, { from: { url: fromUrl, state } })

    await nextTask()
    expect(location.href).toBe(fromUrl)
    let updateCurrentEntry = Reflect.get(navigation, 'updateCurrentEntry') as unknown as ReturnType<
      typeof mock.fn
    >
    expect(updateCurrentEntry.mock.calls.at(-1)?.arguments[0]).toEqual({
      state: { ...state, target: undefined, src: fromUrl },
    })
    expect(loads).toEqual([href])
  })

  it('replaces the restored entry of a failed push on the next navigation', async (t) => {
    let originalUrl = location.href
    let failedUrl = new URL(originalUrl)
    failedUrl.searchParams.set('frame-navigation', 'failed-push-document')
    let nextUrl = new URL(originalUrl)
    nextUrl.searchParams.set('frame-navigation', 'after-failed-push-document')
    let loads = captureDocumentLoads(t)
    let reloadSignal = new AbortController().signal
    let failure = await resolveFailure(reloadSignal)
    startRealNavigationListener(t, failedUrl.href, reloadSignal, failure)

    let index = browserNavigation.currentEntry?.index ?? -1
    await navigate(failedUrl.href).catch(() => {})
    let failedKey = browserNavigation.currentEntry?.key
    await nextTask()
    expect(loads).toEqual([failedUrl.href])
    expect(location.href).toBe(originalUrl)

    await navigate(nextUrl.href)

    // The failed push added an entry that still shows the previous page, so it isn't kept twice.
    expect(location.href).toBe(nextUrl.href)
    expect(browserNavigation.currentEntry?.key).toBe(failedKey)
    expect(browserNavigation.currentEntry?.index).toBe(index + 1)
  })

  it('replaces the restored entry of a failure that left an unrendered entry', async (t) => {
    let originalUrl = location.href
    let unrenderedUrl = new URL(originalUrl)
    unrenderedUrl.searchParams.set('frame-navigation', 'unrendered-before-failed-document')
    let failedUrl = new URL(originalUrl)
    failedUrl.searchParams.set('frame-navigation', 'failed-after-unrendered-document')
    let nextUrl = new URL(originalUrl)
    nextUrl.searchParams.set('frame-navigation', 'after-unrendered-failed-document')
    let loads = captureDocumentLoads(t)
    let reloadSignal = new AbortController().signal
    let failure = await resolveFailure(reloadSignal)
    startRealNavigationListener(t, failedUrl.href, reloadSignal, failure, unrenderedUrl.href)

    let index = browserNavigation.currentEntry?.index ?? -1
    // A failure that isn't a server error leaves its entry showing the previous page.
    await navigate(unrenderedUrl.href).catch(() => {})
    let unrenderedKey = browserNavigation.currentEntry?.key
    // So this push replaces that entry, and its server error leaves it under the unrendered URL.
    await navigate(failedUrl.href).catch(() => {})
    await nextTask()
    expect(loads).toEqual([failedUrl.href])
    expect(location.href).toBe(unrenderedUrl.href)

    await navigate(nextUrl.href)

    expect(location.href).toBe(nextUrl.href)
    expect(browserNavigation.currentEntry?.key).toBe(unrenderedKey)
    expect(browserNavigation.currentEntry?.index).toBe(index + 1)
  })

  it('keeps the restored entry of a failed replace on the next navigation', async (t) => {
    let originalUrl = location.href
    let failedUrl = new URL(originalUrl)
    failedUrl.searchParams.set('frame-navigation', 'failed-replace-document')
    let nextUrl = new URL(originalUrl)
    nextUrl.searchParams.set('frame-navigation', 'after-failed-replace-document')
    let loads = captureDocumentLoads(t)
    let reloadSignal = new AbortController().signal
    let failure = await resolveFailure(reloadSignal)
    startRealNavigationListener(t, failedUrl.href, reloadSignal, failure)

    let index = browserNavigation.currentEntry?.index ?? -1
    await navigate(failedUrl.href, { history: 'replace' }).catch(() => {})
    await nextTask()
    expect(loads).toEqual([failedUrl.href])
    expect(location.href).toBe(originalUrl)

    await navigate(nextUrl.href)

    // The failed replace left the previous page under its own URL, the only entry for it.
    expect(location.href).toBe(nextUrl.href)
    expect(browserNavigation.currentEntry?.index).toBe(index + 1)
    expect(browserNavigation.entries()[index]?.url).toBe(originalUrl)
  })

  it('loads the document when the browser refuses to update history', async (t) => {
    let href = location.href
    t.mock.method(history, 'replaceState', () => {
      throw new DOMException('Too many calls to the History API', 'SecurityError')
    })
    let state = { target: undefined, src: href, $rmx: true }
    let { loads } = await failNavigation(t, {
      from: { url: new URL('/previous-page', href).href, state },
    })

    await nextTask()
    expect(location.href).toBe(href)
    expect(loads).toEqual([href])
  })

  it('loads the document without a fragment when only the fragment would change', async (t) => {
    let href = location.href
    t.after(() => history.replaceState(history.state, '', href))
    history.replaceState(history.state, '', '#install')
    let { loads } = await failNavigation(t)

    await nextTask()
    expect(loads).toEqual([href.split('#')[0]])
  })

  it('keeps the current document for a response that is not a server error', async (t) => {
    let { loads } = await failNavigation(t, { status: 404 })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('keeps the current document when another request received the 5xx', async (t) => {
    let { loads } = await failNavigation(t, { requestSignal: new AbortController().signal })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('keeps the current document when a resolver GET fails during a POST navigation', async (t) => {
    let form = document.createElement('form')
    form.method = 'post'
    form.action = location.href
    form.setAttribute('data-rmx-history', 'push')
    let event = createFormNavigateEvent(form, { destinationUrl: form.action, intercept: mock.fn() })
    let { loads } = await failNavigation(t, { event })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('keeps the current document when a traversal fails', async (t) => {
    let state = { target: undefined, src: location.href, $rmx: true }
    let event = Object.assign(createTraverseNavigateEvent(state), {
      destination: { url: location.href, key: 'previous', getState: () => state },
    })
    let { loads } = await failNavigation(t, { event })

    await nextTask()
    expect(loads).toEqual([])
  })

  it('leaves a reload of the failed entry to the browser', async (t) => {
    await failNavigation(t, { event: createAnchorFailure() })
    let intercept = mock.fn()
    navigation.dispatchEvent(createReloadNavigateEvent(intercept))

    expect(intercept).not.toHaveBeenCalled()
  })

  it('intercepts a reload once a later navigation renders the failed entry', async (t) => {
    let loads = captureDocumentLoads(t)
    let reloadSignal = new AbortController().signal
    let failure = await resolveFailure(reloadSignal)
    let reloads = 0
    let dispatchNavigation = startStubNavigationListener(t, {
      ...stubFrames,
      reloadFrame: () =>
        reloads++ === 0
          ? {
              signal: reloadSignal,
              committed: Promise.reject(failure),
              finished: Promise.reject(failure),
            }
          : createReloadTransition({ signal: new AbortController().signal }),
    })
    let failed = dispatchNavigation(createAnchorFailure())
    await expect(failed.runHandler()).rejects.toBe(failure)
    await failed.fail(failure)
    let rendered = dispatchNavigation(createAnchorFailure())
    await rendered.runHandler()
    await rendered.succeed()

    let intercept = mock.fn()
    navigation.dispatchEvent(createReloadNavigateEvent(intercept))
    expect(intercept).toHaveBeenCalledTimes(1)
    await nextTask()
    expect(loads).toEqual([])
  })

  // A traversal's failure leaves no failed entry, so use a push to the current URL.
  function createAnchorFailure(): Event {
    let anchor = document.createElement('a')
    anchor.href = location.href
    return createAnchorNavigateEvent(anchor, { intercept: mock.fn(), destinationUrl: anchor.href })
  }

  function createReloadNavigateEvent(intercept: (options?: NavigationInterceptOptions) => void) {
    let state = { target: undefined, src: location.href, $rmx: true }
    return Object.assign(new Event('navigate', { cancelable: true }), {
      canIntercept: true,
      navigationType: 'reload',
      hashChange: false,
      signal: new AbortController().signal,
      destination: {
        url: location.href,
        key: navigation.currentEntry?.key,
        sameDocument: false,
        getState: () => state,
      },
      intercept,
      scroll: mock.fn(),
    })
  }
})

function getCurrentNavigationEntry(): NavigationHistoryEntry {
  let entry = window.navigation.currentEntry
  if (!entry) throw new Error('Expected a current navigation entry')
  return entry
}

function waitForNavigationSuccess(): Promise<void> {
  return new Promise((resolve) => {
    window.navigation.addEventListener('navigatesuccess', () => resolve(), { once: true })
  })
}

function createFormNavigateEvent(
  form: HTMLFormElement,
  options: {
    intercept: (options?: NavigationInterceptOptions) => void
    destinationUrl: string
    cancelable?: boolean
    submitter?: HTMLButtonElement
  },
): Event {
  return Object.assign(new Event('navigate', { cancelable: options.cancelable }), {
    canIntercept: true,
    navigationType: 'push',
    sourceElement: options.submitter ?? form,
    formData: new FormData(form, options.submitter),
    signal: new AbortController().signal,
    destination: {
      url: options.destinationUrl,
      key: 'next',
      getState: () => undefined,
    },
    intercept: options.intercept,
  })
}

function createAnchorNavigateEvent(
  anchor: HTMLAnchorElement,
  options: {
    intercept: (options?: NavigationInterceptOptions) => void
    destinationUrl: string
    hashChange?: boolean
    downloadRequest?: string | null
    info?: unknown
    scroll?: () => void
    signal?: AbortSignal
  },
): Event {
  return Object.assign(new Event('navigate'), {
    canIntercept: true,
    navigationType: 'push',
    hashChange: options.hashChange ?? false,
    downloadRequest: options.downloadRequest ?? null,
    info: options.info,
    sourceElement: anchor,
    signal: options.signal ?? new AbortController().signal,
    destination: {
      url: options.destinationUrl,
      key: 'next',
      getState: () => undefined,
    },
    scroll: options.scroll ?? (() => {}),
    intercept: options.intercept,
  })
}

function waitForNavigationUrl(url: string): Promise<void> {
  return new Promise((resolve) => {
    let onNavigateSuccess = () => {
      if (window.navigation.currentEntry?.url !== url) return
      window.navigation.removeEventListener('navigatesuccess', onNavigateSuccess)
      resolve()
    }
    window.navigation.addEventListener('navigatesuccess', onNavigateSuccess)
  })
}

function waitForNextNavigation(): Promise<void> {
  return new Promise((resolve) => {
    window.navigation.addEventListener('navigatesuccess', () => resolve(), { once: true })
  })
}

function setupWebKitScrollReset(t: TestContext, frames = stubFrames) {
  stubNavigatorUserAgent(
    t,
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1',
  )
  let dispatchNavigation = startStubNavigationListener(t, frames)
  let setScrollPosition = stubWindowScrollPosition(t)
  t.mock.method(window, 'scrollTo', (options: ScrollToOptions) =>
    setScrollPosition(options.left ?? 0, options.top ?? 0),
  )
  let animationFrames = stubAnimationFrames(t)
  let spacer = document.createElement('div')
  document.body.append(spacer)
  t.after(() => spacer.remove())

  return {
    animationFrames,
    dispatchNavigation,
    setScrollPosition,
    setPageHeight(height: number) {
      spacer.style.height = `${height}px`
    },
    maxScrollY: () => document.documentElement.scrollHeight - window.innerHeight,
    // Moves the page as Safari's restoration or app code would, including the scroll event.
    scroll(y: number) {
      setScrollPosition(0, y)
      window.dispatchEvent(new Event('scroll'))
    },
    navigate() {
      let anchor = document.createElement('a')
      anchor.href = '/products/tee'
      return dispatchNavigation(
        createAnchorNavigateEvent(anchor, {
          intercept: mock.fn(),
          destinationUrl: new URL('/products/tee', window.location.origin).href,
          scroll: () => setScrollPosition(0, 0),
        }),
      )
    },
  }
}

// Reloads of `interruptedUrl` never render. They settle once the next navigation aborts them, as
// the frame runtime settles a reload whose navigation is interrupted.
function stubReloadFrameInterruptedAt(interruptedUrl: string) {
  let [started, markStarted] = withResolvers<void>()
  let reloadFrame = mock.fn((frame: FrameHandle, options?: ResolveFrameOptions) => {
    let signal = options?.signal ?? new AbortController().signal
    if (frame.src !== interruptedUrl) return createReloadTransition({ signal })
    markStarted()
    return createReloadTransition(
      new Promise<StubFrameReloadResult>((resolve) =>
        signal.addEventListener('abort', () => resolve({ signal }), { once: true }),
      ),
    )
  })
  return { reloadFrame, started }
}
