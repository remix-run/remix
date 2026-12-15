import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import {
  type FileUpload,
  FormDataParseError,
  MaxFilesExceededError,
  MultipartParseError,
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
  parseFormData,
} from '../../future.ts'

// Native File normalizes some MIME types differently across runtimes (for example
// Bun adds charset for text types and rewrites application/javascript), so derive
// the input type from the current runtime before asserting the response headers.
function normalizeFileType(type: string): string {
  return new File([''], '', { type }).type
}

const defaultBoundary = '----BOUNDARY'

function createMultipartRequest(
  parts: string[][],
  contentType = `multipart/form-data; boundary=${defaultBoundary}`,
  boundary = defaultBoundary,
): Request {
  return new Request('https://remix.run', {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: [...parts.flatMap((part) => [`--${boundary}`, ...part]), `--${boundary}--`].join('\r\n'),
  })
}

function textPart(name: string, value: string): string[] {
  return [`Content-Disposition: form-data; name="${name}"`, '', value]
}

function filePart(name: string, filename: string, content: string, type = 'text/plain'): string[] {
  return [
    `Content-Disposition: form-data; name="${name}"; filename="${filename}"`,
    `Content-Type: ${type}`,
    '',
    content,
  ]
}

function createUrlEncodedRequest(
  body: BodyInit | null,
  contentType = 'application/x-www-form-urlencoded',
): Request {
  let init: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    headers: { 'Content-Type': contentType },
  }
  if (body !== null) {
    init.body = body
    if (body instanceof ReadableStream) {
      init.duplex = 'half'
    }
  }
  return new Request('https://remix.run', init)
}

describe('parseFormData', () => {
  it('parses a multipart/form-data request', async () => {
    let fileType = normalizeFileType('text/plain')
    let request = createMultipartRequest([
      textPart('text', 'Hello, World!'),
      filePart('file', 'example.txt', 'This is an example file.', fileType),
    ])

    let formData = await parseFormData(request)

    assert.equal(formData.get('text'), 'Hello, World!')

    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(file.name, 'example.txt')
    assert.equal(file.type, fileType)
    assert.equal(await file.text(), 'This is an example file.')
  })

  it('reports the uploaded media type independently of the filename extension', async () => {
    let request = createMultipartRequest([
      filePart('file', 'example.txt', '<p>Example</p>', 'Text/HTML; charset=UTF-8'),
    ])

    let formData = await parseFormData(request)
    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(file.name, 'example.txt')
    assert.equal(file.type, normalizeFileType('Text/HTML'))
    assert.equal(await file.text(), '<p>Example</p>')
  })

  it('parses a multipart file without a media type', async () => {
    let request = createMultipartRequest([
      [
        'Content-Disposition: form-data; name="file"; filename="example.txt"',
        '',
        'This is an example file.',
      ],
    ])

    let formData = await parseFormData(request)
    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(file.name, 'example.txt')
    assert.equal(file.type, 'application/octet-stream')
    assert.equal(await file.text(), 'This is an example file.')
  })

  it('preserves multiple values and files for the same field name', async () => {
    let request = createMultipartRequest([
      textPart('tag', 'red'),
      textPart('tag', 'blue'),
      filePart('files', 'first.txt', 'first'),
      filePart('files', 'second.txt', 'second'),
    ])

    let formData = await parseFormData(request)

    assert.deepEqual(formData.getAll('tag'), ['red', 'blue'])

    let files = formData.getAll('files')
    assert.equal(files.length, 2)
    assert.ok(files[0] instanceof File)
    assert.ok(files[1] instanceof File)
    assert.equal(files[0].name, 'first.txt')
    assert.equal(await files[0].text(), 'first')
    assert.equal(files[1].name, 'second.txt')
    assert.equal(await files[1].text(), 'second')
  })

  it('skips multipart parts without a field name', async () => {
    let request = createMultipartRequest([
      ['Content-Disposition: form-data; filename="unnamed.txt"', '', 'ignored'],
      ['Content-Disposition: form-data', '', 'also ignored'],
      filePart('file', 'kept.txt', 'kept'),
    ])

    let formData = await parseFormData(request, { maxFiles: 1 })
    let entries = [...formData.keys()]

    assert.deepEqual(entries, ['file'])
    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(await file.text(), 'kept')
  })

  it('preserves non-ASCII multipart field names and filenames', async () => {
    let request = createMultipartRequest([
      filePart('名前', 'テスト画像.png', 'Japanese file content.', 'image/png'),
      filePart('chinese', '文件.png', 'Chinese file content.', 'image/png'),
      filePart('korean', '파일.png', 'Korean file content.', 'image/png'),
    ])

    let formData = await parseFormData(request)

    let japaneseFile = formData.get('名前')
    assert.ok(japaneseFile instanceof File)
    assert.equal(japaneseFile.name, 'テスト画像.png')
    assert.equal(japaneseFile.type, 'image/png')
    assert.equal(await japaneseFile.text(), 'Japanese file content.')

    let chineseFile = formData.get('chinese')
    assert.ok(chineseFile instanceof File)
    assert.equal(chineseFile.name, '文件.png')
    assert.equal(await chineseFile.text(), 'Chinese file content.')

    let koreanFile = formData.get('korean')
    assert.ok(koreanFile instanceof File)
    assert.equal(koreanFile.name, '파일.png')
    assert.equal(await koreanFile.text(), 'Korean file content.')
  })

  it('preserves literal percent sequences in multipart filenames', async () => {
    let request = createMultipartRequest([
      filePart('file', '%2Fetc%2Fpasswd', 'This is an example file.'),
    ])

    let formData = await parseFormData(request)
    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(file.name, '%2Fetc%2Fpasswd')
  })

  it('handles mixed-case multipart media types with quoted boundaries', async () => {
    let request = createMultipartRequest(
      [textPart('text', 'hello'), filePart('file', 'example.txt', 'world')],
      'Multipart/Form-Data; boundary="ExampleBoundary"',
      'ExampleBoundary',
    )

    let formData = await parseFormData(request, async (upload) => {
      assert.equal(upload.fieldName, 'file')
      assert.equal(upload.name, 'example.txt')
      return `stored: ${await upload.text()}`
    })

    assert.equal(formData.get('text'), 'hello')
    assert.equal(formData.get('file'), 'stored: world')
  })

  it('calls the upload handler only for file parts with field metadata', async () => {
    let request = createMultipartRequest([
      textPart('title', 'Notes'),
      filePart('file1', 'first.txt', 'first content'),
      filePart('file2', 'second.txt', 'second content', 'application/octet-stream'),
    ])

    let received: Array<{ fieldName: string; name: string; type: string; content: string }> = []
    await parseFormData(request, async (upload) => {
      received.push({
        fieldName: upload.fieldName,
        name: upload.name,
        type: upload.type,
        content: await upload.text(),
      })
    })

    assert.deepEqual(received, [
      {
        fieldName: 'file1',
        name: 'first.txt',
        type: normalizeFileType('text/plain'),
        content: 'first content',
      },
      {
        fieldName: 'file2',
        name: 'second.txt',
        type: 'application/octet-stream',
        content: 'second content',
      },
    ])
  })

  it('omits files when the upload handler returns null or undefined', async () => {
    let request = createMultipartRequest([
      filePart('nullFile', 'a.txt', 'a'),
      filePart('voidFile', 'b.txt', 'b'),
    ])

    let formData = await parseFormData(request, (upload) => {
      if (upload.fieldName === 'nullFile') return null
    })

    assert.equal(formData.has('nullFile'), false)
    assert.equal(formData.has('voidFile'), false)
  })

  it('stores strings returned by the upload handler', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'raw content')])

    let formData = await parseFormData(request, async (upload) => `saved:${await upload.text()}`)

    assert.equal(formData.get('file'), 'saved:raw content')
  })

  it('stores custom File and Blob values returned by the upload handler', async () => {
    let request = createMultipartRequest([
      filePart('avatar', 'original.txt', 'avatar-bytes'),
      filePart('raw', 'blob.bin', 'blob-bytes', 'application/octet-stream'),
    ])

    let formData = await parseFormData(request, async (upload) => {
      if (upload.fieldName === 'avatar') {
        return new File([`transformed:${await upload.text()}`], 'stored.txt', {
          type: 'text/markdown',
        })
      }
      return new Blob([`blob:${await upload.text()}`], { type: 'application/octet-stream' })
    })

    let avatar = formData.get('avatar')
    assert.ok(avatar instanceof File)
    assert.equal(avatar.name, 'stored.txt')
    assert.equal(avatar.type, normalizeFileType('text/markdown'))
    assert.equal(await avatar.text(), 'transformed:avatar-bytes')

    let raw = formData.get('raw')
    assert.ok(raw instanceof Blob)
    assert.equal(await raw.text(), 'blob:blob-bytes')
  })

  it('propagates errors thrown by the upload handler directly', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'content')])
    let uploadError = new Error('Upload failed')

    await assert.rejects(
      () =>
        parseFormData(request, () => {
          throw uploadError
        }),
      (error: unknown) => error === uploadError,
    )
  })

  it('enforces maxFiles and rejects before invoking the upload handler for the excess file', async () => {
    let atLimit = createMultipartRequest([
      filePart('file1', 'a.txt', 'a'),
      filePart('file2', 'b.txt', 'b'),
    ])
    let formData = await parseFormData(atLimit, { maxFiles: 2 })
    assert.ok(formData.get('file1') instanceof File)
    assert.ok(formData.get('file2') instanceof File)

    let overLimit = createMultipartRequest([
      filePart('file1', 'a.txt', 'a'),
      filePart('file2', 'b.txt', 'b'),
      filePart('file3', 'c.txt', 'c'),
    ])
    let calls = 0

    await assert.rejects(
      () =>
        parseFormData(overLimit, { maxFiles: 2 }, () => {
          calls++
        }),
      MaxFilesExceededError,
    )
    assert.equal(calls, 2)
  })

  it('enforces maxFileSize for multipart requests', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'hello')])

    await assert.rejects(() => parseFormData(request, { maxFileSize: 4 }), MaxFileSizeExceededError)
  })

  it('enforces maxHeaderSize for multipart requests', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'hello')])

    await assert.rejects(
      () => parseFormData(request, { maxHeaderSize: 10 }),
      MaxHeaderSizeExceededError,
    )
  })

  it('enforces maxParts for multipart requests', async () => {
    let request = createMultipartRequest([
      textPart('field1', 'value1'),
      filePart('file1', 'example1.txt', 'content'),
      textPart('field2', 'value2'),
    ])

    await assert.rejects(() => parseFormData(request, { maxParts: 2 }), MaxPartsExceededError)
  })

  it('enforces maxTotalSize for multipart requests', async () => {
    let parts = [textPart('field1', 'hello'), filePart('file1', 'example1.txt', 'world')]

    let formData = await parseFormData(createMultipartRequest(parts), { maxTotalSize: 10 })
    assert.equal(formData.get('field1'), 'hello')

    await assert.rejects(
      () => parseFormData(createMultipartRequest(parts), { maxTotalSize: 9 }),
      MaxTotalSizeExceededError,
    )
  })

  it('parses an application/x-www-form-urlencoded request', async () => {
    let request = createUrlEncodedRequest('text=Hello%2C%20World!&tag=red&tag=green&tag=blue')

    let formData = await parseFormData(request)

    assert.equal(formData.get('text'), 'Hello, World!')
    assert.deepEqual(formData.getAll('tag'), ['red', 'green', 'blue'])
  })

  it('handles mixed-case urlencoded media types with parameters', async () => {
    let contentType = 'Application/X-Www-Form-Urlencoded; charset=UTF-8'

    let formData = await parseFormData(createUrlEncodedRequest('tag=red&tag=green', contentType), {
      maxParts: 2,
    })
    assert.deepEqual(formData.getAll('tag'), ['red', 'green'])

    await assert.rejects(
      () =>
        parseFormData(createUrlEncodedRequest('tag=red&tag=green', contentType), { maxParts: 1 }),
      MaxPartsExceededError,
    )
    await assert.rejects(
      () => parseFormData(createUrlEncodedRequest('tag=red', contentType), { maxTotalSize: 1 }),
      MaxTotalSizeExceededError,
    )
  })

  it('parses empty and null urlencoded request bodies', async () => {
    let emptyFormData = await parseFormData(createUrlEncodedRequest(''))
    assert.deepEqual([...emptyFormData.entries()], [])

    let nullBodyFormData = await parseFormData(createUrlEncodedRequest(null))
    assert.deepEqual([...nullBodyFormData.entries()], [])
  })

  it('ignores empty segments when counting urlencoded parts', async () => {
    let formData = await parseFormData(createUrlEncodedRequest('&a=1&&b=2&'), { maxParts: 2 })
    assert.equal(formData.get('a'), '1')
    assert.equal(formData.get('b'), '2')

    await assert.rejects(
      () => parseFormData(createUrlEncodedRequest('&a=1&&b=2&'), { maxParts: 1 }),
      MaxPartsExceededError,
    )
  })

  it('enforces maxParts for urlencoded requests', async () => {
    let formData = await parseFormData(createUrlEncodedRequest('field1=value1&field2=value2'), {
      maxParts: 2,
    })
    assert.equal(formData.get('field1'), 'value1')
    assert.equal(formData.get('field2'), 'value2')

    await assert.rejects(
      () => parseFormData(createUrlEncodedRequest('field1=value1&field2=value2'), { maxParts: 1 }),
      MaxPartsExceededError,
    )
  })

  it('enforces maxTotalSize for urlencoded requests across stream chunks', async () => {
    let encoder = new TextEncoder()
    function createChunkedRequest(chunks: string[]): Request {
      let body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let chunk of chunks) {
            controller.enqueue(encoder.encode(chunk))
          }
          controller.close()
        },
      })
      return createUrlEncodedRequest(body)
    }

    let formData = await parseFormData(createChunkedRequest(['a=1', '&b=2']), { maxTotalSize: 7 })
    assert.equal(formData.get('a'), '1')
    assert.equal(formData.get('b'), '2')

    await assert.rejects(
      () => parseFormData(createChunkedRequest(['a=1', '&b=2']), { maxTotalSize: 6 }),
      MaxTotalSizeExceededError,
    )
  })

  it('wraps urlencoded body stream errors in FormDataParseError', async () => {
    let streamError = new Error('Stream failed')
    let body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(streamError)
      },
    })
    let request = createUrlEncodedRequest(body)

    await assert.rejects(
      () => parseFormData(request),
      (error: unknown) => error instanceof FormDataParseError && error.cause === streamError,
    )
  })

  it('rejects unsupported and missing media types without reading the body', async () => {
    let plainText = new Request('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'Hello, World!',
    })
    await assert.rejects(() => parseFormData(plainText), FormDataParseError)
    assert.equal(plainText.bodyUsed, false)

    let prefixMatch = new Request('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded-extra' },
      body: 'tag=red&tag=green',
    })
    await assert.rejects(
      () => parseFormData(prefixMatch, { maxParts: 1, maxTotalSize: 7 }),
      FormDataParseError,
    )
    assert.equal(prefixMatch.bodyUsed, false)

    let missingHeader = new Request('https://remix.run', {
      method: 'POST',
      body: new Uint8Array([1, 2, 3]),
    })
    await assert.rejects(() => parseFormData(missingHeader), FormDataParseError)
    assert.equal(missingHeader.bodyUsed, false)
  })

  it('wraps malformed multipart bodies in FormDataParseError', async () => {
    let request = new Request('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${defaultBoundary}` },
      body: 'invalid',
    })

    await assert.rejects(
      () => parseFormData(request),
      (error: unknown) =>
        error instanceof FormDataParseError && error.cause instanceof MultipartParseError,
    )
  })
})

describe('FileUpload', () => {
  it('streams file contents to the upload handler', async () => {
    let request = createMultipartRequest([
      textPart('title', 'Hello'),
      filePart('file', 'example.txt', 'This is an example file.'),
      textPart('after', 'World'),
    ])

    let formData = await parseFormData(request, async (upload) => {
      assert.equal(upload.fieldName, 'file')
      assert.equal(upload.name, 'example.txt')
      assert.equal(upload.type, normalizeFileType('text/plain'))
      assert.equal(upload.webkitRelativePath, '')
      assert.equal(Object.prototype.toString.call(upload), '[object FileUpload]')
      assert.throws(() => upload.size, TypeError)

      let text = await new Response(upload.stream()).text()
      assert.equal(upload.size, text.length)
      return text
    })

    assert.equal(formData.get('title'), 'Hello')
    assert.equal(formData.get('file'), 'This is an example file.')
    assert.equal(formData.get('after'), 'World')
  })

  it('calls the upload handler before the file contents arrive', async () => {
    let encoder = new TextEncoder()
    let { promise: handlerCalled, resolve: onHandlerCalled } = Promise.withResolvers<void>()
    let body = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(
          encoder.encode(
            [
              `--${defaultBoundary}`,
              'Content-Disposition: form-data; name="file"; filename="example.txt"',
              '',
              '',
            ].join('\r\n'),
          ),
        )
        await handlerCalled
        controller.enqueue(encoder.encode(`Late contents\r\n--${defaultBoundary}--`))
        controller.close()
      },
    })
    let request = new Request('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${defaultBoundary}` },
      body,
      duplex: 'half',
    } as RequestInit)

    let formData = await parseFormData(request, async (upload) => {
      onHandlerCalled()
      return upload.text()
    })

    assert.equal(formData.get('file'), 'Late contents')
  })

  it('reads contents with bytes, arrayBuffer, and text', async () => {
    let encoder = new TextEncoder()
    let request = createMultipartRequest([
      filePart('a', 'a.txt', 'abc'),
      filePart('b', 'b.txt', 'defg'),
      filePart('c', 'c.txt', 'hijkl'),
    ])

    let bytesResult: Uint8Array | undefined
    let arrayBufferResult: Uint8Array | undefined
    let formData = await parseFormData(request, async (upload) => {
      if (upload.fieldName === 'a') {
        bytesResult = await upload.bytes()
        assert.equal(upload.size, 3)
        return null
      }
      if (upload.fieldName === 'b') {
        arrayBufferResult = new Uint8Array(await upload.arrayBuffer())
        assert.equal(upload.size, 4)
        return null
      }
      let text = await upload.text()
      assert.equal(upload.size, 5)
      return text
    })

    assert.deepEqual(bytesResult, encoder.encode('abc'))
    assert.deepEqual(arrayBufferResult, encoder.encode('defg'))
    assert.equal(formData.get('c'), 'hijkl')
  })

  it('parses JSON contents with json()', async () => {
    let request = createMultipartRequest([
      filePart('valid', 'data.json', '{"a":1}', 'application/json'),
      filePart('invalid', 'bad.json', '{bad', 'application/json'),
    ])

    let formData = await parseFormData(request, async (upload) => {
      if (upload.fieldName === 'valid') {
        return String((await upload.json()).a)
      }
      await assert.rejects(() => upload.json(), SyntaxError)
      return null
    })

    assert.equal(formData.get('valid'), '1')
    assert.equal(formData.has('invalid'), false)
  })

  it('parses form data contents with formData()', async () => {
    let request = createMultipartRequest([
      filePart('nested', 'fields.txt', 'foo=bar&foo=baz', 'application/x-www-form-urlencoded'),
    ])

    let nestedValues: FormDataEntryValue[] = []
    await parseFormData(request, async (upload) => {
      let nested = await upload.formData()
      nestedValues = nested.getAll('foo')
    })

    assert.deepEqual(nestedValues, ['bar', 'baz'])
  })

  it('handles empty file uploads', async () => {
    let request = createMultipartRequest([filePart('empty', 'empty.txt', '')])

    let formData = await parseFormData(request, async (upload) => {
      assert.throws(() => upload.size, TypeError)
      let text = await upload.text()
      assert.equal(upload.size, 0)
      return text
    })

    assert.equal(formData.get('empty'), '')
  })

  it('only allows the contents to be read once', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'contents')])

    await parseFormData(request, async (upload) => {
      await upload.text()
      await assert.rejects(() => upload.text(), TypeError)
      await assert.rejects(() => upload.bytes(), TypeError)
      await assert.rejects(() => upload.arrayBuffer(), TypeError)
      assert.throws(() => upload.stream(), TypeError)
      assert.throws(() => upload.slice(), TypeError)
    })
  })

  it('discards contents the upload handler does not read', async () => {
    let request = createMultipartRequest([
      filePart('skipped', 'skipped.txt', 'Skipped contents'),
      filePart('file', 'example.txt', 'Read contents'),
    ])

    let formData = await parseFormData(request, async (upload) =>
      upload.fieldName === 'skipped' ? null : upload.text(),
    )

    assert.equal(formData.get('skipped'), null)
    assert.equal(formData.get('file'), 'Read contents')
  })

  it('discards remaining contents when the upload stream is cancelled early', async () => {
    let request = createMultipartRequest([
      filePart('cancelled', 'large.txt', 'x'.repeat(1024)),
      filePart('next', 'next.txt', 'next file'),
      textPart('after', 'done'),
    ])

    let formData = await parseFormData(request, async (upload) => {
      if (upload.fieldName === 'cancelled') {
        let reader = upload.stream().getReader()
        await reader.cancel()
        return null
      }
      return upload.text()
    })

    assert.equal(formData.has('cancelled'), false)
    assert.equal(formData.get('next'), 'next file')
    assert.equal(formData.get('after'), 'done')
  })

  it('stores the upload as a File when the handler returns it unread', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'contents')])
    let uploadLastModified: number | undefined

    let formData = await parseFormData(request, (upload) => {
      uploadLastModified = upload.lastModified
      return upload
    })

    let file = formData.get('file')
    assert.ok(file instanceof File)
    assert.equal(file.name, 'example.txt')
    assert.equal(file.type, normalizeFileType('text/plain'))
    assert.equal(file.lastModified, uploadLastModified)
    assert.equal(await file.text(), 'contents')
  })

  it('throws when the handler returns the upload after reading it', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'contents')])

    await assert.rejects(
      parseFormData(request, async (upload) => {
        await upload.text()
        return upload
      }),
      TypeError,
    )
  })

  it('normalizes the media type like File', async () => {
    let request = createMultipartRequest([
      filePart('upper', 'a.txt', 'a', 'Text/PLAIN'),
      ['Content-Disposition: form-data; name="missing"; filename="b.bin"', '', 'b'],
    ])
    let types: string[] = []

    await parseFormData(request, (upload) => {
      types.push(upload.type)
    })

    assert.deepEqual(types, [normalizeFileType('Text/PLAIN'), 'application/octet-stream'])
  })

  it('throws MaxFileSizeExceededError from the upload stream and the parser', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'x'.repeat(100))])
    let streamError: unknown

    await assert.rejects(
      parseFormData(request, { maxFileSize: 10 }, async (upload) => {
        try {
          await upload.text()
        } catch (error) {
          streamError = error
          throw error
        }
      }),
      MaxFileSizeExceededError,
    )
    assert.ok(streamError instanceof MaxFileSizeExceededError)
  })

  it('throws MaxFileSizeExceededError for files the handler does not read', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'x'.repeat(100))])

    await assert.rejects(
      parseFormData(request, { maxFileSize: 10 }, () => null),
      MaxFileSizeExceededError,
    )
  })

  it('throws FormDataParseError for malformed multipart data mid-stream', async () => {
    let request = new Request('https://remix.run', {
      method: 'POST',
      headers: { 'Content-Type': `multipart/form-data; boundary=${defaultBoundary}` },
      body: [
        `--${defaultBoundary}`,
        'Content-Disposition: form-data; name="file"; filename="example.txt"',
        '',
        'Truncated contents',
      ].join('\r\n'),
    })
    let streamError: unknown

    await assert.rejects(
      parseFormData(request, async (upload) => {
        try {
          await upload.text()
        } catch (error) {
          streamError = error
          throw error
        }
      }),
      FormDataParseError,
    )
    assert.ok(streamError instanceof FormDataParseError)
    assert.ok(streamError.cause instanceof MultipartParseError)
  })

  it('throws when its contents are read after the upload handler returns', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'contents')])
    let upload: FileUpload | undefined

    await parseFormData(request, (file) => {
      upload = file
    })

    assert.ok(upload)
    assert.throws(() => upload!.stream(), TypeError)
    await assert.rejects(() => upload!.text(), TypeError)
  })

  it('throws instead of converting to a string', async () => {
    let request = createMultipartRequest([filePart('file', 'example.txt', 'contents')])

    await parseFormData(request, (upload) => {
      assert.throws(() => String(upload), TypeError)
      assert.throws(() => new FormData().append('file', upload as unknown as Blob), TypeError)
    })
  })
})
