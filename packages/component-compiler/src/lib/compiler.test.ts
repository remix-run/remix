import { SourceMap } from 'node:module'
import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { parseSync } from 'oxc-parser'

import { createElement } from '@remix-run/component'
import { processStyleClass } from '@remix-run/component/internal/compiler-helpers'
import { renderToString } from '@remix-run/component/server'
import * as ssrRuntime from '@remix-run/component/ssr-runtime'

import { compileRemixBlocks, type CompileOptions } from './compiler.ts'

function compileValid(source: string, options: CompileOptions = {}) {
  let result = compileRemixBlocks(source, options)
  assert.equal(result.changed, true)
  let filename = options.filename ?? 'mod.tsx'
  let lang: 'tsx' | 'jsx' | 'ts' | 'js' = filename.endsWith('.js')
    ? 'js'
    : filename.endsWith('.jsx')
      ? 'jsx'
      : 'tsx'
  let reparsed = parseSync(filename, result.code, {
    lang,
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
    assert.ok(code.includes(`.${expected.selector}{padding:8px 12px;&:hover{color:red;}}`))
    assert.ok(code.includes(', 0, 0, [_c0])'))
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
    assert.ok(code.includes('_ssrCssPick('))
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
        ssrRuntime._ssrCssPick(_c, [staticStyle.selector, staticStyle.css])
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

  it('compiles published JS modules using automatic jsx/jsxs/jsxDEV runtime calls for client and SSR', () => {
    let source = `
      import { jsx as _jsx, jsxs as _jsxs, Fragment as _Fragment } from '@remix-run/component/jsx-runtime'
      import { on, css } from '@remix-run/component'

      let b = (handle) => () => _jsx('span', { class: 'badge', children: handle.props.label })

      export function Card(handle) {
        return () =>
          _jsxs('section', {
            class: 'card',
            style: { padding: 8, color: handle.props.color },
            mix: css({ display: 'flex' }),
            children: [
              _jsx(b, { label: handle.props.title }),
              _jsx('ul', {
                children: handle.props.items.map((item) =>
                  _jsx('li', { mix: on('click', () => handle.props.onSelect(item.id)), children: item.label }, item.id)
                ),
              }),
              _jsx(_Fragment, { children: _jsx('p', { children: 'Footer' }) }),
              _jsx('div', handle.props.dynamicProps),
            ],
          })
      }
    `
    let clientCode = compileValid(source, { filename: 'card.js', target: 'client' })
    assert.ok(clientCode.includes('_def('))
    assert.ok(clientCode.includes('_comp(_st.s0, b,'))
    assert.ok(clientCode.includes('_kl('))
    assert.ok(clientCode.includes('_each('))
    assert.ok(clientCode.includes('_on('))
    assert.ok(clientCode.includes('[_c0])'))
    assert.ok(clientCode.includes('_sp('))
    // Non-object-literal props falls back cleanly to original _jsx() call
    assert.ok(clientCode.includes("_dyn(_st.s3, _jsx('div', handle.props.dynamicProps))"))

    let serverCode = compileValid(source, { filename: 'card.js', target: 'server' })
    assert.ok(serverCode.includes('_ssrCompiled('))
    assert.ok(serverCode.includes('_ssrComp(_c, _o, b,'))
    assert.ok(serverCode.includes('_ssrStyleMix('))
    assert.ok(serverCode.includes('_ssrCssPick('))
    assert.ok(serverCode.includes('for (let _i0 = 0'))
    assert.ok(serverCode.includes('<p>Footer</p>'))
    assert.ok(serverCode.includes("_ssrNode(_c, _o, _jsx('div', handle.props.dynamicProps))"))

    // Also supports jsxDEV from remix/component/jsx-dev-runtime with void 0 key
    let devSource = `
      import { jsxDEV as _jsxDEV } from 'remix/component/jsx-dev-runtime'
      export const Pill = (handle) => () => _jsxDEV('span', { class: 'pill', children: handle.props.text }, void 0, false)
    `
    let devCode = compileValid(devSource, { filename: 'pill.js' })
    assert.ok(devCode.includes('_def("<span class=\\"pill\\"> </span>"'))
    assert.ok(devCode.includes('_sole('))

    // Never transforms jsx() imported from non-Remix runtimes
    let reactSource = `
      import { jsx as _jsx } from 'react/jsx-runtime'
      export const Other = (props) => () => _jsx('span', { children: props.label })
    `
    let reactRes = compileRemixBlocks(reactSource, { filename: 'other.js' })
    assert.equal(reactRes.changed, false)
  })

  it('resolves same-file const css() bindings, variant maps, and conditional mixes on client and SSR', async () => {
    let baseEntry = processStyleClass({ padding: 8 }, new Map())
    let activeEntry = processStyleClass({ fontWeight: 'bold' }, new Map())
    let smEntry = processStyleClass({ fontSize: 12 }, new Map())
    let lgEntry = processStyleClass({ fontSize: 16 }, new Map())

    let source = `
      import { css } from 'remix/component'
      import type { Handle } from 'remix/component'

      const cardStyle = css({ padding: 8 })
      export const sharedStyle = css({ margin: 4 })
      const activeStyle = css({ fontWeight: 'bold' })
      const sizeStyles = {
        sm: css({ fontSize: 12 }),
        lg: css({ fontSize: 16 }),
      }

      export function Card(handle: Handle<{ active: boolean; size: 'sm' | 'lg'; href: string }>) {
        return () => (
          <div
            class="card"
            mix={[
              cardStyle,
              sharedStyle,
              handle.props.active && activeStyle,
              handle.props.active ? sizeStyles.lg : undefined,
              sizeStyles[handle.props.size],
            ]}
          >
            <a href={handle.props.href}>Hello</a>
          </div>
        )
      }
    `
    let clientCode = compileValid(source, { filename: 'card.tsx', target: 'client' })
    // Auto-defaults runtimeImport to remix/component/* when the file imports from remix/component
    assert.ok(clientCode.includes('from "remix/component/block-runtime"'))
    assert.ok(clientCode.includes(`class=\\"card ${baseEntry.selector}`))
    assert.ok(clientCode.includes('[_c0, _c1])'))
    assert.ok(clientCode.includes('_cssPick('))
    assert.ok(clientCode.includes(activeEntry.selector))
    assert.ok(clientCode.includes(smEntry.selector))
    assert.ok(clientCode.includes(lgEntry.selector))
    // Dead non-exported static css() bindings are pruned; exported bindings are preserved
    assert.ok(!clientCode.includes('const cardStyle'))
    assert.ok(!clientCode.includes('const activeStyle'))
    assert.ok(!clientCode.includes('const sizeStyles'))
    assert.ok(clientCode.includes('export const sharedStyle'))
    // <a> inside a guaranteed-HTML ancestor does not emit dynamic SVG namespace checks
    assert.ok(!clientCode.includes('_st._env.svg'))

    let serverCode = compileValid(source, { filename: 'card.tsx', target: 'server' })
    assert.ok(serverCode.includes('from "remix/component/ssr-runtime"'))
    assert.ok(serverCode.includes('_ssrCssPick('))

    // Verify _ssrCssPick only injects styles into <head> when the conditional pair is active
    function ConditionalCard(handle: { props: { active: boolean } }) {
      return ssrRuntime._ssrCompiled((_c, _o) => {
        ssrRuntime._ssrCssPick(_c, [baseEntry.selector, baseEntry.css])
        _o.html +=
          '<div' +
          ssrRuntime._ssrClass(
            `card ${baseEntry.selector}`,
            undefined,
            ssrRuntime._ssrCssPick(
              _c,
              handle.props.active ? [activeEntry.selector, activeEntry.css] : undefined,
            ),
          ) +
          '>Hello</div>'
      })
    }

    let inactiveHtml = await renderToString(createElement(ConditionalCard, { active: false }))
    assert.ok(inactiveHtml.includes(`data-rmx-style="${baseEntry.selector}"`))
    assert.ok(!inactiveHtml.includes(activeEntry.selector))

    let activeHtml = await renderToString(createElement(ConditionalCard, { active: true }))
    assert.ok(activeHtml.includes(`data-rmx-style="${activeEntry.selector}"`))
    assert.ok(activeHtml.includes(`class="card ${baseEntry.selector} ${activeEntry.selector}"`))
  })

  it('skips wrapping and returns changed: false when no compiled blocks or static writes are emitted', () => {
    let source = `
      import { createMixin } from 'remix/component'
      const custom = createMixin(() => {})
      export function SpreadOnly(handle) {
        return () => <div {...handle.props} mix={custom()}>Hi</div>
      }
    `
    let clientRes = compileRemixBlocks(source, { filename: 'spread.tsx', target: 'client' })
    assert.equal(clientRes.changed, false)
    assert.equal(clientRes.code, source)

    let serverRes = compileRemixBlocks(source, { filename: 'spread.tsx', target: 'server' })
    assert.equal(serverRes.changed, false)
    assert.equal(serverRes.code, source)
    assert.equal(serverRes.map, undefined)
  })

  it('generates a valid Source Map v3 when sourceMap: true for client and SSR', () => {
    let source = [
      "import { css, on } from 'remix/component'",
      "const btnStyle = css({ padding: '4px 8px' })",
      'export function Counter(handle) {',
      '  let count = 0',
      '  return () => {',
      "    let label = 'Count: ' + count",
      '    return <button mix={[btnStyle, on("click", () => { count++; handle.update() })]}>{label}</button>',
      '  }',
      '}',
    ].join('\n')

    let withoutMap = compileRemixBlocks(source, { filename: 'counter.tsx' })
    assert.equal(withoutMap.changed, true)
    assert.equal(withoutMap.map, undefined)

    for (let target of ['client', 'server'] as const) {
      let res = compileRemixBlocks(source, { filename: 'counter.tsx', target, sourceMap: true })
      assert.equal(res.changed, true)
      assert.ok(res.map)
      assert.equal(res.map.version, 3)
      assert.deepEqual(res.map.sources, ['counter.tsx'])
      assert.deepEqual(res.map.sourcesContent, [source])

      let sm = new SourceMap(res.map)
      let outLines = res.code.split('\n')
      let origLine = (line: number, col: number) => {
        let entry = sm.findEntry(line, col)
        return 'originalLine' in entry ? entry.originalLine : undefined
      }

      // Injected runtime import on line 0 is unmapped
      assert.equal(origLine(0, 0), undefined)

      // Setup statement maps back to exact original line (line 3)
      let setupLine = outLines.findIndex((l) => l.includes('let count = 0'))
      assert.equal(origLine(setupLine, 2), 3)

      // Statement inside block-body render function maps back to exact original line (line 5)
      let renderBodyLine = outLines.findIndex((l) => l.includes("let label = 'Count: ' + count"))
      assert.equal(origLine(renderBodyLine, 4), 5)

      // Compiled return statement maps back to the original return line (line 6)
      let needle = target === 'client' ? '_block(' : '_o.html +='
      let compiledReturnLine = outLines.findIndex((l) => l.includes(needle))
      assert.equal(origLine(compiledReturnLine, 4), 6)
    }
  })
})
