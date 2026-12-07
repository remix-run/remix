import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { albumGenres } from '../../data/album-genres.ts'
import { composeTrack, hashTrackSeed } from './record-synth.ts'

describe('record synth', () => {
  it('returns identical compositions for the same seed and genre', () => {
    let seed = hashTrackSeed('overpass-stereo', 'A', 1)
    let first = composeTrack(seed, 'rock')
    let second = composeTrack(seed, 'rock')

    assert.equal(seed, hashTrackSeed('overpass-stereo', 'A', 1))
    assert.deepEqual(first, second)
    assert.equal(first.duration, 30)
    assert.ok(first.notes.length > 0)
    assert.ok(first.drums.length > 0)
  })

  it('produces different seeds and compositions for different tracks', () => {
    let seedA = hashTrackSeed('overpass-stereo', 'A', 1)
    let seedB = hashTrackSeed('overpass-stereo', 'A', 2)
    let seedSideB = hashTrackSeed('overpass-stereo', 'B', 1)

    assert.notEqual(seedA, seedB)
    assert.notEqual(seedA, seedSideB)

    let trackA = composeTrack(seedA, 'rock')
    let trackB = composeTrack(seedB, 'rock')
    assert.notDeepEqual(trackA, trackB)
  })

  it('applies distinct profiles for each catalog genre', () => {
    let seed = hashTrackSeed('overpass-stereo', 'A', 1)
    let compositions = albumGenres.map((genre) => composeTrack(seed, genre))

    for (let i = 0; i < albumGenres.length; i++) {
      assert.equal(compositions[i]!.genre, albumGenres[i])
      assert.ok(compositions[i]!.notes.length > 0)
      assert.ok(compositions[i]!.drums.length > 0)
    }

    let grunge = composeTrack(seed, 'grunge')
    let ska = composeTrack(seed, 'ska')
    let rnb = composeTrack(seed, 'r-and-b')
    let country = composeTrack(seed, 'country')

    assert.ok(ska.tempo > grunge.tempo)
    assert.ok(rnb.swing > grunge.swing)
    assert.ok(country.swing > ska.swing)
    assert.notDeepEqual(grunge.notes, ska.notes)
    assert.notDeepEqual(rnb.drums, country.drums)
  })

  it('falls back to rock for an unknown genre', () => {
    let seed = hashTrackSeed('mystery-record', 'A', 1)
    let fallback = composeTrack(seed, 'rock')

    for (let badGenre of ['synthwave', 'constructor', 'toString']) {
      let composition = composeTrack(seed, badGenre)
      assert.equal(composition.genre, 'rock')
      assert.deepEqual(composition, fallback)
    }
  })

  it('keeps every note event and drum hit within the track duration', () => {
    let seed = hashTrackSeed('overpass-stereo', 'B', 3)
    for (let genre of albumGenres) {
      let composition = composeTrack(seed, genre)
      for (let note of composition.notes) {
        assert.ok(note.time >= 0, `${genre} note time must be >= 0`)
        assert.ok(note.duration > 0, `${genre} note duration must be > 0`)
        assert.ok(
          note.time + note.duration <= composition.duration + 0.0001,
          `${genre} note end (${note.time + note.duration}) exceeds duration (${composition.duration})`,
        )
      }
      for (let hit of composition.drums) {
        assert.ok(hit.time >= 0, `${genre} drum time must be >= 0`)
        assert.ok(
          hit.time <= composition.duration,
          `${genre} drum time (${hit.time}) exceeds duration (${composition.duration})`,
        )
      }
    }
  })
})
