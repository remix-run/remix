import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { html, isSafeHtml } from './safe-html.ts'

describe('html', () => {
  it('returns a SafeHtml value', () => {
    let value = html`<h1>Hello</h1>`
    assert.equal(isSafeHtml(value), true)
    assert.equal(String(value), '<h1>Hello</h1>')
  })

  it('escapes all HTML special characters', () => {
    let attr = `"a" & 'b'`
    let body = `<script>alert("1") & '2'</script>`
    let value = html`<p title="${attr}">${body}</p>`
    assert.equal(
      String(value),
      '<p title="&quot;a&quot; &amp; &#39;b&#39;">&lt;script&gt;alert(&quot;1&quot;) &amp; &#39;2&#39;&lt;/script&gt;</p>',
    )
  })

  it('escapes all five HTML entities at boundaries and consecutively', () => {
    let value = html`<div data-x="${`&<>"'a&b"c'd<e>`}">${'plain text'}</div>`
    assert.equal(
      String(value),
      '<div data-x="&amp;&lt;&gt;&quot;&#39;a&amp;b&quot;c&#39;d&lt;e&gt;">plain text</div>',
    )
  })

  it('preserves nested SafeHtml fragments without double-escaping', () => {
    let inner = html`<b>${'A & B'}</b>`
    let raw = html.raw`<i>World</i>`
    let value = html`<h1>${inner} ${raw}</h1>`
    assert.equal(String(value), '<h1><b>A &amp; B</b> <i>World</i></h1>')
  })

  it('flattens nested arrays while escaping untrusted items and preserving SafeHtml', () => {
    let items = [
      '<li>',
      [html`<b>${'A & B'}</b>`, null, undefined, 0],
      html.raw`<i>ok</i>`,
      '</li>',
    ]
    // oxfmt-ignore
    let value = html`<ul>${items}</ul>`
    assert.equal(String(value), '<ul>&lt;li&gt;<b>A &amp; B</b>0<i>ok</i>&lt;/li&gt;</ul>')
  })

  it('flattens nested arrays and sparse arrays', () => {
    let sparse = new Array(3)
    sparse[0] = '<a>'
    sparse[2] = html`<span>${'b&c'}</span>`
    let value = html`<div>${[sparse, ['<d>']]}</div>`
    assert.equal(String(value), '<div>&lt;a&gt;<span>b&amp;c</span>&lt;d&gt;</div>')
  })

  it('handles numbers, booleans, and empty strings', () => {
    let value = html`<div>${0} ${42} ${true} ${false} [${''}]</div>`
    assert.equal(String(value), '<div>0 42 true false []</div>')
  })

  it('omits null and undefined', () => {
    let value = html`<div>${null}${undefined}</div>`
    assert.equal(String(value), '<div></div>')
  })

  it('coerces and escapes non-primitive values at runtime', () => {
    let custom = {
      toString() {
        return '<img onerror="alert(1)">'
      },
    }
    // @ts-expect-error - Testing runtime coercion of non-primitive values
    let value = html`<div>${custom}</div>`
    assert.equal(String(value), '<div>&lt;img onerror=&quot;alert(1)&quot;&gt;</div>')
  })

  it('throws a TypeError when not used as a template tag', () => {
    assert.throws(
      () => {
        // @ts-expect-error - Testing runtime behavior
        html('<div>test</div>')
      },
      { name: 'TypeError', message: 'html must be used as a template tag' },
    )
    assert.throws(
      () => {
        // @ts-expect-error - Testing runtime behavior with plain array lacking raw
        html(['<div>test</div>'])
      },
      { name: 'TypeError', message: 'html must be used as a template tag' },
    )
  })
})

describe('html.raw', () => {
  it('returns a SafeHtml value without escaping interpolated strings', () => {
    let attr = `"a" & 'b'`
    let dangerous = '<script>alert("XSS")</script>'
    let value = html.raw`<div data-x=${attr}>${dangerous}</div>`
    assert.equal(isSafeHtml(value), true)
    assert.equal(String(value), `<div data-x="a" & 'b'><script>alert("XSS")</script></div>`)
  })

  it('preserves nested SafeHtml fragments', () => {
    let escaped = html`<b>${'A & B'}</b>`
    let raw = html.raw`<i>icon</i>`
    let value = html.raw`<div>${escaped} ${raw}</div>`
    assert.equal(String(value), '<div><b>A &amp; B</b> <i>icon</i></div>')
  })

  it('flattens nested arrays without escaping', () => {
    let nested = [
      ['<li>A</li>', null],
      [undefined, '<li>B</li>', html`<li>${'C & D'}</li>`],
    ]
    // oxfmt-ignore
    let value = html.raw`<ul>${nested}</ul>`
    assert.equal(String(value), '<ul><li>A</li><li>B</li><li>C &amp; D</li></ul>')
  })

  it('handles numbers, booleans, and empty strings', () => {
    let value = html.raw`<div>${0} ${42} ${true} ${false} [${''}]</div>`
    assert.equal(String(value), '<div>0 42 true false []</div>')
  })

  it('omits null and undefined', () => {
    let value = html.raw`<div>${null}${undefined}</div>`
    assert.equal(String(value), '<div></div>')
  })

  it('coerces non-primitive values without escaping at runtime', () => {
    let custom = {
      toString() {
        return '<b>raw</b>'
      },
    }
    // @ts-expect-error - Testing runtime coercion of non-primitive values
    let value = html.raw`<div>${custom}</div>`
    assert.equal(String(value), '<div><b>raw</b></div>')
  })

  it('throws a TypeError when not used as a template tag', () => {
    assert.throws(
      () => {
        // @ts-expect-error - Testing runtime behavior
        html.raw('<div>test</div>')
      },
      { name: 'TypeError', message: 'html.raw must be used as a template tag' },
    )
    assert.throws(
      () => {
        // @ts-expect-error - Testing runtime behavior with plain array lacking raw
        html.raw(['<div>test</div>'])
      },
      { name: 'TypeError', message: 'html.raw must be used as a template tag' },
    )
  })
})

describe('isSafeHtml', () => {
  it('returns true for values created by html and html.raw', () => {
    assert.equal(isSafeHtml(html`<div>ok</div>`), true)
    assert.equal(isSafeHtml(html.raw`<div>ok</div>`), true)
  })

  it('returns false for plain strings and boxed String objects', () => {
    assert.equal(isSafeHtml('<div>ok</div>'), false)
    assert.equal(isSafeHtml(new String('<div>ok</div>')), false)
  })

  it('returns false for non-string primitives and objects', () => {
    assert.equal(isSafeHtml(null), false)
    assert.equal(isSafeHtml(undefined), false)
    assert.equal(isSafeHtml(42), false)
    assert.equal(isSafeHtml(true), false)
    assert.equal(isSafeHtml({}), false)
    assert.equal(isSafeHtml([]), false)
  })

  it('rejects objects with spoofed symbol properties', () => {
    let fakeLocal = Object.assign(new String('<b>fake</b>'), { [Symbol('safeHtml')]: true })
    let fakeGlobal = Object.assign(new String('<b>fake</b>'), { [Symbol.for('safeHtml')]: true })
    assert.equal(isSafeHtml(fakeLocal), false)
    assert.equal(isSafeHtml(fakeGlobal), false)
  })
})
