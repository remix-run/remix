import * as assert from '@remix-run/assert'
import { createRouter } from '@remix-run/fetch-router'
import { describe, it } from '@remix-run/test'

import { render } from './spa.ts'

describe('render', () => {
  it('rejects use outside a browser environment', async () => {
    let router = createRouter({ middleware: [render()] })
    router.get('/', ({ render }) => render('Hello'))

    await assert.rejects(
      () => router.fetch('https://example.com/'),
      new TypeError('spaResponse.create() can only be used in a browser'),
    )
  })
})
