import { completeAuth, verifyCredentials } from 'remix/auth'
import { createController } from 'remix/router'
import { redirect } from 'remix/response/redirect'
import { Session } from 'remix/session'

import { users } from '../../data/schema.ts'
import { createDefaultWishlistLists } from '../../data/setup.ts'
import { getSafeReturnTo, normalizeUsername, passwordProvider } from '../../middleware/auth.ts'
import { routes } from '../../routes.ts'
import { mergeGuestCartIntoUser } from '../../utils/cart.ts'
import { hashPassword } from '../../utils/password-hash.ts'

function wantsJson(request: Request): boolean {
  return (request.headers.get('Accept') ?? '').includes('application/json')
}

export default createController(routes.auth, {
  actions: {
    async login(context) {
      let { db, request, get } = context
      let formData = get(FormData)
      let returnTo = getSafeReturnTo(formData?.get('returnTo')?.toString())
      let session = get(Session)
      let guestToken =
        typeof session.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null

      let user = await verifyCredentials(passwordProvider, context)
      if (!user) {
        if (wantsJson(request)) {
          return Response.json(
            { ok: false, error: 'Invalid username or password.' },
            { status: 400 },
          )
        }
        return redirect(returnTo)
      }

      await mergeGuestCartIntoUser(db, guestToken, user.id)
      let authSession = completeAuth(context)
      authSession.unset('cartToken')
      authSession.set('auth', { userId: user.id })

      if (wantsJson(request)) {
        return Response.json({ ok: true, username: user.username, redirectTo: returnTo })
      }
      return redirect(returnTo)
    },

    async signup(context) {
      let { db, request, get } = context
      let formData = get(FormData)
      let returnTo = getSafeReturnTo(formData?.get('returnTo')?.toString())
      let username = normalizeUsername(formData?.get('username')?.toString() ?? '')
      let password = formData?.get('password')?.toString() ?? ''

      if (username.length < 2 || username.length > 50 || !/^[a-z0-9._-]+$/.test(username)) {
        let error = 'Username must be 2–50 characters (letters, numbers, ., _, -).'
        return wantsJson(request)
          ? Response.json({ ok: false, error }, { status: 400 })
          : redirect(returnTo)
      }
      if (password.length < 8 || password.length > 100) {
        let error = 'Password must be 8–100 characters.'
        return wantsJson(request)
          ? Response.json({ ok: false, error }, { status: 400 })
          : redirect(returnTo)
      }

      let existing = await db.findOne(users, { where: { username } })
      if (existing) {
        let error = 'That username is already taken.'
        return wantsJson(request)
          ? Response.json({ ok: false, error }, { status: 409 })
          : redirect(returnTo)
      }

      let session = get(Session)
      let guestToken =
        typeof session.get('cartToken') === 'string' ? (session.get('cartToken') as string) : null

      let user = await db.create(
        users,
        {
          username,
          password_hash: await hashPassword(password),
          created_at: Date.now(),
        },
        { returnRow: true },
      )
      await createDefaultWishlistLists(user.id)
      await mergeGuestCartIntoUser(db, guestToken, user.id)

      let authSession = completeAuth(context)
      authSession.unset('cartToken')
      authSession.set('auth', { userId: user.id })

      if (wantsJson(request)) {
        return Response.json({ ok: true, username: user.username, redirectTo: returnTo })
      }
      return redirect(returnTo)
    },

    logout({ get }) {
      let session = get(Session)
      session.unset('auth')
      session.regenerateId(true)
      return redirect('/')
    },
  },
})
