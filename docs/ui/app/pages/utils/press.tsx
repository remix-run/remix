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
  import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'

  <button
    type="button"
    mix={[
      press(),
      onPressStart(playSound),
      onPressEnd(clearPressedState),
    ]}
  >
    Kick
  </button>
`)

const longPressCode = await highlightSource(`
  import { longPress, onLongPress } from '@remix-run/ui/press'

  <button mix={[longPress(1000), onLongPress(showDetails)]}>
    Hold for details
  </button>
`)

const eventsCode = await highlightSource(`
  import { longPress, onLongPress } from '@remix-run/ui/press'

  <div mix={onLongPress((event) => {
    console.log(event.duration)
  })}>
    <button mix={longPress(1000)}>
      Hold for details
    </button>
  </div>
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
          Add <code>press()</code> to track mouse, touch, pen, Enter and Space presses. Use{' '}
          <code>onPressStart()</code> to begin feedback or an action and <code>onPressEnd()</code>{' '}
          to stop it when the press is released or cancelled. Click timing is unchanged.
        </p>
        <p>
          Both handlers receive an event with <code>clientX</code>, <code>clientY</code> and{' '}
          <code>pointerType</code>. Keyboard presses report the center of the host. Disabled hosts,
          secondary buttons and presses with modifier keys are ignored. A focusable host that does
          not click natively can still use these handlers.
        </p>
        <p>
          The event passed to <code>onPressEnd()</code> also includes <code>cancelled</code>. It is
          true after leaving the host, pointer cancellation such as scrolling, losing focus, Escape,
          host removal, or a completed hold consuming the release click.
        </p>
        <p>
          On touch, <code>onPressStart</code> runs before the browser knows whether someone intends
          to scroll. Cancellation can clear pressed feedback, but it does not undo actions already
          performed by the start handler.
        </p>
      </Section>
      <Section id="long-press" title="Long press">
        <p>
          Use <code>longPress(duration?)</code> with <code>onLongPress(handler)</code> to run a
          handler when someone holds the control for <code>duration</code> milliseconds. The default
          is 500ms.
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
          run. <code>longPress()</code> also works with <code>onPressStart</code> and{' '}
          <code>onPressEnd</code> to show progress or clear a pressed state.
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
        <p>
          The event passed to <code>onLongPress()</code> includes <code>duration</code>, the
          configured hold time in milliseconds. If an element has multiple <code>longPress()</code>{' '}
          mixins with different durations, the handler runs at each duration and can filter by{' '}
          <code>event.duration</code>.
        </p>
      </Section>
      <Section id="events" title="Press events">
        <p>
          <code>onPressStart()</code>, <code>onPressEnd()</code> and <code>onLongPress()</code>{' '}
          listen on the host or an ancestor.
        </p>
        <CodeBlock html={eventsCode} />
        <p>When enabled hosts are nested, events bubble from the innermost host.</p>
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="press-reference">press()</h3>
        <p>
          Emits <code>rmx:press-start</code> and <code>rmx:press-end</code> on the host.
        </p>
        <h3 id="long-press-reference">longPress(duration?)</h3>
        <ApiTable id="long-press-parameters" label="Parameter" defaults>
          <ApiEntry name="duration" type="number" defaultValue="500">
            Milliseconds to hold before emitting <code>rmx:long-press</code>. Also emits{' '}
            <code>rmx:press-start</code> and <code>rmx:press-end</code>. New durations apply to the
            next press. Removing or changing a duration cancels its pending hold.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-press-start-reference">onPressStart(handler, captureBoolean?)</h3>
        <ApiTable id="press-start-parameters" label="Parameter">
          <ApiEntry
            name="handler"
            type="(event: PressStartEvent, signal: AbortSignal) => void | Promise<void>"
            required
          >
            Listens for <code>rmx:press-start</code>.
          </ApiEntry>
          <ApiEntry name="captureBoolean" type="boolean">
            Listen during capture.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-press-end-reference">onPressEnd(handler, captureBoolean?)</h3>
        <ApiTable id="press-end-parameters" label="Parameter">
          <ApiEntry
            name="handler"
            type="(event: PressEndEvent, signal: AbortSignal) => void | Promise<void>"
            required
          >
            Listens for <code>rmx:press-end</code>.
          </ApiEntry>
          <ApiEntry name="captureBoolean" type="boolean">
            Listen during capture.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-long-press-reference">onLongPress(handler, captureBoolean?)</h3>
        <ApiTable id="long-press-listener-parameters" label="Parameter">
          <ApiEntry
            name="handler"
            type="(event: LongPressEvent, signal: AbortSignal) => void | Promise<void>"
            required
          >
            Listens for <code>rmx:long-press</code>.
          </ApiEntry>
          <ApiEntry name="captureBoolean" type="boolean">
            Listen during capture.
          </ApiEntry>
        </ApiTable>
        <h3 id="types-reference">Exported types and events</h3>
        <ApiTable id="press-types">
          <ApiEntry name="PressStartEvent" type="class extends Event">
            Includes viewport coordinates <code>clientX: number</code> and{' '}
            <code>clientY: number</code>, and <code>pointerType: string</code>. Keyboard presses
            report the host's center.
          </ApiEntry>
          <ApiEntry name="PressEndEvent" type="class extends Event">
            Includes <code>clientX</code>, <code>clientY</code> and <code>pointerType</code> as in{' '}
            <code>PressStartEvent</code>, plus <code>cancelled: boolean</code>.
          </ApiEntry>
          <ApiEntry name="LongPressEvent" type="class extends Event">
            Includes <code>clientX</code>, <code>clientY</code> and <code>pointerType</code> as in{' '}
            <code>PressStartEvent</code>, plus <code>duration: number</code> in milliseconds.
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
