import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { getFixturePath } from '../../test/fixtures.ts'
import {
  buildOwnedSubtrees,
  buildRouteDirectories,
  inspectControllerOwnership,
  type OwnershipRouteNode,
} from './controller-ownership.ts'

describe('controller ownership', () => {
  it('does not plan a root owner when the root route map has no direct leaf routes', () => {
    let subtrees = buildOwnedSubtrees([
      groupNode('main', [routeNode('main.index', 'index')]),
      groupNode('auth', [routeNode('auth.login', 'login')]),
    ])

    assert.deepEqual(
      subtrees.map((subtree) => subtree.routeName),
      ['main', 'auth'],
    )
  })

  it('plans nested directories without planning controllers for route maps with no direct leaves', () => {
    let tree = [
      groupNode('auth', [
        groupNode('auth.forgotPassword', [
          routeNode('auth.forgotPassword.index', 'index'),
          routeNode('auth.forgotPassword.action', 'action', 'POST'),
        ]),
        groupNode('auth.resetPassword', [routeNode('auth.resetPassword.index', 'index')]),
      ]),
    ]
    let subtrees = buildOwnedSubtrees(tree)
    let directories = buildRouteDirectories(tree)

    assert.deepEqual(
      subtrees.map((subtree) => subtree.routeName),
      ['auth.forgotPassword', 'auth.resetPassword'],
    )
    assert.deepEqual(
      directories.map((directory) => directory.directoryPath),
      ['app/actions/auth', 'app/actions/auth/forgot-password', 'app/actions/auth/reset-password'],
    )
  })

  it('uses the first supported controller file without inspecting unrelated files', async () => {
    let tree = [
      routeNode('home', 'home'),
      groupNode('contact', [routeNode('contact.index', 'index')]),
    ]
    let ownership = await inspectControllerOwnership(getFixturePath('doctor-duplicate-owner'), tree)
    let root = ownership.subtrees.find((subtree) => subtree.routeName === '<root>')
    let contact = ownership.subtrees.find((subtree) => subtree.routeName === 'contact')

    assert.ok(root)
    assert.ok(contact)
    assert.equal(root.actualEntryPath, 'app/actions/controller.ts')
    assert.equal(contact.actualEntryPath, 'app/actions/contact/controller.ts')
  })

  it('checks expected nested directories and controller files', async () => {
    let tree = [
      routeNode('home', 'home'),
      groupNode('auth', [
        groupNode('auth.login', [routeNode('auth.login.index', 'index')]),
        routeNode('auth.logout', 'logout', 'POST'),
      ]),
      groupNode('admin', [groupNode('admin.users', [routeNode('admin.users.index', 'index')])]),
    ]
    let ownership = await inspectControllerOwnership(getFixturePath('routes-tree'), tree)
    let admin = ownership.routeDirectories.find((directory) => directory.routeName === 'admin')
    let auth = ownership.subtrees.find((subtree) => subtree.routeName === 'auth')
    let authLogin = ownership.subtrees.find((subtree) => subtree.routeName === 'auth.login')

    assert.ok(admin)
    assert.ok(auth)
    assert.ok(authLogin)
    assert.equal(admin.directoryPath, 'app/actions/admin')
    assert.equal(admin.exists, true)
    assert.equal(auth.actualEntryPath, 'app/actions/auth/controller.tsx')
    assert.equal(authLogin.actualEntryPath, 'app/actions/auth/login/controller.tsx')
  })

  it('reports expected directories and controllers as absent without scanning their contents', async () => {
    let tree = [
      routeNode('home', 'home'),
      groupNode('contact', [routeNode('contact.index', 'index')]),
    ]
    let ownership = await inspectControllerOwnership(getFixturePath('doctor-missing'), tree)
    let contactDirectory = ownership.routeDirectories.find(
      (directory) => directory.routeName === 'contact',
    )
    let root = ownership.subtrees.find((subtree) => subtree.routeName === '<root>')
    let contact = ownership.subtrees.find((subtree) => subtree.routeName === 'contact')

    assert.ok(contactDirectory)
    assert.ok(root)
    assert.ok(contact)
    assert.equal(contactDirectory.exists, false)
    assert.equal(root.actualEntryPath, null)
    assert.equal(contact.actualEntryPath, null)
  })

  it('normalizes camelCase route keys to kebab-case disk segments', async () => {
    let tree = [
      routeNode('userSettings', 'userSettings'),
      groupNode('auth', [
        groupNode('auth.forgotPassword', [routeNode('auth.forgotPassword.index', 'index')]),
        groupNode('auth.resetPassword', [routeNode('auth.resetPassword.index', 'index')]),
      ]),
    ]
    let ownership = await inspectControllerOwnership(getFixturePath('doctor-camel-case-keys'), tree)
    let forgotPassword = ownership.subtrees.find(
      (subtree) => subtree.routeName === 'auth.forgotPassword',
    )
    let resetPassword = ownership.subtrees.find(
      (subtree) => subtree.routeName === 'auth.resetPassword',
    )

    assert.ok(forgotPassword)
    assert.ok(resetPassword)
    assert.equal(forgotPassword.entryDisplayPath, 'app/actions/auth/forgot-password/controller.tsx')
    assert.equal(forgotPassword.actualEntryPath, 'app/actions/auth/forgot-password/controller.tsx')
    assert.equal(resetPassword.entryDisplayPath, 'app/actions/auth/reset-password/controller.tsx')
    assert.equal(resetPassword.actualEntryPath, 'app/actions/auth/reset-password/controller.tsx')
  })

  it('ignores unrelated directories and files under app/actions', async () => {
    let tree = [
      routeNode('home', 'home'),
      routeNode('about', 'about'),
      groupNode('contact', [routeNode('contact.index', 'index')]),
    ]
    let ownership = await inspectControllerOwnership(getFixturePath('doctor-clean'), tree)
    let contact = ownership.routeDirectories.find((directory) => directory.routeName === 'contact')

    assert.ok(contact)
    assert.equal(contact.exists, true)
    assert.equal(ownership.routeDirectories.length, 1)
    assert.equal(ownership.subtrees.length, 2)
  })
})

function routeNode(name: string, key: string, method = 'GET'): OwnershipRouteNode {
  return { children: [], key, kind: 'route', method, name }
}

function groupNode(name: string, children: OwnershipRouteNode[]): OwnershipRouteNode {
  let key = name.split('.').at(-1) ?? name
  return { children, key, kind: 'group', name }
}
