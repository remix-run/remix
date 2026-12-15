import * as assert from 'remix/assert'
import { describe, it } from 'remix/test'

import { parseAuthSession } from './auth-session.ts'

describe('auth session model', () => {
  it('parses valid auth sessions and rejects invalid values', () => {
    assert.deepEqual(parseAuthSession({ userId: 2, loginMethod: 'credentials' }), {
      userId: 2,
      loginMethod: 'credentials',
    })
    assert.deepEqual(parseAuthSession({ userId: 2, loginMethod: 'google', authAccountId: 7 }), {
      userId: 2,
      loginMethod: 'google',
      authAccountId: 7,
    })
    assert.equal(parseAuthSession({ userId: 'bad', loginMethod: 'credentials' }), null)
    assert.equal(parseAuthSession({ userId: 1.5, loginMethod: 'credentials' }), null)
    assert.equal(parseAuthSession({ userId: 2, loginMethod: 'unknown' }), null)
    assert.equal(parseAuthSession(null), null)
  })
})
