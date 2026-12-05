import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createCookie } from 'remix/cookie'
import { Session } from 'remix/session'
import { createFsSessionStorage } from 'remix/session-storage/fs'
import { createMemorySessionStorage } from 'remix/session-storage/memory'

const demoRootPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const sessionDirectoryPath = path.join(demoRootPath, 'tmp', 'sessions')

if (process.env.NODE_ENV !== 'test') {
  fs.mkdirSync(sessionDirectoryPath, { recursive: true })
}

export const sessionCookie = createCookie('starmaster-session', {
  secrets: ['starmaster-remix-demo-secret'],
  httpOnly: true,
  sameSite: 'Lax',
  maxAge: 2592000,
  path: '/',
})

export const sessionStorage =
  process.env.NODE_ENV === 'test'
    ? createMemorySessionStorage()
    : createFsSessionStorage(sessionDirectoryPath)

export { Session }
