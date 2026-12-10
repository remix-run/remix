import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  createMixin,
  createRangeRoot,
  createRoot,
  on,
  type Handle,
  type RemixNode,
} from '../index.ts'
import {
  _ap,
  _block,
  _c,
  _claimTail,
  _cls,
  _comp,
  _compiled,
  _createRoot,
  _css,
  _cssDyn,
  _cssPick,
  _ctrl,
  _def,
  _dyn,
  _each,
  _eachComp,
  _el,
  _empty,
  _initSelect,
  _kc,
  _kl,
  _mix,
  _n,
  _on,
  _refBind,
  _sl,
  _sole,
  _sp,
  _thunk,
} from '../block-runtime.ts'
import { defaultVdomBridge, setDefaultVdomBridge } from '../runtime/vnode.ts'
import { processStyleClass } from '../style/stylesheet.ts'

function mount(element: RemixNode, initialHtml?: string) {
  let container = document.createElement('div')
  if (initialHtml) container.innerHTML = initialHtml
  document.body.append(container)
  let root = createRoot(container)
  let render = (next: RemixNode) => {
    root.render(next)
    root.flush()
  }
  render(element)
  let cleanup = () => {
    root.dispose()
    container.remove()
  }
  return { container, root, render, cleanup }
}

describe('zero-VDOM compiled block runtime', () => {
  it('mounts, updates via handle.update(), runs queued tasks, and aborts signal on dispose', () => {
    let def = _def(
      '<div class="card"><h2> </h2><button type="button"> </button></div>',
      (n0) => {
        let h2 = _c(n0) as HTMLElement
        return {
          n0,
          h2,
          btn: _n(h2) as HTMLButtonElement,
          e0: undefined as ReturnType<typeof _on> | undefined,
        }
      },
      undefined,
      1,
    )

    let taskCounts: number[] = []
    let aborted = false
    function Counter(handle: Handle<{ title: string }>) {
      let count = 0
      handle.signal.addEventListener('abort', () => {
        aborted = true
      })
      return _compiled((slot) => {
        handle.queueTask(() => taskCounts.push(count))
        _block(slot, def, (st, h) => {
          _sole(st, st.h2, handle.props.title, h, 0)
          _sole(st, st.btn, `Count: ${count}`, h, 1)
          st.e0 ??= _on(st.btn, 'click', () => {
            count++
            handle.update()
          })
        })
      })
    }

    let { container, root, render, cleanup } = mount(<Counter title="Hello" />)
    assert.equal(container.querySelector('h2')?.textContent, 'Hello')
    assert.equal(container.querySelector('button')?.textContent, 'Count: 0')
    assert.deepEqual(taskCounts, [0])

    let buttonEl = container.querySelector('button')!
    buttonEl.click()
    root.flush()
    assert.equal(container.querySelector('button'), buttonEl)
    assert.equal(buttonEl.textContent, 'Count: 1')
    assert.deepEqual(taskCounts, [0, 1])

    render(<Counter title="Updated" />)
    assert.equal(container.querySelector('h2')?.textContent, 'Updated')
    assert.equal(buttonEl.textContent, 'Count: 1')

    cleanup()
    assert.equal(aborted, true)
    assert.equal(container.innerHTML, '')
  })

  it('propagates context updates across nested compiled components', () => {
    let wrapDef = _def('<div></div>', (n0, _env, _h) => {
      let s0 = _sl(n0, _env, _h)
      return { n0, s0, _d: [s0] }
    })
    let leafDef = _def('<span> </span>', (n0) => ({ n0 }), undefined, 1)

    let toggle!: () => void
    function ThemeProvider(handle: Handle<Record<string, never>, 'light' | 'dark'>) {
      let theme: 'light' | 'dark' = 'light'
      handle.context.set(theme)
      toggle = () => {
        theme = theme === 'light' ? 'dark' : 'light'
        handle.context.set(theme)
        handle.update()
      }
      return _compiled((slot) => _block(slot, wrapDef, (st) => _comp(st.s0, Middle)))
    }
    function Middle() {
      return _compiled((slot) => _block(slot, wrapDef, (st) => _comp(st.s0, Leaf)))
    }
    function Leaf(handle: Handle) {
      return _compiled((slot) => {
        let theme = handle.context.get(ThemeProvider)
        _block(slot, leafDef, (st, h) => {
          _sole(st, st.n0, theme, h, 0)
          _sp(st, st.n0, 'color', theme === 'dark' ? 'white' : 'black', h, 1)
        })
      })
    }

    let { container, root, cleanup } = mount(<ThemeProvider />)
    let span = container.querySelector('span')!
    assert.equal(span.textContent, 'light')
    assert.equal(span.style.color, 'black')

    toggle()
    root.flush()
    assert.equal(container.querySelector('span'), span)
    assert.equal(span.textContent, 'dark')
    assert.equal(span.style.color, 'white')
    cleanup()
  })

  it('reconciles keyed lists across create, append, prepend, swap, sort, filter, replace, clear and preserves input focus', () => {
    let itemDef = _def(
      '<li><span> </span><input type="text"></li>',
      (n0) => ({ n0, span: _c(n0) as HTMLSpanElement }),
      undefined,
      1,
    )
    let listDef = _def(
      '<ul></ul>',
      (n0, _env) => {
        let l0 = _kl(n0, true, _env, itemDef)
        return { n0, l0, _d: [l0] }
      },
      undefined,
      1,
    )

    type Row = { id: number; label: string }
    let setRows!: (next: Row[]) => void
    function ListApp(handle: Handle) {
      let rows: Row[] = [
        { id: 1, label: 'A' },
        { id: 2, label: 'B' },
        { id: 3, label: 'C' },
      ]
      setRows = (next) => {
        rows = next
        handle.update()
      }
      return _compiled((slot) =>
        _block(slot, listDef, (st, h) =>
          _each(
            st.l0,
            rows,
            (r) => r.id,
            (s, r, _i, rh) => _sole(s, s.span, r.label, rh, 0),
            h,
          ),
        ),
      )
    }

    let { container, root, cleanup } = mount(<ListApp />)
    let inputs = () => Array.from(container.querySelectorAll('input'))
    let labels = () => Array.from(container.querySelectorAll('span')).map((el) => el.textContent)
    let apply = (next: Row[]) => {
      setRows(next)
      root.flush()
    }

    assert.deepEqual(labels(), ['A', 'B', 'C'])
    let inputB = inputs()[1]
    inputB.value = 'typed'
    inputB.focus()
    assert.equal(document.activeElement, inputB)

    // 2-element swap fast path
    apply([
      { id: 3, label: 'C' },
      { id: 2, label: 'B' },
      { id: 1, label: 'A' },
    ])
    assert.deepEqual(labels(), ['C', 'B', 'A'])
    assert.equal(inputs()[1], inputB)
    assert.equal(document.activeElement, inputB)

    // Reorder moving focused input B to index 0
    apply([
      { id: 2, label: 'B!' },
      { id: 3, label: 'C' },
      { id: 1, label: 'A' },
    ])
    assert.deepEqual(labels(), ['B!', 'C', 'A'])
    assert.equal(inputs()[0], inputB)
    assert.equal(inputB.value, 'typed')
    assert.equal(document.activeElement, inputB)

    // Prepend + Append
    apply([
      { id: 0, label: 'Z' },
      { id: 2, label: 'B!' },
      { id: 3, label: 'C' },
      { id: 1, label: 'A' },
      { id: 4, label: 'D' },
    ])
    assert.deepEqual(labels(), ['Z', 'B!', 'C', 'A', 'D'])
    assert.equal(inputs()[1], inputB)

    // Filter, replace all, clear
    apply([
      { id: 2, label: 'B!' },
      { id: 4, label: 'D' },
    ])
    assert.deepEqual(labels(), ['B!', 'D'])
    assert.equal(inputs()[0], inputB)

    apply([
      { id: 10, label: 'X' },
      { id: 11, label: 'Y' },
    ])
    assert.deepEqual(labels(), ['X', 'Y'])

    apply([])
    assert.equal(container.querySelector('ul')?.childNodes.length, 0)
    cleanup()
  })

  it('hydrates SSR DOM in a single pass without replacing nodes and recovers on mismatch', () => {
    let rowDef = _def(
      '<tr><td> </td><td><a> </a></td></tr>',
      (n0) => {
        let td1 = _c(n0) as HTMLElement
        return {
          n0,
          td1,
          a: _c(_n(td1)) as HTMLAnchorElement,
          e0: undefined as ReturnType<typeof _on> | undefined,
        }
      },
      undefined,
      1,
    )
    let tableDef = _def(
      '<table><tbody></tbody></table>',
      (n0, _env) => {
        let l0 = _kl(_c(n0) as HTMLTableSectionElement, true, _env, rowDef)
        return { n0, l0, _d: [l0] }
      },
      undefined,
      1,
    )

    let clicked: number[] = []
    function Table(handle: Handle<{ rows: Array<{ id: number; label: string }> }>) {
      return _compiled((slot) =>
        _block(slot, tableDef, (st, h) =>
          _each(
            st.l0,
            handle.props.rows,
            (r) => r.id,
            (rSt, r, _idx, rh) => {
              _sole(rSt, rSt.td1, String(r.id), rh, 0)
              _sole(rSt, rSt.a, r.label, rh, 1)
              rSt.e0 ??= _on(rSt.a, 'click', () => {
                clicked.push(r.id)
              })
            },
            h,
          ),
        ),
      )
    }

    let container = document.createElement('div')
    container.innerHTML =
      '<table><tbody><tr><td>1</td><td><a>One</a></td></tr><tr><td>2</td><td><a>Two</a></td></tr></tbody></table>'
    document.body.append(container)
    let serverTable = container.querySelector('table')!
    let serverRows = Array.from(container.querySelectorAll('tr'))
    let serverLinks = Array.from(container.querySelectorAll('a'))

    let root = createRoot(container)
    root.render(
      <Table
        rows={[
          { id: 1, label: 'One' },
          { id: 2, label: 'Two' },
        ]}
      />,
    )
    root.flush()

    assert.equal(container.querySelector('table'), serverTable)
    assert.deepEqual(Array.from(container.querySelectorAll('tr')), serverRows)
    serverLinks[1].click()
    assert.deepEqual(clicked, [2])

    root.render(
      <Table
        rows={[
          { id: 1, label: 'One Updated' },
          { id: 2, label: 'Two' },
        ]}
      />,
    )
    root.flush()
    assert.equal(serverLinks[0].textContent, 'One Updated')
    root.dispose()
    container.remove()
  })

  it('supports bidirectional VDOM <-> Block interop, static css(), ref(), and controlled inputs', () => {
    let styleEntry = processStyleClass({ color: 'rgb(10, 20, 30)' }, new Map())
    let boxDef = _def(
      `<div class="${styleEntry.selector}"><p> </p><input type="text"><div></div></div>`,
      (n0, _env, _h) => {
        let p = _c(n0) as HTMLParagraphElement
        let input = _n(p) as HTMLInputElement
        let s1 = _sl(_n(input) as HTMLDivElement, _env, _h)
        return _css(
          {
            n0,
            p,
            input,
            s1,
            _d: [s1],
            _env,
            r0: undefined as ReturnType<typeof _refBind> | undefined,
            k0: undefined as ReturnType<typeof _ctrl> | undefined,
          },
          _env,
          [[styleEntry.selector, styleEntry.css]],
        )
      },
      (st) => {
        st.r0?.dispose()
        st.k0?.dispose(false)
      },
    )

    function VdomChild(handle: Handle<{ msg: string }>) {
      let clicks = 0
      return () => (
        <button
          type="button"
          mix={on('click', () => {
            clicks++
            handle.update()
          })}
        >
          {handle.props.msg}:{clicks}
        </button>
      )
    }

    let refNode: Element | null = null
    let refAborted = false
    function CompiledParent(handle: Handle<{ content: RemixNode; inputValue: string }>) {
      return _compiled((slot) =>
        _block(slot, boxDef, (st, h) => {
          _sole(st, st.p, handle.props.content, h, 0)
          _ap(st, st.input, 'value', handle.props.inputValue, h, 1, 'input')
          st.k0 = _ctrl(st.input, 'input', st.k0, handle.props.inputValue, undefined, st._env)
          st.r0 = _refBind(
            st.r0,
            st.n0,
            (node, signal) => {
              refNode = node
              signal.addEventListener('abort', () => {
                refAborted = true
              })
            },
            st._env,
          )
          _comp(st.s1, VdomChild, (p) => {
            p.msg = 'vdom'
          })
        }),
      )
    }

    let { container, root, render, cleanup } = mount(
      <CompiledParent content="plain text" inputValue="abc" />,
    )
    assert.equal(container.querySelector('p')?.textContent, 'plain text')
    assert.equal(container.querySelector('input')?.value, 'abc')
    assert.equal(container.querySelector('button')?.textContent, 'vdom:0')
    assert.equal(refNode, container.firstElementChild)
    assert.equal(getComputedStyle(container.firstElementChild!).color, 'rgb(10, 20, 30)')

    container.querySelector('button')!.click()
    root.flush()
    assert.equal(container.querySelector('button')?.textContent, 'vdom:1')

    render(<CompiledParent content={<strong>rich</strong>} inputValue="xyz" />)
    assert.equal(container.querySelector('p strong')?.textContent, 'rich')
    assert.equal(container.querySelector('input')?.value, 'xyz')

    render(<CompiledParent content="back to text" inputValue="xyz" />)
    assert.equal(container.querySelector('p')?.textContent, 'back to text')
    assert.equal(container.querySelector('p strong'), null)

    cleanup()
    assert.equal(refAborted, true)
  })

  it('supports keyed component lists (_eachComp) and block thunks (_thunk) inside VDOM', () => {
    let badgeDef = _def('<b> </b>', (n0) => ({ n0 }), undefined, 1)
    let secDef = _def('<section></section>', (n0, _env) => {
      let l0 = _kc(n0, true, _env)
      return { n0, l0, _d: [l0] }
    })

    function Badge(handle: Handle<{ label: string }>) {
      return _compiled((slot) =>
        _block(slot, badgeDef, (st, h) => _sole(st, st.n0, handle.props.label, h, 0)),
      )
    }
    function Wrapper(handle: Handle<{ items: Array<{ id: number; label: string }> }>) {
      return _compiled((slot) =>
        _block(slot, secDef, (st, h) =>
          _eachComp(
            st.l0,
            Badge,
            handle.props.items,
            (i) => i.id,
            (p, i) => {
              p.label = i.label
            },
            h,
          ),
        ),
      )
    }

    let { container, render, cleanup } = mount(
      <Wrapper
        items={[
          { id: 1, label: 'First' },
          { id: 2, label: 'Second' },
        ]}
      />,
    )
    let firstB = container.querySelectorAll('b')[0]
    assert.deepEqual(
      Array.from(container.querySelectorAll('b'), (el) => el.textContent),
      ['First', 'Second'],
    )

    render(
      <Wrapper
        items={[
          { id: 2, label: 'Second' },
          { id: 1, label: 'First!' },
        ]}
      />,
    )
    assert.equal(container.querySelectorAll('b')[1], firstB)
    assert.equal(firstB.textContent, 'First!')

    render(
      <div>
        {_thunk(badgeDef, (st, h) => _sole(st, st.n0, 'Thunked', h, 0)) as unknown as RemixNode}
      </div>,
    )
    assert.equal(container.querySelector('div b')?.textContent, 'Thunked')
    cleanup()
  })

  it('maintains DOM order on self-updates before siblings and inside range roots', () => {
    let divDef = _def('<div>A</div>', (n0) => ({ n0 }), undefined, 1)
    let spanDef = _def('<span>B</span>', (n0) => ({ n0 }), undefined, 1)

    let mode: 'empty' | 'div' | 'span' = 'div'
    let update!: () => void
    function Switcher(handle: Handle) {
      update = () => handle.update()
      return _compiled((slot) => {
        if (mode === 'empty') _empty(slot)
        else _block(slot, mode === 'div' ? divDef : spanDef, () => {})
      })
    }

    let { container, root, cleanup } = mount(
      <main>
        <Switcher />
        <p>C</p>
      </main>,
    )
    assert.equal(container.innerHTML, '<main><div>A</div><p>C</p></main>')
    for (let [next, html] of [
      ['span', '<main><span>B</span><p>C</p></main>'],
      ['empty', '<main><p>C</p></main>'],
      ['div', '<main><div>A</div><p>C</p></main>'],
    ] as const) {
      mode = next
      update()
      root.flush()
      assert.equal(container.innerHTML, html)
    }
    cleanup()

    let rangeContainer = document.createElement('div')
    let start = document.createComment('start')
    let end = document.createComment('end')
    rangeContainer.append(start, end, document.createElement('aside'))
    let rangeRoot = createRangeRoot([start, end])
    mode = 'empty'
    rangeRoot.render(<Switcher />)
    rangeRoot.flush()
    assert.equal(rangeContainer.innerHTML, '<!--start--><!--end--><aside></aside>')

    mode = 'span'
    update()
    rangeRoot.flush()
    assert.equal(rangeContainer.innerHTML, '<!--start--><span>B</span><!--end--><aside></aside>')
    rangeRoot.dispose()
  })

  it('propagates SVG namespace through compiled components and adopts template nodes into document', () => {
    let gDef = _def(
      '<g></g>',
      (n0, _env, _h) => {
        assert.equal(n0.ownerDocument, document)
        let s0 = _sl(n0, _env, _h)
        return { n0, s0, _d: [s0] }
      },
      undefined,
      4,
    )
    function SvgGroup(handle: Handle<{ children?: RemixNode }>) {
      return _compiled((slot) => _block(slot, gDef, (st) => _dyn(st.s0, handle.props.children)))
    }

    let { container, cleanup } = mount(
      <svg>
        <SvgGroup>
          <path id="p" />
        </SvgGroup>
      </svg>,
    )
    assert.equal(container.querySelector('g')?.namespaceURI, 'http://www.w3.org/2000/svg')
    assert.equal(container.querySelector('path')?.namespaceURI, 'http://www.w3.org/2000/svg')
    cleanup()
  })

  it('hydrates parser-split text nodes, claims trailing elements past server styles, and preserves uncontrolled select', () => {
    let pDef = _def('<p> </p>')
    function SoleP(handle: Handle<{ text: string }>) {
      return _compiled((slot) =>
        _block(slot, pDef, (st, h) => _sole(st, st.n0, handle.props.text, h, 0)),
      )
    }
    let { container, cleanup } = mount(<SoleP text="part1part2" />, '<p>part1<!--x-->part2</p>')
    let p = container.firstElementChild as HTMLElement
    assert.equal(p.childNodes.length, 1)
    assert.equal(p.textContent, 'part1part2')
    cleanup()

    let wrapper = document.createElement('div')
    let btn = document.createElement('button')
    let srvStyle = document.createElement('style')
    srvStyle.setAttribute('data-rmx-style', 'rmxc-test')
    wrapper.append(document.createElement('output'), btn, srvStyle)
    assert.equal(_claimTail(wrapper, 0, 'button'), btn)

    let selDef = _def('<select><option value="a">A</option><option value="b">B</option></select>')
    function UncontrolledSelect(handle: Handle<{ tick: number }>) {
      return _compiled((slot) =>
        _block(slot, selDef, (st, h) => {
          void handle.props.tick
          _initSelect(st, st.n0, undefined, 'b', h, 0)
        }),
      )
    }
    let s = mount(<UncontrolledSelect tick={0} />)
    let sel = s.container.firstElementChild as HTMLSelectElement
    assert.equal(sel.value, 'b')
    sel.value = 'a'
    s.render(<UncontrolledSelect tick={1} />)
    assert.equal(sel.value, 'a')
    s.cleanup()
  })

  it('merges _cssPick, _cssDyn, and dynamic className through _cls without clobbering', () => {
    let a = processStyleClass({ color: 'rgb(1, 2, 3)' }, new Map())
    let b = processStyleClass({ color: 'rgb(4, 5, 6)' }, new Map())
    let pairA = [a.selector, a.css] as const
    let pairB = [b.selector, b.css] as const
    let def = _def('<div>Hi</div>')

    function Toggle(handle: Handle<{ mode: 'none' | 'a' | 'b'; bg: string; extra: string }>) {
      return _compiled((slot) =>
        _block(slot, def, (st, h) => {
          let cls = [
            handle.props.extra,
            _cssPick(
              st,
              handle.props.mode === 'a' ? pairA : handle.props.mode === 'b' ? pairB : undefined,
              0,
            ),
            _cssDyn(st, { backgroundColor: handle.props.bg }, 0),
          ]
            .filter(Boolean)
            .join(' ')
          _cls(st, st.n0, cls, h, 0)
        }),
      )
    }

    let { container, render, cleanup } = mount(
      <Toggle mode="none" bg="rgb(10, 20, 30)" extra="card" />,
    )
    let div = container.firstElementChild as HTMLElement
    assert.ok(div.className.startsWith('card rmxc-'))
    assert.equal(getComputedStyle(div).backgroundColor, 'rgb(10, 20, 30)')

    render(<Toggle mode="a" bg="rgb(10, 20, 30)" extra="card" />)
    assert.ok(div.className.includes('card'))
    assert.ok(div.className.includes(a.selector))
    assert.equal(getComputedStyle(div).color, 'rgb(1, 2, 3)')
    assert.equal(getComputedStyle(div).backgroundColor, 'rgb(10, 20, 30)')

    render(<Toggle mode="b" bg="rgb(40, 50, 60)" extra="card active" />)
    assert.ok(div.className.includes('card active'))
    assert.ok(div.className.includes(b.selector))
    assert.equal(getComputedStyle(div).color, 'rgb(4, 5, 6)')
    assert.equal(getComputedStyle(div).backgroundColor, 'rgb(40, 50, 60)')

    render(<Toggle mode="none" bg="rgb(40, 50, 60)" extra="" />)
    assert.ok(!div.className.includes('card'))
    assert.ok(!div.className.includes(b.selector))
    cleanup()
  })

  it('runs custom createMixin(), member-expression components, and multi-child children arrays on standalone _createRoot without VDOM bridge', () => {
    interface TabsCtx {
      value: string
      select(next: string): void
      subscribe(fn: () => void): () => void
    }
    let inserted: string[] = []
    let removed: string[] = []

    let tabs = {
      Context(handle: Handle<{ defaultValue: string; children?: RemixNode }, TabsCtx>) {
        let value = handle.props.defaultValue
        let listeners = new Set<() => void>()
        handle.context.set({
          get value() {
            return value
          },
          select(next: string) {
            if (next === value) return
            value = next
            for (let fn of listeners) fn()
            handle.update()
          },
          subscribe(fn: () => void) {
            listeners.add(fn)
            return () => listeners.delete(fn)
          },
        })
        // Deliberately uncompiled context provider returning handle.props.children directly
        return () => handle.props.children
      },
      Panel(handle: Handle<{ value: string; children?: RemixNode }>) {
        let ctx = handle.context.get(tabs.Context)
        return _compiled((slot) => {
          if (ctx?.value === handle.props.value) _dyn(slot, handle.props.children)
          else _empty(slot)
        })
      },
      tab: createMixin<HTMLButtonElement, [value: string]>((handle) => {
        let ctx = handle.context.get(tabs.Context)
        let currentValue = ''
        let unsub: (() => void) | undefined
        handle.addEventListener('insert', () => {
          inserted.push(currentValue)
          unsub = ctx?.subscribe(() => handle.update())
        })
        handle.addEventListener('remove', () => {
          removed.push(currentValue)
          unsub?.()
        })
        return (value, props) => {
          currentValue = value
          let active = ctx?.value === value
          return (
            <handle.element
              {...props}
              role="tab"
              aria-selected={active ? 'true' : 'false'}
              data-state={active ? 'active' : 'inactive'}
              mix={[props.mix, on('click', () => ctx?.select(value))]}
            />
          )
        }
      }),
    }

    let listDef = _def(
      '<div><button><span> </span></button><button><span> </span></button></div>',
      (n0, _env) => {
        let n1 = _c(n0) as HTMLButtonElement
        let n2 = _c(n1) as HTMLSpanElement
        let n3 = _n(n1) as HTMLButtonElement
        let n4 = _c(n3) as HTMLSpanElement
        return { n0, n1, n2, n3, n4, _env }
      },
    )
    let panelADef = _def('<p>Panel A</p>', undefined, undefined, 1)
    let panelBDef = _def('<p>Panel B</p>', undefined, undefined, 1)

    function App(handle: Handle<{ labelA: string }>) {
      return _compiled((slot) => {
        _comp(slot, tabs.Context, (p) => {
          p.defaultValue = 'a'
          p.children = [
            _thunk(listDef, (st, h) => {
              _mix(st, st.n1, 'button', { type: 'button', mix: tabs.tab('a') }, h, 0)
              _sole(st, st.n2, handle.props.labelA, h, 0)
              _mix(st, st.n3, 'button', { type: 'button', mix: tabs.tab('b') }, h, 1)
              _sole(st, st.n4, 'Tab B', h, 1)
            }),
            _el(tabs.Panel, { value: 'a', children: _thunk(panelADef) }),
            _el(tabs.Panel, { value: 'b', children: _thunk(panelBDef) }),
          ]
        })
      })
    }

    // Temporarily detach the VDOM bridge to prove standalone _createRoot never touches getVdom()
    let savedBridge = defaultVdomBridge
    setDefaultVdomBridge(undefined as never)
    let container = document.createElement('div')
    document.body.append(container)
    let root = _createRoot(container)
    try {
      root.render(_el(App, { labelA: 'Tab A' }))
      root.flush()

      let buttons = container.querySelectorAll('button')
      assert.equal(buttons.length, 2)
      assert.equal(buttons[0].getAttribute('role'), 'tab')
      assert.equal(buttons[0].getAttribute('aria-selected'), 'true')
      assert.equal(buttons[0].textContent, 'Tab A')
      assert.equal(buttons[1].getAttribute('aria-selected'), 'false')
      assert.equal(container.querySelector('p')?.textContent, 'Panel A')
      assert.deepEqual(inserted, ['a', 'b'])

      // Click second tab -> custom mixin updates via context + handle.update()
      buttons[1].click()
      root.flush()
      assert.equal(buttons[0].getAttribute('aria-selected'), 'false')
      assert.equal(buttons[1].getAttribute('aria-selected'), 'true')
      assert.equal(buttons[1].getAttribute('data-state'), 'active')
      assert.equal(container.querySelector('p')?.textContent, 'Panel B')

      // Update compiled child text inside custom-mixin host element
      root.render(_el(App, { labelA: 'First Tab' }))
      root.flush()
      assert.equal(buttons[0].textContent, 'First Tab')
      assert.equal(container.querySelector('p')?.textContent, 'Panel B')

      root.dispose()
      assert.deepEqual(removed, ['a', 'b'])
      assert.equal(container.innerHTML, '')

      // Hydrate SSR HTML cleanly reusing existing DOM nodes
      inserted.length = 0
      removed.length = 0
      container.innerHTML =
        '<div><button type="button" role="tab" aria-selected="true" data-state="active"><span>Tab A</span></button><button type="button" role="tab" aria-selected="false" data-state="inactive"><span>Tab B</span></button></div><p>Panel A</p>'
      let ssrBtn0 = container.querySelectorAll('button')[0]
      let ssrPanel = container.querySelector('p')!
      let hydrateRoot = _createRoot(container)
      hydrateRoot.render(_el(App, { labelA: 'Tab A' }))
      hydrateRoot.flush()
      assert.equal(container.querySelectorAll('button')[0], ssrBtn0)
      assert.equal(container.querySelector('p'), ssrPanel)
      assert.deepEqual(inserted, ['a', 'b'])
      hydrateRoot.dispose()
      assert.deepEqual(removed, ['a', 'b'])
    } finally {
      setDefaultVdomBridge(savedBridge!)
      container.remove()
    }
  })

  it('defers DOM removal for compiled block root elements with custom beforeRemove mixins', async () => {
    let exitStarted!: () => void
    let startedPromise = new Promise<void>((resolve) => {
      exitStarted = resolve
    })
    let resolveExit!: () => void
    let markRemoved!: () => void
    let removedPromise = new Promise<void>((resolve) => {
      markRemoved = resolve
    })
    let removed = false
    let exitMixin = createMixin<HTMLDivElement>((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        event.persistNode(
          () =>
            new Promise<void>((resolve) => {
              resolveExit = resolve
              exitStarted()
            }),
        )
      })
      handle.addEventListener('remove', () => {
        removed = true
        markRemoved()
      })
      return (props) => <handle.element {...props} />
    })

    let boxDef = _def('<div>Leaving</div>', (n0, _env) => ({ n0, _env }))
    function ToggleBox(handle: Handle<{ show: boolean }>) {
      return _compiled((slot) => {
        if (handle.props.show) {
          _block(slot, boxDef, (st, h) => {
            _mix(st, st.n0, 'div', { mix: exitMixin() }, h, 0)
          })
        } else {
          _empty(slot)
        }
      })
    }

    let { container, render, cleanup } = mount(<ToggleBox show={true} />)
    let box = container.querySelector('div')!
    assert.equal(box.textContent, 'Leaving')

    render(<ToggleBox show={false} />)
    await startedPromise
    // Still attached while persistNode promise is pending
    assert.equal(box.parentNode, container)
    assert.equal(removed, false)

    resolveExit()
    await removedPromise
    assert.equal(box.parentNode, null)
    assert.equal(removed, true)
    cleanup()
  })
})
