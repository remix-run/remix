import type { Handle } from 'remix/component'
import type { PageMeta, PageProps } from '../../data/pages.ts'
import { highlightSource, loadExample } from '../../data/examples.tsx'
import { Example } from '../example.tsx'
import { CodeBlock, PageLayout, Section } from '../page.tsx'
import { ApiEntry, ApiTable } from '../api-table.tsx'

export const meta = {
  title: 'Press',
  slug: 'press',
  category: 'utils',
  description: 'Respond to press, release and long holds across pointer and keyboard input.',
  importPath: '@remix-run/ui/press',
} satisfies PageMeta

const hold = await loadExample('press/hold')
const feedback = await loadExample('press/feedback')

const feedbackCode = await highlightSource(`
  import { onPressStart, onPressEnd } from '@remix-run/ui/press'

  <button
    type="button"
    mix={[
      onPressStart(playSound),
      onPressEnd(clearPressedState),
    ]}
  >
    Kick
  </button>
`)

const longPressCode = await highlightSource(`
  import { onLongPress } from '@remix-run/ui/press'

  <button mix={onLongPress(showDetails, 1000)}>
    Hold for details
  </button>
`)

const pressType = await highlightSource(`
  interface PressInfo {
    clientX: number
    clientY: number
    pointerType: string
  }
`)

export default function PressPage(handle: Handle<PageProps>) {
  return () => (
    <PageLayout page={meta} pages={handle.props.pages}>
      <Example id="feedback" example={feedback} hero />
      <Section id="anatomy" title="Anatomy">
        <CodeBlock html={feedbackCode} />
      </Section>
      <Section id="pressed-feedback" title="Press start and end">
        <p>
          Use <code>onPressStart(handler)</code> and <code>onPressEnd(handler)</code> to respond to
          mouse, touch, pen, Enter and Space presses. They can be used separately or together and
          leave click timing unchanged. Use them for immediate feedback or actions that begin on
          press rather than release. Use <code>onLongPress(handler)</code> to respond to a hold.
        </p>
        <p>
          Start and end handlers receive <code>clientX</code>, <code>clientY</code> and{' '}
          <code>pointerType</code>. Keyboard presses report the center of the host. Disabled hosts,
          secondary buttons and presses with modifier keys are ignored. A focusable host that does
          not click natively can still report presses.
        </p>
        <p>
          <code>onPressEnd</code> runs on release or cancellation. Its <code>cancelled</code> field
          is true after leaving the host, pointer cancellation such as scrolling, losing focus,
          Escape, host removal, or a long hold consuming the release click.
        </p>
      </Section>
      <Section id="long-press" title="Long press">
        <p>
          Add <code>onLongPress(handler, duration?)</code> to run a handler after holding for{' '}
          <code>duration</code> milliseconds. The default is 500ms. No other mixin is required.
        </p>
        <CodeBlock html={longPressCode} />
        <p>
          You'll usually want <code>user-select: none</code> and{' '}
          <code>-webkit-user-select: none</code> on the control so holding does not select its
          label.
        </p>
        <Example id="hold" example={hold} />
        <p>
          A completed hold consumes the release click, so the ordinary click handler does not also
          run. Use <code>onPressStart</code> and <code>onPressEnd</code> alongside it when you need
          to show progress or clear a pressed state.
        </p>
        <p>
          On native buttons, links, <code>summary</code> and button-like inputs, Enter waits for
          release. A short Enter press clicks the host and a completed hold consumes it. Space and
          assistive technology clicks keep their normal behavior.
        </p>
        <p>
          Provide a useful click action or a separate control for people who cannot hold a pointer
          or key. The Enter release click is untrusted and relies on the browser retaining user
          activation from keydown. Avoid long durations when that click needs to open a popup or
          picker.
        </p>
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="on-press-start-reference">onPressStart(handler)</h3>
        <ApiTable id="press-start-parameters" label="Parameter">
          <ApiEntry name="handler" type="(press: PressInfo) => void" required>
            Called when a primary pointer or Enter/Space press starts.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-press-end-reference">onPressEnd(handler)</h3>
        <ApiTable id="press-end-parameters" label="Parameter">
          <ApiEntry
            name="handler"
            type="(press: PressInfo & { cancelled: boolean }) => void"
            required
          >
            Called when a tracked press ends. Release over the host has{' '}
            <code>cancelled: false</code>. Cancellation or a consumed hold has{' '}
            <code>cancelled: true</code>.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-long-press-reference">onLongPress(handler, duration?)</h3>
        <ApiTable id="long-press-parameters" label="Parameter" defaults>
          <ApiEntry name="handler" type="(press: PressInfo) => void" required>
            Called once when the hold reaches its duration. Consumes the release click.
          </ApiEntry>
          <ApiEntry name="duration" type="number" defaultValue="500">
            Milliseconds to hold before the handler runs.
          </ApiEntry>
        </ApiTable>
        <h3 id="types-reference">Exported type</h3>
        <ApiTable id="press-types">
          <ApiEntry id="type-press-info" name="PressInfo" type="interface">
            <p>Pointer coordinates and input type passed to press handlers.</p>
            <CodeBlock html={pressType} />
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
