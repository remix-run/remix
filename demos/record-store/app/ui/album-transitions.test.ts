import * as assert from 'remix/assert'
import { createElement } from 'remix/component'
import { renderToString } from 'remix/component/server'
import { describe, it } from 'remix/test'

import {
  albumCoverTransition,
  getAlbumTransitionTypes,
  transitionView,
} from './album-transitions.ts'

describe('album transitions', () => {
  it('selects album-to-album and the incoming cover for push and replace navigations between albums', () => {
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'push',
        fromSlug: 'overpass-stereo',
        toSlug: 'night-freight',
      }),
      ['album-to-album', 'album-cover-morph', 'album-cover-night-freight'],
    )
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'replace',
        fromSlug: 'night-freight',
        toSlug: 'velvet-static',
      }),
      ['album-to-album', 'album-cover-morph', 'album-cover-velvet-static'],
    )
  })

  it('omits album-to-album when staying on the same album', () => {
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'replace',
        fromSlug: 'overpass-stereo',
        toSlug: 'overpass-stereo',
      }),
      ['album-cover-morph', 'album-cover-overpass-stereo'],
    )
  })

  it('fades details without morphing covers on Back/Forward traversal between two album pages', () => {
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'traverse',
        fromSlug: 'night-freight',
        toSlug: 'overpass-stereo',
      }),
      ['album-to-album'],
    )
  })

  it('morphs cover on Back/Forward traversal between an album page and another page', () => {
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'traverse',
        fromSlug: 'night-freight',
      }),
      ['album-cover-morph', 'album-cover-night-freight'],
    )
    assert.deepEqual(
      getAlbumTransitionTypes({
        navigationType: 'traverse',
        toSlug: 'night-freight',
      }),
      ['album-cover-morph', 'album-cover-night-freight'],
    )
  })

  it('uses the available cover when the preferred side is missing and omits types without covers', () => {
    assert.deepEqual(
      getAlbumTransitionTypes({ navigationType: 'push', fromSlug: 'night-freight' }),
      ['album-cover-morph', 'album-cover-night-freight'],
    )
    assert.deepEqual(getAlbumTransitionTypes({ navigationType: 'push' }), [])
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
