import type { Handle } from 'remix/component'
import { clientEntry } from 'remix/component'

import type { NowPlayingDock } from './now-playing-dock.tsx'
import type { NowPlayingStore, PlayerAlbum } from './now-playing-store.ts'

// This module loads on every page, so it only owns the lazy-loading boundary. The store and dock
// download on the first play intent.

interface Player {
  NowPlayingDock: typeof NowPlayingDock
  nowPlayingStore: NowPlayingStore
}

let player: Player | null = null
let playerPromise: Promise<Player> | null = null
const playerEvents = new EventTarget()
let pendingAlbum: PlayerAlbum | null = null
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

/** Plays an album's preview from a click handler, loading the player first if needed. */
export function playAlbum(album: PlayerAlbum) {
  if (player) {
    player.nowPlayingStore.playAlbum(album)
    return
  }
  // Autoplay policies only allow audio from a context created during the click, so create it now
  // rather than after the player module loads. Clicks during the download update the request.
  pendingContext ??= new AudioContext()
  pendingAlbum = album
  loadPlayer().then(
    ({ nowPlayingStore }) => {
      let requested = pendingAlbum
      let context = pendingContext
      pendingAlbum = null
      pendingContext = null
      if (requested && context) {
        nowPlayingStore.playAlbum(requested, context)
      }
    },
    (error) => {
      console.error('Failed to load the player:', error)
      void pendingContext?.close().catch(() => {})
      pendingAlbum = null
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
