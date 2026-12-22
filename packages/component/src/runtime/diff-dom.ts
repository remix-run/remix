import { invariant } from './vnode.ts'
import { excludePortalRanges, getStableIndexes, placeNodeBefore } from './vdom.ts'
import {
  getFrameId,
  getHydrationId,
  isCommentNode,
  isFrameEnd,
  isFrameStart,
  isHydrationEnd,
  isHydrationStart,
} from './stream-protocol.ts'
import type { FrameContext } from './frame.ts'
import {
  disposeClientEntryBoundary,
  getClientEntryBoundaryOwner,
  getClientEntryKey,
  type ClientEntryIdentity,
} from './frame-runtime.ts'

type NodeSiblingUnit = {
  kind?: never
  start: Node
  end?: never
}

type BoundarySiblingUnit = {
  kind: 'frame' | 'hydration'
  start: Comment
  end: Comment
  startIndex: number
  endIndex: number
}

type SiblingUnit = (NodeSiblingUnit | BoundarySiblingUnit) & {
  key?: string
  identity?: string
  currentIndex?: number
  match?: SiblingUnit
}

const REMIX_PRESERVE_DOM_ATTRIBUTE = 'data-rmx-preserve-dom'

// Selects and radio groups lose the browser's edit tracking when a diff moves their selection.
// A user can also choose the default again, which their state alone cannot show.
const formEdits = new WeakMap<Element, Event | null>()
const trackedRoots = new WeakSet<Node>()
const trackedForms = new WeakSet<HTMLFormElement>()

function hasFormEdit(control: Element): boolean {
  let reset = formEdits.get(control)
  return reset === null || reset?.defaultPrevented === true
}

// Listen on the document so frames created before they are attached still see edits.
export function trackFormEdits(node: Node): void {
  let roots = [node.ownerDocument ?? node, Node.prototype.getRootNode.call(node)]
  for (let root of roots) {
    if (!(root instanceof Document || root instanceof ShadowRoot) || trackedRoots.has(root)) {
      continue
    }
    trackedRoots.add(root)
    root.addEventListener(
      'input',
      (event) => {
        let target = event.composedPath()[0]
        if (!isTrackedControl(target)) return
        formEdits.set(target, null)
        // A form can move into a shadow root after its frame rendered. Its resets stay inside.
        trackFormEdits(target)
        // A form can also move after the edit. Its resets always reach the form itself.
        let form = target.form
        if (form && !trackedForms.has(form)) {
          trackedForms.add(form)
          form.addEventListener('reset', recordReset, true)
        }
      },
      true,
    )
    // Reset events don't leave a shadow root, so each root listens for its own forms.
    root.addEventListener('reset', recordReset, true)
  }
}

// Browsers treat an email field that allows several addresses as edited as soon as it gets the
// multiple attribute, so its own tracking can't tell whether the user changed it.
function isTrackedControl(target: unknown): target is HTMLSelectElement | HTMLInputElement {
  return (
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLInputElement && (target.type === 'radio' || target.type === 'email'))
  )
}

function recordReset(event: Event): void {
  let form = event.target
  if (!(form instanceof HTMLFormElement)) return
  // A control named "elements" would shadow the property.
  let elements = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements')
  for (let control of elements?.get?.call(form) ?? []) {
    // A later listener can cancel this reset. Check the event when reconciling.
    if (hasFormEdit(control)) formEdits.set(control, event)
  }
}

// Sibling matching has already paired the elements by tag and split marker ranges into units.
function diffMatchedNode(current: Node, next: Node, context: FrameContext): void {
  if (isElement(current) && isElement(next)) {
    if (next.hasAttribute(REMIX_PRESERVE_DOM_ATTRIBUTE)) {
      current.toggleAttribute(REMIX_PRESERVE_DOM_ATTRIBUTE, true)
      return
    }
    let selectState = current instanceof HTMLSelectElement ? captureSelect(current) : undefined
    diffElementAttributes(current, next)
    if (current.firstChild || next.firstChild) diffElementChildren(current, next, context)
    if (selectState) restoreSelect(selectState)
  } else if (current.nodeValue !== next.nodeValue) {
    current.nodeValue = next.nodeValue
  }
}

type SelectState = {
  select: HTMLSelectElement
  multiple: boolean
  dropdown: boolean
  edited: boolean
  chosen: { option: HTMLOptionElement; value: string; disabled: boolean }[]
  defaultOption?: HTMLOptionElement
}

function captureSelect(select: HTMLSelectElement): SelectState {
  let options = Array.from(select.options)
  let chosen = options.filter((option) => option.selected)
  let defaultChoice = select.multiple ? undefined : getDefaultOption(select)
  let edited =
    hasFormEdit(select) ||
    (select.multiple
      ? options.some((option) => option.selected !== option.defaultSelected)
      : // Users cannot pick a disabled option. WebKit's parser can still leave one selected.
        chosen[0] !== defaultChoice && !(chosen[0] && isOptionDisabled(chosen[0])))
  return {
    select,
    multiple: select.multiple,
    dropdown: isDropdown(select),
    edited,
    chosen: chosen.map((option) => ({
      option,
      value: option.value,
      disabled: isOptionDisabled(option),
    })),
    defaultOption: defaultChoice,
  }
}

// New selected attributes and moved options can each change the selection, even after an edit.
function restoreSelect(state: SelectState): void {
  let { select } = state
  let options = Array.from(select.options)
  let selected: HTMLOptionElement[] | undefined
  if (state.edited) {
    selected = []
    for (let { option, value } of state.chosen) {
      let match = findChoice(options, option, value)
      // A disabled option isn't submitted, so it can't stand in for the user's choice.
      if (match && !isOptionDisabled(match) && !selected.includes(match)) selected.push(match)
    }
    // A list box still shows a disabled default, which the user has no way to deselect.
    let locked = select.multiple
      ? options.filter((option) => option.defaultSelected && isOptionDisabled(option))
      : []
    // None of the user's options remain. Show the latest defaults, as for an untouched select.
    // A dropdown shows an option unless a script cleared it, so a list box's empty selection
    // doesn't carry over to one.
    let chose = state.multiple
      ? state.chosen.some(({ disabled }) => !disabled)
      : state.chosen.length > 0
    if (selected.length === 0 && (chose || (!state.dropdown && isDropdown(select)))) {
      formEdits.delete(select)
      selected = undefined
    } else {
      selected.push(...locked)
    }
  }
  if (!selected) {
    let defaultChoice = select.multiple ? undefined : getDefaultOption(select)
    // WebKit's parser can pick a disabled first option. Leave the select alone if nothing changed.
    if (
      !state.edited &&
      !state.multiple &&
      !select.multiple &&
      defaultChoice === state.defaultOption &&
      (select.options.item(select.selectedIndex) ?? undefined) === state.chosen[0]?.option
    ) {
      refreshSelectedContent(select)
      return
    }
    if (select.multiple) selected = options.filter((option) => option.defaultSelected)
    else selected = defaultChoice ? [defaultChoice] : []
  }
  if (select.multiple) {
    for (let option of options) {
      let isSelected = selected.includes(option)
      if (option.selected !== isSelected) option.selected = isSelected
    }
  } else {
    let index = selected[0]?.index ?? -1
    if (select.selectedIndex !== index) select.selectedIndex = index
    else refreshSelectedContent(select)
  }
}

// The diff copies <selectedcontent> from the response, which shows the response's default.
// Choosing the selected option again makes the browser copy it back in.
function refreshSelectedContent(select: HTMLSelectElement): void {
  if (!select.querySelector('selectedcontent')) return
  let index = select.selectedIndex
  select.selectedIndex = index
}

function getDefaultOption(select: HTMLSelectElement): HTMLOptionElement | undefined {
  let options = Array.from(select.options)
  return (
    options.findLast((option) => option.defaultSelected) ??
    (select.size <= 1 ? options.find((option) => !isOptionDisabled(option)) : undefined)
  )
}

// A disabled select or fieldset doesn't disable its options. They only stop the user picking one.
function isDropdown(select: HTMLSelectElement): boolean {
  return !select.multiple && select.size <= 1
}

function isOptionDisabled(option: HTMLOptionElement): boolean {
  // Customizable selects can wrap the options of an optgroup in other elements.
  let group = option.parentElement?.closest('optgroup, select')
  return option.disabled || (group instanceof HTMLOptGroupElement && group.disabled)
}

// Positional pairing can move a value onto another element, so a choice follows its value. A keyed
// element pairs only with itself, so it stays the same choice even when its value changes.
function findChoice<T extends HTMLOptionElement | HTMLInputElement>(
  controls: T[],
  chosen: T,
  value: string,
): T | undefined {
  if (
    controls.includes(chosen) &&
    (chosen.value === value || chosen.hasAttribute('data-rmx-key'))
  ) {
    return chosen
  }
  return controls.find((control) => control.value === value)
}

export function diffElementAttributes(current: Element, next: Element): void {
  if (!current.hasAttributes() && !next.hasAttributes()) return
  let prevAttrNames = current.getAttributeNames()
  let nextAttrNames = next.getAttributeNames()
  let preservedNames = next.getAttribute('data-rmx-preserve-attrs')?.split(/[\t\n\f\r ]+/)

  let nextNameSet = new Set(nextAttrNames)
  let input = current instanceof HTMLInputElement ? current : undefined
  let type = input?.type
  let limits = input && getInputLimits(input)
  let emailDefault = input?.type === 'email' ? getEmailDefault(input) : undefined

  // Removals
  for (let name of prevAttrNames) {
    if (preservedNames?.includes(name) || (input && name === 'value')) continue
    if (!nextNameSet.has(name)) {
      if (shouldPreserveLiveAttribute(current, next, name)) continue
      current.removeAttribute(name)
    }
  }

  // Additions/updates
  for (let name of nextAttrNames) {
    if (preservedNames?.includes(name) || (input && name === 'value')) continue
    // Header CSP hides nonce attributes, but their IDL properties retain the value.
    let prevVal = readAttribute(current, name)
    let nextVal = readAttribute(next, name)
    if (prevVal !== nextVal) {
      if (shouldPreserveLiveAttribute(current, next, name)) continue
      current.setAttribute(name, nextVal == null ? '' : String(nextVal))
    }
  }

  if (!input) return
  // The value is sanitized against the type, min, max and step when it is set. Chromium keeps a
  // value sanitized against the old ones until the attribute is set again.
  let resanitize = input.type !== type || getInputLimits(input) !== limits
  if (preservedNames?.includes('value')) {
    let value = input.getAttribute('value')
    if (resanitize && value !== null) input.setAttribute('value', value)
  } else if (!(input.validity.badInput && !isValueEdited(input))) {
    // Chromium doesn't count a date typed partway into an empty field as an edit, and a new value
    // attribute would wipe it.
    let value = next.getAttribute('value')
    if (value === null) current.removeAttribute('value')
    else if (current.getAttribute('value') !== value || resanitize) {
      current.setAttribute('value', value)
    }
  }
  // Browsers treat an email field that allows several addresses as edited as soon as it gets the
  // multiple attribute, so its value attribute never shows. Follow it while the value is untouched.
  if (
    input.type === 'email' &&
    input.multiple &&
    !hasFormEdit(input) &&
    input.value === emailDefault
  ) {
    let value = getEmailDefault(input)
    if (input.value !== value) input.value = value
  }
}

function getInputLimits(input: HTMLInputElement): string {
  return [input.min, input.max, input.step].join(' ')
}

// What an email field shows when nobody has edited it.
function getEmailDefault(input: HTMLInputElement): string {
  let probe = input.ownerDocument.createElement('input')
  probe.type = 'email'
  let value = input.getAttribute('value')
  if (value !== null) probe.setAttribute('value', value)
  probe.multiple = input.multiple
  return probe.value
}

// Clones keep the flag that marks a value as edited. An unedited text clone follows its attribute.
function isValueEdited(input: HTMLInputElement): boolean {
  let clone = input.cloneNode()
  if (!(clone instanceof HTMLInputElement)) return true
  clone.type = 'text'
  clone.setAttribute('value', 'unedited')
  return clone.value !== 'unedited'
}

function readAttribute(node: Element, name: string) {
  return name === 'nonce' && 'nonce' in node ? node.nonce : node.getAttribute(name)
}

function shouldPreserveLiveAttribute(current: Element, next: Element, name: string): boolean {
  if (name === 'open') {
    if (current instanceof HTMLDetailsElement && next instanceof HTMLDetailsElement)
      return current.open !== next.open
    if (current instanceof HTMLDialogElement && next instanceof HTMLDialogElement)
      return current.open !== next.open
  }
  return name === 'popover' && isPopoverOpen(current) !== isPopoverOpen(next)
}

function isPopoverOpen(element: Element): boolean {
  try {
    return element.matches(':popover-open')
  } catch {
    return false
  }
}

function diffElementChildren(current: Element, next: Element, context: FrameContext): void {
  let shouldPreserveHeadNode = context.shouldPreserveHeadNode
  let regionTailRef: ChildNode | null = null
  let currentChildren = Array.from(current.childNodes)
  if (shouldPreserveHeadNode && isDocumentHead(current)) {
    // Only preserved nodes after every diffed child can anchor the diff. Using a
    // leading one would move every diffed node in front of it.
    regionTailRef = current.firstChild
    currentChildren = currentChildren.filter((node) => {
      if (shouldPreserveHeadNode(node)) return false
      regionTailRef = node.nextSibling
      return true
    })
  }
  diffSiblingNodes(currentChildren, Array.from(next.childNodes), context, current, regionTailRef)
}

export function diffNodes(currentNodes: Node[], nextNodes: Node[], context: FrameContext): void {
  let parent = currentNodes[0]?.parentNode ?? context.regionParent
  invariant(parent, 'Parent node not found')
  trackFormEdits(parent)
  let root = Node.prototype.getRootNode.call(parent)
  // A frame can render the options of a select it doesn't own.
  let owner = isElement(parent) ? Element.prototype.closest.call(parent, 'select') : null
  let selectState = owner instanceof HTMLSelectElement ? captureSelect(owner) : undefined
  let radioNames =
    root instanceof Document || root instanceof DocumentFragment || root instanceof Element
      ? getRadioNames(root, currentNodes, nextNodes)
      : undefined
  let tail = context.regionTailRef ?? currentNodes.at(-1)?.nextSibling ?? null
  let region: DiffRegion = {
    parent,
    head:
      currentNodes.length > 0
        ? currentNodes[0].previousSibling
        : tail
          ? tail.previousSibling
          : parent.lastChild,
    tail,
  }
  let radioGroups = radioNames?.size
    ? captureRadioGroups(root as ParentNode, region, radioNames, new Set(currentNodes))
    : undefined
  let outerKept = keptContent
  let kept = (keptContent = radioGroups ? { nodes: new Set(), ranges: [] } : undefined)
  try {
    diffSiblingNodes(currentNodes, nextNodes, context, parent, tail)
  } finally {
    keptContent = outerKept
  }
  if (selectState) restoreSelect(selectState)
  if (radioGroups) restoreRadioGroups(radioGroups, kept)
}

// Content a diff leaves to another owner, such as a live client entry or a portal.
type KeptContent = { nodes: Set<Node>; ranges: BoundarySiblingUnit[] }
let keptContent: KeptContent | undefined

function getKeptNodes(kept: KeptContent | undefined): Set<Node> | undefined {
  if (!kept) return undefined
  let nodes = new Set(kept.nodes)
  for (let range of kept.ranges) {
    for (let node of collectNodeRange(range.start.nextSibling, range.end)) nodes.add(node)
  }
  return nodes
}

// Names of the radio groups a diff can change. Inserting a checked radio can displace a choice
// even outside this frame, and changing an ID can change the form owner of a radio elsewhere.
function getRadioNames(root: ParentNode, currentNodes: Node[], nextNodes: Node[]): Set<string> {
  let names = new Set<string>()
  let hasId = false
  for (let node of [...currentNodes, ...nextNodes]) {
    if (!isElement(node)) continue
    for (let radio of [node, ...Element.prototype.querySelectorAll.call(node, 'input')]) {
      if (isRadioMarkup(radio)) names.add(radio.getAttribute('name')!)
    }
    hasId ||=
      Element.prototype.matches.call(node, '[id]') ||
      Element.prototype.querySelector.call(node, '[id]') !== null
  }
  if (hasId) {
    for (let radio of root.querySelectorAll('input[form]')) {
      if (isRadioMarkup(radio)) names.add(radio.getAttribute('name')!)
    }
  }
  return names
}

// Response markup isn't live yet, so read its attributes rather than its properties.
function isRadioMarkup(element: Element): boolean {
  return (
    element.localName === 'input' &&
    element.getAttribute('type')?.toLowerCase() === 'radio' &&
    !!element.getAttribute('name')
  )
}

type RadioGroups = Map<HTMLFormElement | null, Map<string, HTMLInputElement[]>>

type RadioGroupState = {
  radios: HTMLInputElement[]
  values: string[]
  defaults: boolean[]
  disabled: boolean[]
  checked?: HTMLInputElement
  // Whether the diff renders the radio that was checked before it.
  diffedChecked: boolean
}

type RadioChoice = {
  radio: HTMLInputElement
  form: HTMLFormElement | null
  name: string
  value: string
  // A form attribute links a radio to its form by ID rather than by position.
  formId: string | null
  placement: RadioPlacement
  // The radio group names in the choice's keyed row before the diff.
  rowNames?: Set<string>
}

// The range of the parent's children a diff renders, between two nodes it leaves in place.
type DiffRegion = { parent: ParentNode; head: ChildNode | null; tail: ChildNode | null }

type RadioGroupsState = {
  root: ParentNode
  region: DiffRegion
  names: Set<string>
  groups: Map<HTMLFormElement | null, Map<string, RadioGroupState>>
  choices: RadioChoice[]
}

// A control named "id" shadows a form's id property.
function getId(element: Element): string {
  return Element.prototype.getAttribute.call(element, 'id') ?? ''
}

function isRadio(node: unknown): node is HTMLInputElement {
  return node instanceof HTMLInputElement && node.type === 'radio'
}

function getRadioGroups(root: ParentNode, names: Set<string>): RadioGroups {
  let groups: RadioGroups = new Map()
  for (let radio of root.querySelectorAll('input[type="radio"]')) {
    if (!isRadio(radio) || !names.has(radio.name)) continue
    let byName = groups.get(radio.form)
    if (!byName) groups.set(radio.form, (byName = new Map()))
    let group = byName.get(radio.name)
    if (group) group.push(radio)
    else byName.set(radio.name, [radio])
  }
  return groups
}

// Checking a radio unchecks the rest of its group, and browsers then treat those as edited and
// ignore their checked attributes. A diff can't rely on that, so it records each group's choice.
function captureRadioGroups(
  root: ParentNode,
  region: DiffRegion,
  names: Set<string>,
  diffed: Set<Node>,
): RadioGroupsState {
  let state: RadioGroupsState = { root, region, names, groups: new Map(), choices: [] }
  for (let [form, byName] of getRadioGroups(root, names)) {
    let states = new Map<string, RadioGroupState>()
    state.groups.set(form, states)
    for (let [name, radios] of byName) {
      let checked = radios.find((radio) => radio.checked)
      let placement = checked && getRadioPlacement(region, diffed, undefined, checked)
      states.set(name, {
        radios,
        values: radios.map((radio) => radio.value),
        defaults: radios.map((radio) => radio.defaultChecked),
        disabled: radios.map((radio) => radio.disabled),
        checked,
        diffedChecked: placement?.owner === 'diff',
      })
      // A checked radio without a checked attribute was edited by the user or a script.
      if (checked && placement && (!checked.defaultChecked || radios.some(hasFormEdit))) {
        let row = placement.owner === 'diff' ? placement.row : undefined
        state.choices.push({
          radio: checked,
          form,
          name,
          value: checked.value,
          formId: checked.getAttribute('form'),
          placement,
          rowNames: row && new Set(getRowRadios(row).map((radio) => radio.name)),
        })
      }
    }
  }
  return state
}

function restoreRadioGroups(state: RadioGroupsState, kept: KeptContent | undefined): void {
  let after = getRadioGroups(state.root, state.names)
  let diffed = getRegionNodes(state.region)
  let keptNodes = getKeptNodes(kept)
  let placements = new Map<HTMLInputElement, RadioPlacement>()
  let placementOf = (radio: HTMLInputElement) => {
    let placement = placements.get(radio)
    if (!placement) {
      placement = getRadioPlacement(state.region, diffed, keptNodes, radio)
      placements.set(radio, placement)
    }
    return placement
  }
  let groupOf = (radio: HTMLInputElement) => {
    let group = isRadio(radio) ? after.get(radio.form)?.get(radio.name) : undefined
    return group?.includes(radio) ? group : undefined
  }
  let rowOf = (radio: HTMLInputElement) => {
    let placement = placementOf(radio)
    return placement.owner === 'diff' ? placement.row : undefined
  }
  let isInTree = (node: Node) => Node.prototype.contains.call(state.root, node)
  // A form attribute names the form by ID. Otherwise a radio's form is an ancestor, which a
  // recreated form replaces.
  let findForm = ({ radio, form, name, formId }: RadioChoice) => {
    let id = formId ?? (form && !isInTree(form) ? getId(form) : '')
    for (let owner of id ? after.keys() : []) if (owner && getId(owner) === id) return owner
    if (!form || isInTree(form)) return form
    return radio.name === name && groupOf(radio) ? radio.form : form
  }
  // Live client entries and nested frames are only known once the diff has run.
  let placementFor = (choice: RadioChoice): RadioPlacement =>
    choice.placement.owner === 'diff' && placementOf(choice.radio).owner === 'kept'
      ? { owner: 'kept' }
      : choice.placement
  // Positional pairing can give one radio's element to another. Only radios the diff doesn't
  // render keep their identity. A keyed row keeps its own questions, but its key says nothing
  // about which element inside it is which.
  let findGroup = (choice: RadioChoice): HTMLInputElement[] | undefined => {
    let { radio, name } = choice
    let placement = placementFor(choice)
    if (placement.owner !== 'diff') return groupOf(radio)
    let row = placement.row
    if (row && isInTree(row)) {
      let radios = getRowRadios(row)
      let same = radios.find((other) => other.name === name)
      if (same) return groupOf(same)
      // The row renumbered its field names, so the radio's new group is the same question.
      if (radios.includes(radio) && !choice.rowNames?.has(radio.name)) return groupOf(radio)
      return undefined
    }
    let form = findForm(choice)
    let group = after.get(form)?.get(name)
    // Another keyed row, such as a new record's, can take a removed row's field names. A row
    // that moved to another parent comes back as a new element with the same key. A choice that
    // never had a row stays with its group.
    let key = row?.getAttribute('data-rmx-key')
    let isOtherRow = (other: HTMLInputElement) => {
      let otherRow = rowOf(other)
      return !!otherRow && otherRow !== row && otherRow.getAttribute('data-rmx-key') !== key
    }
    if (row && group?.some(isOtherRow)) return undefined
    return group
  }
  let choices = new Map<HTMLInputElement[], RadioChoice>()
  // Choices that keep their radio go first, then ones that keep their row.
  let rank = (choice: RadioChoice) => {
    let placement = placementFor(choice)
    return placement.owner !== 'diff' ? 0 : placement.row ? 1 : 2
  }
  for (let choice of state.choices.toSorted((a, b) => rank(a) - rank(b))) {
    let group = findGroup(choice)
    if (group && !choices.has(group)) choices.set(group, choice)
  }

  for (let [form, byName] of after) {
    for (let [name, radios] of byName) {
      // Leave groups the diff didn't change, such as one a script or client component cleared.
      let before = state.groups.get(form)?.get(name)
      if (before && isUnchangedRadioGroup(before, radios)) continue
      let choice = choices.get(radios)
      let chosen = choice && findChoice(radios, choice.radio, choice.value)
      // A disabled radio isn't submitted, so it can't stand in for the user's choice.
      if (chosen?.disabled) chosen = undefined
      let rendered = radios.filter((radio) => placementOf(radio).owner === 'diff')
      let checked = chosen
      let cleared = false
      if (!checked && before) {
        // Without a new checked attribute, the response doesn't ask to move the selection. It
        // stays cleared, or with a radio the diff didn't render.
        let wasDefault = new Map(
          before.radios.map((radio, index) => [radio, before.defaults[index]]),
        )
        let moved = rendered.some((radio) => radio.defaultChecked && !wasDefault.get(radio))
        // Positional pairing can bring a checked element in from another group.
        cleared = !moved && !before.checked && !radios.some((radio) => radio.checked)
        // Positional pairing can also recreate the DOM that other code keeps.
        if (!moved) {
          checked = [before.checked, ...radios.filter((radio) => radio.checked)].find(
            (radio) => radio && radios.includes(radio) && placementOf(radio).owner !== 'diff',
          )
        }
      }
      // Like the parser, the last checked attribute in a group wins. When the diff displaced the
      // selection and renders no default, the page's own default applies, but not one in DOM
      // that other code keeps.
      let displaced =
        before?.checked && before.diffedChecked && placementOf(before.checked).owner !== 'kept'
      if (!cleared) {
        checked ??=
          rendered.findLast((radio) => radio.defaultChecked) ??
          (displaced
            ? radios.findLast(
                (radio) => radio.defaultChecked && placementOf(radio).owner === 'page',
              )
            : undefined)
      }
      for (let radio of radios) {
        // A positional diff can move a radio into another group. Its edit stays with the choice.
        if (radio === chosen) formEdits.set(radio, null)
        else formEdits.delete(radio)
        if (radio === checked) {
          if (!radio.checked) radio.checked = true
        } else if (!checked && radio.checked && placementOf(radio).owner === 'diff') {
          radio.checked = false
        }
      }
    }
  }
}

// Radios whose nearest keyed ancestor is the row. A radio's own key only orders it among its
// siblings.
function getRowRadios(row: Element): HTMLInputElement[] {
  return Array.from(row.querySelectorAll('input')).filter(
    (input) =>
      isRadio(input) && !!input.name && input.parentElement?.closest('[data-rmx-key]') === row,
  )
}

function getRegionNodes({ parent, head, tail }: DiffRegion): Set<Node> {
  let nodes = new Set<Node>()
  // Client code can remove the node before the range during the diff. Then the range is unknown.
  if (head && head.parentNode !== parent) return nodes
  let node = head ? head.nextSibling : parent.firstChild
  for (; node && node !== tail; node = node.nextSibling) nodes.add(node)
  return nodes
}

// Who renders a radio. A diff renders the radios in its range, unless they sit in DOM it keeps
// for other code. The rest belong to the page. A rendered radio may sit in a keyed row.
type RadioPlacement = { owner: 'diff'; row?: Element } | { owner: 'page' } | { owner: 'kept' }

function getRadioPlacement(
  region: DiffRegion,
  diffed: Set<Node>,
  kept: Set<Node> | undefined,
  radio: HTMLInputElement,
): RadioPlacement {
  if (!Node.prototype.contains.call(region.parent, radio)) return { owner: 'page' }
  let owner: 'diff' | 'kept' = 'diff'
  let row: Element | undefined
  for (let node: Node = radio; ; ) {
    if (kept?.has(node)) owner = 'kept'
    if (isElement(node)) {
      if (node.hasAttribute(REMIX_PRESERVE_DOM_ATTRIBUTE)) owner = 'kept'
      else if (!row && node !== radio && node.hasAttribute('data-rmx-key')) row = node
    }
    let parent = node.parentNode
    if (!parent) return { owner: 'page' }
    if (parent === region.parent) {
      if (!diffed.has(node)) return { owner: 'page' }
      return owner === 'kept' ? { owner } : { owner, row }
    }
    node = parent
  }
}

function isUnchangedRadioGroup(before: RadioGroupState, radios: HTMLInputElement[]): boolean {
  return (
    before.radios.length === radios.length &&
    radios.every(
      (radio, index) =>
        radio === before.radios[index] &&
        radio.value === before.values[index] &&
        radio.defaultChecked === before.defaults[index] &&
        radio.disabled === before.disabled[index] &&
        radio.checked === (radio === before.checked),
    )
  )
}

function diffSiblingNodes(
  currentNodes: Node[],
  nextNodes: Node[],
  context: FrameContext,
  parent: ParentNode,
  regionTailRef: ChildNode | null,
): void {
  let diffedNodes = excludePortalRanges(currentNodes, parent)
  if (keptContent && diffedNodes.length !== currentNodes.length) {
    let diffed = new Set(diffedNodes)
    for (let node of currentNodes) if (!diffed.has(node)) keptContent.nodes.add(node)
  }
  let currentUnits = parseSiblingUnits(diffedNodes, context, false)
  let nextUnits = parseSiblingUnits(nextNodes, context, true)
  matchSiblingUnits(currentUnits, nextUnits, isDocumentHead(parent))
  // Patch each matched unit and reuse its slot to record what will occupy this position.
  for (let i = 0; i < nextUnits.length; i++) {
    let nextUnit = nextUnits[i]
    let currentUnit = nextUnit.match
    if (!currentUnit) continue
    if (!currentUnit.kind) {
      diffMatchedNode(currentUnit.start, nextUnit.start, context)
      nextUnits[i] = currentUnit
      continue
    }

    invariant(nextUnit.kind, 'Expected boundary')

    // Updating an earlier sibling can synchronously change this boundary's owner.
    let activeKey = getBoundaryKey(currentUnit, context, false)
    if (activeKey === undefined || activeKey !== getBoundaryKey(nextUnit, context, true)) {
      let oldNodes = collectNodeRange(currentUnit.start, currentUnit.end, true)
      for (let node of collectNodeRange(nextUnit.start, nextUnit.end, true)) {
        parent.insertBefore(node, currentUnit.start)
      }
      for (let node of oldNodes) removeNode(node, parent, context)
      continue
    }

    if (currentUnit.start.data !== nextUnit.start.data) currentUnit.start.data = nextUnit.start.data
    if (currentUnit.kind === 'hydration') keptContent?.ranges.push(currentUnit)
    if (currentUnit.kind === 'frame') {
      let frame = context.registry.instances.get(currentUnit.start)
      let marker = getFrameMarkerData(nextUnit.start, context)
      if (frame && marker?.status === 'resolved') {
        keptContent?.ranges.push(currentUnit)
        // Move the original response nodes so runtime metadata remains associated with them.
        let fragment = createFragment(
          currentUnit.start.ownerDocument,
          collectNodeRange(nextUnit.start.nextSibling, nextUnit.end),
        )
        let render = frame.renderMarkerContent(
          { ...marker, id: getFrameId(nextUnit.start) },
          fragment,
          {
            reloadOrigin: context.reloadOrigin,
            nonce: context.nonce,
            navigationType: context.navigationType,
            from: context.from,
            data: context.data,
            signal: context.signal,
            reconciliationTracker: context.reconciliationTracker,
          },
        )
        context.reconciliationTracker?.waitFor(render)
      } else if (!frame?.isDisplayingResolvedContent()) {
        diffSiblingNodes(
          collectNodeRange(currentUnit.start.nextSibling, currentUnit.end),
          nextNodes.slice(nextUnit.startIndex + 1, nextUnit.endIndex),
          context,
          parent,
          currentUnit.end,
        )
      } else {
        keptContent?.ranges.push(currentUnit)
      }
    }
    nextUnits[i] = currentUnit
  }

  // Obsolete siblings must go before placement so surviving nodes keep focus.
  for (let current of currentUnits) {
    if (!current.match) removeSiblingUnit(current, parent, context)
  }

  let stable = getStableCommittedIndexes(nextUnits, parent)
  let anchor: Node | null = regionTailRef
  for (let i = nextUnits.length - 1; i >= 0; i--) {
    let unit = nextUnits[i]
    if (!stable.has(i))
      placeSiblingUnitBefore(unit, parent, anchor?.parentNode === parent ? anchor : null)
    if (unit.start.parentNode === parent) anchor = unit.start
  }
}

function matchSiblingUnits(
  currentUnits: SiblingUnit[],
  nextUnits: SiblingUnit[],
  inHead: boolean,
): void {
  function match(next: SiblingUnit, current: SiblingUnit) {
    next.match = current
    current.match = next
  }

  // Explicit keys keep the last old element. Repeated boundaries pair in source order.
  let keyed = new Map<string, SiblingUnit[]>()
  for (let i = currentUnits.length - 1; i >= 0; i--) {
    let unit = currentUnits[i]
    unit.currentIndex = i
    if (unit.key === undefined) continue
    let units = keyed.get(unit.key)
    if (!units) keyed.set(unit.key, [unit])
    else if (unit.kind) units.push(unit)
  }
  for (let next of nextUnits) {
    if (next.key === undefined) continue
    let units = keyed.get(next.key)
    if (units && isSameKind(units.at(-1)?.start, next.start)) {
      match(next, units.pop()!)
    }
  }

  let cursor = 0
  for (let next of nextUnits) {
    if (next.match) continue
    while (currentUnits[cursor]?.match) cursor++
    let current = currentUnits[cursor++]
    if (!current) break
    if (
      next.identity !== undefined &&
      next.identity === current.identity &&
      isSameKind(current.start, next.start)
    ) {
      match(next, current)
    }
  }

  // Head resources are routinely added or removed ahead of shared ones, which
  // shifts the shared ones out of positional pairing. Pair what is left in order
  // within each identity so they are reused instead of recreated. Outside the
  // head this could hand one element's live state, like typed input, to another.
  if (inHead) {
    let remaining = Map.groupBy(currentUnits.toReversed(), (unit) =>
      unit.match ? undefined : unit.identity,
    )
    for (let next of nextUnits) {
      if (next.match || next.identity === undefined) continue
      let current = remaining.get(next.identity)?.pop()
      if (current) match(next, current)
    }
  }
}

function isDocumentHead(node: ParentNode): boolean {
  return node === node.ownerDocument?.head
}

// Preserved elements never move, so any other unit can only stay in place if it
// already sits between the same preserved neighbors it needs to end up between.
function getStableCommittedIndexes(committed: SiblingUnit[], parent: ParentNode): Set<number> {
  let stable = new Set<number>()
  let matches: number[] = []
  let lower = -1
  let first = 0
  for (let end = 0; end <= committed.length; end++) {
    let unit = committed[end]
    if (unit && !(isPreservedDomElement(unit.start) && unit.start.parentNode === parent)) continue

    let upper = unit ? (unit.currentIndex ?? -1) : Infinity
    for (let i = first; i < end; i++) {
      let candidate = committed[i]
      let index = candidate.currentIndex ?? -1
      matches[i] =
        index > lower && index < upper && candidate.start.parentNode === parent ? index : -1
    }
    if (unit) {
      stable.add(end)
      matches[end] = -1
      lower = upper
      first = end + 1
    }
  }
  for (let index of getStableIndexes(matches)) stable.add(index)
  return stable
}

function getUnkeyedNodeIdentity(node: Node): string | undefined {
  if (node.nodeType === Node.TEXT_NODE || isCommentNode(node)) return node.nodeName
  if (!isElement(node)) return undefined

  // A link's rel and href identify the resource it loads, and a meta tag's name
  // identifies what it describes. Morphing one into another would swap
  // stylesheets or start unrelated requests, so they are never paired.
  switch (node.tagName) {
    case 'LINK': {
      let rel = node.getAttribute('rel')?.trim().toLowerCase() ?? ''
      return `LINK:${rel}:${node.getAttribute('href') ?? ''}`
    }
    case 'META': {
      let name =
        node.getAttribute('name') ??
        node.getAttribute('property') ??
        node.getAttribute('http-equiv') ??
        (node.hasAttribute('charset') ? 'charset' : '')
      return `META:${name.toLowerCase()}`
    }
    default:
      return node.tagName
  }
}

// Morphing a hidden or checkable input into a text field would carry its value or checkedness
// across, and WebKit then treats the carried value as typed.
function isSameKind(current: Node | undefined, next: Node): boolean {
  if (!current || current.nodeName !== next.nodeName) return false
  if (!isElement(current) || !isElement(next) || current.tagName !== 'INPUT') return true
  // Client code that owns an input's type can change its kind.
  if (preservesInputType(current) && preservesInputType(next)) return true
  return getInputKind(current) === getInputKind(next)
}

// Client code can own an input's type, through either preservation attribute.
function preservesInputType(input: Element): boolean {
  return (
    input.hasAttribute(REMIX_PRESERVE_DOM_ATTRIBUTE) ||
    !!input
      .getAttribute('data-rmx-preserve-attrs')
      ?.split(/[\t\n\f\r ]+/)
      .includes('type')
  )
}

// Only inputs of one kind can pair. A password field can still become a text field, for example.
function getInputKind(input: Element): string {
  let type = input instanceof HTMLInputElement ? input.type : 'text'
  switch (type) {
    case 'button':
    case 'hidden':
    case 'image':
    case 'reset':
    case 'submit':
      return 'fixed'
    // These always have a value, even when the value attribute is missing.
    case 'color':
    case 'range':
    case 'file':
    // A checkbox and a radio keep their checkedness, but mean different things.
    case 'checkbox':
    case 'radio':
      return type
    default:
      return 'text'
  }
}

function parseSiblingUnits(nodes: Node[], context: FrameContext, incoming: boolean): SiblingUnit[] {
  let units: SiblingUnit[] = []

  for (let i = 0; i < nodes.length; i++) {
    let node = nodes[i]
    if (isHydrationStart(node)) {
      i = addBoundary(node, i, 'hydration', isHydrationStart, isHydrationEnd)
      continue
    }
    if (isFrameStart(node)) {
      i = addBoundary(node, i, 'frame', isFrameStart, isFrameEnd)
      continue
    }
    invariant(!isHydrationEnd(node), 'Unexpected hydration end marker')
    invariant(!isFrameEnd(node), 'Unexpected frame end marker')
    let key = isElement(node) ? (node.getAttribute('data-rmx-key') ?? undefined) : undefined
    units.push({
      start: node,
      key: key === undefined ? undefined : 'node:' + key,
      identity: key === undefined ? getUnkeyedNodeIdentity(node) : undefined,
    })
  }

  function addBoundary(
    start: Comment,
    startIndex: number,
    kind: BoundarySiblingUnit['kind'],
    isStart: (node: Node) => boolean,
    isEnd: (node: Node) => node is Comment,
  ): number {
    let depth = 1
    let endIndex = startIndex
    while (++endIndex < nodes.length) {
      let end = nodes[endIndex]
      if (isStart(end)) depth++
      else if (isEnd(end) && --depth === 0) {
        let unit: SiblingUnit = { kind, start, end, startIndex, endIndex }
        unit.key = getBoundaryKey(unit, context, incoming)
        units.push(unit)
        return endIndex
      }
    }
    invariant(
      false,
      kind === 'frame' ? 'Frame end marker not found' : 'Hydration end marker not found',
    )
  }

  return units
}

function getBoundaryKey(
  unit: BoundarySiblingUnit,
  context: FrameContext,
  incoming: boolean,
): string | undefined {
  let start = unit.start
  if (unit.kind === 'frame') {
    let frame = incoming
      ? getFrameMarkerData(start, context)
      : context.registry.instances.get(start)?.identity
    // Object keys keep frames separate from client-entry tuple keys and prefixed element keys.
    if (frame) return JSON.stringify({ src: frame.src, name: frame.name })
  } else {
    let entry = incoming
      ? context.data.h?.[getHydrationId(start)]
      : getClientEntryBoundaryOwner(start)?.identity
    if (entry) return getClientEntryKey(entry)
  }
}

function placeSiblingUnitBefore(unit: SiblingUnit, parent: ParentNode, ref: Node | null): void {
  if (unit.start.parentNode === parent && (unit.end ?? unit.start).nextSibling === ref) return
  if (!unit.kind) {
    placeNodeBefore(parent, unit.start, ref)
    return
  }

  // Keep live nodes out of a fragment so placement can preserve browser state.
  let nodes = excludePortalRanges(collectNodeRange(unit.start, unit.end, true), parent)
  let sourceParent = unit.start.parentNode
  for (let node of nodes) {
    // Don't reinsert nodes removed by a focus handler during an earlier move.
    if (node.parentNode === sourceParent) placeNodeBefore(parent, node, ref)
  }
}

function createFragment(doc: Document, nodes: Node[]): DocumentFragment {
  let fragment = doc.createDocumentFragment()
  for (let node of nodes) fragment.appendChild(node)
  return fragment
}

function removeSiblingUnit(unit: SiblingUnit, parent: ParentNode, context: FrameContext): void {
  if (!unit.kind) {
    removeNode(unit.start, parent, context)
    return
  }

  for (let node of collectNodeRange(unit.start, unit.end, true)) {
    removeNode(node, parent, context)
  }
}

function isPreservedDomElement(node: Node): node is Element {
  return isElement(node) && node.hasAttribute(REMIX_PRESERVE_DOM_ATTRIBUTE)
}

function isElement(node: Node): node is Element {
  return node.nodeType === Node.ELEMENT_NODE
}

function getFrameMarkerData(marker: Comment, context: FrameContext) {
  let id = getFrameId(marker)
  return context.data.f?.[id]
}

export function collectNodeRange(start: Node | null, end: Node, includeEnd = false): Node[] {
  let nodes: Node[] = []
  let node = start
  while (node && node !== end) {
    nodes.push(node)
    node = node.nextSibling
  }
  if (includeEnd && node) nodes.push(node)
  return nodes
}

function removeNode(node: Node, parent: ParentNode, context: FrameContext): void {
  visitSubtree(node, (next) => isHydrationStart(next) && disposeClientEntryBoundary(next))
  visitSubtree(node, (next) => {
    if (isFrameStart(next)) disposeFrameStartMarker(next, context)
  })

  if (node.parentNode === parent) {
    parent.removeChild(node)
  }
}

// A visitor returns true to skip the node's children.
function visitSubtree(node: Node, visit: (node: Node) => boolean | void): void {
  let stack: Node[] = [node]
  while (stack.length > 0) {
    let next = stack.pop()!
    if (visit(next)) continue

    for (let child of excludePortalRanges(Array.from(next.childNodes), next)) {
      stack.push(child)
    }
  }
}

function disposeFrameStartMarker(marker: Comment, context: FrameContext): void {
  let subFrame = context.registry.instances.get(marker)
  if (subFrame) {
    subFrame.dispose()
    context.registry.instances.delete(marker)
  }
}

export function findEndMarker(
  start: Comment,
  isStart: (node: Node) => boolean,
  isEnd: (node: Node) => node is Comment,
  message = 'End marker not found',
): Comment {
  let end = findOptionalEndMarker(start, isStart, isEnd)
  if (!end) throw new Error(message)
  return end
}

export function findOptionalEndMarker(
  start: Comment,
  isStart: (node: Node) => boolean,
  isEnd: (node: Node) => node is Comment,
): Comment | null {
  let depth = 1
  for (let node = start.nextSibling; node; node = node.nextSibling) {
    if (isStart(node)) depth++
    else if (isEnd(node) && --depth === 0) return node
  }
  return null
}
