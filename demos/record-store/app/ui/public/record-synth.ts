export type SynthGenre =
  | 'boy-band'
  | 'country'
  | 'grunge'
  | 'hip-hop'
  | 'pop'
  | 'r-and-b'
  | 'rock'
  | 'ska'

type ScaleName = 'major' | 'minor' | 'mixolydian' | 'dorian'
type NoteRole = 'lead' | 'chord' | 'bass'
type DrumKind = 'kick' | 'snare' | 'hat' | 'open-hat' | 'rim' | 'clap'
type VoiceTone = readonly [OscillatorType, number, number]
type BassPitch = number | { deg: number }
type DrumMap = Partial<Record<'kick' | 'snare' | 'clap' | 'rim', Record<number, number>>>

export interface NoteEvent {
  role: NoteRole
  time: number
  duration: number
  midi: number
  velocity: number
}

export interface DrumHit {
  kind: DrumKind
  time: number
  velocity: number
}

export interface TrackComposition {
  seed: number
  genre: SynthGenre
  tempo: number
  swing: number
  key: string
  scale: ScaleName
  progression: number[]
  duration: number
  notes: NoteEvent[]
  drums: DrumHit[]
}

export interface PlaybackHandle {
  readonly ended: Promise<void>
  getCurrentTime(): number
  stop(): void
}

interface GenreProfile {
  tempoRange: readonly [number, number]
  swing: number
  scales: readonly ScaleName[]
  progressions: readonly (readonly number[])[]
  root: readonly [number, number]
  voicing: 'triad' | 'seventh' | 'power'
  chordSteps: ReadonlyArray<readonly [number, number, number]>
  chordAttack: number
  chordPluck: boolean
  chordStagger: number
  chordTranspose: number
  chordMaxDur: number
  chordDistortion: number
  chordDetune: number
  bassSteps: ReadonlyArray<readonly [number, number, BassPitch, number]>
  leadDensity: number
  drums: DrumMap
  hatVelocities: readonly [number, number]
  openHatSteps: readonly number[]
  chord: VoiceTone
  bass: VoiceTone
  lead: VoiceTone
  drumGain: number
}

const DEFAULT_DURATION = 30
const INTRO_OFFSET = 0.4
const OUTRO_FADE = 0.6
const LOOKAHEAD_SECONDS = 2.5
const SCHEDULE_INTERVAL_MS = 400
const NOTE_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const DRUM_KINDS = ['kick', 'snare', 'clap', 'rim'] as const

const SCALE_INTERVALS: Record<ScaleName, readonly number[]> = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  mixolydian: [0, 2, 4, 5, 7, 9, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
}

function uniformChords(steps: number[], dur: number, vel: number) {
  return steps.map((step) => [step, dur, vel] as const)
}

const SUSTAINED_CHORDS = uniformChords([0], 7.52, 0.58)
const PULSE_CHORDS = Array.from(
  { length: 8 },
  (_, s) => [s, 0.82, s % 2 === 0 ? 0.65 : 0.45] as const,
)
const DRIVING_BASS: ReadonlyArray<readonly [number, number, BassPitch, number]> = Array.from(
  { length: 8 },
  (_, s) => [s, 0.85, s === 7 ? { deg: 1 } : 0, s % 2 === 0 ? 0.8 : 0.62] as const,
)
const BOUNCE_BASS: ReadonlyArray<readonly [number, number, BassPitch, number]> = [
  [0, 0.9, 0, 0.82],
  [3, 0.9, 0, 0.68],
  [4, 0.9, 12, 0.72],
  [6, 0.9, 7, 0.74],
  [7, 0.9, 0, 0.65],
]
const SPARSE_BASS: ReadonlyArray<readonly [number, number, BassPitch, number]> = [
  [0, 2.8, 0, 0.85],
  [5, 2.2, 7, 0.72],
]

const BASE_PROFILE: GenreProfile = {
  tempoRange: [112, 132],
  swing: 0,
  scales: ['major'],
  progressions: [[0, 4, 5, 3]],
  root: [40, 48],
  voicing: 'triad',
  chordSteps: SUSTAINED_CHORDS,
  chordAttack: 0.008,
  chordPluck: false,
  chordStagger: 0,
  chordTranspose: 0,
  chordMaxDur: Infinity,
  chordDistortion: 0,
  chordDetune: 5,
  bassSteps: DRIVING_BASS,
  leadDensity: 0.55,
  drums: {},
  hatVelocities: [0.45, 0.3],
  openHatSteps: [],
  chord: ['triangle', 2100, 0.14],
  bass: ['triangle', 520, 0.25],
  lead: ['triangle', 2200, 0.14],
  drumGain: 0.4,
}

function profile(overrides: Partial<GenreProfile>): GenreProfile {
  return { ...BASE_PROFILE, ...overrides }
}

const GENRE_PROFILES: Record<SynthGenre, GenreProfile> = {
  grunge: profile({
    tempoRange: [78, 94],
    scales: ['minor', 'dorian'],
    progressions: [
      [0, 5, 2, 6],
      [0, 6, 5, 4],
      [0, 3, 5, 6],
    ],
    root: [38, 45],
    voicing: 'power',
    chordSteps: PULSE_CHORDS,
    chordDistortion: 26,
    chordDetune: 7,
    leadDensity: 0.48,
    drums: { kick: { 0: 0.92, 3: 0.78, 4: 0.85 }, snare: { 2: 0.88, 6: 0.92 } },
    hatVelocities: [0.55, 0.38],
    openHatSteps: [6],
    chord: ['sawtooth', 1350, 0.16],
    bass: ['sawtooth', 420, 0.24],
    lead: ['sawtooth', 1800, 0.13],
    drumGain: 0.46,
  }),
  rock: profile({
    scales: ['major', 'mixolydian'],
    progressions: [
      [0, 6, 3, 0],
      [0, 4, 5, 3],
      [0, 3, 4, 3],
    ],
    voicing: 'power',
    chordSteps: PULSE_CHORDS,
    chordDistortion: 12,
    leadDensity: 0.56,
    drums: { kick: { 0: 0.88, 4: 0.82, 5: 0.65 }, snare: { 2: 0.85, 6: 0.88 } },
    hatVelocities: [0.52, 0.34],
    chord: ['sawtooth', 2100, 0.14],
    bass: ['triangle', 560, 0.26],
    lead: ['square', 2200, 0.11],
    drumGain: 0.42,
  }),
  pop: profile({
    tempoRange: [108, 126],
    swing: 0.04,
    progressions: [
      [0, 4, 5, 3],
      [5, 3, 0, 4],
      [0, 5, 3, 4],
    ],
    root: [45, 53],
    chordAttack: 0.04,
    chordDetune: 6,
    bassSteps: BOUNCE_BASS,
    leadDensity: 0.62,
    drums: {
      kick: { 0: 0.82, 2: 0.82, 4: 0.82, 6: 0.82 },
      snare: { 2: 0.72, 6: 0.75 },
      clap: { 2: 0.65, 6: 0.68 },
    },
    hatVelocities: [0.28, 0.48],
    openHatSteps: [7],
    chord: ['triangle', 2800, 0.14],
    bass: ['triangle', 520, 0.24],
    lead: ['triangle', 3400, 0.15],
  }),
  'boy-band': profile({
    tempoRange: [98, 114],
    swing: 0.12,
    scales: ['major', 'minor'],
    progressions: [
      [5, 3, 0, 4],
      [0, 4, 5, 3],
      [0, 5, 3, 4],
    ],
    root: [45, 52],
    voicing: 'seventh',
    chordAttack: 0.04,
    chordDetune: 11,
    bassSteps: BOUNCE_BASS,
    leadDensity: 0.64,
    drums: {
      kick: { 0: 0.86, 3: 0.72, 5: 0.76 },
      snare: { 2: 0.75, 6: 0.78 },
      clap: { 2: 0.78, 6: 0.8 },
    },
    hatVelocities: [0.45, 0.32],
    chord: ['sawtooth', 2500, 0.1],
    bass: ['sawtooth', 480, 0.2],
    lead: ['sine', 3600, 0.16],
    drumGain: 0.42,
  }),
  'r-and-b': profile({
    tempoRange: [76, 92],
    swing: 0.24,
    scales: ['dorian', 'minor'],
    progressions: [
      [1, 4, 0, 5],
      [0, 3, 6, 2],
      [3, 2, 1, 0],
    ],
    root: [41, 48],
    voicing: 'seventh',
    chordAttack: 0.04,
    chordDetune: 4,
    bassSteps: SPARSE_BASS,
    leadDensity: 0.45,
    drums: { kick: { 0: 0.82, 5: 0.72 }, rim: { 2: 0.68 }, snare: { 6: 0.72 } },
    hatVelocities: [0.4, 0.25],
    chord: ['sine', 1900, 0.15],
    bass: ['sine', 320, 0.28],
    drumGain: 0.36,
  }),
  'hip-hop': profile({
    tempoRange: [82, 96],
    swing: 0.22,
    scales: ['minor', 'dorian'],
    progressions: [
      [0, 5, 0, 6],
      [0, 3, 6, 0],
      [1, 0, 5, 4],
    ],
    root: [38, 45],
    voicing: 'seventh',
    chordSteps: uniformChords([0, 3, 6], 1.44, 0.56),
    bassSteps: SPARSE_BASS,
    leadDensity: 0.34,
    drums: { kick: { 0: 0.94, 3: 0.74, 5: 0.84 }, snare: { 2: 0.9, 6: 0.92 } },
    hatVelocities: [0.44, 0.26],
    chord: ['triangle', 1200, 0.14],
    bass: ['sine', 280, 0.3],
    lead: ['sine', 1700, 0.13],
    drumGain: 0.48,
  }),
  country: profile({
    tempoRange: [102, 120],
    swing: 0.3,
    progressions: [
      [0, 3, 4, 0],
      [0, 4, 5, 3],
      [0, 3, 0, 4],
    ],
    root: [43, 50],
    chordSteps: uniformChords([0, 3, 4, 6, 7], 1.3, 0.56),
    chordPluck: true,
    chordStagger: 0.012,
    chordDetune: 3,
    bassSteps: [0, 2, 4, 6].map((s, i) => [s, 1.5, i % 2 === 0 ? 0 : 7, i % 2 === 0 ? 0.82 : 0.68]),
    leadDensity: 0.54,
    drums: { kick: { 0: 0.76, 4: 0.74 }, rim: { 2: 0.64 }, snare: { 6: 0.66 } },
    hatVelocities: [0.42, 0.28],
    chord: ['triangle', 2600, 0.15],
    bass: ['triangle', 460, 0.25],
    lead: ['triangle', 3000, 0.15],
    drumGain: 0.36,
  }),
  ska: profile({
    tempoRange: [138, 162],
    scales: ['major', 'minor'],
    progressions: [
      [0, 4, 5, 3],
      [0, 3, 4, 3],
      [0, 6, 5, 4],
    ],
    root: [45, 52],
    chordSteps: uniformChords([1, 3, 5, 7], 0.55, 0.72),
    chordTranspose: 12,
    chordMaxDur: 0.11,
    chordDetune: 4,
    bassSteps: [0, 2, 4, 2].map((deg, i) => [i * 2, 1.64, { deg }, 0.78]),
    leadDensity: 0.58,
    drums: { kick: { 0: 0.84, 4: 0.82 }, rim: { 2: 0.76 }, snare: { 6: 0.78 } },
    hatVelocities: [0.3, 0.42],
    openHatSteps: [1, 3, 5, 7],
    chord: ['sawtooth', 3200, 0.12],
    bass: ['triangle', 540, 0.25],
    lead: ['sawtooth', 2400, 0.12],
  }),
}

export function hashTrackSeed(slug: string, side: string, position: number): number {
  let input = `${slug}:${side}:${position}`
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function scaleDegreeToMidi(rootMidi: number, scale: ScaleName, degree: number): number {
  let intervals = SCALE_INTERVALS[scale]
  let len = intervals.length
  return rootMidi + Math.floor(degree / len) * 12 + intervals[((degree % len) + len) % len]!
}

function roundTime(value: number): number {
  return Math.round(value * 10000) / 10000
}

export function composeTrack(
  seed: number,
  genre: string,
  options: { duration?: number } = {},
): TrackComposition {
  let normalizedSeed = seed >>> 0
  let resolvedGenre: SynthGenre = Object.hasOwn(GENRE_PROFILES, genre)
    ? (genre as SynthGenre)
    : 'rock'
  let spec = GENRE_PROFILES[resolvedGenre]
  let duration = Math.max(1, options.duration ?? DEFAULT_DURATION)
  let rand = mulberry32(normalizedSeed)

  let [minTempo, maxTempo] = spec.tempoRange
  let tempo = Math.round(minTempo + rand() * (maxTempo - minTempo))
  let scale = spec.scales[Math.floor(rand() * spec.scales.length)]!
  let progression = [...spec.progressions[Math.floor(rand() * spec.progressions.length)]!]
  let [rootMin, rootMax] = spec.root
  let rootMidi = rootMin + Math.floor(rand() * (rootMax - rootMin + 1))
  let key = NOTE_NAMES[rootMidi % 12]!

  let beatSec = 60 / tempo
  let eighthSec = beatSec / 2
  let barSec = beatSec * 4
  let musicStart = Math.min(INTRO_OFFSET, duration * 0.2)
  let musicEnd = Math.max(musicStart, duration - Math.min(OUTRO_FADE * 0.5, duration * 0.15))
  let notes: NoteEvent[] = []
  let drums: DrumHit[] = []

  // Reusable 2-bar melodic motif gives each track a recognizable hook.
  let motifSteps: Array<{ degreeOffset: number; velocity: number; lengthEighths: number } | null> =
    []
  let cursorDegree = Math.floor(rand() * 5)
  for (let step = 0; step < 16; step++) {
    let chance = step % 4 === 0 ? spec.leadDensity + 0.2 : spec.leadDensity * 0.75
    if (rand() < chance) {
      cursorDegree = Math.max(-2, Math.min(9, cursorDegree + Math.floor(rand() * 5) - 2))
      motifSteps.push({
        degreeOffset: cursorDegree,
        velocity: 0.55 + rand() * 0.3,
        lengthEighths: rand() < 0.35 ? 2 : 1,
      })
    } else {
      motifSteps.push(null)
    }
  }

  function stepAt(barTime: number, eighth: number): number {
    return barTime + eighth * eighthSec + (eighth % 2 === 1 ? eighthSec * spec.swing * 0.5 : 0)
  }

  function pushNote(role: NoteRole, time: number, dur: number, midi: number, velocity: number) {
    if (time < 0 || time >= musicEnd) return
    let clamped = Math.min(dur, duration - time)
    if (clamped <= 0.02) return
    notes.push({
      role,
      time: roundTime(time),
      duration: roundTime(clamped),
      midi,
      velocity: roundTime(velocity),
    })
  }

  function pushDrum(kind: DrumKind, time: number, velocity: number) {
    if (time < 0 || time >= musicEnd) return
    drums.push({ kind, time: roundTime(time), velocity: roundTime(velocity) })
  }

  let barCount = Math.ceil((musicEnd - musicStart) / barSec)
  for (let bar = 0; bar < barCount; bar++) {
    let barTime = musicStart + bar * barSec
    let degree = progression[bar % progression.length]!
    let chordRoot = scaleDegreeToMidi(rootMidi + 12, scale, degree)
    let chordTones =
      spec.voicing === 'power'
        ? [chordRoot, chordRoot + 7, chordRoot + 12]
        : [
            chordRoot,
            scaleDegreeToMidi(rootMidi + 12, scale, degree + 2),
            scaleDegreeToMidi(rootMidi + 12, scale, degree + 4),
            ...(spec.voicing === 'seventh'
              ? [scaleDegreeToMidi(rootMidi + 12, scale, degree + 6)]
              : []),
          ]

    for (let [step, durEighths, vel] of spec.chordSteps) {
      let hitTime = stepAt(barTime, step)
      let noteDur = Math.min(spec.chordMaxDur, durEighths * eighthSec)
      for (let i = 0; i < chordTones.length; i++) {
        pushNote(
          'chord',
          hitTime + i * spec.chordStagger,
          noteDur,
          chordTones[i]! + spec.chordTranspose,
          vel,
        )
      }
    }

    let bassRoot = scaleDegreeToMidi(rootMidi, scale, degree)
    for (let [step, durEighths, pitch, vel] of spec.bassSteps) {
      let midi =
        typeof pitch === 'number'
          ? bassRoot + pitch
          : scaleDegreeToMidi(rootMidi, scale, degree + pitch.deg)
      pushNote('bass', stepAt(barTime, step), durEighths * eighthSec, midi, vel)
    }

    // Wait one bar to establish the groove unless the clip is too short.
    if (bar >= 1 || barCount <= 2) {
      let motifOffset = (bar % 2) * 8
      for (let step = 0; step < 8; step++) {
        let motif = motifSteps[motifOffset + step]
        if (!motif) continue
        let variation = bar >= 4 && step === 6 ? 1 : 0
        let midi = scaleDegreeToMidi(rootMidi + 24, scale, degree + motif.degreeOffset + variation)
        pushNote(
          'lead',
          stepAt(barTime, step),
          eighthSec * motif.lengthEighths * 0.88,
          midi,
          motif.velocity,
        )
      }
    }

    for (let kind of DRUM_KINDS) {
      let hits = spec.drums[kind]
      if (!hits) continue
      for (let [stepKey, vel] of Object.entries(hits)) {
        pushDrum(kind, stepAt(barTime, Number(stepKey)), vel)
      }
    }
    for (let step = 0; step < 8; step++) {
      let kind: DrumKind = spec.openHatSteps.includes(step) ? 'open-hat' : 'hat'
      pushDrum(kind, stepAt(barTime, step), spec.hatVelocities[step % 2]!)
    }
  }

  notes.sort((a, b) => a.time - b.time || a.midi - b.midi)
  drums.sort((a, b) => a.time - b.time)

  return {
    seed: normalizedSeed,
    genre: resolvedGenre,
    tempo,
    swing: spec.swing,
    key,
    scale,
    progression,
    duration,
    notes,
    drums,
  }
}

function createNoiseBuffer(
  context: BaseAudioContext,
  seed: number,
  seconds: number,
  vinyl = false,
): AudioBuffer {
  let length = Math.max(1, Math.floor(context.sampleRate * seconds))
  let buffer = context.createBuffer(1, length, context.sampleRate)
  let data = buffer.getChannelData(0)
  let rand = mulberry32(seed)
  let last = 0
  for (let i = 0; i < length; i++) {
    let white = rand() * 2 - 1
    if (!vinyl) {
      data[i] = white
      continue
    }
    // Gentle low-passed surface hiss plus sparse warm dust pops.
    last = last * 0.82 + white * 0.18
    let sample = last * 0.015
    let popRoll = rand()
    if (popRoll > 0.99965) sample += (rand() * 2 - 1) * 0.18
    else if (popRoll > 0.9992) sample += (rand() * 2 - 1) * 0.06
    data[i] = sample
  }
  return buffer
}

export function playTrack(
  context: BaseAudioContext,
  composition: TrackComposition,
  destination: AudioNode = context.destination,
): PlaybackHandle {
  let spec = GENRE_PROFILES[composition.genre]
  let startTime = context.currentTime
  let endTime = startTime + composition.duration
  let isOffline =
    typeof OfflineAudioContext !== 'undefined' && context instanceof OfflineAudioContext

  let masterGain = context.createGain()
  let compressor = context.createDynamicsCompressor()
  compressor.threshold.setValueAtTime(-12, startTime)
  compressor.knee.setValueAtTime(14, startTime)
  compressor.ratio.setValueAtTime(4, startTime)
  compressor.attack.setValueAtTime(0.003, startTime)
  compressor.release.setValueAtTime(0.15, startTime)

  let safetyGain = context.createGain()
  safetyGain.gain.setValueAtTime(0.86, startTime)
  masterGain.gain.setValueAtTime(0.0001, startTime)
  masterGain.gain.linearRampToValueAtTime(0.82, startTime + 0.02)
  masterGain.gain.setValueAtTime(0.82, Math.max(startTime + 0.05, endTime - OUTRO_FADE))
  masterGain.gain.linearRampToValueAtTime(0.0001, endTime)
  masterGain.connect(compressor)
  compressor.connect(safetyGain)
  safetyGain.connect(destination)

  let shaper: WaveShaperNode | undefined
  let chordBus: AudioNode = masterGain
  if (spec.chordDistortion > 0) {
    shaper = context.createWaveShaper()
    let curve = new Float32Array(new ArrayBuffer(256 * 4))
    for (let i = 0; i < 256; i++) {
      let x = (i * 2) / 256 - 1
      curve[i] =
        ((3 + spec.chordDistortion) * x * 20 * (Math.PI / 180)) /
        (Math.PI + spec.chordDistortion * Math.abs(x))
    }
    shaper.curve = curve
    shaper.oversample = '2x'
    shaper.connect(masterGain)
    chordBus = shaper
  }

  let noiseBuffer = createNoiseBuffer(context, composition.seed ^ 0x51a3c9e1, 0.5)
  let crackleBuffer = createNoiseBuffer(
    context,
    composition.seed ^ 0x2f7b1d49,
    Math.min(4, composition.duration),
    true,
  )
  let activeSources = new Set<AudioScheduledSourceNode>()

  function trackSource(source: AudioScheduledSourceNode) {
    activeSources.add(source)
    source.addEventListener('ended', () => activeSources.delete(source))
  }

  function scheduleOsc(
    type: OscillatorType,
    freq: number,
    time: number,
    duration: number,
    peak: number,
    opts: {
      endFreq?: number
      rampDur?: number
      pad?: number
      attack?: number
      sustain?: [number, number, boolean?]
      exp?: boolean
      filterHz?: number
    } = {},
  ) {
    let osc = context.createOscillator()
    let gain = context.createGain()
    osc.type = type
    osc.frequency.setValueAtTime(freq, time)
    if (opts.endFreq !== undefined && opts.rampDur !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(opts.endFreq, time + opts.rampDur)
    }
    if (opts.attack !== undefined) {
      gain.gain.setValueAtTime(0.0001, time)
      gain.gain.linearRampToValueAtTime(peak, time + opts.attack)
    } else {
      gain.gain.setValueAtTime(peak, time)
    }
    if (opts.sustain) {
      let [level, at, exp] = opts.sustain
      if (exp) gain.gain.exponentialRampToValueAtTime(level, at)
      else gain.gain.setValueAtTime(level, at)
    }
    if (opts.exp) gain.gain.exponentialRampToValueAtTime(0.0001, time + duration)
    else gain.gain.linearRampToValueAtTime(0.0001, time + duration)

    if (opts.filterHz !== undefined) {
      let filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.setValueAtTime(opts.filterHz, time)
      osc.connect(filter)
      filter.connect(gain)
    } else {
      osc.connect(gain)
    }
    gain.connect(masterGain)
    trackSource(osc)
    osc.start(time)
    osc.stop(time + duration + (opts.pad ?? 0.01))
  }

  function scheduleNoise(
    time: number,
    decay: number,
    peak: number,
    filterType: BiquadFilterType,
    filterHz: number,
    opts: { q?: number; attack?: number; pad?: number } = {},
  ) {
    let noise = context.createBufferSource()
    let filter = context.createBiquadFilter()
    let gain = context.createGain()
    noise.buffer = noiseBuffer
    filter.type = filterType
    filter.frequency.setValueAtTime(filterHz, time)
    if (opts.q !== undefined) filter.Q.setValueAtTime(opts.q, time)
    if (opts.attack !== undefined) {
      gain.gain.setValueAtTime(0.0001, time)
      gain.gain.linearRampToValueAtTime(peak, time + opts.attack)
    } else {
      gain.gain.setValueAtTime(peak, time)
    }
    gain.gain.exponentialRampToValueAtTime(0.0001, time + decay)
    noise.connect(filter)
    filter.connect(gain)
    gain.connect(masterGain)
    trackSource(noise)
    noise.start(time)
    noise.stop(time + decay + (opts.pad ?? 0.01))
  }

  // Vinyl surface crackle bed and needle-drop intro.
  let crackle = context.createBufferSource()
  let crackleFilter = context.createBiquadFilter()
  let crackleGain = context.createGain()
  crackle.buffer = crackleBuffer
  crackle.loop = true
  crackleFilter.type = 'bandpass'
  crackleFilter.frequency.setValueAtTime(2400, startTime)
  crackleFilter.Q.setValueAtTime(0.7, startTime)
  crackleGain.gain.setValueAtTime(0.35, startTime)
  crackle.connect(crackleFilter)
  crackleFilter.connect(crackleGain)
  crackleGain.connect(masterGain)
  trackSource(crackle)
  crackle.start(startTime)
  crackle.stop(endTime)

  scheduleOsc('sine', 75, startTime + 0.04, 0.1, 0.24, { endFreq: 32, rampDur: 0.08, exp: true })
  scheduleNoise(startTime + 0.04, 0.08, 0.09, 'bandpass', 1600, { q: 1.2, attack: 0.015 })

  function scheduleNote(note: NoteEvent) {
    let time = startTime + note.time
    let dur = Math.max(0.03, note.duration)
    let freq = 440 * Math.pow(2, (note.midi - 69) / 12)

    if (note.role === 'chord') {
      let [oscType, filterHz, baseGain] = spec.chord
      let gain = context.createGain()
      let filter = context.createBiquadFilter()
      filter.type = 'lowpass'
      filter.frequency.setValueAtTime(filterHz, time)
      let peak = baseGain * note.velocity
      gain.gain.setValueAtTime(0.0001, time)
      gain.gain.linearRampToValueAtTime(peak, time + Math.min(spec.chordAttack, dur * 0.4))
      if (spec.chordPluck) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(400, filterHz * 0.35), time + dur)
        gain.gain.exponentialRampToValueAtTime(0.0001, time + dur)
      } else {
        gain.gain.setValueAtTime(peak * 0.8, Math.max(time + spec.chordAttack, time + dur - 0.04))
        gain.gain.linearRampToValueAtTime(0.0001, time + dur)
      }
      filter.connect(gain)
      gain.connect(chordBus)
      for (let detune of spec.chordDetune > 0 ? [-spec.chordDetune, spec.chordDetune] : [0]) {
        let osc = context.createOscillator()
        osc.type = oscType
        osc.frequency.setValueAtTime(freq, time)
        if (detune !== 0) osc.detune.setValueAtTime(detune, time)
        osc.connect(filter)
        trackSource(osc)
        osc.start(time)
        osc.stop(time + dur + 0.02)
      }
      return
    }

    if (note.role === 'bass') {
      let [oscType, filterHz, baseGain] = spec.bass
      let peak = baseGain * note.velocity
      scheduleOsc(oscType, freq, time, dur, peak, {
        pad: 0.02,
        attack: 0.01,
        sustain: [peak * 0.85, Math.max(time + 0.015, time + dur - 0.03)],
        filterHz,
      })
      return
    }

    let [oscType, filterHz, baseGain] = spec.lead
    let peak = baseGain * note.velocity
    scheduleOsc(oscType, freq, time, dur, peak, {
      pad: 0.02,
      attack: Math.min(0.015, dur * 0.3),
      sustain: [Math.max(0.0001, peak * 0.45), time + dur * 0.8, true],
      filterHz,
    })
  }

  function scheduleDrum(hit: DrumHit) {
    let time = startTime + hit.time
    let level = spec.drumGain * hit.velocity

    if (hit.kind === 'kick') {
      scheduleOsc('sine', 135, time, 0.18, level, { endFreq: 42, rampDur: 0.11, exp: true })
    } else if (hit.kind === 'snare' || hit.kind === 'clap') {
      let isClap = hit.kind === 'clap'
      scheduleNoise(time, isClap ? 0.13 : 0.15, level * 0.65, 'bandpass', isClap ? 1600 : 1900, {
        q: isClap ? 1.4 : 0.9,
        pad: 0.02,
      })
      if (!isClap) {
        scheduleOsc('triangle', 190, time, 0.09, level * 0.45, {
          endFreq: 110,
          rampDur: 0.07,
          exp: true,
        })
      }
    } else if (hit.kind === 'rim') {
      scheduleOsc('triangle', 480, time, 0.045, level * 0.5, {
        endFreq: 260,
        rampDur: 0.03,
        pad: 0.005,
        exp: true,
      })
    } else {
      scheduleNoise(time, hit.kind === 'open-hat' ? 0.18 : 0.045, level * 0.28, 'highpass', 6500)
    }
  }

  let noteIndex = 0
  let drumIndex = 0
  let done = false
  let stoppedAt = 0
  let timerId: ReturnType<typeof setInterval> | undefined
  let disconnectTimerId: ReturnType<typeof setTimeout> | undefined
  let teardownController = new AbortController()
  let endedDeferred = Promise.withResolvers<void>()

  function disconnectChain() {
    shaper?.disconnect()
    masterGain.disconnect()
    compressor.disconnect()
    safetyGain.disconnect()
  }

  function teardown(fromStop: boolean) {
    if (done) return
    done = true
    stoppedAt = Math.max(0, Math.min(composition.duration, context.currentTime - startTime))
    if (timerId !== undefined) {
      clearInterval(timerId)
      timerId = undefined
    }
    teardownController.abort()

    let fadeOut = fromStop && context.state === 'running'
    if (fromStop) {
      let now = context.currentTime
      if (fadeOut) {
        masterGain.gain.cancelScheduledValues(now)
        masterGain.gain.setValueAtTime(masterGain.gain.value, now)
        masterGain.gain.linearRampToValueAtTime(0.0001, now + 0.02)
      }
      for (let source of activeSources) {
        try {
          source.stop(fadeOut ? now + 0.025 : now)
        } catch {
          // Source may already be stopped.
        }
      }
    }
    activeSources.clear()
    if (fadeOut) {
      // Disconnect after the 20ms fade-out tail completes.
      disconnectTimerId = setTimeout(() => {
        disconnectTimerId = undefined
        disconnectChain()
      }, 40)
    } else {
      if (disconnectTimerId !== undefined) clearTimeout(disconnectTimerId)
      disconnectChain()
    }
    endedDeferred.resolve()
  }

  function scheduleWindow(untilTime: number) {
    while (noteIndex < composition.notes.length) {
      let note = composition.notes[noteIndex]!
      if (startTime + note.time > untilTime) break
      scheduleNote(note)
      noteIndex++
    }
    while (drumIndex < composition.drums.length) {
      let hit = composition.drums[drumIndex]!
      if (startTime + hit.time > untilTime) break
      scheduleDrum(hit)
      drumIndex++
    }
  }

  function tick() {
    if (done) return
    if (context.state === 'closed' || context.currentTime >= endTime) {
      teardown(false)
      return
    }
    scheduleWindow(Math.min(endTime, context.currentTime + LOOKAHEAD_SECONDS))
  }

  if (isOffline) {
    scheduleWindow(endTime)
    context.addEventListener('complete', () => teardown(false), {
      once: true,
      signal: teardownController.signal,
    })
  } else {
    context.addEventListener(
      'statechange',
      () => {
        if (context.state === 'closed') teardown(false)
      },
      { signal: teardownController.signal },
    )
    tick()
    if (!done) timerId = setInterval(tick, SCHEDULE_INTERVAL_MS)
  }

  return {
    ended: endedDeferred.promise,
    getCurrentTime() {
      if (done) return stoppedAt
      return Math.max(0, Math.min(composition.duration, context.currentTime - startTime))
    },
    stop() {
      teardown(true)
    },
  }
}
