import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { createRoot } from '../runtime/vdom.ts'
import { invariant } from '../runtime/vnode.ts'
import { createMixin } from '../runtime/mixins/mixin.ts'
import type { MixinBeforeRemoveEvent } from '../runtime/mixins/mixin.ts'
import { clientStyleCache, css } from './css-mixin.ts'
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

  it('supports keyframes and nested media rules', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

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

  it('drops cached rule text when the last element releases a client-only rule', () => {
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    root.render(
      <section>
        <div mix={css({ width: '31px' })} />
        <div mix={css({ width: '31px' })} />
      </section>,
    )
    root.flush()
    expect(hasCachedRule({ width: '31px' })).toBe(true)

    // The second element still holds the first rule.
    root.render(
      <section>
        <div mix={css({ width: '32px' })} />
        <div mix={css({ width: '31px' })} />
      </section>,
    )
    root.flush()
    expect(hasCachedRule({ width: '31px' })).toBe(true)
    expect(hasCachedRule({ width: '32px' })).toBe(true)

    root.render(
      <section>
        <div mix={css({ width: '32px' })} />
        <div mix={css({ width: '32px' })} />
      </section>,
    )
    root.flush()
    expect(hasCachedRule({ width: '31px' })).toBe(false)
    expect(hasCachedRule({ width: '32px' })).toBe(true)

    root.render(null)
    root.flush()
    expect(hasCachedRule({ width: '32px' })).toBe(false)

    root.dispose()
    container.remove()
  })

  it('drops cached rule text for css applied alongside another mixin', () => {
    // A mixin without a direct path sends css through the mixin runtime instead.
    let other = createMixin<Element>(() => {})
    let container = document.createElement('div')
    document.body.appendChild(container)
    let root = createRoot(container)

    root.render(<div mix={[css({ width: '41px' }), other()]} />)
    root.flush()
    expect(hasCachedRule({ width: '41px' })).toBe(true)

    root.render(<div mix={[css({ width: '42px' }), other()]} />)
    root.flush()
    expect(hasCachedRule({ width: '41px' })).toBe(false)
    expect(hasCachedRule({ width: '42px' })).toBe(true)

    root.render(null)
    root.flush()
    expect(hasCachedRule({ width: '42px' })).toBe(false)

    root.dispose()
    container.remove()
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
})

function hasCachedRule(styles: object): boolean {
  return clientStyleCache.has(JSON.stringify(styles))
}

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
