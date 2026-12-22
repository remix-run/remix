import { expect } from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { invariant } from '../runtime/vnode.ts'
import { diffNodes, trackFormEdits } from '../runtime/diff-dom.ts'
import type { FrameContext } from '../runtime/frame.ts'
import { setClientEntryBoundaryOwner, type ClientEntryIdentity } from '../runtime/frame-runtime.ts'

function attachClientEntryOwner(
  marker: Comment,
  onDispose = () => {},
  identity: ClientEntryIdentity = { moduleUrl: '/entry.js', exportName: 'Entry' },
): void {
  setClientEntryBoundaryOwner(marker, marker, identity, { dispose: onDispose, render() {} })
}

function diffDomNodes(current: Node[], next: Node[], data: FrameContext['data'] = {}) {
  diffNodes(current, next, {
    registry: { instances: new WeakMap() },
    data,
  } as any)
}

function parseHead(html: string): Document {
  return new DOMParser().parseFromString(
    `<!doctype html><html><head>${html}</head></html>`,
    'text/html',
  )
}

function diffHead(
  current: Document,
  nextHead: string,
  shouldPreserveHeadNode?: (node: Node) => boolean,
) {
  diffNodes([current.head], [parseHead(nextHead).head], {
    registry: { instances: new WeakMap() },
    data: {},
    shouldPreserveHeadNode,
  } as any)
}

function recordMutations(target: Node) {
  let observer = new MutationObserver(() => {})
  observer.observe(target, { childList: true, attributes: true, subtree: true })
  return () => {
    let records = observer.takeRecords()
    observer.disconnect()
    return {
      removed: records.flatMap((record) => Array.from(record.removedNodes)),
      attributeTargets: records
        .filter((record) => record.type === 'attributes')
        .map((record) => record.target),
    }
  }
}

type TestFrame = {
  dispose(): void
  isDisplayingResolvedContent(): boolean
  readonly identity: { src: string; name?: string } | undefined
  renderMarkerContent(): Promise<void>
}

function diffDom(
  container: HTMLElement,
  next: string,
  data?: FrameContext['data'],
  frameInstances: WeakMap<Comment, TestFrame> = new WeakMap(),
) {
  let template = document.createElement('template')
  template.innerHTML = next
  diffNodes(Array.from(container.childNodes), Array.from(template.content.childNodes), {
    registry: { instances: frameInstances },
    data: data ?? {},
  } as any)
}

describe('diffNodes', () => {
  describe('basic diffing', () => {
    it('diffs text nodes', () => {
      let container = document.createElement('div')
      container.innerHTML = 'Hello, world!'
      let text = container.firstChild
      invariant(text)

      diffDom(container, 'Goodbye, world!')

      expect(container.innerHTML).toBe('Goodbye, world!')
      expect(container.firstChild).toBe(text)
    })

    it('diffs element nodes', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div>Hello, world!</div>'
      let div = container.firstChild
      invariant(div)

      diffDom(container, '<div>Goodbye, world!</div>')

      expect(container.innerHTML).toBe('<div>Goodbye, world!</div>')
      expect(container.firstChild).toBe(div)
    })

    it('diffs element nodes with attributes', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div id="hello">Hello, world!</div>'
      let div = container.firstChild
      invariant(div)

      diffDom(container, '<div id="goodbye">Goodbye, world!</div>')

      expect(container.innerHTML).toBe('<div id="goodbye">Goodbye, world!</div>')
      expect(container.firstChild).toBe(div)
    })

    it('diffs children', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div><span>Hello, world!</span></div>'
      let div = container.firstChild
      invariant(div)
      let span = container.querySelector('span')
      invariant(span)

      diffDom(container, '<div><span>Goodbye, world!</span></div>')

      expect(container.innerHTML).toBe('<div><span>Goodbye, world!</span></div>')
      expect(container.firstChild).toBe(div)
      expect(container.querySelector('span')).toBe(span)
    })

    it('replaces children elements', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div><span>Hello, world!</span></div>'
      let div = container.firstChild
      invariant(div)

      diffDom(container, '<div><p>Goodbye, world!</p></div>')

      expect(container.innerHTML).toBe('<div><p>Goodbye, world!</p></div>')
      expect(container.firstChild).toBe(div)
    })

    it('retains focus when a following sibling changes element type', (t) => {
      let container = document.createElement('div')
      container.innerHTML = '<form><input></form><ul><li>Result</li></ul>'
      document.body.append(container)
      t.after(() => container.remove())
      let input = container.querySelector('input')
      invariant(input)
      input.focus()
      expect(document.activeElement).toBe(input)

      diffDom(container, '<form><input></form><p>No results</p>')

      expect(container.innerHTML).toBe('<form><input></form><p>No results</p>')
      expect(container.querySelector('input')).toBe(input)
      expect(document.activeElement).toBe(input)
    })
  })

  describe('comments', () => {
    it('retains focus in a live hydration range when a following sibling is removed', (t) => {
      let container = document.createElement('div')
      container.innerHTML =
        '<!-- rmx:h:old --><input><!-- /rmx:h --><button>Filter</button><a>Clear</a>'
      document.body.append(container)
      t.after(() => container.remove())
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)
      let input = container.querySelector('input')
      invariant(input)
      input.focus()
      expect(document.activeElement).toBe(input)

      diffDom(container, '<!-- rmx:h:new --><input><!-- /rmx:h --><button>Filter</button>', {
        h: {
          new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
        },
      })

      expect(container.querySelector('a')).toBe(null)
      expect(container.querySelector('input')).toBe(input)
      expect(document.activeElement).toBe(input)
    })

    it('retains comments', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- start --><div>hello</div><!-- end -->'
      let comment = container.firstChild
      invariant(comment)

      diffDom(container, '<!-- start --><div>goodbye</div><!-- end -->')

      expect(container.innerHTML).toBe('<!-- start --><div>goodbye</div><!-- end -->')
      expect(container.firstChild).toBe(comment)
    })

    it('diffs comment data', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- a --><div>hello</div><!-- z -->'
      let first = container.firstChild
      let last = container.lastChild
      invariant(first && last)

      diffDom(container, '<!-- b --><div>hello</div><!-- y -->')

      expect(container.innerHTML).toBe('<!-- b --><div>hello</div><!-- y -->')
      expect(container.firstChild).toBe(first)
      expect(container.lastChild).toBe(last)
    })

    it('updates hydration marker ids while fast-forwarding boundaries', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><button>Old</button><!-- /rmx:h -->'
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)

      diffDom(container, '<!-- rmx:h:new --><button>Old</button><!-- /rmx:h -->', {
        h: {
          old: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
          new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
        },
      })

      expect(start.data.trim()).toBe('rmx:h:new')
      expect(container.firstChild).toBe(start)
    })

    it('preserves hydration ranges across HMR timestamped URLs', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start, undefined, {
        moduleUrl: '/entry.js?t=1234567890123',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js?t=2234567890123',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).toBe(start)
      expect(container.querySelector('input')?.value).toBe('Stateful')
    })

    it('does not treat short timestamp parameters as HMR versions', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let oldStart = container.firstChild
      invariant(oldStart instanceof Comment)
      attachClientEntryOwner(oldStart, undefined, {
        moduleUrl: '/entry.js',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js?t=1',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('input')?.value).toBe('Server')
    })

    it('does not treat long timestamp parameters as HMR versions', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let oldStart = container.firstChild
      invariant(oldStart instanceof Comment)
      attachClientEntryOwner(oldStart, undefined, {
        moduleUrl: '/entry.js',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js?t=12345678901234',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('input')?.value).toBe('Server')
    })

    it('preserves hydration ranges when HMR timestamps move around other search parameters', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start, undefined, {
        moduleUrl: '/entry.js?import&mode=compact&t=1234567890123#view',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js?t=2234567890123&import&mode=compact#view',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).toBe(start)
      expect(container.querySelector('input')?.value).toBe('Stateful')
    })

    it('compares non-HMR search parameters exactly', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let oldStart = container.firstChild
      invariant(oldStart instanceof Comment)
      attachClientEntryOwner(oldStart, undefined, {
        moduleUrl: '/entry.js?import&mode=compact',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js?import&mode=expanded&t=1234567890123',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('input')?.value).toBe('Server')
    })

    it('does not treat timestamps inside URL fragments as HMR versions', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><input value="Stateful"><!-- /rmx:h -->'
      let oldStart = container.firstChild
      invariant(oldStart instanceof Comment)
      attachClientEntryOwner(oldStart, undefined, {
        moduleUrl: '/entry.js',
        exportName: 'Entry',
      })

      diffDom(container, '<!-- rmx:h:new --><input value="Server"><!-- /rmx:h -->', {
        h: {
          new: {
            moduleUrl: '/entry.js#view?t=1234567890123',
            exportName: 'Entry',
            props: {},
          },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('input')?.value).toBe('Server')
    })

    it('replaces same-identity hydration ranges that do not have a live owner', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><button>Old</button><!-- /rmx:h -->'
      let oldStart = container.firstChild

      diffDom(container, '<!-- rmx:h:new --><button>New</button><!-- /rmx:h -->', {
        h: {
          new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('button')?.textContent).toBe('New')
    })

    it('replaces hydration ranges with different client entry identities', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:old --><button>Old</button><!-- /rmx:h -->'
      let oldStart = container.firstChild

      diffDom(container, '<!-- rmx:h:new --><button>New</button><!-- /rmx:h -->', {
        h: {
          old: { moduleUrl: '/old.js', exportName: 'Old', props: {} },
          new: { moduleUrl: '/new.js', exportName: 'New', props: {} },
        },
      })

      expect(container.firstChild).not.toBe(oldStart)
      expect(container.querySelector('button')?.textContent).toBe('New')
    })

    it('moves complete live hydration ranges when ordinary siblings shift', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<!-- rmx:h:old --><button>Stateful</button><!-- /rmx:h --><span>After</span>'
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)

      diffDom(
        container,
        '<p>Before</p><!-- rmx:h:new --><button>Server</button><!-- /rmx:h --><span>After</span>',
        {
          h: {
            new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
          },
        },
      )

      expect(container.childNodes.item(1)).toBe(start)
      expect(start.data.trim()).toBe('rmx:h:new')
      expect(container.querySelector('button')?.textContent).toBe('Stateful')
    })

    it('keeps ordinary sibling state with its node when a hydration range moves', () => {
      let container = document.createElement('div')
      container.innerHTML = [
        '<input id="first" value="First">',
        '<input id="second" value="Second">',
        '<!-- rmx:h:old --><button>Stateful</button><!-- /rmx:h -->',
      ].join('')
      let first = container.querySelector('#first')
      let second = container.querySelector('#second')
      let start = container.childNodes.item(2)
      invariant(first instanceof HTMLInputElement)
      invariant(second instanceof HTMLInputElement)
      invariant(start instanceof Comment)
      first.value = 'Edited first'
      second.value = 'Edited second'
      attachClientEntryOwner(start)

      diffDom(
        container,
        [
          '<!-- rmx:h:new --><button>Server</button><!-- /rmx:h -->',
          '<input id="first" value="First">',
          '<input id="second" value="Second">',
        ].join(''),
        {
          h: {
            new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
          },
        },
      )

      expect(container.querySelector('#first')).toBe(first)
      expect(container.querySelector('#second')).toBe(second)
      expect(first.value).toBe('Edited first')
      expect(second.value).toBe('Edited second')
    })

    it('pairs repeated live hydration ranges by identity in source order', () => {
      let container = document.createElement('div')
      container.innerHTML = [
        '<!-- rmx:h:first --><button>First</button><!-- /rmx:h -->',
        '<!-- rmx:h:second --><button>Second</button><!-- /rmx:h -->',
      ].join('')
      let firstStart = container.childNodes.item(0)
      let secondStart = container.childNodes.item(3)
      invariant(firstStart instanceof Comment)
      invariant(secondStart instanceof Comment)
      let firstDisposeCount = 0
      let secondDisposeCount = 0
      attachClientEntryOwner(firstStart, () => {
        firstDisposeCount++
      })
      attachClientEntryOwner(secondStart, () => {
        secondDisposeCount++
      })

      diffDom(container, '<!-- rmx:h:next --><button>Server</button><!-- /rmx:h -->', {
        h: {
          next: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
        },
      })

      expect(container.firstChild).toBe(firstStart)
      expect(secondStart.parentNode).toBeNull()
      expect(container.querySelector('button')?.textContent).toBe('First')
      expect(firstDisposeCount).toBe(0)
      expect(secondDisposeCount).toBe(1)
    })

    it('keeps a user key distinct from a client entry with the same identity text', () => {
      let container = document.createElement('div')
      let key = JSON.stringify(['/entry.js', 'Entry'])
      let keyed = `<button data-rmx-key='${key}'>Keyed</button>`
      container.innerHTML = `<!-- rmx:h:one --><input><!-- /rmx:h -->${keyed}`
      let start = container.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)
      let input = container.querySelector('input')
      let button = container.querySelector('button')

      diffDom(container, `${keyed}<!-- rmx:h:two --><input><!-- /rmx:h -->`, {
        h: { two: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} } },
      })

      expect(container.firstChild).toBe(button)
      expect(button?.nextSibling).toBe(start)
      expect(container.querySelector('input')).toBe(input)
    })

    it('rechecks an entry whose owner changes while an earlier sibling updates', (t) => {
      let container = document.createElement('div')
      container.innerHTML = '<b></b><!-- rmx:h:old --><input><!-- /rmx:h -->'
      let start = container.childNodes[1]
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)
      let first = container.firstElementChild!
      let oldInput = container.querySelector('input')
      let set = first.setAttribute.bind(first)
      let disposals = 0
      t.mock.method(first, 'setAttribute', (name: string, value: string) => {
        set(name, value)
        attachClientEntryOwner(start, () => disposals++, {
          moduleUrl: '/different.js',
          exportName: 'Entry',
        })
      })

      diffDom(container, '<b title="updated"></b><!-- rmx:h:new --><input><!-- /rmx:h -->', {
        h: { new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} } },
      })

      expect(start.parentNode).toBeNull()
      expect(container.querySelector('input')).not.toBe(oldInput)
      expect(disposals).toBe(1)
    })

    it('does not let an unmatched boundary consume a later semantic match', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:h:current --><button>Stateful</button><!-- /rmx:h -->'
      let currentStart = container.firstChild
      invariant(currentStart instanceof Comment)
      let disposeCount = 0
      attachClientEntryOwner(currentStart, () => {
        disposeCount++
      })

      diffDom(
        container,
        [
          '<!-- rmx:h:inserted --><button>Inserted</button><!-- /rmx:h -->',
          '<!-- rmx:h:preserved --><button>Server</button><!-- /rmx:h -->',
        ].join(''),
        {
          h: {
            inserted: { moduleUrl: '/other.js', exportName: 'Other', props: {} },
            preserved: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} },
          },
        },
      )

      expect(container.childNodes.item(3)).toBe(currentStart)
      expect(currentStart.data.trim()).toBe('rmx:h:preserved')
      expect(container.querySelectorAll('button').item(1).textContent).toBe('Stateful')
      expect(disposeCount).toBe(0)
    })

    it('keeps generated boundary lists balanced with exact ordinary destination DOM', () => {
      let identities: ClientEntryIdentity[] = [
        { moduleUrl: '/a.js', exportName: 'Entry' },
        { moduleUrl: '/b.js', exportName: 'Entry' },
        { moduleUrl: '/b.js', exportName: 'Other' },
      ]

      for (let seed = 0; seed < 24; seed++) {
        let host = document.createElement('div')
        let current = document.createElement('div')
        let next = document.createElement('div')
        host.appendChild(current)
        let disposeCounts: number[] = []
        let currentCount = (seed % 4) + 1
        let nextCount = ((seed * 3) % 5) + 1

        for (let i = 0; i < currentCount; i++) {
          if ((seed + i) % 2 === 0) {
            let ordinary = document.createElement('span')
            ordinary.setAttribute('data-source', `${seed}-${i}`)
            current.appendChild(ordinary)
          }

          let start = document.createComment(`rmx:h:current-${seed}-${i}`)
          let content = document.createElement('button')
          content.textContent = `Current ${seed}-${i}`
          let end = document.createComment('/rmx:h')
          current.append(start, content, end)

          disposeCounts.push(0)
          let disposeIndex = disposeCounts.length - 1
          attachClientEntryOwner(
            start,
            () => {
              disposeCounts[disposeIndex]++
            },
            identities[(seed + i) % identities.length],
          )
        }

        let hydrationData: NonNullable<FrameContext['data']['h']> = {}
        let data: FrameContext['data'] = { h: hydrationData }
        let expectedOrdinaryIds: string[] = []
        for (let i = 0; i < nextCount; i++) {
          if ((seed + i) % 3 !== 0) {
            let id = `${seed}-${i}`
            let ordinary = document.createElement('span')
            ordinary.setAttribute('data-destination', id)
            next.appendChild(ordinary)
            expectedOrdinaryIds.push(id)
          }

          let id = `next-${seed}-${i}`
          let identity = identities[(seed * 2 + i) % identities.length]
          let start = document.createComment(`rmx:h:${id}`)
          let content = document.createElement('button')
          content.textContent = `Next ${seed}-${i}`
          let end = document.createComment('/rmx:h')
          next.append(start, content, end)
          hydrationData[id] = { ...identity, props: {} }
        }

        diffDomNodes([current], [next], data)

        let comments = Array.from(current.childNodes).filter(
          (node): node is Comment => node instanceof Comment,
        )
        let starts = comments.filter((comment) => comment.data.trim().startsWith('rmx:h:'))
        let ends = comments.filter((comment) => comment.data.trim() === '/rmx:h')
        let ordinaryIds = Array.from(current.querySelectorAll('[data-destination]')).map(
          (element) => element.getAttribute('data-destination') ?? '',
        )

        expect(starts).toHaveLength(nextCount)
        expect(ends).toHaveLength(nextCount)
        expect(ordinaryIds).toEqual(expectedOrdinaryIds)
        expect(disposeCounts.every((count) => count === 0 || count === 1)).toBe(true)
      }
    })

    it('does not match keyed elements owned by nested hydration ranges', () => {
      let container = document.createElement('div')
      let current = document.createElement('div')
      container.appendChild(current)

      let outerStart = document.createComment('rmx:h:outer')
      let innerStart = document.createComment('rmx:h:inner')
      let innerContent = document.createElement('span')
      let innerEnd = document.createComment('/rmx:h')
      let owned = document.createElement('section')
      let outerEnd = document.createComment('/rmx:h')
      let dataKey = 'data-rmx-key'
      owned.setAttribute(dataKey, 'entry')
      current.append(outerStart, innerStart, innerContent, innerEnd, owned, outerEnd)

      let disposeCount = 0
      attachClientEntryOwner(outerStart, () => {
        disposeCount++
        owned.remove()
      })

      let next = document.createElement('div')
      let replacement = document.createElement('section')
      replacement.id = 'replacement'
      replacement.setAttribute(dataKey, 'entry')
      next.appendChild(replacement)

      diffDomNodes([current], [next])

      expect(current.childNodes).toHaveLength(1)
      expect(current.firstChild).toBe(replacement)
      expect(disposeCount).toBe(1)
    })

    it('does not match frame end markers owned by hydration ranges', () => {
      let container = document.createElement('div')
      let current = document.createElement('div')
      container.appendChild(current)

      let hydrationStart = document.createComment('rmx:h:entry')
      let currentFrameStart = document.createComment('rmx:f:current')
      let currentFrameContent = document.createElement('p')
      let currentFrameEnd = document.createComment('/rmx:f')
      let hydrationEnd = document.createComment('/rmx:h')
      current.append(
        hydrationStart,
        currentFrameStart,
        currentFrameContent,
        currentFrameEnd,
        hydrationEnd,
      )

      let disposeCount = 0
      attachClientEntryOwner(hydrationStart, () => {
        disposeCount++
        let range = document.createRange()
        range.setStartBefore(currentFrameStart)
        range.setEndAfter(currentFrameEnd)
        range.deleteContents()
      })

      let next = document.createElement('div')
      let nextFrameStart = document.createComment('rmx:f:next')
      let nextFrameContent = document.createElement('section')
      let nextFrameEnd = document.createComment('/rmx:f')
      next.append(nextFrameStart, nextFrameContent, nextFrameEnd)

      diffDomNodes([current], [next])

      expect(current.childNodes).toHaveLength(3)
      expect(current.childNodes.item(0)).toBe(nextFrameStart)
      expect(current.childNodes.item(1)).toBe(nextFrameContent)
      expect(current.childNodes.item(2)).toBe(nextFrameEnd)
      expect(disposeCount).toBe(1)
    })

    it('does not match a shifted frame start with the current frame end', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div><i></i><!-- rmx:f:f00000000 --><b></b><!-- /rmx:f --></div>'

      let root = container.firstElementChild
      invariant(root)
      let currentFrameEnd = root.childNodes.item(3)
      invariant(currentFrameEnd instanceof Comment)

      let next = '<div><i></i><u></u><b></b><!-- rmx:f:f11111111 --><b></b><!-- /rmx:f --></div>'

      // The inserted siblings shift the incoming frame start to the current frame end's index.
      diffDom(container, next)

      expect(root.childNodes.item(3)).not.toBe(currentFrameEnd)
      expect(currentFrameEnd.parentNode).toBeNull()
      expect(root.outerHTML).toBe(next)
    })

    it('preserves resolved frame content when a pending marker reuses the same id', () => {
      let container = document.createElement('div')
      container.innerHTML = '<!-- rmx:f:same --><p>Resolved current</p><!-- /rmx:f -->'
      let start = container.firstChild
      invariant(start instanceof Comment)
      let renderCount = 0
      let frameInstances = new WeakMap<Comment, TestFrame>()
      frameInstances.set(start, {
        dispose() {},
        isDisplayingResolvedContent: () => true,
        identity: { src: '/same' },
        async renderMarkerContent() {
          renderCount++
        },
      })

      diffDom(
        container,
        '<!-- rmx:f:same --><p>Pending fallback</p><!-- /rmx:f -->',
        {
          f: {
            same: { src: '/same', status: 'pending' },
          },
        },
        frameInstances,
      )

      expect(container.firstChild).toBe(start)
      expect(container.querySelector('p')?.textContent).toBe('Resolved current')
      expect(renderCount).toBe(0)
    })
  })

  describe('keyed diffs', () => {
    it('retains keyed elements via data-rmx-key', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<ul><li data-rmx-key="a">A</li><li data-rmx-key="b">B</li><li data-rmx-key="c">C</li></ul>'
      let list = container.querySelector('ul')
      invariant(list)

      let a = list.children.item(0)
      let b = list.children.item(1)
      let c = list.children.item(2)
      invariant(a && b && c)

      diffDom(
        container,
        '<ul><li data-rmx-key="b">B</li><li data-rmx-key="a">A</li><li data-rmx-key="c">C</li></ul>',
      )

      let updatedList = container.querySelector('ul')
      invariant(updatedList)
      expect(updatedList.children.item(0)).toBe(b)
      expect(updatedList.children.item(1)).toBe(a)
      expect(updatedList.children.item(2)).toBe(c)
      expect(updatedList.innerHTML).toBe(
        '<li data-rmx-key="b">B</li><li data-rmx-key="a">A</li><li data-rmx-key="c">C</li>',
      )
    })

    it('does not move a keyed element when a sibling is added before it', () => {
      let container = document.createElement('div')
      container.innerHTML = '<p>Intro</p><iframe data-rmx-key="video"></iframe><p>Footer</p>'
      let iframe = container.querySelector('iframe')
      invariant(iframe)
      let mutations = recordMutations(container)

      diffDom(
        container,
        '<p>Notice</p><p>Intro</p><iframe data-rmx-key="video"></iframe><p>Footer</p>',
      )

      expect(container.innerHTML).toBe(
        '<p>Notice</p><p>Intro</p><iframe data-rmx-key="video"></iframe><p>Footer</p>',
      )
      expect(container.querySelector('iframe')).toBe(iframe)
      expect(mutations().removed).not.toContain(iframe)
    })

    it('moves only the displaced keyed element when keyed siblings rotate', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<ul><li data-rmx-key="a">A</li><li data-rmx-key="b">B</li><li data-rmx-key="c">C</li><li data-rmx-key="d">D</li></ul>'
      let list = container.querySelector('ul')
      invariant(list)
      let d = list.children.item(3)
      invariant(d)
      let mutations = recordMutations(list)

      diffDom(
        container,
        '<ul><li data-rmx-key="d">D</li><li data-rmx-key="a">A</li><li data-rmx-key="b">B</li><li data-rmx-key="c">C</li></ul>',
      )

      expect(Array.from(list.children, (item) => item.textContent)).toEqual(['D', 'A', 'B', 'C'])
      let { removed } = mutations()
      expect(removed.length).toBe(1)
      expect(removed[0]).toBe(d)
    })
  })

  describe('head', () => {
    it('does not move a keyed stylesheet when a link is added before it', () => {
      let current = parseHead(
        '<link data-rmx-key="styles" rel="stylesheet" href="/app.css">' +
          '<link rel="modulepreload" href="/a.js">',
      )
      let [styles, preload] = Array.from(current.head.children)
      let mutations = recordMutations(current.head)

      diffHead(
        current,
        '<link rel="alternate" type="text/markdown" href="/b.md">' +
          '<link data-rmx-key="styles" rel="stylesheet" href="/app.css">' +
          '<link rel="modulepreload" href="/a.js">',
      )

      expect(current.head.innerHTML).toBe(
        '<link rel="alternate" type="text/markdown" href="/b.md">' +
          '<link data-rmx-key="styles" rel="stylesheet" href="/app.css">' +
          '<link rel="modulepreload" href="/a.js">',
      )
      let { removed, attributeTargets } = mutations()
      expect(removed).not.toContain(styles)
      expect(attributeTargets).not.toContain(preload)
      expect(current.head.children.item(2)).toBe(preload)
    })

    it('does not repurpose a link to load a different href', () => {
      let current = parseHead(
        '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">',
      )
      let [a, b] = Array.from(current.head.children)
      let mutations = recordMutations(current.head)

      diffHead(
        current,
        '<link rel="stylesheet" href="/page.css">' +
          '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">',
      )

      expect(current.head.innerHTML).toBe(
        '<link rel="stylesheet" href="/page.css">' +
          '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">',
      )
      expect(current.head.children.item(1)).toBe(a)
      expect(current.head.children.item(2)).toBe(b)
      let { removed, attributeTargets } = mutations()
      expect(removed).toEqual([])
      expect(attributeTargets).toEqual([])
    })

    it('does not move a keyed stylesheet when a preserved node trails the head', () => {
      let current = parseHead(
        '<link data-rmx-key="styles" rel="stylesheet" href="/app.css">' +
          '<link rel="modulepreload" href="/a.js">' +
          '<link rel="prefetch" href="/next">',
      )
      let [styles, preload, prefetch] = Array.from(current.head.children)
      let mutations = recordMutations(current.head)

      diffHead(
        current,
        '<link rel="alternate" type="text/markdown" href="/b.md">' +
          '<link data-rmx-key="styles" rel="stylesheet" href="/app.css">' +
          '<link rel="modulepreload" href="/a.js">',
        (node) => node === prefetch,
      )

      expect(current.head.children.length).toBe(4)
      expect(current.head.children.item(1)).toBe(styles)
      expect(current.head.children.item(2)).toBe(preload)
      expect(current.head.children.item(3)).toBe(prefetch)
      expect(mutations().removed).not.toContain(styles)
    })
  })

  describe('live browser state', () => {
    it(
      'keeps the iframe document, animation, and top-layer state of a moved element',
      { skip: typeof Element.prototype.moveBefore !== 'function' },
      async (t) => {
        let container = document.createElement('div')
        let style = '<style>@keyframes rmx-move { to { opacity: 0.5 } }</style>'
        let moving =
          '<section data-rmx-key="a" style="animation: rmx-move 10s infinite">' +
          '<iframe srcdoc=""></iframe><dialog><input></dialog><div popover="manual"></div></section>'
        let rest = '<p data-rmx-key="b">B</p><p data-rmx-key="c">C</p>'
        container.innerHTML = style + moving + rest
        let section = container.querySelector('section')
        let iframe = container.querySelector('iframe')
        let dialog = container.querySelector('dialog')
        let input = container.querySelector('input')
        let popover = container.querySelector('[popover]')
        invariant(section && iframe && dialog && input && popover instanceof HTMLElement)
        let loaded = new Promise<void>((resolve) => {
          iframe.addEventListener('load', () => resolve(), { once: true, signal: t.signal })
        })
        document.body.append(container)
        t.after(() => container.remove())
        await loaded
        let iframeDocument = iframe.contentDocument
        invariant(iframeDocument)
        let animation = section.getAnimations()[0]
        invariant(animation)
        animation.pause()
        await animation.ready
        animation.currentTime = 500
        dialog.showModal()
        popover.showPopover()
        input.focus()
        input.value = 'frame draft'
        input.setSelectionRange(0, 5)
        let mutations = recordMutations(container)

        diffDom(container, style + rest + moving)

        expect(container.lastChild).toBe(section)
        expect(mutations().removed).toContain(section)
        expect(iframe.contentDocument).toBe(iframeDocument)
        expect(section.getAnimations()[0]).toBe(animation)
        expect(animation.currentTime).toBe(500)
        expect(animation.playState).toBe('paused')
        expect(dialog.matches(':modal')).toBe(true)
        expect(popover.matches(':popover-open')).toBe(true)
        expect(document.activeElement).toBe(input)
        expect(input.value).toBe('frame draft')
        expect(input.selectionStart).toBe(0)
        expect(input.selectionEnd).toBe(5)
      },
    )

    it('preserves current details open state when incoming html removes open', () => {
      let container = document.createElement('div')
      container.innerHTML = '<details open><summary>Toggle</summary><p>Body</p></details>'
      let details = container.querySelector('details')
      invariant(details)

      diffDom(container, '<details><summary>Toggle</summary><p>Body</p></details>')

      expect(details.open).toBe(true)
      expect(details.hasAttribute('open')).toBe(true)
    })

    it('preserves current dialog open state when incoming html removes open', () => {
      let container = document.createElement('div')
      container.innerHTML = '<dialog open>Hello</dialog>'
      let dialog = container.querySelector('dialog')
      invariant(dialog)

      diffDom(container, '<dialog>Hello</dialog>')

      expect(dialog.open).toBe(true)
      expect(dialog.hasAttribute('open')).toBe(true)
    })

    it('updates an untouched checkbox when incoming html removes checked', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="checkbox" checked>'
      let input = container.querySelector('input')
      invariant(input)

      diffDom(container, '<input type="checkbox">')

      expect(input.checked).toBe(false)
      expect(input.defaultChecked).toBe(false)
    })

    it('keeps a checkbox edit even when the user toggles it back to its original state', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="checkbox">'
      let input = container.querySelector('input')
      invariant(input)
      input.click()
      input.click()

      diffDom(container, '<input type="checkbox" checked>')

      expect(input.checked).toBe(false)
      expect(input.defaultChecked).toBe(true)
    })

    it('updates radio defaults without displacing a user choice in the group', () => {
      let container = document.createElement('div')
      function radios(checked: string) {
        return ['A', 'B', 'C']
          .map(
            (value) =>
              `<input type="radio" name="side" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')
      }
      container.innerHTML = `<form>${radios('A')}</form>`
      let form = container.querySelector('form')
      invariant(form)
      let [a, b, c] = form.querySelectorAll('input')
      diffDom(container, `<form>${radios('B')}</form>`)
      expect(b.checked).toBe(true)

      c.click()
      diffDom(container, `<form>${radios('A')}</form>`)

      expect(c.checked).toBe(true)
      expect(a.defaultChecked).toBe(true)
      form.reset()
      expect(a.checked).toBe(true)
    })

    it('keeps an edited radio checked when a frame inserts a checked sibling', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<input type="radio" name="side" value="A" checked>' +
        '<input type="radio" name="side" value="B"><div><span>Choices</span></div>'
      let b = form.querySelector<HTMLInputElement>('input[value="B"]')
      let region = form.querySelector('div')
      invariant(b && region)
      b.click()

      diffDom(
        region,
        '<span>Choices</span><label><input type="radio" name="side" value="C" checked></label>',
      )

      expect(new FormData(form).get('side')).toBe('B')
      form.reset()
      expect(new FormData(form).get('side')).toBe('C')
    })

    it('keeps a radio edit back to its default when an earlier sibling becomes checked', () => {
      trackFormEdits(document)
      let form = document.createElement('form')
      document.body.append(form)
      function radios(checked: string) {
        return ['C', 'B', 'A']
          .map(
            (value) =>
              `<input type="radio" name="side" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = radios('A')
      let [, b, a] = form.querySelectorAll('input')
      b.click()
      a.click()

      diffDom(form, radios('C'))

      expect(new FormData(form).get('side')).toBe('A')
      form.reset()
      expect(new FormData(form).get('side')).toBe('C')
      diffDom(form, radios('B'))
      expect(new FormData(form).get('side')).toBe('B')
      form.remove()
    })

    it('keeps an untouched radio group on its default as the default moves back and forth', () => {
      let form = document.createElement('form')
      function radios(checked: string) {
        return ['yes', 'no']
          .map(
            (value) =>
              `<input type="radio" name="answer" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = radios('no')

      for (let value of ['yes', 'no', 'yes', 'no']) {
        diffDom(form, radios(value))
        expect(new FormData(form).get('answer')).toBe(value)
      }
      diffDom(form, radios(''))
      expect(new FormData(form).get('answer')).toBe(null)
    })

    it('leaves radio state in preserved DOM to its owner', () => {
      let form = document.createElement('form')
      let widget =
        '<div data-rmx-preserve-dom><input type="radio" name="tone" value="warm" checked></div>'
      form.innerHTML = `<p>Old</p>${widget}`
      let radio = form.querySelector('input')
      invariant(radio)
      radio.checked = false

      diffDom(form, `<p>New</p>${widget}`)
      expect(radio.checked).toBe(false)

      diffDom(form, `<p>New</p>${widget}<input type="radio" name="tone" value="cool">`)
      expect(radio.checked).toBe(false)
    })

    it('keeps a radio choice by value when choices are inserted before it', () => {
      let form = document.createElement('form')
      function radios(values: string[]) {
        return values
          .map(
            (value) =>
              `<input type="radio" name="size" value="${value}" ${value === 'M' ? 'checked' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = radios(['M', 'L'])
      form.querySelector<HTMLInputElement>('input[value="L"]')?.click()

      diffDom(form, radios(['S', 'M', 'L']))

      expect(new FormData(form).get('size')).toBe('L')
    })

    it('keeps a keyed radio whose value changes in place', () => {
      let form = document.createElement('form')
      function plans(version: number) {
        return (
          `<input type="radio" name="plan" value="basic-v${version}" data-rmx-key="basic" checked>` +
          `<input type="radio" name="plan" value="pro-v${version}" data-rmx-key="pro">`
        )
      }
      form.innerHTML = plans(1)
      let pro = form.querySelectorAll('input')[1]
      pro.click()

      diffDom(form, plans(2))

      expect(pro.checked).toBe(true)
      expect(new FormData(form).get('plan')).toBe('pro-v2')
    })

    it('shows the default when a new radio replaces the chosen one', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<input type="radio" name="size" value="S" checked>' +
        '<input type="radio" name="size" value="M">' +
        '<input type="radio" name="size" value="L">'
      form.querySelector<HTMLInputElement>('input[value="L"]')?.click()

      diffDom(
        form,
        '<input type="radio" name="size" value="S" checked>' +
          '<input type="radio" name="size" value="M">' +
          '<input type="radio" name="size" value="XL">',
      )

      expect(new FormData(form).get('size')).toBe('S')
    })

    it('keeps a radio choice when the diff recreates its form', () => {
      // Form attributes only associate connected inputs.
      let container = document.createElement('div')
      document.body.append(container)
      function page(wrapper: string) {
        return (
          `<${wrapper}><form id="order"></form></${wrapper}>` +
          '<input type="radio" form="order" name="size" value="S" checked>' +
          '<input type="radio" form="order" name="size" value="M">'
        )
      }
      container.innerHTML = page('div')
      let medium = container.querySelectorAll('input')[1]
      medium.click()

      diffDom(container, page('section'))

      let form = container.querySelector('form')
      invariant(form)
      expect(new FormData(form).get('size')).toBe('M')
      container.remove()
    })

    it('leaves radio groups the diff did not change', () => {
      let form = document.createElement('form')
      let tips =
        '<input type="radio" name="tip" value="10" checked><input type="radio" name="tip" value="15">'
      form.innerHTML = `<p>One</p>${tips}`
      for (let radio of form.querySelectorAll('input')) radio.checked = false

      diffDom(form, `<p>Two</p>${tips}`)

      expect(new FormData(form).get('tip')).toBe(null)
    })

    describe('radios in keyed rows with numbered names', () => {
      function row(key: string, index: number, checked = 'S') {
        let radios = ['S', 'M', 'L']
          .map(
            (value) =>
              `<input type="radio" name="items[${index}][size]" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')
        return `<fieldset data-rmx-key="${key}" id="${key}">${radios}</fieldset>`
      }
      function sizes(form: HTMLFormElement) {
        return Array.from(
          form.querySelectorAll('fieldset'),
          (fieldset) =>
            `${fieldset.id}:${fieldset.querySelector('input:checked')?.getAttribute('value')}`,
        )
      }
      function pick(form: HTMLFormElement, key: string, value: string) {
        form.querySelector<HTMLInputElement>(`#${key} input[value="${value}"]`)?.click()
      }

      it('keeps a choice in its row when an earlier row is removed', () => {
        let form = document.createElement('form')
        form.innerHTML = row('apple', 0) + row('pear', 1) + row('plum', 2)
        pick(form, 'pear', 'L')

        diffDom(form, row('pear', 0) + row('plum', 1))
        expect(sizes(form)).toEqual(['pear:L', 'plum:S'])

        diffDom(form, row('pear', 0) + row('plum', 1, 'M'))
        expect(sizes(form)).toEqual(['pear:L', 'plum:M'])
      })

      it("does not move a removed row's choice to the row renamed into its place", () => {
        let form = document.createElement('form')
        form.innerHTML = row('apple', 0) + row('pear', 1)
        pick(form, 'apple', 'L')

        diffDom(form, row('pear', 0))

        expect(sizes(form)).toEqual(['pear:S'])
      })

      it('keeps each choice in its row when rows swap', () => {
        let form = document.createElement('form')
        form.innerHTML = row('apple', 0) + row('pear', 1)
        pick(form, 'apple', 'M')
        pick(form, 'pear', 'L')

        diffDom(form, row('pear', 0) + row('apple', 1))

        expect(sizes(form)).toEqual(['pear:L', 'apple:M'])
      })

      it('keeps a choice in its row when a row is inserted before it', () => {
        let form = document.createElement('form')
        form.innerHTML = row('apple', 0) + row('pear', 1)
        pick(form, 'apple', 'M')

        diffDom(form, row('kiwi', 0) + row('apple', 1) + row('pear', 2))

        expect(sizes(form)).toEqual(['kiwi:S', 'apple:M', 'pear:S'])
      })
    })

    it('does not carry a radio edit into the group that reuses its element', () => {
      trackFormEdits(document)
      let form = document.createElement('form')
      document.body.append(form)
      function group(name: string, checked: string) {
        return ['a', 'b']
          .map(
            (value) =>
              `<input type="radio" name="${name}" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = group('q1', '') + group('q2', 'a')
      form.querySelector<HTMLInputElement>('input[name="q1"][value="b"]')?.click()

      diffDom(form, group('q2', 'a') + group('q3', 'b'))
      expect(new FormData(form).get('q2')).toBe('a')

      diffDom(form, group('q2', 'b') + group('q3', 'b'))
      expect(new FormData(form).get('q2')).toBe('b')
      form.remove()
    })

    it('keeps radio choices in their forms when the radios swap places', () => {
      let container = document.createElement('div')
      document.body.append(container)
      function radios(form: string, values: string[]) {
        return values
          .map(
            (value, index) =>
              `<input type="radio" form="${form}" name="r" value="${value}" ${index === 0 ? 'checked' : ''}>`,
          )
          .join('')
      }
      container.innerHTML =
        '<form id="swap-a"></form><form id="swap-b"></form><div>' +
        radios('swap-a', ['1', '2']) +
        radios('swap-b', ['3', '4']) +
        '</div>'
      let region = container.querySelector('div')
      invariant(region)
      region.querySelectorAll('input')[1].click()
      region.querySelectorAll('input')[3].click()

      diffDom(region, radios('swap-b', ['3', '4']) + radios('swap-a', ['1', '2']))

      let [a, b] = container.querySelectorAll('form')
      expect([new FormData(a).get('r'), new FormData(b).get('r')]).toEqual(['2', '4'])
      container.remove()
    })

    it('leaves radios outside a frame range to their owner', () => {
      let parent = document.createElement('div')
      parent.innerHTML =
        '<input type="radio" name="tone" value="warm" checked>' +
        '<!-- start --><input type="radio" name="tone" value="other"><!-- end -->'
      let [outside, inside] = parent.querySelectorAll('input')
      outside.checked = false
      let [, start, , end] = parent.childNodes
      let template = document.createElement('template')
      template.innerHTML = '<input type="radio" name="tone" value="other2">'

      diffNodes([inside], Array.from(template.content.childNodes), {
        registry: { instances: new WeakMap() },
        data: {},
        regionParent: parent,
        regionTailRef: end,
      } as any)

      expect(start.nextSibling).toBe(inside)
      expect(outside.checked).toBe(false)
    })

    describe('radio questions in a keyed form', () => {
      function question(name: string, checked = '') {
        return `<fieldset>${['yes', 'no']
          .map(
            (value) =>
              `<input type="radio" name="${name}" value="${value}" ${value === checked ? 'checked' : ''}>`,
          )
          .join('')}</fieldset>`
      }
      function survey(...questions: string[]) {
        return `<form data-rmx-key="survey">${questions.join('')}</form>`
      }
      function answers(container: HTMLElement) {
        let form = container.querySelector('form')
        invariant(form)
        let data = new FormData(form)
        return ['q0', 'q1', 'q2', 'q3'].map((name) => `${name}:${data.get(name) ?? '-'}`)
      }

      it('keeps an answer on its question when an earlier question is removed', () => {
        let container = document.createElement('div')
        container.innerHTML = survey(question('q1'), question('q2'), question('q3'))
        container.querySelector<HTMLInputElement>('input[name="q2"][value="yes"]')?.click()

        diffDom(container, survey(question('q2'), question('q3')))

        expect(answers(container)).toEqual(['q0:-', 'q1:-', 'q2:yes', 'q3:-'])
      })

      it('keeps an answer on its question when a question is inserted before it', () => {
        let container = document.createElement('div')
        container.innerHTML = survey(question('q1'), question('q2'))
        container.querySelector<HTMLInputElement>('input[name="q1"][value="no"]')?.click()

        diffDom(container, survey(question('q0'), question('q1'), question('q2')))

        expect(answers(container)).toEqual(['q0:-', 'q1:no', 'q2:-', 'q3:-'])
      })

      it("does not move a removed question's answer onto the next one", () => {
        let container = document.createElement('div')
        container.innerHTML = survey(question('q1'), question('q2', 'no'))
        container.querySelector<HTMLInputElement>('input[name="q1"][value="yes"]')?.click()

        diffDom(container, survey(question('q2', 'no')))

        expect(answers(container)).toEqual(['q0:-', 'q1:-', 'q2:no', 'q3:-'])
      })

      it('keeps a choice when a keyed row loses or gains another radio group', () => {
        let form = document.createElement('form')
        function row(...groups: [string, string[]][]) {
          return `<fieldset data-rmx-key="apple">${groups
            .map(([name, values]) =>
              values
                .map(
                  (value, index) =>
                    `<input type="radio" name="items[0][${name}]" value="${value}" ${index === 0 ? 'checked' : ''}>`,
                )
                .join(''),
            )
            .join('')}</fieldset>`
        }
        let size: [string, string[]] = ['size', ['S', 'M']]
        let color: [string, string[]] = ['color', ['red', 'blue']]
        form.innerHTML = row(size, color)
        form.querySelector<HTMLInputElement>('input[value="blue"]')?.click()

        diffDom(form, row(color))
        expect(new FormData(form).get('items[0][color]')).toBe('blue')

        diffDom(form, row(size, color))
        expect(new FormData(form).get('items[0][color]')).toBe('blue')
        expect(new FormData(form).get('items[0][size]')).toBe('S')
      })

      it("does not give a removed keyed row's choice to a new row with its field names", () => {
        let form = document.createElement('form')
        function row(key: string) {
          return `<fieldset data-rmx-key="${key}">${['S', 'L']
            .map(
              (value) =>
                `<input type="radio" name="items[0][size]" value="${value}" ${value === 'S' ? 'checked' : ''}>`,
            )
            .join('')}</fieldset>`
        }
        form.innerHTML = row('apple')
        form.querySelector<HTMLInputElement>('input[value="L"]')?.click()

        diffDom(form, row('kiwi'))

        expect(new FormData(form).get('items[0][size]')).toBe('S')
      })
    })

    it('keeps an unkeyed choice in a group that also has keyed rows', () => {
      let form = document.createElement('form')
      function rows(keys: string[]) {
        return (
          '<label><input type="radio" name="ship" value="">None</label><ul>' +
          keys
            .map(
              (key, index) =>
                `<li data-rmx-key="${key}"><input type="radio" name="ship" value="${key}" ${index === 0 ? 'checked' : ''}></li>`,
            )
            .join('') +
          '</ul>'
        )
      }
      form.innerHTML = rows(['a', 'b'])
      form.querySelector<HTMLInputElement>('input[value=""]')?.click()

      diffDom(form, rows(['a', 'b', 'c']))

      expect(new FormData(form).get('ship')).toBe('')
    })

    describe('radio selections the response does not move', () => {
      let entry = { h: { x: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} } } }
      function radio(name: string, value: string, checked = false) {
        return `<input type="radio" name="${name}" value="${value}"${checked ? ' checked' : ''}>`
      }
      function setup(html: string) {
        let form = document.createElement('form')
        form.innerHTML = html
        let frame = form.querySelector<HTMLElement>('#frame')
        invariant(frame)
        return { form, frame }
      }

      it('keeps a choice made in a live client entry', () => {
        let { form, frame } = setup(
          `<div id="frame"><div data-rmx-key="a">${radio('r', 'a', true)}</div><!-- rmx:h:x -->${radio('r', 'c')}<!-- /rmx:h --></div>`,
        )
        let start = Array.from(frame.childNodes).find((node) => node instanceof Comment)
        invariant(start instanceof Comment)
        attachClientEntryOwner(start)
        form.querySelector<HTMLInputElement>('input[value="c"]')?.click()

        diffDom(
          frame,
          `<div data-rmx-key="a">${radio('r', 'a', true)}</div><!-- rmx:h:x -->${radio('r', 'c')}<!-- /rmx:h --><div data-rmx-key="b">${radio('r', 'b')}</div>`,
          entry,
        )

        expect(new FormData(form).get('r')).toBe('c')
      })

      it('keeps the selection of a live client entry over a page default', () => {
        let { form, frame } = setup(
          `${radio('r', 'a', true)}<div id="frame"><!-- rmx:h:x -->${radio('r', 'c', true)}<!-- /rmx:h --></div>`,
        )
        let start = frame.firstChild
        invariant(start instanceof Comment)
        attachClientEntryOwner(start)

        diffDom(
          frame,
          `<!-- rmx:h:x -->${radio('r', 'c', true)}<!-- /rmx:h -->${radio('r', 'b')}`,
          entry,
        )

        expect(new FormData(form).get('r')).toBe('c')
      })

      it('keeps the frame default when the group changes next to a later page default', () => {
        let { form, frame } = setup(
          `<div id="frame"><p>Loading</p></div>${radio('ship', 'pickup', true)}`,
        )
        let short = radio('ship', 'ups', true) + radio('ship', 'fedex')
        let long = short + radio('ship', 'dhl')

        let results = [short, long, short, long].map((html) => {
          diffDom(frame, html)
          return new FormData(form).get('ship')
        })

        expect(results).toEqual(['ups', 'ups', 'ups', 'ups'])
      })

      it('keeps a page radio that a script checked when the frame changes the group', () => {
        let { form, frame } = setup(
          `${radio('ship', 'pickup', true)}<div id="frame"><p>Loading</p></div>`,
        )
        diffDom(frame, radio('ship', 'ups', true) + radio('ship', 'fedex'))
        let pickup = form.querySelector<HTMLInputElement>('input[value="pickup"]')
        invariant(pickup)
        pickup.checked = true

        diffDom(frame, radio('ship', 'ups', true) + radio('ship', 'fedex') + radio('ship', 'dhl'))

        expect(new FormData(form).get('ship')).toBe('pickup')
      })

      it('keeps a preserved radio that won at parse time', () => {
        let form = document.createElement('form')
        let widget = `<div data-rmx-preserve-dom>${radio('tone', 'warm', true)}</div>`
        form.innerHTML = radio('tone', 'cool', true) + widget

        diffDom(form, radio('tone', 'cool', true) + radio('tone', 'neutral') + widget)

        expect(new FormData(form).get('tone')).toBe('warm')
      })

      it('keeps a cleared group cleared until the response checks a radio', () => {
        let form = document.createElement('form')
        form.innerHTML = radio('tip', '10', true) + radio('tip', '15')
        form.querySelectorAll('input')[1].click()
        for (let input of form.querySelectorAll('input')) input.checked = false

        diffDom(form, radio('tip', '10', true) + radio('tip', '15') + radio('tip', '20'))
        expect(new FormData(form).get('tip')).toBe(null)

        diffDom(form, radio('tip', '10') + radio('tip', '15') + radio('tip', '20', true))
        expect(new FormData(form).get('tip')).toBe('20')
      })

      it('keeps a choice in a keyed row that moves to another parent', () => {
        let form = document.createElement('form')
        let row = `<fieldset data-rmx-key="b">${radio('q', 'S', true)}${radio('q', 'L')}</fieldset>`
        form.innerHTML = `<div>${row}</div>`
        form.querySelector<HTMLInputElement>('input[value="L"]')?.click()

        diffDom(form, `<section>${row}</section>`)

        expect(new FormData(form).get('q')).toBe('L')
      })
    })

    it('finds a form by id when it has a field named id', () => {
      let container = document.createElement('div')
      document.body.append(container)
      let radios =
        '<input type="radio" form="record-f" name="r" value="1"><input type="radio" form="record-f" name="r" value="2">'
      let form = (id: string) =>
        `<form id="${id}"><input type="hidden" name="id" value="42"></form>`
      container.innerHTML = radios + form('record-f')
      container.querySelectorAll('input')[1].click()

      diffDom(container, radios + form('record-g') + form('record-f'))

      let owner = container.querySelector<HTMLFormElement>('#record-f')
      invariant(owner)
      expect(new FormData(owner).get('r')).toBe('2')
      container.remove()
    })

    describe('radios linked to a form by id', () => {
      function radios(form: string, values: string[]) {
        return values
          .map((value) => `<input type="radio" form="${form}" name="r" value="${value}">`)
          .join('')
      }

      it('keeps a choice when another form takes its form element', () => {
        let container = document.createElement('div')
        document.body.append(container)
        container.innerHTML = radios('taken-f', ['1', '2']) + '<form id="taken-f"></form>'
        container.querySelectorAll('input')[1].click()

        diffDom(
          container,
          radios('taken-f', ['1', '2']) + '<form id="taken-g"></form><form id="taken-f"></form>',
        )

        let form = container.querySelector<HTMLFormElement>('#taken-f')
        invariant(form)
        expect(new FormData(form).get('r')).toBe('2')
        container.remove()
      })

      it("keeps each form's choice when the form elements swap", () => {
        let container = document.createElement('div')
        document.body.append(container)
        let html = radios('owner-a', ['1', '2']) + radios('owner-b', ['1', '2'])
        container.innerHTML = html + '<form id="owner-a"></form><form id="owner-b"></form>'
        let inputs = container.querySelectorAll('input')
        inputs[1].click()
        inputs[2].click()

        diffDom(container, html + '<form id="owner-b"></form><form id="owner-a"></form>')

        let a = container.querySelector<HTMLFormElement>('#owner-a')
        let b = container.querySelector<HTMLFormElement>('#owner-b')
        invariant(a && b)
        expect([new FormData(a).get('r'), new FormData(b).get('r')]).toEqual(['2', '1'])
        container.remove()
      })

      it('keeps a choice when a radio from elsewhere joins the group', () => {
        let container = document.createElement('div')
        document.body.append(container)
        container.innerHTML =
          '<div id="frame"><form id="joined-a"><input type="radio" name="r" value="1"><input type="radio" name="r" value="2"></form></div>' +
          '<input type="radio" form="joined-b" name="r" value="3">'
        let frame = container.querySelector<HTMLElement>('#frame')
        invariant(frame)
        frame.querySelectorAll('input')[1].click()

        diffDom(
          frame,
          '<form id="joined-b"><input type="radio" name="r" value="1"><input type="radio" name="r" value="2"></form>',
        )

        let form = container.querySelector<HTMLFormElement>('#joined-b')
        invariant(form)
        expect(new FormData(form).get('r')).toBe('2')
        container.remove()
      })
    })

    it('restores a default outside a frame range when the range removes the choice', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<input type="radio" name="ship" value="none" checked>' +
        '<!-- start --><input type="radio" name="ship" value="ups"><input type="radio" name="ship" value="fedex"><!-- end -->'
      form.querySelector<HTMLInputElement>('input[value="fedex"]')?.click()
      let end = form.lastChild
      invariant(end instanceof Comment)
      let range = Array.from(form.childNodes).slice(2, 4)
      let template = document.createElement('template')
      template.innerHTML =
        '<input type="radio" name="ship" value="ups"><input type="radio" name="ship" value="dhl">'

      diffNodes(range, Array.from(template.content.childNodes), {
        registry: { instances: new WeakMap() },
        data: {},
        regionParent: form,
        regionTailRef: end,
      } as any)

      expect(new FormData(form).get('ship')).toBe('none')
    })

    it('applies the last checked attribute when a range starts at the first child', () => {
      let form = document.createElement('form')
      form.innerHTML = '<!-- end --><input type="radio" name="r" value="a">'
      let end = form.firstChild
      invariant(end instanceof Comment)
      let template = document.createElement('template')
      template.innerHTML =
        '<input type="radio" name="r" value="b" checked><input type="radio" name="r" value="c" checked>'

      diffNodes([], Array.from(template.content.childNodes), {
        registry: { instances: new WeakMap() },
        data: {},
        regionParent: form,
        regionTailRef: end,
      } as any)

      expect(new FormData(form).get('r')).toBe('c')
    })

    it('leaves radios in a live client entry to their component', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<!-- rmx:h:old --><input type="radio" name="plan" value="custom" checked><!-- /rmx:h -->' +
        '<input type="radio" name="plan" value="basic">'
      let start = form.firstChild
      invariant(start instanceof Comment)
      attachClientEntryOwner(start)
      let custom = form.querySelector('input')
      invariant(custom)
      custom.checked = false

      diffDom(
        form,
        '<!-- rmx:h:new --><input type="radio" name="plan" value="custom" checked><!-- /rmx:h -->' +
          '<input type="radio" name="plan" value="basic-2">',
        { h: { new: { moduleUrl: '/entry.js', exportName: 'Entry', props: {} } } },
      )

      expect(custom.checked).toBe(false)
    })

    it('does not turn a chosen radio into a checked checkbox', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<input type="radio" name="ship" value="std" checked><input type="radio" name="ship" value="express">'
      form.querySelectorAll('input')[1].click()

      diffDom(
        form,
        '<input type="text" name="email"><input type="checkbox" name="terms" value="yes">',
      )

      expect(new FormData(form).get('terms')).toBe(null)
    })

    it('keeps a keyed radio chosen when another radio takes its old value', () => {
      let form = document.createElement('form')
      function radios(values: number[]) {
        return ['a', 'b', 'c']
          .map(
            (key, index) =>
              `<input type="radio" name="r" data-rmx-key="${key}" value="${values[index]}" ${index === 0 ? 'checked' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = radios([1, 2, 3])
      let b = form.querySelectorAll('input')[1]
      b.click()

      diffDom(form, radios([2, 3, 4]))

      expect(b.checked).toBe(true)
      expect(new FormData(form).get('r')).toBe('3')
    })

    it('shows the default when the chosen radio becomes disabled', () => {
      let form = document.createElement('form')
      function sizes(disabled: string) {
        return ['S', 'M']
          .map(
            (value) =>
              `<input type="radio" name="size" value="${value}" ${value === 'S' ? 'checked' : ''} ${value === disabled ? 'disabled' : ''}>`,
          )
          .join('')
      }
      form.innerHTML = sizes('')
      form.querySelectorAll('input')[1].click()

      diffDom(form, sizes('M'))

      expect(new FormData(form).get('size')).toBe('S')
    })

    it('shows the default when the chosen radio is removed', () => {
      let form = document.createElement('form')
      form.innerHTML =
        '<input type="radio" name="size" value="S" checked>' +
        '<input type="radio" name="size" value="M">' +
        '<input type="radio" name="size" value="L">'
      form.querySelector<HTMLInputElement>('input[value="L"]')?.click()

      diffDom(
        form,
        '<input type="radio" name="size" value="S" checked>' +
          '<input type="radio" name="size" value="M">',
      )

      expect(new FormData(form).get('size')).toBe('S')
    })

    it('preserves current input value when incoming html changes value', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input value="server">'
      let input = container.querySelector('input')
      invariant(input)
      input.value = 'user'

      diffDom(container, '<input value="server-next">')

      expect(input.value).toBe('user')
      expect(input.defaultValue).toBe('server-next')
    })

    it('does not morph a hidden input into a text field', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="hidden" name="id" value="1">'
      let hidden = container.querySelector('input')

      diffDom(container, '<input type="text" name="title" value="Blue Train">')
      let text = container.querySelector('input')
      invariant(text)
      expect(text).not.toBe(hidden)
      expect(text.value).toBe('Blue Train')

      diffDom(container, '<input name="artist" value="Coltrane">')
      expect(container.querySelector('input')).toBe(text)
      expect(text.value).toBe('Coltrane')

      text.value = 'typed'
      diffDom(container, '<input type="hidden" name="id" value="2">')
      expect(container.querySelector('input')?.value).toBe('2')
    })

    it('does not morph a keyed hidden input into a text field', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="hidden" data-rmx-key="title" value="1">'

      diffDom(container, '<input type="text" data-rmx-key="title" value="2">')
      let text = container.querySelector('input')
      invariant(text)
      expect(text.value).toBe('2')

      diffDom(container, '<input type="text" data-rmx-key="title" value="3">')
      expect(container.querySelector('input')).toBe(text)
      expect(text.value).toBe('3')
    })

    it('does not carry a range value into a text field', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="range" name="volume">'

      diffDom(container, '<input type="text" name="volume">')

      expect(container.querySelector('input')?.value).toBe('')
    })

    it('keeps an input whose type client code owns', () => {
      let container = document.createElement('div')
      let html =
        '<input type="text" name="w" value="10" data-rmx-preserve-dom>' +
        '<input type="hidden" name="o" data-rmx-preserve-attrs="type">'
      container.innerHTML = html
      let [widget, revealed] = container.querySelectorAll('input')
      widget.type = 'hidden'
      revealed.type = 'text'
      revealed.value = 'typed'

      diffDom(container, html)

      let [nextWidget, nextRevealed] = container.querySelectorAll('input')
      expect(nextWidget).toBe(widget)
      expect(nextRevealed).toBe(revealed)
      expect(widget.type).toBe('hidden')
      expect(revealed.value).toBe('typed')
    })

    it('keeps a client-typed input when the response stops preserving its type', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="hidden" name="o" data-rmx-preserve-attrs="type">'
      let input = container.querySelector('input')
      invariant(input)
      input.type = 'text'
      input.value = 'typed'

      diffDom(container, '<input type="text" name="o">')

      expect(container.querySelector('input')).toBe(input)
      expect(input.value).toBe('typed')
    })

    it('does not reuse an unrelated input for one whose type client code owns', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<input type="hidden" name="id" value="5"><input name="title" value="Old" data-rmx-preserve-dom>'

      diffDom(container, '<input name="title" value="" data-rmx-preserve-dom>')

      let inputs = container.querySelectorAll('input')
      expect(inputs.length).toBe(1)
      expect(inputs[0].name).toBe('title')
    })

    it('follows a new value in an untouched email field that allows several addresses', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="email" name="to" multiple value="a@example.com">'
      let input = container.querySelector('input')
      invariant(input)

      diffDom(container, '<input type="email" name="to" multiple value="b@example.com">')
      expect(input.value).toBe('b@example.com')

      input.value = 'c@example.com'
      diffDom(container, '<input type="email" name="to" multiple value="d@example.com">')
      expect(input.value).toBe('c@example.com')
    })

    it('keeps an edited email field that allows several addresses', () => {
      trackFormEdits(document)
      let container = document.createElement('div')
      document.body.append(container)
      container.innerHTML = '<input type="email" name="to" multiple value="a@example.com">'
      let input = container.querySelector('input')
      invariant(input)
      // A trailing space is stripped from the value, which then still matches the default.
      input.value = 'a@example.com '
      input.dispatchEvent(new Event('input', { bubbles: true }))

      diffDom(container, '<input type="email" name="to" multiple value="c@example.com">')

      expect(input.value).toBe('a@example.com')
      container.remove()
    })

    it('shows the value of an email field that gains the multiple attribute', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="email" name="to">'

      diffDom(container, '<input type="email" name="to" value="a@example.com" multiple>')

      expect(container.querySelector('input')?.value).toBe('a@example.com')
    })

    it('recomputes an untouched range value when its limits change', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="range" min="0" max="10" value="50">'

      diffDom(container, '<input type="range" min="0" max="100" value="50">')

      expect(container.querySelector('input')?.value).toBe('50')
    })

    it('recomputes a preserved value attribute when the type changes', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="date" value="soon" data-rmx-preserve-attrs="value">'

      diffDom(container, '<input type="text" value="later" data-rmx-preserve-attrs="value">')

      expect(container.querySelector('input')?.value).toBe('soon')
    })

    it('recomputes an untouched value when the type changes', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="date" name="when" value="soon">'

      diffDom(container, '<input type="text" name="when" value="soon">')

      expect(container.querySelector('input')?.value).toBe('soon')
    })

    it('keeps typed text when a password field is revealed', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="password" name="password">'
      let input = container.querySelector('input')
      invariant(input)
      input.value = 'secret'

      diffDom(container, '<input type="text" name="password">')

      expect(container.querySelector('input')).toBe(input)
      expect(input.value).toBe('secret')
    })

    it('applies new range limits before the value', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input type="range" min="0" max="10" value="5">'
      let input = container.querySelector('input')
      invariant(input)

      diffDom(container, '<input type="range" value="50" min="0" max="100">')

      expect(input.value).toBe('50')
    })

    it('does not carry typed input into a different field when siblings reorder', () => {
      let container = document.createElement('div')
      container.innerHTML = '<input name="email"><p>Hint</p>'
      let input = container.querySelector('input')
      invariant(input)
      input.value = 'user@example.com'

      diffDom(container, '<p>Hint</p><input name="search">')

      let nextInput = container.querySelector('input')
      invariant(nextInput)
      expect(nextInput).not.toBe(input)
      expect(nextInput.name).toBe('search')
      expect(nextInput.value).toBe('')
    })

    it('preserves current textarea value when incoming html changes its text', () => {
      let container = document.createElement('div')
      container.innerHTML = '<textarea>server</textarea>'
      let textarea = container.querySelector('textarea')
      invariant(textarea)
      textarea.value = 'user'

      diffDom(container, '<textarea>server-next</textarea>')

      expect(textarea.value).toBe('user')
      expect(textarea.defaultValue).toBe('server-next')
    })

    it('removes client-added element children when incoming html has none', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div></div>'
      let div = container.querySelector('div')
      invariant(div)

      let button = document.createElement('button')
      button.textContent = 'Search'
      div.append(button)

      diffDom(container, '<div></div>')

      expect(container.firstElementChild).toBe(div)
      expect(div.firstElementChild).toBeNull()
      expect(button.isConnected).toBe(false)
    })

    it('preserves data-rmx-preserve-dom element attributes and children', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-preserve-dom data-state="client"><button>Client</button></div>'
      let div = container.querySelector('div')
      invariant(div)
      let button = div.querySelector('button')
      invariant(button)

      diffDom(container, '<div data-rmx-preserve-dom data-state="server"><span>Server</span></div>')

      expect(container.firstElementChild).toBe(div)
      expect(div.getAttribute('data-state')).toBe('client')
      expect(div.firstElementChild).toBe(button)
      expect(div.innerHTML).toBe('<button>Client</button>')
    })

    it('preserves named attributes while reconciling other attributes and children', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div class="layout" data-theme="light" title="Old" data-page="old"><p>Old</p></div>'
      let div = container.querySelector('div')
      invariant(div)
      div.classList.add('dark')
      div.setAttribute('data-theme', 'dark')

      diffDom(
        container,
        '<div data-rmx-preserve-attrs=" class\tdata-theme\nclass " class="new-layout" title="New" lang="en"><p>New</p></div>',
      )

      expect(container.firstElementChild).toBe(div)
      expect(div.className).toBe('layout dark')
      expect(div.getAttribute('data-theme')).toBe('dark')
      expect(div.getAttribute('title')).toBe('New')
      expect(div.getAttribute('lang')).toBe('en')
      expect(div.hasAttribute('data-page')).toBe(false)
      expect(div.innerHTML).toBe('<p>New</p>')
    })

    it('preserves the absence of attributes removed by client code', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div class="dark" data-theme="dark"></div>'
      let div = container.querySelector('div')
      invariant(div)
      div.removeAttribute('class')
      div.removeAttribute('data-theme')

      diffDom(
        container,
        '<div data-rmx-preserve-attrs="class data-theme" class="dark" data-theme="dark"></div>',
      )

      expect(div.hasAttribute('class')).toBe(false)
      expect(div.hasAttribute('data-theme')).toBe(false)
    })

    it('uses the incoming preservation list when ownership changes', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-preserve-attrs="class data-theme" class="dark" data-theme="dark"></div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(
        container,
        '<div data-rmx-preserve-attrs="data-theme" class="light" data-theme="light"></div>',
      )

      expect(div.className).toBe('light')
      expect(div.getAttribute('data-theme')).toBe('dark')
      expect(div.getAttribute('data-rmx-preserve-attrs')).toBe('data-theme')
    })

    it('returns attributes to normal reconciliation when the preservation list is empty', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-preserve-attrs="class data-theme" class="dark" data-theme="dark"></div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(container, '<div data-rmx-preserve-attrs="" class="light"></div>')

      expect(div.className).toBe('light')
      expect(div.hasAttribute('data-theme')).toBe(false)
      expect(div.getAttribute('data-rmx-preserve-attrs')).toBe('')
    })

    it('returns attributes to normal reconciliation when the preservation list is omitted', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-preserve-attrs="class data-theme" class="dark" data-theme="dark"></div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(container, '<div data-theme="light"></div>')

      expect(div.hasAttribute('class')).toBe(false)
      expect(div.getAttribute('data-theme')).toBe('light')
      expect(div.hasAttribute('data-rmx-preserve-attrs')).toBe(false)
    })

    it('preserves named SVG attributes without changing their case', () => {
      let container = document.createElement('div')
      container.innerHTML = '<svg viewBox="0 0 10 10"><circle r="2"></circle></svg>'
      let svg = container.querySelector('svg')
      invariant(svg)
      svg.setAttribute('viewBox', '0 0 20 20')

      diffDom(
        container,
        '<svg data-rmx-preserve-attrs="viewBox" viewBox="0 0 10 10"><circle r="4"></circle></svg>',
      )

      expect(svg.getAttribute('viewBox')).toBe('0 0 20 20')
      expect(svg.querySelector('circle')?.getAttribute('r')).toBe('4')
    })

    it('does not preserve descendants with an attribute preservation list', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div class="dark"><span class="old">Old</span></div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(
        container,
        '<div data-rmx-preserve-attrs="class" class="light"><span class="new">New</span></div>',
      )

      expect(div.className).toBe('dark')
      expect(div.innerHTML).toBe('<span class="new">New</span>')
    })

    it('can replace and remove elements with preserved attributes', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div data-rmx-preserve-attrs="class" class="dark">Old</div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(container, '<section data-rmx-preserve-attrs="class" class="light">New</section>')

      expect(container.contains(div)).toBe(false)
      expect(container.firstElementChild?.getAttribute('class')).toBe('light')
      expect(container.textContent).toBe('New')

      diffDom(container, '')

      expect(container.childNodes).toHaveLength(0)
    })

    it('preserves the whole DOM when both preservation attributes are present', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div class="dark" data-theme="dark"><p>Client</p></div>'
      let div = container.querySelector('div')
      invariant(div)

      diffDom(
        container,
        '<div data-rmx-preserve-dom data-rmx-preserve-attrs="class" class="light" data-theme="light"><p>Server</p></div>',
      )

      expect(div.className).toBe('dark')
      expect(div.getAttribute('data-theme')).toBe('dark')
      expect(div.innerHTML).toBe('<p>Client</p>')
    })

    it('preserves data-rmx-preserve-dom custom element children added during initialization', () => {
      let tagName = 'mock-pagefind-modal-trigger-lifecycle'
      if (!customElements.get(tagName)) {
        customElements.define(
          tagName,
          class MockPagefindModalTrigger extends HTMLElement {
            #initialized = false

            connectedCallback() {
              if (this.#initialized) return
              this.#initialized = true

              this.innerHTML = ''
              let button = document.createElement('button')
              button.type = 'button'
              button.className = 'pf-trigger-btn'
              button.textContent = 'Search'
              this.appendChild(button)
            }

            disconnectedCallback() {
              this.#initialized = false
            }
          },
        )
      }

      let container = document.createElement('div')
      document.body.appendChild(container)

      try {
        let trigger = document.createElement(tagName)
        container.appendChild(trigger)
        let button = trigger.querySelector('button')
        invariant(button)

        diffDom(container, `<${tagName} data-rmx-preserve-dom></${tagName}>`)

        expect(container.firstElementChild).toBe(trigger)
        expect(trigger.hasAttribute('data-rmx-preserve-dom')).toBe(true)
        expect(trigger.querySelector('button')).toBe(button)
        expect(button.isConnected).toBe(true)
      } finally {
        container.remove()
      }
    })

    it('can pair data-rmx-preserve-dom elements with data-rmx-key before index fallback moves them', () => {
      let tagName = 'mock-pagefind-modal-lifecycle'
      let connects = 0
      let disconnects = 0

      if (!customElements.get(tagName)) {
        customElements.define(
          tagName,
          class MockPagefindModal extends HTMLElement {
            connectedCallback() {
              connects++
            }

            disconnectedCallback() {
              disconnects++
            }
          },
        )
      }

      let container = document.createElement('div')
      document.body.appendChild(container)

      try {
        container.innerHTML = `<section><span>Old</span><${tagName} data-rmx-key="modal" data-rmx-preserve-dom><dialog>Client</dialog></${tagName}></section>`
        let modal = container.querySelector(tagName)
        invariant(modal)
        let dialog = modal.querySelector('dialog')
        invariant(dialog)
        connects = 0
        disconnects = 0

        diffDom(
          container,
          `<section><span>New</span><p>Inserted</p><${tagName} data-rmx-key="modal" data-rmx-preserve-dom></${tagName}></section>`,
        )

        expect(container.querySelector(tagName)).toBe(modal)
        expect(modal.querySelector('dialog')).toBe(dialog)
        expect(modal.innerHTML).toBe('<dialog>Client</dialog>')
        expect(connects).toBe(0)
        expect(disconnects).toBe(0)
      } finally {
        container.remove()
      }
    })

    it('does not reconnect keyed data-rmx-preserve-dom elements during reordering', () => {
      let tagName = 'mock-pagefind-modal-stationary'
      let connects = 0
      let disconnects = 0

      if (!customElements.get(tagName)) {
        customElements.define(
          tagName,
          class MockPagefindModal extends HTMLElement {
            connectedCallback() {
              connects++
            }

            disconnectedCallback() {
              disconnects++
            }
          },
        )
      }

      let container = document.createElement('div')
      document.body.appendChild(container)

      try {
        container.innerHTML = `<section><${tagName} data-rmx-key="modal" data-rmx-preserve-dom><dialog>Client</dialog></${tagName}><p data-rmx-key="a">A</p><p data-rmx-key="b">B</p></section>`
        let section = container.querySelector('section')
        invariant(section)
        let [modal, a, b] = Array.from(section.children)
        let dialog = modal.querySelector('dialog')
        invariant(dialog)
        connects = 0
        disconnects = 0

        diffDom(
          container,
          `<section><p data-rmx-key="a">A</p><p data-rmx-key="b">B</p><${tagName} data-rmx-key="modal" data-rmx-preserve-dom></${tagName}></section>`,
        )

        expect(Array.from(section.children)).toEqual([a, b, modal])
        expect(modal.querySelector('dialog')).toBe(dialog)
        expect(connects).toBe(0)
        expect(disconnects).toBe(0)
      } finally {
        container.remove()
      }
    })

    it('moves siblings across multiple preserved DOM elements without detaching them', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-key="first" data-rmx-preserve-dom></div>' +
        '<p data-rmx-key="a">A</p><p data-rmx-key="b">B</p>' +
        '<div data-rmx-key="second" data-rmx-preserve-dom></div>' +
        '<p data-rmx-key="c">C</p><p data-rmx-key="d">D</p>'
      let [first, a, b, second, c, d] = Array.from(container.children)
      let mutations = recordMutations(container)

      diffDom(
        container,
        '<p data-rmx-key="c">C</p>' +
          '<div data-rmx-key="first" data-rmx-preserve-dom></div>' +
          '<div data-rmx-key="second" data-rmx-preserve-dom></div>' +
          '<p data-rmx-key="a">A</p><p data-rmx-key="b">B</p><p data-rmx-key="d">D</p>',
      )

      expect(Array.from(container.children)).toEqual([c, first, second, a, b, d])
      let { removed } = mutations()
      expect(removed).not.toContain(first)
      expect(removed).not.toContain(second)
    })

    it('minimizes sibling moves between preserved DOM elements', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<div data-rmx-key="first" data-rmx-preserve-dom></div>' +
        '<p data-rmx-key="a">A</p><p data-rmx-key="b">B</p>' +
        '<p data-rmx-key="c">C</p><p data-rmx-key="d">D</p>' +
        '<div data-rmx-key="last" data-rmx-preserve-dom></div>'
      let [first, a, b, c, d, last] = Array.from(container.children)
      let mutations = recordMutations(container)

      diffDom(
        container,
        '<div data-rmx-key="first" data-rmx-preserve-dom></div>' +
          '<p data-rmx-key="d">D</p><p data-rmx-key="a">A</p>' +
          '<p data-rmx-key="b">B</p><p data-rmx-key="c">C</p>' +
          '<div data-rmx-key="last" data-rmx-preserve-dom></div>',
      )

      expect(Array.from(container.children)).toEqual([first, d, a, b, c, last])
      expect(mutations().removed).toEqual([d])
    })

    it('preserves current select value when incoming html changes selected options', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option value="a">A</option><option value="b">B</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      let first = select.options.item(0)
      let second = select.options.item(1)
      invariant(first && second)
      select.value = 'b'

      diffDom(
        container,
        '<select><option value="a" selected>A</option><option value="b">B</option></select>',
      )

      expect(select.value).toBe('b')
      expect(first.selected).toBe(false)
      expect(second.selected).toBe(true)
      expect(first.defaultSelected).toBe(true)
    })

    it('updates the implicit selection after a disabled optgroup', () => {
      let container = document.createElement('div')
      let group = '<optgroup disabled><option>A</option></optgroup>'
      let html = `<select>${group}<option>B</option><option>C</option></select>`
      container.innerHTML = html
      let select = container.querySelector('select')
      invariant(select)
      // WebKit's parser leaves the disabled A selected. Chromium and Firefox select B.
      select.selectedIndex = 0

      diffDom(container, html)
      expect(select.value).toBe('A')

      diffDom(container, `<select>${group}<option>B</option><option selected>C</option></select>`)
      expect(select.value).toBe('C')
    })

    it('keeps the implicit selection of a disabled select', () => {
      let form = document.createElement('form')
      let select = '<select name="format"><option>LP</option><option>EP</option></select>'
      form.innerHTML = `<fieldset disabled>${select}</fieldset><select name="speed" disabled><option>33</option><option>45</option></select>`

      diffDom(
        form,
        `<fieldset disabled>${select}</fieldset><select name="speed" disabled><option>33</option><option>45</option></select>`,
      )
      diffDom(
        form,
        `<fieldset>${select}</fieldset><select name="speed"><option>33</option><option>45</option></select>`,
      )

      let data = new FormData(form)
      expect(data.get('format')).toBe('LP')
      expect(data.get('speed')).toBe('33')
    })

    it('keeps an edited selection when a frame renders the options', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option>A</option><option>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'B'

      diffDom(select, '<option>A</option><option>B</option><option selected>C</option>')

      expect(select.value).toBe('B')
    })

    it('keeps a chosen keyed option whose label changes in place', () => {
      let container = document.createElement('div')
      function slots(left: number) {
        return `<select><option data-rmx-key="9">09:00 (5 left)</option><option data-rmx-key="10">10:00 (${left} left)</option></select>`
      }
      container.innerHTML = slots(3)
      let select = container.querySelector('select')
      invariant(select)
      select.selectedIndex = 1

      diffDom(container, slots(2))

      expect(select.value).toBe('10:00 (2 left)')
    })

    it('shows the default when a new list replaces the chosen option', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option value="" selected>Choose</option><option>AL</option><option>CA</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'CA'

      diffDom(
        container,
        '<select><option value="" selected>Choose</option><option>AB</option><option>BC</option></select>',
      )

      expect(select.value).toBe('')
    })

    it('keeps a disabled default selected in an edited list box', () => {
      let container = document.createElement('div')
      let html =
        '<select multiple size="3"><option selected disabled>Base</option><option>B</option><option>C</option></select>'
      container.innerHTML = html
      let select = container.querySelector('select')
      invariant(select)
      select.options[2].selected = true

      diffDom(container, html)

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['Base', 'C'])
    })

    it('treats options wrapped inside a disabled optgroup as disabled', () => {
      let container = document.createElement('div')
      container.innerHTML = '<select><option>A</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      let next =
        '<select><optgroup disabled label="G"><div><option>A</option></div></optgroup><option>C</option></select>'
      let template = document.createElement('template')
      template.innerHTML = next
      // Only engines with customizable selects keep the wrapper.
      if (!template.content.querySelector('optgroup > div')) return

      diffDom(container, next)

      expect(select.value).toBe('C')
    })

    it('shows the default when a cleared list box becomes a dropdown', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select size="3"><option>A</option><option selected>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.selectedIndex = -1
      select.dispatchEvent(new Event('input', { bubbles: true }))

      diffDom(
        container,
        '<select><option>A</option><option>B</option><option selected>C</option></select>',
      )

      expect(select.value).toBe('C')
    })

    it('sees a reset after an edited form moves into a shadow root', () => {
      trackFormEdits(document)
      let form = document.createElement('form')
      form.innerHTML = '<select><option>A</option><option>B</option></select>'
      document.body.append(form)
      let select = form.querySelector('select')
      invariant(select)
      select.value = 'B'
      select.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      let host = document.createElement('div')
      document.body.append(host)
      host.attachShadow({ mode: 'open' }).append(form)
      form.reset()

      diffDom(form, '<select><option>A</option><option selected>B</option></select>')

      expect(select.value).toBe('B')
      host.remove()
    })

    it('keeps a list box cleared down to its disabled default', () => {
      let container = document.createElement('div')
      let html =
        '<select multiple size="3"><option selected disabled>Base</option><option selected>B</option><option>C</option></select>'
      container.innerHTML = html
      let select = container.querySelector('select')
      invariant(select)
      select.options[1].selected = false

      diffDom(container, html)

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['Base'])
    })

    it('shows the defaults when the only option chosen in a list box becomes disabled', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select multiple size="3"><option selected>A</option><option>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.options[0].selected = false
      select.options[2].selected = true

      diffDom(
        container,
        '<select multiple size="3"><option selected>A</option><option>B</option><option disabled>C</option></select>',
      )

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['A'])
    })

    it('selects a disabled default the response adds to an edited list box', () => {
      let container = document.createElement('div')
      let options =
        '<option selected disabled>Base</option><option>B</option><option selected>C</option>'
      container.innerHTML = `<select multiple size="4">${options}</select>`
      let select = container.querySelector('select')
      invariant(select)
      select.options[1].selected = true

      diffDom(
        container,
        `<select multiple size="4">${options}<option selected disabled>New</option></select>`,
      )

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual([
        'Base',
        'B',
        'C',
        'New',
      ])
    })

    it('shows the default when the chosen option becomes disabled', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option>A</option><option>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'B'

      diffDom(
        container,
        '<select><option>A</option><option disabled>B</option><option>C</option></select>',
      )

      expect(select.value).toBe('A')
    })

    it('shows the default when a cleared multiple select becomes a dropdown', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select multiple size="3"><option selected>A</option><option>B</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.options[0].selected = false

      diffDom(container, '<select><option>A</option><option selected>B</option></select>')

      expect(select.value).toBe('B')
    })

    it('keeps an edited selection when a frame renders options inside a wrapper', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><div><option>A</option><option>B</option><option>C</option></div></select>'
      let select = container.querySelector('select')
      let wrapper = select?.querySelector('div')
      invariant(select)
      // Only engines with customizable selects keep the wrapper.
      if (!wrapper) return
      select.value = 'B'

      diffDom(wrapper, '<option>A</option><option>B</option><option selected>C</option>')

      expect(select.value).toBe('B')
    })

    it('shows the chosen option in selectedcontent', () => {
      let container = document.createElement('div')
      document.body.append(container)
      let html =
        '<select><button><selectedcontent></selectedcontent></button><option>A</option><option>B</option><option>C</option></select>'
      container.innerHTML = html
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'C'
      let content = select.querySelector('selectedcontent')
      // Only engines with customizable selects fill selectedcontent.
      if (content?.textContent !== 'C') return container.remove()

      diffDom(container, html)

      expect(select.querySelector('selectedcontent')?.textContent).toBe('C')
      container.remove()
    })

    it('tracks edits in a shadow root that a form moves into after rendering', () => {
      trackFormEdits(document)
      let host = document.createElement('div')
      document.body.append(host)
      let shadow = host.attachShadow({ mode: 'open' })
      let form = document.createElement('form')
      form.innerHTML = '<select><option>A</option><option>B</option></select>'
      shadow.append(form)
      let select = form.querySelector('select')
      invariant(select)
      for (let value of ['B', 'A']) {
        select.value = value
        select.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
      }
      form.reset()

      diffDom(form, '<select><option>A</option><option selected>B</option></select>')

      expect(select.value).toBe('B')
      host.remove()
    })

    it('shows the default when the chosen option is removed instead of its neighbor', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option>A</option><option>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'B'

      diffDom(container, '<select><option>A</option><option>C</option></select>')

      expect(select.value).toBe('A')
    })

    it('follows new defaults after the chosen option is removed', () => {
      trackFormEdits(document)
      let form = document.createElement('form')
      document.body.append(form)
      form.innerHTML = '<select><option>A</option><option>B</option><option>C</option></select>'
      let select = form.querySelector('select')
      invariant(select)
      select.value = 'B'
      select.dispatchEvent(new Event('input', { bubbles: true }))

      diffDom(form, '<select><option>A</option><option>C</option></select>')
      expect(select.value).toBe('A')
      diffDom(form, '<select><option>A</option><option selected>C</option></select>')
      expect(select.value).toBe('C')
      form.remove()
    })

    it('uses the last selected attribute as the default', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option selected>A</option><option selected>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      expect(select.value).toBe('B')

      diffDom(
        container,
        '<select><option selected>A</option><option>B</option><option selected>C</option></select>',
      )

      expect(select.value).toBe('C')
    })

    it('leaves a list box without a selected option empty', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select size="3"><option selected>A</option><option>B</option></select>'
      let select = container.querySelector('select')
      invariant(select)

      diffDom(container, '<select size="3"><option>A</option><option>B</option></select>')

      expect(select.selectedIndex).toBe(-1)
    })

    it('submits the new implicit default when the first option becomes disabled', () => {
      let form = document.createElement('form')
      form.innerHTML = '<select name="side"><option>A</option><option>B</option></select>'

      diffDom(form, '<select name="side"><option disabled>A</option><option>B</option></select>')

      expect(new FormData(form).get('side')).toBe('B')
    })

    it('keeps an edited selection by value when the options reorder', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select><option>A</option><option>B</option><option>C</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.value = 'B'

      diffDom(
        container,
        '<select><option>B</option><option>C</option><option selected>A</option></select>',
      )
      expect(select.value).toBe('B')

      diffDom(container, '<select><option>C</option><option selected>A</option></select>')
      expect(select.value).toBe('A')
    })

    it('keeps a cleared selection when incoming html selects an option', () => {
      let container = document.createElement('div')
      container.innerHTML = '<select><option>A</option><option>B</option></select>'
      let select = container.querySelector('select')
      invariant(select)
      select.selectedIndex = -1

      diffDom(container, '<select><option>A</option><option selected>B</option></select>')

      expect(select.selectedIndex).toBe(-1)
      expect(select.options[1].defaultSelected).toBe(true)
    })

    it('keeps the choices of an edited multiple select by value', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<form><select multiple><option>A</option><option selected>B</option><option>C</option></select></form>'
      let form = container.querySelector('form')
      let select = container.querySelector('select')
      invariant(form && select)
      select.options[0].selected = true
      select.options[1].selected = false
      select.options[2].selected = true

      diffDom(
        container,
        '<form><select multiple><option>D</option><option>A</option><option selected>B</option><option>C</option></select></form>',
      )

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['A', 'C'])
      form.reset()
      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['B'])
    })

    it('updates an untouched multiple select to the new defaults', () => {
      let container = document.createElement('div')
      container.innerHTML =
        '<select multiple><option selected>A</option><option>B</option></select>'
      let select = container.querySelector('select')
      invariant(select)

      diffDom(container, '<select multiple><option>A</option><option selected>B</option></select>')

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['B'])
    })

    it('drops the implicit selection when a select becomes multiple', () => {
      let container = document.createElement('div')
      container.innerHTML = '<select><option>A</option><option>B</option></select>'
      let select = container.querySelector('select')
      invariant(select)

      diffDom(container, '<select multiple><option>A</option><option selected>B</option></select>')

      expect(Array.from(select.selectedOptions, (option) => option.value)).toEqual(['B'])
    })

    it('preserves current popover visibility when incoming html removes popover', () => {
      let container = document.createElement('div')
      container.innerHTML = '<div popover="auto">Hello</div>'
      let popover = container.querySelector('div')
      invariant(popover)
      document.body.appendChild(container)

      try {
        expect(typeof popover.showPopover).toBe('function')
        popover.showPopover()

        diffDom(container, '<div>Hello</div>')

        expect(popover.matches(':popover-open')).toBe(true)
        expect(popover.getAttribute('popover')).toBe('auto')
      } finally {
        container.remove()
      }
    })
  })
})
