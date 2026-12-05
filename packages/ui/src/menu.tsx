import { SurfacePortalOwner } from './lib/focus-boundary.tsx'
import { FocusPortal, leaveFocusPortal } from './lib/focus-portal.tsx'
import {
  attrs,
  createMixin,
  css,
  on,
  ref,
  type Dispatched,
  type ElementProps,
  type Handle,
  type MixinFactory,
  type RemixNode,
} from '@remix-run/component'
import { type AnchorOptions, type AnchorPoint } from './anchor.ts'
import * as popover from './popover.ts'
import { hiddenTypeahead, matchNextItemBySearchText, type SearchValue } from './lib/typeahead.ts'
import { waitForCssTransition } from './lib/wait-for-css-transition.ts'
import { wait } from './lib/wait.ts'
import { createHoverAim } from './lib/hover-aim.ts'
import { commitOnRelease, openOnPress } from './lib/popup-press.ts'

const MENU_SELECT_EVENT = 'rmx:menu-select' as const
const MENU_FLASH_DURATION_MS = 60
const SUBMENU_OPEN_DELAY_MS = 300
const SUBMENU_ANCHOR_RELATIVE_TO = '[role="menu"] > [role^="menuitem"]'

type MenuSelectHandler<target extends HTMLElement> = (
  event: Dispatched<MenuSelectEvent, target>,
  signal: AbortSignal,
) => void | Promise<void>

declare global {
  interface HTMLElementEventMap {
    [MENU_SELECT_EVENT]: MenuSelectEvent
  }
}

type MenuItemType = 'item' | 'checkbox' | 'radio'
type CloseAnimation = 'fade' | 'none'
type OpenStrategy = 'first' | 'last' | 'list' | 'none'
type NavigationStrategy = 'next' | 'previous' | 'first' | 'last'
type State = 'idle' | 'dismissing' | 'selecting'

export interface MenuSelectItem {
  checked?: boolean
  id: string
  label: string
  name: string
  type: MenuItemType
  value: string | null
}

export class MenuSelectEvent extends Event {
  readonly item: MenuSelectItem

  constructor(item: MenuSelectItem) {
    super(MENU_SELECT_EVENT, { bubbles: true })
    this.item = item
  }
}

export interface MenuProviderProps {
  children?: RemixNode
  label?: string
}

export interface MenuTriggerOptions extends AnchorOptions {}

export interface MenuContextTriggerOptions extends AnchorOptions {}

export interface MenuItemOptions {
  checked?: boolean
  disabled?: boolean
  label?: string
  name: string
  searchValue?: SearchValue
  type?: Exclude<MenuItemType, 'item'>
  value?: string
}

export interface SubmenuTriggerOptions {
  disabled?: boolean
  label?: string
  searchValue?: SearchValue
  value?: string
}

type OpenMenuOptions = {
  focus?: boolean
  strategy?: OpenStrategy
}

type CloseBranchOptions = {
  focusTrigger?: boolean
}

type CloseAllOptions = {
  focusRoot?: boolean
}

type CloseSyncOptions = {
  animation?: CloseAnimation
}

type HighlightOptions = {
  focus?: boolean
}

type FlashState = {
  checked?: boolean
  id: string
} | null

interface RegisteredMenuItem {
  checked?: boolean
  disabled?: boolean
  id: string
  searchValue?: SearchValue
  submenu?: MenuContextValue
  type: MenuItemType
  value?: string
  name?: string
  readonly hidden: boolean
  readonly label: string
  readonly node: HTMLElement
}

interface MenuContextValue {
  readonly activeId: string | undefined
  readonly closeAnimation: CloseAnimation
  readonly flashingChecked: boolean | undefined
  readonly flashingId: string | undefined
  readonly isOpen: boolean
  readonly isRoot: boolean
  readonly label: string | undefined
  readonly listId: string
  readonly parent: MenuContextValue | undefined
  readonly root: MenuContextValue
  readonly state: State
  readonly surfaceNode: HTMLElement | undefined
  readonly triggerNode: HTMLElement | undefined
  readonly triggerId: string | undefined
  activateActive: () => Promise<void>
  activateItem: (id: string) => Promise<void>
  allowsPointer: (event: PointerEvent) => boolean
  closeAll: (options?: CloseAllOptions) => Promise<void>
  closeBranch: (options?: CloseBranchOptions) => Promise<void>
  closeSync: (updates: Promise<AbortSignal>[], options?: CloseSyncOptions) => void
  consumePointerLeaveClearSuppression: () => boolean
  finishDismissalSync: (updates: Promise<AbortSignal>[]) => void
  getOpenChild: () => MenuContextValue | undefined
  hasOpenChild: () => boolean
  highlight: (id: string | null, options?: HighlightOptions) => void
  highlightSearchMatch: (text: string) => void
  navigate: (strategy: NavigationStrategy) => void
  openActiveSubmenu: () => Promise<void>
  open: (options?: OpenMenuOptions) => Promise<void>
  registerChild: (menu: MenuContextValue) => void
  registerItem: (item: RegisteredMenuItem) => void
  registerList: (node: HTMLElement) => void
  registerSurface: (node: HTMLElement) => void
  registerTrigger: (node: HTMLElement, id: string) => void
  suppressNextPointerLeaveClear: () => void
  startHoverAim: (
    source: HTMLElement | null,
    target: HTMLElement | null,
    event: PointerEvent,
  ) => boolean
  unregisterList: (node: HTMLElement) => void
  unregisterSurface: (node: HTMLElement) => void
  unregisterTrigger: (node: HTMLElement) => void
}

function isPrintableKey(event: KeyboardEvent) {
  return event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey
}

function normalizeText(text: string | null | undefined) {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

function getItemLabel(node: HTMLElement | undefined, label?: string) {
  return normalizeText(label ?? node?.textContent)
}

function getItemRole(type: MenuItemType) {
  switch (type) {
    case 'checkbox':
      return 'menuitemcheckbox'
    case 'radio':
      return 'menuitemradio'
    default:
      return 'menuitem'
  }
}

function eventBelongsToCurrentMenu(event: Event) {
  if (!(event.target instanceof Element) || !(event.currentTarget instanceof Element)) {
    return false
  }

  return event.target.closest('[role="menu"], [data-popover]') === event.currentTarget
}

function shouldClearHighlightOnPointerLeave(event: PointerEvent) {
  if (!(event.currentTarget instanceof Element)) {
    return false
  }

  if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) {
    return false
  }

  if (!(event.relatedTarget instanceof Element)) {
    return true
  }

  let currentMenu = event.currentTarget.closest('[role="menu"]')
  let nextItem = event.relatedTarget.closest('[role^="menuitem"]')

  return !currentMenu || !nextItem || nextItem.closest('[role="menu"]') !== currentMenu
}

function focusNode(node: HTMLElement | undefined) {
  if (!node || !node.isConnected || document.activeElement === node) {
    return
  }

  node.focus()

  if ('scrollIntoView' in node) {
    node.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
    })
  }
}

function MenuProvider(handle: Handle<MenuProviderProps, MenuContextValue>): () => RemixNode {
  let parent = handle.context.get(MenuProvider)

  let activeId: string | null = null
  let childMenus: MenuContextValue[] = []
  let closeAnimation: CloseAnimation = 'none'
  let flashState: FlashState = null
  let items: RegisteredMenuItem[] = []
  let listRef: HTMLElement | undefined
  let open = false
  let state: State = 'idle'
  let suppressNextPointerLeaveClear = false
  let surfaceRef: HTMLElement | undefined
  let triggerId: string | undefined
  let triggerRef: HTMLElement | undefined

  let hoverAim = createHoverAim()

  function getItem(id: string | null | undefined) {
    return items.find((item) => item.id === id)
  }

  function isVisibleItem(item: RegisteredMenuItem | undefined): item is RegisteredMenuItem {
    return !!item?.node?.isConnected && !item.hidden
  }

  function isInteractableItem(item: RegisteredMenuItem | undefined): item is RegisteredMenuItem {
    return isVisibleItem(item) && !item.disabled
  }

  function getInteractableItems() {
    return items.filter(isInteractableItem)
  }

  function getOpenChild() {
    return childMenus.find((menu) => menu.isOpen)
  }

  function closeChildrenSync(
    updates: Promise<AbortSignal>[],
    options: CloseSyncOptions = { animation: 'none' },
  ) {
    for (let child of childMenus) {
      child.closeSync(updates, options)
    }
  }

  function focusOpenStrategy(strategy: OpenStrategy, nextActiveId: string | null) {
    let activeItem = getItem(nextActiveId)

    if (strategy === 'list' || strategy === 'none' || !isInteractableItem(activeItem)) {
      focusNode(listRef)
      return
    }

    focusNode(activeItem.node)
  }

  async function openMenu({
    strategy = 'list',
    focus = strategy !== 'none',
  }: OpenMenuOptions = {}) {
    if (state !== 'idle') {
      return
    }

    let updates: Promise<AbortSignal>[] = []
    closeChildrenSync(updates, { animation: 'none' })

    let nextActiveId: string | null = null
    let interactableItems = getInteractableItems()

    if (strategy === 'first') {
      nextActiveId = interactableItems[0]?.id ?? null
    } else if (strategy === 'last') {
      nextActiveId = interactableItems[interactableItems.length - 1]?.id ?? null
    }

    let shouldUpdate = !open || activeId !== nextActiveId
    open = true
    activeId = nextActiveId

    if (shouldUpdate) {
      updates.push(handle.update())
    }

    if (updates.length > 0) {
      let signals = await Promise.all(updates)
      if (signals.some((signal) => signal.aborted)) {
        return
      }
    }

    if (focus) {
      focusOpenStrategy(strategy, nextActiveId)
    }
  }

  function closeSync(
    updates: Promise<AbortSignal>[],
    { animation = 'none' }: CloseSyncOptions = {},
  ) {
    let wasOpen = open
    closeAnimation = animation
    closeChildrenSync(updates, { animation })

    if (!open && (animation === 'fade' || activeId === null)) {
      return
    }

    open = false
    if (animation === 'none') {
      activeId = null
      state = 'idle'
    } else if (wasOpen && state === 'idle') {
      state = 'dismissing'
    }
    updates.push(handle.update())
  }

  function finishDismissalSync(updates: Promise<AbortSignal>[]) {
    for (let child of childMenus) {
      child.finishDismissalSync(updates)
    }

    if (open) {
      return
    }

    let shouldUpdate = false

    if (activeId !== null) {
      activeId = null
      shouldUpdate = true
    }

    if (state !== 'idle') {
      state = 'idle'
      shouldUpdate = true
    }

    if (closeAnimation !== 'none') {
      closeAnimation = 'none'
      shouldUpdate = true
    }

    if (shouldUpdate) {
      updates.push(handle.update())
    }
  }

  async function closeBranch({ focusTrigger = false }: CloseBranchOptions = {}) {
    let updates: Promise<AbortSignal>[] = []
    closeSync(updates, { animation: 'none' })

    if (updates.length > 0) {
      let signals = await Promise.all(updates)
      if (signals.some((signal) => signal.aborted)) {
        return
      }
    }

    if (focusTrigger) {
      parent?.suppressNextPointerLeaveClear()
      focusNode(triggerRef)
    }
  }

  async function closeAll({ focusRoot = true }: CloseAllOptions = {}) {
    if (parent) {
      await context.root.closeAll({ focusRoot })
      return
    }

    let shouldWaitForTransition = open && !!surfaceRef?.isConnected
    let updates: Promise<AbortSignal>[] = []
    closeSync(updates, { animation: 'fade' })

    // Updates are descendant-first and root-last. Rendering the root through a portal
    // can supersede child render signals without canceling this dismissal.
    if (updates.length > 0) {
      let signals = await Promise.all(updates)
      if (signals.at(-1)?.aborted) {
        return
      }
    }

    if (shouldWaitForTransition && surfaceRef?.isConnected) {
      await waitForCssTransition(surfaceRef, handle.signal)
    }

    updates = []
    finishDismissalSync(updates)

    if (updates.length > 0) {
      let signals = await Promise.all(updates)
      if (signals.at(-1)?.aborted) {
        return
      }
    }

    if (focusRoot) {
      focusNode(triggerRef)
    }
  }

  function highlight(id: string | null, { focus = false }: HighlightOptions = {}) {
    if (state !== 'idle') {
      return
    }

    let nextItem = id ? getItem(id) : undefined

    if (id && !isInteractableItem(nextItem)) {
      return
    }

    let updates: Promise<AbortSignal>[] = []
    let openChild = getOpenChild()

    if (openChild && nextItem?.submenu !== openChild) {
      openChild.closeSync(updates, { animation: 'none' })
    }

    if (activeId !== id) {
      activeId = id
      updates.push(handle.update())
    }

    if (!focus) {
      return
    }

    let focusTarget = nextItem?.node

    if (updates.length === 0) {
      focusNode(focusTarget)
      return
    }

    void Promise.all(updates).then((signals) => {
      if (signals.some((signal) => signal.aborted)) {
        return
      }

      focusNode(focusTarget)
    })
  }

  function navigate(strategy: NavigationStrategy) {
    if (state !== 'idle') {
      return
    }

    let interactableItems = getInteractableItems()
    let activeIndex = interactableItems.findIndex((item) => item.id === activeId)
    let nextItem: RegisteredMenuItem | undefined

    switch (strategy) {
      case 'next':
        nextItem =
          activeIndex === -1
            ? interactableItems[0]
            : (interactableItems[activeIndex + 1] ?? interactableItems[activeIndex])
        break
      case 'previous':
        nextItem =
          activeIndex === -1
            ? interactableItems[interactableItems.length - 1]
            : interactableItems[activeIndex - 1]
        break
      case 'first':
        nextItem = interactableItems[0]
        break
      case 'last':
        nextItem = interactableItems[interactableItems.length - 1]
        break
    }

    if (nextItem) {
      highlight(nextItem.id, { focus: true })
    }
  }

  function highlightSearchMatch(text: string) {
    if (state !== 'idle') {
      return
    }

    let interactableItems = getInteractableItems()
    let activeIndex = interactableItems.findIndex((item) => item.id === activeId)
    let nextItem = matchNextItemBySearchText(text, interactableItems, {
      fromIndex: activeIndex,
      getSearchValues(item) {
        return item.searchValue ?? item.label
      },
    })

    if (nextItem) {
      highlight(nextItem.id, { focus: true })
    }
  }

  async function activateItem(id: string) {
    if (state !== 'idle') {
      return
    }

    let item = getItem(id)
    if (!isInteractableItem(item)) {
      return
    }

    if (item.submenu) {
      await item.submenu.open({ strategy: 'first' })
      return
    }

    let committedChecked =
      item.type === 'checkbox' ? !item.checked : item.type === 'radio' ? true : undefined

    state = 'selecting'
    activeId = item.id
    flashState = item.type === 'item' ? { id: item.id } : { checked: committedChecked, id: item.id }
    let signal = await handle.update()
    if (signal.aborted) {
      return
    }

    item.node.dispatchEvent(
      new MenuSelectEvent({
        checked: committedChecked,
        id: item.id,
        label: item.label,
        name: item.name!,
        type: item.type,
        value: item.value ?? null,
      }),
    )

    await wait(MENU_FLASH_DURATION_MS)
    if (handle.signal.aborted) {
      return
    }

    flashState = null
    signal = await handle.update()
    if (signal.aborted) {
      return
    }

    await closeAll()

    state = 'idle'
    signal = await handle.update()
    if (signal.aborted) {
      return
    }
  }

  async function activateActive() {
    if (!activeId) {
      return
    }

    await activateItem(activeId)
  }

  async function openActiveSubmenu() {
    if (state !== 'idle') {
      return
    }

    if (!activeId) {
      return
    }

    let item = getItem(activeId)
    if (!isInteractableItem(item) || !item.submenu) {
      return
    }

    await item.submenu.open({ strategy: 'first' })
  }

  let context: MenuContextValue = {
    get activeId() {
      return activeId ?? undefined
    },

    get closeAnimation() {
      return closeAnimation
    },

    get flashingChecked() {
      return flashState?.checked
    },

    get flashingId() {
      return flashState?.id
    },

    get isOpen() {
      return open
    },

    get isRoot() {
      return !parent
    },

    get label() {
      return handle.props.label
    },

    get listId() {
      return `${handle.id}-list`
    },

    get parent() {
      return parent
    },

    get root() {
      return parent?.root ?? context
    },

    get state() {
      return state
    },

    get surfaceNode() {
      return surfaceRef
    },

    get triggerNode() {
      return triggerRef
    },
    get triggerId() {
      return triggerId
    },

    activateActive,

    activateItem,

    allowsPointer(event) {
      return hoverAim.accepts(event)
    },

    closeAll,

    closeBranch,

    closeSync,

    consumePointerLeaveClearSuppression() {
      if (!suppressNextPointerLeaveClear) {
        return false
      }

      suppressNextPointerLeaveClear = false
      return true
    },

    finishDismissalSync,

    getOpenChild,

    hasOpenChild() {
      return !!getOpenChild()
    },

    highlight,

    highlightSearchMatch,

    navigate,

    openActiveSubmenu,

    open: openMenu,

    registerChild(menu) {
      childMenus.push(menu)
    },

    registerItem(item) {
      items.push(item)
    },

    registerList(node) {
      listRef = node
    },

    registerSurface(node) {
      surfaceRef = node
    },

    registerTrigger(node, id) {
      triggerRef = node
      triggerId = id
    },

    suppressNextPointerLeaveClear() {
      suppressNextPointerLeaveClear = true
    },

    startHoverAim(source, target, event) {
      if (!source || !target) {
        return false
      }

      return hoverAim.start(source, target, event)
    },

    unregisterList(node) {
      if (listRef === node) {
        listRef = undefined
      }
    },

    unregisterSurface(node) {
      if (surfaceRef === node) {
        surfaceRef = undefined
      }
    },

    unregisterTrigger(node) {
      if (triggerRef === node) {
        triggerRef = undefined
        triggerId = undefined
      }
    },
  }

  handle.context.set(context)

  return () => {
    childMenus = []
    items = []
    parent?.registerChild(context)

    return <popover.Context>{handle.props.children}</popover.Context>
  }
}

const triggerMixin: MixinFactory<HTMLElement, [options?: MenuTriggerOptions], ElementProps> =
  createMixin<HTMLElement, [options?: MenuTriggerOptions], ElementProps>((handle) => {
    let context = handle.context.get(MenuProvider)

    return (options = {}, props = options as ElementProps) => {
      if (props === options) {
        options = {}
      }

      return [
        attrs({
          id: handle.id,
          'aria-controls': context.listId,
          'aria-expanded': context.isOpen ? 'true' : 'false',
          'aria-haspopup': 'menu',
        }),
        ref((node: HTMLElement, signal) => {
          context.registerTrigger(node, handle.id)
          signal.addEventListener('abort', () => {
            context.unregisterTrigger(node)
          })
        }),
        popover.anchor({
          placement: 'bottom-start',
          ...options,
        }),
        openOnPress({
          isOpen: () => context.isOpen,
          open: () => void context.open({ strategy: 'list' }),
        }),
        on('click', () => {
          if (context.isOpen) {
            void context.closeAll()
          } else {
            void context.open({ strategy: 'list' })
          }
        }),
        on('keydown', (event) => {
          switch (event.key) {
            case 'ArrowDown':
              event.preventDefault()
              event.stopPropagation()
              void context.open({ strategy: 'first' })
              break
            case 'ArrowUp':
              event.preventDefault()
              event.stopPropagation()
              void context.open({ strategy: 'last' })
              break
            case 'Enter':
            case ' ':
              event.preventDefault()
              event.stopPropagation()
              void context.open({ strategy: 'list' })
          }
        }),
      ]
    }
  })

const contextTriggerMixin: MixinFactory<
  HTMLElement,
  [options?: MenuContextTriggerOptions],
  ElementProps
> = createMixin<HTMLElement, [options?: MenuContextTriggerOptions], ElementProps>((handle) => {
  let context = handle.context.get(MenuProvider)
  let popoverContext = handle.context.get(popover.Context)
  let anchorPoint: AnchorPoint = { x: 0, y: 0, width: 0, height: 0 }

  function setAnchorPoint(
    { x, y, width = 0, height = 0 }: AnchorPoint,
    options: MenuContextTriggerOptions,
    source: HTMLElement,
  ) {
    anchorPoint.x = x
    anchorPoint.y = y
    anchorPoint.width = width
    anchorPoint.height = height
    popoverContext.anchor = {
      target: anchorPoint,
      source,
      options: {
        placement: 'bottom-start',
        ...options,
      },
    }
  }

  return (options = {}, props = options as ElementProps) => {
    if (props === options) {
      options = {}
    }

    return [
      attrs({
        id: handle.id,
        'aria-controls': context.listId,
        'aria-expanded': context.isOpen ? 'true' : 'false',
        'aria-haspopup': 'menu',
      }),
      ref((node: HTMLElement, signal) => {
        context.registerTrigger(node, handle.id)
        signal.addEventListener('abort', () => {
          context.unregisterTrigger(node)
        })
      }),
      on('contextmenu', (event) => {
        event.preventDefault()
        event.stopPropagation()
        setAnchorPoint({ x: event.clientX, y: event.clientY }, options, event.currentTarget)
        void context.open({ strategy: 'list' })
      }),
      on('keydown', (event) => {
        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) {
          return
        }

        event.preventDefault()
        event.stopPropagation()

        let rect = event.currentTarget.getBoundingClientRect()
        setAnchorPoint(
          {
            x: rect.left,
            y: rect.top,
            width: rect.width,
            height: rect.height,
          },
          options,
          event.currentTarget,
        )
        void context.open({ strategy: 'list' })
      }),
    ]
  }
})

const popoverMixin: MixinFactory<HTMLElement, [], ElementProps> = createMixin<
  HTMLElement,
  [],
  ElementProps
>((handle) => {
  let context = handle.context.get(MenuProvider)
  let scoped = handle.context.get(PopoverContext)
  if (!context || scoped?.owner !== context)
    throw new Error('menu.popover() requires a matching menu.PopoverContext ancestor')

  return () => [
    attrs({
      'data-close-animation': context.closeAnimation === 'none' ? 'none' : undefined,
      'data-menu-submenu': context.isRoot ? undefined : 'true',
    }),
    ref((node: HTMLElement, signal) => {
      context.registerSurface(node)
      signal.addEventListener('abort', () => {
        context.unregisterSurface(node)
      })
    }),
    popover.surface({
      open: context.isOpen,
      onHide(request?: popover.PopoverHideRequest) {
        if (context.isRoot || request?.reason === 'escape-key') {
          void context.closeAll()
          return
        }

        if (
          request?.reason === 'outside-click' &&
          request.target instanceof Node &&
          context.root.surfaceNode?.contains(request.target)
        ) {
          void context.closeBranch()
        } else {
          void context.closeAll()
        }
      },
      closeOnAnchorClick: false,
      restoreFocusOnHide: false,
      stopOutsideClickPropagation: false,
    }),
  ]
})

const listMixin: MixinFactory<HTMLElement, [], ElementProps> = createMixin<
  HTMLElement,
  [],
  ElementProps
>((handle) => {
  let context = handle.context.get(MenuProvider)

  return () => [
    attrs({
      id: context.listId,
      role: 'menu',
      tabIndex: -1,
      'aria-label': context.label,
      'aria-labelledby': context.label ? undefined : context.triggerId,
    }),
    ref((node: HTMLElement, signal) => {
      context.registerList(node)
      signal.addEventListener('abort', () => {
        context.unregisterList(node)
      })
    }),
    on('pointerleave', (event) => {
      if (
        event.relatedTarget instanceof Node &&
        event.currentTarget.contains(event.relatedTarget)
      ) {
        return
      }

      if (!context.hasOpenChild()) {
        if (context.consumePointerLeaveClearSuppression()) {
          return
        }

        context.highlight(null)
      }
    }),
    on('keydown', (event) => {
      if (!eventBelongsToCurrentMenu(event)) {
        return
      }

      let isTypeaheadKey = isPrintableKey(event) || event.key === 'Backspace'
      if (isTypeaheadKey) {
        event.stopPropagation()
        return
      }

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault()
          event.stopPropagation()
          context.navigate('next')
          return
        case 'ArrowUp':
          event.preventDefault()
          event.stopPropagation()
          context.navigate('previous')
          return
        case 'Home':
          event.preventDefault()
          event.stopPropagation()
          context.navigate('first')
          return
        case 'End':
          event.preventDefault()
          event.stopPropagation()
          context.navigate('last')
          return
        case 'Enter':
        case ' ':
          event.preventDefault()
          event.stopPropagation()
          void context.activateActive()
          return
        case 'ArrowRight':
          event.preventDefault()
          event.stopPropagation()
          void context.openActiveSubmenu()
          return
        case 'ArrowLeft':
          if (!context.parent) {
            return
          }

          event.preventDefault()
          event.stopPropagation()
          void context.closeBranch({ focusTrigger: true })
          return
        case 'Tab':
          if (leaveFocusPortal(context.root, event, () => context.closeAll({ focusRoot: false })))
            return
          if (
            context !== context.root &&
            leaveFocusPortal(
              context,
              event,
              () => context.closeAll({ focusRoot: false }),
              context.root.surfaceNode,
            )
          )
            return
          void context.closeAll({ focusRoot: false })
      }
    }),
    hiddenTypeahead((text) => {
      context.highlightSearchMatch(text)
    }, eventBelongsToCurrentMenu),
  ]
})

const itemMixin: MixinFactory<HTMLElement, [options: MenuItemOptions], ElementProps> = createMixin<
  HTMLElement,
  [options: MenuItemOptions],
  ElementProps
>((handle) => {
  let itemRef: HTMLElement | undefined

  handle.queueTask((node) => {
    itemRef = node
  })

  return (options) => {
    let context = handle.context.get(MenuProvider)
    let type: MenuItemType = options.type ?? 'item'
    let isFlashing = context.flashingId === handle.id

    context.registerItem({
      checked: options.checked,
      disabled: options.disabled,
      id: handle.id,
      name: options.name,
      searchValue: options.searchValue,
      type,
      value: options.value,
      get hidden() {
        return itemRef?.hidden === true
      },
      get label() {
        return getItemLabel(itemRef, options.label)
      },
      get node() {
        return itemRef as HTMLElement
      },
    })

    return [
      attrs({
        id: handle.id,
        role: getItemRole(type),
        tabIndex: -1,
        'aria-checked':
          type === 'item'
            ? undefined
            : isFlashing
              ? context.flashingChecked
                ? 'true'
                : 'false'
              : options.checked
                ? 'true'
                : 'false',
        'aria-disabled': options.disabled ? 'true' : undefined,
        'data-menu-flash': isFlashing ? 'true' : undefined,
        'data-highlighted': context.activeId === handle.id ? 'true' : undefined,
      }),
      css({ cursor: 'default', userSelect: 'none', webkitUserSelect: 'none' }),
      !options.disabled && [
        commitOnRelease(),
        on('click', () => {
          void context.activateItem(handle.id)
        }),
        on('pointermove', (event) => {
          if (!context.allowsPointer(event)) {
            return
          }

          context.highlight(handle.id, { focus: true })
        }),
        on('pointerleave', (event) => {
          if (context.activeId !== handle.id) {
            return
          }

          if (!shouldClearHighlightOnPointerLeave(event)) {
            return
          }

          context.highlight(null)
        }),
        on('focus', () => {
          context.highlight(handle.id)
        }),
      ],
    ]
  }
})

const submenuTriggerMixin: MixinFactory<
  HTMLElement,
  [options: SubmenuTriggerOptions],
  ElementProps
> = createMixin<HTMLElement, [options: SubmenuTriggerOptions], ElementProps>((handle) => {
  let itemRef: HTMLElement | undefined
  let openTimeoutId = 0
  let aborted = false

  let childMenu = handle.context.get(MenuProvider)
  let parentMenu = childMenu.parent
  let signal = handle.signal

  handle.queueTask((node) => {
    itemRef = node
  })

  function clearScheduledOpen() {
    clearTimeout(openTimeoutId)
    openTimeoutId = 0
  }

  signal.addEventListener('abort', () => {
    aborted = true
    clearScheduledOpen()
  })

  return (options) => {
    if (!parentMenu) {
      return []
    }

    let parent = parentMenu

    parent.registerItem({
      disabled: options.disabled,
      id: handle.id,
      searchValue: options.searchValue,
      submenu: childMenu,
      type: 'item',
      value: options.value,
      get hidden() {
        return itemRef?.hidden === true
      },
      get label() {
        return getItemLabel(itemRef, options.label)
      },
      get node() {
        return itemRef as HTMLElement
      },
    })

    function scheduleOpen() {
      clearScheduledOpen()

      if (options.disabled || childMenu.isOpen) {
        return
      }

      openTimeoutId = window.setTimeout(() => {
        if (aborted || parent.activeId !== handle.id) {
          return
        }

        void childMenu.open({ focus: false, strategy: 'none' })
      }, SUBMENU_OPEN_DELAY_MS)
    }

    return [
      attrs({
        id: handle.id,
        role: 'menuitem',
        tabIndex: -1,
        'aria-controls': childMenu.listId,
        'aria-disabled': options.disabled ? 'true' : undefined,
        'aria-expanded': childMenu.isOpen ? 'true' : 'false',
        'aria-haspopup': 'menu',
        'data-submenu-state': childMenu.state === 'idle' ? undefined : childMenu.state,
        'data-highlighted': parent.activeId === handle.id ? 'true' : undefined,
      }),
      ref((node: HTMLElement, signal) => {
        childMenu.registerTrigger(node, handle.id)
        signal.addEventListener('abort', () => {
          childMenu.unregisterTrigger(node)
        })
      }),
      popover.anchor({
        placement: 'right-start',
        relativeTo: SUBMENU_ANCHOR_RELATIVE_TO,
      }),
      css({ cursor: 'default', userSelect: 'none', webkitUserSelect: 'none' }),
      !options.disabled && [
        commitOnRelease(),
        on('click', () => {
          parent.highlight(handle.id, { focus: true })
          void childMenu.open({ focus: false, strategy: 'none' })
        }),
        on('pointermove', (event) => {
          if (!parent.allowsPointer(event)) {
            return
          }

          let shouldScheduleOpen = document.activeElement === itemRef && openTimeoutId === 0
          parent.highlight(handle.id, { focus: true })

          if (shouldScheduleOpen) {
            scheduleOpen()
          }
        }),
        on('pointerleave', (event) => {
          clearScheduledOpen()

          let childSurface = childMenu.surfaceNode
          if (
            childMenu.isOpen &&
            parent.startHoverAim(itemRef ?? null, childSurface ?? null, event)
          ) {
            return
          }

          if (parent.activeId !== handle.id) {
            return
          }

          if (!shouldClearHighlightOnPointerLeave(event)) {
            return
          }

          parent.highlight(null)
        }),
        on('focus', (event) => {
          parent.highlight(handle.id)

          if (
            event.relatedTarget instanceof Element &&
            event.relatedTarget.closest('[role="menu"]')?.id === childMenu.listId
          ) {
            return
          }

          scheduleOpen()
        }),
        on('blur', () => {
          clearScheduledOpen()
        }),
      ],
    ]
  }
})

export const Context = MenuProvider

/** Content and focus boundaries for one menu popup. */
export interface MenuPopoverContextProps {
  /** One element with `menu.popover()` and its content. */
  children?: RemixNode
}

/**
 * Renders focus guards beside a menu popup at its DOM destination.
 * Required around `menu.popover()` within the same `menu.Context` instance.
 * Place it inside `menu.Portal` when the popup is portaled.
 * @param handle Popup content and the owning menu context.
 * @returns The popup content with declarative focus boundaries.
 */
export function PopoverContext(
  handle: Handle<MenuPopoverContextProps, { owner: MenuContextValue }>,
): () => RemixNode {
  let owner = handle.context.get(MenuProvider)
  if (!owner) throw new Error('menu.PopoverContext requires a menu.Context ancestor')
  handle.context.set({ owner })
  return () => (
    <SurfacePortalOwner owner={owner} surfaceOwner={handle.context.get(popover.Context)}>
      <popover.SurfaceContext>{handle.props.children}</popover.SurfaceContext>
    </SurfacePortalOwner>
  )
}
export const contextTrigger = contextTriggerMixin
export const item = itemMixin
export const list = listMixin
export { popoverMixin as popover }
export const submenuTrigger = submenuTriggerMixin
export const trigger = triggerMixin

export function onMenuSelect<target extends HTMLElement>(
  handler: MenuSelectHandler<target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof MENU_SELECT_EVENT>> {
  return on(MENU_SELECT_EVENT, handler, captureBoolean)
}

/** Options for rendering the menu surface outside its authored DOM ancestors. */
export interface MenuPortalProps {
  /** Surface content rendered at the destination. */
  children?: RemixNode
  /** Destination in the same document. Defaults to its body. Changing it remounts the content. */
  container?: HTMLElement | null
}

/**
 * Portals one menu surface while coordinating its focus navigation.
 * Keep its matching surface context inside this component. Omit it for inline rendering.
 * The origin and container must be in the document light DOM.
 * Non-modal Tab order follows this component's declaration position. Place it beside
 * the trigger when popup content should follow the trigger in sequential navigation.
 * @param handle Surface content, destination, and the owning menu context.
 * @returns The transported content with its origin focus boundaries.
 */
export function Portal(handle: Handle<MenuPortalProps>): () => RemixNode {
  let owner = handle.context.get(MenuProvider)
  if (!owner) throw new Error('menu.Portal requires a menu.Context ancestor')
  return () => (
    <FocusPortal
      componentName="menu.Portal"
      owner={owner}
      open={() => owner.isOpen}
      reference={() => owner.triggerNode}
      mode={'navigate'}
      ownerRole={owner.parent ? 'group' : undefined}
      container={handle.props.container}
    >
      {handle.props.children}
    </FocusPortal>
  )
}
