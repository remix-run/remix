import { SurfacePortalOwner } from './lib/focus-boundary.tsx'
import { FocusPortal } from './lib/focus-portal.tsx'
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
  type MixinHandle,
  type RemixNode,
} from '@remix-run/component'

import * as listbox from './listbox.ts'
import * as popover from './popover.ts'
import type { AnchorOptions } from './anchor.ts'

const AUTOCOMPLETE_CHANGE_EVENT = 'rmx:autocomplete-change' as const

export type AutocompleteAutoHighlight = boolean | 'always'

export type AutocompleteOpenStrategy = 'none' | 'first' | 'last'

export type AutocompleteValueChangeReason = 'input' | 'option-select' | 'clear'

export type AutocompleteHighlightChangeReason = 'keyboard' | 'pointer' | 'auto' | 'none'

export type AutocompletePopoverOptions = AnchorOptions

export type AutocompleteOpenChangeReason =
  | 'input'
  | 'input-click'
  | 'trigger-click'
  | 'arrow-key'
  | 'enter-key'
  | 'escape-key'
  | 'option-select'
  | 'outside-click'
  | 'focus-out'
  | 'clear'
  | 'empty'
  | 'disabled'
  | 'programmatic'

type AutocompleteChangeHandler<target extends HTMLElement> = (
  event: Dispatched<AutocompleteChangeEvent, target>,
  signal: AbortSignal,
) => void | Promise<void>

declare global {
  interface HTMLElementEventMap {
    [AUTOCOMPLETE_CHANGE_EVENT]: AutocompleteChangeEvent
  }
}

export class AutocompleteChangeEvent extends Event {
  readonly reason: AutocompleteValueChangeReason
  readonly value: string

  constructor({ reason, value }: { reason: AutocompleteValueChangeReason; value: string }) {
    super(AUTOCOMPLETE_CHANGE_EVENT, { bubbles: true })
    this.reason = reason
    this.value = value
  }
}

export interface AutocompleteHandle {
  readonly activeOptionId: string | null
  readonly id: string
  readonly isOpen: boolean
  readonly value: string
  close: () => void
  open: (strategy?: AutocompleteOpenStrategy) => Promise<void>
}

export interface AutocompleteContextProps {
  announcement?: string
  autoHighlight?: AutocompleteAutoHighlight
  children?: RemixNode
  defaultOpen?: boolean
  defaultValue?: string
  disabled?: boolean
  inlineCompletion?: boolean
  name?: string
  onHighlightChange?: (value: string | null, reason: AutocompleteHighlightChangeReason) => void
  onOpenChange?: (open: boolean, reason: AutocompleteOpenChangeReason) => void
  onValueChange?: (value: string, reason: AutocompleteValueChangeReason) => void
  open?: boolean
  openOnInputClick?: boolean
  readOnly?: boolean
  ref?: (handle: AutocompleteHandle) => void
  value?: string
}

export interface AutocompleteOptionOptions {
  disabled?: boolean
  value: string
}

interface AutocompleteContextValue {
  readonly activeId: string | undefined
  readonly anchorOptions: AnchorOptions
  readonly canOpen: boolean
  readonly disabled: boolean
  readonly hasOptions: boolean
  readonly inlineCompletion: boolean
  readonly inputNode: HTMLInputElement | undefined
  readonly isOpen: boolean
  readonly listId: string
  readonly name: string | undefined
  readonly readOnly: boolean
  readonly surfaceVisible: boolean
  readonly value: string
  cancelPending: () => void
  clearValue: () => void
  close: (reason?: AutocompleteOpenChangeReason) => void
  handleBlur: () => void
  handleCompositionEnd: () => void
  handleCompositionStart: () => void
  handleEscape: () => void
  handleInput: (text: string) => void
  handleInputClick: () => void
  isControlNode: (target: Node) => boolean
  navigate: (direction: 'next' | 'previous') => void
  open: (
    strategy?: AutocompleteOpenStrategy,
    reason?: AutocompleteOpenChangeReason,
  ) => Promise<void>
  registerControl: (node: HTMLElement) => void
  registerInput: (node: HTMLInputElement, signal: AbortSignal) => void
  registerList: (node: HTMLElement) => void
  registerSurface: (node: HTMLElement) => void
  selectActive: () => boolean
  setAnchorOptions: (options: AnchorOptions | undefined) => void
  syncPopoverMinWidth: () => void
  toggleFromTrigger: () => void
  unregisterControl: (node: HTMLElement) => void
  unregisterInput: (node: HTMLInputElement) => void
  unregisterList: (node: HTMLElement) => void
  unregisterSurface: (node: HTMLElement) => void
}

const visuallyHidden = css({
  position: 'absolute',
  width: '1px',
  height: '1px',
  padding: 0,
  margin: '-1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
  border: 0,
})

function AutocompleteProvider(
  handle: Handle<AutocompleteContextProps, AutocompleteContextValue>,
): () => RemixNode {
  let inputRef: HTMLInputElement | undefined
  let inputResizeObserver: ResizeObserver | undefined
  let listRef: HTMLElement | undefined
  let listboxRef: listbox.ListboxRef | undefined
  let surfaceRef: HTMLElement | undefined
  let surfaceObserver: MutationObserver | undefined
  let controlNodes = new Set<HTMLElement>()

  let hasInitialized = false
  let hasProvidedRef = false

  let uncontrolledValue = ''
  let lastControlledValue: string | undefined = undefined
  let uncontrolledOpen = false
  let lastEffectiveOpen = false
  let wasNonInteractive = false
  let surfaceVisible = false
  let activeValue: listbox.ListboxValue = null
  let activeId: string | undefined = undefined
  let inlinePreviewValue: string | null = null
  let hasOptions = false
  let pendingAutoHighlight = false
  let pendingOpen = false
  let pendingOpenStrategy: AutocompleteOpenStrategy | null = null
  let returnedToInputByKeyboard = false
  let isComposing = false
  let anchorOptions: AnchorOptions = { placement: 'bottom-start' }

  let listId = `${handle.id}-autocomplete-list`

  function isNonInteractive() {
    return (
      handle.props.disabled === true ||
      handle.props.readOnly === true ||
      inputRef?.disabled === true ||
      inputRef?.readOnly === true
    )
  }

  function setActiveHighlight(
    nextValue: listbox.ListboxValue,
    nextId: string | undefined,
    reason: AutocompleteHighlightChangeReason,
  ) {
    let previousValue = activeValue
    activeValue = nextValue
    activeId = nextId

    if (nextValue !== null) {
      returnedToInputByKeyboard = false
    }

    if (previousValue !== nextValue) {
      handle.props.onHighlightChange?.(nextValue, reason)
    }
  }

  function setAnchorOptions(options: AnchorOptions | undefined) {
    anchorOptions = { placement: 'bottom-start', ...options }
  }

  function isInlineCompletion() {
    return handle.props.inlineCompletion === true
  }

  function getAutoHighlight(): AutocompleteAutoHighlight {
    return handle.props.autoHighlight ?? false
  }

  function isControlledValue() {
    return handle.props.value !== undefined
  }

  function getValue() {
    return isControlledValue() ? (handle.props.value as string) : uncontrolledValue
  }

  function isControlledOpen() {
    return handle.props.open !== undefined
  }

  function getRawOpen() {
    return isControlledOpen() ? (handle.props.open as boolean) : uncontrolledOpen
  }

  function getOpen() {
    return isNonInteractive() ? false : getRawOpen()
  }

  function getVisibleOptions() {
    return (listboxRef?.options ?? []).filter(
      (option) => option.node?.isConnected && !option.hidden,
    )
  }

  function getEnabledOptions() {
    return getVisibleOptions().filter((option) => !option.disabled)
  }

  function hasFallbackContent() {
    if (!surfaceRef) {
      return false
    }

    for (let child of surfaceRef.children) {
      if (child === listRef) {
        continue
      }
      if (child instanceof HTMLElement && child.hidden) {
        continue
      }
      if ((child.textContent?.trim() ?? '') !== '') {
        return true
      }
    }

    return false
  }

  function canOpenPopup() {
    return !isNonInteractive() && (getVisibleOptions().length > 0 || hasFallbackContent())
  }

  function setInputDomValue(nextValue: string) {
    if (!inputRef || inputRef.value === nextValue) {
      return
    }

    inputRef.value = nextValue
  }

  function clearInlinePreview() {
    if (inlinePreviewValue === null) {
      return
    }

    inlinePreviewValue = null
    setInputDomValue(getValue())
  }

  function syncPopoverMinWidth() {
    if (!surfaceRef || !inputRef) {
      return
    }

    let width = inputRef.offsetWidth
    if (width <= 0) {
      return
    }

    surfaceRef.style.minWidth = `${width}px`
    surfaceRef.style.setProperty('--anchor-width', `${width}px`)
  }

  function commitValue(nextValue: string, reason: AutocompleteValueChangeReason) {
    let previousValue = getValue()
    inlinePreviewValue = null

    if (!isControlledValue()) {
      uncontrolledValue = nextValue
    }

    setInputDomValue(nextValue)

    if (previousValue !== nextValue) {
      handle.props.onValueChange?.(nextValue, reason)
      ;(inputRef ?? surfaceRef)?.dispatchEvent(
        new AutocompleteChangeEvent({ reason, value: nextValue }),
      )
    }
  }

  function setKeyboardHighlight(option: listbox.ListboxRegisteredOption | null) {
    returnedToInputByKeyboard = option === null
    setActiveHighlight(option?.value ?? null, option?.id, 'keyboard')

    if (isInlineCompletion()) {
      inlinePreviewValue = option ? option.value : null
      setInputDomValue(inlinePreviewValue ?? getValue())
    }

    if (option) {
      option.node.scrollIntoView({
        block: 'nearest',
        inline: 'nearest',
      })
    }
  }

  function cancelPending() {
    pendingOpen = false
    pendingAutoHighlight = false
    pendingOpenStrategy = null
  }

  function resolveOpenOption(strategy: AutocompleteOpenStrategy) {
    let enabledOptions = getEnabledOptions()
    if (enabledOptions.length === 0) {
      return null
    }

    if (strategy === 'first') {
      return enabledOptions[0]
    }

    if (strategy === 'last') {
      return enabledOptions[enabledOptions.length - 1]
    }

    if (getAutoHighlight() === 'always') {
      return enabledOptions[0]
    }

    return null
  }

  function applyOpenStrategy(strategy: AutocompleteOpenStrategy) {
    let activeOption = resolveOpenOption(strategy)
    let highlightReason: AutocompleteHighlightChangeReason =
      strategy !== 'none' ? 'keyboard' : activeOption ? 'auto' : 'none'
    setActiveHighlight(activeOption?.value ?? null, activeOption?.id, highlightReason)

    if (strategy !== 'none' && activeOption && isInlineCompletion()) {
      inlinePreviewValue = activeOption.value
      setInputDomValue(activeOption.value)
    }

    return activeOption
  }

  function closePopover(reason: AutocompleteOpenChangeReason = 'programmatic') {
    if (reason !== 'empty') {
      cancelPending()
    }

    if (!getOpen()) {
      return
    }

    if (reason !== 'option-select') {
      clearInlinePreview()
    }

    returnedToInputByKeyboard = false

    if (!isControlledOpen()) {
      uncontrolledOpen = false
    }

    handle.props.onOpenChange?.(false, reason)

    if (isControlledOpen() && handle.props.open === true) {
      return
    }

    setActiveHighlight(null, undefined, 'none')
    if (!surfaceRef?.hasAttribute('data-open')) {
      surfaceVisible = false
    }
    void handle.update()
  }

  async function openPopover(
    strategy: AutocompleteOpenStrategy = 'none',
    reason: AutocompleteOpenChangeReason = 'programmatic',
  ) {
    if (!canOpenPopup()) {
      return
    }

    let wasOpen = getOpen()
    returnedToInputByKeyboard = false

    if (isControlledOpen() && !wasOpen) {
      pendingOpenStrategy = strategy
      handle.props.onOpenChange?.(true, reason)
      if (handle.props.open !== true) {
        return
      }
      pendingOpenStrategy = null
    }

    if (!isControlledOpen()) {
      uncontrolledOpen = true
    }

    surfaceVisible = true
    let activeOption = applyOpenStrategy(strategy)

    if (!wasOpen && !isControlledOpen()) {
      handle.props.onOpenChange?.(true, reason)
    }

    let signal = await handle.update()
    if (signal.aborted || !getOpen()) {
      return
    }

    if (activeOption) {
      listboxRef?.scrollActiveOptionIntoView()
    }
  }

  function selectOption(
    nextValue: listbox.ListboxValue,
    option: listbox.ListboxRegisteredOption | undefined,
  ) {
    if (isNonInteractive() || !option || !getOpen() || nextValue === null) {
      return
    }

    commitValue(option.value, 'option-select')
    closePopover('option-select')
  }

  function handleInput(nextText: string) {
    if (isNonInteractive()) {
      setInputDomValue(getValue())
      return
    }

    let autoHighlight = getAutoHighlight()
    pendingAutoHighlight = (autoHighlight === true && nextText !== '') || autoHighlight === 'always'
    returnedToInputByKeyboard = false

    setActiveHighlight(null, undefined, 'none')
    commitValue(nextText, 'input')

    if (nextText === '' && !handle.props.openOnInputClick) {
      cancelPending()
      if (getOpen()) {
        closePopover('input')
      } else {
        void handle.update()
      }
      return
    }

    pendingOpen = true

    if (getVisibleOptions().length === 0 && !hasFallbackContent()) {
      if (getOpen()) {
        closePopover('empty')
      } else {
        void handle.update()
      }
      return
    }

    pendingOpen = false
    let wasOpen = getOpen()

    if (isControlledOpen() && !wasOpen) {
      pendingOpenStrategy = 'none'
      handle.props.onOpenChange?.(true, 'input')
      return
    }

    if (!isControlledOpen()) {
      uncontrolledOpen = true
    }
    surfaceVisible = true

    if (!wasOpen) {
      handle.props.onOpenChange?.(true, 'input')
    }

    void handle.update()
  }

  function handleInputClick() {
    if (isNonInteractive() || !handle.props.openOnInputClick || getOpen()) {
      return
    }

    void openPopover('none', 'input-click')
  }

  function toggleFromTrigger() {
    if (isNonInteractive()) {
      return
    }

    inputRef?.focus()

    if (getOpen()) {
      clearInlinePreview()
      closePopover('trigger-click')
    } else {
      void openPopover('none', 'trigger-click')
    }
  }

  function clearValue() {
    if (isNonInteractive()) {
      return
    }

    cancelPending()
    setActiveHighlight(null, undefined, 'none')
    commitValue('', 'clear')
    inputRef?.focus()

    if (getOpen()) {
      closePopover('clear')
    } else {
      void handle.update()
    }
  }

  function handleBlur() {
    cancelPending()
    clearInlinePreview()
    if (getOpen()) {
      closePopover('focus-out')
    }
  }

  function handleEscape() {
    cancelPending()
    clearInlinePreview()
    if (getOpen()) {
      closePopover('escape-key')
    }
  }

  function navigate(direction: 'next' | 'previous') {
    let enabledOptions = getEnabledOptions()
    if (enabledOptions.length === 0) {
      return
    }

    let currentIndex =
      activeValue === null ? -1 : enabledOptions.findIndex((option) => option.value === activeValue)
    let nextOption =
      direction === 'next'
        ? currentIndex === enabledOptions.length - 1
          ? null
          : enabledOptions[currentIndex + 1]
        : currentIndex === -1
          ? enabledOptions[enabledOptions.length - 1]
          : currentIndex === 0
            ? null
            : enabledOptions[currentIndex - 1]

    setKeyboardHighlight(nextOption)
    void handle.update()
  }

  function selectActive() {
    if (activeValue === null) {
      return false
    }

    let activeOption = getEnabledOptions().find((option) => option.value === activeValue)
    if (!activeOption) {
      return false
    }

    listboxRef?.select(activeOption.value)
    return true
  }

  function syncPopupSide() {
    if (!inputRef) {
      return
    }

    if (!getOpen()) {
      inputRef.removeAttribute('data-popup-side')
      return
    }

    let placement = surfaceRef?.getAttribute('data-anchor-placement')
    let side = placement ? placement.split('-')[0] : 'bottom'
    inputRef.setAttribute('data-popup-side', side)
  }

  function syncSurfaceVisibility() {
    let isSurfaceOpen = surfaceRef?.hasAttribute('data-open') === true
    let nextVisible = getOpen() || isSurfaceOpen
    if (nextVisible !== surfaceVisible) {
      surfaceVisible = nextVisible
      void handle.update()
    }
  }

  function registerInput(node: HTMLInputElement, signal: AbortSignal) {
    inputRef = node
    setInputDomValue(inlinePreviewValue ?? getValue())
    syncPopupSide()

    inputResizeObserver?.disconnect()
    if (typeof ResizeObserver !== 'undefined') {
      inputResizeObserver = new ResizeObserver(() => {
        if (getOpen() || surfaceVisible) {
          syncPopoverMinWidth()
        }
      })
      inputResizeObserver.observe(node)
    }

    let form = node.form
    if (form) {
      form.addEventListener(
        'reset',
        () => {
          cancelPending()
          inlinePreviewValue = null
          if (!isControlledValue()) {
            uncontrolledValue = handle.props.defaultValue ?? ''
          }
          if (getOpen()) {
            closePopover('programmatic')
          }
          // Wait for native form reset to apply before re-syncing controlled or uncontrolled text.
          queueMicrotask(() => {
            if (!signal.aborted) {
              setInputDomValue(getValue())
              void handle.update()
            }
          })
        },
        { signal },
      )
    }
  }

  function unregisterInput(node: HTMLInputElement) {
    if (inputRef === node) {
      inputResizeObserver?.disconnect()
      inputResizeObserver = undefined
      inputRef.removeAttribute('data-popup-side')
      inputRef = undefined
    }
  }

  function registerSurface(node: HTMLElement) {
    surfaceRef = node
    surfaceObserver?.disconnect()
    if (typeof MutationObserver !== 'undefined') {
      surfaceObserver = new MutationObserver(() => {
        syncPopupSide()
        syncSurfaceVisibility()
      })
      surfaceObserver.observe(node, {
        attributeFilter: ['data-anchor-placement', 'data-open'],
        attributes: true,
      })
    }
    syncPopupSide()
    syncSurfaceVisibility()
  }

  function unregisterSurface(node: HTMLElement) {
    if (surfaceRef === node) {
      surfaceObserver?.disconnect()
      surfaceObserver = undefined
      surfaceRef = undefined
      syncPopupSide()
      syncSurfaceVisibility()
    }
  }

  function registerControl(node: HTMLElement) {
    controlNodes.add(node)
  }

  function unregisterControl(node: HTMLElement) {
    controlNodes.delete(node)
  }

  function isControlNode(target: Node) {
    for (let node of controlNodes) {
      if (node.contains(target)) {
        return true
      }
    }
    return false
  }

  function registerList(node: HTMLElement) {
    listRef = node
  }

  function unregisterList(node: HTMLElement) {
    if (listRef === node) {
      listRef = undefined
    }
  }

  let publicHandle: AutocompleteHandle = {
    get activeOptionId() {
      return activeId ?? null
    },
    get id() {
      return listId
    },
    get isOpen() {
      return getOpen()
    },
    get value() {
      return getValue()
    },
    close() {
      closePopover('programmatic')
    },
    open(strategy = 'none') {
      return openPopover(strategy, 'programmatic')
    },
  }

  handle.context.set({
    get activeId() {
      return activeId
    },
    get anchorOptions() {
      return anchorOptions
    },
    get canOpen() {
      return canOpenPopup()
    },
    get disabled() {
      return handle.props.disabled === true
    },
    get hasOptions() {
      return hasOptions
    },
    get inlineCompletion() {
      return isInlineCompletion()
    },
    get inputNode() {
      return inputRef
    },
    get isOpen() {
      return getOpen()
    },
    get listId() {
      return listId
    },
    get name() {
      return handle.props.name
    },
    get readOnly() {
      return handle.props.readOnly === true
    },
    get surfaceVisible() {
      return surfaceVisible
    },
    get value() {
      return getValue()
    },
    cancelPending,
    clearValue,
    close(reason = 'programmatic') {
      closePopover(reason)
    },
    handleBlur,
    handleCompositionEnd() {
      isComposing = false
    },
    handleCompositionStart() {
      isComposing = true
      clearInlinePreview()
    },
    handleEscape,
    handleInput,
    handleInputClick,
    isControlNode,
    navigate,
    open(strategy = 'none', reason = 'programmatic') {
      return openPopover(strategy, reason)
    },
    registerControl,
    registerInput,
    registerList,
    registerSurface,
    selectActive,
    setAnchorOptions,
    syncPopoverMinWidth,
    toggleFromTrigger,
    unregisterControl,
    unregisterInput,
    unregisterList,
    unregisterSurface,
  })

  return () => {
    if (!hasInitialized) {
      uncontrolledValue = handle.props.defaultValue ?? ''
      uncontrolledOpen = handle.props.defaultOpen ?? false
      lastControlledValue = handle.props.value
      wasNonInteractive = handle.props.disabled === true || handle.props.readOnly === true
      lastEffectiveOpen = getOpen()
      surfaceVisible = lastEffectiveOpen
      hasInitialized = true
    }

    if (isControlledValue() && handle.props.value !== lastControlledValue) {
      lastControlledValue = handle.props.value
      inlinePreviewValue = null
    }

    let nowNonInteractive = handle.props.disabled === true || handle.props.readOnly === true
    if (nowNonInteractive && !wasNonInteractive) {
      cancelPending()
      clearInlinePreview()
      if (getRawOpen()) {
        if (!isControlledOpen()) {
          uncontrolledOpen = false
        }
        handle.props.onOpenChange?.(false, handle.props.disabled ? 'disabled' : 'programmatic')
      }
    }
    wasNonInteractive = nowNonInteractive

    let currentOpen = getOpen()
    if (currentOpen !== lastEffectiveOpen) {
      lastEffectiveOpen = currentOpen
      if (currentOpen) {
        surfaceVisible = true
        returnedToInputByKeyboard = false
      } else {
        clearInlinePreview()
        setActiveHighlight(null, undefined, 'none')
        if (!surfaceRef?.hasAttribute('data-open')) {
          surfaceVisible = false
        }
      }
    }

    handle.queueTask(() => {
      if (!isComposing) {
        setInputDomValue(inlinePreviewValue ?? getValue())
      }
      syncPopupSide()
      syncSurfaceVisibility()

      let visibleOptions = getVisibleOptions()
      let enabledOptions = getEnabledOptions()
      let nextHasOptions = visibleOptions.length > 0
      let needsUpdate = false

      if (nextHasOptions !== hasOptions) {
        hasOptions = nextHasOptions
        needsUpdate = true
      }

      if (pendingOpenStrategy !== null) {
        let strategy = pendingOpenStrategy
        pendingOpenStrategy = null
        if (getOpen()) {
          let activeOption = applyOpenStrategy(strategy)
          if (activeOption) {
            listboxRef?.scrollActiveOptionIntoView()
          }
          needsUpdate = true
        }
      }

      let hasFallback = hasFallbackContent()

      if (pendingOpen && !getOpen() && !isNonInteractive() && (nextHasOptions || hasFallback)) {
        pendingOpen = false
        if (isControlledOpen()) {
          pendingOpenStrategy = 'none'
          handle.props.onOpenChange?.(true, 'input')
        } else {
          uncontrolledOpen = true
          surfaceVisible = true
          handle.props.onOpenChange?.(true, 'input')
          needsUpdate = true
        }
      }

      if (getOpen()) {
        if (activeValue !== null) {
          let activeOption = enabledOptions.find((option) => option.value === activeValue)
          if (!activeOption) {
            clearInlinePreview()
            setActiveHighlight(null, undefined, 'none')
            needsUpdate = true
          } else if (activeOption.id !== activeId) {
            activeId = activeOption.id
            needsUpdate = true
          }
        }

        let shouldAutoHighlight =
          pendingAutoHighlight || (getAutoHighlight() === 'always' && !returnedToInputByKeyboard)
        if (shouldAutoHighlight && activeValue === null && enabledOptions.length > 0) {
          setActiveHighlight(enabledOptions[0].value, enabledOptions[0].id, 'auto')
          pendingAutoHighlight = false
          needsUpdate = true
        }

        if (!nextHasOptions && !hasFallback && !isControlledOpen()) {
          if (getValue() !== '') {
            pendingOpen = true
          }
          closePopover('empty')
          return
        }
      }

      if (needsUpdate) {
        void handle.update()
      }
    })

    if (!hasProvidedRef) {
      handle.queueTask(() => {
        handle.props.ref?.(publicHandle)
      })
      hasProvidedRef = true
    }

    return (
      <>
        <popover.Context>
          <listbox.Context
            activeValue={activeValue}
            onHighlight={(nextActiveValue, option) => {
              if (!getOpen()) {
                return
              }

              clearInlinePreview()
              setActiveHighlight(nextActiveValue, option?.id, 'pointer')
              void handle.update()
            }}
            onSelect={selectOption}
            ref={(ref) => {
              listboxRef = ref
            }}
            value={null}
          >
            {handle.props.children}
          </listbox.Context>
        </popover.Context>
        <div aria-atomic="true" aria-live="polite" mix={visuallyHidden} role="status">
          {handle.props.announcement ?? ''}
        </div>
      </>
    )
  }
}

function getAutocompleteContext(handle: Handle | MixinHandle) {
  return handle.context.get(AutocompleteProvider)
}

const inputMixin: MixinFactory<HTMLInputElement, [], ElementProps> = createMixin<
  HTMLInputElement,
  [],
  ElementProps
>((handle) => {
  let context = getAutocompleteContext(handle)

  return (props) => [
    attrs({
      'aria-activedescendant': context.activeId,
      'aria-autocomplete':
        props['aria-autocomplete'] ?? (context.inlineCompletion ? 'both' : 'list'),
      'aria-controls': context.listId,
      'aria-expanded': context.isOpen ? 'true' : 'false',
      'aria-haspopup': 'listbox',
      autocomplete: props.autocomplete ?? 'off',
      'data-surface-visible': context.surfaceVisible ? 'true' : undefined,
      defaultValue: props.defaultValue ?? context.value,
      disabled: context.disabled ? true : props.disabled,
      name: props.name ?? context.name,
      readOnly: context.readOnly ? true : props.readOnly,
      role: 'combobox',
      type: props.type ?? 'text',
    }),
    ref((node: HTMLInputElement, signal) => {
      context.registerInput(node, signal)
      signal.addEventListener('abort', () => {
        context.unregisterInput(node)
      })
    }),
    popover.anchor(context.anchorOptions),
    on('compositionstart', () => {
      context.handleCompositionStart()
    }),
    on('compositionend', () => {
      context.handleCompositionEnd()
    }),
    on('click', () => {
      context.handleInputClick()
    }),
    on('input', (event) => {
      context.handleInput(event.currentTarget.value)
    }),
    on('keydown', (event) => {
      // Safari may end composition before delivering the confirming keydown.
      if (event.isComposing || event.keyCode === 229) {
        return
      }

      if (
        context.disabled ||
        context.readOnly ||
        event.currentTarget.disabled ||
        event.currentTarget.readOnly
      ) {
        return
      }

      switch (event.key) {
        case 'ArrowDown':
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
            return
          }
          if (context.isOpen) {
            event.preventDefault()
            context.navigate('next')
          } else if (context.canOpen) {
            event.preventDefault()
            void context.open('first', 'arrow-key')
          }
          return
        case 'ArrowUp':
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
            return
          }
          if (context.isOpen) {
            event.preventDefault()
            context.navigate('previous')
          } else if (context.canOpen) {
            event.preventDefault()
            void context.open('last', 'arrow-key')
          }
          return
        case 'Enter':
          if (!context.isOpen) {
            return
          }

          if (context.selectActive()) {
            event.preventDefault()
          } else {
            context.close('enter-key')
          }
          return
        case 'Escape':
          if (!context.isOpen) {
            context.cancelPending()
            return
          }

          event.preventDefault()
          context.handleEscape()
          return
      }
    }),
    on('blur', () => {
      context.handleBlur()
    }),
  ]
})

const popoverMixin: MixinFactory<
  HTMLElement,
  [options?: AutocompletePopoverOptions],
  ElementProps
> = createMixin<HTMLElement, [options?: AutocompletePopoverOptions], ElementProps>((handle) => {
  let context = getAutocompleteContext(handle)
  let popoverContext = handle.context.get(popover.Context)
  let scoped = handle.context.get(PopoverContext)
  if (!context || scoped?.owner !== context)
    throw new Error(
      'autocomplete.popover() requires a matching autocomplete.PopoverContext ancestor',
    )

  return (options) => {
    context.setAnchorOptions(options)
    handle.queueTask(() => {
      if (popoverContext?.anchor) {
        popoverContext.anchor.options = context.anchorOptions
      }
      context.syncPopoverMinWidth()
    })
    return [
      ref((node: HTMLElement, signal) => {
        context.registerSurface(node)
        signal.addEventListener('abort', () => {
          context.unregisterSurface(node)
        })
      }),
      popover.surface({
        open: context.isOpen,
        onHide(request) {
          context.close(request?.reason === 'escape-key' ? 'escape-key' : 'outside-click')
        },
        closeOnAnchorClick: false,
        isInside: (target) => context.isControlNode(target),
      }),
    ]
  }
})

const listMixin: MixinFactory<HTMLElement, [], ElementProps> = createMixin<
  HTMLElement,
  [],
  ElementProps
>((handle) => {
  let context = getAutocompleteContext(handle)
  return () => [
    attrs({
      'data-empty': context.hasOptions ? undefined : '',
      id: context.listId,
    }),
    ref((node: HTMLElement, signal) => {
      context.registerList(node)
      signal.addEventListener('abort', () => {
        context.unregisterList(node)
      })
    }),
    listbox.list(),
  ]
})

const optionMixin: MixinFactory<HTMLElement, [options: AutocompleteOptionOptions], ElementProps> =
  createMixin<HTMLElement, [options: AutocompleteOptionOptions], ElementProps>(() => (options) => [
    on('pointerdown', (event) => {
      if (event.button === 0) {
        event.preventDefault()
      }
    }),
    listbox.option({
      disabled: options.disabled,
      label: options.value,
      value: options.value,
    }),
  ])

const triggerMixin: MixinFactory<HTMLButtonElement, [], ElementProps> = createMixin<
  HTMLButtonElement,
  [],
  ElementProps
>((handle) => {
  let context = getAutocompleteContext(handle)

  return (props) => [
    attrs({
      'aria-controls': context.listId,
      'aria-expanded': context.isOpen ? 'true' : 'false',
      'aria-haspopup': 'listbox',
      disabled: context.disabled || context.readOnly ? true : props.disabled,
      tabIndex: props.tabIndex ?? -1,
      type: props.type ?? 'button',
    }),
    ref((node: HTMLButtonElement, signal) => {
      context.registerControl(node)
      signal.addEventListener('abort', () => {
        context.unregisterControl(node)
      })
    }),
    on('pointerdown', (event) => {
      if (event.button === 0) {
        event.preventDefault()
      }
    }),
    on('click', () => {
      context.toggleFromTrigger()
    }),
  ]
})

const clearMixin: MixinFactory<HTMLButtonElement, [], ElementProps> = createMixin<
  HTMLButtonElement,
  [],
  ElementProps
>((handle) => {
  let context = getAutocompleteContext(handle)

  return (props) => [
    attrs({
      disabled: context.disabled || context.readOnly ? true : props.disabled,
      hidden: context.value === '' ? true : undefined,
      tabIndex: props.tabIndex ?? -1,
      type: props.type ?? 'button',
    }),
    ref((node: HTMLButtonElement, signal) => {
      context.registerControl(node)
      signal.addEventListener('abort', () => {
        context.unregisterControl(node)
      })
    }),
    on('pointerdown', (event) => {
      if (event.button === 0) {
        event.preventDefault()
      }
    }),
    on('click', () => {
      context.clearValue()
    }),
  ]
})

export const Context = AutocompleteProvider

/** Content and focus boundaries for one autocomplete popup. */
export interface AutocompletePopoverContextProps {
  /** One element with `autocomplete.popover()` and its content. */
  children?: RemixNode
}

/**
 * Renders focus guards beside an autocomplete popup at its DOM destination.
 * Required around `autocomplete.popover()` within the same `autocomplete.Context` instance.
 * Place it inside `autocomplete.Portal` when the popup is portaled.
 * @param handle Popup content and the owning autocomplete context.
 * @returns The popup content with declarative focus boundaries.
 */
export function PopoverContext(
  handle: Handle<AutocompletePopoverContextProps, { owner: AutocompleteContextValue }>,
): () => RemixNode {
  let owner = handle.context.get(AutocompleteProvider)
  if (!owner) {
    throw new Error('autocomplete.PopoverContext requires an autocomplete.Context ancestor')
  }
  handle.context.set({ owner })
  return () => (
    <SurfacePortalOwner owner={owner} surfaceOwner={handle.context.get(popover.Context)}>
      <popover.SurfaceContext>{handle.props.children}</popover.SurfaceContext>
    </SurfacePortalOwner>
  )
}

export const clear = clearMixin
export const input = inputMixin
export const list = listMixin
export const option = optionMixin
export { popoverMixin as popover }
export const trigger = triggerMixin

export function onAutocompleteChange<target extends HTMLElement>(
  handler: AutocompleteChangeHandler<target>,
  captureBoolean?: boolean,
): ReturnType<typeof on<target, typeof AUTOCOMPLETE_CHANGE_EVENT>> {
  return on(AUTOCOMPLETE_CHANGE_EVENT, handler, captureBoolean)
}

/** Options for rendering the autocomplete surface outside its authored DOM ancestors. */
export interface AutocompletePortalProps {
  /** Surface content rendered at the destination. */
  children?: RemixNode
  /** Destination in the same document. Defaults to its body. Changing it remounts the content. */
  container?: HTMLElement | null
}

/**
 * Portals one autocomplete surface while coordinating its focus navigation.
 * Keep its matching surface context inside this component. Omit it for inline rendering.
 * The origin and container must be in the document light DOM.
 * @param handle Surface content, destination, and the owning autocomplete context.
 * @returns The transported content with its origin focus boundaries.
 */
export function Portal(handle: Handle<AutocompletePortalProps>): () => RemixNode {
  let owner = handle.context.get(AutocompleteProvider)
  if (!owner) {
    throw new Error('autocomplete.Portal requires an autocomplete.Context ancestor')
  }
  return () => (
    <FocusPortal
      componentName="autocomplete.Portal"
      owner={owner}
      open={() => owner.isOpen}
      reference={() => owner.inputNode}
      mode={'virtual'}
      container={handle.props.container}
    >
      {handle.props.children}
    </FocusPortal>
  )
}
