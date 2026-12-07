import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { createNowPlayingStore, type PlayerAlbum, type PlayerTrack } from './now-playing-store.ts'
import {
  composeTrack,
  hashTrackSeed,
  type PlaybackHandle,
  type TrackComposition,
} from './record-synth.ts'

const SAMPLE_ALBUM: PlayerAlbum = {
  slug: 'overpass-stereo',
  title: 'Overpass Stereo',
  artist: 'Signal Nine',
  genre: 'rock',
  href: '/albums/overpass-stereo',
  coverThumbnailUrl: '/assets/cover.webp',
}

const SAMPLE_TRACKS: PlayerTrack[] = [
  { side: 'A', position: 1, title: 'Opening Static' },
  { side: 'A', position: 2, title: 'Concrete Echo' },
  { side: 'B', position: 1, title: 'Night Bus' },
]

interface FakeTrackRun {
  context: BaseAudioContext
  composition: TrackComposition
  stopped: boolean
  currentTime: number
  finish(): void
}

function createHarness(options: { deferLoad?: boolean; failFirstLoad?: boolean } = {}) {
  let contextCreations = 0
  let suspendCalls = 0
  let resumeCalls = 0
  let loadCalls = 0
  let state: AudioContextState = 'running'
  let runs: FakeTrackRun[] = []
  let loadDeferred = Promise.withResolvers<void>()

  let synthModule = {
    hashTrackSeed,
    composeTrack,
    playTrack(context: BaseAudioContext, composition: TrackComposition): PlaybackHandle {
      let ended = Promise.withResolvers<void>()
      let run: FakeTrackRun = {
        context,
        composition,
        stopped: false,
        currentTime: 0,
        finish() {
          ended.resolve()
        },
      }
      runs.push(run)
      return {
        ended: ended.promise,
        getCurrentTime() {
          return run.currentTime
        },
        stop() {
          run.stopped = true
          ended.resolve()
        },
      }
    },
  }

  let store = createNowPlayingStore({
    createContext() {
      contextCreations++
      state = 'running'
      return {
        get state() {
          return state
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
      } as unknown as AudioContext
    },
    async loadSynth() {
      loadCalls++
      if (options.failFirstLoad && loadCalls === 1) {
        throw new Error('Network error loading synth')
      }
      if (options.deferLoad) {
        await loadDeferred.promise
      }
      return synthModule
    },
  })

  return {
    store,
    runs,
    resolveLoad() {
      loadDeferred.resolve()
    },
    get contextCreations() {
      return contextCreations
    },
    get loadCalls() {
      return loadCalls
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
    let closed: string[] = []
    function createGestureContext(name: string) {
      return {
        state: 'running',
        destination: {},
        async close() {
          closed.push(name)
        },
        async resume() {},
        async suspend() {},
      } as unknown as AudioContext
    }

    let first = createGestureContext('first')
    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0, first)
    assert.equal(harness.contextCreations, 0)
    await waitFor(store, () => harness.runs.length === 1)
    assert.equal(harness.runs[0]!.context, first)

    // The open context is kept, so a later gesture context is closed instead of replacing it.
    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 1, createGestureContext('second'))
    await waitFor(store, () => harness.runs.length === 2)
    assert.equal(harness.runs[1]!.context, first)
    assert.deepEqual(closed, ['second'])
  })

  it('lazily creates one AudioContext synchronously, loads synth once, and toggles on the current track', async () => {
    let harness = createHarness()
    let { store } = harness

    assert.equal(harness.contextCreations, 0)
    assert.equal(harness.loadCalls, 0)
    assert.equal(store.status, 'idle')
    let initialTrack = store.currentTrack
    assert.equal(initialTrack, null)

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    assert.equal(harness.contextCreations, 1)
    assert.equal(store.status, 'playing')
    assert.equal(store.currentIndex, 0)
    assert.equal(store.currentTrack?.title, 'Opening Static')

    await waitFor(store, () => harness.runs.length === 1)
    assert.equal(harness.loadCalls, 1)
    assert.equal(store.duration, 30)
    assert.equal(store.hasPrev, true)
    assert.equal(store.hasNext, true)

    harness.runs[0]!.currentTime = 4.25
    assert.equal(store.elapsed, 4.25)

    // Calling playAlbum for the active track toggles pause/resume instead of restarting.
    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    assert.equal(store.status, 'paused')
    assert.equal(harness.suspendCalls, 1)
    assert.equal(harness.runs.length, 1)

    store.toggle()
    assert.equal(store.status, 'playing')
    assert.equal(harness.resumeCalls, 1)
    assert.equal(harness.runs.length, 1)
  })

  it('restarts on prev() past 3s or on track 1, goes back within 3s, and respects next() bounds', async () => {
    let harness = createHarness()
    let { store } = harness

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    await waitFor(store, () => harness.runs.length === 1)

    // On track 1 with elapsed <= 3s, prev() restarts track 1.
    harness.runs[0]!.currentTime = 1.2
    store.prev()
    await waitFor(store, () => harness.runs.length === 2)
    assert.equal(store.currentIndex, 0)
    assert.equal(harness.runs[0]!.stopped, true)

    // Skip while paused resumes playback.
    store.toggle()
    assert.equal(store.status, 'paused')
    store.next()
    await waitFor(store, () => harness.runs.length === 3)
    assert.equal(store.status, 'playing')
    assert.equal(store.currentIndex, 1)
    assert.equal(harness.resumeCalls, 1)

    // On track 2 with elapsed > 3s, prev() restarts track 2 instead of going to track 1.
    harness.runs[2]!.currentTime = 4.5
    store.prev()
    await waitFor(store, () => harness.runs.length === 4)
    assert.equal(store.currentIndex, 1)
    assert.equal(harness.runs[2]!.stopped, true)

    // On track 2 with elapsed <= 3s, prev() goes back to track 1.
    harness.runs[3]!.currentTime = 2.0
    store.prev()
    await waitFor(store, () => harness.runs.length === 5)
    assert.equal(store.currentIndex, 0)

    // next() stops at the last track.
    store.next()
    await waitFor(store, () => harness.runs.length === 6)
    store.next()
    await waitFor(store, () => harness.runs.length === 7)
    assert.equal(store.currentIndex, 2)
    assert.equal(store.hasNext, false)
    store.next()
    assert.equal(store.currentIndex, 2)
    assert.equal(harness.runs.length, 7)
  })

  it('auto-advances on natural end, pauses at track 1 after the last track, and replays on toggle()', async () => {
    let harness = createHarness()
    let { store } = harness

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 1)
    await waitFor(store, () => harness.runs.length === 1)
    assert.equal(store.currentIndex, 1)

    harness.runs[0]!.finish()
    await waitFor(store, () => harness.runs.length === 2)
    assert.equal(store.status, 'playing')
    assert.equal(store.currentIndex, 2)
    assert.equal(store.currentTrack?.title, 'Night Bus')

    // Last track ends naturally: stay on the album, paused at track 1, ready to replay.
    harness.runs[1]!.finish()
    await waitFor(store, () => store.status === 'paused')
    assert.equal(store.album?.slug, SAMPLE_ALBUM.slug)
    assert.equal(store.currentIndex, 0)
    assert.equal(store.currentTrack?.title, 'Opening Static')
    assert.equal(store.elapsed, 0)
    assert.equal(store.duration, 30)

    // toggle() from end-of-record paused state starts track 1 fresh.
    store.toggle()
    await waitFor(store, () => harness.runs.length === 3)
    assert.equal(store.status, 'playing')
    assert.equal(store.currentIndex, 0)

    // Only stop() returns to idle and clears the queue.
    store.stop()
    assert.equal(store.status, 'idle')
    assert.equal(store.album, null)
    assert.equal(store.currentTrack, null)
    assert.equal(store.duration, 0)
  })

  it('recovers to idle on synth load failure and retries on the next play', async (t) => {
    let errors: unknown[][] = []
    t.mock.method(console, 'error', (...args: unknown[]) => {
      errors.push(args)
    })

    let harness = createHarness({ failFirstLoad: true })
    let { store } = harness

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    await waitFor(store, () => store.status === 'idle')

    assert.equal(harness.loadCalls, 1)
    assert.equal(harness.runs.length, 0)
    assert.equal(store.album, null)
    assert.equal(errors.length, 1)

    // Next play retries the cleared synth import and succeeds.
    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    await waitFor(store, () => harness.runs.length === 1)
    assert.equal(harness.loadCalls, 2)
    assert.equal(store.status, 'playing')
  })

  it('plays nothing when stopped while the synth is still loading', async () => {
    let harness = createHarness({ deferLoad: true })
    let { store } = harness

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    assert.equal(harness.contextCreations, 1)
    assert.equal(store.status, 'playing')
    assert.equal(harness.runs.length, 0)

    store.stop()
    assert.equal(store.status, 'idle')

    harness.resolveLoad()
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(harness.runs.length, 0)
    assert.equal(store.status, 'idle')
  })

  it('ignores stale ended promises after rapid skips and stops cleanly', async () => {
    let staleEnded = Promise.withResolvers<void>()
    let runIndex = 0
    let stoppedCount = 0

    let store = createNowPlayingStore({
      createContext() {
        return {
          state: 'running',
          destination: {} as AudioDestinationNode,
          async suspend() {},
          async resume() {},
        } as unknown as AudioContext
      },
      async loadSynth() {
        return {
          hashTrackSeed,
          composeTrack,
          playTrack() {
            let index = runIndex++
            let deferred = index === 0 ? staleEnded : Promise.withResolvers<void>()
            return {
              ended: deferred.promise,
              getCurrentTime: () => 0,
              stop() {
                stoppedCount++
                // Simulate a slow teardown where track 0's ended resolves after track 1 starts.
                if (index > 0) deferred.resolve()
              },
            }
          },
        }
      },
    })

    let changes = 0
    let controller = new AbortController()
    store.subscribe(() => {
      changes++
    }, controller.signal)

    store.playAlbum(SAMPLE_ALBUM, SAMPLE_TRACKS, 0)
    await waitFor(store, () => runIndex === 1)

    store.next()
    await waitFor(store, () => runIndex === 2)
    assert.equal(store.currentIndex, 1)
    assert.equal(stoppedCount, 1)

    // Resolving track 0's stale ended must not advance past track 1.
    staleEnded.resolve()
    await staleEnded.promise
    await Promise.resolve()
    assert.equal(store.currentIndex, 1)
    assert.equal(store.status, 'playing')

    let changesBeforeAbort = changes
    controller.abort()
    store.stop()
    assert.equal(store.status, 'idle')
    assert.equal(changes, changesBeforeAbort)
  })
})
