import type { Handle } from 'remix/component'
import type { PageMeta, PageProps } from '../../data/pages.ts'
import { highlightSource, loadExample } from '../../data/examples.tsx'
import { Example } from '../example.tsx'
import { CodeBlock, PageLayout, Section } from '../page.tsx'
import { ApiEntry, ApiTable } from '../api-table.tsx'

export const meta = {
  title: 'Autocomplete',
  slug: 'autocomplete',
  category: 'patterns',
  description: 'Free-text input with popup suggestions and consumer-owned filtering.',
  importPath: '@remix-run/ui/autocomplete',
} satisfies PageMeta

const basic = await loadExample('autocomplete/basic')
const groupedExample = await loadExample('autocomplete/grouped')
const autoHighlightExample = await loadExample('autocomplete/auto-highlight')
const asyncExample = await loadExample('autocomplete/async')
const inlineExample = await loadExample('autocomplete/inline')
const highlightPreviewExample = await loadExample('autocomplete/highlight-preview')

const anatomyCode = await highlightSource(`
  import * as autocomplete from '@remix-run/ui/autocomplete'
  import { css } from 'remix/component'

  <autocomplete.Context
    announcement={announcement}
    onQueryChange={(nextQuery) => {
      query = nextQuery
      void handle.update()
    }}
  >
    <label>
      Autocomplete label
      <input
        name="field-name"
        mix={[
          autocomplete.input(),
          autocomplete.onAutocompleteValueChange((event) => {
            saveValue(event.value, event.reason)
          }),
          css({
            '&:focus-visible': {},
            '&:disabled': {},
            '&[aria-expanded="true"]': {},
            '&[aria-expanded="false"]': {},
            '&[data-popover-side="bottom"]': {},
            '&[data-popover-side="top"]': {},
          }),
        ]}
      />
    </label>
    <button aria-label="Clear" mix={autocomplete.clear()}>
      ×
    </button>
    <autocomplete.Portal>
      <autocomplete.PopoverContext>
        <div
          mix={[
            autocomplete.popover(),
            css({
              '&[data-open]': {},
              '&[data-state="open"]': {},
              '&[data-state="closed"]': {},
            }),
          ]}
        >
          <div
            aria-label="Suggestions"
            mix={[
              autocomplete.list(),
              css({
                '&[data-empty]': {},
              }),
            ]}
          >
            <div
              mix={[
                autocomplete.option({ value: 'Suggestion text' }),
                css({
                  '&[data-highlighted="true"]': {},
                  '&[data-highlighted="false"]': {},
                  '&[aria-disabled="true"]': {},
                  '&[aria-disabled="false"]': {},
                }),
              ]}
            >
              Suggestion text
            </div>
          </div>
        </div>
      </autocomplete.PopoverContext>
    </autocomplete.Portal>
  </autocomplete.Context>
`)

const eventsCode = await highlightSource(`
  <input
    mix={[
      autocomplete.input(),
      autocomplete.onAutocompleteValueChange((event) => {
        console.log(event.value, event.reason)
      }),
      autocomplete.onAutocompleteQueryChange(async (event) => {
        let results = await search(event.query, event.signal)
      }),
    ]}
  />
`)

const controlledCode = await highlightSource(`
  <autocomplete.Context
    value={header}
    onValueChange={(nextValue) => {
      header = nextValue
      void handle.update()
    }}
    open={open}
    onOpenChange={(nextOpen) => {
      open = nextOpen
      void handle.update()
    }}
  >
    ...
  </autocomplete.Context>
`)

const typeDefinitions = {
  AutocompleteContextProps: await highlightSource(
    `export interface AutocompleteContextProps {
  announcement?: string
  autoHighlight?: AutocompleteAutoHighlight
  children?: RemixNode
  defaultOpen?: boolean
  defaultValue?: string
  disabled?: boolean
  inlinePreview?: boolean
  loopHighlight?: boolean
  onHighlightChange?: (value: string | null, reason: AutocompleteHighlightChangeReason) => void
  onOpenChange?: (open: boolean, reason: AutocompleteOpenChangeReason) => void
  onQueryChange?: (query: string, signal: AbortSignal) => void | Promise<void>
  onValueChange?: (value: string, reason: AutocompleteValueChangeReason) => void
  open?: boolean
  openOnInputClick?: boolean
  ref?: (handle: AutocompleteHandle) => void
  value?: string
}`,
  ),
  AutocompleteOptionOptions: await highlightSource(
    `export interface AutocompleteOptionOptions {
  disabled?: boolean
  value: string
}`,
  ),
  AutocompleteAutoHighlight: await highlightSource(
    `export type AutocompleteAutoHighlight = boolean | 'always'`,
  ),
  AutocompleteOpenStrategy: await highlightSource(
    `export type AutocompleteOpenStrategy = 'none' | 'first' | 'last'`,
  ),
  AutocompleteValueChangeReason: await highlightSource(
    `export type AutocompleteValueChangeReason = 'input' | 'option-select' | 'clear'`,
  ),
  AutocompleteHighlightChangeReason: await highlightSource(
    `export type AutocompleteHighlightChangeReason = 'keyboard' | 'pointer' | 'auto' | 'none'`,
  ),
  AutocompletePopoverOptions: await highlightSource(
    `export type AutocompletePopoverOptions = AnchorOptions`,
  ),
  AutocompleteOpenChangeReason: await highlightSource(
    `export type AutocompleteOpenChangeReason =
  | 'input'
  | 'input-click'
  | 'arrow-key'
  | 'enter-key'
  | 'escape-key'
  | 'option-select'
  | 'outside-click'
  | 'focus-out'
  | 'clear'
  | 'empty'
  | 'disabled'
  | 'programmatic'`,
  ),
  AutocompleteHandle: await highlightSource(
    `export interface AutocompleteHandle {
  readonly highlightedOptionId: string | null
  readonly isOpen: boolean
  readonly listId: string
  readonly value: string
  close: () => void
  open: (strategy?: AutocompleteOpenStrategy) => Promise<void>
}`,
  ),
}

export default function AutocompletePage(handle: Handle<PageProps>) {
  return () => (
    <PageLayout
      page={meta}
      pages={handle.props.pages}
      intro={
        <p>
          Autocomplete pairs a free-text input with a popup list of suggestions. The input owns a
          single text value and never discards unmatched text on blur or Escape. Filtering is
          consumer-owned, so local lists and server-backed search use the same composition. Use{' '}
          <a href="/patterns/combobox">Combobox</a> instead when the user must commit one discrete
          option value.
        </p>
      }
    >
      <Example id="basic" example={basic} hero />
      <Section id="anatomy" title="Anatomy">
        <CodeBlock html={anatomyCode} />
      </Section>
      <Section id="async-search" title="Async search">
        <p>
          Because filtering is owned by your component, server-backed search uses the same{' '}
          <code>onQueryChange</code> prop as local filtering, including highlighting matched text in
          rendered options. Its second argument is an <code>AbortSignal</code> that aborts
          automatically when the query changes, when an option is selected, or when the component
          unmounts.
        </p>
        <p>
          Pass <code>announcement</code> on <code>autocomplete.Context</code> to announce loading,
          result counts, empty results, or errors politely through an always-mounted visually hidden
          live region, keeping visual indicators like an inline spinner separate from screen-reader
          announcements.
        </p>
        <Example id="async-example" example={asyncExample} />
      </Section>
      <Section id="grouped" title="Grouped options">
        <p>
          Wrap related options in an element with <code>role="group"</code> and associate it with a
          visible heading using <code>aria-labelledby</code>. Arrow keys move across group
          boundaries without focusing headings. Because filtering is owned by your component, empty
          groups can simply be omitted from the rendered list.
        </p>
        <Example id="grouped-example" example={groupedExample} />
      </Section>
      <Section id="auto-highlight" title="Auto-highlight">
        <p>
          Pass <code>autoHighlight</code> to highlight the first enabled match automatically as the
          user types, so pressing Enter accepts the top suggestion right away. Pass{' '}
          <code>autoHighlight="always"</code> to also highlight the first option whenever the popup
          opens without typing.
        </p>
        <Example id="auto-highlight-example" example={autoHighlightExample} />
      </Section>
      <Section id="inline-preview" title="Inline preview">
        <p>
          Pass <code>inlinePreview</code> to preview the keyboard-highlighted suggestion directly in
          the input as the user arrows through the list. Previewing does not fire{' '}
          <code>onValueChange</code> or <code>onQueryChange</code>, so your filtered list stays
          intact. Pressing Escape, blurring, or arrowing back to the input restores the user’s typed
          text.
        </p>
        <Example id="inline-example" example={inlineExample} />
      </Section>
      <Section id="state-and-forms" title="Controlled state and forms">
        <p>
          Both <code>value</code> and <code>open</code> support controlled and uncontrolled usage.
          Pass <code>name</code> directly on the host <code>&lt;input&gt;</code> to submit the input
          text natively with a form. No hidden input is required.
        </p>
        <CodeBlock html={controlledCode} />
      </Section>
      <Section id="events" title="Change events">
        <p>
          <code>onAutocompleteValueChange()</code> listens for bubbling{' '}
          <code>AutocompleteValueChangeEvent</code> events with <code>value</code> and{' '}
          <code>reason</code> (<code>'input'</code>, <code>'option-select'</code>, or{' '}
          <code>'clear'</code>). <code>onAutocompleteQueryChange()</code> listens for bubbling{' '}
          <code>AutocompleteQueryChangeEvent</code> events with <code>query</code> and{' '}
          <code>signal</code> (aborted on the next query change, option selection, or unmount).
        </p>
        <CodeBlock html={eventsCode} />
      </Section>
      <Section id="highlight-changes" title="Highlight changes">
        <p>
          Pass <code>onHighlightChange</code> to observe the currently highlighted suggestion and
          its reason (<code>'keyboard'</code>, <code>'pointer'</code>, <code>'auto'</code>, or{' '}
          <code>'none'</code>). Combine it with <code>inlinePreview</code> to keep a live visual
          preview in sync with the inline text preview.
        </p>
        <Example id="highlight-preview-example" example={highlightPreviewExample} />
      </Section>
      <Section id="accessibility" title="Accessibility">
        <ul>
          <li>
            Focus stays on the text input during arrow navigation, pointer selection, and{' '}
            <code>clear()</code> clicks.
          </li>
          <li>
            <code>ArrowDown</code> and <code>ArrowUp</code> loop through the input (clearing{' '}
            <code>aria-activedescendant</code>) so keyboard users can return to their free-form text
            without closing the popup.
          </li>
          <li>
            <code>Enter</code> selects the highlighted option and prevents form submission. When no
            option is highlighted, <code>Enter</code> closes the popup without preventing default so
            forms submit normally.
          </li>
          <li>
            <code>Escape</code> closes an open popup and restores any inline preview without
            clearing typed text. When closed, <code>Escape</code> is left alone.
          </li>
          <li>Keyboard navigation and dismissal are ignored during IME composition.</li>
          <li>
            Pass <code>announcement</code> on <code>autocomplete.Context</code> to announce loading,
            result counts, empty results, or errors politely through an always-mounted visually
            hidden live region. Derive it from your current state so screen readers announce
            whenever the message changes.
          </li>
          <li>
            If your suggestion list is static and does not filter as the user types, set{' '}
            <code>aria-autocomplete="none"</code> (or <code>"inline"</code> with{' '}
            <code>inlinePreview</code>) on the <code>&lt;input&gt;</code>.
          </li>
        </ul>
      </Section>
      <Section id="api-reference" title="API reference">
        <h3 id="context-reference">Context</h3>
        <ApiTable id="context-options" label="Option" defaults>
          <ApiEntry name="value" type="string">
            Controlled input value.
          </ApiEntry>
          <ApiEntry name="defaultValue" type="string" defaultValue="''">
            Initial uncontrolled input value.
          </ApiEntry>
          <ApiEntry
            name="onValueChange"
            type="(value: string, reason: AutocompleteValueChangeReason) => void"
          >
            Called when the input value changes from typing, option selection, or clearing.
          </ApiEntry>
          <ApiEntry
            name="onQueryChange"
            type="(query: string, signal: AbortSignal) => void | Promise<void>"
          >
            Called when the query changes from typing, clearing, or form reset. Does not fire when
            an option is selected. The <code>signal</code> aborts automatically on the next query
            change, option selection, or unmount.
          </ApiEntry>
          <ApiEntry name="open" type="boolean">
            Controlled popup open state.
          </ApiEntry>
          <ApiEntry name="defaultOpen" type="boolean" defaultValue="false">
            Initial uncontrolled popup open state.
          </ApiEntry>
          <ApiEntry
            name="onOpenChange"
            type="(open: boolean, reason: AutocompleteOpenChangeReason) => void"
          >
            Called when the popup opens or closes.
          </ApiEntry>
          <ApiEntry
            name="onHighlightChange"
            type="(value: string | null, reason: AutocompleteHighlightChangeReason) => void"
          >
            Called when the highlighted option changes.
          </ApiEntry>
          <ApiEntry name="inlinePreview" type="boolean" defaultValue="false">
            Previews the keyboard-highlighted option in the input and sets{' '}
            <code>aria-autocomplete="both"</code>.
          </ApiEntry>
          <ApiEntry name="autoHighlight" type="AutocompleteAutoHighlight" defaultValue="false">
            Highlights the first enabled option when typing (<code>true</code>) or whenever the
            popup is open (<code>'always'</code>).
          </ApiEntry>
          <ApiEntry name="loopHighlight" type="boolean" defaultValue="true">
            Loops keyboard navigation through the input at the start and end of the list. Set to{' '}
            <code>false</code> to stop at the first and last enabled options.
          </ApiEntry>
          <ApiEntry name="openOnInputClick" type="boolean" defaultValue="false">
            Opens the popup when clicking the input.
          </ApiEntry>
          <ApiEntry name="disabled" type="boolean" defaultValue="false">
            Disables the input and clear controls.
          </ApiEntry>
          <ApiEntry name="announcement" type="string">
            Polite screen-reader status message rendered in an always-mounted visually hidden live
            region. Derive it from your current state so screen readers announce whenever the text
            changes.
          </ApiEntry>
          <ApiEntry name="ref" type="(handle: AutocompleteHandle) => void">
            Receives a live imperative handle once after mounting.
          </ApiEntry>
          <ApiEntry name="children" type="RemixNode">
            Input, optional clear control, popup surface, list, and options.
          </ApiEntry>
        </ApiTable>
        <h3 id="input-reference">input()</h3>
        <ApiTable id="input-attributes" label="Attribute" typeLabel="Value">
          <ApiEntry name="role" type="combobox">
            Editable suggestion input semantics.
          </ApiEntry>
          <ApiEntry name="aria-autocomplete" type="list | both">
            Defaults to <code>'both'</code> when <code>inlinePreview</code> is enabled, otherwise{' '}
            <code>'list'</code>. Host <code>aria-autocomplete</code> can override it.
          </ApiEntry>
          <ApiEntry name="aria-haspopup" type="listbox">
            Popup listbox semantics.
          </ApiEntry>
          <ApiEntry name="aria-expanded" type="true | false">
            Logical open state.
          </ApiEntry>
          <ApiEntry name="aria-controls" type="string">
            Generated list ID.
          </ApiEntry>
          <ApiEntry name="aria-activedescendant" type="string | absent">
            Highlighted option ID.
          </ApiEntry>
          <ApiEntry name="data-popover-side" type="top | bottom | left | right | absent">
            Side where the open popover is currently placed, updated if the popover flips.
          </ApiEntry>
          <ApiEntry name="autocomplete" type="off">
            Default. Host <code>autocomplete</code> can override it.
          </ApiEntry>
          <ApiEntry name="type" type="text">
            Default. Host <code>type</code> can override it.
          </ApiEntry>
          <ApiEntry name="disabled" type="true | absent">
            Provider or host disabled state.
          </ApiEntry>
        </ApiTable>
        <h3 id="portal-reference">Portal</h3>
        <p>
          Use <code>autocomplete.Portal</code> to render outside clipping ancestors. Keep{' '}
          <code>autocomplete.PopoverContext</code> inside it. Omit the Portal for inline rendering.
        </p>
        <ApiTable id="portal-options" label="Prop" defaults>
          <ApiEntry name="children" type="RemixNode">
            The surface context and its content.
          </ApiEntry>
          <ApiEntry name="container" type="HTMLElement | null" defaultValue="document.body">
            Destination in the same document. Changing it remounts the content and resets its local
            state.
          </ApiEntry>
        </ApiTable>
        <h3 id="popover-context-reference">PopoverContext</h3>
        <p>
          Wrap the element with <code>autocomplete.popover()</code> in{' '}
          <code>autocomplete.PopoverContext</code> within the same <code>autocomplete.Context</code>
          . Keep it inside <a href="#portal-reference">autocomplete.Portal</a> when portaled.
        </p>
        <h3 id="popover-reference">popover(options?)</h3>
        <p>
          Synchronizes the popup minimum width and <code>--anchor-width</code> CSS variable to the
          input, anchors it with optional <a href="/patterns/anchor">AnchorOptions</a> (defaulting
          to <code>placement: 'bottom-start'</code> and <code>preferStablePlacement: true</code>),
          and keeps clicks on the input and <code>clear()</code> inside the active session.
        </p>
        <h3 id="list-reference">list()</h3>
        <ApiTable id="list-attributes" label="Attribute" typeLabel="Value">
          <ApiEntry name="role" type="listbox">
            Popup list semantics.
          </ApiEntry>
          <ApiEntry name="id" type="string">
            Generated list ID matching <code>aria-controls</code>.
          </ApiEntry>
          <ApiEntry name="data-empty" type="'' | absent">
            Present when zero options are rendered.
          </ApiEntry>
        </ApiTable>
        <h3 id="option-reference">option()</h3>
        <ApiTable id="option-options" label="Option" defaults>
          <ApiEntry name="value" type="string" required>
            String inserted into the input when selected.
          </ApiEntry>
          <ApiEntry name="disabled" type="boolean" defaultValue="false">
            Skips the option during keyboard navigation and pointer selection.
          </ApiEntry>
        </ApiTable>
        <h3 id="clear-reference">clear()</h3>
        <p>
          Clears the input value with reason <code>'clear'</code>, closes the popup, and keeps focus
          on the input. Automatically sets <code>hidden</code> when the value is empty.
        </p>
        <h3 id="value-change-reference">onAutocompleteValueChange()</h3>
        <ApiTable id="value-change-event-fields" label="Field">
          <ApiEntry name="value" type="string">
            The updated input value.
          </ApiEntry>
          <ApiEntry name="reason" type="AutocompleteValueChangeReason">
            Why the value changed: <code>'input'</code>, <code>'option-select'</code>, or{' '}
            <code>'clear'</code>.
          </ApiEntry>
        </ApiTable>
        <h3 id="query-change-reference">onAutocompleteQueryChange()</h3>
        <ApiTable id="query-change-event-fields" label="Field">
          <ApiEntry name="query" type="string">
            The updated filter query.
          </ApiEntry>
          <ApiEntry name="signal" type="AbortSignal">
            Query abort signal, canceled on the next query change, option selection, or unmount.
          </ApiEntry>
        </ApiTable>
        <h3 id="types-reference">Types</h3>
        <ApiTable id="exported-types" label="Export">
          <ApiEntry id="type-AutocompleteContextProps" name="AutocompleteContextProps" type="type">
            <CodeBlock html={typeDefinitions.AutocompleteContextProps} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompleteOptionOptions"
            name="AutocompleteOptionOptions"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompleteOptionOptions} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompleteAutoHighlight"
            name="AutocompleteAutoHighlight"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompleteAutoHighlight} />
          </ApiEntry>
          <ApiEntry id="type-AutocompleteOpenStrategy" name="AutocompleteOpenStrategy" type="type">
            <CodeBlock html={typeDefinitions.AutocompleteOpenStrategy} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompleteValueChangeReason"
            name="AutocompleteValueChangeReason"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompleteValueChangeReason} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompleteHighlightChangeReason"
            name="AutocompleteHighlightChangeReason"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompleteHighlightChangeReason} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompletePopoverOptions"
            name="AutocompletePopoverOptions"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompletePopoverOptions} />
          </ApiEntry>
          <ApiEntry
            id="type-AutocompleteOpenChangeReason"
            name="AutocompleteOpenChangeReason"
            type="type"
          >
            <CodeBlock html={typeDefinitions.AutocompleteOpenChangeReason} />
          </ApiEntry>
          <ApiEntry id="type-AutocompleteHandle" name="AutocompleteHandle" type="type">
            <CodeBlock html={typeDefinitions.AutocompleteHandle} />
          </ApiEntry>
        </ApiTable>
      </Section>
    </PageLayout>
  )
}
