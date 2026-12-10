import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { assertContains, createTestRouter } from '../../../test/helpers.ts'
import { db } from '../../db.ts'
import { albums } from '../../data/schema.ts'

const router = await createTestRouter()

describe('albums handlers', () => {
  it('GET /albums lists records from the vinyl catalog', async () => {
    let response = await router.fetch('https://remix.run/albums')

    assert.equal(response.status, 200)
    let html = await response.text()
    assertContains(html, 'Browse Records')
    assertContains(html, 'Overpass Stereo')
    assertContains(html, 'Shred Till Dawn')
    assertContains(html, 'Last Bell, First Kiss')
    assert.ok(!html.includes('id="tracks-heading"'))
    assertFirstCoverPreload(html)
    assert.deepEqual(
      [...html.matchAll(/<img[^>]+loading="(eager|lazy)"/g)].map((match) => match[1]),
      [...Array(4).fill('eager'), ...Array(46).fill('lazy')],
    )
  })

  it('offers a preview only for albums with a recorded clip', async () => {
    let listing = await (await router.fetch('https://remix.run/albums')).text()
    assert.deepEqual(
      [...listing.matchAll(/data-play-album="([^"]+)"/g)].map((match) => match[1]),
      [
        'overpass-stereo',
        'shred-till-dawn',
        'last-bell-first-kiss',
        'flannel-overdrive',
        'boom-bap-boulevard',
        'mall-hair-forever',
        'midnight-fax',
        'pick-it-up-again',
        'porchlight-mile',
        'dial-up-heartbreak',
        'half-a-basement',
        'brass-at-the-laundromat',
        'the-bodega-ledger',
        'county-line-receiver',
        'saturn-at-the-food-court',
        'meet-me-after-nine',
        'soft-hours',
      ],
    )

    let withPreview = await (
      await router.fetch('https://remix.run/albums/flannel-overdrive')
    ).text()
    assert.deepEqual(
      [...withPreview.matchAll(/<li\b[^>]*data-preview-track[^>]*>([^<]+)</g)].map(
        (match) => match[1],
      ),
      ['Water Damage'],
    )
    assert.equal(withPreview.match(/data-play-album="flannel-overdrive"/g)?.length, 1)

    let withoutPreview = await (
      await router.fetch('https://remix.run/albums/static-in-the-floorboards')
    ).text()
    assert.ok(!/<li\b[^>]*data-preview-track/.test(withoutPreview))
    assert.ok(!withoutPreview.includes('data-play-album="static-in-the-floorboards"'))
  })

  it('GET /albums/:slug returns album details', async () => {
    let response = await router.fetch('https://remix.run/albums/overpass-stereo')

    assert.equal(response.status, 200)
    let html = await response.text()
    assertContains(html, 'Overpass Stereo')
    assertContains(html, 'Mile Marker Club')
    assertContains(html, '<strong>Catalog Number:</strong> RSD-49005-1')
    assertContains(html, '<strong>Release Year:</strong> 1994')
    assertContains(html, 'Add to Cart')
    assert.deepEqual(
      [...html.matchAll(/<img[^>]+loading="(eager|lazy)"/g)].map((match) => match[1]),
      ['eager', 'lazy', 'lazy'],
    )
  })

  it('GET /albums/:slug returns 404 for non-existent album', async () => {
    let response = await router.fetch('https://remix.run/albums/does-not-exist')

    assert.equal(response.status, 404)
    let html = await response.text()
    assertContains(html, 'Record Not Found')
  })

  it('GET /albums/:slug lists tracks in side and playback order', async () => {
    let response = await router.fetch('https://remix.run/albums/overpass-stereo')
    assert.equal(response.status, 200)
    let html = await response.text()
    let tracklist = html.match(
      /<section[^>]+aria-labelledby="tracks-heading"[^>]*>([\s\S]*?)<\/section>/,
    )?.[1]
    assert.ok(tracklist)
    assertContains(tracklist, '>Tracks</h2>')
    assert.deepEqual(
      [...tracklist.matchAll(/<(?:h3|li)\b[^>]*>([^<]+)</g)].map((match) => match[1]),
      [
        'Side A',
        'White Lines',
        'Driveway Radio',
        'Open Late',
        'Side B',
        'First Light',
        'County Signal',
        'Coming Home',
      ],
    )
  })

  it('returns at most three other albums from the same genre', async () => {
    let response = await router.fetch('https://remix.run/albums/overpass-stereo/related', {
      headers: { 'X-Remix-Frame': 'true' },
    })

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Cache-Control'), 'private, max-age=30')
    let html = await response.text()
    assert.deepEqual(
      [...html.matchAll(/data-test-slug="([^"]+)"/g)].map((match) => match[1]),
      ['shred-till-dawn', 'dial-up-heartbreak', 'magnetic-northline'],
    )
  })

  it('browses the rock category with an early cover preload', async () => {
    let response = await router.fetch('https://remix.run/albums/genre/rock')

    assert.equal(response.status, 200)
    let html = await response.text()
    assertContains(html, 'Rock')
    assert.deepEqual(
      [...html.matchAll(/data-test-slug="([^"]+)"/g)].map((match) => match[1]),
      [
        'overpass-stereo',
        'shred-till-dawn',
        'dial-up-heartbreak',
        'magnetic-northline',
        'no-sleep-at-channel-nine',
        'corrosion-bloom',
      ],
    )
    assertFirstCoverPreload(html)
  })

  it('shows a custom record without tracks or related records', async () => {
    let album = await db.find(albums, 7)
    assert.ok(album)
    let { id, ...fields } = album
    let slug = 'only-record-in-genre'
    await db.create(albums, { ...fields, slug, genre: 'solo-genre' })

    try {
      let detail = await router.fetch(`https://remix.run/albums/${slug}`)
      assert.equal(detail.status, 200)
      assert.ok(!(await detail.text()).includes('id="tracks-heading"'))

      let response = await router.fetch(`https://remix.run/albums/${slug}/related`)

      assert.equal(response.status, 200)
      let html = await response.text()
      assertContains(html, 'No other records in this category yet.')
      assert.ok(!html.includes('data-test-slug'))
    } finally {
      await db.deleteMany(albums, { where: { slug } })
    }
  })

  it('shows the sold-out record without a purchase button', async () => {
    let response = await router.fetch('https://remix.run/albums/pick-it-up-again')

    assert.equal(response.status, 200)
    let html = await response.text()
    assertContains(html, 'Pick It Up (Again)')
    assertContains(html, 'This record is currently out of stock.')
    assert.ok(!html.includes('Add to Cart'))
    assertContains(html, 'id="tracks-heading"')
  })

  it('returns an uncached 404 when the related-albums source does not exist', async () => {
    let response = await router.fetch('https://remix.run/albums/does-not-exist/related', {
      headers: { 'X-Remix-Frame': 'true' },
    })

    assert.equal(response.status, 404)
    assert.equal(response.headers.get('Cache-Control'), 'no-store')
    assertContains(await response.text(), 'Record not found.')
  })
})

function assertFirstCoverPreload(html: string): void {
  let head = html.match(/<head>([\s\S]*?)<\/head>/)?.[1]
  assert.ok(head)
  let preload = head.match(/<link rel="preload" as="image"[^>]*>/)?.[0]
  let cover = html.match(/<img[^>]*>/)?.[0]
  assert.ok(preload)
  assert.ok(cover)
  assert.equal(preload.match(/href="([^"]+)"/)?.[1], cover.match(/src="([^"]+)"/)?.[1])
  assert.equal(preload.match(/imagesrcset="([^"]+)"/)?.[1], cover.match(/srcset="([^"]+)"/)?.[1])
  assert.equal(preload.match(/imagesizes="([^"]+)"/)?.[1], cover.match(/sizes="([^"]+)"/)?.[1])
  assert.equal(head.match(/<link rel="preload" as="image"/g)?.length, 1)
  assert.ok(head.indexOf(preload) < head.indexOf('<link rel="stylesheet"'))
  assert.ok(head.indexOf(preload) < head.indexOf('<script'))
}
