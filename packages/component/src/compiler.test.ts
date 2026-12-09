import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { parseSync } from 'oxc-parser'

import { compileRemixBlocks, type CompileOptions } from './compiler.ts'
import { createElement } from './runtime/create-element.ts'
import { renderToString } from './server/stream.ts'
import * as ssrRuntime from './ssr-runtime.ts'
import { processStyleClass } from './style/css-mixin.ts'

function compileValid(source: string, options: CompileOptions = {}) {
  let result = compileRemixBlocks(source, options)
  assert.equal(result.changed, true)
  let reparsed = parseSync(options.filename ?? 'mod.tsx', result.code, {
    lang: 'tsx',
    sourceType: 'module',
  })
  assert.equal(reparsed.errors.length, 0)
  return result.code
}

describe('compileRemixBlocks', () => {
  it('compiles a stateful Remix component into a template block without VDOM', () => {
    let code = compileValid(
      `
      import { on } from '@remix-run/component'
      import type { Handle } from '@remix-run/component'
      function Counter(handle: Handle<{ label: string }>) {
        let count = 0
        return () => (
          <button type="button" class="counter-btn" mix={on('click', () => { count++; handle.update() })}>
            {handle.props.label}: {count}
          </button>
        )
      }
      `,
      { filename: 'counter.tsx' },
    )
    assert.ok(code.includes('_def("<button type=\\"button\\" class=\\"counter-btn\\"> </button>"'))
    assert.ok(code.includes('_compiled('))
    assert.ok(code.includes('_block(_s,'))
    assert.ok(code.includes('_on('))
  })

  it('splits static and dynamic inline style properties into template HTML and _sp', () => {
    let code = compileValid(
      `
      import type { Handle } from '@remix-run/component'
      function Box(handle: Handle<{ active: boolean }>) {
        return () => (
          <div style={{ padding: 12, borderRadius: '6px', backgroundColor: handle.props.active ? 'blue' : 'gray' }}>
            Hi
          </div>
        )
      }
      `,
      { filename: 'box.tsx' },
    )
    assert.ok(code.includes('style=\\"padding:12px;border-radius:6px\\"'))
    assert.ok(code.includes('_sp('))
    assert.ok(code.includes('"backgroundColor"'))
  })

  it('pre-hashes static css() mixins at compile time matching processStyleClass()', () => {
    let expected = processStyleClass(
      { padding: '8px 12px', '&:hover': { color: 'red' } },
      new Map(),
    )
    let code = compileValid(
      `
      import { css } from '@remix-run/component'
      function Pill() {
        return () => <span class="pill" mix={css({ padding: '8px 12px', '&:hover': { color: 'red' } })}>Tag</span>
      }
      `,
      { filename: 'pill.tsx' },
    )
    assert.ok(code.includes(expected.selector))
    assert.ok(code.includes('_cssStatic('))
    assert.ok(code.includes(`class=\\"pill ${expected.selector}\\"`))
    assert.ok(!code.includes('_cssDyn('))
  })

  it('compiles keyed .map() lists for host elements and components', () => {
    let code = compileValid(
      `
      import type { Handle } from '@remix-run/component'
      function Item(handle: Handle<{ label: string }>) { return () => <li>{handle.props.label}</li> }
      function Lists(handle: Handle<{ rows: Array<{ id: number; label: string }> }>) {
        return () => (
          <div>
            <table><tbody>{handle.props.rows.map((row) => <tr key={row.id}><td>{row.label}</td></tr>)}</tbody></table>
            <ul>{handle.props.rows.map((row) => <Item key={row.id} label={row.label} />)}</ul>
          </div>
        )
      }
      `,
      { filename: 'lists.tsx' },
    )
    assert.ok(code.includes('_kl('))
    assert.ok(code.includes('_each('))
    assert.ok(code.includes('_kc('))
    assert.ok(code.includes('_eachComp('))
  })

  it('falls back cleanly to _dyn for unsupported host patterns like spreads and custom mixins', () => {
    let code = compileValid(
      `
      import { createMixin } from '@remix-run/component'
      import type { Handle } from '@remix-run/component'
      const custom = createMixin(() => {})
      function Fallback(handle: Handle<{ attrs: Record<string, string> }>) {
        return () => (
          <div>
            <span {...handle.props.attrs}>spread</span>
            <p mix={custom()}>custom</p>
          </div>
        )
      }
      `,
      { filename: 'fallback.tsx' },
    )
    assert.ok(code.includes('_dyn('))
    assert.ok(code.includes('<span {...handle.props.attrs}>spread</span>'))
    assert.ok(code.includes('<p mix={custom()}>custom</p>'))
  })

  it('does not transform createMixin setup functions (zero-param or parameterized)', () => {
    let source = `
      import { createMixin } from '@remix-run/component'
      const tag = createMixin<HTMLElement, [label: string]>((handle) => (label) => <handle.element aria-label={label} />)
      const staticMixin = createMixin((handle) => () => <handle.element title="enabled" />)
      function reusableSetup(handle) { return () => <handle.element title="reused" /> }
      const reusedMixin = createMixin(reusableSetup)
    `
    let result = compileRemixBlocks(source, { filename: 'mixin.tsx' })
    assert.equal(result.changed, false)
    assert.equal(result.code, source)
  })

  it('wires sibling anchors without synthetic comment nodes and passes component type at _eachComp patch time', () => {
    let code = compileValid(
      `
      import type { Handle } from '@remix-run/component'
      function Column(handle: Handle<{ cards: Array<{ id: string }>; adding: boolean }>) {
        function LocalCard(h: Handle<{ id: string }>) { return () => <span>{h.props.id}</span> }
        return () => (
          <div>
            {handle.props.cards.map((card) => <LocalCard key={card.id} id={card.id} />)}
            {handle.props.adding ? <p>Form</p> : <button>Add</button>}
          </div>
        )
      }
      `,
      { filename: 'column.tsx' },
    )
    assert.ok(!code.includes('<!>'))
    assert.ok(code.includes('.anchorFn = () =>'))
    assert.ok(code.includes('_eachComp(_st.l0, LocalCard,'))
    assert.ok(!code.includes('new KeyedCompList(n0, null, false, _env, LocalCard)'))
  })

  it('propagates dynamic SVG namespace and routes non-reflected / namespaced props through _ap', () => {
    let code = compileValid(
      `
      import type { Handle, RemixNode } from '@remix-run/component'
      function SvgGroup(handle: Handle<{ title: string; children?: RemixNode }>) {
        return () => (
          <g xlinkTitle={handle.props.title}>
            <input type="checkbox" indeterminate />
            <button disabled={false}>Go</button>
          </g>
        )
      }
      `,
      { filename: 'svg-group.tsx' },
    )
    assert.ok(code.includes(', 5)')) // clean (1) | dynamicSvgRoot (4)
    assert.ok(code.includes('_ap('))
    assert.ok(code.includes('"xlinkTitle"'))
    assert.ok(code.includes('"indeterminate"'))
    assert.ok(code.includes('"disabled"'))
  })

  it('advances hydration cursor past leading static elements and claims trailing static elements from tail', () => {
    let code = compileValid(
      `
      import type { Handle } from '@remix-run/component'
      function Child() { return () => <output>val</output> }
      function Layout(handle: Handle<{ label: string }>) {
        return () => <section><p>{handle.props.label}</p><Child /><button>Action</button></section>
      }
      `,
      { filename: 'layout.tsx' },
    )
    assert.ok(code.includes('.nextSibling'))
    assert.ok(code.includes('_claimTail('))
  })

  it('routes createRoot to standalone _createRoot when a module compiles without VDOM fallbacks', () => {
    let code = compileValid(
      `
      import { createRoot } from '@remix-run/component'
      function App() { return () => <div>Hello</div> }
      createRoot(document.body).render(<App />)
      `,
      { filename: 'app.tsx' },
    )
    assert.ok(code.includes('_createRoot as createRoot'))
    assert.ok(!code.includes("from '@remix-run/component'"))
  })

  it('compiles components for SSR (target: "server") with pre-escaped static HTML, loop lowering, and stripped client mixins', () => {
    let code = compileValid(
      `
      import { css, on, ref } from '@remix-run/component'
      import type { Handle } from '@remix-run/component'
      function Table(handle: Handle<{ rows: Array<{ id: number; label: string; active: boolean }> }>) {
        return () => (
          <table className="data-table" mix={[css({ width: '100%', borderCollapse: 'collapse' }), ref(() => {})]}>
            <tbody>
              {handle.props.rows.map((row) => (
                <tr key={row.id} className={row.active ? 'active' : undefined}>
                  <td style={{ padding: 12, color: row.active ? 'blue' : 'gray' }}>
                    <a href={row.label} mix={on('click', () => {})}>{row.label}</a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )
      }
      `,
      { filename: 'table.tsx', target: 'server' },
    )
    assert.ok(code.includes('@remix-run/component/ssr-runtime'))
    assert.ok(code.includes('_ssrCompiled('))
    assert.ok(code.includes('_ssrCssStatic('))
    assert.ok(code.includes('_ssrStyleMix('))
    assert.ok(code.includes('_ssrNode('))
    assert.ok(code.includes('for (let _i0 = 0'))
    assert.ok(!code.includes('on(') || code.indexOf('on(') > code.indexOf('return _ssrCompiled'))
  })

  it('renders byte-for-byte identical HTML between compiled SSR and standard SSR', async () => {
    let rows = [
      { id: 1, label: 'Alpha & <Beta>', url: '/items/1', active: true },
      { id: 2, label: 'Unsafe "Quote"', url: 'javascript:alert(1)', active: false },
    ]
    let staticStyle = processStyleClass(
      { padding: '8px 12px', '&:hover': { color: 'red' } },
      new Map(),
    )

    function UncompiledTable(handle: { props: { rows: typeof rows } }) {
      return () =>
        createElement(
          'div',
          { className: `wrap ${staticStyle.selector}` },
          createElement(
            'table',
            undefined,
            createElement(
              'tbody',
              undefined,
              handle.props.rows.map((row) =>
                createElement(
                  'tr',
                  { key: row.id, className: row.active ? 'active' : undefined },
                  createElement(
                    'td',
                    { style: { padding: 12, color: row.active ? 'blue' : 'gray' } },
                    row.id,
                  ),
                  createElement('td', undefined, createElement('a', { href: row.url }, row.label)),
                  createElement(
                    'td',
                    undefined,
                    createElement('input', { type: 'checkbox', disabled: !row.active }),
                  ),
                ),
              ),
            ),
          ),
        )
    }

    function CompiledTable(handle: { props: { rows: typeof rows } }) {
      return ssrRuntime._ssrCompiled((_c, _o) => {
        ssrRuntime._ssrCssStatic(_c, staticStyle.selector, staticStyle.css)
        _o.html += `<div class="wrap ${staticStyle.selector}"><table><tbody>`
        for (let i = 0; i < handle.props.rows.length; i++) {
          let row = handle.props.rows[i]
          _o.html +=
            '<tr' +
            ssrRuntime._ssrClass('', row.active ? 'active' : undefined) +
            '><td' +
            ssrRuntime._ssrStyleMix(
              'padding: 12px;',
              'color',
              'color',
              row.active ? 'blue' : 'gray',
            ) +
            '>'
          ssrRuntime._ssrNode(_c, _o, row.id)
          _o.html += '</td><td><a' + ssrRuntime._ssrAttr('a', 'href', row.url, false) + '>'
          ssrRuntime._ssrNode(_c, _o, row.label)
          _o.html +=
            '</a></td><td><input type="checkbox"' +
            ssrRuntime._ssrA('disabled', !row.active) +
            ' /></td></tr>'
        }
        _o.html += '</tbody></table></div>'
      })
    }

    let expected = await renderToString(createElement(UncompiledTable, { rows }))
    let actual = await renderToString(createElement(CompiledTable, { rows }))

    assert.ok(actual.startsWith(`<head><style data-rmx-style="${staticStyle.selector}">`))
    let bodyHtml = actual.slice(actual.indexOf('</head>') + '</head>'.length)
    assert.equal(bodyHtml, expected)
    assert.ok(bodyHtml.includes('Alpha &amp; &lt;Beta&gt;'))
    assert.ok(bodyHtml.includes('Remix has blocked a javascript: URL'))
  })
})
