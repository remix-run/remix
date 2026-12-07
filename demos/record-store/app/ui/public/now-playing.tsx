import type { Handle } from 'remix/component'
import { clientEntry } from 'remix/component'

import type { NowPlayingDock } from './now-playing-dock.tsx'
import type { NowPlayingStore, PlayerAlbum, PlayerTrack } from './now-playing-store.ts'

// This module loads on every page, so it only owns the lazy-loading boundary. The store, dock, and
// synth download on the first play intent.

interface Player {
  NowPlayingDock: typeof NowPlayingDock
  nowPlayingStore: NowPlayingStore
}

interface PlayRequest {
  album: PlayerAlbum
  tracks: readonly PlayerTrack[]
  index: number
}

let player: Player | null = null
let playerPromise: Promise<Player> | null = null
const playerEvents = new EventTarget()
let pendingRequest: PlayRequest | null = null
let pendingContext: AudioContext | null = null

/** Starts downloading the player, e.g. on hover or focus of a play button. */
export function loadPlayer(): Promise<Player> {
  if (!playerPromise) {
    playerPromise = Promise.all([
      import('./now-playing-dock.tsx'),
      import('./now-playing-store.ts'),
    ])
      .then(([dock, store]) => {
        player = { NowPlayingDock: dock.NowPlayingDock, nowPlayingStore: store.nowPlayingStore }
        playerEvents.dispatchEvent(new Event('load'))
        return player
      })
      .catch((error) => {
        playerPromise = null
        throw error
      })
  }
  return playerPromise
}

/** Returns the player if it has already loaded, without triggering a download. */
export function getPlayer(): Player | null {
  return player
}

/** Calls `listener` once the player loads, or never if `signal` aborts first. */
export function onPlayerLoad(listener: () => void, signal: AbortSignal) {
  playerEvents.addEventListener('load', listener, { once: true, signal })
}

/** Plays a track from a click handler, loading the player first if needed. */
export function playTrack(album: PlayerAlbum, tracks: readonly PlayerTrack[], index: number) {
  if (player) {
    player.nowPlayingStore.playAlbum(album, tracks, index)
    return
  }
  // Autoplay policies only allow audio from a context created during the click, so create it now
  // rather than after the player module loads. Clicks during the download update the request.
  pendingContext ??= new AudioContext()
  pendingRequest = { album, tracks, index }
  loadPlayer().then(
    ({ nowPlayingStore }) => {
      let request = pendingRequest
      let context = pendingContext
      pendingRequest = null
      pendingContext = null
      if (request && context) {
        nowPlayingStore.playAlbum(request.album, request.tracks, request.index, context)
      }
    },
    (error) => {
      console.error('Failed to load the player:', error)
      void pendingContext?.close().catch(() => {})
      pendingRequest = null
      pendingContext = null
    },
  )
}

export const NowPlaying = clientEntry(import.meta.url, function NowPlaying(handle: Handle) {
  handle.queueTask(() => {
    if (!player) onPlayerLoad(() => handle.update(), handle.signal)
  })

  return () => {
    // The dock renders into a Portal, so this layout-owned host keeps it mounted across navigations.
    let Dock = player?.NowPlayingDock
    return Dock ? <Dock /> : null
  }
})
