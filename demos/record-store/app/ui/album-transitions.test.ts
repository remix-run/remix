import * as assert from 'remix/assert'
import { createElement } from 'remix/component'
import { renderToString } from 'remix/component/server'
import { describe, it } from 'remix/test'

import {
  albumCoverTransition,
  getAlbumTransitionType,
  transitionView,
} from './album-transitions.ts'

describe('album transitions', () => {
  it('selects the incoming cover for push and replace navigations', () => {
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'push',
        fromSlug: 'overpass-stereo',
        toSlug: 'night-freight',
      }),
      'album-cover-night-freight',
    )
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'replace',
        fromSlug: 'night-freight',
        toSlug: 'velvet-static',
      }),
      'album-cover-velvet-static',
    )
  })

  it('returns the outgoing faceout on Back even when the destination has another cover', () => {
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'traverse',
        fromIndex: 1,
        currentIndex: 0,
        fromSlug: 'night-freight',
        toSlug: 'overpass-stereo',
      }),
      'album-cover-night-freight',
    )
  })

  it('opens the incoming cover on Forward and treats missing history indices as ordinary navigation', () => {
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'traverse',
        fromIndex: 0,
        currentIndex: 1,
        fromSlug: 'overpass-stereo',
        toSlug: 'night-freight',
      }),
      'album-cover-night-freight',
    )
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'traverse',
        fromSlug: 'overpass-stereo',
        toSlug: 'night-freight',
      }),
      'album-cover-night-freight',
    )
  })

  it('uses the available cover when the preferred side is missing and omits type without covers', () => {
    assert.equal(
      getAlbumTransitionType({ navigationType: 'push', fromSlug: 'night-freight' }),
      'album-cover-night-freight',
    )
    assert.equal(
      getAlbumTransitionType({
        navigationType: 'traverse',
        fromIndex: 1,
        currentIndex: 0,
        toSlug: 'night-freight',
      }),
      'album-cover-night-freight',
    )
    assert.equal(getAlbumTransitionType({ navigationType: 'push' }), undefined)
  })

  it('applies transition types when starting a view transition', async () => {
    let fixture = setup()
    await transitionView(fixture.commit, {
      ...fixture.options,
      types: ['album-cover-night-freight'],
    })
    assert.deepEqual([...fixture.transitions[0].types], ['album-cover-night-freight'])
    assert.equal(fixture.updates[0], fixture.commit)
    assert.equal(fixture.commits, 1)
  })

  it('commits frame loads, mutations, and reloads without starting page transitions', async () => {
    let fixture = setup()
    await transitionView(fixture.commit, { ...fixture.options, target: 'cart-button-1' })
    await transitionView(fixture.commit, { ...fixture.options, navigationType: undefined })
    await transitionView(fixture.commit, { ...fixture.options, navigationType: 'reload' })
    assert.equal(fixture.commits, 3)
    assert.equal(fixture.transitions.length, 0)
  })

  it('commits directly for reduced motion, unsupported browsers, and aborted navigations', async () => {
    let fixture = setup()
    await transitionView(fixture.commit, { ...fixture.options, reducedMotion: true })
    await transitionView(fixture.commit, {
      ...fixture.options,
      startViewTransition: undefined,
    })
    fixture.controller.abort()
    await transitionView(fixture.commit, fixture.options)
    assert.equal(fixture.commits, 3)
    assert.equal(fixture.transitions.length, 0)
  })

  it('skips an active transition on abort and removes its listener after completion', async () => {
    let fixture = setup()
    let rendered = Promise.withResolvers<void>()
    let finished = Promise.withResolvers<void>()
    let startViewTransition = (update: () => Promise<void>) => {
      let transition = fixture.options.startViewTransition(update)
      rendered.resolve(transition.updateCallbackDone)
      return { ...transition, finished: finished.promise }
    }
    let pending = transitionView(fixture.commit, { ...fixture.options, startViewTransition })
    await rendered.promise
    fixture.controller.abort()
    assert.equal(fixture.skips, 1)
    finished.resolve()
    await pending

    let completed = setup()
    await transitionView(completed.commit, completed.options)
    completed.controller.abort()
    assert.equal(completed.skips, 0)
  })

  it('scopes the static cover name to the selected slug transition type', async () => {
    let html = await renderToString(
      createElement('img', { mix: albumCoverTransition('night-freight') }),
    )
    assert.match(html, /:root:active-view-transition-type\(album-cover-night-freight\)/)
    assert.match(html, /view-transition-name:\s*album-cover\b/)
    assert.doesNotMatch(html, /view-transition-class/)
  })
})

function setup() {
  let controller = new AbortController()
  let commits = 0
  let skips = 0
  let transitions: ViewTransition[] = []
  let updates: Array<() => Promise<void>> = []
  async function commit() {
    commits++
  }
  return {
    controller,
    commit,
    transitions,
    updates,
    get commits() {
      return commits
    },
    get skips() {
      return skips
    },
    options: {
      navigationType: 'push' as const,
      reducedMotion: false,
      signal: controller.signal,
      startViewTransition(update: () => Promise<void>): ViewTransition {
        updates.push(update)
        let committed = Promise.resolve().then(update)
        let transition = {
          types: new Set<string>(),
          ready: committed,
          updateCallbackDone: committed,
          finished: committed,
          skipTransition() {
            skips++
          },
        }
        transitions.push(transition)
        return transition
      },
    },
  }
}
