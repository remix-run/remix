import { getContext } from 'remix/middleware/async-context'
import type { AuthState } from 'remix/middleware/auth'
import { Cookie } from 'remix/headers'
import type { Session } from 'remix/session'

import type { User } from '../data/schema.ts'
import { getCart, type Cart } from './cart.ts'

export function getCurrentUser(auth: AuthState<User> = getContext().auth): User {
  if (!auth.ok) {
    throw new Error(
      'Expected an authenticated user. Make sure requireAuth() runs before this code.',
    )
  }

  return auth.identity
}

export function getCurrentUserSafely(auth: AuthState<User> = getContext().auth): User | null {
  return auth.ok ? auth.identity : null
}

export function getCurrentCart(session: Session = getContext().session): Cart {
  return getCart(session.get('cart'))
}

export type Theme = 'light' | 'dark'

export function getTheme(request: Request = getContext().request): Theme {
  return new Cookie(request.headers.get('Cookie') ?? '').get('theme') === 'dark' ? 'dark' : 'light'
}
