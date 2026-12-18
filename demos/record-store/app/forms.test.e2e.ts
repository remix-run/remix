import * as assert from 'remix/assert'
import { createTestServer } from 'remix/node-fetch-server/test'
import { describe, it } from 'remix/test'
import type { Page } from 'playwright'

import { createTestRouter, waitForAppReady } from '../test/helpers.ts'
import { db } from './db.ts'
import { users } from './data/schema.ts'

describe('record store form submissions', () => {
  it('roundtrips field and form errors through hydrated submissions', async (t) => {
    let router = await createTestRouter({ albumIds: [1] })
    let submissions = 0
    let trace: string[] = []
    let t0 = performance.now()
    let log = (msg: string) => {
      trace.push(`[+${(performance.now() - t0).toFixed(1)}ms] ${msg}`)
    }
    let page = await t.serve(
      await createTestServer(async (request) => {
        let url = new URL(request.url)
        let track =
          request.method === 'POST' ||
          url.pathname === '/register' ||
          url.pathname === '/login' ||
          url.pathname === '/account' ||
          url.pathname.includes('entry') ||
          url.pathname.includes('register-form') ||
          url.pathname.includes('login-form')
        if (request.method === 'POST' && url.pathname === '/register') {
          submissions++
        }
        if (track) {
          log(
            `SERVER REQ ${request.method} ${url.pathname} frame=${request.headers.get('x-remix-frame')} cl=${request.headers.get('content-length')}`,
          )
        }
        try {
          let response = await router.fetch(request)
          if (track) {
            log(
              `SERVER RES ${request.method} ${url.pathname} -> ${response.status} loc=${response.headers.get('location') ?? ''}`,
            )
          }
          return response
        } catch (error) {
          log(`SERVER ERR ${request.method} ${url.pathname}: ${String(error)}`)
          throw error
        }
      }),
    )
    await installDiagnostics(page, log)
    try {
      await registrationFlow(page, true, () => submissions, log)
    } catch (error) {
      let state = await page
        .evaluate(() => ({
          href: location.href,
          readyState: document.readyState,
          h1: document.querySelector('h1')?.textContent?.trim(),
          form: document.querySelector('form')
            ? {
                action: document.querySelector('form')?.getAttribute('action'),
                noValidate: document.querySelector('form')?.noValidate,
              }
            : null,
          inputs: [...document.querySelectorAll('input')].map((input) => ({
            name: input.name,
            len: input.value.length,
            ariaInvalid: input.getAttribute('aria-invalid'),
            ariaDescribedBy: input.getAttribute('aria-describedby'),
            valid: input.validity.valid,
            validationMessage: input.validationMessage,
          })),
          alerts: [...document.querySelectorAll('[role="alert"]')].map((el) =>
            el.textContent?.trim(),
          ),
          navEntryUrl: window.navigation?.currentEntry?.url,
          navState: window.navigation?.currentEntry?.getState(),
          hasNavTransition: Boolean(window.navigation?.transition),
          navTransitionType: window.navigation?.transition?.navigationType,
        }))
        .catch((evalErr) => ({ evalError: String(evalErr) }))
      let report = [
        error instanceof Error ? error.message : String(error),
        `--- DIAGNOSTICS (submissions=${submissions}, page.url=${page.url()}) ---`,
        `PAGE STATE: ${JSON.stringify(state)}`,
        `TRACE (${trace.length} entries):`,
        ...trace.slice(-150),
      ].join('\n')
      let wrapped = new Error(report, { cause: error })
      if (error instanceof Error && error.stack) {
        wrapped.stack = `${wrapped.message}\n${error.stack}`
      }
      throw wrapped
    }
  })

  it('roundtrips field and form errors without JavaScript', async (t) => {
    let router = await createTestRouter({ albumIds: [1] })
    let submissions = 0
    let server = await createTestServer((request) => {
      if (request.method === 'POST' && new URL(request.url).pathname === '/register') {
        submissions++
      }
      return router.fetch(request)
    })
    let runtimePage = await t.serve(server)
    let browser = runtimePage.context().browser()
    assert.ok(browser)
    let context = await browser.newContext({ baseURL: server.baseUrl, javaScriptEnabled: false })
    // Release this context's connections before t.serve() cleanup closes the server.
    try {
      await registrationFlow(await context.newPage(), false, () => submissions)
    } finally {
      await context.close()
    }
  })
})

async function installDiagnostics(page: Page, log: (msg: string) => void): Promise<void> {
  await page.addInitScript(() => {
    let emit = (...args: unknown[]) => console.log('__DIAG__', ...args)
    if (typeof NavigateEvent !== 'undefined' && NavigateEvent.prototype.intercept) {
      let origIntercept = NavigateEvent.prototype.intercept
      NavigateEvent.prototype.intercept = function (options?: NavigationInterceptOptions) {
        let id = Math.random().toString(36).slice(2, 6)
        emit(
          `intercept#${id}`,
          'type=' + this.navigationType,
          'dest=' + this.destination.url,
          'precommit=' + Boolean(options?.precommitHandler),
          'handler=' + Boolean(options?.handler),
        )
        this.signal.addEventListener('abort', () => {
          emit(`intercept#${id} signal-abort`, String(this.signal.reason))
        })
        let wrapped: NavigationInterceptOptions = { ...options }
        if (options?.precommitHandler) {
          let origPre = options.precommitHandler
          wrapped.precommitHandler = (controller) => {
            emit(`intercept#${id} precommit-start`)
            try {
              let result = origPre(controller)
              emit(`intercept#${id} precommit-end`)
              return result
            } catch (err) {
              emit(`intercept#${id} precommit-err`, String(err))
              throw err
            }
          }
        }
        if (options?.handler) {
          let origHandler = options.handler
          wrapped.handler = async () => {
            emit(`intercept#${id} handler-start`)
            try {
              let result = await origHandler()
              emit(`intercept#${id} handler-end`)
              return result
            } catch (err) {
              emit(`intercept#${id} handler-err`, String(err))
              throw err
            }
          }
        }
        return origIntercept.call(this, wrapped)
      }
    }
    if (window.navigation) {
      window.navigation.addEventListener(
        'navigate',
        (event) => {
          let e = event as NavigateEvent & { sourceElement?: Element | null }
          emit(
            'nav:capture',
            e.navigationType,
            new URL(e.destination.url).pathname,
            'src=' + (e.sourceElement?.tagName ?? 'null'),
            'fd=' + Boolean(e.formData),
            'canIntercept=' + e.canIntercept,
            'cancelable=' + e.cancelable,
            'info=' +
              (typeof e.info === 'object' && e.info
                ? ((e.info as { type?: string }).type ?? e.info.constructor?.name)
                : String(e.info)),
          )
        },
        { capture: true },
      )
      window.navigation.addEventListener('navigate', (event) => {
        emit(
          'nav:bubble',
          event.navigationType,
          new URL(event.destination.url).pathname,
          'prevented=' + event.defaultPrevented,
          'aborted=' + event.signal.aborted,
        )
      })
      window.navigation.addEventListener('currententrychange', (event) => {
        emit(
          'entrychange',
          event.navigationType,
          new URL(event.from.url ?? 'http://x/').pathname,
          '->',
          window.navigation?.currentEntry?.url
            ? new URL(window.navigation.currentEntry.url).pathname
            : 'null',
        )
      })
      window.navigation.addEventListener('navigatesuccess', () => {
        emit('navigatesuccess', location.pathname)
      })
      window.navigation.addEventListener('navigateerror', (event) => {
        emit('navigateerror', event.message, String(event.error))
      })
    }
    let origFetch = window.fetch.bind(window)
    window.fetch = async function (input, init) {
      let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      let method = init?.method ?? (input instanceof Request ? input.method : 'GET')
      let id = Math.random().toString(36).slice(2, 6)
      emit(`fetch#${id} start`, method, url, 'aborted=' + Boolean(init?.signal?.aborted))
      init?.signal?.addEventListener('abort', () => {
        emit(`fetch#${id} signal-abort`, String(init?.signal?.reason))
      })
      try {
        let res = await origFetch(input, init)
        emit(`fetch#${id} res`, res.status, 'redir=' + res.redirected, res.url)
        return res
      } catch (err) {
        emit(`fetch#${id} err`, String(err))
        throw err
      }
    }
    let origSVT = document.startViewTransition?.bind(document)
    if (origSVT) {
      let svtCount = 0
      document.startViewTransition = function (cb?: ViewTransitionUpdateCallback) {
        let id = ++svtCount
        emit(`svt#${id} start`)
        let vt = origSVT(async () => {
          emit(`svt#${id} cb-start`)
          try {
            return await cb?.()
          } finally {
            emit(`svt#${id} cb-end`)
          }
        })
        vt.ready.then(
          () => emit(`svt#${id} ready`),
          (err) => emit(`svt#${id} ready-err`, String(err)),
        )
        vt.finished.then(
          () => emit(`svt#${id} finished`),
          (err) => emit(`svt#${id} finished-err`, String(err)),
        )
        return vt
      }
    }
    document.addEventListener(
      'submit',
      (event) => {
        let form = event.target as HTMLFormElement | null
        let sub = (event as SubmitEvent).submitter
        emit(
          'submit:cap',
          form?.getAttribute('action'),
          'sub=' + (sub?.tagName ?? 'null'),
          'noVal=' + form?.noValidate,
          'trusted=' + event.isTrusted,
        )
      },
      { capture: true },
    )
    document.addEventListener('submit', (event) => {
      emit('submit:bub', 'prevented=' + event.defaultPrevented)
    })
    document.addEventListener(
      'formdata',
      (event) => {
        let entries = [...(event as FormDataEvent).formData.entries()].map(
          ([k, v]) => `${k}(len=${typeof v === 'string' ? v.length : 'file'})`,
        )
        emit('formdata', entries.join(','))
      },
      { capture: true },
    )
    document.addEventListener(
      'invalid',
      (event) => {
        let el = event.target as HTMLInputElement | null
        emit('invalid', el?.name, el?.validationMessage)
      },
      { capture: true },
    )
    document.addEventListener(
      'click',
      (event) => {
        let el = event.target as HTMLElement | null
        emit('click', el?.tagName, el?.textContent?.trim()?.slice(0, 30))
      },
      { capture: true },
    )
    window.addEventListener(
      'rmx:navigation',
      (event) => {
        let e = event as Event & {
          method?: string
          to?: string
          navigationType?: string
          finished?: Promise<AbortSignal>
        }
        emit('rmx:navigation', e.method, e.navigationType, e.to)
        void e.finished?.then(
          (sig) => emit('rmx:navigation finished', 'aborted=' + sig.aborted, String(sig.reason)),
          (err) => emit('rmx:navigation rejected', String(err)),
        )
      },
      { capture: true },
    )
  })
  page.on('console', (msg) => {
    let text = msg.text()
    if (text.startsWith('__DIAG__')) {
      log(`PAGE ${text.slice(9)}`)
    } else if (msg.type() === 'error' || msg.type() === 'warning') {
      log(`CONSOLE[${msg.type()}] ${text}`)
    }
  })
  page.on('pageerror', (err) => log(`PAGEERROR ${err.message}`))
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) log(`PW framenavigated ${frame.url()}`)
  })
  page.on('requestfailed', (req) => {
    log(`PW requestfailed ${req.method()} ${req.url()} ${req.failure()?.errorText}`)
  })
}

async function registrationFlow(
  page: Page,
  javaScriptEnabled: boolean,
  submissionCount: () => number,
  log: (msg: string) => void = () => {},
): Promise<void> {
  let pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(error.message))
  let emailAddress = `form-${crypto.randomUUID()}@example.com`
  log('STEP goto /register')
  await page.goto('/register')
  if (javaScriptEnabled) {
    await waitForAppReady(page)
  }
  log('STEP ready on /register')
  let name = page.getByRole('textbox', { name: 'Name', exact: true })
  let email = page.getByRole('textbox', { name: 'Email', exact: true })
  let password = page.getByLabel('Password', { exact: true })
  let submit = page.getByRole('button', { name: 'Register', exact: true })
  let nativeForm = page.locator('form[action="/register"]')
  await name.fill('Ada')
  await email.fill(emailAddress)
  await password.fill('badpass')
  await password.blur()
  if (javaScriptEnabled) {
    await page.waitForFunction(() => {
      let control = document.querySelector('input[name="password"]')
      return control?.getAttribute('aria-invalid') === 'true'
    })
    assert.ok(await password.getAttribute('aria-describedby'))
    assert.ok((await page.getByRole('alert').textContent())?.trim())
  } else {
    assert.equal(await password.getAttribute('aria-invalid'), null)
    assert.equal(await password.getAttribute('minlength'), '8')
  }
  await submit.click()
  assert.equal(submissionCount(), 0, 'Native validation must block submission')

  // Bypass browser validation to prove the real handler still rejects the same values.
  log('STEP requestSubmit 400')
  let rejected = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/register',
  )
  await nativeForm.evaluate((form: HTMLFormElement) => {
    form.noValidate = true
    form.requestSubmit()
  })
  let response = await rejected
  log(`STEP got 400 response status=${response.status()}`)
  assert.equal(response.status(), 400)
  assert.equal(
    response.request().headers()['x-remix-frame'],
    javaScriptEnabled ? 'true' : undefined,
  )
  assert.ok(!(await response.text()).includes('badpass'), 'Failure HTML must omit the password')
  await page.waitForFunction(() => {
    let control = document.querySelector('input[name="password"]')
    return (
      control instanceof HTMLInputElement &&
      control.value === '' &&
      control.getAttribute('aria-invalid') === 'true'
    )
  })
  assert.equal(await name.inputValue(), 'Ada')
  assert.equal(await email.inputValue(), emailAddress)
  assert.equal(await password.inputValue(), '')
  let errorId = await password.getAttribute('aria-describedby')
  assert.ok(errorId)
  await page.locator(`[id="${errorId}"][role="alert"]`).waitFor()
  assert.ok((await page.locator(`[id="${errorId}"]`).textContent())?.trim())
  assert.equal(await db.findOne(users, { where: { email: emailAddress } }), null)

  log('STEP fill valid-password & click Register')
  await password.fill('valid-password')
  if (javaScriptEnabled) {
    await page.waitForFunction(
      () => !document.querySelector('input[name="password"]')?.hasAttribute('aria-invalid'),
    )
    assert.equal(await password.getAttribute('aria-describedby'), null)
  }
  await submit.click()
  log('STEP clicked Register, waiting for /account')
  await page.waitForURL((url) => url.pathname === '/account')
  log('STEP arrived /account after register')
  await page.getByRole('heading', { name: 'My Account', exact: true }).waitFor()
  let user = await db.findOne(users, { where: { email: emailAddress } })
  assert.ok(user)
  assert.equal(user.name, 'Ada')
  assert.notEqual(user.password_hash, 'valid-password')
  assert.equal(submissionCount(), 2)

  log('STEP goto /login')
  await page.context().clearCookies()
  await page.goto('/login')
  await email.fill(emailAddress)
  await password.fill('wrong-password')
  let invalidLogin = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/login',
  )
  log('STEP click Login (wrong password)')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  let loginResponse = await invalidLogin
  log(`STEP got login 400 status=${loginResponse.status()}`)
  assert.equal(loginResponse.status(), 400)
  assert.ok(!(await loginResponse.text()).includes('wrong-password'))
  await page.getByRole('alert').filter({ hasText: 'Invalid email or password' }).waitFor()
  assert.equal(await email.inputValue(), emailAddress)
  assert.equal(await password.inputValue(), '')
  assert.equal(await email.getAttribute('aria-invalid'), null)
  log('STEP fill valid-password & click Login')
  await password.fill('valid-password')
  await page.getByRole('button', { name: 'Login', exact: true }).click()
  log('STEP clicked Login, waiting for /account')
  await page.waitForURL((url) => url.pathname === '/account')
  log('STEP arrived /account after login')
  await page.getByRole('heading', { name: 'My Account', exact: true }).waitFor()
  assert.deepEqual(pageErrors, [])
}
