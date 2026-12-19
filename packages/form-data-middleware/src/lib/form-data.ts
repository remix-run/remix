import { ContentType } from '@remix-run/headers/content-type'

import {
  MaxFilesExceededError,
  MaxFileSizeExceededError,
  MaxHeaderSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
  parseFormData,
  type FileUploadHandler,
  type ParseFormDataOptions,
} from '@remix-run/form-data-parser'
import type { Middleware, NextFunction, RequestContext } from '@remix-run/fetch-router'

function isMultipartLimitError(error: unknown): boolean {
  return (
    error instanceof MaxFilesExceededError ||
    error instanceof MaxHeaderSizeExceededError ||
    error instanceof MaxFileSizeExceededError ||
    error instanceof MaxPartsExceededError ||
    error instanceof MaxTotalSizeExceededError
  )
}

/**
 * Options for the {@link formData} middleware.
 */
export interface FormDataOptions extends ParseFormDataOptions {
  /**
   * Set `true` to suppress malformed form-data parse errors. Multipart limit violations always
   * surface as errors even when suppression is enabled.
   *
   * @default false
   */
  suppressErrors?: boolean
  /**
   * A function that handles file uploads. It receives a `FileUpload` object and may return any
   * value that is a valid `FormData` value. Default is `undefined`, which means file uploads are
   * stored in memory.
   */
  uploadHandler?: FileUploadHandler
}

/**
 * Middleware that parses `FormData` from the request body and populates request context.
 *
 * @param options Options for parsing form data
 * @returns A middleware function that parses form data
 */
export function formData(
  options?: FormDataOptions,
): Middleware<{ key: typeof FormData; value: FormData; property: 'formData' }> {
  let uploadHandler = options?.uploadHandler

  return createFormDataMiddleware(options?.suppressErrors ?? false, (request) =>
    parseFormData(request, options, uploadHandler),
  )
}

// Shared by the stable and future `formData()` middleware, which differ only in how they parse.
export function createFormDataMiddleware(
  suppressErrors: boolean,
  parse: (request: Request) => Promise<FormData>,
): Middleware<{ key: typeof FormData; value: FormData; property: 'formData' }> {
  async function parseAndContinue(
    context: RequestContext<any>,
    next: NextFunction,
  ): Promise<Response> {
    try {
      context.set(FormData, await parse(context.request), {
        property: 'formData',
      })
    } catch (error) {
      if (!suppressErrors || isMultipartLimitError(error)) {
        throw error
      }

      context.set(FormData, new FormData(), { property: 'formData' })
    }

    return next()
  }

  return (context, next) => {
    if (context.has(FormData)) {
      let formData = context.get(FormData)
      if (formData != null) {
        context.set(FormData, formData, { property: 'formData' })
      }

      return next()
    }

    if (context.method === 'GET' || context.method === 'HEAD') {
      context.set(FormData, new FormData(), { property: 'formData' })
      return next()
    }

    let contentType = context.headers.get('Content-Type')
    if (contentType == null) {
      context.set(FormData, new FormData(), { property: 'formData' })
      return next()
    }

    let mediaType = ContentType.from(contentType).mediaType?.toLowerCase()
    if (!mediaType?.startsWith('multipart/') && mediaType !== 'application/x-www-form-urlencoded') {
      context.set(FormData, new FormData(), { property: 'formData' })
      return next()
    }

    return parseAndContinue(context, next)
  }
}
