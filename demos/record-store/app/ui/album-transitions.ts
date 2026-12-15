import type { CSSMixinDescriptor, ResolveFrameOptions } from 'remix/component'
import { css } from 'remix/component'

import type { Album } from '../data/schema.ts'

export function albumCoverTransition(slug: Album['slug']): CSSMixinDescriptor {
  let styles: Parameters<typeof css>[0] = {}
  styles[`:root:active-view-transition-type(album-cover-${slug}) &`] = {
    viewTransitionName: 'album-cover',
  }
  return css(styles)
}

export function getAlbumTransitionType(options: {
  navigationType?: ResolveFrameOptions['navigationType']
  fromIndex?: number
  currentIndex?: number
  fromSlug?: string | null
  toSlug?: string | null
}): string | undefined {
  let goingBack =
    options.navigationType === 'traverse' &&
    options.fromIndex != null &&
    options.currentIndex != null &&
    options.currentIndex < options.fromIndex
  // Back returns the outgoing faceout to its card; forward navigation opens the next cover.
  let slug = goingBack ? (options.fromSlug ?? options.toSlug) : (options.toSlug ?? options.fromSlug)
  return slug ? `album-cover-${slug}` : undefined
}

export async function transitionView(
  commitFrame: () => Promise<void>,
  options: Pick<ResolveFrameOptions, 'target' | 'navigationType'> & {
    types?: Iterable<string>
    reducedMotion: boolean
    signal: AbortSignal
    startViewTransition?: (update: () => Promise<void>) => ViewTransition
  },
) {
  let { navigationType, signal, startViewTransition } = options
  if (
    options.target ||
    !navigationType ||
    navigationType === 'reload' ||
    !startViewTransition ||
    options.reducedMotion ||
    signal.aborted
  ) {
    return commitFrame()
  }

  let transition = startViewTransition(commitFrame)
  if (options.types) {
    for (let type of options.types) {
      transition.types?.add(type)
    }
  }
  let skip = () => transition.skipTransition()
  signal.addEventListener('abort', skip, { once: true })
  void transition.ready.catch(() => {})
  try {
    await transition.finished
  } finally {
    signal.removeEventListener('abort', skip)
  }
}
