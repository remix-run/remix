import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import {
  createRoot,
  isAllowedHostPropName,
  normalizeAttributeName,
  normalizeCssValue,
  patchHostProps,
  sanitizeUrlAttribute,
  serializeStyleObject,
} from './vdom.ts'
import type { Handle } from './component.ts'
import { createElement } from './create-element.ts'
import { unsafeHTML } from './vnode.ts'

describe('isAllowedHostPropName', () => {
  it('blocks event prop names in every ASCII letter case', () => {
    expect(isAllowedHostPropName('onclick')).toBe(false)
    expect(isAllowedHostPropName('onClick')).toBe(false)
    expect(isAllowedHostPropName('OnClick')).toBe(false)
    expect(isAllowedHostPropName('oNclick')).toBe(false)
    expect(isAllowedHostPropName('ONCLICK')).toBe(false)
    expect(isAllowedHostPropName('on')).toBe(false)
  })

  it('keeps event names inside ordinary attribute names', () => {
    expect(isAllowedHostPropName('data-onclick')).toBe(true)
    expect(isAllowedHostPropName('aria-controls')).toBe(true)
    expect(isAllowedHostPropName('nonce')).toBe(true)
    expect(isAllowedHostPropName('className')).toBe(true)
  })

  it('blocks delimiters and reserved prop names', () => {
    expect(isAllowedHostPropName('')).toBe(false)
    expect(isAllowedHostPropName('__proto__')).toBe(false)
    expect(isAllowedHostPropName('outerHTML')).toBe(false)
    for (let character of ['\u0000', '\t', '\n', '\f', '\r', ' ', '"', "'", '/', '>', '=']) {
      expect(isAllowedHostPropName(`data${character}value`)).toBe(false)
    }
  })
})

describe('normalizeAttributeName', () => {
  it('does not leak Object.prototype keys as HTML attribute renames', () => {
    expect(normalizeAttributeName('constructor', false)).toBe('constructor')
    expect(normalizeAttributeName('toString', false)).toBe('tostring')
    expect(normalizeAttributeName('valueOf', false)).toBe('valueof')
  })

  it('normalizes SVG attributes while preserving canonical camelCase and kebab-case names', () => {
    expect(normalizeAttributeName('viewBox', true)).toBe('viewBox')
    expect(normalizeAttributeName('clipPathUnits', true)).toBe('clipPathUnits')
    expect(normalizeAttributeName('stdDeviation', true)).toBe('stdDeviation')
    expect(normalizeAttributeName('stroke-linecap', true)).toBe('stroke-linecap')
    expect(normalizeAttributeName('strokeLinecap', true)).toBe('stroke-linecap')
    expect(normalizeAttributeName('strokeWidth', true)).toBe('stroke-width')
    expect(normalizeAttributeName('stopColor', true)).toBe('stop-color')
    expect(normalizeAttributeName('whiteSpace', true)).toBe('white-space')
    expect(normalizeAttributeName('xlinkHref', true)).toBe('href')
    expect(normalizeAttributeName('xlink:href', true)).toBe('href')
    expect(normalizeAttributeName('xlink:Href', true)).toBe('href')
    expect(normalizeAttributeName('XLINK:HREF', true)).toBe('href')
    expect(normalizeAttributeName('xlinkHelper', true)).toBe('xlinkHelper')
    expect(normalizeAttributeName('xlinkTitle', true)).toBe('xlink:title')
    expect(normalizeAttributeName('xlinkActuate', true)).toBe('xlink:actuate')
    expect(normalizeAttributeName('xlinkArcrole', true)).toBe('xlink:arcrole')
    expect(normalizeAttributeName('xlinkRole', true)).toBe('xlink:role')
    expect(normalizeAttributeName('xlinkShow', true)).toBe('xlink:show')
    expect(normalizeAttributeName('xlinkType', true)).toBe('xlink:type')
    expect(normalizeAttributeName('xlink:title', true)).toBe('xlink:title')
    expect(normalizeAttributeName('className', true)).toBe('class')
    expect(normalizeAttributeName('xmlLang', true)).toBe('xml:lang')
    expect(normalizeAttributeName('xml:lang', true)).toBe('xml:lang')
    expect(normalizeAttributeName('xmlSpace', true)).toBe('xml:space')
    expect(normalizeAttributeName('xmlnsXlink', true)).toBe('xmlns:xlink')
  })

  it('sanitizes executable URL attributes case-insensitively', () => {
    for (let attr of ['HREF', 'Href', 'xlink:Href', 'XLINK:HREF', 'SRC', 'ACTION']) {
      expect(String(sanitizeUrlAttribute('a', attr, 'javascript:alert(1)'))).toContain(
        'blocked a javascript: URL',
      )
    }
  })
})

describe('inline style normalization parity', () => {
  it('applies identical unitless and px rules on client and server', () => {
    let styles = {
      borderInlineWidth: 2,
      gridGap: 8,
      aspectRatio: 1.5,
      opacity: 0.5,
      '-webkit-border-radius': 4,
      '--gap': 12,
    }
    let serialized = serializeStyleObject(styles)
    expect(serialized).toContain('border-inline-width: 2px;')
    expect(serialized).toContain('grid-gap: 8px;')
    expect(serialized).toContain('aspect-ratio: 1.5;')
    expect(serialized).toContain('opacity: 0.5;')
    expect(serialized).toContain('-webkit-border-radius: 4px;')
    expect(serialized).toContain('--gap: 12;')

    let div = document.createElement('div')
    patchHostProps({}, { style: styles }, div)
    expect(div.style.borderInlineWidth).toBe('2px')
    expect(div.style.getPropertyValue('gap') || div.style.getPropertyValue('grid-gap')).toBe('8px')
    expect(div.style.aspectRatio).toBe('1.5 / 1')
    expect(div.style.opacity).toBe('0.5')
    expect(div.style.getPropertyValue('--gap')).toBe('12')

    expect(normalizeCssValue('webkit-line-clamp', 2)).toBe('2')
    expect(normalizeCssValue('WebkitLineClamp', 2)).toBe('2')
  })

  it('ignores reserved CSSStyleDeclaration members in style objects', () => {
    let div = document.createElement('div')
    patchHostProps(
      {},
      { style: { color: 'red', cssText: 'margin: 0', length: 1, setProperty: 'nope' } },
      div,
    )
    expect(div.style.color).toBe('red')
    expect(div.style.margin).toBe('')
    expect(typeof div.style.setProperty).toBe('function')
  })

  it('ignores inherited enumerable properties when serializing style objects', () => {
    let inherited = Object.create({ color: 'red' })
    inherited.backgroundColor = 'blue'
    expect(serializeStyleObject(inherited)).toBe('background-color: blue;')
  })

  it('falls back to style attribute on non-HTML/SVG elements', () => {
    let customNsEl = document.createElementNS('http://example.com/ns', 'box')
    patchHostProps({}, { style: { color: 'red', marginTop: 4 } }, customNsEl)
    expect(customNsEl.getAttribute('style')).toBe('color: red; margin-top: 4px;')
  })
})

describe('unsafeHTML brand integrity', () => {
  it('exposes no enumerable or symbol properties that can forge a brand', () => {
    let value = unsafeHTML('<b>ok</b>')
    expect(Object.keys(value)).toEqual([])
    expect(Object.getOwnPropertySymbols(value)).toEqual([])
  })
})

describe('patchHostProps direct HTML string attribute fast path', () => {
  it('sets, updates, and removes data-*, aria-*, role, tabIndex, and id cleanly', () => {
    let div = document.createElement('div')
    let initial = {
      'data-slot': 'tabs-tab',
      'aria-selected': 'true',
      role: 'tab',
      tabIndex: '0',
      id: 'tab-1',
    }
    patchHostProps({}, initial, div)
    expect(div.getAttribute('data-slot')).toBe('tabs-tab')
    expect(div.getAttribute('aria-selected')).toBe('true')
    expect(div.getAttribute('role')).toBe('tab')
    expect(div.getAttribute('tabindex')).toBe('0')
    expect(div.tabIndex).toBe(0)
    expect(div.id).toBe('tab-1')

    let updated = {
      'data-slot': 'tabs-tab',
      'aria-selected': 'false',
      role: 'tab',
      tabIndex: '-1',
      id: 'tab-2',
    }
    patchHostProps(initial, updated, div)
    expect(div.getAttribute('aria-selected')).toBe('false')
    expect(div.getAttribute('tabindex')).toBe('-1')
    expect(div.tabIndex).toBe(-1)
    expect(div.id).toBe('tab-2')

    patchHostProps(updated, {}, div)
    expect(div.hasAttribute('data-slot')).toBe(false)
    expect(div.hasAttribute('aria-selected')).toBe(false)
    expect(div.hasAttribute('role')).toBe(false)
    expect(div.hasAttribute('tabindex')).toBe(false)
    expect(div.hasAttribute('id')).toBe(false)
  })

  it('still blocks unsafe data-* attribute names containing delimiters', () => {
    let div = document.createElement('div')
    patchHostProps({}, { 'data-bad name': '1', 'data-ok': '2' }, div)
    expect(div.getAttribute('data-ok')).toBe('2')
    expect(div.getAttributeNames()).toEqual(['data-ok'])
  })

  it('sets and removes id on a form even when a child control is named id', () => {
    let form = document.createElement('form')
    let input = document.createElement('input')
    input.name = 'id'
    form.appendChild(input)

    patchHostProps({}, { id: 'settings-form' }, form)
    expect(form.getAttribute('id')).toBe('settings-form')

    patchHostProps({ id: 'settings-form' }, {}, form)
    expect(form.hasAttribute('id')).toBe(false)

    // Hydrating mismatch on the slow path also sets the attribute instead of assigning the shadowed form property.
    form.setAttribute('id', 'stale-form')
    patchHostProps({}, { id: 'hydrated-form' }, form, false, true)
    expect(form.getAttribute('id')).toBe('hydrated-form')
  })

  it('keeps externally set attributes when a prop stays undefined or null across updates', () => {
    let div = document.createElement('div')
    div.setAttribute('data-x', 'browser-owned')
    div.setAttribute('aria-label', 'custom')
    div.setAttribute('title', 'tooltip')
    div.setAttribute('style', 'color: red;')

    patchHostProps(
      { 'data-x': undefined, 'aria-label': null, title: undefined, style: null },
      { 'data-x': undefined, 'aria-label': null, title: undefined, style: null },
      div,
    )
    expect(div.getAttribute('data-x')).toBe('browser-owned')
    expect(div.getAttribute('aria-label')).toBe('custom')
    expect(div.getAttribute('title')).toBe('tooltip')
    expect(div.getAttribute('style')).toBe('color: red;')

    // Transitioning between nullish values or omitting a previously nullish prop also leaves DOM untouched.
    patchHostProps(
      { 'data-x': undefined, 'aria-label': null, title: null },
      { 'data-x': null, 'aria-label': undefined },
      div,
    )
    expect(div.getAttribute('data-x')).toBe('browser-owned')
    expect(div.getAttribute('aria-label')).toBe('custom')
    expect(div.getAttribute('title')).toBe('tooltip')

    let button = document.createElement('button')
    button.disabled = true
    patchHostProps({ disabled: undefined }, { disabled: undefined }, button)
    expect(button.disabled).toBe(true)

    let svgUse = document.createElementNS('http://www.w3.org/2000/svg', 'use')
    svgUse.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '#icon')
    patchHostProps({ 'xlink:href': undefined }, { 'xlink:href': undefined }, svgUse, true)
    expect(svgUse.getAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe('#icon')
  })

  it('still removes attributes when a defined prop transitions to undefined, null, or omitted', () => {
    let div = document.createElement('div')
    patchHostProps({}, { 'data-a': '1', 'data-b': '2', 'data-c': '3', title: 'hi' }, div)
    expect(div.getAttribute('data-a')).toBe('1')
    expect(div.getAttribute('data-b')).toBe('2')
    expect(div.getAttribute('data-c')).toBe('3')
    expect(div.getAttribute('title')).toBe('hi')

    patchHostProps(
      { 'data-a': '1', 'data-b': '2', 'data-c': '3', title: 'hi' },
      { 'data-a': undefined, 'data-b': null, title: undefined },
      div,
    )
    expect(div.hasAttribute('data-a')).toBe(false)
    expect(div.hasAttribute('data-b')).toBe(false)
    expect(div.hasAttribute('data-c')).toBe(false)
    expect(div.hasAttribute('title')).toBe(false)
  })

  it('keeps an externally set attribute across component re-renders when prop stays undefined or null', (t) => {
    let container = document.createElement('div')
    let root = createRoot(container)
    t.after(() => root.dispose())

    let propValue: string | null | undefined = undefined
    let update = () => {}

    function Box(handle: Handle) {
      update = () => {
        void handle.update()
      }
      return () => createElement('div', { id: 'box', 'data-x': propValue })
    }

    root.render(createElement(Box, {}))
    root.flush()

    let box = container.querySelector('#box')!
    box.setAttribute('data-x', 'set by browser code')

    update()
    root.flush()
    expect(box.getAttribute('data-x')).toBe('set by browser code')

    propValue = null
    update()
    root.flush()
    expect(box.getAttribute('data-x')).toBe('set by browser code')

    // Once the component sets a value and later clears it, the attribute is removed.
    propValue = 'rendered'
    update()
    root.flush()
    expect(box.getAttribute('data-x')).toBe('rendered')

    propValue = undefined
    update()
    root.flush()
    expect(box.hasAttribute('data-x')).toBe(false)
  })

  it('keeps input value/checked on repeated null while still clearing on undefined -> null', () => {
    let input = document.createElement('input')
    input.value = 'typed'
    patchHostProps({ value: null }, { value: null }, input)
    expect(input.value).toBe('typed')

    patchHostProps({ value: undefined }, { value: null }, input)
    expect(input.value).toBe('')

    let checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    checkbox.checked = true
    patchHostProps({ checked: null }, { checked: null }, checkbox)
    expect(checkbox.checked).toBe(true)

    patchHostProps({ checked: undefined }, { checked: null }, checkbox)
    expect(checkbox.checked).toBe(false)
  })
})
