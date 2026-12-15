import { describe, it } from '@remix-run/test'

import {
  createAction,
  createController,
  createMiddleware,
  createRouter,
  type GetContextValue,
  type MiddlewareContext,
} from '@remix-run/fetch-router'
import { route } from '@remix-run/fetch-router/routes'

import { Auth, auth, type AuthState, type GoodAuth } from './auth.ts'
import { requireAuth } from './require-auth.ts'
import { createAPIAuthScheme } from './schemes/api-key.ts'
import { createBearerTokenAuthScheme } from './schemes/bearer.ts'
import { createSessionAuthScheme } from './schemes/session.ts'

type IsEqual<a, b> =
  (<t>() => t extends a ? 1 : 2) extends <t>() => t extends b ? 1 : 2 ? true : false

function expectTypeEquality<_check extends true>() {}

const personalAccessToken = createBearerTokenAuthScheme({
  name: 'pat',
  verify(_token): { kind: 'bearer'; id: string } | null {
    return { kind: 'bearer', id: 'user-1' }
  },
})

const partnerKey = createAPIAuthScheme({
  name: 'partner-key',
  verify(_key): { kind: 'api-key'; id: number } | null {
    return { kind: 'api-key', id: 123 }
  },
})

const sessionScheme = createSessionAuthScheme({
  read(session): { userId: string } | null {
    let value = session.get('auth')
    return value != null ? (value as { userId: string }) : null
  },
  verify(value) {
    expectTypeEquality<IsEqual<typeof value, { userId: string }>>()
    return { kind: 'session' as const, id: value.userId }
  },
})

type APIIdentity =
  | { kind: 'bearer'; id: string }
  | { kind: 'api-key'; id: number }
  | { kind: 'session'; id: string }

const typedAuth = auth({
  schemes: [personalAccessToken, partnerKey, sessionScheme],
})

const routes = route({
  public: '/public/:id',
  private: '/private/:id',
  admin: {
    dashboard: '/admin',
  },
})

const routerMiddleware = createMiddleware(typedAuth)
const protectedMiddleware = createMiddleware(requireAuth<APIIdentity>())

type AppContext = MiddlewareContext<typeof routerMiddleware>
type ProtectedAppContext = MiddlewareContext<typeof protectedMiddleware, AppContext>

const router = createRouter({ middleware: routerMiddleware })
const fallbackRouter = createRouter()

expectTypeEquality<IsEqual<typeof personalAccessToken.name, string>>()
expectTypeEquality<IsEqual<typeof partnerKey.name, string>>()
expectTypeEquality<IsEqual<typeof sessionScheme.name, string>>()
expectTypeEquality<IsEqual<GetContextValue<AppContext, typeof Auth>, AuthState<APIIdentity>>>()
expectTypeEquality<
  IsEqual<GetContextValue<ProtectedAppContext, typeof Auth>, GoodAuth<APIIdentity>>
>()

router.get(routes.public, (context) => {
  let currentAuth = context.get(Auth)
  let directAuth = context.auth

  expectTypeEquality<IsEqual<typeof context.params.id, string>>()
  expectTypeEquality<IsEqual<typeof currentAuth, AuthState<APIIdentity>>>()
  expectTypeEquality<IsEqual<typeof directAuth, AuthState<APIIdentity>>>()

  // @ts-expect-error - auth must be narrowed before reading identity
  void currentAuth.identity
  // @ts-expect-error - auth must be narrowed before reading identity
  void directAuth.identity

  if (currentAuth.ok) {
    expectTypeEquality<IsEqual<typeof currentAuth.identity, APIIdentity>>()
    expectTypeEquality<IsEqual<typeof currentAuth.method, string>>()
  }

  if (directAuth.ok) {
    expectTypeEquality<IsEqual<typeof directAuth.identity, APIIdentity>>()
    expectTypeEquality<IsEqual<typeof directAuth.method, string>>()
  }

  return new Response('Public')
})

const privateAction = createAction(routes.private, {
  middleware: protectedMiddleware,
  handler(context) {
    let currentAuth = context.get(Auth)
    let directAuth = context.auth

    expectTypeEquality<IsEqual<typeof context.params.id, string>>()
    expectTypeEquality<IsEqual<typeof currentAuth, GoodAuth<APIIdentity>>>()
    expectTypeEquality<IsEqual<typeof directAuth, GoodAuth<APIIdentity>>>()
    expectTypeEquality<IsEqual<typeof currentAuth.method, string>>()
    expectTypeEquality<IsEqual<typeof directAuth.method, string>>()

    return new Response('Private')
  },
})

const adminController = createController(routes.admin, {
  middleware: protectedMiddleware,
  actions: {
    dashboard(context) {
      let currentAuth = context.get(Auth)
      let directAuth = context.auth

      expectTypeEquality<IsEqual<typeof currentAuth, GoodAuth<APIIdentity>>>()
      expectTypeEquality<IsEqual<typeof directAuth, GoodAuth<APIIdentity>>>()
      expectTypeEquality<IsEqual<typeof currentAuth.method, string>>()
      expectTypeEquality<IsEqual<typeof directAuth.method, string>>()

      return new Response('Admin')
    },
  },
})

type SessionIdentity = { kind: 'session'; id: string }
const sessionAuthMiddleware = createMiddleware(requireAuth<SessionIdentity>())

const sessionAction = createAction('/session/:id', {
  middleware: sessionAuthMiddleware,
  handler(context) {
    let currentAuth = context.get(Auth)
    let directAuth = context.auth

    expectTypeEquality<IsEqual<typeof context.params.id, string>>()
    expectTypeEquality<IsEqual<typeof currentAuth, GoodAuth<SessionIdentity>>>()
    expectTypeEquality<IsEqual<typeof directAuth, GoodAuth<SessionIdentity>>>()
    expectTypeEquality<IsEqual<typeof currentAuth.method, string>>()
    expectTypeEquality<IsEqual<typeof directAuth.method, string>>()

    return new Response(directAuth.method)
  },
})

fallbackRouter.get('/session/:id', sessionAction)
router.get(routes.private, privateAction)
router.map(routes.admin, adminController)

if (false as boolean) {
  router.get(routes.private, (context) => {
    // @ts-expect-error - router-global auth() alone does not guarantee a good auth state
    let authState: GoodAuth<APIIdentity> = context.get(Auth)
    return new Response(authState.method)
  })
}

describe('auth middleware type inference', () => {
  it('propagates auth state into controller and action contracts', () => {})
})
