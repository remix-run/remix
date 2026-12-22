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

export function albumCoverOverlayTransition(slug: Album['slug']): CSSMixinDescriptor {
  let styles: Parameters<typeof css>[0] = {}
  styles[`:root:active-view-transition-type(album-cover-${slug}) &`] = {
    viewTransitionName: 'album-cover-overlay',
  }
  return css(styles)
}

export function getAlbumTransitionTypes(options: {
  navigationType?: ResolveFrameOptions['navigationType']
  fromSlug?: string | null
  toSlug?: string | null
}): string[] {
  let { navigationType, fromSlug, toSlug } = options
  let types: string[] = []

  if (fromSlug && toSlug && fromSlug !== toSlug) {
    types.push('album-to-album')
  }

  // Back/Forward between two album pages just fades instead of morphing covers.
  if (!(navigationType === 'traverse' && fromSlug && toSlug)) {
    let slug = toSlug ?? fromSlug
    if (slug) {
      types.push('album-cover-morph', `album-cover-${slug}`)
    }
  }

  return types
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
