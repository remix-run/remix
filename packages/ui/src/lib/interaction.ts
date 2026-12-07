export const DISABLED = ':disabled, [aria-disabled="true"]'

export const INTERACTIVE = 'a[href], button, input, select, textarea, summary, [contenteditable]'

// A primary-button press without modifier keys, which is what both activation and the lifecycle
// respond to. Modifier presses belong to the browser (a Ctrl-click is a context menu on macOS).
export function isPlainPress(event: PointerEvent) {
  return (
    event.isPrimary !== false &&
    event.button === 0 &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey &&
    !event.metaKey
  )
}

// Interactive content inside a label keeps its own activation instead of activating the label.
export function isOtherLabelContent(host: HTMLElement, target: EventTarget | null) {
  if (!(host instanceof HTMLLabelElement) || !(target instanceof Element)) return false
  let interactive = target.closest(INTERACTIVE)
  return !!interactive && host.contains(interactive) && interactive !== host.control
}
