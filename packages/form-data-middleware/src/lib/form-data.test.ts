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
} from '@remix-run/form-data-parser'
import { createRouter } from '@remix-run/fetch-router'
import type { Middleware } from '@remix-run/fetch-router'

import { formData, type FormDataOptions } from './form-data.ts'

const BOUNDARY = '----WebKitFormBoundary1234567890'

// Native File normalizes some MIME types differently across runtimes (for example
// Bun adds charset for text types and rewrites application/javascript), so derive
// the input type from the current runtime before asserting file types.
function normalizeFileType(type: string): string {
  return new File([''], '', { type }).type
}

function multipartRequest(
  parts: string[][],
  contentType = `multipart/form-data; boundary=${BOUNDARY}`,
): Request {
  let body = [...parts.flatMap((lines) => [`--${BOUNDARY}`, ...lines]), `--${BOUNDARY}--`].join(
    '\r\n',
  )
  return new Request('https://remix.run/', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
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

describe('formData middleware', () => {
  it('parses urlencoded form data including mixed-case media types with parameters', async () => {
    let router = createRouter({ middleware: [formData()] })
    router.post('/', (context) => Response.json(context.formData.getAll('tag')))

    let response = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'Application/X-Www-Form-Urlencoded; charset=UTF-8' },
      body: 'tag=red&tag=green',
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), ['red', 'green'])
  })

  it('parses multipart form data with text fields and uploaded files', async () => {
    let router = createRouter({ middleware: [formData()] })
    router.post('/', async (context) => {
      assert.equal(context.get(FormData), context.formData)
      let file = context.formData.get('file')
      return Response.json({
        name: context.formData.get('name'),
        file:
          file instanceof File
            ? { name: file.name, type: file.type, content: await file.text() }
            : null,
      })
    })

    let fileType = normalizeFileType('text/plain')
    let response = await router.fetch(
      multipartRequest([
        ['Content-Disposition: form-data; name="name"', '', 'test'],
        [
          'Content-Disposition: form-data; name="file"; filename="test.txt"',
          `Content-Type: ${fileType}`,
          '',
          'hello file',
        ],
      ]),
    )

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      name: 'test',
      file: { name: 'test.txt', type: fileType, content: 'hello file' },
    })
  })

  it('provides an empty FormData for GET and HEAD requests even with a form Content-Type', async () => {
    let headFormData: FormData | undefined
    let router = createRouter({ middleware: [formData()] })

    router.get('/', (context) =>
      Response.json({
        isFormData: context.formData instanceof FormData,
        entries: [...context.formData],
      }),
    )
    router.head('/', (context) => {
      headFormData = context.formData
      return new Response(null)
    })

    // A malformed multipart header proves GET/HEAD bypass parsing rather than falling through.
    let getResponse = await router.fetch('https://remix.run/', {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    assert.equal(getResponse.status, 200)
    assert.deepEqual(await getResponse.json(), { isFormData: true, entries: [] })

    let headResponse = await router.fetch('https://remix.run/', {
      method: 'HEAD',
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    assert.equal(headResponse.status, 200)
    assert.ok(headFormData instanceof FormData)
    assert.deepEqual([...headFormData], [])
  })

  it('provides an empty FormData without consuming the body for non-form media types', async () => {
    let router = createRouter({ middleware: [formData()] })
    router.post('/', async (context) =>
      Response.json({
        entries: [...context.formData],
        body: await context.request.text(),
      }),
    )

    let cases = [
      { headers: {} as Record<string, string>, body: 'plain' },
      { headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' },
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded-extra' }, body: 'tag=red' },
    ]

    for (let { headers, body } of cases) {
      let response = await router.fetch('https://remix.run/', { method: 'POST', headers, body })
      assert.deepEqual(await response.json(), { entries: [], body })
    }
  })

  it('throws FormDataParseError on malformed multipart bodies by default', async () => {
    let handlerCalled = false
    let router = createRouter({ middleware: [formData()] })
    router.post('/', () => {
      handlerCalled = true
      return new Response('ok')
    })

    await assert.rejects(
      () =>
        router.fetch('https://remix.run/', {
          method: 'POST',
          headers: { 'Content-Type': 'multipart/form-data' },
          body: 'invalid',
        }),
      FormDataParseError,
    )
    assert.equal(handlerCalled, false)
  })

  it('suppresses parse errors and provides an empty FormData when suppressErrors is true', async () => {
    let router = createRouter({ middleware: [formData({ suppressErrors: true })] })
    router.post('/', (context) =>
      Response.json({
        hasKey: context.has(FormData),
        sameInstance: context.get(FormData) === context.formData,
        isFormData: context.formData instanceof FormData,
        entries: [...context.formData],
      }),
    )

    let response = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'multipart/form-data' },
      body: 'invalid',
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      hasKey: true,
      sameInstance: true,
      isFormData: true,
      entries: [],
    })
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
        headers: { 'Content-Type': 'Application/X-Www-Form-Urlencoded' },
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

  it('invokes a custom uploadHandler for file uploads including mixed-case multipart media types', async (t) => {
    let seen: Array<{ fieldName: string; name: string; type: string; content: string }> = []
    let uploadHandler = t.mock.fn<FileUploadHandler>(async (upload) => {
      let content = await upload.text()
      seen.push({
        fieldName: upload.fieldName,
        name: upload.name,
        type: upload.type,
        content,
      })
      return `stored:${content}`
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
      multipartRequest(
        [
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
        ],
        `Multipart/Form-Data; boundary=${BOUNDARY}`,
      ),
    )

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      file1: 'stored:test 1',
      file2: 'stored:test 2',
    })
    assert.deepEqual(seen, [
      { fieldName: 'file1', name: 'test1.txt', type: fileType, content: 'test 1' },
      { fieldName: 'file2', name: 'test2.txt', type: fileType, content: 'test 2' },
    ])
  })

  it('is a no-op when FormData has already been parsed by earlier middleware', async (t) => {
    let globalUploadHandler = t.mock.fn<FileUploadHandler>((upload) => `global:${upload.name}`)
    let routeUploadHandler = t.mock.fn<FileUploadHandler>((upload) => `route:${upload.name}`)

    let router = createRouter({
      middleware: [formData({ uploadHandler: globalUploadHandler })],
    })

    router.post('/', {
      middleware: [formData({ uploadHandler: routeUploadHandler })],
      handler(context) {
        return Response.json({ file: context.formData.get('file') })
      },
    })

    let response = await router.fetch(
      multipartRequest([
        [
          'Content-Disposition: form-data; name="file"; filename="test.txt"',
          'Content-Type: text/plain',
          '',
          'test',
        ],
      ]),
    )

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { file: 'global:test.txt' })
    assert.equal(globalUploadHandler.mock.calls.length, 1)
    assert.equal(routeUploadHandler.mock.calls.length, 0)
  })

  it('installs context.formData when FormData was set by earlier middleware without the property', async () => {
    let parsedFormData = new FormData()
    parsedFormData.set('name', 'pre-parsed')

    let setFormData: Middleware<{ key: typeof FormData; value: FormData }> = (context, next) => {
      context.set(FormData, parsedFormData)
      return next()
    }

    let router = createRouter({
      middleware: [setFormData, formData()],
    })

    router.post('/', (context) => Response.json({ name: context.formData.get('name') }))

    let response = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'name=ignored',
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { name: 'pre-parsed' })
  })

  it('respects Content-Type overrides on context.headers from upstream middleware', async () => {
    let overrideContentType: Middleware = (context, next) => {
      context.headers.set('Content-Type', 'application/json')
      return next()
    }

    let router = createRouter({
      middleware: [overrideContentType, formData()],
    })

    router.post('/', async (context) =>
      Response.json({
        entries: [...context.formData],
        body: await context.request.text(),
      }),
    )

    let response = await router.fetch('https://remix.run/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'tag=red',
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { entries: [], body: 'tag=red' })
  })
})
