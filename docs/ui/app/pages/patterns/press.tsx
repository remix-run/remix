import type { Handle } from 'remix/component'
import type { PageMeta, PageProps } from '../../data/pages.ts'
import { highlightSource, loadExample } from '../../data/examples.tsx'
import { Example } from '../example.tsx'
import { CodeBlock, PageLayout, Section } from '../page.tsx'
import { ApiEntry, ApiTable } from '../api-table.tsx'

export const meta = {
  title: 'Press',
  slug: 'press',
  category: 'patterns',
  description: 'Activate on mouse press, show pressed feedback, or respond to a long hold.',
  importPath: '@remix-run/ui/press',
} satisfies PageMeta

const basic = await loadExample('press/basic')
const hold = await loadExample('press/hold')
const feedback = await loadExample('press/feedback')

const anatomyCode = await highlightSource(`
  import { press } from '@remix-run/ui/press'

  <form>
    <button type="submit" mix={press()}>Save</button>
    <label mix={press()}><input type="checkbox" /> Subscribe</label>
  </form>
`)

const clickCode = await highlightSource(`
  <button
    type="button"
    aria-pressed={bold}
    mix={[
      press(),
      on('click', () => {
        bold = !bold
        handle.update()
      }),
    ]}
  >
    Bold
  </button>
`)

const compositionCode = await highlightSource(`
  <>
  <button mix={[tabs.tab({ name: 'account' }), press()]}>Account</button>
  <input type="checkbox" mix={[toggle(), press()]} />
  <div mix={[select.option({ label: 'Remix', value: 'remix' }), press()]}>Remix</div>
  <div mix={[menu.item({ name: 'rename' }), press()]}>Rename</div>
  <button mix={[dialog.trigger(), press()]}>Edit</button>
  <label mix={[form.label(field), press()]}>Name</label>
  </>
`)

const feedbackCode = await highlightSource(`
  import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'

  <button
    mix={[
      // Add press() here to also run the click on mouse-down.
      onPressStart(() => {
        pressed = true
        handle.update()
      }),
      onPressEnd(({ cancelled }) => {
        pressed = false
        handle.update()
      }),
    ]}
  >
    Save
  </button>
`)

const longPressCode = await highlightSource(`
  import { onLongPress } from '@remix-run/ui/press'

  <button mix={onLongPress(showDetails, { duration: 1000 })}>
    Hold for details
  </button>
`)

const pressType = await highlightSource(`
  interface PressInfo {
    clientX: number
    clientY: number
    pointerType: string
  }

  interface LongPressOptions {
    duration?: number
  }
`)

export default function PressPage(handle: Handle<PageProps>) {
  return () => (
    <PageLayout page={meta} pages={handle.props.pages}>
      <Example id="basic" example={basic} hero />
      <Section id="anatomy" title="Anatomy">
        <p>
          Ordinary controls activate on the native <code>click</code>, on mouse release, so a press
          can be cancelled by dragging off. Add <code>press()</code> to a host to activate it on a
          primary mouse button press instead. The press dispatches a click on the host, carrying the
          press's position and button, and cancels the click that follows the release. Checkbox and
          radio state, <code>input</code> and <code>change</code> events, label forwarding, form
          submission and reset, links, and your own <code>click</code> listeners all behave natively
          and run once.
        </p>
        <CodeBlock html={anatomyCode} />
      </Section>
      <Section id="when" title="When to use it">
        <p>
          Early activation can't be cancelled by dragging off before release, which{' '}
          <a href="https://www.w3.org/WAI/WCAG22/Understanding/pointer-cancellation.html">
            WCAG 2.5.2 Pointer Cancellation
          </a>{' '}
          (Level A) asks for. Use <code>press()</code> where acting on press is essential or an
          appropriate cancellation alternative is available. Keep destructive actions on the click.
        </p>
        <p>
          The click that <code>press()</code> dispatches is untrusted (<code>isTrusted</code> is{' '}
          <code>false</code>), so analytics that ignore untrusted clicks won't see it. The real
          click that follows the release never reaches the host or its descendants, but listeners on
          ancestors, <code>document</code>, or <code>window</code> that capture still see that
          trailing, trusted click, so a capture listener on <code>window</code> sees the activation
          twice.
        </p>
      </Section>
      <Section id="composition" title="Composing with Remix UI">
        <p>
          Put <code>press()</code> next to the primitive's mixin on the element that should activate
          on press. It works with tabs, toggle, select, menu and combobox options and items, dialog
          triggers and close buttons, popover anchors, and <code>form.label()</code> labels. Dialog
          triggers, close buttons, and popover anchors with a <code>focusOnShow()</code> target keep
          the press from taking focus back from the overlay.
        </p>
        <CodeBlock html={compositionCode} />
        <p>
          Keep the <code>click</code> listener when you add <code>press()</code> to your own
          controls.
        </p>
        <CodeBlock html={clickCode} />
        <p>
          Select and menu triggers open on mouse press by default, like native menus, without{' '}
          <code>press()</code>. Pressing, dragging at least 10px, and releasing over an option or
          item commits it in one gesture, and the popup opens directly, without a click. In an open
          list an item commits on release, and pressing one item and releasing over another commits
          the item under the release.
        </p>
      </Section>
      <Section id="input" title="Input types">
        <p>
          Touch and pen keep the native click so scrolling still works. Keyboard and assistive
          technology clicks are untouched. Secondary buttons, modifier presses and disabled hosts
          are left to the browser. Style the pressed state with <code>:active</code>, or follow it
          with the start and end mixins below to include keyboard presses.
        </p>
        <p>
          The host structurally gets <code>cursor: default</code> and <code>user-select: none</code>{' '}
          in the <code>rmx</code> layer, so double-clicking a pressed label or button doesn't select
          its text. Text-entry controls, on the host or inside it such as the input of a wrapping
          label, keep their native text cursor and selection. App styles can override it.
        </p>
        <p>
          On a <code>&lt;label&gt;</code>, wrapping or <code>for=</code>, a press does what a native
          label click does: checkboxes and radios toggle once and text inputs take focus. A plain
          label that wraps or points at a <code>press()</code> control (such as a{' '}
          <code>toggle()</code> input) activates it on press too, without any markup change.
        </p>
      </Section>
      <Section id="lifecycle" title="Pressed feedback">
        <p>
          Use <code>onPressStart(handler)</code> and <code>onPressEnd(handler)</code> to show a
          pressed state for mouse, touch, pen, Enter and Space. They work on their own. You do not
          need <code>press()</code>, and adding them does not make clicks happen earlier.
        </p>
        <Example id="feedback" example={feedback} />
        <p>
          Hold either button to see the same pressed feedback. The native button counts its click on
          release. The button with <code>press()</code> counts it on mouse-down. Dragging away
          clears the feedback on both, but the early click has already happened.
        </p>
        <CodeBlock html={feedbackCode} />
        <p>
          <code>onPressStart</code> runs before an early click, regardless of where the mixins
          appear in the array. <code>onPressEnd</code> runs on release or cancellation. Its
          <code>cancelled</code> field is true if the pointer left, scrolling cancelled the touch,
          focus was lost, Escape was pressed, the host was removed, or a long hold consumed the
          click. An early click that removes the host can therefore end feedback immediately.
        </p>
        <p>
          Both handlers receive <code>clientX</code>, <code>clientY</code> and
          <code>pointerType</code>. Keyboard presses report the center of the host. Disabled hosts,
          secondary buttons and presses with modifier keys are ignored.
        </p>
        <p>
          Removing a start mixin while the button is held leaves its end and long-press handlers
          running. Handlers and hold durations are captured at the start, so updates apply to the
          next press. If several mixins of the same kind become one during a press, the first
          captured handler remains active.
        </p>
      </Section>
      <Section id="long-press" title="Long press">
        <p>
          Add <code>onLongPress(handler, options?)</code> to run a handler after holding for
          <code>duration</code> milliseconds. The default is 500ms. No other mixin is required.
        </p>
        <CodeBlock html={longPressCode} />
        <Example id="hold" example={hold} />
        <p>
          Hold to delete directly, or click to confirm deletion in the browser's confirmation
          dialog. A completed hold consumes the click, so releasing does not also open the dialog.
          Start and end handlers can show progress while the button is held.
        </p>
        <p>
          Adding <code>onLongPress</code> keeps mouse activation on release, even if the host also
          uses <code>press()</code>. Otherwise the click would run before the hold could be
          recognized. On native buttons, links, <code>summary</code> and button-like inputs, Enter
          also waits for release. A short Enter press clicks the host and a completed hold consumes
          it. Space and assistive technology clicks keep their normal behavior.
        </p>
        <p>
          Provide a useful click action or a separate control for people who cannot hold a pointer
          or key. The Enter release click is untrusted and relies on the browser still considering
          the earlier key press a user gesture. Avoid long durations when the click needs to open a
          popup or picker.
        </p>
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="press-reference">press()</h3>
        <p>
          Takes no options. Runs existing click behavior on a primary mouse press. Does not require
          or replace your click handler.
        </p>
        <h3 id="on-press-start-reference">onPressStart(handler)</h3>
        <ApiTable id="press-start-parameters" label="Parameter">
          <ApiEntry name="handler" type="(press: PressInfo) => void" required>
            Called when a pointer or Enter/Space press starts, before any early click.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-press-end-reference">onPressEnd(handler)</h3>
        <ApiTable id="press-end-parameters" label="Parameter">
          <ApiEntry
            name="handler"
            type="(press: PressInfo & { cancelled: boolean }) => void"
            required
          >
            Called when a tracked press ends. A release over the host has
            <code>cancelled: false</code>. Cancellation or a consumed hold has
            <code>cancelled: true</code>.
          </ApiEntry>
        </ApiTable>
        <h3 id="on-long-press-reference">onLongPress(handler, options?)</h3>
        <ApiTable id="long-press-parameters" label="Parameter">
          <ApiEntry name="handler" type="(press: PressInfo) => void" required>
            Called once when the hold reaches its duration. Consumes the release click.
          </ApiEntry>
        </ApiTable>
        <ApiTable id="long-press-options" label="Option" defaults>
          <ApiEntry name="duration" type="number" defaultValue="500">
            Milliseconds to hold before the handler runs.
          </ApiEntry>
        </ApiTable>
        <h3 id="types-reference">Exported types</h3>
        <ApiTable id="press-types">
          <ApiEntry id="type-press-info" name="PressInfo" type="interface">
            <p>Pointer coordinates and input type passed to press handlers.</p>
            <CodeBlock html={pressType} />
          </ApiEntry>
          <ApiEntry id="type-long-press-options" name="LongPressOptions" type="interface">
            <p>
              Options accepted by <code>onLongPress</code>. Set <code>duration</code> in
              milliseconds.
            </p>
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
