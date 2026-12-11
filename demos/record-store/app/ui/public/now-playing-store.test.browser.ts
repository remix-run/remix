import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { createNowPlayingStore, type PlayerAlbum } from './now-playing-store.ts'

const FIRST_ALBUM: PlayerAlbum = {
  slug: 'overpass-stereo',
  title: 'Overpass Stereo',
  artist: 'Signal Nine',
  coverThumbnailUrl: '/assets/overpass-stereo.webp',
  previewTitle: 'Opening Static',
  previewUrl: '/audio/opening-static.mp3',
}

const SECOND_ALBUM: PlayerAlbum = {
  slug: 'night-bus',
  title: 'Night Bus',
  artist: 'Concrete Echo',
  coverThumbnailUrl: '/assets/night-bus.webp',
  previewTitle: 'Last Stop',
  previewUrl: '/audio/last-stop.mp3',
}

const CLIP_DURATION = 12.5

interface FakeClipSource {
  context: AudioContext
  buffer: AudioBuffer | null
  onended: (() => void) | null
  started: boolean
  stopped: boolean
}

function createHarness(options: { deferLoad?: boolean; failFirstLoad?: boolean } = {}) {
  let contextCreations = 0
  let suspendCalls = 0
  let resumeCalls = 0
  let state: AudioContextState = 'running'
  let currentTime = 0
  let clipUrls: string[] = []
  let sources: FakeClipSource[] = []
  let closed: string[] = []
  let loadDeferred = Promise.withResolvers<void>()

  function createFakeContext(name: string) {
    let context = {
      get state() {
        return state
      },
      get currentTime() {
        return currentTime
      },
      destination: {} as AudioDestinationNode,
      async suspend() {
        suspendCalls++
        state = 'suspended'
      },
      async resume() {
        resumeCalls++
        state = 'running'
      },
      async close() {
        closed.push(name)
      },
      createBufferSource() {
        let source: FakeClipSource = {
          context,
          buffer: null,
          onended: null,
          started: false,
          stopped: false,
        }
        sources.push(source)
        return Object.assign(source, {
          connect() {},
          disconnect() {},
          start() {
            source.started = true
          },
          stop() {
            source.stopped = true
          },
        })
      },
    } as unknown as AudioContext
    return context
  }

  let store = createNowPlayingStore({
    createContext() {
      contextCreations++
      state = 'running'
      return createFakeContext('store')
    },
    async loadClip(_context, url) {
      clipUrls.push(url)
      if (options.failFirstLoad && clipUrls.length === 1) {
        throw new Error('Network error loading clip')
      }
      if (options.deferLoad) {
        await loadDeferred.promise
      }
      return { duration: CLIP_DURATION } as AudioBuffer
    },
  })

  return {
    store,
    clipUrls,
    sources,
    closed,
    createFakeContext,
    advanceTime(seconds: number) {
      currentTime += seconds
    },
    resolveLoad() {
      loadDeferred.resolve()
    },
    get contextCreations() {
      return contextCreations
    },
    get suspendCalls() {
      return suspendCalls
    },
    get resumeCalls() {
      return resumeCalls
    },
  }
}

async function waitFor(store: ReturnType<typeof createNowPlayingStore>, predicate: () => boolean) {
  if (predicate()) return
  let controller = new AbortController()
  let ready = Promise.withResolvers<void>()
  store.subscribe(() => {
    if (!predicate()) return
    controller.abort()
    ready.resolve()
  }, controller.signal)
  await ready.promise
}

describe('now playing store', () => {
  it('adopts an AudioContext created during the click and closes extra ones', async () => {
    let harness = createHarness()
    let { store } = harness

    let first = harness.createFakeContext('first')
    store.playAlbum(FIRST_ALBUM, first)
    assert.equal(harness.contextCreations, 0)
    await waitFor(store, () => harness.sources.length === 1)
    assert.equal(harness.sources[0]!.context, first)

    // The open context is kept, so a later gesture context is closed instead of replacing it.
    store.playAlbum(SECOND_ALBUM, harness.createFakeContext('second'))
    await waitFor(store, () => harness.sources.length === 2)
    assert.equal(harness.sources[1]!.context, first)
    assert.deepEqual(harness.closed, ['second'])
  })

  it('lazily creates one AudioContext synchronously, loads the preview, and toggles on the same album', async () => {
    let harness = createHarness()
    let { store } = harness

    assert.equal(harness.contextCreations, 0)
    assert.deepEqual(harness.clipUrls, [])
    assert.equal(store.status, 'idle')
    let initialAlbum = store.album
    assert.equal(initialAlbum, null)

    store.playAlbum(FIRST_ALBUM)
    assert.equal(harness.contextCreations, 1)
    assert.equal(store.status, 'playing')
    assert.equal(store.album?.previewTitle, 'Opening Static')

    await waitFor(store, () => harness.sources.length === 1)
    let source = harness.sources[0]!
    assert.deepEqual(harness.clipUrls, ['/audio/opening-static.mp3'])
    assert.equal(source.started, true)
    assert.equal(source.buffer?.duration, CLIP_DURATION)
    assert.equal(store.duration, CLIP_DURATION)

    harness.advanceTime(4.25)
    assert.equal(store.elapsed, 4.25)

    // Calling playAlbum for the active album toggles pause/resume instead of restarting.
    store.playAlbum(FIRST_ALBUM)
    assert.equal(store.status, 'paused')
    assert.equal(harness.suspendCalls, 1)
    assert.equal(harness.sources.length, 1)

    store.toggle()
    assert.equal(store.status, 'playing')
    assert.equal(harness.resumeCalls, 1)
    assert.equal(harness.sources.length, 1)
  })

  it('switches albums while paused, stopping the old clip and ignoring its late ended event', async () => {
    let harness = createHarness()
    let { store } = harness

    store.playAlbum(FIRST_ALBUM)
    await waitFor(store, () => harness.sources.length === 1)

    // A paused source never fires `ended` on its own, so switching has to stop it.
    store.toggle()
    assert.equal(store.status, 'paused')
    store.playAlbum(SECOND_ALBUM)
    assert.equal(harness.sources[0]!.stopped, true)
    assert.equal(store.status, 'playing')
    assert.equal(harness.resumeCalls, 1)
    await waitFor(store, () => harness.sources.length === 2)
    assert.equal(store.album?.slug, SECOND_ALBUM.slug)
    assert.deepEqual(harness.clipUrls, ['/audio/opening-static.mp3', '/audio/last-stop.mp3'])

    // The first album's source reporting `ended` late must not pause the second album.
    harness.sources[0]!.onended?.()
    await Promise.resolve()
    await Promise.resolve()
    assert.equal(store.status, 'playing')
    assert.equal(store.album?.slug, SECOND_ALBUM.slug)
  })

  it('pauses at the start when the preview ends, replays on toggle(), and stops cleanly', async () => {
    let harness = createHarness()
    let { store } = harness

    let changes = 0
    let controller = new AbortController()
    store.subscribe(() => {
      changes++
    }, controller.signal)

    store.playAlbum(FIRST_ALBUM)
    await waitFor(store, () => harness.sources.length === 1)

    // The preview ends naturally: stay on the album, paused, ready to replay.
    harness.sources[0]!.onended?.()
    await waitFor(store, () => store.status === 'paused')
    assert.equal(store.album?.slug, FIRST_ALBUM.slug)
    assert.equal(store.elapsed, 0)
    assert.equal(store.duration, 30)

    store.toggle()
    await waitFor(store, () => harness.sources.length === 2)
    assert.equal(store.status, 'playing')

    // Only stop() returns to idle, and an aborted subscriber hears nothing more.
    let changesBeforeAbort = changes
    controller.abort()
    store.stop()
    assert.equal(store.status, 'idle')
    assert.equal(store.album, null)
    assert.equal(store.duration, 0)
    assert.equal(harness.sources[1]!.stopped, true)
    assert.equal(changes, changesBeforeAbort)
  })

  it('recovers to idle on clip load failure and retries on the next play', async (t) => {
    let errors: unknown[][] = []
    t.mock.method(console, 'error', (...args: unknown[]) => {
      errors.push(args)
    })

    let harness = createHarness({ failFirstLoad: true })
    let { store } = harness

    store.playAlbum(FIRST_ALBUM)
    await waitFor(store, () => store.status === 'idle')

    assert.equal(harness.clipUrls.length, 1)
    assert.equal(harness.sources.length, 0)
    assert.equal(store.album, null)
    assert.equal(errors.length, 1)

    // Next play fetches the clip again and succeeds.
    store.playAlbum(FIRST_ALBUM)
    await waitFor(store, () => harness.sources.length === 1)
    assert.equal(harness.clipUrls.length, 2)
    assert.equal(store.status, 'playing')
  })

  it('plays nothing when stopped while the clip is still loading', async () => {
    let harness = createHarness({ deferLoad: true })
    let { store } = harness

    store.playAlbum(FIRST_ALBUM)
    assert.equal(harness.contextCreations, 1)
    assert.equal(store.status, 'playing')
    assert.equal(harness.sources.length, 0)

    store.stop()
    assert.equal(store.status, 'idle')

    harness.resolveLoad()
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(harness.sources.length, 0)
    assert.equal(store.status, 'idle')
  })
})
