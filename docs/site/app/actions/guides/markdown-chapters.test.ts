import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import {
  loadDocsChapterSummaries,
  loadDocsNavigationItems,
  parseChapterFilename,
} from './markdown-chapters.tsx'

describe('loadDocsChapterSummaries', () => {
  it('sorts chapters numerically and labels them by order', async () => {
    let summaries = await loadDocsChapterSummaries('development')
    let orders = summaries.map((summary) => summary.order)

    assert.ok(orders.length > 1)
    assert.deepEqual(
      orders,
      [...orders].sort((a, b) => a - b),
    )
    assert.ok(summaries.every((summary) => summary.chapter === `Chapter ${summary.order}`))
  })

  it('excludes unpublished chapters in production', async () => {
    let developmentSummaries = await loadDocsChapterSummaries('development')
    let productionSummaries = await loadDocsChapterSummaries('production')

    assert.ok(developmentSummaries.some((summary) => summary.slug === 'markdown-style-demo'))
    assert.ok(!productionSummaries.some((summary) => summary.slug === 'markdown-style-demo'))
    assert.ok(productionSummaries.length > 0)
  })
})

describe('loadDocsNavigationItems', () => {
  it('omits unlisted chapters from navigation', async () => {
    let navigation = await loadDocsNavigationItems('production')

    assert.ok(navigation.length > 0)
    assert.ok(!navigation.some((summary) => summary.slug === 'markdown-style-demo'))
  })
})

describe('parseChapterFilename', () => {
  it('parses valid order prefixes and slugs', () => {
    assert.deepEqual(parseChapterFilename('01-intro.md'), { order: 1, slug: 'intro' })
    assert.deepEqual(parseChapterFilename('10-another-topic.md'), {
      order: 10,
      slug: 'another-topic',
    })
    assert.deepEqual(parseChapterFilename('16-topic-2.md'), { order: 16, slug: 'topic-2' })
  })

  it('rejects invalid chapter filenames', () => {
    assert.equal(parseChapterFilename('01-intro'), undefined)
    assert.equal(parseChapterFilename('intro.md'), undefined)
    assert.equal(parseChapterFilename('00-intro.md'), undefined)
    assert.equal(parseChapterFilename('01-Intro.md'), undefined)
    assert.equal(parseChapterFilename('README.txt'), undefined)
  })
})
