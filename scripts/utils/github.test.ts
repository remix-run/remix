import assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createRelease } from './github.ts'
import type { GitHubRequest } from './github.ts'

function withGitHubToken(callback: () => Promise<void>) {
  let previousToken = process.env.GITHUB_TOKEN
  process.env.GITHUB_TOKEN = 'test-token'

  return callback().finally(() => {
    if (previousToken === undefined) {
      delete process.env.GITHUB_TOKEN
    } else {
      process.env.GITHUB_TOKEN = previousToken
    }
  })
}

function createHttpError(status: number, message: string): Error & { status: number } {
  return Object.assign(new Error(message), { status })
}

function createCodeError(code: string, message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code })
}

function createReleaseRequestMock(postData: Record<string, unknown> = {}) {
  let releaseOptions: Record<string, unknown> | undefined
  let request: GitHubRequest = async (route, options) => {
    if (route === 'GET /repos/{owner}/{repo}/releases/tags/{tag}') {
      throw createHttpError(404, 'Not Found')
    }
    if (route === 'POST /repos/{owner}/{repo}/releases') {
      releaseOptions = options
      return { data: postData }
    }
    throw new Error(`Unexpected route: ${route}`)
  }

  return {
    request,
    getReleaseOptions: () => releaseOptions,
  }
}

describe('createRelease', () => {
  it('marks prerelease versions as GitHub prereleases', async () => {
    await withGitHubToken(async () => {
      let url = 'https://github.com/remix-run/remix/releases/tag/remix%403.0.0-beta.6'
      let mock = createReleaseRequestMock({ html_url: url })

      let result = await createRelease('remix', '3.0.0-beta.6', { request: mock.request })

      assert.deepEqual(result, { status: 'created', url })
      assert.equal(mock.getReleaseOptions()?.prerelease, true)
      assert.equal(mock.getReleaseOptions()?.make_latest, 'false')
    })
  })

  it('sets make_latest only for stable Remix releases, not subpackages', async () => {
    await withGitHubToken(async () => {
      let subpkgUrl = 'https://github.com/remix-run/remix/releases/tag/test%400.4.2'
      let subpkgMock = createReleaseRequestMock({ html_url: subpkgUrl })
      let subpkgResult = await createRelease('@remix-run/test', '0.4.2', {
        request: subpkgMock.request,
      })

      assert.deepEqual(subpkgResult, { status: 'created', url: subpkgUrl })
      assert.equal(subpkgMock.getReleaseOptions()?.prerelease, false)
      assert.equal(subpkgMock.getReleaseOptions()?.make_latest, 'false')

      let remixUrl = 'https://github.com/remix-run/remix/releases/tag/remix%403.0.0'
      let remixMock = createReleaseRequestMock({ html_url: remixUrl })
      let remixResult = await createRelease('remix', '3.0.0', { request: remixMock.request })

      assert.deepEqual(remixResult, { status: 'created', url: remixUrl })
      assert.equal(remixMock.getReleaseOptions()?.prerelease, false)
      assert.equal(remixMock.getReleaseOptions()?.make_latest, 'true')
    })
  })

  it('uses supplied release notes and falls back to the tag URL when html_url is absent', async () => {
    await withGitHubToken(async () => {
      let mock = createReleaseRequestMock()

      let result = await createRelease('remix', '3.0.0-beta.9', {
        body: 'Changes since beta.6',
        request: mock.request,
      })

      assert.deepEqual(result, {
        status: 'created',
        url: 'https://github.com/remix-run/remix/releases/tag/remix%403.0.0-beta.9',
      })
      assert.equal(mock.getReleaseOptions()?.body, 'Changes since beta.6')
    })
  })

  it('skips when the release already exists and does not retry non-transient errors', async () => {
    await withGitHubToken(async () => {
      let existingResult = await createRelease('@remix-run/test', '0.4.2', {
        request: async (route) => {
          if (route === 'GET /repos/{owner}/{repo}/releases/tags/{tag}') {
            return {
              data: { html_url: 'https://github.com/remix-run/remix/releases/tag/test%400.4.2' },
            }
          }
          throw new Error(`Unexpected route: ${route}`)
        },
      })
      assert.deepEqual(existingResult, { status: 'skipped', reason: 'Already exists' })

      let postAttempts = 0
      let errorResult = await createRelease('@remix-run/test', '0.4.2', {
        retryDelayMs: 0,
        request: async (route) => {
          if (route === 'GET /repos/{owner}/{repo}/releases/tags/{tag}') {
            throw createHttpError(404, 'Not Found')
          }
          if (route === 'POST /repos/{owner}/{repo}/releases') {
            postAttempts++
            throw createHttpError(403, 'Forbidden')
          }
          throw new Error(`Unexpected route: ${route}`)
        },
      })
      assert.deepEqual(errorResult, { status: 'error', error: 'Forbidden' })
      assert.equal(postAttempts, 1)
    })
  })

  it('treats a failed create response as success when the release exists afterward', async () => {
    await withGitHubToken(async () => {
      let routes: string[] = []
      let githubRequest: GitHubRequest = async (route) => {
        routes.push(route)

        if (route === 'GET /repos/{owner}/{repo}/releases/tags/{tag}') {
          if (routes.length === 1) {
            throw createHttpError(404, 'Not Found')
          }
          return {
            data: {
              html_url: 'https://github.com/remix-run/remix/releases/tag/test%400.4.2',
            },
          }
        }

        if (route === 'POST /repos/{owner}/{repo}/releases') {
          throw createCodeError('EPIPE', 'write EPIPE')
        }

        throw new Error(`Unexpected route: ${route}`)
      }

      let result = await createRelease('@remix-run/test', '0.4.2', {
        request: githubRequest,
        retryDelayMs: 0,
      })

      assert.deepEqual(result, {
        status: 'created',
        url: 'https://github.com/remix-run/remix/releases/tag/test%400.4.2',
      })
      assert.deepEqual(routes, [
        'GET /repos/{owner}/{repo}/releases/tags/{tag}',
        'POST /repos/{owner}/{repo}/releases',
        'GET /repos/{owner}/{repo}/releases/tags/{tag}',
      ])
    })
  })

  it('retries transient create failures before reporting success', async () => {
    await withGitHubToken(async () => {
      let postAttempts = 0
      let githubRequest: GitHubRequest = async (route) => {
        if (route === 'GET /repos/{owner}/{repo}/releases/tags/{tag}') {
          throw createHttpError(404, 'Not Found')
        }

        if (route === 'POST /repos/{owner}/{repo}/releases') {
          postAttempts++
          if (postAttempts === 1) {
            throw createHttpError(502, 'Bad Gateway')
          }
          return {
            data: {
              html_url: 'https://github.com/remix-run/remix/releases/tag/ui%400.3.0',
            },
          }
        }

        throw new Error(`Unexpected route: ${route}`)
      }

      let result = await createRelease('@remix-run/ui', '0.3.0', {
        request: githubRequest,
        retryDelayMs: 0,
      })

      assert.deepEqual(result, {
        status: 'created',
        url: 'https://github.com/remix-run/remix/releases/tag/ui%400.3.0',
      })
      assert.equal(postAttempts, 2)
    })
  })
})
