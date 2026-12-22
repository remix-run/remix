import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  FormDataParseError,
  MaxFilesExceededError,
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
  type FileUploadHandler,
} from '@remix-run/form-data-parser/future'
import { createRouter } from '@remix-run/fetch-router'

import { formData, type FormDataOptions } from './form-data.ts'

const BOUNDARY = '----WebKitFormBoundary1234567890'

function normalizeFileType(type: string): string {
  return new File([''], '', { type }).type
}

function multipartRequest(parts: string[][]): Request {
  let body = [...parts.flatMap((lines) => [`--${BOUNDARY}`, ...lines]), `--${BOUNDARY}--`].join(
    '\r\n',
  )
  return new Request('https://remix.run/', {
    method: 'POST',
    headers: { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}` },
    body,
  })
}

async function assertLimitNotSuppressed(
  options: FormDataOptions,
  request: Request,
  errorClass: new (...args: any[]) => Error,
) {
  let handlerCalled = false
  let router = createRouter({
    middleware: [formData({ ...options, suppressErrors: true })],
  })
  router.post('/', () => {
    handlerCalled = true
    return new Response('ok')
  })

  await assert.rejects(() => router.fetch(request), errorClass)
  assert.equal(handlerCalled, false)
}

describe('formData middleware (future)', () => {
  it('parses urlencoded and multipart form data into context.formData', async () => {
    let router = createRouter({ middleware: [formData()] })
    router.post('/', async (context) => {
      let file = context.formData.get('file')
      return Response.json({
        name: context.formData.get('name'),
        file:
          file instanceof File
            ? { name: file.name, type: file.type, content: await file.text() }
            : null,
      })
    })

    let urlencoded = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'name=alice',
    })
    assert.deepEqual(await urlencoded.json(), { name: 'alice', file: null })

    let fileType = normalizeFileType('text/plain')
    let multipart = await router.fetch(
      multipartRequest([
        ['Content-Disposition: form-data; name="name"', '', 'bob'],
        [
          'Content-Disposition: form-data; name="file"; filename="note.txt"',
          `Content-Type: ${fileType}`,
          '',
          'hello',
        ],
      ]),
    )
    assert.deepEqual(await multipart.json(), {
      name: 'bob',
      file: { name: 'note.txt', type: fileType, content: 'hello' },
    })
  })

  it('streams file uploads to a custom uploadHandler and stores returned values', async (t) => {
    let seen: Array<{ fieldName: string; name: string; type: string; content: string }> = []
    let uploadHandler = t.mock.fn<FileUploadHandler>(async (upload) => {
      let content = await upload.text()
      seen.push({
        fieldName: upload.fieldName,
        name: upload.name,
        type: upload.type,
        content,
      })
      return `streamed:${content}`
    })

    let router = createRouter({ middleware: [formData({ uploadHandler })] })
    router.post('/', (context) =>
      Response.json({
        file1: context.formData.get('file1'),
        file2: context.formData.get('file2'),
      }),
    )

    let fileType = normalizeFileType('text/plain')
    let response = await router.fetch(
      multipartRequest([
        [
          'Content-Disposition: form-data; name="file1"; filename="test1.txt"',
          `Content-Type: ${fileType}`,
          '',
          'test 1',
        ],
        [
          'Content-Disposition: form-data; name="file2"; filename="test2.txt"',
          `Content-Type: ${fileType}`,
          '',
          'test 2',
        ],
      ]),
    )

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      file1: 'streamed:test 1',
      file2: 'streamed:test 2',
    })
    assert.deepEqual(seen, [
      { fieldName: 'file1', name: 'test1.txt', type: fileType, content: 'test 1' },
      { fieldName: 'file2', name: 'test2.txt', type: fileType, content: 'test 2' },
    ])
  })

  it('throws FormDataParseError by default and suppresses it when suppressErrors is true', async () => {
    let throwingRouter = createRouter({ middleware: [formData()] })
    throwingRouter.post('/', () => new Response('ok'))

    await assert.rejects(
      () =>
        throwingRouter.fetch('https://remix.run/', {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/form-data' },
          body: 'invalid',
        }),
      FormDataParseError,
    )

    let suppressingRouter = createRouter({ middleware: [formData({ suppressErrors: true })] })
    suppressingRouter.post('/', (context) => Response.json([...context.formData]))

    let response = await suppressingRouter.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data' },
      body: 'invalid',
    })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), [])
  })

  it('does not suppress multipart limit errors when suppressErrors is true', async () => {
    await assertLimitNotSuppressed(
      { maxFiles: 1 },
      multipartRequest([
        [
          'Content-Disposition: form-data; name="file1"; filename="test1.txt"',
          'Content-Type: text/plain',
          '',
          'test1',
        ],
        [
          'Content-Disposition: form-data; name="file2"; filename="test2.txt"',
          'Content-Type: text/plain',
          '',
          'test2',
        ],
      ]),
      MaxFilesExceededError,
    )

    await assertLimitNotSuppressed(
      { maxHeaderSize: 4 * 1024 },
      multipartRequest([
        [
          'Content-Disposition: form-data; name="field1"',
          `X-Large-Header: ${'X'.repeat(6 * 1024)}`,
          '',
          'value1',
        ],
      ]),
      MaxHeaderSizeExceededError,
    )

    await assertLimitNotSuppressed(
      { maxFileSize: 4 },
      multipartRequest([
        [
          'Content-Disposition: form-data; name="file1"; filename="test1.txt"',
          'Content-Type: text/plain',
          '',
          'hello',
        ],
      ]),
      MaxFileSizeExceededError,
    )

    await assertLimitNotSuppressed(
      { maxParts: 1 },
      new Request('https://remix.run/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'tag=red&tag=green',
      }),
      MaxPartsExceededError,
    )

    await assertLimitNotSuppressed(
      { maxTotalSize: 9 },
      multipartRequest([
        ['Content-Disposition: form-data; name="field1"', '', 'hello'],
        [
          'Content-Disposition: form-data; name="file1"; filename="test1.txt"',
          'Content-Type: text/plain',
          '',
          'world',
        ],
      ]),
      MaxTotalSizeExceededError,
    )
  })
})
