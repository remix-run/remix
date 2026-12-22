import * as assert from 'remix/assert'
import { createElement } from 'remix/component'
import { renderToString } from 'remix/component/server'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'

import { createTestRouter, waitForAppReady } from '../test/helpers.ts'
import { albumCoverTransition } from './ui/album-transitions.ts'

describe('record store view transitions', () => {
  it('wires catalog and faceout cover classes to the page transition', async (t) => {
    let markup = await renderToString(
      createElement('img', { mix: albumCoverTransition('overpass-stereo') }),
    )
    let coverClass = /class="([^"]+)"/.exec(markup)?.[1]
    assert.ok(coverClass)
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 3] })).fetch),
    )
    await page.addInitScript(() => {
      let calls = 0
      Object.defineProperty(document, 'startViewTransition', {
        configurable: true,
        value(update: () => Promise<void>) {
          calls++
          let types = new Set<string>()
          let committed = Promise.resolve().then(async () => {
            await update()
            document.documentElement.dataset.testTransitionCalls = String(calls)
            document.documentElement.dataset.testTransitionTypes = [...types].join(' ')
          })
          return {
            types,
            ready: committed,
            updateCallbackDone: committed,
            finished: committed,
            skipTransition() {},
          } satisfies ViewTransition
        },
      })
    })
    await page.goto('/albums')
    await waitForAppReady(page)
    let card = page.locator('[data-test-slug="overpass-stereo"]')
    assert.ok((await card.locator('img').getAttribute('class'))?.split(' ').includes(coverClass))
    assert.equal(
      (await card.locator('h3').getAttribute('class'))?.split(' ').includes(coverClass) ?? false,
      false,
    )
    await card.getByRole('link', { name: 'View Details', exact: true }).click()
    await page.waitForFunction(
      () =>
        document.documentElement.dataset.testTransitionTypes ===
        'album-cover-morph album-cover-overpass-stereo',
    )
    assert.equal(await page.locator('html').getAttribute('data-test-transition-calls'), '1')
    assert.ok(
      (
        await page
          .locator('[role="region"][aria-label="Record images"] > div')
          .first()
          .getAttribute('class')
      )
        ?.split(' ')
        .includes(coverClass),
    )
    assert.equal(
      (
        await page
          .getByRole('heading', { level: 1, name: 'Overpass Stereo', exact: true })
          .getAttribute('class')
      )
        ?.split(' ')
        .includes(coverClass) ?? false,
      false,
    )
  })

  it('isolates album cards on album-to-album push and omits cover morph on Back', async (t) => {
    let page = await t.serve(
      await createTestServer((await createTestRouter({ albumIds: [1, 2, 10, 41] })).fetch),
    )
    await page.addInitScript(() => {
      let nativeStart = document.startViewTransition?.bind(document)
      if (!nativeStart) return
      let recorded: Array<{ types: string[]; groups: string[] }> = []
      ;(window as unknown as Record<string, unknown>).__recordedTransitions = recorded
      let candidateGroups = [
        'album-details-card',
        'album-details-content',
        'related-albums-card',
        'related-albums-content',
        'album-cover',
      ]
      Object.defineProperty(document, 'startViewTransition', {
        configurable: true,
        value(update: () => Promise<void>) {
          let transition = nativeStart(update)
          void transition.ready.then(() => {
            let activeGroups = candidateGroups.filter(
              (name) =>
                getComputedStyle(document.documentElement, `::view-transition-group(${name})`)
                  .width !== 'auto',
            )
            recorded.push({ types: [...(transition.types ?? [])], groups: activeGroups })
          })
          return transition
        },
      })
    })

    await page.goto('/albums/overpass-stereo')
    await waitForAppReady(page)

    let supported = await page.evaluate(
      () =>
        typeof document.startViewTransition === 'function' &&
        CSS.supports('selector(:active-view-transition-type(a))'),
    )
    if (!supported) return

    let relatedSection = page.getByRole('region', { name: 'Related Records', exact: true })
    await relatedSection.scrollIntoViewIfNeeded()
    let relatedLink = relatedSection
      .getByRole('link', { name: 'View Details', exact: true })
      .first()
    await relatedLink.click()

    await page.waitForFunction(
      () =>
        (
          (window as unknown as Record<string, unknown>).__recordedTransitions as
            | Array<unknown>
            | undefined
        )?.length === 1,
    )

    let pushTransition = await page.evaluate(
      () =>
        (
          (window as unknown as Record<string, unknown>).__recordedTransitions as Array<{
            types: string[]
            groups: string[]
          }>
        )[0],
    )
    assert.ok(pushTransition.types.includes('album-to-album'))
    assert.ok(pushTransition.types.includes('album-cover-morph'))
    assert.ok(pushTransition.groups.includes('album-details-card'))
    assert.ok(pushTransition.groups.includes('album-details-content'))
    assert.ok(pushTransition.groups.includes('related-albums-card'))
    assert.ok(pushTransition.groups.includes('related-albums-content'))
    assert.ok(pushTransition.groups.includes('album-cover'))

    await page.goBack()
    await page.waitForFunction(
      () =>
        (
          (window as unknown as Record<string, unknown>).__recordedTransitions as
            | Array<unknown>
            | undefined
        )?.length === 2,
    )

    let backTransition = await page.evaluate(
      () =>
        (
          (window as unknown as Record<string, unknown>).__recordedTransitions as Array<{
            types: string[]
            groups: string[]
          }>
        )[1],
    )
    assert.deepEqual(backTransition.types, ['album-to-album'])
    assert.ok(backTransition.groups.includes('album-details-card'))
    assert.ok(backTransition.groups.includes('album-details-content'))
    assert.ok(backTransition.groups.includes('related-albums-card'))
    assert.ok(backTransition.groups.includes('related-albums-content'))
    assert.equal(backTransition.groups.includes('album-cover'), false)
  })
})
