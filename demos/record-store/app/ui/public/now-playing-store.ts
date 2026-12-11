export type PlayerStatus = 'idle' | 'playing' | 'paused'

export interface PlayerAlbum {
  slug: string
  title: string
  artist: string
  coverThumbnailUrl: string
  // The album's preview is a recorded clip of one of its tracks.
  previewTitle: string
  previewUrl: string
}

export interface NowPlayingStore {
  readonly album: PlayerAlbum | null
  readonly status: PlayerStatus
  readonly elapsed: number
  readonly duration: number
  getLevels(barCount: number): number[]
  playAlbum(album: PlayerAlbum, context?: AudioContext): void
  toggle(): void
  stop(): void
  subscribe(listener: () => void, signal: AbortSignal): void
}

export interface CreateNowPlayingStoreOptions {
  createContext?: () => AudioContext
  loadClip?: (context: AudioContext, url: string) => Promise<AudioBuffer>
}

function playClip(context: AudioContext, buffer: AudioBuffer, destination: AudioNode) {
  let source = context.createBufferSource()
  let ended = Promise.withResolvers<void>()
  let startTime = context.currentTime
  source.buffer = buffer
  source.connect(destination)
  source.onended = () => ended.resolve()
  source.start()
  return {
    ended: ended.promise,
    getCurrentTime: () => Math.min(buffer.duration, context.currentTime - startTime),
    stop() {
      // A source stopped while the context is suspended never fires `ended`.
      ended.resolve()
      source.stop()
      source.disconnect()
    },
  }
}

export function createNowPlayingStore(options: CreateNowPlayingStoreOptions = {}): NowPlayingStore {
  let createContext = options.createContext ?? (() => new AudioContext())
  let loadClip =
    options.loadClip ??
    (async (context, url) => {
      let response = await fetch(url)
      if (!response.ok) throw new Error(`${response.status} fetching ${url}`)
      return context.decodeAudioData(await response.arrayBuffer())
    })
  let target = new EventTarget()

  let audioContext: AudioContext | null = null
  let analyser: AnalyserNode | null = null
  let analyserBins: Uint8Array<ArrayBuffer> | null = null
  let activeHandle: ReturnType<typeof playClip> | null = null
  let album: PlayerAlbum | null = null
  let status: PlayerStatus = 'idle'
  let duration = 0
  let generation = 0

  function syncMediaSession() {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return
    let session = navigator.mediaSession
    if (status === 'idle' || !album) {
      session.metadata = null
      session.playbackState = 'none'
      for (let action of ['play', 'pause', 'stop'] as const) {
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
        title: album.previewTitle,
        artist: album.artist,
        album: album.title,
        artwork: [{ src: album.coverThumbnailUrl, sizes: '96x96', type: 'image/webp' }],
      })
    }
    session.playbackState = status === 'playing' ? 'playing' : 'paused'
    let handlers: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ['play', () => status === 'paused' && toggle()],
      ['pause', () => status === 'playing' && toggle()],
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

  function startPreview(gestureContext?: AudioContext) {
    if (!album) return
    let targetAlbum = album
    // Create or resume AudioContext synchronously inside the user gesture before awaiting the clip.
    let ctx = ensureContext(gestureContext)

    generation++
    let gen = generation
    let previous = activeHandle
    activeHandle = null
    previous?.stop()

    status = 'playing'
    duration = 0
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {})
    }
    notify()

    void loadClip(ctx, targetAlbum.previewUrl).then(
      (buffer) => {
        if (gen !== generation || status === 'idle') return

        duration = buffer.duration
        let handle = playClip(ctx, buffer, analyser ?? ctx.destination)
        activeHandle = handle
        notify()

        void handle.ended.then(() => {
          if (gen !== generation || activeHandle !== handle || status === 'idle') return
          // Stay paused at the start so the listener can replay without finding the album again.
          generation++
          activeHandle = null
          status = 'paused'
          duration = 0
          notify()
        })
      },
      (error) => {
        if (gen !== generation || status === 'idle') return
        console.error('Failed to load preview audio:', error)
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
      startPreview()
      return
    }
    status = 'playing'
    void audioContext?.resume().catch(() => {})
    notify()
  }

  return {
    get album() {
      return album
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
    playAlbum(nextAlbum, context) {
      if (status !== 'idle' && album?.slug === nextAlbum.slug) {
        void context?.close().catch(() => {})
        toggle()
        return
      }
      album = nextAlbum
      startPreview(context)
    },
    toggle,
    stop,
    subscribe(listener, signal) {
      target.addEventListener('change', listener, { signal })
    },
  }
}

export const nowPlayingStore = createNowPlayingStore()
