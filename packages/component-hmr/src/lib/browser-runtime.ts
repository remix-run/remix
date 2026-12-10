export interface ComponentHmrState {
  [key: string]: unknown
}

export interface ComponentHmrRefresh {
  reconcileRoots(): void
  setComponentStalenessCheck(check: (component: Function) => boolean): void
}

type ComponentFunction = (...args: unknown[]) => unknown

type ComponentHmrHandle = {
  signal: AbortSignal
}

type ComponentEntry = {
  key: string
  committed: boolean
  handles: Set<ComponentHmrHandle>
  implementation: ComponentFunction
  setupHash: string
}

const COMPILED_RENDER = Symbol.for('remix.compiledRender')

const components = new Map<string, ComponentEntry>()
const registrations = new WeakMap<Function, ComponentEntry>()
const componentKeys = new WeakMap<Function, string>()
const componentState = new WeakMap<ComponentHmrHandle, ComponentHmrState>()
const componentSetupHashes = new WeakMap<ComponentHmrHandle, Map<string, string>>()
const renderFunctions = new WeakMap<ComponentHmrHandle, ComponentFunction>()
const staleComponentKeys = new Set<string>()

let isStalenessCheckInstalled = false

export function registerComponentForHmr(
  refresh: ComponentHmrRefresh,
  moduleUrl: string,
  componentName: string,
  implementation: ComponentFunction,
  setupHash: string,
  wrapper: Function,
): void {
  installStalenessCheck(refresh)

  let key = getComponentKey(moduleUrl, componentName)
  registrations.set(wrapper, {
    key,
    committed: false,
    handles: new Set(),
    implementation,
    setupHash,
  })
  componentKeys.set(wrapper, key)
}

// Only publish after the module's authored code and generated accept boundary have evaluated.
export function commitComponentModuleForHmr(wrappers: readonly Function[]): void {
  for (let wrapper of wrappers) {
    let component = registrations.get(wrapper)
    if (!component || component.committed) continue
    let existing = components.get(component.key)
    if (existing) {
      if (existing.setupHash !== component.setupHash) staleComponentKeys.add(component.key)
      for (let handle of component.handles) existing.handles.add(handle)
      component.handles = existing.handles
    }
    component.committed = true
    components.set(component.key, component)
  }
}

export function getCurrentComponentForHmr(
  moduleUrl: string,
  componentName: string,
  wrapper?: Function,
): ComponentFunction {
  let key = getComponentKey(moduleUrl, componentName)
  let registration = wrapper && registrations.get(wrapper)
  let component = registration && !registration.committed ? registration : components.get(key)
  if (!component) {
    throw new Error(`[remix] Missing HMR component registration for ${key}`)
  }
  return component.implementation
}

export function getComponentHandleForHmr(
  handle: unknown,
  moduleUrl: string,
  componentName: string,
): ComponentHmrHandle {
  if (isComponentHmrHandle(handle)) return handle
  throw new Error(
    `[remix] Expected HMR component handle for ${getComponentKey(moduleUrl, componentName)}`,
  )
}

export function getComponentHmrState(handle: ComponentHmrHandle): ComponentHmrState {
  let state = componentState.get(handle)
  if (state === undefined) {
    state = Object.create(null) as ComponentHmrState
    componentState.set(handle, state)
  }
  return state
}

export function retainComponentHmrBinding(
  state: ComponentHmrState,
  name: string,
  get: () => unknown,
  set?: (value: unknown) => void,
): void {
  Object.defineProperty(state, name, { enumerable: true, configurable: true, get, set })
}

export function setupComponentForHmr(
  handle: ComponentHmrHandle,
  state: ComponentHmrState,
  moduleUrl: string,
  componentName: string,
  setupHash: string,
  setup: (state: ComponentHmrState) => void,
  wrapper: Function,
): boolean {
  let key = getComponentKey(moduleUrl, componentName)
  componentKeys.set(wrapper, key)

  let setupHashes = componentSetupHashes.get(handle)
  if (!setupHashes) {
    setupHashes = new Map()
    componentSetupHashes.set(handle, setupHashes)
  }

  let currentSetupHash = setupHashes.get(key)
  if (currentSetupHash === undefined) {
    setup(state)
    setupHashes.set(key, setupHash)
    return false
  }

  if (currentSetupHash === setupHash) {
    return false
  }

  clearComponentHmrState(handle)
  setupHashes.delete(key)
  staleComponentKeys.add(key)
  return true
}

export function clearComponentHmrState(handle: ComponentHmrHandle): void {
  componentState.delete(handle)
  renderFunctions.delete(handle)
}

export function registerComponentRenderForHmr(
  refresh: ComponentHmrRefresh,
  moduleUrl: string,
  componentName: string,
  handle: ComponentHmrHandle,
  render: ComponentFunction,
  wrapper: Function,
): ComponentFunction {
  let key = getComponentKey(moduleUrl, componentName)
  installStalenessCheck(refresh)
  componentKeys.set(wrapper, key)
  renderFunctions.set(handle, render)

  let registration = registrations.get(wrapper)
  let component = registration && !registration.committed ? registration : components.get(key)
  let wasTracked = component?.handles.has(handle) === true
  if (component) {
    component.handles.add(handle)
  }

  if (!wasTracked) {
    handle.signal.addEventListener(
      'abort',
      () => {
        component?.handles.delete(handle)
        components.get(key)?.handles.delete(handle)
        clearComponentHmrState(handle)
      },
      { once: true },
    )
  }

  let renderWrapper: ComponentFunction = function (...args: unknown[]) {
    return callComponentRenderForHmr(handle, ...args)
  }
  Object.defineProperty(renderWrapper, COMPILED_RENDER, {
    get: () =>
      Boolean(
        (renderFunctions.get(handle) as { [COMPILED_RENDER]?: boolean } | undefined)?.[
          COMPILED_RENDER
        ],
      ),
  })
  return renderWrapper
}

export function callComponentRenderForHmr(handle: ComponentHmrHandle, ...args: unknown[]): unknown {
  let render = renderFunctions.get(handle)
  if (!render) {
    throw new Error('[remix] Missing HMR component render function')
  }
  return render(...args)
}

export function registerComponentInstanceForHmr(
  handle: ComponentHmrHandle,
  cleanup: () => void = () => clearComponentHmrState(handle),
): void {
  handle.signal.addEventListener('abort', cleanup, { once: true })
}

export function updateComponentModuleForHmr(
  refresh: ComponentHmrRefresh,
  moduleUrl: string,
  module: object,
): void {
  let modulePrefix = `${moduleUrl}:`
  let updated = false

  for (let key of components.keys()) {
    if (!key.startsWith(modulePrefix)) continue

    let componentName = key.slice(modulePrefix.length)
    if (componentName in module) {
      updated = true
      let component = components.get(key)
      let updatedComponent = (module as Record<string, unknown>)[componentName]
      if (typeof updatedComponent === 'function') {
        for (let handle of component?.handles ?? []) {
          updatedComponent(handle)
        }
      }
    } else {
      staleComponentKeys.add(key)
    }
  }

  if (!updated) {
    staleComponentKeys.add(modulePrefix)
  }

  refresh.reconcileRoots()

  queueMicrotask(() => {
    staleComponentKeys.clear()
  })
}

function installStalenessCheck(refresh: ComponentHmrRefresh) {
  if (isStalenessCheckInstalled) return
  isStalenessCheckInstalled = true

  refresh.setComponentStalenessCheck((component) => {
    let key = componentKeys.get(component)
    return key !== undefined && staleComponentKeys.has(key)
  })
}

function getComponentKey(moduleUrl: string, componentName: string): string {
  return `${moduleUrl}:${componentName}`
}

function isComponentHmrHandle(value: unknown): value is ComponentHmrHandle {
  return (
    typeof value === 'object' &&
    value !== null &&
    'signal' in value &&
    value.signal instanceof AbortSignal
  )
}
