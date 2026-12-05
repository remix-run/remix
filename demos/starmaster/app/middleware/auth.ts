import { createCredentialsAuthProvider } from 'remix/auth'
import { auth, createSessionAuthScheme } from 'remix/middleware/auth'

import { users } from '../data/schema.ts'
import type { User } from '../data/schema.ts'
import { verifyPassword } from '../utils/password-hash.ts'
import { databaseContext } from './database.ts'

interface StarMasterAuthSession {
  userId: number
}

export function loadAuth() {
  return auth({
    schemes: [
      createSessionAuthScheme<User, StarMasterAuthSession>({
        read(session) {
          let raw = session.get('auth')
          if (typeof raw !== 'object' || raw == null) return null
          let userId = Number((raw as { userId?: unknown }).userId)
          if (!Number.isInteger(userId) || userId <= 0) return null
          return { userId }
        },
        async verify(value, context) {
          let db = context.get(databaseContext)
          if (!db) throw new Error('Expected loadDatabase() middleware before loadAuth()')
          return (await db.find(users, value.userId)) ?? null
        },
        invalidate(session) {
          session.unset('auth')
        },
      }),
    ],
  })
}

export const passwordProvider = createCredentialsAuthProvider({
  parse(context) {
    let formData = context.get(FormData)
    if (!formData) throw new Error('Expected formData() middleware before password auth provider')
    return {
      username: normalizeUsername(formData.get('username')?.toString() ?? ''),
      password: formData.get('password')?.toString() ?? '',
    }
  },
  async verify({ username, password }, context) {
    let db = context.get(databaseContext)
    if (!db) throw new Error('Expected loadDatabase() middleware before password auth provider')
    if (!username || !password) return null

    let user = await db.findOne(users, { where: { username } })
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      return null
    }
    return user
  },
})

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase()
}

export function getSafeReturnTo(returnTo: string | null | undefined, fallback = '/'): string {
  if (!returnTo || !returnTo.startsWith('/') || returnTo.startsWith('//')) {
    return fallback
  }
  return returnTo
}
