import { createRoot, on, type Handle } from '@remix-run/component'
import { fastClick } from '../fast-click.ts'
import { longPress, press, onPressStart, onPressEnd, onLongPress } from '../press.ts'

declare global {
  interface Window {
    log: string[]
  }
}

window.log = []
window.addEventListener('hashchange', record('hash'))

function record(name: string) {
  return () => {
    window.log.push(name)
  }
}

function ChangingPress(handle: Handle) {
  let includeStart = true
  return () => (
    <button
      id="changing"
      data-updated={includeStart ? undefined : ''}
      mix={[
        longPress(300),
        includeStart &&
          onPressStart(() => {
            record('start')()
            includeStart = false
            handle.update()
          }),
        onLongPress(record('long')),
        onPressEnd((end) => record(end.cancelled ? 'cancel' : 'end')()),
        on('click', record('click')),
      ]}
    >
      Remove start handler while held
    </button>
  )
}

function PressLifecycleFixture() {
  return () => (
    <div>
      <ChangingPress />
      <button
        id="plain"
        mix={[
          press(),
          onPressStart(record('start')),
          onPressEnd((end) => record(end.cancelled ? 'cancel' : 'end')()),
          fastClick(),
          on('click', record('click')),
        ]}
      >
        Plain
      </button>
      <button
        id="long"
        mix={[
          longPress(300),
          onPressStart(record('start')),
          onPressEnd((end) => record(end.cancelled ? 'cancel' : 'end')()),
          onLongPress(record('long')),
          on('click', record('click')),
        ]}
      >
        Long
      </button>
      <form
        mix={on('submit', (event) => {
          event.preventDefault()
          let { submitter } = event as SubmitEvent
          window.log.push(`submit:${(submitter as HTMLButtonElement).value}`)
        })}
      >
        <button
          id="submit"
          type="submit"
          value="save"
          mix={[longPress(300), onLongPress(record('long'))]}
        >
          Save
        </button>
        <button id="native-submit" type="submit" value="native">
          Native
        </button>
      </form>
      <a
        id="link"
        href="#linked"
        mix={[
          longPress(300),
          onPressStart(record('start')),
          onPressEnd((end) => record(end.cancelled ? 'cancel' : 'end')()),
          onLongPress(record('long')),
          on('click', record('click')),
        ]}
      >
        Link
      </a>
      <button
        id="gated"
        mix={[
          longPress(2000),
          onPressStart(record('start')),
          onPressEnd((end) => record(end.cancelled ? 'cancel' : 'end')()),
          onLongPress(record('long')),
          on('click', () => {
            window.log.push(`active:${navigator.userActivation.isActive}`)
          }),
        ]}
      >
        Gated
      </button>
    </div>
  )
}

const container = document.createElement('div')
document.body.append(container)
createRoot(container).render(<PressLifecycleFixture />)
