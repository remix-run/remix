import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { normalizeCssValue } from '../runtime/vdom.ts'
import { processStyleClass } from '../style/css-mixin.ts'
import type { CSSProps } from '../style/css-mixin.ts'

describe('processStyleClass', () => {
  it('returns class selectors and css text', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass({ color: 'red', fontSize: '16px' }, cache)

    expect(result.selector).toMatch(/^rmxc-/)
    expect(result.css).toContain(`.${result.selector}`)
    expect(result.css).toContain('color: red')
    expect(result.css).toContain('font-size: 16px')
  })

  it('deduplicates identical style objects', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let first = processStyleClass({ color: 'red', '&:hover': { color: 'blue' } }, cache)
    let second = processStyleClass({ color: 'red', '&:hover': { color: 'blue' } }, cache)

    expect(first.selector).toBe(second.selector)
    expect(first.css).toBe(second.css)
  })

  it('deduplicates omitted and undefined style properties', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let first = processStyleClass(
      { color: 'red', backgroundColor: undefined, '&:hover': undefined },
      cache,
    )
    let second = processStyleClass({ color: 'red' }, cache)

    expect(first.selector).toBe(second.selector)
    expect(first.css).toBe(second.css)
    expect(cache.size).toBe(1)
  })

  it('reuses generated rules across separate style collectors and without a collector', () => {
    let firstCollector = new Map<string, { selector: string; css: string }>()
    let secondCollector = new Map<string, { selector: string; css: string }>()
    let key = JSON.stringify({ color: 'teal', padding: 4 })

    let first = processStyleClass({ color: 'teal', padding: 4 }, firstCollector)
    let second = processStyleClass({ color: 'teal', padding: 4 }, secondCollector)
    let withoutCollector = processStyleClass({ color: 'teal', padding: 4 })

    expect(second).toBe(first)
    expect(withoutCollector).toBe(first)
    expect(firstCollector.get(key)).toBe(first)
    expect(secondCollector.get(key)).toBe(first)
  })

  it('caches deeply frozen style objects in the WeakMap across shared-cache evictions and records them in each collector', () => {
    let frozen = Object.freeze({
      color: 'rebeccapurple',
      padding: 6,
      '&:hover': Object.freeze({ color: 'mediumpurple' }),
    })
    let key = JSON.stringify(frozen)
    let firstCollector = new Map<string, { selector: string; css: string }>()
    let secondCollector = new Map<string, { selector: string; css: string }>()

    let first = processStyleClass(frozen, firstCollector)
    // Evict the serialized entry from the shared LRU so only the WeakMap can serve the hit.
    for (let index = 0; index < 2000; index++) {
      processStyleClass({ counterReset: `frozen-evict-${index}` })
    }
    let second = processStyleClass(frozen, secondCollector)

    expect(second).toBe(first)
    expect(firstCollector.get(key)).toBe(first)
    expect(secondCollector.get(key)).toBe(first)
  })

  it('does not WeakMap-cache shallowly frozen objects, getters, or objects with toJSON', () => {
    let hover = { color: 'crimson' }
    let shallowFrozen = Object.freeze({ '&:hover': hover })
    let firstNested = processStyleClass(shallowFrozen, new Map())
    hover.color = 'dodgerblue'
    let secondNested = processStyleClass(shallowFrozen, new Map())

    expect(secondNested.selector).not.toBe(firstNested.selector)
    expect(secondNested.css).toContain('color: dodgerblue;')
    expect(secondNested.css).not.toContain('crimson')

    let themeColor = 'forestgreen'
    let withGetter = Object.freeze({
      get color() {
        return themeColor
      },
    })
    let firstGetter = processStyleClass(withGetter, new Map())
    themeColor = 'goldenrod'
    let secondGetter = processStyleClass(withGetter, new Map())

    expect(secondGetter.selector).not.toBe(firstGetter.selector)
    expect(secondGetter.css).toContain('color: goldenrod;')

    let jsonColor = 'slateblue'
    let withToJson = Object.freeze({
      color: 'ignored',
      toJSON() {
        return { color: jsonColor }
      },
    }) as unknown as CSSProps
    let firstJson = processStyleClass(withToJson, new Map())
    jsonColor = 'tomato'
    let secondJson = processStyleClass(withToJson, new Map())

    expect(secondJson.selector).not.toBe(firstJson.selector)
  })

  it('generates a new rule after an unfrozen style object is mutated in place', () => {
    let styles: CSSProps = { color: 'olive' }
    let first = processStyleClass(styles, new Map())
    styles.color = 'navy'
    let second = processStyleClass(styles, new Map())

    expect(second.selector).not.toBe(first.selector)
    expect(second.css).toContain('color: navy;')
    expect(second.css).not.toContain('olive')
  })

  it('reuses rules from the per-render collector even when a single render exceeds the shared cache limit', () => {
    let collector = new Map<string, { selector: string; css: string }>()
    let firstPass = []
    for (let index = 0; index < 2100; index++) {
      firstPass.push(processStyleClass({ zIndex: index }, collector))
    }

    for (let index = 0; index < 2100; index++) {
      expect(processStyleClass({ zIndex: index }, collector)).toBe(firstPass[index])
    }
    expect(collector.size).toBe(2100)
  })

  it('bypasses the shared cache for oversized styles while deduplicating within one collector', () => {
    let largeStyle: CSSProps = {
      backgroundImage: `url("data:image/svg+xml,${'a'.repeat(5000)}")`,
    }
    let collector = new Map<string, { selector: string; css: string }>()

    let first = processStyleClass(largeStyle, collector)
    let sameCollector = processStyleClass(largeStyle, collector)
    let nextCollector = processStyleClass(largeStyle, new Map())

    expect(sameCollector).toBe(first)
    expect(nextCollector).not.toBe(first)
    expect(nextCollector).toEqual(first)
  })

  it('evicts the least recently used rules past 2,000 entries while keeping recently used rules', () => {
    let kept = processStyleClass({ color: 'maroon', borderWidth: 1 })
    let evicted = processStyleClass({ color: 'coral', borderWidth: 1 })

    for (let index = 0; index < 2000; index++) {
      if (index === 1000) {
        expect(processStyleClass({ color: 'maroon', borderWidth: 1 })).toBe(kept)
      }
      processStyleClass({ tabSize: index })
    }

    expect(processStyleClass({ color: 'maroon', borderWidth: 1 })).toBe(kept)
    let regenerated = processStyleClass({ color: 'coral', borderWidth: 1 })
    expect(regenerated).not.toBe(evicted)
    expect(regenerated).toEqual(evicted)
  })

  it('keeps declaration order for the same properties written in a different order', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    processStyleClass({ margin: 0, marginTop: '5px' }, cache)
    let reordered = processStyleClass({ marginTop: '5px', margin: 0 }, cache)

    expect(reordered.css).toContain('margin-top: 5px;\n  margin: 0;')
  })

  it('returns empty selector/css for empty objects', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass({}, cache)
    expect(result.selector).toBe('')
    expect(result.css).toBe('')
  })

  it('only appends px to numeric values of length properties', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass({ webkitLineClamp: 4, flex: 1, marginTop: 4 }, cache)

    expect(result.css).toContain('  -webkit-line-clamp: 4;')
    expect(result.css).toContain('flex: 1;')
    expect(result.css).toContain('margin-top: 4px;')
  })

  it('keeps custom property names as written', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass({ '--gapSize': 4 }, cache)

    expect(result.css).toContain('--gapSize: 4;')
  })

  it('preserves numeric values in nested rules and keyframes', () => {
    let result = processStyleClass(
      {
        animation: 2,
        borderImage: 3,
        ':hover': { maskBorderWidth: 1.5, marginTop: 4 },
        '@media print': { bookmarkLevel: 2, floatDefer: -1 },
        '@keyframes threshold': {
          from: { shapeImageThreshold: 0.25 },
          to: { shapeImageThreshold: 0.75 },
        },
      },
      new Map(),
    )
    let css = result.css.replace(/\s+/g, ' ')

    expect(css).toContain('animation: 2;')
    expect(css).toContain('border-image: 3;')
    expect(css).toContain(':hover { mask-border-width: 1.5; margin-top: 4px; }')
    expect(css).toContain('bookmark-level: 2; float-defer: -1;')
    expect(css).toContain(
      '@keyframes threshold { from { shape-image-threshold: 0.25; } to { shape-image-threshold: 0.75; } }',
    )
  })

  it('drops non-finite numbers', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass({ color: 'red', width: Number.NaN, height: Infinity }, cache)

    expect(result.css).toContain('color: red;')
    expect(result.css).not.toContain('width')
    expect(result.css).not.toContain('height')
  })

  it('keeps nested selectors and media queries', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass(
      {
        color: 'black',
        ':hover': { color: 'red' },
        '& div': {
          color: 'green',
          '& p': { color: 'blue' },
          '@media (hover: hover)': {
            '& a': { color: 'purple' },
          },
        },
        '@media (min-width: 768px)': {
          fontSize: '16px',
        },
      },
      cache,
    )

    let css = result.css.replace(/\s+/g, ' ')

    expect(css).toContain(':hover { color: red; }')
    expect(css).toContain(
      '& div { color: green; & p { color: blue; } @media (hover: hover) { & a { color: purple; } } }',
    )
    expect(result.css).toContain('@media (min-width: 768px)')
    expect(result.css).toContain('font-size: 16px')
    expect(result.css).not.toContain('[object Object]')
  })

  it('renders nested rule keys that do not start with &, @, :, [ or . as nested rules', () => {
    let cache = new Map<string, { selector: string; css: string }>()
    let result = processStyleClass(
      {
        color: 'black',
        'ul:hover &': { color: 'red' },
        'ul:has(> li:hover) > li > &': {
          color: 'blue',
          'span + &': { fontWeight: 'bold' },
        },
        '* > &': { opacity: 0.5 },
        'ul:disabled &': undefined,
      },
      cache,
    )

    let css = result.css.replace(/\s+/g, ' ')

    expect(css).toContain('ul:hover & { color: red; }')
    expect(css).toContain(
      'ul:has(> li:hover) > li > & { color: blue; span + & { font-weight: bold; } }',
    )
    expect(css).toContain('* > & { opacity: 0.5; }')
    expect(css).not.toContain('[object Object]')
    expect(css).not.toContain('ul:disabled')
  })

  it('emits descriptor at-rules before the class and nests conditional and scoping rules', () => {
    let result = processStyleClass(
      {
        '@property --angle': { syntax: "'<angle>'", inherits: 'false', initialValue: '0deg' },
        '@font-palette-values --example': { fontFamily: 'Example', basePalette: 1 },
        '@page :first': {
          size: 'A4',
          '@top-center': { content: '"Title"' },
        },
        '@function --negate(--value)': {
          result: 'calc(-1 * var(--value))',
          '@media (width > 600px)': { result: 'var(--value)' },
        },
        animation: 'spin 1s linear infinite',
        '@media (min-width: 768px)': { fontSize: '16px' },
        '@supports (display: grid)': { display: 'grid' },
        '@container (min-width: 300px)': { padding: 12 },
        '@layer overrides': { color: 'blue' },
        '@scope (.card)': { color: 'green' },
        '@starting-style': { opacity: 0 },
      },
      new Map(),
    )

    let selector = `.${result.selector}`
    expect(result.css).toBe(
      [
        `@property --angle {`,
        `  syntax: '<angle>';`,
        `  inherits: false;`,
        `  initial-value: 0deg;`,
        `}`,
        `@font-palette-values --example {`,
        `  font-family: Example;`,
        `  base-palette: 1;`,
        `}`,
        `@page :first {`,
        `  size: A4;`,
        `  @top-center {`,
        `    content: "Title";`,
        `  }`,
        `}`,
        `@function --negate(--value) {`,
        `  result: calc(-1 * var(--value));`,
        `  @media (width > 600px) {`,
        `    result: var(--value);`,
        `  }`,
        `}`,
        `${selector} {`,
        `  animation: spin 1s linear infinite;`,
        `}`,
        `@media (min-width: 768px) {`,
        `  ${selector} {`,
        `    font-size: 16px;`,
        `  }`,
        `}`,
        `@supports (display: grid) {`,
        `  ${selector} {`,
        `    display: grid;`,
        `  }`,
        `}`,
        `@container (min-width: 300px) {`,
        `  ${selector} {`,
        `    padding: 12px;`,
        `  }`,
        `}`,
        `@layer overrides {`,
        `  ${selector} {`,
        `    color: blue;`,
        `  }`,
        `}`,
        `@scope (.card) {`,
        `  ${selector} {`,
        `    color: green;`,
        `  }`,
        `}`,
        `@starting-style {`,
        `  ${selector} {`,
        `    opacity: 0;`,
        `  }`,
        `}`,
      ].join('\n'),
    )
  })
})

describe('normalizeCssValue', () => {
  it('appends px to numeric length values', () => {
    expect(normalizeCssValue('marginTop', 4)).toBe('4px')
    expect(normalizeCssValue('width', 1.5)).toBe('1.5px')
  })

  it('keeps line-clamp unitless in every spelling', () => {
    expect(normalizeCssValue('lineClamp', 4)).toBe('4')
    expect(normalizeCssValue('webkitLineClamp', 4)).toBe('4')
    expect(normalizeCssValue('WebkitLineClamp', 4)).toBe('4')
    expect(normalizeCssValue('-webkit-line-clamp', 4)).toBe('4')
  })

  it('keeps other unitless properties unitless', () => {
    expect(normalizeCssValue('flex', 1)).toBe('1')
    expect(normalizeCssValue('msFlex', 1)).toBe('1')
    expect(normalizeCssValue('scale', 2)).toBe('2')
    expect(normalizeCssValue('animationIterationCount', 3)).toBe('3')
    expect(normalizeCssValue('tabSize', 4)).toBe('4')
    expect(normalizeCssValue('strokeWidth', 2)).toBe('2')
    expect(normalizeCssValue('fillOpacity', 0.5)).toBe('0.5')
  })

  it('uses the unitless branch of numeric shorthands', () => {
    expect(normalizeCssValue('animation', 2)).toBe('2')
    expect(normalizeCssValue('WebkitAnimation', 0.5)).toBe('0.5')
    expect(normalizeCssValue('borderImage', 3)).toBe('3')
    expect(normalizeCssValue('maskBorder', 0.5)).toBe('0.5')
    expect(normalizeCssValue('webkitMaskBoxImage', 3)).toBe('3')
  })

  it('keeps mask slices and border-width multipliers unitless', () => {
    expect(normalizeCssValue('maskBorderOutset', 1.5)).toBe('1.5')
    expect(normalizeCssValue('mask-border-slice', 2.5)).toBe('2.5')
    expect(normalizeCssValue('maskBorderWidth', 3.5)).toBe('3.5')
    expect(normalizeCssValue('WebkitMaskBoxImageOutset', 1.5)).toBe('1.5')
    expect(normalizeCssValue('webkitMaskBoxImageSlice', 2.5)).toBe('2.5')
    expect(normalizeCssValue('-webkit-mask-box-image-width', 3.5)).toBe('3.5')
  })

  it('keeps text and layout counts unitless', () => {
    expect(normalizeCssValue('hyphenateLimitChars', 6)).toBe('6')
    expect(normalizeCssValue('hyphenate-limit-lines', 2)).toBe('2')
    expect(normalizeCssValue('msHyphenateLimitChars', 6)).toBe('6')
    expect(normalizeCssValue('-ms-hyphenate-limit-lines', 2)).toBe('2')
    expect(normalizeCssValue('columnSpan', 2)).toBe('2')
    expect(normalizeCssValue('flexLineCount', 3)).toBe('3')
    expect(normalizeCssValue('maxLines', 4)).toBe('4')
  })

  it('keeps shape thresholds and reading order unitless', () => {
    expect(normalizeCssValue('shapeImageThreshold', 0.5)).toBe('0.5')
    expect(normalizeCssValue('reading-order', -2)).toBe('-2')
  })

  it('keeps paged-media and speech numbers unitless', () => {
    expect(normalizeCssValue('bookmarkLevel', 2)).toBe('2')
    expect(normalizeCssValue('float-defer', -1)).toBe('-1')
    expect(normalizeCssValue('voiceBalance', -0.5)).toBe('-0.5')
  })

  it('keeps font ratios and math depth unitless', () => {
    expect(normalizeCssValue('fontSizeAdjust', 0.5)).toBe('0.5')
    expect(normalizeCssValue('initialLetter', 2.5)).toBe('2.5')
    expect(normalizeCssValue('mathDepth', -1)).toBe('-1')
  })

  it('keeps the legacy Mozilla broken-image flag unitless', () => {
    expect(normalizeCssValue('MozForceBrokenImageIcon', 1)).toBe('1')
    expect(normalizeCssValue('-moz-force-broken-image-icon', 1)).toBe('1')
  })

  it('keeps every audited numeric property unitless with or without a vendor prefix', () => {
    let properties = [
      'animation',
      'animation-iteration-count',
      'aspect-ratio',
      'base-palette',
      'bookmark-level',
      'border-image',
      'border-image-outset',
      'border-image-slice',
      'border-image-width',
      'box-flex',
      'box-flex-group',
      'box-ordinal-group',
      'column-count',
      'column-span',
      'columns',
      'flex',
      'flex-grow',
      'flex-line-count',
      'flex-negative',
      'flex-order',
      'flex-positive',
      'flex-shrink',
      'float-defer',
      'font-size-adjust',
      'font-weight',
      'force-broken-image-icon',
      'grid-area',
      'grid-column',
      'grid-column-end',
      'grid-column-span',
      'grid-column-start',
      'grid-row',
      'grid-row-end',
      'grid-row-span',
      'grid-row-start',
      'hyphenate-limit-chars',
      'hyphenate-limit-lines',
      'initial-letter',
      'line-clamp',
      'line-height',
      'mask-border',
      'mask-border-outset',
      'mask-border-slice',
      'mask-border-width',
      'mask-box-image',
      'mask-box-image-outset',
      'mask-box-image-slice',
      'mask-box-image-width',
      'math-depth',
      'max-lines',
      'opacity',
      'order',
      'orphans',
      'reading-order',
      'scale',
      'shape-image-threshold',
      'tab-size',
      'voice-balance',
      'widows',
      'z-index',
      'zoom',
      'fill-opacity',
      'flood-opacity',
      'stop-opacity',
      'stroke-dasharray',
      'stroke-dashoffset',
      'stroke-miterlimit',
      'stroke-opacity',
      'stroke-width',
    ]

    for (let property of properties) {
      expect(normalizeCssValue(property, 2)).toBe('2')
      for (let prefix of ['-webkit-', '-moz-', '-ms-', '-o-']) {
        expect(normalizeCssValue(prefix + property, 2)).toBe('2')
      }
      expect(normalizeCssValue(`${property}-x`, 2)).toBe('2px')
      expect(normalizeCssValue(`x-${property}`, 2)).toBe('2px')
      expect(normalizeCssValue(`-khtml-${property}`, 2)).toBe('2px')
    }
  })

  it('appends px to properties that only resemble numeric properties', () => {
    for (let property of ['flex-basis', 'grid', 'grid-gap', 'column-gap', 'border-width', 'size']) {
      expect(normalizeCssValue(property, 2)).toBe('2px')
    }
  })

  it('preserves explicit units and multi-part values', () => {
    expect(normalizeCssValue('maskBorderWidth', '3px')).toBe('3px')
    expect(normalizeCssValue('animationDuration', '200ms')).toBe('200ms')
    expect(normalizeCssValue('rotate', '45deg')).toBe('45deg')
    expect(normalizeCssValue('shapeImageThreshold', '50%')).toBe('50%')
    expect(normalizeCssValue('hyphenateLimitChars', '6 3 2')).toBe('6 3 2')
    expect(normalizeCssValue('animation', '200ms ease-in 2 slide')).toBe('200ms ease-in 2 slide')
  })

  it('leaves zero, strings, and custom properties untouched', () => {
    expect(normalizeCssValue('marginTop', 0)).toBe('0')
    expect(normalizeCssValue('marginTop', '4em')).toBe('4em')
    expect(normalizeCssValue('--gap', 4)).toBe('4')
  })
})
