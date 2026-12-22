import { readFileSync } from 'node:fs'
import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { parse } from './html-parser.ts'

// Use the landing-page fixture from bench/fixtures as a realistic HTML document.
// Expected counts were validated against node-html-parser's querySelectorAll
// (222 elements plus <!DOCTYPE> as "!doctype").
const fixtureHtml = readFileSync(
  new URL('./bench/fixtures/landing-page.html', import.meta.url),
  'utf-8',
)

describe('parse()', () => {
  it('parses elements and attributes from a realistic HTML document', () => {
    let elements = parse(fixtureHtml).elements
    let countByName = (name: string) => elements.filter((el) => el.name === name).length

    assert.equal(elements.length, 223)
    assert.deepEqual(
      {
        head: countByName('head'),
        body: countByName('body'),
        div: countByName('div'),
        a: countByName('a'),
        img: countByName('img'),
        script: countByName('script'),
        link: countByName('link'),
        meta: countByName('meta'),
        section: countByName('section'),
        li: countByName('li'),
      },
      {
        head: 1,
        body: 1,
        div: 26,
        a: 47,
        img: 20,
        script: 2,
        link: 3,
        meta: 2,
        section: 7,
        li: 25,
      },
    )

    let hrefs = elements
      .filter((el) => el.name === 'a')
      .map((el) => el.getAttribute('href'))
      .filter((href): href is string => href != null)
    assert.equal(hrefs.length, 47)
    assert.ok(hrefs.includes('/features'))
    assert.ok(hrefs.includes('/signup'))

    let srcs = elements
      .filter((el) => el.name === 'img')
      .map((el) => el.getAttribute('src'))
      .filter((src): src is string => src != null)
    assert.equal(srcs.length, 20)
    assert.ok(srcs.includes('/images/logo.svg'))
    assert.ok(srcs.includes('/images/hero-screenshot.png'))
  })

  it('parses nested elements, self-closing tags, and boolean attributes while skipping comments', () => {
    let elements = parse(
      '<!-- comment --><div class="test"><a href="/home">Home</a><img src="/photo.jpg" /><br /><input disabled required type="checkbox" /></div>',
    ).elements

    assert.deepEqual(
      elements.map((el) => el.name),
      ['div', 'a', 'img', 'br', 'input'],
    )
    assert.equal(elements[0].getAttribute('class'), 'test')
    assert.equal(elements[1].getAttribute('href'), '/home')
    assert.equal(elements[2].getAttribute('src'), '/photo.jpg')
    assert.equal(elements[4].getAttribute('disabled'), '')
    assert.equal(elements[4].getAttribute('required'), '')
    assert.equal(elements[4].getAttribute('type'), 'checkbox')
  })

  it('serializes the parsed tree and preserves comments when enabled', () => {
    let withoutComments = parse('<div class="test"><a href="/home">Home</a></div>')
    assert.equal(withoutComments.toString(), '<div class="test"><a href="/home">Home</a></div>')

    let withComments = parse('<div><!-- rmx:h:0 --><span>content</span><!-- /rmx:h --></div>', {
      comment: true,
    })
    assert.equal(
      withComments.toString(),
      '<div><!-- rmx:h:0 --><span>content</span><!-- /rmx:h --></div>',
    )
  })

  it('serializes attribute and innerHTML mutations in place', () => {
    let dom = parse(
      '<main><link rel="modulepreload" href="/entry.tsx" /><script>import("/entry.tsx")</script><a href="/home">Home</a></main>',
    )
    let script = dom.elements.find((el) => el.name === 'script' && el.getAttribute('src') === null)
    let link = dom.elements.find((el) => el.name === 'link' && el.getAttribute('href') !== null)
    let anchor = dom.elements.find((el) => el.name === 'a' && el.getAttribute('href') !== null)

    assert.ok(script && link && anchor)
    script.innerHTML = script.innerHTML.replace('/entry.tsx', '/entry.js')
    link.setAttribute('href', '/entry.js')
    anchor.setAttribute('href', '/docs')

    assert.equal(
      dom.toString(),
      '<main><link rel="modulepreload" href="/entry.js" /><script>import("/entry.js")</script><a href="/docs">Home</a></main>',
    )
  })
})
