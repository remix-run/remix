type ComponentFunction = (...args: unknown[]) => unknown

const components = new Map<string, ComponentFunction>()
const registrations = new WeakMap<
  Function,
  { key: string; implementation: ComponentFunction; committed: boolean }
>()

export function registerComponentForHmr(
  moduleUrl: string,
  componentName: string,
  implementation: ComponentFunction,
  wrapper: Function,
): void {
  registrations.set(wrapper, {
    key: getComponentKey(moduleUrl, componentName),
    implementation,
    committed: false,
  })
}

export function commitComponentModuleForHmr(wrappers: readonly Function[]): void {
  for (let wrapper of wrappers) {
    let registration = registrations.get(wrapper)
    if (!registration || registration.committed) continue
    registration.committed = true
    components.set(registration.key, registration.implementation)
  }
}

export function getCurrentComponentForHmr(
  moduleUrl: string,
  componentName: string,
  wrapper?: Function,
): ComponentFunction {
  let registration = wrapper && registrations.get(wrapper)
  if (registration && !registration.committed) return registration.implementation
  let component = components.get(getComponentKey(moduleUrl, componentName))
  if (!component) {
    throw new Error(`[remix] Missing HMR component registration for ${moduleUrl}:${componentName}`)
  }
  return component
}

function getComponentKey(moduleUrl: string, componentName: string): string {
  return `${moduleUrl}:${componentName}`
}

// Wrapper identity cache for #12157. HMR re-evaluates a module and would
// otherwise create a fresh wrapper function for every evaluation. Identity-keyed
// context lookups (for example `handle.context.get(Picker)`) compare the
// component function held by the live tree against the one the re-evaluated
// consumer passes, so the wrapper for a component key must survive updates.
// The first wrapper per key is held weakly (WeakRef), mirroring the weak
// ownership of the `registrations` WeakMap: while the live tree or an existing
// module export still references the first wrapper it stays the stable identity;
// once the module is deleted/renamed and nothing references it, it can be
// collected and the next evaluation adopts its fresh wrapper. The tiny string
// key entry is replaced when a dead reference is observed. Implementation
// publication still goes through registerComponentForHmr and
// commitComponentModuleForHmr.
const stableWrappers = new Map<string, WeakRef<ComponentFunction>>()

export function getStableComponentForHmr(
  moduleUrl: string,
  componentName: string,
  wrapper: ComponentFunction,
): ComponentFunction {
  let key = getComponentKey(moduleUrl, componentName)
  let stable = stableWrappers.get(key)?.deref()
  if (stable) {
    let registration = registrations.get(stable)
    // A cached wrapper whose evaluation never reached the module commit keeps an
    // unpublished pending registration. Reusing it would make its old
    // implementation shadow the next successfully committed evaluation, so
    // evict it and let this evaluation's fresh wrapper become the stable one.
    if (!registration || registration.committed) return stable
  }
  stableWrappers.set(key, new WeakRef(wrapper))
  return wrapper
}
