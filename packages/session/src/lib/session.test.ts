import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { createSession } from './session.ts'

describe('Session', () => {
  it('creates a new session', () => {
    let session = createSession()
    assert.equal(typeof session.id, 'string')
    assert.ok(session.id.length > 0)
    assert.equal(session.deleteId, undefined)
    assert.equal(session.destroyed, false)
    assert.equal(session.dirty, false)
    assert.equal(session.size, 0)
    assert.deepEqual(session.data, [{}, {}])
  })

  it('creates a new session with a custom ID', () => {
    let session = createSession('custom-id')
    assert.equal(session.id, 'custom-id')
  })

  it('creates a new session with initial data', () => {
    let session = createSession(undefined, [{ hello: 'world' }, {}])
    assert.equal(session.size, 1)
    assert.equal(session.has('hello'), true)
    assert.equal(session.get('hello'), 'world')
    assert.equal(session.dirty, false)
    assert.deepEqual(session.data, [{ hello: 'world' }, {}])
  })

  it('creates a new session with initial flash data', () => {
    let session = createSession(undefined, [{}, { hello: 'world' }])
    assert.equal(session.size, 1)
    assert.equal(session.has('hello'), true)
    assert.equal(session.get('hello'), 'world')
    assert.equal(session.dirty, true)
    assert.deepEqual(session.data, [{}, {}])
  })

  it('flashes values for the next request without exposing them on the current session', () => {
    let session = createSession()
    session.flash('notice', 'saved')
    assert.equal(session.dirty, true)
    assert.equal(session.has('notice'), false)
    assert.equal(session.get('notice'), undefined)
    assert.equal(session.size, 0)
    assert.deepEqual(session.data, [{}, { notice: 'saved' }])
  })

  it('sets and gets values', () => {
    let session = createSession()
    assert.equal(session.has('hello'), false)
    assert.equal(session.get('hello'), undefined)
    assert.equal(session.size, 0)
    assert.equal(session.dirty, false)

    session.set('hello', 'world')
    assert.equal(session.has('hello'), true)
    assert.equal(session.get('hello'), 'world')
    assert.equal(session.size, 1)
    assert.equal(session.dirty, true)
    assert.deepEqual(session.data, [{ hello: 'world' }, {}])

    session.unset('hello')
    assert.equal(session.has('hello'), false)
    assert.equal(session.get('hello'), undefined)
    assert.equal(session.size, 0)
    assert.equal(session.dirty, true)
    assert.deepEqual(session.data, [{}, {}])
  })

  it('sets and gets values with complex types', () => {
    let session = createSession(undefined, [{ user: { id: 123, name: 'alice' } }, {}])

    assert.deepEqual(session.get('user'), { id: 123, name: 'alice' })

    session.set('user', { id: 456, name: 'bob' })
    assert.deepEqual(session.get('user'), { id: 456, name: 'bob' })

    // @ts-expect-error - should not allow different type for user
    session.set('user', { id: 456, name: 'bob', roles: ['admin'] })
  })

  it('unsets values when set to null', () => {
    let session = createSession()
    session.set('hello', 'world')
    assert.equal(session.has('hello'), true)
    assert.equal(session.get('hello'), 'world')
    assert.equal(session.size, 1)
    assert.equal(session.dirty, true)

    session.set('hello', null)
    assert.equal(session.has('hello'), false)
    assert.equal(session.get('hello'), undefined)
    assert.equal(session.size, 0)
    assert.equal(session.dirty, true)
  })

  it('unsets values when set to undefined', () => {
    let session = createSession()
    session.set('hello', 'world')
    assert.equal(session.has('hello'), true)
    assert.equal(session.get('hello'), 'world')
    assert.equal(session.size, 1)
    assert.equal(session.dirty, true)

    session.set('hello', undefined)
    assert.equal(session.has('hello'), false)
    assert.equal(session.get('hello'), undefined)
    assert.equal(session.size, 0)
    assert.equal(session.dirty, true)
  })

  it('regenerates the session ID while preserving session data', () => {
    let session = createSession<{ userId: string }, { notice?: string }>(undefined, [
      { userId: '123' },
      {},
    ])
    let originalId = session.id
    assert.equal(session.dirty, false)

    session.flash('notice', 'welcome')
    session.regenerateId()
    assert.notEqual(session.id, originalId)
    assert.equal(session.deleteId, undefined)
    assert.equal(session.dirty, true)
    assert.equal(session.get('userId'), '123')
    assert.deepEqual(session.data, [{ userId: '123' }, { notice: 'welcome' }])
  })

  it('deletes the old session ID', () => {
    let session = createSession()
    let originalId = session.id
    assert.equal(session.dirty, false)

    session.regenerateId(true)
    assert.notEqual(session.id, originalId)
    assert.equal(session.deleteId, originalId)
    assert.equal(session.dirty, true)
  })

  it('marks the original session ID for deletion when destroyed after regenerateId(false)', () => {
    let session = createSession('original-id')
    session.regenerateId(false)
    assert.equal(session.deleteId, undefined)

    session.destroy()
    assert.equal(session.destroyed, true)
    assert.equal(session.deleteId, 'original-id')
  })

  it('keeps the original session ID marked for deletion when destroyed after regenerateId(true) or repeated regeneration', () => {
    let session1 = createSession('orig-1')
    session1.regenerateId(true)
    session1.destroy()
    assert.equal(session1.destroyed, true)
    assert.equal(session1.deleteId, 'orig-1')

    let session2 = createSession('orig-2')
    session2.regenerateId(false)
    session2.regenerateId(false)
    assert.equal(session2.deleteId, undefined)
    session2.destroy()
    assert.equal(session2.destroyed, true)
    assert.equal(session2.deleteId, 'orig-2')
  })

  it('destroys the session', () => {
    let session = createSession()
    assert.equal(session.destroyed, false)
    session.destroy()
    assert.equal(session.destroyed, true)
    assert.equal(session.deleteId, undefined)
  })

  it('deletes the original session when the session id is regenerated more than once', () => {
    let session = createSession()
    let originalId = session.id

    session.regenerateId(true)
    let firstRegeneratedId = session.id
    assert.notEqual(firstRegeneratedId, originalId)
    assert.equal(session.deleteId, originalId)

    session.regenerateId(true)
    assert.notEqual(session.id, originalId)
    assert.notEqual(session.id, firstRegeneratedId)
    assert.equal(session.deleteId, originalId)
  })

  describe('a destroyed session', () => {
    it('flash() throws an error', () => {
      let session = createSession()
      session.destroy()
      assert.throws(() => session.flash('hello', 'world'), new Error('Session has been destroyed'))
    })

    it('regenerateId() throws an error', () => {
      let session = createSession()
      session.destroy()
      assert.throws(() => session.regenerateId(), new Error('Session has been destroyed'))
    })

    it('set() throws an error', () => {
      let session = createSession()
      session.destroy()
      assert.throws(() => session.set('hello', 'world'), new Error('Session has been destroyed'))
    })

    it('unset() throws an error', () => {
      let session = createSession()
      session.destroy()
      assert.throws(() => session.unset('hello'), new Error('Session has been destroyed'))
    })

    it('get() returns undefined', () => {
      let session = createSession(undefined, [{ hello: 'world' }, { notice: 'saved' }])
      assert.equal(session.get('hello'), 'world')
      assert.equal(session.get('notice'), 'saved')
      session.destroy()
      assert.equal(session.get('hello'), undefined)
      assert.equal(session.get('notice'), undefined)
    })

    it('has() returns false', () => {
      let session = createSession(undefined, [{ hello: 'world' }, { notice: 'saved' }])
      assert.equal(session.has('hello'), true)
      assert.equal(session.has('notice'), true)
      session.destroy()
      assert.equal(session.has('hello'), false)
      assert.equal(session.has('notice'), false)
    })

    it('size returns 0', () => {
      let session = createSession(undefined, [{ hello: 'world' }, { notice: 'saved' }])
      assert.equal(session.size, 2)
      session.destroy()
      assert.equal(session.size, 0)
    })

    it('data returns empty value and flash objects', () => {
      let session = createSession()
      session.set('hello', 'world')
      session.flash('notice', 'saved')
      assert.deepEqual(session.data, [{ hello: 'world' }, { notice: 'saved' }])
      session.destroy()
      assert.deepEqual(session.data, [{}, {}])
    })
  })
})
