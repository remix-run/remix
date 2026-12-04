import type { Handle } from 'remix/component'
import type { PageMeta, PageProps } from '../../data/pages.ts'
import { highlightSource, loadExample } from '../../data/examples.tsx'
import { Example } from '../example.tsx'
import { CodeBlock, PageLayout, Section } from '../page.tsx'
import { ApiEntry, ApiTable } from '../api-table.tsx'

export const meta = {
  title: 'Button',
  slug: 'button',
  category: 'patterns',
  description: 'Accessible button behavior for native buttons and other elements.',
  importPath: '@remix-run/ui/button',
} satisfies PageMeta

const basic = await loadExample('button/basic')
const nonButton = await loadExample('button/non-button')

const anatomyCode = await highlightSource(`
  import { button } from '@remix-run/ui/button'
  import { css, on } from 'remix/component'

  <button
    disabled={isDisabled}
    mix={[
      button({ focusableWhenDisabled: true }),
      on('click', handleAction),
      css({
        '&[data-disabled]': {},
        '&:focus-visible': {},
      }),
    ]}
  >
    Save changes
  </button>
`)

const nonButtonAnatomyCode = await highlightSource(`
  <div
    mix={[
      button({ disabled: isDisabled }),
      on('click', copyCommand),
      css({
        '&[data-disabled]': {},
        '&:focus-visible': {},
      }),
    ]}
  >
    <code>npm i remix</code>
    <span>Copy</span>
  </div>
`)

const submitCode = await highlightSource(`
  <button type="submit" disabled={isPending} mix={button({ focusableWhenDisabled: true })}>
    {isPending ? 'Saving…' : 'Save'}
  </button>
`)

const accessibilityCode = await highlightSource(`
  <>
    <button
      disabled
      aria-describedby="publish-reason"
      mix={button({ focusableWhenDisabled: true })}
    >
      Publish
    </button>
    <p id="publish-reason">Add a title before publishing.</p>
  </>
`)

const typeDefinitions = {
  ButtonOptions: await highlightSource(`export interface ButtonOptions {
  disabled?: boolean
  focusableWhenDisabled?: boolean
  tabIndex?: number
}`),
}

export default function ButtonPage(handle: Handle<PageProps>) {
  return () => (
    <PageLayout
      page={meta}
      pages={handle.props.pages}
      intro={
        <p>
          Use a plain native <code>&lt;button&gt;</code> by default. Reach for <code>button()</code>{' '}
          when a disabled button needs to stay focusable and hoverable (such as loading states or
          disabled actions paired with tooltips), or when a non-button element needs button
          semantics and keyboard activation. Activate the example below with <code>Tab</code> and{' '}
          <code>Enter</code> to see focus stay on the button while saving.
        </p>
      }
    >
      <Example id="basic" example={basic} hero />
      <Section id="anatomy" title="Anatomy">
        <CodeBlock html={anatomyCode} />
        <CodeBlock html={nonButtonAnatomyCode} />
      </Section>
      <Section id="submit-buttons" title="Submit buttons">
        <p>
          Unlike a plain HTML <code>&lt;button&gt;</code>, <code>button()</code> defaults{' '}
          <code>type</code> to <code>&quot;button&quot;</code> when omitted so buttons inside forms
          do not submit accidentally. Pass <code>type=&quot;submit&quot;</code> explicitly when a
          button should submit a form. When combined with <code>focusableWhenDisabled: true</code>,
          implicit form submission targeting the disabled button is also blocked.
        </p>
        <CodeBlock html={submitCode} />
      </Section>
      <Section id="focusable-when-disabled" title="Focusable when disabled">
        <p>
          A natively disabled <code>&lt;button&gt;</code> is removed from the tab order and stops
          receiving pointer events, which drops keyboard focus during loading states and prevents
          hover tooltips from opening. Passing <code>focusableWhenDisabled: true</code> removes the
          native <code>disabled</code> attribute, sets <code>aria-disabled=&quot;true&quot;</code>,
          blocks <code>click</code>, <code>pointerdown</code>, <code>mousedown</code>, and form{' '}
          <code>submit</code> events targeting the button in the capture phase (so sibling{' '}
          <code>on(&apos;click&apos;, ...)</code> listeners never run regardless of <code>mix</code>{' '}
          order), and calls <code>preventDefault()</code> on <code>Enter</code> and{' '}
          <code>Space</code> while leaving <code>keydown</code> and <code>keyup</code> intact for
          all keys.
        </p>
        <p>
          <code>data-disabled</code> is always applied while disabled so styles can target{' '}
          <code>&amp;[data-disabled]</code> consistently across native and focusable-disabled
          states.
        </p>
      </Section>
      <Section id="non-button-elements" title="Non-button elements">
        <p>
          When applied to an element other than <code>&lt;button&gt;</code>, <code>button()</code>{' '}
          adds <code>role=&quot;button&quot;</code>, manages <code>tabIndex</code>, and activates on{' '}
          <code>Enter</code> (<code>keydown</code>) and <code>Space</code> (<code>keyup</code>,
          preventing page scroll on <code>keydown</code>) by dispatching a bubbling{' '}
          <code>click</code> event that preserves modifier keys. In the example below, using a{' '}
          <code>&lt;div&gt;</code> lets users click or press <code>Enter</code> to copy the full
          command while still allowing them to drag-select part of the text, which native{' '}
          <code>&lt;button&gt;</code> elements block.
        </p>
        <Example id="non-button-example" example={nonButton} />
      </Section>
      <Section id="accessibility" title="Accessibility">
        <p>
          Keep navigation on native <code>&lt;a&gt;</code> elements rather than turning links into
          buttons. When a focusable disabled button changes label text while focused (such as a
          loading state), use <code>aria-labelledby</code> on the label element so assistive
          technology announces the updated name. When explaining why a disabled button is
          unavailable, associate the explanation with <code>aria-describedby</code>.
        </p>
        <CodeBlock html={accessibilityCode} />
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="button-reference">button(options?)</h3>
        <p>
          Adds button semantics, <code>data-disabled</code>, disabled interaction blocking, and
          keyboard activation for non-button elements. Disabled state can be set via{' '}
          <code>options.disabled</code>, the element&apos;s <code>disabled</code> prop, or{' '}
          <code>aria-disabled</code>.
        </p>
        <ApiTable id="button-options" label="Option" defaults>
          <ApiEntry name="disabled" type="boolean">
            Disables the button and blocks user interaction. Also respects the element&apos;s{' '}
            <code>disabled</code> and <code>aria-disabled</code> props.
          </ApiEntry>
          <ApiEntry name="focusableWhenDisabled" type="boolean" defaultValue="false">
            Keeps the button focusable and hoverable when disabled by using{' '}
            <code>aria-disabled=&quot;true&quot;</code> instead of the native <code>disabled</code>{' '}
            attribute. Defaults to <code>true</code> when a native <code>&lt;button&gt;</code> sets{' '}
            <code>aria-disabled=&quot;true&quot;</code> directly without <code>disabled</code>.
          </ApiEntry>
          <ApiEntry name="tabIndex" type="number">
            Overrides the resolved <code>tabIndex</code> when the button is focusable. Non-button
            elements default to <code>0</code> when enabled or focusable while disabled.
          </ApiEntry>
        </ApiTable>
        <ApiTable id="button-attributes" label="Attribute" typeLabel="Value">
          <ApiEntry name="type" type="button">
            Defaulted on <code>&lt;button&gt;</code> elements when <code>type</code> is omitted.
          </ApiEntry>
          <ApiEntry name="role" type="button">
            Applied to non-button elements when <code>role</code> is not provided.
          </ApiEntry>
          <ApiEntry name="disabled" type="true | absent">
            Applied to <code>&lt;button&gt;</code> elements when disabled and{' '}
            <code>focusableWhenDisabled</code> is false. Stripped when{' '}
            <code>focusableWhenDisabled</code> is true.
          </ApiEntry>
          <ApiEntry name="aria-disabled" type="true | absent">
            Applied when disabled on non-button elements, or on <code>&lt;button&gt;</code> elements
            with <code>focusableWhenDisabled: true</code>.
          </ApiEntry>
          <ApiEntry name="data-disabled" type="present | absent">
            Present whenever the button is disabled, regardless of element type or{' '}
            <code>focusableWhenDisabled</code>.
          </ApiEntry>
        </ApiTable>
        <h3 id="types-reference">Exported types</h3>
        <ApiTable id="types-types">
          <ApiEntry id="type-ButtonOptions" name="ButtonOptions" type="interface">
            <p>Options accepted by button().</p>
            <CodeBlock html={typeDefinitions.ButtonOptions} />
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
