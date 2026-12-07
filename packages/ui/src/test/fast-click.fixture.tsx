import { createRoot, on, type Handle } from '@remix-run/component'
import { fastClick } from '../fast-click.ts'
import { onPressStart, onPressEnd, onLongPress } from '../press.ts'

declare global {
  interface Window {
    log: string[]
  }
}
window.log = []

function record(name: string) {
  return () => {
    window.log.push(name)
  }
}

function Changing(handle: Handle) {
  let includeStart = true
  return () => (
    <button
      id="changing"
      data-updated={includeStart ? undefined : ''}
      mix={[
        includeStart && onPressStart(record('start')),
        fastClick(),
        onPressEnd(({ cancelled }) => record(cancelled ? 'cancel' : 'end')()),
        on('click', () => {
          record('click')()
          includeStart = false
          handle.update()
        }),
      ]}
    >
      Change preceding mixin on click
    </button>
  )
}

const root = createRoot(document.body)
root.render(
  <div>
    <button
      id="early"
      mix={[
        fastClick(),
        onPressStart(record('start')),
        onPressEnd(record('end')),
        on('click', record('click')),
      ]}
    >
      Fast click first
    </button>
    <button
      id="feedback"
      mix={[
        onPressStart(record('start')),
        fastClick(),
        onPressEnd(record('end')),
        on('click', record('click')),
      ]}
    >
      Feedback first
    </button>
    <button
      id="long"
      mix={[
        fastClick(),
        onLongPress(record('long')),
        onPressEnd(({ cancelled }) => record(cancelled ? 'cancel' : 'end')()),
        on('click', record('click')),
      ]}
    >
      Fast click and hold
    </button>
    <button
      id="reverse-long"
      mix={[
        onLongPress(record('long')),
        fastClick(),
        onPressEnd(({ cancelled }) => record(cancelled ? 'cancel' : 'end')()),
        on('click', record('click')),
      ]}
    >
      Hold and fast click
    </button>
    <button id="plain-long" mix={[onLongPress(record('long')), on('click', record('click'))]}>
      Hold without fast click
    </button>
    <Changing />
  </div>,
)
root.flush()
