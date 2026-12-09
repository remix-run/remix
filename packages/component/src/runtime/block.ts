import type { ComponentHandle, FrameHandle, RenderFn } from './component.ts'
import { isEntry } from './client-entries.ts'
import {
  BLOCK_THUNK,
  COMPILED_RENDER,
  componentStalenessCheck,
  defaultBlockDriver,
  defaultVdomBridge,
  Fragment,
  invariant,
  isBlockThunk,
  isEmptyChild,
  isPrimitiveChild,
  isRemixElement,
  jsx,
  roots,
  setDefaultBlockDriver,
  TypedEventTarget,
  type ElementFunction,
  type ElementProps,
  type Key,
  type RemixNode,
} from './vnode.ts'
import {
  ComponentInstance,
  createComponentErrorEvent,
  createControlledStateForElement,
  createFrameHandle,
  createScheduler,
  getDeepActiveElement,
  getFrameFrames,
  getStableIndexes,
  nextHydrationNode,
  patchHostProp,
  patchStyleObject,
  placeNodeBefore,
  resolveHostAttr,
  ROOT_VNODE,
  setInlineStyle,
  setSelectDefaultValue,
  syncProps,
  toInlineStyleValue,
  type VdomBridge,
} from './core.ts'
import type {
  BlockDriver,
  CommittedBlockNode,
  CommittedVNode,
  HydrationCursor,
  ReconcileContext,
  RootVNode,
  Scheduler,
  VirtualRoot,
  VirtualRootEventMap,
  VirtualRootOptions,
  VNodeParent,
} from './vdom.ts'
import { OnBinding } from './mixins/on-mixin.ts'
import type { RefCallback } from './mixins/ref-mixin.ts'
import {
  DirectCssState,
  getDefaultStyleManager,
  type CSSProps,
  type ServerStyleSource,
} from '../style/stylesheet.ts'

const CLEANUP_ALL = 3 // CLEANUP_HAS_WORK | CLEANUP_NO_BULK
const UNSET = {}
const ROOT_SENTINEL: { kind: 'root' } = { kind: 'root' }
const seenKeysSet = new Set<Key>()
let soleDynActive = 0
let refAbortError: DOMException | undefined

function getVdom(): VdomBridge {
  let bridge = defaultVdomBridge as VdomBridge | undefined
  invariant(bridge, 'VDOM runtime bridge is not loaded')
  return bridge
}

export type CompiledRenderFn = ((slot: Slot) => void) & { [COMPILED_RENDER]: true }
export type ControlledStateLike = ReturnType<typeof createControlledStateForElement>

export interface BlockDef<state = any> {
  m(env: BlockEnv): state
  h(parent: ParentNode, anchor: Node | null, env: BlockEnv, cursor: HydrationCursor): state
  d(state: state, detach: boolean): void
  f(state: state): Node | null
  clean?: boolean
}

export interface BlockThunk {
  [BLOCK_THUNK]: true
  def: BlockDef
  patch: (state: any, hydrated: boolean) => void
  key?: Key
}

type StyleManagerLike = {
  insert(className: string, rule: string): void
  remove(className: string): void
  adoptServerStyles?(source: ServerStyleSource): Set<string>
}

function getStyleManager(frame: FrameHandle): StyleManagerLike | undefined {
  let rt = frame.$runtime as
    | { styleManager?: StyleManagerLike; styleRoot?: ServerStyleSource }
    | undefined
  if (!rt) return undefined
  rt.styleManager ??= getDefaultStyleManager()
  if (rt.styleRoot) {
    rt.styleManager.adoptServerStyles?.(rt.styleRoot)
    rt.styleRoot = undefined
  }
  return rt.styleManager
}

function setElClass(el: Element, cls: string, isSvg: boolean): void {
  if (isSvg) {
    if (cls) el.setAttribute('class', cls)
    else el.removeAttribute('class')
  } else {
    ;(el as HTMLElement).className = cls
  }
}

function insertDom(parent: ParentNode, dom: Node, anchor: Node | null): void {
  if (anchor) parent.insertBefore(dom, anchor)
  else parent.appendChild(dom)
}

function hasFocusedDescendant(parent: ParentNode): boolean {
  let active = getDeepActiveElement(parent.getRootNode())
  return active !== null && active !== parent.ownerDocument?.body && parent.contains(active)
}

// -- Environment & Slot --

export class BlockEnv {
  reconcile: ReconcileContext
  ctx: Map<ElementFunction, ComponentHandle> | undefined
  getContext: ((type: ElementFunction) => unknown) | undefined
  svg: boolean
  parentComp: ComponentBlockSlot | null

  constructor(
    reconcile: ReconcileContext,
    ctx: Map<ElementFunction, ComponentHandle> | undefined,
    getContext: ((type: ElementFunction) => unknown) | undefined,
    svg: boolean,
    parentComp: ComponentBlockSlot | null,
  ) {
    this.reconcile = reconcile
    this.ctx = ctx
    this.getContext = getContext
    this.svg = svg
    this.parentComp = parentComp
  }

  withSvg(svg: boolean): BlockEnv {
    return this.svg === svg
      ? this
      : new BlockEnv(this.reconcile, this.ctx, this.getContext, svg, this.parentComp)
  }

  withComponent(
    comp: ComponentBlockSlot,
    ctx: Map<ElementFunction, ComponentHandle> | undefined,
  ): BlockEnv {
    return new BlockEnv(this.reconcile, ctx, this.getContext, this.svg, comp)
  }
}

// Slot kinds: 0 = empty, 1 = block, 2 = component, 3 = text, 4 = vdom fallback
export class Slot {
  kind = 0
  def: unknown = null
  state: any = null
  key: Key | undefined = undefined
  text = ''
  parent: ParentNode
  anchor: Node | null
  anchorFn: (() => Node | null) | null = null
  env: BlockEnv
  cursor: HydrationCursor | undefined
  ownerComp: ComponentBlockSlot | null = null
  ownerInstance: ComponentInstance | null = null
  ownerType: ElementFunction | null = null

  constructor(parent: ParentNode, anchor: Node | null, env: BlockEnv, cursor?: HydrationCursor) {
    this.parent = parent
    this.anchor = anchor
    this.env = env
    this.cursor = cursor
  }

  getAnchor(): Node | null {
    return this.anchorFn ? this.anchorFn() : this.anchor
  }

  getOwnerInstance(): ComponentInstance | null {
    return this.ownerInstance ?? this.ownerComp?.instance ?? this.env.parentComp?.instance ?? null
  }

  syncContext(): void {
    if (this.ownerComp) this.ownerComp.syncContext()
    else if (this.ownerInstance && this.ownerType && this.ownerInstance.hasContextValue()) {
      if (this.env.ctx?.get(this.ownerType) !== this.ownerInstance) {
        this.env.ctx = new Map(this.env.ctx).set(this.ownerType, this.ownerInstance)
      }
    }
  }

  dispose(detach: boolean): void {
    let k = this.kind
    if (!k) return
    if (k === 1) (this.def as BlockDef).d(this.state, detach)
    else if (k === 2) (this.state as ComponentBlockSlot).dispose(detach)
    else if (k === 3) {
      if (detach) (this.state as Text).remove()
    } else {
      getVdom().remove(
        this.state as CommittedVNode,
        detach ? this.parent : null,
        this.env.reconcile,
      )
    }
    this.kind = 0
    this.def = this.state = null
    this.key = undefined
    this.text = ''
  }

  edge(last = false): Node | null {
    let k = this.kind
    if (k === 1) return (this.def as BlockDef).f(this.state)
    if (k === 2) return (this.state as ComponentBlockSlot).edge(last)
    if (k === 3) return this.state as Text
    return k === 4 ? getVdom().findEdgeDomNode(this.state as CommittedVNode, last) : null
  }

  move(parent: ParentNode, anchor: Node | null, checkFocus: boolean): void {
    this.parent = parent
    if (!this.anchorFn) this.anchor = anchor
    let k = this.kind
    if (k === 1) {
      let dom = (this.def as BlockDef).f(this.state)
      if (dom) placeNodeBefore(parent, dom, anchor, checkFocus)
    } else if (k === 2) (this.state as ComponentBlockSlot).move(parent, anchor, checkFocus)
    else if (k === 3) placeNodeBefore(parent, this.state as Text, anchor, checkFocus)
    else if (k === 4) getVdom().placeVNode(this.state as CommittedVNode, parent, anchor, checkFocus)
  }
}

// -- Component Block Slot --

export class ComponentBlockSlot {
  kind: 'component' = 'component'
  type: ElementFunction
  instance: ComponentInstance
  _parent: ComponentBlockSlot | { kind: 'root' }
  env: BlockEnv
  childEnv: BlockEnv
  rootSlot: Slot
  compiledFn: ((slot: Slot) => void) | null = null
  setupDone = false

  constructor(
    type: ElementFunction,
    parent: ParentNode,
    anchor: Node | null,
    env: BlockEnv,
    cursor?: HydrationCursor,
    explicitId?: string,
  ) {
    this.type = type
    this.env = env
    this._parent = env.parentComp ?? ROOT_SENTINEL
    this.instance = new ComponentInstance(
      type,
      env.reconcile.frame,
      undefined,
      explicitId,
      (providerType: ElementFunction) =>
        this.env.ctx?.get(providerType)?.getContextValue() ?? this.env.getContext?.(providerType),
      getFrameFrames(env.reconcile.frame),
    )
    this.childEnv = env.withComponent(this, env.ctx)
    this.rootSlot = new Slot(parent, anchor, this.childEnv, cursor)
    this.rootSlot.ownerComp = this
  }

  syncContext(): void {
    if (this.instance.hasContextValue()) {
      if (!this.childEnv.ctx || this.childEnv.ctx === this.env.ctx) {
        this.childEnv.ctx = new Map(this.env.ctx).set(this.type, this.instance)
      } else {
        this.childEnv.ctx.set(this.type, this.instance)
      }
    } else if (this.childEnv.ctx !== this.env.ctx) {
      this.childEnv.ctx = this.env.ctx
    }
  }

  render(): void {
    let instance = this.instance
    if (instance.isRemoved()) return
    if (isEntry(this.type)) {
      this.syncContext()
      diffSlotVdom(this.rootSlot, jsx(this.type, instance.props), false)
      return
    }
    if (!this.setupDone) {
      let fn = instance.ensureSetup()
      this.setupDone = true
      if (COMPILED_RENDER in fn) this.compiledFn = fn as unknown as (slot: Slot) => void
    }
    this.syncContext()
    let scheduler = this.env.reconcile.scheduler
    if (this.compiledFn) {
      instance.renderCompiled(this.rootSlot, this.compiledFn)
      this.rootSlot.cursor = undefined
    } else {
      let raw = instance.renderValue()
      this.syncContext()
      diffSlotVdom(this.rootSlot, raw, false)
    }
    instance.setScheduleUpdate(scheduler, this, this.rootSlot.parent)
    let tasks = instance.flushTasks()
    if (tasks.length > 0) scheduler.enqueueTasks(tasks)
  }

  _blockUpdate(): void {
    if (!this.instance.isRemoved()) this.render()
  }

  dispose(detach: boolean): void {
    this.rootSlot.dispose(detach)
    let removeTasks = this.instance.remove()
    if (removeTasks.length > 0) this.env.reconcile.scheduler.enqueueTasks(removeTasks)
  }

  edge(last = false): Node | null {
    return this.rootSlot.edge(last)
  }

  move(parent: ParentNode, anchor: Node | null, checkFocus: boolean): void {
    this.rootSlot.move(parent, anchor, checkFocus)
    this.instance.setScheduleUpdate(this.env.reconcile.scheduler, this, parent)
  }
}

function diffSlotVdom(slot: Slot, value: RemixNode, pauseOwner: boolean): void {
  let currVNode = slot.kind === 4 ? (slot.state as CommittedVNode) : null
  if (currVNode && isRemixElement(value) && currVNode.key !== value.key) {
    slot.dispose(true)
    currVNode = null
  } else if (slot.kind !== 0 && slot.kind !== 4) {
    slot.dispose(true)
  }
  let cursor = slot.cursor
  slot.cursor = undefined
  let env = slot.env
  let root: RootVNode = {
    kind: 'root',
    type: ROOT_VNODE,
    _children: [],
    _svg: env.svg,
    _ctx: env.ctx,
    _getContext: env.getContext,
    get _rangeEnd() {
      return slot.getAnchor() ?? undefined
    },
  }
  let vParent: VNodeParent = {
    kind: 'fragment',
    type: Fragment,
    _parent: root,
    _children: [],
    _svg: env.svg,
    _ctx: env.ctx,
  }
  let owner = pauseOwner ? slot.getOwnerInstance() : null
  let prevPhase = owner ? owner.pausePhase() : 0
  try {
    slot.state = getVdom().diffRawNodes(
      currVNode,
      value,
      slot.parent,
      vParent,
      env.reconcile,
      slot.getAnchor(),
      cursor,
    )
  } finally {
    if (owner) owner.restorePhase(prevPhase)
  }
  slot.kind = 4
  slot.def = null
}

// -- Template Factory & Traversal --

export function _tpl(html: string, forceSvg = false): (isSvg?: boolean) => Node {
  let htmlRoot: Node | undefined
  let svgRoot: Node | undefined
  return (isSvg?: boolean) => {
    if (forceSvg || isSvg) {
      if (!svgRoot) {
        let tmpl = document.createElement('template')
        tmpl.innerHTML = `<svg>${html}</svg>`
        svgRoot = document.adoptNode(tmpl.content.firstChild!.firstChild!)
      }
      return svgRoot.cloneNode(true)
    }
    if (!htmlRoot) {
      let tmpl = document.createElement('template')
      tmpl.innerHTML = html
      htmlRoot = document.adoptNode(tmpl.content.firstChild!)
    }
    return htmlRoot.cloneNode(true)
  }
}

export const _c = (node: Node): any => node.firstChild
export const _n = (node: Node): any => node.nextSibling

export function _compiled(fn: (slot: Slot) => void, fallback?: RenderFn): RenderFn {
  if (!defaultBlockDriver) setDefaultBlockDriver(blockDriver)
  let out = (fallback
    ? (slot?: unknown) => (slot instanceof Slot ? (fn(slot), null) : fallback())
    : fn) as unknown as CompiledRenderFn
  out[COMPILED_RENDER] = true
  return out as unknown as RenderFn
}

export function _thunk(
  def: BlockDef,
  patch: (state: any, hydrated: boolean) => void,
  key?: Key,
): BlockThunk {
  if (!defaultBlockDriver) setDefaultBlockDriver(blockDriver)
  return { [BLOCK_THUNK]: true, def, patch, key }
}

// -- Hydration Claim Helpers --

export function _claimEl(
  cursor: HydrationCursor,
  anchor: Node | null,
  tag: string,
  isSvg: boolean,
): Element | null {
  let h = cursor.current
  let match = (node: Node | null | undefined): Element | null => {
    if (
      node?.nodeType === 1 &&
      (isSvg ? (node as Element).tagName : (node as Element).localName) === tag
    ) {
      cursor.current = node.nextSibling
      return node as Element
    }
    return null
  }
  let el = match(h)
  if (el) return el
  let next =
    h != null
      ? nextHydrationNode(h.nodeType === 1 ? h.nextSibling : h, false, anchor ?? undefined)
      : null
  if ((el = match(next))) return el

  let bad =
    h?.nodeType === 1 &&
    !((h as Element).localName === 'style' && (h as Element).hasAttribute('data-rmx-style'))
      ? (h as Element)
      : next?.nodeType === 1
        ? (next as Element)
        : null
  if (bad) console.error('Hydration mismatch:', 'tag', isSvg ? bad.tagName : bad.localName, tag)
  cursor.current = undefined
  return null
}

export function _claimTail(
  parent: Element,
  trailingStatic: number,
  tag: string,
  isSvg: boolean,
): Element | null {
  let node: Node | null = parent.lastChild
  let skip = trailingStatic
  while (node) {
    if (node.nodeType !== 8 && skip-- <= 0) {
      return node.nodeType === 1 &&
        (isSvg ? (node as Element).tagName : (node as Element).localName) === tag
        ? (node as Element)
        : null
    }
    node = node.previousSibling
  }
  return null
}

export const _claimSoleText = (parent: Element): Text =>
  parent.firstChild?.nodeType === 3 ? (parent.firstChild as Text) : document.createTextNode('')

export function _hydrateSoleText(parent: Element, textNode: Text, expected: string): void {
  if (textNode.parentNode !== parent) parent.insertBefore(textNode, parent.firstChild)
  for (let sib = textNode.nextSibling; sib?.nodeType === 3; ) {
    let next = sib.nextSibling
    sib.remove()
    sib = next
  }
  if (textNode.data !== expected) textNode.data = expected
}

export function _hydrateStatic(
  el: Element,
  attrs: readonly (readonly [string, unknown])[],
  staticClass: string,
  isSvg: boolean,
  tag: string,
): void {
  if (staticClass) {
    let cur = isSvg ? (el.getAttribute('class') ?? '') : (el as HTMLElement).className
    if (cur !== staticClass) setElClass(el, staticClass, isSvg)
  }
  let select = !isSvg && tag === 'select' ? (el as HTMLSelectElement) : null
  for (let i = 0; i < attrs.length; i++) {
    let [name, val] = attrs[i]
    if (name === 'style' && typeof val === 'string') {
      if (el.getAttribute('style') !== val) el.setAttribute('style', val)
      continue
    }
    let attr = resolveHostAttr(name, isSvg)
    if (attr !== null) patchHostProp(el, name, attr, val, undefined, isSvg, select, true, tag)
  }
}

export const _claimChildCursor = (parent: Element): HydrationCursor => ({
  current: parent.firstChild,
})

export function _claimTextCursor(
  parent: ParentNode,
  cursor: HydrationCursor,
  anchor: Node | null,
  expectedText: string,
): Text {
  let h = cursor.current
  if (!h || h === anchor || h.nodeType !== 3) {
    h = cursor.current = nextHydrationNode(h ?? null, expectedText === '', anchor ?? undefined)
  }
  if (h?.nodeType === 3) {
    let dom = h as Text
    if (dom.data !== expectedText) {
      if (dom.data.startsWith(expectedText)) dom.splitText(expectedText.length)
      else if (expectedText.startsWith(dom.data)) {
        let rem = expectedText.slice(dom.length)
        for (
          let sib = dom.nextSibling;
          rem && sib && sib !== anchor && sib.nodeType === 3;
          sib = dom.nextSibling
        ) {
          let sibText = sib as Text
          if (!rem.startsWith(sibText.data)) {
            if (sibText.data.startsWith(rem)) sibText.deleteData(0, rem.length)
            break
          }
          rem = rem.slice(sibText.length)
          sibText.remove()
        }
        dom.data = expectedText
      } else {
        console.error('Hydration mismatch:', 'text mismatch', dom.data, expectedText)
        dom.data = expectedText
      }
    }
    cursor.current = dom.nextSibling
    return dom
  }
  let dom = document.createTextNode(expectedText)
  parent.insertBefore(dom, h?.parentNode === parent ? h : anchor)
  return dom
}

// -- Core Slot Operations --

export function _block<state>(
  slot: Slot,
  def: BlockDef<state>,
  patch: (state: state, hydrated: boolean) => void,
  key?: Key,
): void {
  slot.syncContext()
  if (slot.kind === 1 && slot.def === def && slot.key === key) {
    patch(slot.state as state, false)
    return
  }
  if (slot.kind !== 0) slot.dispose(true)
  let cursor = slot.cursor
  slot.cursor = undefined
  let anc = slot.getAnchor()
  let st: state
  if (cursor && cursor.current !== undefined) {
    st = def.h(slot.parent, anc, slot.env, cursor)
    patch(st, cursor.current !== undefined)
  } else {
    st = def.m(slot.env)
    patch(st, false)
    let dom = def.f(st)
    if (dom && dom.parentNode !== slot.parent) insertDom(slot.parent, dom, anc)
  }
  slot.kind = 1
  slot.def = def
  slot.state = st
  slot.key = key
}

export function _comp(
  slot: Slot,
  type: ElementFunction,
  propsOrFn?: ((props: ElementProps) => void) | ElementProps,
  key?: Key,
  isSpread = false,
): void {
  if (isEntry(type)) {
    let props = isSpread ? (propsOrFn as ElementProps) : {}
    if (!isSpread && propsOrFn) (propsOrFn as (props: ElementProps) => void)(props)
    _dyn(slot, jsx(type, props, key))
    return
  }
  slot.syncContext()
  let owner = slot.getOwnerInstance()
  let prevPhase = owner ? owner.pausePhase() : 0
  try {
    let comp: ComponentBlockSlot
    let isInit = false
    if (
      slot.kind === 2 &&
      slot.def === type &&
      slot.key === key &&
      !(componentStalenessCheck && componentStalenessCheck(type))
    ) {
      comp = slot.state as ComponentBlockSlot
      comp.env = slot.env
      comp.rootSlot.anchorFn = slot.anchorFn
      if (!slot.anchorFn) comp.rootSlot.anchor = slot.anchor
    } else {
      if (slot.kind !== 0) slot.dispose(true)
      let cursor = slot.cursor
      slot.cursor = undefined
      comp = new ComponentBlockSlot(type, slot.parent, slot.getAnchor(), slot.env, cursor)
      comp.rootSlot.anchorFn = slot.anchorFn
      slot.kind = 2
      slot.def = type
      slot.state = comp
      slot.key = key
      isInit = true
    }
    if (isSpread) syncProps(comp.instance.props, propsOrFn as ElementProps, isInit)
    else if (propsOrFn) (propsOrFn as (props: ElementProps) => void)(comp.instance.props)
    comp.render()
  } finally {
    if (owner) owner.restorePhase(prevPhase)
  }
}

export function _empty(slot: Slot): void {
  if (slot.kind !== 0) slot.dispose(true)
  slot.cursor = undefined
}

export function _dyn(slot: Slot, value: unknown): void {
  slot.syncContext()
  if (isEmptyChild(value)) return _empty(slot)
  if (isPrimitiveChild(value)) {
    let str = typeof value === 'string' ? value : String(value)
    if (slot.kind === 3) {
      if (slot.text !== str) (slot.state as Text).data = slot.text = str
      return
    }
    if (slot.kind !== 0) slot.dispose(true)
    let cursor = slot.cursor
    slot.cursor = undefined
    let anc = slot.getAnchor()
    let dom =
      cursor && cursor.current !== undefined
        ? _claimTextCursor(slot.parent, cursor, anc, str)
        : document.createTextNode(str)
    if (dom.parentNode !== slot.parent) insertDom(slot.parent, dom, anc)
    slot.kind = 3
    slot.def = null
    slot.state = dom
    slot.text = str
    return
  }
  if (isBlockThunk(value)) {
    let thunk = value as BlockThunk
    return _block(slot, thunk.def, thunk.patch, thunk.key)
  }
  diffSlotVdom(slot, value as RemixNode, true)
}

export const _sl = (parent: ParentNode, env: BlockEnv, cur?: HydrationCursor | boolean): Slot =>
  new Slot(
    parent,
    null,
    env,
    cur === true ? _claimChildCursor(parent as Element) : cur || undefined,
  )

export const _kl = <state>(
  parent: ParentNode,
  soleChild: boolean,
  env: BlockEnv,
  def: BlockDef<state>,
): BlockList<state> => new BlockList(parent, soleChild, env, def)

export const _kc = (
  parent: ParentNode,
  soleChild: boolean,
  env: BlockEnv,
): BlockList<ComponentBlockSlot> => new BlockList(parent, soleChild, env, null)

export function _def<state extends Record<string, any>>(
  html: string,
  init: (n0: any, env: BlockEnv, h: boolean) => state | null,
  dispose?: (st: state) => void,
  flags = 0,
): BlockDef<state> {
  let forceSvg = (flags & 2) !== 0
  let dynSvg = (flags & 4) !== 0
  let tpl = _tpl(html, forceSvg)
  let tag = ''
  let def: BlockDef<state> = {
    clean: (flags & 1) !== 0,
    m: (env) => init(tpl(forceSvg || (dynSvg && env.svg)), env, false)!,
    h(par, anc, env, cur) {
      let n0 = _claimEl(
        cur,
        anc,
        (tag ||= html.slice(1, html.search(/[\s>/]/))),
        forceSvg || (dynSvg && env.svg),
      )
      if (n0) {
        let st = init(n0, env, true)
        if (st) return st
        cur.current = undefined
      }
      let st = def.m(env)
      insertDom(par, st.n0, anc)
      return st
    },
    d(st, det) {
      if (st._d) for (let i = 0; i < st._d.length; i++) st._d[i].dispose(false)
      if (st._s) {
        for (let i = 0; i < st._s.length; i++) {
          let s = st._s[i]
          if (s) {
            s.dispose(false)
            st._s[i] = null
            if (soleDynActive > 0) soleDynActive--
          }
        }
      }
      if (st._cp) {
        let sm = getStyleManager(st._env.reconcile.frame)
        for (let i = 0; i < st._cp.length; i++) if (st._cp[i]) sm?.remove(st._cp[i])
      }
      if (dispose) dispose(st)
      if (det) (st.n0 as Element).remove()
    },
    f: (st) => st.n0,
  }
  return def
}

export function _sole(
  st: Record<string, any>,
  parent: Element,
  val: unknown,
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  let prev = vals[idx]
  if (typeof val !== 'object' || val === null) {
    if (prev !== undefined && val === prev && !h) return
    let str =
      val == null || typeof val === 'boolean' ? '' : typeof val === 'string' ? val : String(val)
    let textNode: Text = ((st._t ??= [])[idx] ??= h
      ? _claimSoleText(parent)
      : (parent.firstChild as Text))
    let slot: Slot | null | undefined = st._s?.[idx]
    if (slot) {
      slot.dispose(true)
      soleDynActive--
      st._s[idx] = null
      textNode.data = str
      parent.appendChild(textNode)
    } else if (h) _hydrateSoleText(parent, textNode, str)
    else if (str !== prev) textNode.data = str
    vals[idx] = val === undefined ? '' : val
    return
  }
  let textNode: Text = ((st._t ??= [])[idx] ??= h
    ? _claimSoleText(parent)
    : (parent.firstChild as Text))
  let slots: (Slot | null)[] = (st._s ??= [])
  let slot = slots[idx]
  if (!slot) {
    if (!h && textNode.parentNode === parent) textNode.remove()
    slot = slots[idx] = new Slot(parent, null, st._env, h ? _claimChildCursor(parent) : undefined)
    soleDynActive++
  }
  _dyn(slot, val)
  vals[idx] = UNSET
}

export function _soleMix(
  st: Record<string, any>,
  parent: Element,
  parts: unknown[],
  h: boolean,
  idx: number,
): void {
  let str = ''
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i]
    if (typeof p === 'object' && p !== null) return _sole(st, parent, parts, h, idx)
    if (p != null && typeof p !== 'boolean') str += p
  }
  _sole(st, parent, str, h, idx)
}

export function _sp(
  st: Record<string, any>,
  el: Element,
  prop: string,
  next: unknown,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  let prev = vals[idx]
  if (next === prev) return
  let val = toInlineStyleValue(prop, next)
  if (val !== undefined) setInlineStyle((el as HTMLElement).style, prop, val)
  else if (prev !== undefined) setInlineStyle((el as HTMLElement).style, prop, '')
  vals[idx] = next
}

export function _cls(
  st: Record<string, any>,
  el: Element,
  next: unknown,
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  let v = (next as string) || ''
  if (h ? (el as HTMLElement).className !== v : v !== vals[idx]) (el as HTMLElement).className = v
  vals[idx] = v
}

export function _ap(
  st: Record<string, any>,
  el: Element,
  name: string,
  next: unknown,
  h: boolean,
  idx: number,
  tag = '',
  isSvg = false,
): void {
  let vals: unknown[] = (st._v ??= [])
  let prev = vals[idx]
  if (next === prev && !h) return
  let attr = resolveHostAttr(name, isSvg)
  if (attr !== null) {
    patchHostProp(
      el,
      name,
      attr,
      next,
      prev,
      isSvg,
      !isSvg && tag === 'select' ? (el as HTMLSelectElement) : null,
      h,
      tag,
    )
  }
  vals[idx] = next
}

export function _createRoot(container: HTMLElement, options: VirtualRootOptions = {}): VirtualRoot {
  let bridge = defaultVdomBridge as VdomBridge | undefined
  if (bridge) return bridge.createRoot(container, options)

  let rootTarget = new TypedEventTarget<VirtualRootEventMap>()
  let scheduler =
    options.scheduler ?? createScheduler(container.ownerDocument ?? document, rootTarget)
  let context: ReconcileContext = {
    scheduler,
    frame: options.frame ?? createFrameHandle(),
    rootTarget,
    styles: options.styleManager,
  }
  let rootSlot = new Slot(
    container,
    null,
    new BlockEnv(context, undefined, options.getContext, false, null),
  )
  let hydrated = false
  let disposed = false
  let lastElement: RemixNode = null

  let root: VirtualRoot = Object.assign(rootTarget, {
    render(element: RemixNode) {
      if (disposed) return
      lastElement = element
      let isInitial = !hydrated
      hydrated = true
      scheduler.enqueueWork([
        () => {
          if (disposed) return
          try {
            rootSlot.cursor =
              isInitial && container.firstChild ? { current: container.firstChild } : undefined
            if (isRemixElement(element) && typeof element.type === 'function') {
              _comp(rootSlot, element.type as ElementFunction, element.props, element.key, true)
            } else {
              _dyn(rootSlot, element)
            }
            rootSlot.cursor = undefined
          } catch (error) {
            console.error(error)
            rootTarget.dispatchEvent(createComponentErrorEvent(error))
          }
        },
      ])
      scheduler.dequeue()
    },
    reconcile() {
      if (!disposed && hydrated) root.render(lastElement)
    },
    dispose() {
      if (disposed) return
      disposed = true
      roots.delete(root)
      rootSlot.dispose(true)
      scheduler.dequeue()
    },
    flush() {
      scheduler.dequeue()
    },
  })
  roots.add(root)
  return root
}

// -- Direct DOM, Form & Mixin Helpers --

export function _class(
  el: Element,
  prev: string,
  next: unknown,
  staticClass: string,
  isSvg: boolean,
): string {
  let dyn = typeof next === 'string' ? next : next ? String(next) : ''
  let merged = staticClass ? (dyn ? `${staticClass} ${dyn}` : staticClass) : dyn
  if (merged !== prev) setElClass(el, merged, isSvg)
  return merged
}

export function _styleObj(el: Element, prev: unknown, next: unknown): unknown {
  if (next === prev) return prev
  if (typeof next === 'string') el.setAttribute('style', next)
  else if (next && typeof next === 'object') {
    let prevObj = prev && typeof prev === 'object' ? (prev as Record<string, unknown>) : undefined
    if (prev !== undefined && !prevObj) el.removeAttribute('style')
    patchStyleObject(el, prevObj, next as Record<string, unknown>)
  } else el.removeAttribute('style')
  return next
}

export function _ctrl(
  el: Element,
  tag: string,
  state: ControlledStateLike | undefined,
  value: unknown,
  checked: unknown,
  scheduler: Scheduler,
): ControlledStateLike | undefined {
  if (!state && value === undefined && checked === undefined) return state
  let ctrl = (state ??= createControlledStateForElement(el, scheduler))
  ctrl.update(tag, { value, checked })
  return ctrl
}

export function _initSelect(
  el: Element,
  value: unknown,
  defaultValue: unknown,
  hydrated: boolean,
): void {
  if (hydrated) return
  let select = el as HTMLSelectElement
  let v = value ?? defaultValue
  if (v != null)
    setSelectDefaultValue(select, v, !select.multiple || (value != null && !Array.isArray(v)))
}

export const _initOption = (el: Element, selected: unknown, hydrated: boolean): void => {
  if (!hydrated) (el as HTMLOptionElement).defaultSelected = selected === '' || Boolean(selected)
}

export function _checkHydrateEdit(
  el: Element,
  tag: string,
  scheduler: Scheduler,
): 'value' | 'checked' | undefined {
  let edited: 'value' | 'checked' | undefined
  if (
    tag === 'input' &&
    ((el as HTMLInputElement).type === 'checkbox' || (el as HTMLInputElement).type === 'radio')
  ) {
    if ((el as HTMLInputElement).checked !== (el as HTMLInputElement).defaultChecked)
      edited = 'checked'
  } else if (tag === 'input' || tag === 'textarea') {
    let field = el as HTMLInputElement | HTMLTextAreaElement
    if (field.value !== field.defaultValue) {
      let pristine = field.cloneNode() as HTMLInputElement | HTMLTextAreaElement
      pristine.value = field.defaultValue
      if (pristine.value !== field.value) edited = 'value'
    }
  }
  if (edited) {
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
          (el instanceof HTMLInputElement && /^(?:checkbox|radio|range|color|file)$/.test(el.type))
        ) {
          el.dispatchEvent(new Event('change', { bubbles: true }))
        }
      },
    ])
  }
  return edited
}

type EventHandler = (event: any, signal: AbortSignal) => void | Promise<void>

export function _on(
  el: Element,
  type: string,
  handler: EventHandler,
  capture?: boolean,
): OnBinding {
  let binding = new OnBinding([type, handler, capture])
  binding.attach(el)
  return binding
}

export function _onBind(
  prev: OnBinding | undefined,
  el: Element,
  type: string,
  handler: EventHandler,
  capture?: boolean,
): OnBinding {
  if (!prev) return _on(el, type, handler, capture)
  prev.handler = handler
  let cap = !!capture
  if (prev.type !== type || prev.capture !== cap) {
    prev.detach(el)
    prev.abort()
    prev.type = type
    prev.capture = cap
    prev.attach(el)
  }
  return prev
}

class BlockRefState {
  cb?: RefCallback<any>
  ctrl?: AbortController
  dom?: Element
  pending?: Element
  mounted = false

  bind(el: Element, cb: RefCallback<any>, scheduler: Scheduler): void {
    this.cb = cb
    if (this.dom !== el) {
      this.dom = el
      this.mounted = false
    }
    if (this.mounted) return
    this.mounted = true
    if (this.pending === el) return
    this.pending = el
    scheduler.enqueueCommitTarget(this)
  }

  flushBind(): void {
    let el = this.pending
    this.pending = undefined
    let cb = this.cb
    if (!el || !cb || this.dom !== el) return
    if (cb.length >= 2) cb(el, (this.ctrl = new AbortController()).signal)
    else (cb as (node: Element) => void)(el)
  }

  teardown(): void {
    this.dom = this.pending = this.cb = undefined
    this.mounted = false
    if (this.ctrl) {
      this.ctrl.abort((refAbortError ??= new DOMException('', 'AbortError')))
      this.ctrl = undefined
    }
  }
}

export function _refBind(
  prev: BlockRefState | undefined,
  el: Element,
  cb: RefCallback<any>,
  scheduler: Scheduler,
): BlockRefState {
  let state = prev ?? new BlockRefState()
  state.bind(el, cb, scheduler)
  return state
}

export const _refDispose = (state: BlockRefState): void => state.teardown()
export const _cssStatic = (env: BlockEnv, selector: string, rule: string): void => {
  getStyleManager(env.reconcile.frame)?.insert(selector, rule)
}
export const _cssStaticRemove = (env: BlockEnv, selector: string): void => {
  getStyleManager(env.reconcile.frame)?.remove(selector)
}
export function _cssPick(
  st: Record<string, any>,
  env: BlockEnv,
  pair: readonly [string, string] | undefined | null | false,
  idx: number,
): string {
  let active: string[] = (st._cp ??= [])
  let prev = active[idx] ?? ''
  let next = pair ? pair[0] : ''
  if (next !== prev) {
    let sm = getStyleManager(env.reconcile.frame)
    if (prev) sm?.remove(prev)
    if (next) sm?.insert(next, (pair as readonly [string, string])[1])
    active[idx] = next
  }
  return next
}
export const _cssDynDispose = (state: DirectCssState | undefined): void => {
  state?.teardown()
}

export function _cssDyn(
  el: Element,
  env: BlockEnv,
  state: DirectCssState | undefined,
  styles: CSSProps,
  baseClass: string,
  isSvg: boolean,
): DirectCssState {
  let cssState = state ?? new DirectCssState()
  let prevClass = cssState.className
  cssState.sync(env.reconcile.frame, { type: null, args: [styles] })
  if (cssState.className !== prevClass) {
    let merged = baseClass
      ? cssState.className
        ? `${baseClass} ${cssState.className}`
        : baseClass
      : cssState.className
    setElClass(el, merged, isSvg)
  }
  return cssState
}

// -- Compiled Lists (_each / _eachComp / _eachUnkeyed) --

function warnDuplicateKeys(keys: readonly Key[]): boolean {
  if (keys.length <= 1) return false
  let dups: Set<Key> | undefined
  try {
    for (let i = 0; i < keys.length; i++) {
      let k = keys[i]
      if (k == null) continue
      let sz = seenKeysSet.size
      if (seenKeysSet.add(k).size === sz) (dups ??= new Set()).add(k)
    }
  } finally {
    seenKeysSet.clear()
  }
  if (dups?.size) {
    console.warn(
      `Duplicate keys detected in siblings: ${Array.from(dups, (k) => `"${String(k)}"`).join(', ')}. Keys should be unique.`,
    )
    return true
  }
  return false
}

export class BlockList<entry = any> {
  keys: Key[] = []
  items: entry[] = []
  hasDups = false
  parent: ParentNode
  anchor: Node | null = null
  anchorFn: (() => Node | null) | null = null
  soleChild: boolean
  env: BlockEnv
  def: BlockDef<entry> | null
  type: ElementFunction | null = null

  constructor(parent: ParentNode, soleChild: boolean, env: BlockEnv, def: BlockDef<entry> | null) {
    this.parent = parent
    this.soleChild = soleChild
    this.env = env
    this.def = def
  }

  getAnchor(): Node | null {
    return this.anchorFn ? this.anchorFn() : this.anchor
  }

  itemEdge(item: entry, last: boolean): Node | null {
    return this.def ? this.def.f(item) : (item as ComponentBlockSlot).edge(last)
  }

  disposeItem(item: entry, detach: boolean): void {
    if (this.def) this.def.d(item, detach)
    else (item as ComponentBlockSlot).dispose(detach)
  }

  edge(last = false): Node | null {
    let items = this.items
    for (
      let i = last ? items.length - 1 : 0;
      last ? i >= 0 : i < items.length;
      i += last ? -1 : 1
    ) {
      let dom = this.itemEdge(items[i], last)
      if (dom) return dom
    }
    return null
  }

  dispose(detach: boolean): void {
    let items = this.items
    if (items.length === 0) return
    let clean = Boolean(this.def?.clean) && soleDynActive === 0
    if (detach && this.soleChild) {
      if (!clean) for (let i = 0; i < items.length; i++) this.disposeItem(items[i], false)
      this.parent.textContent = ''
    } else if (!clean || detach) {
      for (let i = 0; i < items.length; i++) this.disposeItem(items[i], detach)
    }
    this.keys = []
    this.items = []
    this.hasDups = false
  }
}

interface KeyedOps<item, entry> {
  mount(
    parent: ParentNode | null,
    anchor: Node | null,
    item: item,
    index: number,
    cur?: HydrationCursor,
  ): entry
  move(entry: entry, parent: ParentNode, anchor: Node | null, checkFocus: boolean): void
  afterFrag?(entry: entry, parent: ParentNode, anchor: Node | null): void
  singleDom?: boolean
}

function reconcileKeyed<item, entry>(
  list: BlockList<entry>,
  source: readonly item[],
  getKey: (item: item, index: number) => Key,
  patch: (entry: entry, item: item, index: number, hydrated: boolean) => void,
  ops: KeyedOps<item, entry>,
  rawCursor?: HydrationCursor | boolean,
): void {
  let { keys: prevKeys, items: prevItems, parent } = list
  let prevLen = prevItems.length
  let nextLen = source.length
  let anchor = list.getAnchor()
  let cursor = rawCursor === true ? _claimChildCursor(parent as Element) : rawCursor || undefined

  if (nextLen === 0) return list.dispose(true)

  let commit = (keys: Key[], items: entry[]) => {
    list.hasDups = warnDuplicateKeys(keys)
    list.keys = keys
    list.items = items
  }
  let allocNext = (start: number, prevEnd: number, nextEnd: number): [Key[], entry[]] => {
    let keys = new Array<Key>(nextLen)
    let items = new Array<entry>(nextLen)
    for (let i = 0; i < start; i++) {
      keys[i] = prevKeys[i]
      items[i] = prevItems[i]
    }
    for (let i = prevEnd + 1, j = nextEnd + 1; i < prevLen; i++, j++) {
      keys[j] = prevKeys[i]
      items[j] = prevItems[i]
    }
    return [keys, items]
  }
  let mountRange = (
    from: number,
    to: number,
    insertAnchor: Node | null,
    keysOut: Key[],
    itemsOut: entry[],
    push: boolean,
    skipKeys = false,
  ) => {
    let frag = to > from ? document.createDocumentFragment() : null
    for (let i = from; i <= to; i++) {
      let item = source[i]
      let entry = ops.mount(frag ?? parent, frag ? null : insertAnchor, item, i)
      if (frag && ops.afterFrag) ops.afterFrag(entry, parent, anchor)
      if (push) {
        if (!skipKeys) keysOut.push(getKey(item, i))
        itemsOut.push(entry)
      } else {
        if (!skipKeys) keysOut[i] = getKey(item, i)
        itemsOut[i] = entry
      }
    }
    if (frag) parent.insertBefore(frag, insertAnchor)
  }

  if (prevLen === 0) {
    let nextKeys = new Array<Key>(nextLen)
    let nextItems = new Array<entry>(nextLen)
    if (cursor && cursor.current !== undefined) {
      for (let i = 0; i < nextLen; i++) {
        nextKeys[i] = getKey(source[i], i)
        nextItems[i] = ops.mount(parent, anchor, source[i], i, cursor)
      }
    } else mountRange(0, nextLen - 1, anchor, nextKeys, nextItems, false)
    return commit(nextKeys, nextItems)
  }

  let start = 0
  let prevEnd = prevLen - 1
  let nextEnd = nextLen - 1

  if (!list.hasDups) {
    let minLen = prevLen < nextLen ? prevLen : nextLen
    while (start < minLen && prevKeys[start] === getKey(source[start], start)) {
      patch(prevItems[start], source[start], start, false)
      start++
    }
    if (start === prevLen && start === nextLen) return
    if (start === prevLen) {
      mountRange(start, nextLen - 1, anchor, prevKeys, prevItems, true)
      list.hasDups = warnDuplicateKeys(prevKeys)
      return
    }
    if (start === nextLen) {
      for (let i = start; i < prevLen; i++) list.disposeItem(prevItems[i], true)
      prevKeys.length = prevItems.length = nextLen
      return
    }
    while (
      prevEnd >= start &&
      nextEnd >= start &&
      prevKeys[prevEnd] === getKey(source[nextEnd], nextEnd)
    ) {
      patch(prevItems[prevEnd], source[nextEnd], nextEnd, false)
      prevEnd--
      nextEnd--
    }
    if (start > prevEnd) {
      let [nextKeys, nextItems] = allocNext(start, prevEnd, nextEnd)
      mountRange(
        start,
        nextEnd,
        list.itemEdge(prevItems[prevEnd + 1], false) ?? anchor,
        nextKeys,
        nextItems,
        false,
      )
      return commit(nextKeys, nextItems)
    }
    if (start > nextEnd) {
      for (let i = start; i <= prevEnd; i++) list.disposeItem(prevItems[i], true)
      prevKeys.splice(start, prevEnd - start + 1)
      prevItems.splice(start, prevEnd - start + 1)
      return
    }

    // Pure 2-element swap fast path
    if (ops.singleDom && prevLen === nextLen && prevEnd > start) {
      let kStart = getKey(source[start], start)
      let kEnd = getKey(source[nextEnd], nextEnd)
      if (prevKeys[start] === kEnd && prevKeys[prevEnd] === kStart) {
        let midMatch = true
        for (let i = start + 1; i < prevEnd; i++) {
          if (prevKeys[i] !== getKey(source[i], i)) {
            midMatch = false
            break
          }
        }
        if (midMatch) {
          let a = prevItems[start]
          let b = prevItems[prevEnd]
          let aDom = list.itemEdge(a, false)
          let bDom = list.itemEdge(b, false)
          if (aDom && bDom) {
            let afterA = aDom.nextSibling
            let afterB = bDom.nextSibling
            let checkFocus = hasFocusedDescendant(parent)
            if (afterA === bDom) placeNodeBefore(parent, bDom, aDom, checkFocus)
            else {
              placeNodeBefore(parent, aDom, afterB, checkFocus)
              placeNodeBefore(parent, bDom, afterA, checkFocus)
            }
          }
          prevKeys[start] = kStart
          prevKeys[prevEnd] = kEnd
          prevItems[start] = b
          prevItems[prevEnd] = a
          for (let i = start; i <= nextEnd; i++) patch(prevItems[i], source[i], i, false)
          return
        }
      }
    }
  }

  let oldMidLen = prevEnd - start + 1
  let newMidLen = nextEnd - start + 1
  let oldKeyMap = new Map<Key, number>()
  for (let i = start; i <= prevEnd; i++) oldKeyMap.set(prevKeys[i], i)

  let [nextKeys, nextItems] = allocNext(start, prevEnd, nextEnd)
  let matches = new Int32Array(newMidLen)
  let usedOld = new Uint8Array(oldMidLen)
  let reused = 0
  let lastOldIndex = -1
  let moved = false

  for (let i = 0; i < newMidLen; i++) {
    let idx = start + i
    let oldIdx = oldKeyMap.get((nextKeys[idx] = getKey(source[idx], idx)))
    if (oldIdx !== undefined && !usedOld[oldIdx - start]) {
      usedOld[oldIdx - start] = 1
      matches[i] = oldIdx
      reused++
      if (oldIdx < lastOldIndex) moved = true
      else lastOldIndex = oldIdx
    } else matches[i] = -1
  }

  if (reused === 0 && list.soleChild && start === 0 && prevEnd === prevLen - 1) {
    list.dispose(true)
    mountRange(0, nextLen - 1, anchor, nextKeys, nextItems, false, true)
    return commit(nextKeys, nextItems)
  }

  if (reused < oldMidLen) {
    for (let i = 0; i < oldMidLen; i++)
      if (!usedOld[i]) list.disposeItem(prevItems[start + i], true)
  }
  for (let i = 0; i < newMidLen; i++) {
    let idx = start + i
    let oldIdx = matches[i]
    if (oldIdx >= 0) {
      patch((nextItems[idx] = prevItems[oldIdx]), source[idx], idx, false)
    } else {
      nextItems[idx] = ops.mount(null, anchor, source[idx], idx)
    }
  }

  let placementAnchor: Node | null =
    nextEnd + 1 < nextLen ? (list.itemEdge(nextItems[nextEnd + 1], false) ?? anchor) : anchor
  let checkFocus = moved && hasFocusedDescendant(parent)
  let stable = moved ? getStableIndexes(matches) : null
  let stableCursor = stable ? stable.length - 1 : -1

  for (let i = newMidLen - 1; i >= 0; i--) {
    let entry = nextItems[start + i]
    if (!moved) {
      if (matches[i] < 0) ops.move(entry, parent, placementAnchor, false)
    } else if (stableCursor >= 0 && stable![stableCursor] === i) stableCursor--
    else ops.move(entry, parent, placementAnchor, checkFocus)
    placementAnchor = list.itemEdge(entry, false) ?? placementAnchor
  }
  commit(nextKeys, nextItems)
}

export function _each<item, state>(
  list: BlockList<state>,
  source: readonly item[],
  getKey: (item: item, index: number) => Key,
  patchItem: (state: state, item: item, index: number, hydrated: boolean) => void,
  cursor?: HydrationCursor | boolean,
): void {
  let def = list.def!
  let env = list.env
  reconcileKeyed(
    list,
    source,
    getKey,
    patchItem,
    {
      singleDom: true,
      mount(par, anc, item, i, cur) {
        if (cur) {
          let st = def.h(par!, anc, env, cur)
          patchItem(st, item, i, cur.current !== undefined)
          return st
        }
        let st = def.m(env)
        patchItem(st, item, i, false)
        if (par) {
          let dom = def.f(st)
          if (dom) par.insertBefore(dom, anc)
        }
        return st
      },
      move(st, par, anc, checkFocus) {
        let dom = def.f(st)
        if (dom) placeNodeBefore(par, dom, anc, checkFocus)
      },
    },
    cursor,
  )
}

export function _eachComp<item>(
  list: BlockList<ComponentBlockSlot>,
  type: ElementFunction,
  source: readonly item[],
  getKey: (item: item, index: number) => Key,
  setProps: (props: ElementProps, item: item, index: number) => void,
  cursor?: HydrationCursor | boolean,
  isSpread = false,
): void {
  if (list.type !== type) {
    if (list.items.length > 0) list.dispose(true)
    list.type = type
  }
  let env = list.env
  let owner = env.parentComp?.instance ?? null
  let prevPhase = owner ? owner.pausePhase() : 0
  let applyProps = (comp: ComponentBlockSlot, item: item, i: number, isInit: boolean) => {
    if (isSpread) {
      let nextObj: ElementProps = {}
      setProps(nextObj, item, i)
      syncProps(comp.instance.props, nextObj, isInit)
    } else setProps(comp.instance.props, item, i)
  }
  try {
    reconcileKeyed(
      list,
      source,
      getKey,
      (comp, item, i) => {
        comp.env = env
        applyProps(comp, item, i, false)
        comp.render()
      },
      {
        mount(par, anc, item, i, cur) {
          let comp = new ComponentBlockSlot(type, par ?? list.parent, anc, env, cur)
          applyProps(comp, item, i, true)
          comp.render()
          comp.rootSlot.anchorFn = () => {
            let items = list.items
            let idx = items.indexOf(comp)
            if (idx >= 0) {
              for (let j = idx + 1; j < items.length; j++) {
                let dom = items[j].edge(false)
                if (dom) return dom
              }
            }
            return list.getAnchor()
          }
          return comp
        },
        afterFrag(comp, par, anc) {
          comp.rootSlot.parent = par
          comp.rootSlot.anchor = anc
          comp.instance.setScheduleUpdate(env.reconcile.scheduler, comp, par)
        },
        move: (comp, par, anc, checkFocus) => comp.move(par, anc, checkFocus),
      },
      cursor,
    )
  } finally {
    if (owner) owner.restorePhase(prevPhase)
  }
}

export function _eachUnkeyed<item, state>(
  list: BlockList<state>,
  source: readonly item[],
  patchItem: (state: state, item: item, index: number, hydrated: boolean) => void,
  rawCursor?: HydrationCursor | boolean,
): void {
  let { items: prevItems, parent, env } = list
  let def = list.def!
  let prevLen = prevItems.length
  let nextLen = source.length
  let anchor = list.getAnchor()
  let cursor = rawCursor === true ? _claimChildCursor(parent as Element) : rawCursor || undefined

  if (nextLen === 0) return list.dispose(true)
  if (prevLen === 0 && cursor && cursor.current !== undefined) {
    let nextItems = new Array<state>(nextLen)
    for (let i = 0; i < nextLen; i++) {
      let st = def.h(parent, anchor, env, cursor)
      patchItem(st, source[i], i, cursor.current !== undefined)
      nextItems[i] = st
    }
    list.items = nextItems
    return
  }

  for (let i = 0, common = Math.min(prevLen, nextLen); i < common; i++) {
    patchItem(prevItems[i], source[i], i, false)
  }
  if (nextLen > prevLen) {
    let frag = nextLen - prevLen > 1 ? document.createDocumentFragment() : null
    for (let i = prevLen; i < nextLen; i++) {
      let st = def.m(env)
      patchItem(st, source[i], i, false)
      let dom = def.f(st)
      if (dom) (frag ?? parent).insertBefore(dom, frag ? null : anchor)
      prevItems.push(st)
    }
    if (frag) parent.insertBefore(frag, anchor)
  } else if (prevLen > nextLen) {
    for (let i = nextLen; i < prevLen; i++) def.d(prevItems[i], true)
    prevItems.length = nextLen
  }
}

// -- VDOM Bridge Driver --

function bridgeBlock(
  curr: CommittedVNode | null,
  vParent: VNodeParent,
  domParent: ParentNode,
  context: ReconcileContext,
  anchor: Node | null | undefined,
  cursor: HydrationCursor | undefined,
  run: (slot: Slot, reuse: boolean) => void,
  anchorTarget?: CommittedVNode,
  key?: Key,
): CommittedBlockNode {
  let vdom = getVdom()
  let reuse = curr?.kind === 'block'
  let getCtx = (type: ElementFunction) => vdom.findContextFromAncestry(vParent, type)
  let slot: Slot
  if (reuse) {
    slot = (curr as CommittedBlockNode)._slot as Slot
    slot.env.ctx = vParent._ctx
    slot.env.getContext = getCtx
    slot.env.svg = vParent._svg
    slot.parent = domParent
    slot.cursor = cursor
    slot.anchor = anchor ?? null
  } else {
    slot = new Slot(
      domParent,
      anchor ?? null,
      new BlockEnv(context, vParent._ctx, getCtx, vParent._svg, null),
      cursor,
    )
  }
  let target = anchorTarget ?? (reuse ? curr! : undefined)
  if (target) {
    slot.anchorFn =
      anchorTarget || anchor === undefined
        ? () => vdom.findNextSiblingDomAnchor(target, anchor)
        : null
  }
  try {
    run(slot, reuse)
  } finally {
    slot.cursor = undefined
    if (target) slot.anchorFn = () => vdom.findNextSiblingDomAnchor(target)
  }
  if (reuse) {
    let node = curr as CommittedBlockNode
    node._parent = vParent
    node._ctx = vParent._ctx
    node._svg = vParent._svg
    node.type = slot.def
    if (key !== undefined) node.key = key
    return node
  }
  let committed: CommittedBlockNode = {
    kind: 'block',
    type: slot.def,
    key,
    _parent: vParent,
    _svg: vParent._svg,
    _ctx: vParent._ctx,
    _cleanup: CLEANUP_ALL,
    _slot: slot,
    _dispose: (detach) => slot.dispose(detach),
    _edge: (last) => slot.edge(last),
    _move: (parent, anc, checkFocus) => slot.move(parent, anc, checkFocus),
  }
  if (!target) slot.anchorFn = () => vdom.findNextSiblingDomAnchor(committed)
  return committed
}

const blockDriver: BlockDriver = {
  renderCompiledComponent(
    currContent,
    next,
    handle,
    compiledFn,
    domParent,
    context,
    anchor,
    cursor,
  ) {
    if (currContent && currContent.kind !== 'block') {
      getVdom().remove(currContent, domParent, context)
      currContent = null
    }
    return bridgeBlock(
      currContent,
      next,
      domParent,
      context,
      anchor,
      cursor,
      (slot, reuse) => {
        if (!reuse) {
          slot.ownerInstance = handle
          slot.ownerType = next.type
        }
        handle.renderCompiled(slot, compiledFn as (slot: unknown) => void)
      },
      next,
    )
  },
  reconcileThunk(curr, rawThunk, domParent, vParent, context, anchor, cursor) {
    let thunk = rawThunk as BlockThunk
    return bridgeBlock(
      curr,
      vParent,
      domParent,
      context,
      anchor,
      cursor,
      (slot) => _block(slot, thunk.def, thunk.patch, thunk.key),
      undefined,
      thunk.key,
    )
  },
}
