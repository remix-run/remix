import { press, onPressStart, onPressEnd } from '@remix-run/ui/press'
import { css, on, ref, type Handle } from 'remix/component'

export default function ExampleDrumPads() {
  let audio: AudioContext | undefined
  let noise: AudioBuffer | undefined

  function playSound(sound: 'kick' | 'snare' | 'hi-hat') {
    if (!audio || !noise) return
    void audio.resume()
    let time = audio.currentTime
    let gain = audio.createGain()
    let source = sound === 'kick' ? audio.createOscillator() : audio.createBufferSource()
    let filter: BiquadFilterNode | undefined

    if (source instanceof OscillatorNode) {
      source.frequency.setValueAtTime(220, time)
      source.frequency.exponentialRampToValueAtTime(50, time + 0.03)
      source.connect(gain)
    } else {
      source.buffer = noise
      filter = audio.createBiquadFilter()
      filter.type = 'highpass'
      filter.frequency.value = sound === 'hi-hat' ? 5000 : 1000
      source.connect(filter).connect(gain)
    }

    let duration = sound === 'hi-hat' ? 0.06 : 0.15
    gain.gain.setValueAtTime(sound === 'hi-hat' ? 0.7 : 0.5, time)
    gain.gain.exponentialRampToValueAtTime(0.001, time + duration)
    gain.connect(audio.destination)
    source.start(time)
    source.stop(time + duration + 0.05)
    source.addEventListener(
      'ended',
      () => {
        source.disconnect()
        filter?.disconnect()
        gain.disconnect()
      },
      { once: true },
    )
  }

  return () => (
    <div
      role="group"
      aria-label="Drum pads"
      mix={[
        ref((_node: HTMLElement, signal) => {
          // Prepare the audio engine and noise sample before the first hit.
          audio = new AudioContext({ latencyHint: 'interactive' })
          noise = audio.createBuffer(1, audio.sampleRate * 0.2, audio.sampleRate)
          let samples = noise.getChannelData(0)
          for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1
          signal.addEventListener('abort', () => {
            void audio?.close()
          })
        }),
        css({
          position: 'relative',
          width: '320px',
          maxWidth: '100%',
          aspectRatio: '1',
        }),
      ]}
    >
      <DrumPad rotation={0} onPlay={() => playSound('hi-hat')}>
        Hi-hat
      </DrumPad>
      <DrumPad rotation={120} onPlay={() => playSound('snare')}>
        Snare
      </DrumPad>
      <DrumPad rotation={240} onPlay={() => playSound('kick')}>
        Kick
      </DrumPad>
    </div>
  )
}

function DrumPad(handle: Handle<{ rotation: number; onPlay(): void; children: string }>) {
  let pressed = false
  let playedOnPress = false

  return () => (
    <button
      type="button"
      data-pressed={pressed ? '' : undefined}
      mix={[
        press(),
        onPressStart(() => {
          handle.props.onPlay()
          playedOnPress = true
          pressed = true
          handle.update()
        }),
        onPressEnd(({ cancelled }) => {
          pressed = false
          if (cancelled) playedOnPress = false
          handle.update()
        }),
        on('click', () => {
          // Click-only activation from assistive technology still plays a sound.
          if (!playedOnPress) handle.props.onPlay()
          playedOnPress = false
        }),
        on('keydown', (event) => {
          if (event.key === 'Enter' && event.repeat) event.preventDefault()
        }),
        css({
          colorScheme: 'light dark',
          boxSizing: 'border-box',
          position: 'absolute',
          inset: '5px',
          padding: 0,
          border: '1px solid light-dark(#d8d8df, #44444c)',
          borderRadius: '50%',
          clipPath: 'polygon(50% 50%, 50% 0, 100% 0, 100% 78.87%)',
          background: 'light-dark(#fff, #25252b)',
          color: 'light-dark(#202027, #eeeef2)',
          font: '500 16px/1.6 "Inter Variable", Inter, ui-sans-serif, system-ui, sans-serif',
          userSelect: 'none',
          webkitUserSelect: 'none',
          cursor: 'default',
          touchAction: 'manipulation',
          transform: `rotate(${handle.props.rotation}deg) translate(3px, -2px)`,
          transition: 'transform 80ms ease-out, background 80ms ease-out',
          '&[data-pressed]': {
            background: 'light-dark(#ececf1, #3b3b44)',
            transform: `rotate(${handle.props.rotation}deg) translate(3px, -2px) scale(0.96)`,
          },
          '&:focus-visible': {
            outline: '2px solid currentColor',
            outlineOffset: '-5px',
          },
          '@media (prefers-reduced-motion: reduce)': {
            transition: 'none',
          },
        }),
      ]}
    >
      <span
        mix={css({
          position: 'absolute',
          left: '73%',
          top: '37%',
          transform: `translate(-50%, -50%) rotate(${-handle.props.rotation}deg)`,
        })}
      >
        {handle.props.children}
      </span>
    </button>
  )
}
