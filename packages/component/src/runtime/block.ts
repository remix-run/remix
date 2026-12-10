import type { ComponentHandle, RenderFn } from './component.ts'
import { isEntry } from './client-entries.ts'
import {
  BLOCK_THUNK,
  COMPILED_RENDER,
  componentStalenessCheck,
  defaultBlockDriver,
  defaultMixinDriver,
  defaultVdomBridge,
  DIRECT_EVENT,
  Fragment,
  FRAME_NODE,
  getAbortError,
  invariant,
  isBlockThunk,
  isEmptyChild,
  isPrimitiveChild,
  isRemixElement,
  jsx,
  MIXIN_RUNTIME,
  normalizeChildren,
  PORTAL_NODE,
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
  createControlledStateForElement,
  createFrameHandle,
  createScheduler,
  detectHydrateEdit,
  enqueueHydrateEditReplay,
  getFrameFrames,
  getStableIndexes,
  hasFocusedDescendant,
  hasServerContent,
  isStyleObject,
  nextHydrationNode,
  patchHostProp,
  patchStyleObject,
  placeNodeBefore,
  resolveHostAttr,
  restoreAncestorSelect,
  ROOT_VNODE,
  setInlineStyle,
  setSelectDefaultValue,
  SVG_NS,
  syncProps,
  toInlineStyleValue,
  type ControlledState,
  type VdomBridge,
} from './core.ts'
import type {
  BlockDriver,
  CommittedBlockNode,
  CommittedVNode,
  HydrationCursor,
  ReconcileContext,
  RootVNode,
  VirtualRoot,
  VirtualRootEventMap,
  VirtualRootOptions,
  VNodeParent,
} from './vdom.ts'
import type { BlockMixState, MixinDriver } from './mixins/mixin.ts'
import {
  OnBinding,
  type DirectEventState,
  type DirectEventSync,
  type OnMixinDescriptor,
} from './mixins/on-mixin.ts'
import type { RefCallback } from './mixins/ref-mixin.ts'
import { DirectCssState, getFrameStyleRuntime, type CSSProps } from '../style/stylesheet.ts'

const CLEANUP_ALL = 3 // CLEANUP_HAS_WORK | CLEANUP_NO_BULK
const UNSET = {}
const ROOT_SENTINEL: { kind: 'root' } = { kind: 'root' }
const seenKeysSet = new Set<Key>()
let soleDynActive = 0

function getVdom(): VdomBridge {
  let bridge = defaultVdomBridge
  invariant(bridge, 'VDOM runtime bridge is not loaded')
  return bridge
}

export type CompiledRenderFn = ((slot: Slot) => void) & { [COMPILED_RENDER]: true }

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
  patch?: ((state: any, hydrated: boolean) => void) | 0
  key?: Key
}

interface BlockEnv {
  r: ReconcileContext
  c: Map<ElementFunction, ComponentHandle> | undefined
  g: ((type: ElementFunction) => unknown) | undefined
  svg: boolean
  p: { kind: string; _parent?: any } | null
  o: ComponentInstance | null
}

interface CompSlot {
  kind: 'component'
  type: ElementFunction
  _parent: { kind: string; _parent?: any }
  _blockUpdate(): void
  i: ComponentInstance
  e: BlockEnv
  ce: BlockEnv
  cb: Map<ElementFunction, ComponentHandle> | undefined
  s: Slot
}

function setElClass(el: Element, cls: string, isSvg: boolean): void {
  if (!cls) el.removeAttribute('class')
  else if (isSvg) el.setAttribute('class', cls)
  else (el as HTMLElement).className = cls
}

function insertDom(parent: ParentNode, dom: Node, anchor: Node | null): void {
  if (anchor) parent.insertBefore(dom, anchor)
  else parent.appendChild(dom)
}

function isServerStyleEl(node: Node): boolean {
  return (
    node.nodeType === 1 &&
    (node as Element).localName === 'style' &&
    (node as Element).hasAttribute('data-rmx-style')
  )
}

const getAnchor = (x: { anchor: Node | null; anchorFn: (() => Node | null) | null }): Node | null =>
  x.anchorFn ? x.anchorFn() : x.anchor

export const _svg = (env: BlockEnv, svg: boolean): BlockEnv =>
  env.svg === svg ? env : Object.assign(Object.create(env) as BlockEnv, { svg })

// -- Slot & Component Block Slot --

// Slot kinds: 0 = empty, 1 = block, 2 = component, 3 = text, 4 = vdom fallback, 5 = slot array
export class Slot {
  k = 0
  d: unknown = null
  s: any = null
  y: Key | undefined = undefined
  t = ''
  p: ParentNode
  anchor: Node | null
  anchorFn: (() => Node | null) | null = null
  e: BlockEnv
  u: HydrationCursor | undefined
  oc: CompSlot | null = null
  ot: ElementFunction | null = null

  constructor(p: ParentNode, anchor: Node | null, e: BlockEnv, u?: HydrationCursor) {
    this.p = p
    this.anchor = anchor
    this.e = e
    this.u = u
  }

  dispose(detach: boolean): void {
    let k = this.k
    if (!k) return
    if (k === 1) (this.d as BlockDef).d(this.s, detach)
    else if (k === 2) disposeComp(this.s as CompSlot, detach)
    else if (k === 3) {
      if (detach) (this.s as Text).remove()
    } else if (k === 5) {
      let list = this.s as Slot[]
      for (let i = 0; i < list.length; i++) list[i].dispose(detach)
    } else getVdom().remove(this.s as CommittedVNode, detach ? this.p : null, this.e.r)
    this.k = 0
    this.d = this.s = null
    this.y = undefined
    this.t = ''
  }

  edge(last = false): Node | null {
    let k = this.k
    if (k === 1) return (this.d as BlockDef).f(this.s)
    if (k === 2) return (this.s as CompSlot).s.edge(last)
    if (k === 3) return this.s as Text
    if (k === 5) {
      let list = this.s as Slot[]
      for (
        let i = last ? list.length - 1 : 0;
        last ? i >= 0 : i < list.length;
        i += last ? -1 : 1
      ) {
        let dom = list[i].edge(last)
        if (dom) return dom
      }
      return null
    }
    return k === 4 ? getVdom().findEdgeDomNode(this.s as CommittedVNode, last) : null
  }
}

function syncSlotCtx(slot: Slot): void {
  if (slot.oc) syncCompCtx(slot.oc)
  else if (
    slot.e.o &&
    slot.ot &&
    slot.e.o.hasContextValue() &&
    slot.e.c?.get(slot.ot) !== slot.e.o
  ) {
    slot.e.c = new Map(slot.e.c).set(slot.ot, slot.e.o)
  }
}

function moveSlot(slot: Slot, p: ParentNode, anc: Node | null, checkFocus: boolean): void {
  slot.p = p
  if (!slot.anchorFn) slot.anchor = anc
  let k = slot.k
  if (k === 1) {
    let dom = (slot.d as BlockDef).f(slot.s)
    if (dom) placeNodeBefore(p, dom, anc, checkFocus)
  } else if (k === 2) moveComp(slot.s as CompSlot, p, anc, checkFocus)
  else if (k === 3) placeNodeBefore(p, slot.s as Text, anc, checkFocus)
  else if (k === 5) {
    let list = slot.s as Slot[]
    for (let i = 0; i < list.length; i++) moveSlot(list[i], p, anc, checkFocus)
  } else if (k === 4) getVdom().placeVNode(slot.s as CommittedVNode, p, anc, checkFocus)
}

function createComp(
  type: ElementFunction,
  p: ParentNode,
  anc: Node | null,
  env: BlockEnv,
  cur?: HydrationCursor,
): CompSlot {
  let c: CompSlot = {
    kind: 'component',
    type,
    _parent: env.p ?? ROOT_SENTINEL,
    _blockUpdate() {
      if (!c.i.isRemoved()) renderComp(c)
    },
    i: new ComponentInstance(
      type,
      env.r.frame,
      undefined,
      undefined,
      (providerType: ElementFunction) =>
        c.e.c?.get(providerType)?.getContextValue() ?? c.e.g?.(providerType),
      getFrameFrames(env.r.frame),
    ),
    e: env,
    ce: null!,
    cb: env.c,
    s: null!,
  }
  c.ce = { r: env.r, c: env.c, g: env.g, svg: env.svg, p: c, o: c.i }
  c.s = new Slot(p, anc, c.ce, cur)
  c.s.oc = c
  return c
}

function syncCompCtx(c: CompSlot): void {
  c.ce.g = c.e.g
  c.ce.svg = c.e.svg
  if (c.i.hasContextValue()) {
    if (!c.ce.c || c.ce.c === c.e.c || c.cb !== c.e.c) {
      c.cb = c.e.c
      c.ce.c = new Map(c.e.c).set(c.type, c.i)
    } else {
      c.ce.c.set(c.type, c.i)
    }
  } else if (c.ce.c !== c.e.c) {
    c.cb = c.e.c
    c.ce.c = c.e.c
  }
}

function renderComp(c: CompSlot): void {
  let inst = c.i
  if (inst.isRemoved()) return
  if (isEntry(c.type)) {
    syncCompCtx(c)
    return diffSlotVdom(c.s, jsx(c.type, inst.props), false)
  }
  let fn = inst.ensureSetup()
  let compiled = (fn as { [COMPILED_RENDER]?: boolean })[COMPILED_RENDER]
    ? (fn as unknown as (slot: Slot) => void)
    : null
  syncCompCtx(c)
  let scheduler = c.e.r.scheduler
  if (compiled) {
    inst.renderCompiled(c.s, compiled)
    c.s.u = undefined
    syncCompCtx(c)
  } else {
    let raw = inst.renderValue()
    syncCompCtx(c)
    _dyn(c.s, raw)
  }
  inst.setScheduleUpdate(scheduler, c, c.s.p)
  let tasks = inst.flushTasks()
  if (tasks.length > 0) scheduler.enqueueTasks(tasks)
}

function disposeComp(c: CompSlot, detach: boolean): void {
  c.s.dispose(detach)
  let removeTasks = c.i.remove()
  if (removeTasks.length > 0) c.e.r.scheduler.enqueueTasks(removeTasks)
}

function moveComp(c: CompSlot, p: ParentNode, anc: Node | null, checkFocus: boolean): void {
  moveSlot(c.s, p, anc, checkFocus)
  c.i.setScheduleUpdate(c.e.r.scheduler, c, p)
}

function diffSlotVdom(slot: Slot, value: RemixNode, pauseOwner: boolean): void {
  let currVNode = slot.k === 4 ? (slot.s as CommittedVNode) : null
  if (currVNode && isRemixElement(value) && currVNode.key !== value.key) {
    slot.dispose(true)
    currVNode = null
  } else if (slot.k !== 0 && slot.k !== 4) {
    slot.dispose(true)
  }
  let cur = slot.u
  slot.u = undefined
  let env = slot.e
  let root: RootVNode = {
    kind: 'root',
    type: ROOT_VNODE,
    _children: [],
    _svg: env.svg,
    _ctx: env.c,
    _getContext: env.g,
    _blockParent: env.p,
    get _rangeEnd() {
      return getAnchor(slot) ?? undefined
    },
  }
  let vParent: VNodeParent = {
    kind: 'fragment',
    type: Fragment,
    _parent: root,
    _children: [],
    _svg: env.svg,
    _ctx: env.c,
  }
  let owner = pauseOwner ? env.o : null
  let prevPhase = owner ? owner.pausePhase() : 0
  try {
    slot.s = getVdom().diffRawNodes(currVNode, value, slot.p, vParent, env.r, getAnchor(slot), cur)
  } finally {
    if (owner) owner.restorePhase(prevPhase)
  }
  slot.k = 4
  slot.d = null
}

// -- Traversal & Entry Helpers --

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
  patch?: ((state: any, hydrated: boolean) => void) | 0,
  key?: Key,
): BlockThunk {
  if (!defaultBlockDriver) setDefaultBlockDriver(blockDriver)
  return { [BLOCK_THUNK]: true, def, patch, key }
}

// -- Hydration Claim Helpers --

function claimEl(cursor: HydrationCursor, anchor: Node | null, tag: string): Element | null {
  let h = cursor.current
  let match = (node: Node | null | undefined): Element | null => {
    if (node && node !== anchor && node.nodeType === 1 && (node as Element).localName === tag) {
      cursor.current = node.nextSibling
      return node as Element
    }
    return null
  }
  let el = match(h)
  if (el) return el
  let next = h != null && h !== anchor ? nextHydrationNode(h, false, anchor ?? undefined) : null
  if ((el = match(next))) return el

  let bad =
    h && h !== anchor && h.nodeType === 1 && !isServerStyleEl(h)
      ? (h as Element)
      : next && next !== anchor && next.nodeType === 1
        ? (next as Element)
        : null
  if (bad) console.error('Hydration mismatch:', 'tag', bad.localName, tag)
  cursor.current = undefined
  return null
}

export function _claimTail(parent: Element, trailingStatic: number, tag: string): Element | null {
  let node: Node | null = parent.lastChild
  let skip = trailingStatic
  while (node) {
    if (node.nodeType !== 8 && !isServerStyleEl(node) && skip-- <= 0) {
      return node.nodeType === 1 && (node as Element).localName === tag ? (node as Element) : null
    }
    node = node.previousSibling
  }
  return null
}

const claimSoleText = (parent: Element): Text =>
  parent.firstChild?.nodeType === 3 ? (parent.firstChild as Text) : document.createTextNode('')

function hydrateSoleText(parent: Element, textNode: Text, expected: string): void {
  if (textNode.parentNode !== parent) parent.insertBefore(textNode, parent.firstChild)
  for (let sib = textNode.nextSibling; sib; ) {
    let next = sib.nextSibling
    if (!isServerStyleEl(sib)) sib.remove()
    sib = next
  }
  if (textNode.data !== expected) textNode.data = expected
}

export const _claimChildCursor = (parent: Element): HydrationCursor => ({
  current: parent.firstChild,
})

function claimTextCursor(
  parent: ParentNode,
  cursor: HydrationCursor,
  anchor: Node | null,
  expectedText: string,
): Text {
  let h = cursor.current
  if (!h || h === anchor || h.nodeType !== 3) {
    h = cursor.current = nextHydrationNode(h ?? null, true, anchor ?? undefined)
  }
  if (h && h !== anchor && h.nodeType === 3) {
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
            if (sibText.data.startsWith(rem)) {
              sibText.deleteData(0, rem.length)
              rem = ''
            }
            break
          }
          rem = rem.slice(sibText.length)
          sibText.remove()
        }
        if (rem) console.error('Hydration mismatch:', 'text mismatch', dom.data, expectedText)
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
  patch?: ((state: state, hydrated: boolean) => void) | 0,
  key?: Key,
): void {
  syncSlotCtx(slot)
  if (slot.k === 1 && slot.d === def && slot.y === key) {
    if (patch) patch(slot.s as state, false)
    return
  }
  if (slot.k !== 0) slot.dispose(true)
  let cur = slot.u
  slot.u = undefined
  let anc = getAnchor(slot)
  let st: state
  if (cur && cur.current !== undefined) {
    st = def.h(slot.p, anc, slot.e, cur)
    if (patch) patch(st, cur.current !== undefined)
  } else {
    st = def.m(slot.e)
    if (patch) patch(st, false)
    let dom = def.f(st)
    if (dom && dom.parentNode !== slot.p) insertDom(slot.p, dom, anc)
  }
  slot.k = 1
  slot.d = def
  slot.s = st
  slot.y = key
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
    return _dyn(slot, jsx(type, props, key))
  }
  syncSlotCtx(slot)
  let comp: CompSlot
  let isInit = false
  if (
    slot.k === 2 &&
    slot.d === type &&
    slot.y === key &&
    !(componentStalenessCheck && componentStalenessCheck(type))
  ) {
    comp = slot.s as CompSlot
    comp.e = slot.e
    comp.s.anchorFn = slot.anchorFn
    if (!slot.anchorFn) comp.s.anchor = slot.anchor
  } else {
    if (slot.k !== 0) slot.dispose(true)
    let cur = slot.u
    slot.u = undefined
    comp = createComp(type, slot.p, getAnchor(slot), slot.e, cur)
    comp.s.anchorFn = slot.anchorFn
    slot.k = 2
    slot.d = type
    slot.s = comp
    slot.y = key
    isInit = true
  }
  if (isSpread) syncProps(comp.i.props, propsOrFn as ElementProps, isInit)
  else if (propsOrFn) (propsOrFn as (props: ElementProps) => void)(comp.i.props)
  let owner = slot.e.o
  let prevPhase = owner ? owner.pausePhase() : 0
  try {
    renderComp(comp)
  } finally {
    if (owner) owner.restorePhase(prevPhase)
  }
}

export function _empty(slot: Slot): void {
  if (slot.k !== 0) slot.dispose(true)
  slot.u = undefined
}

export const _el = jsx

function findSlotArrayAnchor(slots: readonly Slot[], from: number, parent: Slot): Node | null {
  for (let i = from; i < slots.length; i++) {
    let dom = slots[i].edge(false)
    if (dom) return dom
  }
  return getAnchor(parent)
}

function hasKeyedChild(items: readonly RemixNode[]): boolean {
  for (let i = 0; i < items.length; i++) {
    let item = items[i]
    if (isRemixElement(item) && item.key != null) return true
    if (isBlockThunk(item) && (item as unknown as BlockThunk).key != null) return true
  }
  return false
}

export function _dyn(slot: Slot, value: unknown): void {
  syncSlotCtx(slot)
  if (isEmptyChild(value)) return _empty(slot)
  if (isPrimitiveChild(value)) {
    let str = typeof value === 'string' ? value : String(value)
    if (slot.k === 3) {
      if (slot.t !== str) (slot.s as Text).data = slot.t = str
      return
    }
    if (slot.k !== 0) slot.dispose(true)
    let cur = slot.u
    slot.u = undefined
    let anc = getAnchor(slot)
    let dom =
      cur && cur.current !== undefined
        ? claimTextCursor(slot.p, cur, anc, str)
        : document.createTextNode(str)
    if (dom.parentNode !== slot.p) insertDom(slot.p, dom, anc)
    slot.k = 3
    slot.d = null
    slot.s = dom
    slot.t = str
    return
  }
  if (isBlockThunk(value)) {
    let thunk = value as BlockThunk
    return _block(slot, thunk.def, thunk.patch, thunk.key)
  }
  if (isRemixElement(value) && typeof value.type === 'function') {
    let fn = value.type as ElementFunction
    if (fn === Fragment) {
      value = value.props.children
      if (!Array.isArray(value)) return _dyn(slot, value)
    } else if (!Object.hasOwn(fn, PORTAL_NODE) && !Object.hasOwn(fn, FRAME_NODE) && !isEntry(fn)) {
      return _comp(slot, fn, value.props, value.key, true)
    }
  }
  if (Array.isArray(value)) {
    let flat = normalizeChildren(value as RemixNode[])
    if (flat.length === 0) return _empty(slot)
    if (!hasKeyedChild(flat)) {
      let slots: Slot[]
      let cur = slot.u
      slot.u = undefined
      if (slot.k === 5) {
        slots = slot.s as Slot[]
      } else {
        if (slot.k !== 0) slot.dispose(true)
        slots = []
        slot.k = 5
        slot.d = null
        slot.s = slots
      }
      for (let i = flat.length; i < slots.length; i++) slots[i].dispose(true)
      slots.length = flat.length
      for (let i = 0; i < flat.length; i++) {
        let child = slots[i]
        if (!child) {
          child = slots[i] = new Slot(slot.p, null, slot.e, cur)
          let idx = i
          child.anchorFn = () => findSlotArrayAnchor(slots, idx + 1, slot)
        } else {
          child.e = slot.e
          child.p = slot.p
        }
      }
      for (let i = 0; i < flat.length; i++) _dyn(slots[i], flat[i])
      return
    }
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

export const _kc = (parent: ParentNode, soleChild: boolean, env: BlockEnv): BlockList<CompSlot> =>
  new BlockList(parent, soleChild, env, null)

export function _def<state extends Record<string, any>>(
  html: string,
  init?: ((n0: any, env: BlockEnv, h: boolean) => state | null) | 0,
  dispose?: ((st: state) => void) | 0,
  flags = 0,
): BlockDef<state> {
  let forceSvg = (flags & 2) !== 0
  let dynSvg = (flags & 4) !== 0
  let htmlRoot: Node | undefined
  let svgRoot: Node | undefined
  let tag = ''
  let initFn = init || ((n0: any, _env: BlockEnv) => ({ n0, _env }) as unknown as state)
  let clone = (isSvg: boolean) => {
    let root = isSvg ? svgRoot : htmlRoot
    if (!root) {
      let tmpl = document.createElement('template')
      tmpl.innerHTML = isSvg ? `<svg>${html}</svg>` : html
      root = document.adoptNode(
        isSvg ? tmpl.content.firstChild!.firstChild! : tmpl.content.firstChild!,
      )
      if (isSvg) svgRoot = root
      else htmlRoot = root
    }
    return root.cloneNode(true)
  }
  let def: BlockDef<state> = {
    clean: (flags & 1) !== 0,
    m: (env) => initFn(clone(forceSvg || (dynSvg && env.svg)), env, false)!,
    h(par, anc, env, cur) {
      let n0 = claimEl(cur, anc, (tag ||= html.slice(1, html.search(/[\s>/]/))))
      if (n0) {
        let st = initFn(n0, env, true)
        if (st) return st
        n0.remove()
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
            st._s[i] = null
            try {
              s.dispose(false)
            } finally {
              if (soleDynActive > 0) soleDynActive--
            }
          }
        }
      }
      let sm = st._sm as { remove(selector: string): void } | undefined
      if (sm) {
        if (st._cs) for (let i = 0; i < st._cs.length; i++) sm.remove(st._cs[i][0])
        if (st._cp) for (let i = 0; i < st._cp.length; i++) if (st._cp[i]) sm.remove(st._cp[i])
      }
      if (st._cd) for (let i = 0; i < st._cd.length; i++) st._cd[i]?.teardown()
      if (st._me) {
        let mes = st._me as Array<
          [Element, DirectEventSync, DirectEventState | undefined] | undefined
        >
        for (let i = 0; i < mes.length; i++) {
          let me = mes[i]
          if (me?.[2]) me[1](me[0], me[2], undefined, false)
        }
      }
      let deferred = false
      if (st._mx) {
        let mxs = st._mx as Array<BlockMixState | undefined>
        for (let i = 0; i < mxs.length; i++) {
          let mx = mxs[i]
          if (mx && mx.dispose(det && mx.node._dom === st.n0, () => (st.n0 as Element).remove())) {
            deferred = true
          }
        }
      }
      if (dispose) dispose(st)
      if (det && !deferred) (st.n0 as Element).remove()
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
      ? claimSoleText(parent)
      : (parent.firstChild as Text))
    let slot: Slot | null | undefined = st._s?.[idx]
    if (slot) {
      st._s[idx] = null
      try {
        slot.dispose(true)
      } finally {
        if (soleDynActive > 0) soleDynActive--
      }
      textNode.data = str
      parent.appendChild(textNode)
    } else if (h) hydrateSoleText(parent, textNode, str)
    else if (str !== prev) textNode.data = str
    vals[idx] = val === undefined ? '' : val
    return
  }
  let textNode: Text = ((st._t ??= [])[idx] ??= h
    ? claimSoleText(parent)
    : (parent.firstChild as Text))
  let slots: (Slot | null)[] = (st._s ??= [])
  let slot = slots[idx]
  if (!slot) {
    if (!h && textNode.parentNode === parent) textNode.remove()
    let env = _svg(st._env as BlockEnv, parent.namespaceURI === SVG_NS)
    slot = slots[idx] = new Slot(parent, null, env, h ? _claimChildCursor(parent) : undefined)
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
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  let prev = vals[idx]
  if (next === prev && !h) return
  let val = toInlineStyleValue(prop, next)
  if (val !== undefined) setInlineStyle((el as HTMLElement).style, prop, val)
  else if (prev !== undefined || h) setInlineStyle((el as HTMLElement).style, prop, '')
  vals[idx] = next
}

export function _cls(
  st: Record<string, any>,
  el: Element,
  next: unknown,
  h: boolean,
  idx: number,
  staticClass = '',
  isSvg = false,
): void {
  let vals: unknown[] = (st._v ??= [])
  let dyn = typeof next === 'string' ? next : ''
  let v = staticClass ? (dyn ? `${staticClass} ${dyn}` : staticClass) : dyn
  let cur = h ? (el.getAttribute('class') ?? '') : vals[idx]
  if (v !== cur) setElClass(el, v, isSvg)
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
  if (defaultVdomBridge) return defaultVdomBridge.createRoot(container, options)

  let styleRoot: HTMLElement | undefined
  let hasServer = hasServerContent(container)
  if (hasServer) {
    if (options.styleManager) {
      options.styleManager.adoptServerStyles(container)
      hasServer = hasServerContent(container)
    } else {
      styleRoot = container
    }
  }
  let rootTarget = new TypedEventTarget<VirtualRootEventMap>()
  let scheduler =
    options.scheduler ?? createScheduler(container.ownerDocument ?? document, rootTarget)
  let frame = options.frame ?? createFrameHandle()
  if (!frame.$runtime) {
    frame.$runtime = {
      styleManager: options.styleManager,
      styleRoot,
      errorTarget: rootTarget,
      scheduler,
    }
  }
  let context: ReconcileContext = {
    scheduler,
    frame,
    rootTarget,
    styles: options.styleManager,
  }
  let rootSlot = new Slot(container, null, {
    r: context,
    c: undefined,
    g: options.getContext,
    svg: false,
    p: null,
    o: null,
  })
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
          rootSlot.u =
            isInitial && hasServer && container.firstChild
              ? { current: container.firstChild }
              : undefined
          if (isRemixElement(element) && typeof element.type === 'function') {
            _comp(rootSlot, element.type as ElementFunction, element.props, element.key, true)
          } else {
            _dyn(rootSlot, element)
          }
          rootSlot.u = undefined
          restoreAncestorSelect(container)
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

export function _styleObj(
  st: Record<string, any>,
  el: Element,
  next: unknown,
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  let prev = vals[idx]
  if (next === prev && !h) return
  if (typeof next === 'string') {
    if (!h || el.getAttribute('style') !== next) el.setAttribute('style', next)
  } else if (isStyleObject(next)) {
    let prevObj = isStyleObject(prev) ? prev : undefined
    if ((prev !== undefined || h) && !prevObj) el.removeAttribute('style')
    patchStyleObject(el, prevObj, next)
  } else if (prev !== undefined || (h && el.hasAttribute('style'))) {
    el.removeAttribute('style')
  }
  vals[idx] = next
}

export function _ctrl(
  el: Element,
  tag: string,
  state: ControlledState | undefined,
  value: unknown,
  checked: unknown,
  env: BlockEnv,
  hydrateEdit?: 'value' | 'checked',
): ControlledState | undefined {
  let hasControlled = state !== undefined || value !== undefined || checked !== undefined
  if (hasControlled) {
    let ctrl = (state ??= createControlledStateForElement(el, env.r.scheduler))
    ctrl.update(tag, { value, checked })
  }
  if (hydrateEdit) enqueueHydrateEditReplay(el, env.r.scheduler)
  return state
}

export function _initSelect(
  st: Record<string, any>,
  el: Element,
  value: unknown,
  defaultValue: unknown,
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  if (h || vals[idx]) {
    vals[idx] = 1
    return
  }
  vals[idx] = 1
  let select = el as HTMLSelectElement
  let v = value ?? defaultValue
  if (v != null)
    setSelectDefaultValue(select, v, !select.multiple || (value != null && !Array.isArray(v)))
}

export function _initOption(
  st: Record<string, any>,
  el: Element,
  selected: unknown,
  h: boolean,
  idx: number,
): void {
  let vals: unknown[] = (st._v ??= [])
  if (h || vals[idx]) {
    vals[idx] = 1
    return
  }
  vals[idx] = 1
  ;(el as HTMLOptionElement).defaultSelected = selected === '' || Boolean(selected)
}

export const _checkHydrateEdit = (el: Element, tag: string): 'value' | 'checked' | undefined =>
  detectHydrateEdit(el, tag)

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
  prev.update(el, [type, handler, capture], true)
  return prev
}

interface RefState {
  cb?: RefCallback<any>
  c?: AbortController
  d?: Element
  p?: Element
  m: boolean
  flushBind(): void
  dispose(): void
}

export function _refBind(
  prev: RefState | undefined,
  el: Element,
  cb: RefCallback<any>,
  env: BlockEnv,
): RefState {
  let st: RefState = prev ?? {
    m: false,
    flushBind() {
      let target = st.p
      st.p = undefined
      let fn = st.cb
      if (!target || !fn || st.d !== target) return
      fn(target, (st.c = new AbortController()).signal)
    },
    dispose() {
      st.d = st.p = st.cb = undefined
      st.m = false
      if (st.c) {
        st.c.abort(getAbortError())
        st.c = undefined
      }
    },
  }
  st.cb = cb
  if (st.d !== el) {
    if (st.c) {
      st.c.abort(getAbortError())
      st.c = undefined
    }
    st.d = el
    st.m = false
  }
  if (!st.m) {
    st.m = true
    if (st.p !== el) {
      st.p = el
      env.r.scheduler.enqueueCommitTarget(st)
    }
  }
  return st
}

export function _css<state extends Record<string, any>>(
  st: state,
  env: BlockEnv,
  rules: readonly (readonly [string, string])[],
): state {
  let sm = getFrameStyleRuntime(env.r.frame).styleManager
  if (sm) {
    for (let i = 0; i < rules.length; i++) sm.insert(rules[i][0], rules[i][1])
    ;(st as Record<string, any>)._sm = sm
    ;(st as Record<string, any>)._cs = rules
  }
  return st
}

export function _cssPick(
  st: Record<string, any>,
  pair: readonly [string, string] | undefined | null | false,
  idx: number,
): string {
  let active: string[] = (st._cp ??= [])
  let prev = active[idx] ?? ''
  let next = pair ? pair[0] : ''
  if (next !== prev) {
    let sm = (st._sm ??= getFrameStyleRuntime((st._env as BlockEnv).r.frame).styleManager)
    if (prev) sm?.remove(prev)
    if (next) sm?.insert(next, (pair as readonly [string, string])[1])
    active[idx] = next
  }
  return next
}

export function _cssDyn(st: Record<string, any>, styles: CSSProps, idx: number): string {
  let states: DirectCssState[] = (st._cd ??= [])
  let cssState = (states[idx] ??= new DirectCssState())
  cssState.sync((st._env as BlockEnv).r.frame, { type: null, args: [styles] })
  return cssState.className
}

function findMixinDriver(mix: unknown): MixinDriver | undefined {
  if (defaultMixinDriver) return defaultMixinDriver
  if (Array.isArray(mix)) {
    for (let i = 0; i < mix.length; i++) {
      let d = findMixinDriver(mix[i])
      if (d) return d
    }
  } else if (mix && typeof mix === 'object' && 'type' in mix) {
    let type = (mix as { type?: Record<PropertyKey, unknown> }).type
    if (type && MIXIN_RUNTIME in type) return type[MIXIN_RUNTIME] as MixinDriver
  }
  return undefined
}

function collectDirectEvents(mix: unknown, out: OnMixinDescriptor[]): DirectEventSync | undefined {
  let sync: DirectEventSync | undefined
  if (Array.isArray(mix)) {
    for (let i = 0; i < mix.length; i++) {
      let s = collectDirectEvents(mix[i], out)
      if (s) sync = s
    }
  } else if (mix && typeof mix === 'object' && 'type' in mix) {
    let type = (mix as { type?: Record<PropertyKey, unknown> }).type
    if (type && DIRECT_EVENT in type) {
      out.push(mix as OnMixinDescriptor)
      sync = type[DIRECT_EVENT] as DirectEventSync
    }
  }
  return sync
}

export function _mix(
  st: Record<string, any>,
  el: Element,
  tag: string,
  rawProps: ElementProps,
  h: boolean,
  idx: number,
  isSvg = false,
): void {
  let env = st._env as BlockEnv
  let driver = findMixinDriver(rawProps.mix)
  if (driver) {
    let me = st._me?.[idx] as [Element, DirectEventSync, DirectEventState | undefined] | undefined
    if (me?.[2]) {
      me[1](me[0], me[2], undefined, true)
      st._me[idx] = undefined
    }
    let list: Array<BlockMixState | undefined> = (st._mx ??= [])
    list[idx] = driver.syncBlockHost(
      list[idx],
      el,
      tag,
      rawProps,
      env.r,
      env.c,
      env.g,
      env.p,
      isSvg,
      h,
    )
    return
  }
  // No custom mixin driver loaded (e.g. `mix={undefined}` or variable `on(...)`):
  // apply plain host props and any direct event descriptors without importing MixinRuntime.
  let evs: OnMixinDescriptor[] = []
  let evSync = collectDirectEvents(rawProps.mix, evs)
  let prevEv = st._me?.[idx] as [Element, DirectEventSync, DirectEventState | undefined] | undefined
  if (evSync || prevEv?.[2]) {
    let sync = evSync ?? prevEv![1]
    let nextState = sync(
      el,
      prevEv?.[2],
      evs.length === 0 ? undefined : evs.length === 1 ? evs[0] : evs,
      true,
    )
    ;(st._me ??= [])[idx] = nextState ? [el, sync, nextState] : undefined
  }
  let prev: ElementProps = ((st._mp ??= [])[idx] ??= {})
  let select = !isSvg && tag === 'select' ? (el as HTMLSelectElement) : null
  for (let name in prev) {
    if (name === 'mix' || name === 'children' || rawProps[name] != null) continue
    let attr = resolveHostAttr(name, isSvg)
    if (attr !== null)
      patchHostProp(el, name, attr, undefined, prev[name], isSvg, select, false, tag)
  }
  for (let name in rawProps) {
    if (name === 'mix' || name === 'children') continue
    let next = rawProps[name]
    if (next == null || (next === prev[name] && !h)) continue
    let attr = resolveHostAttr(name, isSvg)
    if (attr !== null) patchHostProp(el, name, attr, next, prev[name], isSvg, select, h, tag)
  }
  st._mp[idx] = rawProps
}

// -- Compiled Lists (_each / _eachComp) --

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

class BlockList<entry = any> {
  k: Key[] = []
  m: entry[] = []
  u = false
  p: ParentNode
  anchor: Node | null = null
  anchorFn: (() => Node | null) | null = null
  s: boolean
  e: BlockEnv
  d: BlockDef<entry> | null
  t: ElementFunction | null = null

  constructor(p: ParentNode, s: boolean, e: BlockEnv, d: BlockDef<entry> | null) {
    this.p = p
    this.s = s
    this.e = e
    this.d = d
  }

  edge(last = false): Node | null {
    let items = this.m
    for (
      let i = last ? items.length - 1 : 0;
      last ? i >= 0 : i < items.length;
      i += last ? -1 : 1
    ) {
      let dom = itemEdge(this, items[i], last)
      if (dom) return dom
    }
    return null
  }

  dispose(detach: boolean): void {
    let items = this.m
    if (items.length === 0) return
    let clean = Boolean(this.d?.clean) && soleDynActive === 0
    if (detach && this.s && this.d !== null && clean && !this.e.r._portals?.size) {
      this.p.textContent = ''
    } else if (!clean || detach) {
      for (let i = 0; i < items.length; i++) disposeItem(this, items[i], detach)
    }
    this.k = []
    this.m = []
    this.u = false
  }
}

const itemEdge = <entry>(list: BlockList<entry>, item: entry, last: boolean): Node | null =>
  list.d ? list.d.f(item) : (item as CompSlot).s.edge(last)

function findAnchorFrom<entry>(
  list: BlockList<entry>,
  items: readonly entry[],
  fromIdx: number,
  fallback: Node | null,
): Node | null {
  for (let i = fromIdx; i < items.length; i++) {
    let dom = itemEdge(list, items[i], false)
    if (dom) return dom
  }
  return fallback
}

function disposeItem<entry>(list: BlockList<entry>, item: entry, detach: boolean): void {
  if (list.d) list.d.d(item, detach)
  else disposeComp(item as CompSlot, detach)
}

interface KeyedOps<item, entry> {
  m(
    parent: ParentNode | null,
    anchor: Node | null,
    item: item,
    index: number,
    cur?: HydrationCursor,
  ): entry
  v(entry: entry, parent: ParentNode, anchor: Node | null, checkFocus: boolean): void
  s?: boolean
}

function reconcileKeyed<item, entry>(
  list: BlockList<entry>,
  source: readonly item[],
  getKey: (item: item, index: number) => Key,
  patch: (entry: entry, item: item, index: number, hydrated: boolean) => void,
  ops: KeyedOps<item, entry>,
  rawCursor?: HydrationCursor | boolean,
): void {
  let { k: prevKeys, m: prevItems, p: parent } = list
  let prevLen = prevItems.length
  let nextLen = source.length
  let anchor = getAnchor(list)
  let cursor = rawCursor === true ? _claimChildCursor(parent as Element) : rawCursor || undefined

  if (nextLen === 0) return list.dispose(true)

  let commit = (keys: Key[], items: entry[]) => {
    list.u = warnDuplicateKeys(keys)
    list.k = keys
    list.m = items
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
    let frag = ops.s && to > from ? document.createDocumentFragment() : null
    for (let i = from; i <= to; i++) {
      let item = source[i]
      let entry = ops.m(frag ?? parent, frag ? null : insertAnchor, item, i)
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
        nextItems[i] = ops.m(parent, anchor, source[i], i, cursor)
      }
    } else mountRange(0, nextLen - 1, anchor, nextKeys, nextItems, false)
    return commit(nextKeys, nextItems)
  }

  let start = 0
  let prevEnd = prevLen - 1
  let nextEnd = nextLen - 1

  if (!list.u) {
    let minLen = prevLen < nextLen ? prevLen : nextLen
    while (start < minLen && prevKeys[start] === getKey(source[start], start)) {
      patch(prevItems[start], source[start], start, false)
      start++
    }
    if (start === prevLen && start === nextLen) return
    if (start === prevLen) {
      mountRange(start, nextLen - 1, anchor, prevKeys, prevItems, true)
      list.u = warnDuplicateKeys(prevKeys)
      return
    }
    if (start === nextLen) {
      for (let i = start; i < prevLen; i++) disposeItem(list, prevItems[i], true)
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
        findAnchorFrom(list, prevItems, prevEnd + 1, anchor),
        nextKeys,
        nextItems,
        false,
      )
      return commit(nextKeys, nextItems)
    }
    if (start > nextEnd) {
      for (let i = start; i <= prevEnd; i++) disposeItem(list, prevItems[i], true)
      prevKeys.splice(start, prevEnd - start + 1)
      prevItems.splice(start, prevEnd - start + 1)
      return
    }

    // Pure 2-element swap fast path
    if (ops.s && prevLen === nextLen && prevEnd > start) {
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
          let aDom = itemEdge(list, a, false)
          let bDom = itemEdge(list, b, false)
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
  for (let i = start; i <= prevEnd; i++) {
    let k = prevKeys[i]
    if (!oldKeyMap.has(k)) oldKeyMap.set(k, i)
  }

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

  if (reused === 0 && list.s && start === 0 && prevEnd === prevLen - 1) {
    list.dispose(true)
    mountRange(0, nextLen - 1, anchor, nextKeys, nextItems, false, true)
    return commit(nextKeys, nextItems)
  }

  if (reused < oldMidLen) {
    for (let i = 0; i < oldMidLen; i++)
      if (!usedOld[i]) disposeItem(list, prevItems[start + i], true)
  }
  for (let i = 0; i < newMidLen; i++) {
    let idx = start + i
    let oldIdx = matches[i]
    if (oldIdx >= 0) patch((nextItems[idx] = prevItems[oldIdx]), source[idx], idx, false)
    else nextItems[idx] = ops.m(null, anchor, source[idx], idx)
  }

  let placementAnchor = findAnchorFrom(list, nextItems, nextEnd + 1, anchor)
  let checkFocus = moved && hasFocusedDescendant(parent)
  let stable = moved ? getStableIndexes(matches) : null
  let stableCursor = stable ? stable.length - 1 : -1

  for (let i = newMidLen - 1; i >= 0; i--) {
    let entry = nextItems[start + i]
    if (!moved) {
      if (matches[i] < 0) ops.v(entry, parent, placementAnchor, false)
    } else if (stableCursor >= 0 && stable![stableCursor] === i) stableCursor--
    else ops.v(entry, parent, placementAnchor, checkFocus)
    placementAnchor = itemEdge(list, entry, false) ?? placementAnchor
  }
  commit(nextKeys, nextItems)
}

export function _each<item, state>(
  list: BlockList<state>,
  source: readonly item[],
  getKey: ((item: item, index: number) => Key) | 0,
  patchItem: (state: state, item: item, index: number, hydrated: boolean) => void,
  cursor?: HydrationCursor | boolean,
): void {
  let def = list.d!
  let env = list.e
  reconcileKeyed(
    list,
    source,
    getKey || ((_, i) => i),
    patchItem,
    {
      s: true,
      m(par, anc, item, i, cur) {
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
      v(st, par, anc, checkFocus) {
        let dom = def.f(st)
        if (dom) placeNodeBefore(par, dom, anc, checkFocus)
      },
    },
    cursor,
  )
}

export function _eachComp<item>(
  list: BlockList<CompSlot>,
  type: ElementFunction,
  source: readonly item[],
  getKey: (item: item, index: number) => Key,
  setProps: (props: ElementProps, item: item, index: number) => void,
  cursor?: HydrationCursor | boolean,
  isSpread = false,
): void {
  if (list.t !== type || Boolean(componentStalenessCheck?.(type))) {
    if (list.m.length > 0) list.dispose(true)
    list.t = type
  }
  let env = list.e
  let owner = env.o
  let applyProps = (comp: CompSlot, item: item, i: number, isInit: boolean) => {
    if (isSpread) {
      let nextObj: ElementProps = {}
      setProps(nextObj, item, i)
      syncProps(comp.i.props, nextObj, isInit)
    } else setProps(comp.i.props, item, i)
  }
  let runRender = (comp: CompSlot) => {
    let prevPhase = owner ? owner.pausePhase() : 0
    try {
      renderComp(comp)
    } finally {
      if (owner) owner.restorePhase(prevPhase)
    }
  }
  reconcileKeyed(
    list,
    source,
    getKey,
    (comp, item, i) => {
      comp.e = env
      applyProps(comp, item, i, false)
      runRender(comp)
    },
    {
      m(par, anc, item, i, cur) {
        let comp = createComp(type, par ?? list.p, anc, env, cur)
        comp.s.anchorFn = () => {
          let idx = list.m.indexOf(comp)
          return idx >= 0 ? findAnchorFrom(list, list.m, idx + 1, getAnchor(list)) : getAnchor(list)
        }
        applyProps(comp, item, i, true)
        runRender(comp)
        return comp
      },
      v: moveComp,
    },
    cursor,
  )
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
    slot.e.c = vParent._ctx
    slot.e.g = getCtx
    slot.e.svg = vParent._svg
    slot.e.p = vParent
    slot.p = domParent
    slot.u = cursor
    slot.anchor = anchor ?? null
  } else {
    slot = new Slot(
      domParent,
      anchor ?? null,
      { r: context, c: vParent._ctx, g: getCtx, svg: vParent._svg, p: vParent, o: null },
      cursor,
    )
  }
  let target = anchorTarget ?? (reuse ? curr! : undefined)
  let activeAnchor: Node | null | undefined = anchor
  let inRun = true
  if (target) {
    slot.anchorFn = () =>
      inRun
        ? anchorTarget || activeAnchor === undefined
          ? vdom.findNextSiblingDomAnchor(target, activeAnchor)
          : (activeAnchor ?? null)
        : vdom.findNextSiblingDomAnchor(target)
  }
  try {
    run(slot, reuse)
  } finally {
    inRun = false
    activeAnchor = undefined
    slot.u = undefined
  }
  if (reuse) {
    let node = curr as CommittedBlockNode
    node._parent = vParent
    node._ctx = vParent._ctx
    node._svg = vParent._svg
    node.type = slot.d
    node.key = key
    return node
  }
  let committed: CommittedBlockNode = {
    kind: 'block',
    type: slot.d,
    key,
    _parent: vParent,
    _svg: vParent._svg,
    _ctx: vParent._ctx,
    _cleanup: CLEANUP_ALL,
    _slot: slot,
    _dispose: (detach) => slot.dispose(detach),
    _edge: (last) => slot.edge(last),
    _move: (parent, anc, checkFocus) => moveSlot(slot, parent, anc, checkFocus),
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
          slot.e.o = handle
          slot.ot = next.type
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
