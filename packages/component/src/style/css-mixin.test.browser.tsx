import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import type { Handle } from '../runtime/component.ts'
import { createRoot } from '../runtime/vdom.ts'
import { invariant } from '../runtime/vnode.ts'
import { createMixin } from '../runtime/mixins/mixin.ts'
import type { MixinBeforeRemoveEvent } from '../runtime/mixins/mixin.ts'
import { css } from './css-mixin.ts'
import type { CSSMixinDescriptor } from './css-mixin.ts'

describe('css mixin', () => {
  it('styles select elements', () => {
    let container = document.createElement('div')
    let root = createRoot(container)
    let selectStyle: CSSMixinDescriptor = css({ color: 'red' })
    root.render(<select mix={[css({ backgroundColor: 'white' }), selectStyle]} />)
    root.flush()

    let select = container.querySelector('select')
    invariant(select)
    expect(select.className).toMatch(/rmxc-/)
  })

  it('concatenates generated classes with existing className', () => {
    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div
        className="base"
        mix={[
          css({ color: 'red' }),
          css({
            backgroundColor: 'blue',
          }),
        ]}
      />,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    let classNames = div.className.split(/\s+/).filter(Boolean)
    let generated = classNames.filter((name) => name.startsWith('rmxc-'))
    expect(classNames).toContain('base')
    expect(generated.length).toBe(2)
    expect(new Set(generated).size).toBe(2)
  })

  it('coexists with existing class/className props', () => {
    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div
        class="from-class"
        className="from-classname"
        mix={[
          css({
            borderColor: 'black',
            borderStyle: 'solid',
            borderWidth: 1,
          }),
        ]}
      />,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    let classNames = div.className.split(/\s+/).filter(Boolean)
    expect(classNames).toContain('from-class')
    expect(classNames).toContain('from-classname')
    expect(classNames.some((name) => name.startsWith('rmxc-'))).toBe(true)
  })

  it('supports keyframes and nested media rules', (t) => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })

    root.render(
      <div
        mix={[
          css({
            animationName: 'fade-in',
            animationDuration: '1s',
            '@keyframes fade-in': {
              from: {
                opacity: 0,
                transform: 'translateY(8px)',
                '&:hover': { color: 'red' } as any,
              },
              to: {
                opacity: 1,
              },
              skipped: null as any,
            },
            '@media (min-width: 1px)': {
              color: 'rgb(1, 2, 3)',
              '&:hover': {
                color: 'rgb(4, 5, 6)',
              },
            },
          }),
        ]}
      >
        Animated
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.className).toMatch(/rmxc-/)
    let cssTexts = readAdoptedCssTexts()
    expect(cssTexts.some((text) => text.includes('@keyframes fade-in'))).toBe(true)
    expect(cssTexts.some((text) => text.includes('@media (min-width: 1px)'))).toBe(true)
  })

  it('skips undefined conditional selectors and at-rules', () => {
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(
      <div
        mix={[
          css({
            color: 'rgb(10, 20, 30)',
            '@supports (display: grid)': undefined,
            '&[data-active="true"]': undefined,
            '&:focus': {
              outlineWidth: 2,
              outlineStyle: 'solid',
            },
          }),
        ]}
      >
        Conditional rules
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.className).toMatch(/rmxc-/)
  })

  it('handles empty keyframe steps and at-rule bodies', () => {
    let container = document.createElement('div')
    let root = createRoot(container)

    root.render(
      <div
        mix={[
          css({
            animationName: 'empty-frames',
            animationDuration: '1s',
            '@keyframes empty-frames': {
              from: {
                '&:hover': { color: 'red' } as any,
              },
              to: {},
            },
            '@media (min-width: 1px)': {},
          }),
        ]}
      >
        Empty blocks
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.className).toMatch(/rmxc-/)

    let cssTexts = readAdoptedCssTexts()
    expect(cssTexts.some((text) => text.includes('@keyframes empty-frames'))).toBe(true)
  })

  it('releases dynamic client-only rules on style change and unmount', () => {
    // Dynamic style objects mint a new class per value. Client-only rules are
    // refcounted, so toggling between values must drop the abandoned rule and
    // unmounting must return the registry to its starting size.
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let baseline = countAdoptedRules()

    root.render(<div mix={[css({ width: '11px' })]}>Dynamic</div>)
    root.flush()
    let div = container.querySelector('div')
    invariant(div)
    let firstClass = div.className
    expect(countAdoptedRules()).toBe(baseline + 1)

    root.render(<div mix={[css({ width: '22px' })]}>Dynamic</div>)
    root.flush()
    expect(div.className).not.toBe(firstClass)
    expect(countAdoptedRules()).toBe(baseline + 1)
    expect(ruleTextPresent(`.${firstClass}`)).toBe(false)

    root.render(null)
    root.flush()
    expect(countAdoptedRules()).toBe(baseline)

    root.dispose()
    container.remove()
  })

  it('applies the valid part of a template that closes its class early', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    // The interpolated brace closes the class rule before the template ends.
    root.render(
      <div
        mix={css`
          color: rgb(12, 34, 56);
          ${'}'}
        `}
      >
        Recovered
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.textContent).toBe('Recovered')
    expect(getComputedStyle(div).color).toBe('rgb(12, 34, 56)')

    root.dispose()
    container.remove()
  })

  it('drops template indentation and keeps whitespace after an escaped newline', () => {
    let descriptor = css`
      color: red;

      &::after {
        content: 'a\
          b';
      }
    `

    expect(descriptor.args[0]).toBe("color: red;\n&::after {\ncontent: 'a\\\n          b';\n}")
  })

  it('keeps a dynamic rule alive while a mixin persists the node for an exit transition', async () => {
    // A sibling mixin can persist the host node past unmount (e.g. exit
    // transitions). The css rule must keep styling the node until the
    // persistence teardown settles — only then may the refcount drop.
    let exitGate = Promise.withResolvers<void>()
    let removed = Promise.withResolvers<void>()
    let persistOnRemove = createMixin<Element>((handle) => {
      handle.addEventListener('beforeRemove', (event) => {
        ;(event as MixinBeforeRemoveEvent).persistNode(async () => {
          await exitGate.promise
        })
      })
      handle.addEventListener('remove', () => removed.resolve())
    })

    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    root.render(
      <div id="exiting" mix={[css({ color: 'rgb(77, 88, 99)' }), persistOnRemove()]}>
        Exiting
      </div>,
    )
    root.flush()

    let div = container.querySelector('#exiting')
    invariant(div)
    expect(getComputedStyle(div).color).toBe('rgb(77, 88, 99)')

    // Unmount — the node persists for the exit transition and must stay styled.
    root.render(null)
    root.flush()
    expect(container.querySelector('#exiting')).toBe(div)
    expect(getComputedStyle(div).color).toBe('rgb(77, 88, 99)')

    // Finish the exit: node is removed and the dynamic rule is released.
    exitGate.resolve()
    await removed.promise
    root.flush()

    expect(container.querySelector('#exiting')).toBe(null)
    expect(ruleTextPresent('rgb(77, 88, 99)')).toBe(false)

    root.dispose()
    container.remove()
  })

  it('applies styles from identifier-leading nested selectors', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    let itemStyle = css({
      span: { color: 'rgb(40, 50, 60)' },
      'div[data-parent] &': { backgroundColor: 'rgb(70, 80, 90)' },
    })

    root.render(
      <div>
        <div id="plain" mix={[itemStyle]}>
          <span>Plain child</span>
        </div>
        <div data-parent="">
          <div id="nested" mix={[itemStyle]} />
        </div>
      </div>,
    )
    root.flush()

    let plain = container.querySelector('#plain')
    let plainSpan = plain?.querySelector('span')
    let nested = container.querySelector('#nested')
    invariant(plain && plainSpan && nested)

    expect(getComputedStyle(plainSpan).color).toBe('rgb(40, 50, 60)')
    expect(getComputedStyle(plain).backgroundColor).not.toBe('rgb(70, 80, 90)')
    expect(getComputedStyle(nested).backgroundColor).toBe('rgb(70, 80, 90)')

    root.dispose()
    container.remove()
  })

  it('registers @property rules in the browser', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    root.render(
      <div style={{ '--rmx-test-angle': '90deg' }}>
        <div
          id="inherited"
          mix={css({
            '@property --rmx-test-angle': {
              syntax: "'<angle>'",
              inherits: 'false',
              initialValue: '45deg',
            },
          })}
        />
        <div id="invalid" style={{ '--rmx-test-angle': 'not-an-angle' }} />
      </div>,
    )
    root.flush()

    let inherited = container.querySelector('#inherited')
    let invalid = container.querySelector('#invalid')
    invariant(inherited && invalid)

    expect(getComputedStyle(inherited).getPropertyValue('--rmx-test-angle').trim()).toBe('45deg')
    expect(getComputedStyle(invalid).getPropertyValue('--rmx-test-angle').trim()).toBe('45deg')

    root.dispose()
    container.remove()
  })

  it('updates className independently of css mixin output', () => {
    let container = document.createElement('div')
    let root = createRoot(container)
    root.render(
      <div mix={[css({ color: 'rgb(255, 0, 0)' })]} className="first">
        Hello
      </div>,
    )
    let div = container.querySelector('div')
    invariant(div instanceof HTMLDivElement)
    expect(div.className).toContain('first')
    let generated = div.className.split(/\s+/).find((token) => token.startsWith('rmxc-'))
    invariant(generated)

    root.render(
      <div mix={[css({ color: 'rgb(255, 0, 0)' })]} className="second">
        Hello
      </div>,
    )
    expect(div.className).toContain('second')
    expect(div.className).toContain(generated)
    root.dispose()
  })

  it('removes nested selector rules when they become undefined', (t) => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    t.after(() => {
      root.dispose()
      container.remove()
    })

    root.render(
      <div
        mix={[
          css({
            '& span': { color: 'rgb(0, 0, 255)' },
            '& span.special': { color: 'rgb(255, 0, 0)' },
          }),
        ]}
      >
        <span className="special">Test</span>
      </div>,
    )

    let child = container.querySelector('span')
    invariant(child)
    expect(getComputedStyle(child).color).toBe('rgb(255, 0, 0)')

    root.render(
      <div
        mix={[
          css({
            '& span': { color: 'rgb(0, 0, 255)' },
            '& span.special': undefined,
          }),
        ]}
      >
        <span className="special">Test</span>
      </div>,
    )

    expect(getComputedStyle(child).color).toBe('rgb(0, 0, 255)')
  })

  it('updates styles when a style object is mutated in place', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let boxStyle: { color?: string } = { color: 'rgb(255, 0, 0)' }

    root.render(<div mix={[css(boxStyle)]}>Box</div>)
    root.flush()
    let div = container.querySelector('div')
    invariant(div)
    expect(getComputedStyle(div).color).toBe('rgb(255, 0, 0)')

    boxStyle.color = 'rgb(0, 0, 255)'
    root.render(<div mix={[css(boxStyle)]}>Box</div>)
    root.flush()
    expect(getComputedStyle(div).color).toBe('rgb(0, 0, 255)')

    root.dispose()
    container.remove()
  })

  it('updates styles when a nested rule inside a shallowly frozen style object is mutated', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let childRule = { color: 'rgb(200, 10, 20)' }
    let frozenOuter = Object.freeze({ span: childRule })

    root.render(
      <div mix={css(frozenOuter)}>
        <span>Child</span>
      </div>,
    )
    root.flush()
    let span = container.querySelector('span')
    invariant(span)
    expect(getComputedStyle(span).color).toBe('rgb(200, 10, 20)')

    childRule.color = 'rgb(20, 10, 200)'
    root.render(
      <div mix={css(frozenOuter)}>
        <span>Child</span>
      </div>,
    )
    root.flush()
    expect(getComputedStyle(span).color).toBe('rgb(20, 10, 200)')

    root.dispose()
    container.remove()
  })

  it('differentiates lone-surrogate values when hashing flat styles', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let surrogateValue = '"\uD800"'
    let escapedValue = '"\\ud800"'

    root.render(
      <div>
        <span id="surrogate" mix={css({ content: surrogateValue })} />
        <span id="escaped" mix={css({ content: escapedValue })} />
      </div>,
    )
    root.flush()

    let surrogate = container.querySelector('#surrogate')
    let escaped = container.querySelector('#escaped')
    invariant(surrogate && escaped)
    expect(surrogate.className).toMatch(/rmxc-/)
    expect(escaped.className).toMatch(/rmxc-/)
    expect(surrogate.className).not.toBe(escaped.className)

    root.dispose()
    container.remove()
  })

  it('updates styles when an unfrozen style object is mutated in place and cloned on re-render', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let nested = { color: 'rgb(10, 20, 30)' }
    let style = { color: 'rgb(200, 10, 20)', '& span': nested }

    root.render(
      <div mix={css(style)}>
        <span>hi</span>
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    let span = container.querySelector('span')
    invariant(div && span)
    expect(getComputedStyle(div).color).toBe('rgb(200, 10, 20)')
    expect(getComputedStyle(span).color).toBe('rgb(10, 20, 30)')

    // Mutate in place, then pass a fresh clone with the mutated values.
    style.color = 'rgb(20, 10, 200)'
    nested.color = 'rgb(30, 140, 50)'
    root.render(
      <div mix={css({ ...style, '& span': { ...nested } })}>
        <span>hi</span>
      </div>,
    )
    root.flush()

    expect(getComputedStyle(div).color).toBe('rgb(20, 10, 200)')
    expect(getComputedStyle(span).color).toBe('rgb(30, 140, 50)')

    root.dispose()
    container.remove()
  })

  it('restores direct css class tracking when a child throws before host props patch', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)
    let errors: unknown[] = []
    root.addEventListener('error', (event) => errors.push(event.error))

    function Child(handle: Handle<{ fail: boolean }>) {
      return () => {
        if (handle.props.fail) throw new Error('child failed')
        return <span>ok</span>
      }
    }

    root.render(
      <div mix={css({ color: 'rgb(200, 10, 20)' })}>
        <Child fail={false} />
      </div>,
    )
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(errors).toHaveLength(0)
    expect(getComputedStyle(div).color).toBe('rgb(200, 10, 20)')

    // Update the host style on the same render a child throws before patchHostProps runs.
    root.render(
      <div mix={css({ color: 'rgb(20, 10, 200)' })}>
        <Child fail={true} />
      </div>,
    )
    root.flush()
    expect(errors).toHaveLength(1)

    // Retrying with the new style must still patch the DOM class to the new selector.
    root.render(
      <div mix={css({ color: 'rgb(20, 10, 200)' })}>
        <Child fail={false} />
      </div>,
    )
    root.flush()

    expect(getComputedStyle(div).color).toBe('rgb(20, 10, 200)')

    // Removing css() on a render where a child throws must still clear the DOM class on retry.
    root.render(
      <div>
        <Child fail={true} />
      </div>,
    )
    root.flush()
    expect(errors).toHaveLength(2)

    root.render(
      <div>
        <Child fail={false} />
      </div>,
    )
    root.flush()
    expect(div.className).toBe('')

    root.dispose()
    container.remove()
  })

  it('tolerates null or undefined style objects after a non-empty style', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    root.render(<div mix={css({ color: 'rgb(200, 10, 20)' })} />)
    root.flush()

    let div = container.querySelector('div')
    invariant(div)
    expect(div.className).toMatch(/rmxc-/)

    root.render(<div mix={css(null as never)} />)
    root.flush()
    expect(div.className).toBe('')

    root.dispose()
    container.remove()
  })
})

function countAdoptedRules(): number {
  let count = 0
  for (let sheet of document.adoptedStyleSheets) {
    for (let rule of sheet.cssRules) {
      if ('cssRules' in rule && rule.cssText.startsWith('@layer ')) {
        count += (rule as CSSGroupingRule).cssRules.length
      } else {
        count += 1
      }
    }
  }
  return count
}

function ruleTextPresent(text: string): boolean {
  return readAdoptedCssTexts().some((cssText) => cssText.includes(text))
}

function readAdoptedCssTexts(): string[] {
  let texts: string[] = []
  for (let sheet of document.adoptedStyleSheets) {
    let rules = Array.from(sheet.cssRules).map((rule) => rule.cssText)
    texts.push(rules.join('\n'))
  }
  return texts
}
