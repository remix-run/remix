import type * as RecordSynth from './record-synth.ts'
import type { PlaybackHandle } from './record-synth.ts'

export type PlayerStatus = 'idle' | 'playing' | 'paused'

export interface PlayerAlbum {
  slug: string
  title: string
  artist: string
  genre: string
  href: string
  coverThumbnailUrl: string
}

export interface PlayerTrack {
  side: string
  position: number
  title: string
}

export interface NowPlayingStore {
  readonly album: PlayerAlbum | null
  readonly tracks: readonly PlayerTrack[]
  readonly currentIndex: number
  readonly currentTrack: PlayerTrack | null
  readonly status: PlayerStatus
  readonly elapsed: number
  readonly duration: number
  readonly hasPrev: boolean
  readonly hasNext: boolean
  getLevels(barCount: number): number[]
  playAlbum(
    album: PlayerAlbum,
    tracks: readonly PlayerTrack[],
    startIndex?: number,
    context?: AudioContext,
  ): void
  toggle(): void
  next(): void
  prev(): void
  stop(): void
  subscribe(listener: () => void, signal: AbortSignal): void
}

type SynthModule = Pick<typeof RecordSynth, 'composeTrack' | 'hashTrackSeed' | 'playTrack'>

export interface CreateNowPlayingStoreOptions {
  createContext?: () => AudioContext
  loadSynth?: () => Promise<SynthModule>
}

const PREV_RESTART_THRESHOLD_SECONDS = 3

export function createNowPlayingStore(options: CreateNowPlayingStoreOptions = {}): NowPlayingStore {
  let createContext = options.createContext ?? (() => new AudioContext())
  let loadSynthModule = options.loadSynth ?? (() => import('./record-synth.ts'))
  let synthPromise: Promise<SynthModule> | null = null
  let target = new EventTarget()

  let audioContext: AudioContext | null = null
  let analyser: AnalyserNode | null = null
  let analyserBins: Uint8Array<ArrayBuffer> | null = null
  let activeHandle: PlaybackHandle | null = null
  let album: PlayerAlbum | null = null
  let tracks: readonly PlayerTrack[] = []
  let currentIndex = -1
  let status: PlayerStatus = 'idle'
  let duration = 0
  let generation = 0

  function syncMediaSession() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    let session = navigator.mediaSession
    let track = currentIndex >= 0 ? (tracks[currentIndex] ?? null) : null
    if (status === 'idle' || !album || !track) {
      session.metadata = null
      session.playbackState = 'none'
      for (let action of ['play', 'pause', 'previoustrack', 'nexttrack', 'stop'] as const) {
        try {
          session.setActionHandler(action, null)
        } catch {
          // Ignore unsupported Media Session actions.
        }
      }
      return
    }
    if (typeof MediaMetadata !== 'undefined') {
      session.metadata = new MediaMetadata({
        title: track.title,
        artist: album.artist,
        album: album.title,
        artwork: [{ src: album.coverThumbnailUrl, sizes: '96x96', type: 'image/webp' }],
      })
    }
    session.playbackState = status === 'playing' ? 'playing' : 'paused'
    let handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => status === 'paused' && toggle()],
      ['pause', () => status === 'playing' && toggle()],
      ['previoustrack', prev],
      ['nexttrack', next],
      ['stop', stop],
    ]
    for (let [action, handler] of handlers) {
      try {
        session.setActionHandler(action, handler)
      } catch {
        // Ignore unsupported Media Session actions.
      }
    }
  }

  function notify() {
    syncMediaSession()
    target.dispatchEvent(new Event('change'))
  }

  // `gestureContext` was created inside a click that happened before this module finished loading.
  function ensureContext(gestureContext?: AudioContext) {
    if (audioContext && audioContext.state !== 'closed') {
      void gestureContext?.close().catch(() => {})
    } else {
      audioContext = gestureContext ?? createContext()
      if (typeof audioContext.createAnalyser === 'function') {
        analyser = audioContext.createAnalyser()
        analyser.fftSize = 64
        analyser.smoothingTimeConstant = 0.72
        analyser.connect(audioContext.destination)
        analyserBins = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount))
      } else {
        analyser = null
        analyserBins = null
      }
    }
    return audioContext
  }

  function loadSynth() {
    if (!synthPromise) {
      synthPromise = loadSynthModule().catch((error) => {
        synthPromise = null
        throw error
      })
    }
    return synthPromise
  }

  function startTrackAt(index: number, gestureContext?: AudioContext) {
    if (!album || index < 0 || index >= tracks.length) return
    let targetAlbum = album
    let track = tracks[index]!
    // Create or resume AudioContext synchronously inside the user gesture before awaiting the synth.
    let ctx = ensureContext(gestureContext)

    generation++
    let gen = generation
    let previous = activeHandle
    activeHandle = null
    previous?.stop()

    currentIndex = index
    status = 'playing'
    duration = 0
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    notify()

    void loadSynth().then(
      (synth) => {
        if (gen !== generation || status === 'idle' || album !== targetAlbum) return

        let seed = synth.hashTrackSeed(targetAlbum.slug, track.side, track.position)
        let composition = synth.composeTrack(seed, targetAlbum.genre)
        duration = composition.duration
        let handle = synth.playTrack(ctx, composition, analyser ?? ctx.destination)
        activeHandle = handle
        notify()

        void handle.ended.then(() => {
          if (gen !== generation || activeHandle !== handle || status === 'idle') return
          if (currentIndex + 1 < tracks.length) {
            startTrackAt(currentIndex + 1)
          } else {
            // Stay paused on track 1 so the listener can replay without reopening the album.
            generation++
            activeHandle = null
            currentIndex = 0
            status = 'paused'
            duration = 0
            notify()
          }
        })
      },
      (error) => {
        if (gen !== generation || status === 'idle' || album !== targetAlbum) return
        console.error('Failed to load record synth:', error)
        stop()
      },
    )
  }

  function stop() {
    if (status === 'idle' && !activeHandle) return
    generation++
    let previous = activeHandle
    activeHandle = null
    album = null
    tracks = []
    currentIndex = -1
    status = 'idle'
    duration = 0
    previous?.stop()
    notify()
  }

  function toggle() {
    if (status === 'idle') return
    if (status === 'playing') {
      status = 'paused'
      void audioContext?.suspend().catch(() => {})
      notify()
      return
    }
    if (!activeHandle) {
      startTrackAt(currentIndex >= 0 ? currentIndex : 0)
      return
    }
    status = 'playing'
    void audioContext?.resume().catch(() => {})
    notify()
  }

  function next() {
    if (status === 'idle' || currentIndex + 1 >= tracks.length) return
    startTrackAt(currentIndex + 1)
  }

  function prev() {
    if (status === 'idle' || tracks.length === 0) return
    let currentElapsed = activeHandle ? activeHandle.getCurrentTime() : 0
    if (currentElapsed > PREV_RESTART_THRESHOLD_SECONDS || currentIndex <= 0) {
      startTrackAt(Math.max(0, currentIndex))
    } else {
      startTrackAt(currentIndex - 1)
    }
  }

  return {
    get album() {
      return album
    },
    get tracks() {
      return tracks
    },
    get currentIndex() {
      return currentIndex
    },
    get currentTrack() {
      return currentIndex >= 0 ? (tracks[currentIndex] ?? null) : null
    },
    get status() {
      return status
    },
    get elapsed() {
      return activeHandle ? activeHandle.getCurrentTime() : 0
    },
    get duration() {
      return status === 'idle' ? 0 : duration || 30
    },
    get hasPrev() {
      return status !== 'idle' && tracks.length > 0
    },
    get hasNext() {
      return status !== 'idle' && currentIndex >= 0 && currentIndex + 1 < tracks.length
    },
    getLevels(barCount) {
      let levels = Array.from<number>({ length: barCount }).fill(0)
      if (status !== 'playing' || !analyser || !analyserBins || barCount <= 0) return levels
      analyser.getByteFrequencyData(analyserBins)
      // Focus on the lower 24 bins where musical bass, chords, and leads have energy.
      let usableBins = Math.min(24, analyserBins.length)
      let step = Math.max(1, Math.floor(usableBins / barCount))
      for (let i = 0; i < barCount; i++) {
        let sum = 0
        let start = i * step
        let end = Math.min(usableBins, start + step)
        for (let b = start; b < end; b++) {
          sum += analyserBins[b]!
        }
        let avg = end > start ? sum / (end - start) : 0
        levels[i] = Math.min(1, avg / 210)
      }
      return levels
    },
    playAlbum(nextAlbum, nextTracks, startIndex = 0, context) {
      if (nextTracks.length === 0) {
        void context?.close().catch(() => {})
        return
      }
      let clampedIndex = Math.max(0, Math.min(nextTracks.length - 1, startIndex))
      if (status !== 'idle' && album?.slug === nextAlbum.slug && currentIndex === clampedIndex) {
        void context?.close().catch(() => {})
        toggle()
        return
      }
      album = nextAlbum
      tracks = [...nextTracks]
      startTrackAt(clampedIndex, context)
    },
    toggle,
    next,
    prev,
    stop,
    subscribe(listener, signal) {
      target.addEventListener('change', listener, { signal })
    },
  }
}

export const nowPlayingStore = createNowPlayingStore()
