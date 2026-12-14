/** Timing for an animation or an individual style property. */
export interface TransitionOptions {
  /** Playback duration in milliseconds; omitted overrides inherit the shared duration. */
  duration?: number
  /** CSS easing function (default: 'linear'). */
  easing?: string
  /** Delay before playback in milliseconds (default: 0). */
  delay?: number
  /** How the animation combines with underlying styles (default: 'replace'). */
  composite?: CompositeOperation
}

/** Per-property overrides that inherit the animation's timing and compositing settings. */
export type AnimationTransition = Record<string, TransitionOptions | undefined>
