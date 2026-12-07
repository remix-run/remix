import type { Handle } from 'remix/component'
import type { PageMeta, PageProps } from '../../data/pages.ts'
import { highlightSource, loadExample } from '../../data/examples.tsx'
import { Example } from '../example.tsx'
import { ApiEntry, ApiTable } from '../api-table.tsx'
import { CodeBlock, PageLayout, Section } from '../page.tsx'

export const meta = {
  title: 'Fast click',
  slug: 'fast-click',
  category: 'utils',
  description: 'Run existing click behavior on mouse-down instead of release.',
  importPath: '@remix-run/ui/fast-click',
} satisfies PageMeta

const basic = await loadExample('fast-click/basic')

const anatomyCode = await highlightSource(`
  import { fastClick } from '@remix-run/ui/fast-click'

  <button mix={fastClick()}>Save</button>
`)

const compositionCode = await highlightSource(`
  <>
  <button mix={[tabs.tab({ name: 'account' }), fastClick()]}>Account</button>
  <button mix={[dialog.trigger(), fastClick()]}>Edit</button>
  </>
`)

const clickCode = await highlightSource(`
  <button
    type="button"
    aria-pressed={bold}
    mix={[
      fastClick(),
      on('click', () => {
        bold = !bold
        handle.update()
      }),
    ]}
  >
    Bold
  </button>
`)

export default function FastClickPage(handle: Handle<PageProps>) {
  return () => (
    <PageLayout page={meta} pages={handle.props.pages}>
      <Example id="basic" example={basic} hero />
      <Section id="anatomy" title="Anatomy">
        <p>
          Add <code>fastClick()</code> to run an element's existing click behavior on primary
          mouse-down instead of release. It dispatches a click with the pointer's position and
          button, then suppresses the browser's click on release. Checkbox and radio state, label
          forwarding, form submission and reset, links, and your own click listeners run once.
        </p>
        <CodeBlock html={anatomyCode} />
      </Section>
      <Section id="when" title="Click behavior">
        <p>
          Only primary mouse clicks happen early. Other input methods and clicks with modifier keys
          keep their usual behavior. Disabled controls stay disabled.
        </p>
        <p>
          Labels work too. Add <code>fastClick()</code> to either the label or the control it
          labels. Pressing the label then activates the control on mouse-down.
        </p>
        <p>
          The action runs on mouse-down, so dragging away before release cannot cancel it. See{' '}
          <a href="https://www.w3.org/WAI/WCAG22/Understanding/pointer-cancellation.html">
            WCAG 2.5.2 Pointer Cancellation
          </a>{' '}
          for accessibility guidance on actions that run before release.
        </p>
        <p>
          The early click is untrusted (<code>isTrusted</code> is <code>false</code>). The trailing
          browser click is suppressed at the host, so listeners on it and its descendants do not see
          a second click. Ancestor capture listeners can still see both events.
        </p>
      </Section>
      <Section id="composition" title="Composing with other patterns">
        <p>
          Put <code>fastClick()</code> next to the mixin that supplies the click behavior. The other
          mixin continues to handle the control's behavior, including focus.
        </p>
        <CodeBlock html={compositionCode} />
        <p>Keep your click listener when adding fast click to a custom control.</p>
        <CodeBlock html={clickCode} />
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="fast-click-reference">fastClick()</h3>
        <ApiTable id="fast-click-exports" label="Export">
          <ApiEntry name="fastClick" type="() => MixinDescriptor">
            Takes no options. Runs existing click behavior on primary mouse-down. Does not require
            or replace your click handler. Suppression of the duplicate release click continues if
            the mixin is moved or removed after the early click.
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
