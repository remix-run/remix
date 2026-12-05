import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import type { DatabaseCapabilities, DatabaseDriver } from './driver.ts'
import { column } from './column.ts'
import { Database } from './database.ts'
import { DataTableDatabaseError, DataTableQueryError, DataTableValidationError } from './errors.ts'
import { getTableName, table, hasMany, timestamps } from './table.ts'
import { and, eq, inList, isPredicate, notInList, or } from './operators.ts'
import { createRecordingDriver, TestDatabase } from '../../test/recording-driver.ts'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
    status: column.text(),
    ...timestamps(),
  },
  timestamps: true,
  validate({ value }) {
    if ('id' in value && typeof value.id !== 'number') {
      return { issues: [{ message: 'Expected number', path: ['id'] }] }
    }

    if ('email' in value && typeof value.email !== 'string') {
      return { issues: [{ message: 'Expected string', path: ['email'] }] }
    }

    if ('status' in value && typeof value.status !== 'string') {
      return { issues: [{ message: 'Expected string', path: ['status'] }] }
    }

    return { value }
  },
})

const projects = table({
  name: 'projects',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
    name: column.text(),
    archived: column.boolean(),
  },
})

const tasks = table({
  name: 'tasks',
  columns: {
    id: column.integer(),
    project_id: column.integer(),
    title: column.text(),
    state: column.text(),
  },
})

const invoices = table({
  name: 'invoices',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
    total: column.integer(),
  },
})

const accountProjects = hasMany(accounts, projects)
const accountInvoices = hasMany(accounts, invoices)

describe('queries', () => {
  it('exposes database metadata and schema introspection directly', async () => {
    let recording = createRecordingDriver({ dialect: 'test' })
    let db = new TestDatabase(recording.driver)

    assert.equal(db.dialect, 'test')
    assert.equal(db.capabilities.returning, true)
    assert.equal(await db.hasTable({ name: 'accounts' }), true)
    assert.equal(await db.hasColumn({ name: 'accounts' }, 'email'), true)
    assert.equal('driver' in db, false)
  })

  it('supports database construction options', async () => {
    let firstDriver = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      },
    })
    let secondDriver = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 2, email: 'brad@studio.test', status: 'inactive' }] }
      },
    })
    let direct = new TestDatabase(firstDriver.driver, {
      now() {
        return '2026-01-01T00:00:00.000Z'
      },
    })
    let wrapped = new TestDatabase(secondDriver.driver, {
      now() {
        return '2026-01-01T00:00:00.000Z'
      },
    })

    let directRows = await direct.query(accounts).all()
    let wrappedRows = await wrapped.query(accounts).all()

    assert.equal(direct instanceof Database, true)
    assert.equal(wrapped instanceof Database, true)
    assert.equal(direct.now(), '2026-01-01T00:00:00.000Z')
    assert.equal(wrapped.now(), '2026-01-01T00:00:00.000Z')
    assert.deepEqual(
      firstDriver.requests.map((request) => request.operation.kind),
      ['select'],
    )
    assert.deepEqual(
      secondDriver.requests.map((request) => request.operation.kind),
      ['select'],
    )
    assert.equal(directRows.length, 1)
    assert.equal(wrappedRows.length, 1)
  })

  it('returns null from database-level find helper for nullish primary keys', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)
    let nullResult = await db.find(accounts, null as never)
    let undefinedResult = await db.find(accounts, undefined as never)

    assert.equal(nullResult, null)
    assert.equal(undefinedResult, null)
  })

  it('throws from database-level update helper when row is missing', async () => {
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'update') {
          return { affectedRows: 0 }
        }

        return { rows: [] }
      },
    })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.update(accounts, 999, { status: 'active' })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'update() failed to find row for table "accounts"'
        )
      },
    )
  })

  it('does not pre-read when update helper uses RETURNING', async () => {
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'update') {
          return {
            rows: [
              {
                id: 1,
                email: 'amy@studio.test',
                status: 'inactive',
              },
            ],
            affectedRows: 1,
          }
        }

        throw new Error('unexpected operation kind: ' + request.operation.kind)
      },
    })

    let db = createTestDatabase(recording.driver)
    let updated = await db.update(accounts, 1, { status: 'inactive' })

    assert.equal(updated.id, 1)
    assert.deepEqual(
      recording.requests.map((request) => request.operation.kind),
      ['update'],
    )
  })

  it('does not throw on no-op updates for non-RETURNING drivers when row still exists', async () => {
    let recording = createRecordingDriver({
      capabilities: { returning: false },
      async execute(request) {
        if (request.operation.kind === 'update') {
          return {
            affectedRows: 0,
          }
        }

        if (request.operation.kind === 'select') {
          return {
            rows: [
              {
                id: 1,
                email: 'amy@studio.test',
                status: 'active',
              },
            ],
          }
        }

        throw new Error('unexpected operation kind: ' + request.operation.kind)
      },
    })

    let db = createTestDatabase(recording.driver)
    let updated = await db.update(accounts, 1, { status: 'active' })

    assert.equal(updated.id, 1)
    assert.equal(updated.status, 'active')
    assert.deepEqual(
      recording.requests.map((request) => request.operation.kind),
      ['update', 'select'],
    )
  })

  it('throws for createMany() batches with only empty rows', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.createMany(tasks, [{}, {}])
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'insertMany() requires at least one explicit value across the batch'
        )
      },
    )
  })

  it('throws for insertMany() batches with only empty rows', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.query(tasks).insertMany([{}])
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'insertMany() requires at least one explicit value across the batch'
        )
      },
    )
  })

  it('supports insertMany() batches that include at least one explicit value', async () => {
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'insertMany') {
          return {
            affectedRows: request.operation.values.length,
          }
        }

        return {}
      },
    })

    let db = createTestDatabase(recording.driver)
    let result = await db.query(tasks).insertMany([{}, { title: 'hello world' }])

    assert.equal(result.affectedRows, 2)
    assert.equal(recording.requests.length, 1)
    assert.equal(recording.requests[0].operation.kind, 'insertMany')
  })

  it('rejects updateMany() when an empty where object is structurally unconditional', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.updateMany(accounts, { status: 'inactive' }, { where: {} })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'update() does not allow a structurally unconditional where clause'
        )
      },
    )
    assert.equal(recording.requests.length, 0)
  })

  it('rejects deleteMany() when an empty where object is structurally unconditional', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.deleteMany(accounts, { where: {} })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'delete() does not allow a structurally unconditional where clause'
        )
      },
    )
    assert.equal(recording.requests.length, 0)
  })

  it('rejects update() when a nested empty notIn predicate is structurally unconditional', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .where(or(eq('id', 1), notInList('id', [])))
          .update({ status: 'inactive' })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'update() does not allow a structurally unconditional where clause'
        )
      },
    )
    assert.equal(recording.requests.length, 0)
  })

  it('rejects delete() when a nested empty notIn predicate is structurally unconditional', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .where(and(notInList('id', [])))
          .delete()
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'delete() does not allow a structurally unconditional where clause'
        )
      },
    )
    assert.equal(recording.requests.length, 0)
  })

  it('allows structurally unconditional predicates in read queries', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await db.query(accounts).where({}).all()
    await db.query(accounts).where(notInList('id', [])).all()

    assert.equal(recording.requests.length, 2)
    assert.equal(recording.requests[0].operation.kind, 'select')
    assert.equal(recording.requests[1].operation.kind, 'select')
  })

  it('allows writes with a restrictive and structurally unconditional predicate', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await db
      .query(accounts)
      .where(and(eq('id', 1), notInList('id', [])))
      .delete()

    assert.equal(recording.requests.length, 1)
    assert.equal(recording.requests[0].operation.kind, 'delete')
  })

  it('rejects spoofed predicates and non-plain-object where/join inputs', async () => {
    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, email: 'a@studio.test', status: 'active' }] }
      },
    })
    let db = createTestDatabase(recording.driver)
    let spoofedLogical: Record<string, unknown> = JSON.parse(
      '{"type":"logical","operator":"and","predicates":[]}',
    )
    let copiedJoin = { ...eq(accounts.id, projects.account_id) }

    assert.throws(
      () =>
        db
          .query(accounts)
          .groupBy('status')
          .having(spoofedLogical as never),
      (error: unknown) =>
        error instanceof DataTableQueryError && error.message === 'Unknown predicate column "type"',
    )

    for (let invalidWhere of [null, false, 0, '', []]) {
      await assert.rejects(
        () => db.findMany(accounts, { where: invalidWhere as never }),
        (error: unknown) =>
          error instanceof DataTableQueryError &&
          error.message === 'Where input must be a predicate or plain object',
      )
      await assert.rejects(
        () => db.count(accounts, { where: invalidWhere as never }),
        (error: unknown) =>
          error instanceof DataTableQueryError &&
          error.message === 'Where input must be a predicate or plain object',
      )
    }

    for (let method of ['join', 'leftJoin', 'rightJoin'] as const) {
      assert.throws(
        () => db.query(accounts)[method](projects, copiedJoin as never),
        (error: unknown) =>
          error instanceof DataTableQueryError &&
          error.message === 'Join condition must be a predicate',
      )
    }

    assert.equal(recording.requests.length, 0)

    let accountProjects = hasMany(accounts, projects)
    await assert.rejects(
      () =>
        db.findMany(accounts, {
          with: { projects: accountProjects.where(spoofedLogical as never) },
        }),
      (error: unknown) =>
        error instanceof DataTableQueryError && error.message === 'Unknown predicate column "type"',
    )
    assert.equal(recording.requests.length, 1)
  })

  it('preserves predicate branding through JSON encoding and scoped writes', async () => {
    let settings = table({
      name: 'settings',
      columns: { id: column.integer(), data: column.json() },
    })
    let recording = createRecordingDriver({
      async execute(request) {
        return request.operation.kind === 'select' ? { rows: [{ id: 1 }] } : { affectedRows: 1 }
      },
    })
    let db = createTestDatabase(recording.driver)

    await db.findMany(settings, { where: and(eq('id', 1), eq('data', { theme: 'dark' })) })
    let selectOp = recording.requests[0].operation
    assert.equal(selectOp.kind, 'select')
    assert.equal(isPredicate(selectOp.where[0]), true)
    assert.equal(
      selectOp.where[0].type === 'logical' &&
        selectOp.where[0].predicates.every((child) => isPredicate(child)),
      true,
    )

    let filter = and(or(eq('status', 'active'), eq('status', 'pending')), eq('id', 1))
    let updated = await db
      .query(accounts)
      .where(filter)
      .orderBy('id', 'asc')
      .limit(1)
      .update({ status: 'inactive' })
    assert.equal(updated.affectedRows, 1)
    assert.equal(recording.requests[1].operation.kind, 'select')
    assert.deepEqual(recording.requests[1].operation.where, [filter])
    assert.equal(recording.requests[2].operation.kind, 'update')
    assert.deepEqual(recording.requests[2].operation.where, [inList('id', [1])])
  })

  it('throws for createMany({ returnRows: true }) when driver has no RETURNING support', async () => {
    let recording = createRecordingDriver({ capabilities: { returning: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.createMany(accounts, [{ id: 1, email: 'a@studio.test', status: 'active' }], {
          returnRows: true,
        })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message === 'createMany({ returnRows: true }) is not supported by this database'
        )
      },
    )
  })
})

describe('writes and validation', () => {
  it('serializes every json column value before sending writes to the driver', async () => {
    let written: unknown[] = []
    let settings = table({
      name: 'settings',
      columns: {
        id: column.integer(),
        name: column.text(),
        data: column.json(),
      },
      afterWrite({ values }) {
        written.push(...values.map((value) => value.data))
      },
    })
    let recording = createRecordingDriver({
      async execute() {
        return { affectedRows: 1 }
      },
    })
    let db = new TestDatabase(recording.driver)

    await db.query(settings).insert({ id: 1, name: 'theme', data: { theme: 'dark' } })
    await db.query(settings).insertMany([
      { id: 2, data: ['red', 'blue'] },
      { id: 3, data: null },
      { id: 5, data: false },
      { id: 6, data: 42 },
    ])
    await db.query(settings).where({ id: 1 }).update({ data: 'light' })
    await db.query(settings).upsert({ id: 4, data: { a: 1 } }, { update: { data: { b: 2 } } })

    let operations = recording.requests.map((request) => request.operation)
    assert.deepEqual(operations[0], {
      ...operations[0],
      values: { id: 1, name: 'theme', data: '{"theme":"dark"}' },
    })
    assert.deepEqual(operations[1], {
      ...operations[1],
      values: [
        { id: 2, data: '["red","blue"]' },
        { id: 3, data: null },
        { id: 5, data: 'false' },
        { id: 6, data: '42' },
      ],
    })
    assert.deepEqual(operations[2], { ...operations[2], changes: { data: '"light"' } })
    assert.deepEqual(operations[3], {
      ...operations[3],
      values: { id: 4, data: '{"a":1}' },
      update: { data: '{"b":2}' },
    })
    assert.deepEqual(written, [
      { theme: 'dark' },
      ['red', 'blue'],
      null,
      false,
      42,
      'light',
      { a: 1 },
      { b: 2 },
    ])
  })

  it('serializes json values compared in where clauses', async () => {
    let settings = table({
      name: 'settings',
      columns: { id: column.integer(), name: column.text(), data: column.json() },
    })
    let recording = createRecordingDriver({
      async execute() {
        return { rows: [] }
      },
    })
    let db = new TestDatabase(recording.driver)

    await db
      .query(settings)
      .where(
        or(
          eq('data', { theme: 'dark' }),
          eq('settings.data', 'light'),
          inList('data', [1, [2]]),
          eq('name', 'theme'),
        ),
      )
      .all()

    let operation = recording.requests[0].operation
    assert.equal(operation.kind, 'select')
    if (operation.kind === 'select') {
      assert.deepEqual(operation.where, [
        or(
          eq('data', '{"theme":"dark"}'),
          eq('settings.data', '"light"'),
          inList('data', ['1', '[2]']),
          eq('name', 'theme'),
        ),
      ])
    }
  })

  it('decodes table rows with the driver decodeValue hook', async () => {
    let flags = table({
      name: 'flags',
      columns: { id: column.integer(), enabled: column.boolean(), note: column.text() },
    })
    let decoded: Array<{ value: unknown; type: string }> = []
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'count') return { rows: [{ count: 1 }] }
        if (request.operation.kind === 'raw') return { rows: [{ enabled: 1 }] }
        return { rows: [{ id: 1, enabled: 1, note: null, on: 0 }] }
      },
    })
    recording.driver.decodeValue = (value, column) => {
      decoded.push({ value, type: column.type })
      return column.type === 'boolean' ? value === 1 : value
    }
    let db = new TestDatabase(recording.driver)

    let rows = await db.query(flags).all()
    let selected = await db.query(flags).select({ on: flags.enabled }).all()
    await db.query(flags).count()
    let raw = await db.exec('select 1 as enabled')

    assert.deepEqual(rows, [{ id: 1, enabled: true, note: null, on: 0 }])
    assert.deepEqual(selected, [{ id: 1, enabled: true, note: null, on: false }])
    assert.deepEqual(raw.rows, [{ enabled: 1 }])
    assert.deepEqual(decoded, [
      { value: 1, type: 'integer' },
      { value: 1, type: 'boolean' },
      { value: 1, type: 'integer' },
      { value: 1, type: 'boolean' },
      { value: 0, type: 'boolean' },
    ])
  })

  it('leaves joined columns whose tables disagree on type undecoded', async () => {
    let documents = table({
      name: 'documents',
      columns: { id: column.integer(), meta: column.json() },
    })
    let notes = table({
      name: 'notes',
      columns: { id: column.integer(), document_id: column.integer(), meta: column.text() },
    })
    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, document_id: 1, meta: '42' }] }
      },
    })
    recording.driver.decodeValue = (value, column) =>
      column.type === 'json' && typeof value === 'string' ? JSON.parse(value) : value
    let db = new TestDatabase(recording.driver)

    let rows = await db.query(documents).join(notes, eq(documents.id, notes.document_id)).all()

    assert.deepEqual(rows, [{ id: 1, document_id: 1, meta: '42' }])
  })

  it('validates values and applies timestamps', async () => {
    let createdAt = '2026-01-15T10:00:00.000Z'
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'insert') {
          return {
            rows: [request.operation.values],
            affectedRows: 1,
          }
        }

        return {}
      },
    })
    let db = new TestDatabase(recording.driver, {
      now() {
        return createdAt
      },
    })

    let insertResult = await db.query(accounts).insert(
      {
        id: 10,
        email: 'ops@studio.test',
        status: 'active',
      },
      { returning: ['id', 'email'] },
    )

    if ('row' in insertResult) {
      assert.equal(insertResult.row?.id, 10)
      assert.equal(insertResult.row?.email, 'ops@studio.test')
    } else {
      assert.fail('Expected row in insert result')
    }

    assert.equal(recording.requests[0].operation.kind, 'insert')
    if (recording.requests[0].operation.kind === 'insert') {
      assert.deepEqual(recording.requests[0].operation.values.created_at, createdAt)
      assert.deepEqual(recording.requests[0].operation.values.updated_at, createdAt)
    }

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .insert({ id: 11, email: 'billing@studio.test', status: 300 as never })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableValidationError &&
          error.metadata?.operation === 'create' &&
          error.metadata?.source === 'validate'
        )
      },
    )
  })

  it('passes create/update operation context to table validators', async () => {
    let operations: Array<'create' | 'update'> = []
    let validatedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
        ...timestamps(),
      },
      timestamps: true,
      validate({ operation, value }) {
        operations.push(operation)
        return { value }
      },
    })

    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'select' || request.operation.kind === 'update') {
          return { rows: [{ id: 1, email: 'a@studio.test', status: 'inactive' }], affectedRows: 1 }
        }

        return { affectedRows: 1 }
      },
    })
    let db = createTestDatabase(recording.driver)

    await db.create(validatedAccounts, { id: 2, email: 'b@studio.test', status: 'active' })
    await db.createMany(validatedAccounts, [{ id: 3, email: 'c@studio.test', status: 'active' }])
    await db.update(validatedAccounts, 1, { status: 'inactive' })
    await db.updateMany(
      validatedAccounts,
      { status: 'active' },
      {
        where: { id: 2 },
      },
    )

    assert.deepEqual(operations, ['create', 'create', 'update', 'update'])
  })

  it('uses create operation for both upsert payloads', async () => {
    let operations: Array<'create' | 'update'> = []
    let validatedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      validate({ operation, value }) {
        operations.push(operation)
        return { value }
      },
    })

    let recording = createRecordingDriver({
      capabilities: { returning: false },
      async execute() {
        return { affectedRows: 1 }
      },
    })

    let db = new TestDatabase(recording.driver)
    await db
      .query(validatedAccounts)
      .upsert(
        { id: 1, email: 'a@studio.test', status: 'inactive' },
        { conflictTarget: ['id'], update: { status: 'active' } },
      )

    assert.deepEqual(operations, ['create', 'create'])
  })

  it('rejects unknown columns before and after table validation', async () => {
    let strictAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
        created_at: column.text(),
        updated_at: column.text(),
      },
      validate({ value }) {
        return {
          value: {
            ...value,
            ghost: true,
          },
        }
      },
    })
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.create(strictAccounts, { id: 1, email: 'a@studio.test', status: 'active' })
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Unknown column "ghost" for table "accounts"',
    )

    await assert.rejects(
      async () => {
        await db.create(strictAccounts, {
          id: 1,
          email: 'a@studio.test',
          status: 'active',
          unknown: true,
        } as never)
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Unknown column "unknown" for table "accounts"',
    )
  })

  it('runs beforeWrite -> validate -> touch -> afterWrite for create', async () => {
    let callbackOrder: string[] = []
    let validateSawTouchedColumn = false
    let writeTrackedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
        ...timestamps(),
      },
      timestamps: true,
      beforeWrite({ value }) {
        callbackOrder.push('beforeWrite')
        return {
          value: {
            ...value,
            status: String(value.status).toUpperCase(),
          },
        }
      },
      validate({ value }) {
        callbackOrder.push('validate')
        validateSawTouchedColumn = Object.prototype.hasOwnProperty.call(value, 'created_at')
        return { value }
      },
      afterWrite({ values }) {
        callbackOrder.push('afterWrite')
        let payload = values[0] as Record<string, unknown>
        assert.equal(payload.status, 'ACTIVE')
        assert.equal(payload.created_at, '2026-01-01T00:00:00.000Z')
      },
    })

    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'insert') {
          return { rows: [request.operation.values], affectedRows: 1 }
        }

        return {}
      },
    })
    let db = createTestDatabase(recording.driver)

    await db.create(writeTrackedAccounts, {
      id: 1,
      email: 'ops@studio.test',
      status: 'active',
    })

    assert.equal(validateSawTouchedColumn, false)
    assert.deepEqual(callbackOrder, ['beforeWrite', 'validate', 'afterWrite'])
  })

  it('passes scoped delete context to callbacks', async () => {
    let beforeDeleteCalls: Array<{
      tableName: string
      whereLength: number
      orderByColumn?: string
      orderByDirection?: string
      limit?: number
    }> = []
    let deleteTrackedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      beforeDelete(context) {
        beforeDeleteCalls.push({
          tableName: context.tableName,
          whereLength: context.where.length,
          orderByColumn: context.orderBy[0]?.column,
          orderByDirection: context.orderBy[0]?.direction,
          limit: context.limit,
        })
      },
    })

    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'select') {
          return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
        }

        if (request.operation.kind === 'delete') {
          return { affectedRows: 1 }
        }

        return {}
      },
    })
    let db = createTestDatabase(recording.driver)

    await db
      .query(deleteTrackedAccounts)
      .where({ status: 'active' })
      .orderBy('id', 'asc')
      .limit(1)
      .delete()

    assert.equal(recording.requests[0].operation.kind, 'select')
    assert.equal(
      recording.requests.some((request) => request.operation.kind === 'delete'),
      true,
    )
    assert.deepEqual(beforeDeleteCalls, [
      {
        tableName: 'accounts',
        whereLength: 1,
        orderByColumn: 'id',
        orderByDirection: 'asc',
        limit: 1,
      },
    ])
  })

  it('allows beforeDelete to veto deletes with issues', async () => {
    let vetoedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      beforeDelete() {
        return {
          issues: [{ message: 'Deletes are disabled' }],
        }
      },
    })

    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.query(vetoedAccounts).where({ id: 1 }).delete()
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Invalid value for table "accounts"' &&
        error.metadata?.operation === 'delete' &&
        error.metadata?.source === 'beforeDelete',
    )
  })

  it('includes callback source metadata for afterRead issues', async () => {
    let issueAfterReadAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      afterRead() {
        return {
          issues: [{ message: 'Row rejected' }],
        }
      },
    })

    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      },
    })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.find(issueAfterReadAccounts, 1)
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Invalid value for table "accounts"' &&
        error.metadata?.operation === 'read' &&
        error.metadata?.source === 'afterRead',
    )
  })

  it('passes projected row shapes to afterRead callbacks', async () => {
    let sawMissingStatus = false
    let projectedAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      afterRead({ value }) {
        sawMissingStatus = !('status' in value)
        return { value }
      },
    })

    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1 }] }
      },
    })
    let db = createTestDatabase(recording.driver)

    let rows = await db.query(projectedAccounts).select({ id: projectedAccounts.id }).all()

    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, 1)
    assert.equal(sawMissingStatus, true)
  })

  it('applies afterRead to root rows, related rows, and write-returning rows', async () => {
    let readableAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      afterRead({ value }) {
        return {
          value: {
            ...value,
            email: typeof value.email === 'string' ? value.email.toUpperCase() : value.email,
          },
        }
      },
    })
    let recording = createRecordingDriver({
      async execute(request) {
        if (request.operation.kind === 'insert') {
          return { rows: [request.operation.values], affectedRows: 1 }
        }

        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      },
    })
    let db = createTestDatabase(recording.driver)

    let rows = await db.query(readableAccounts).all()
    assert.equal(rows[0].email, 'AMY@STUDIO.TEST')

    let insertResult = await db
      .query(readableAccounts)
      .insert({ id: 2, email: 'new@studio.test', status: 'active' }, { returning: '*' })

    if ('row' in insertResult && insertResult.row) {
      assert.equal(insertResult.row.email, 'NEW@STUDIO.TEST')
    } else {
      assert.fail('Expected row in insert result')
    }
  })

  it('enforces synchronous lifecycle callbacks', async () => {
    let asyncBeforeWriteAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      beforeWrite({ value }) {
        return Promise.resolve({ value }) as never
      },
    })
    let asyncAfterReadAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      afterRead({ value }) {
        return Promise.resolve({ value }) as never
      },
    })

    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      },
    })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.create(asyncBeforeWriteAccounts, { id: 2, email: 'new@studio.test' })
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Invalid beforeWrite callback result for table "accounts"' &&
        error.metadata?.source === 'beforeWrite',
    )

    await assert.rejects(
      async () => {
        await db.find(asyncAfterReadAccounts, 1)
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Invalid afterRead callback result for table "accounts"' &&
        error.metadata?.source === 'afterRead',
    )
  })

  it('throws for invalid beforeDelete callback return values', async () => {
    let invalidBeforeDeleteAccounts = table({
      name: 'accounts',
      columns: {
        id: column.integer(),
        email: column.text(),
        status: column.text(),
      },
      beforeDelete() {
        return { value: { allowed: false } } as never
      },
    })
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.query(invalidBeforeDeleteAccounts).where({ id: 1 }).delete()
      },
      (error: unknown) =>
        error instanceof DataTableValidationError &&
        error.message === 'Invalid beforeDelete callback result for table "accounts"' &&
        error.metadata?.source === 'beforeDelete',
    )
  })

  it('throws for update returning when driver has no RETURNING support', async () => {
    let recording = createRecordingDriver({ capabilities: { returning: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db
          .query(accounts)
          .where({ status: 'active' })
          .orderBy('id', 'asc')
          .limit(1)
          .update({ status: 'inactive' }, { returning: ['id', 'status'] })
      },
      (error: unknown) =>
        error instanceof DataTableQueryError &&
        error.message === 'update() returning is not supported by this database',
    )
  })

  it('throws for delete returning when driver has no RETURNING support', async () => {
    let recording = createRecordingDriver({ capabilities: { returning: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db
          .query(accounts)
          .where({ status: 'active' })
          .orderBy('id', 'asc')
          .limit(1)
          .delete({ returning: ['id'] })
      },
      (error: unknown) =>
        error instanceof DataTableQueryError &&
        error.message === 'delete() returning is not supported by this database',
    )
  })

  it('throws for write returning when driver has no RETURNING support', async () => {
    let recording = createRecordingDriver({ capabilities: { returning: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async () => {
        await db.query(accounts).insert(
          {
            id: 2,
            email: 'finance@studio.test',
            status: 'active',
          },
          { returning: ['id', 'email'] },
        )
      },
      (error: unknown) =>
        error instanceof DataTableQueryError &&
        error.message === 'insert() returning is not supported by this database',
    )

    await assert.rejects(
      async () => {
        await db.query(accounts).insertMany(
          [
            { id: 2, email: 'finance@studio.test', status: 'active' },
            { id: 3, email: 'ops@studio.test', status: 'active' },
          ],
          { returning: ['id', 'email'] },
        )
      },
      (error: unknown) =>
        error instanceof DataTableQueryError &&
        error.message === 'insertMany() returning is not supported by this database',
    )

    await assert.rejects(
      async () => {
        await db.query(accounts).upsert(
          {
            id: 1,
            email: 'founder@studio.test',
            status: 'inactive',
          },
          { returning: ['id', 'status'] },
        )
      },
      (error: unknown) =>
        error instanceof DataTableQueryError &&
        error.message === 'upsert() returning is not supported by this database',
    )
  })

  it('throws for upsert() when the database does not support it', async () => {
    let recording = createRecordingDriver({ capabilities: { upsert: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .upsert({ id: 1, email: 'a@studio.test', status: 'active' }, { conflictTarget: ['id'] })
      },
      function (error: unknown) {
        return error instanceof DataTableQueryError
      },
    )
  })

  it('throws when read-only query modifiers are used with write terminals', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .join(projects, eq(accounts.id, projects.account_id))
          .update({ status: 'inactive' })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('update() does not support these query modifiers: join()')
        )
      },
    )

    await assert.rejects(
      async function () {
        await db.query(accounts).groupBy('status').delete()
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('delete() does not support these query modifiers: groupBy()')
        )
      },
    )

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .with({ projects: accountProjects })
          .upsert({ id: 1, email: 'a@studio.test', status: 'active' })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('upsert() does not support these query modifiers: with()')
        )
      },
    )
  })

  it('throws when scoped query modifiers are used with insert-like terminals', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.query(accounts).where({ id: 1 }).insert({
          id: 2,
          email: 'b@studio.test',
          status: 'active',
        })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('insert() does not support these query modifiers: where()')
        )
      },
    )

    await assert.rejects(
      async function () {
        await db
          .query(accounts)
          .orderBy('id', 'asc')
          .insertMany([{ id: 3, email: 'c@studio.test', status: 'active' }])
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('insertMany() does not support these query modifiers: orderBy()')
        )
      },
    )

    await assert.rejects(
      async function () {
        await db.query(accounts).limit(1).upsert({
          id: 1,
          email: 'a@studio.test',
          status: 'inactive',
        })
      },
      function (error: unknown) {
        return (
          error instanceof DataTableQueryError &&
          error.message.includes('upsert() does not support these query modifiers: limit()')
        )
      },
    )
  })

  it('does not validate filter values at runtime', async () => {
    let recording = createRecordingDriver({
      async execute() {
        return { affectedRows: 1 }
      },
    })
    let db = createTestDatabase(recording.driver)

    await db
      .query(accounts)
      .where({ id: 'not-a-number' as never })
      .all()

    await db
      .query(accounts)
      .join(projects, eq('projects.archived', 'nope' as never))
      .all()

    await db
      .query(accounts)
      .groupBy('status')
      .having(eq('status', 123 as never))
      .count()
  })
})

describe('relations', () => {
  it(
    'loads the relations of one with() at the same time when the driver runs queries concurrently',
    { timeout: 1000 },
    async () => {
      let relationQueries = holdRelationQueries({ concurrentQueries: true })

      let loading = relationQueries.db
        .query(accounts)
        .with({ projects: accountProjects, invoices: accountInvoices })
        .all()
      // Neither query has been answered yet, so this settles only if both are running together.
      await relationQueries.bothStarted
      relationQueries.answer()

      assert.deepEqual(await loading, [
        {
          id: 1,
          email: 'amy@studio.test',
          status: 'active',
          projects: [{ id: 10, account_id: 1, name: 'Site', archived: false }],
          invoices: [{ id: 20, account_id: 1, total: 500 }],
        },
      ])
    },
  )

  it('loads the relations of one with() one at a time by default', async () => {
    let relationQueries = holdRelationQueries()

    let loading = relationQueries.db
      .query(accounts)
      .with({ projects: accountProjects, invoices: accountInvoices })
      .all()
    await relationQueries.firstStarted

    assert.deepEqual(relationQueries.started, ['projects'])

    relationQueries.answer()
    await relationQueries.bothStarted
    relationQueries.answer()

    assert.deepEqual(await loading, [
      {
        id: 1,
        email: 'amy@studio.test',
        status: 'active',
        projects: [{ id: 10, account_id: 1, name: 'Site', archived: false }],
        invoices: [{ id: 20, account_id: 1, total: 500 }],
      },
    ])
  })

  it('loads the relations of one with() one at a time in a transaction', async () => {
    let relationQueries = holdRelationQueries({ concurrentQueries: true })

    let loading = relationQueries.db.transaction((transactionDatabase) =>
      transactionDatabase
        .query(accounts)
        .with({ projects: accountProjects, invoices: accountInvoices })
        .all(),
    )
    await relationQueries.firstStarted

    assert.deepEqual(relationQueries.started, ['projects'])

    relationQueries.answer()
    await relationQueries.bothStarted
    relationQueries.answer()

    assert.equal((await loading).length, 1)
  })

  it('rejects a relation defined for another table before loading any relation', async () => {
    let recording = createRecordingDriver({
      async execute() {
        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      },
    })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      () =>
        db
          .query(accounts)
          .with({ projects: accountProjects, tasks: hasMany(projects, tasks) as never })
          .all(),
      /Relation "tasks" is not defined for source table "accounts"/,
    )
    assert.equal(recording.requests.length, 1)
  })
})

describe('transactions and raw sql', () => {
  it('rejects database lifecycle operations from transaction callbacks', async () => {
    let recording = createRecordingDriver()
    let db = createTestDatabase(recording.driver)

    await db.transaction(async (transactionDatabase) => {
      await assert.rejects(
        () => transactionDatabase.wipe(),
        /Cannot call wipe\(\) from a transaction-scoped database/,
      )
      await assert.rejects(
        () => transactionDatabase.migrate([]),
        /Cannot call migrate\(\) from a transaction-scoped database/,
      )
      await assert.rejects(
        () => transactionDatabase.migrationStatus([]),
        /Cannot call migrationStatus\(\) from a transaction-scoped database/,
      )
      await assert.rejects(
        () => transactionDatabase.reset({ migrations: [] }),
        /Cannot call reset\(\) from a transaction-scoped database/,
      )
      await assert.rejects(
        () => transactionDatabase.close(),
        /Cannot call close\(\) from a transaction-scoped database/,
      )
    })
  })

  it('treats transaction options as best-effort driver hints', async () => {
    let recording = createRecordingDriver({
      async execute() {
        return { affectedRows: 1 }
      },
    })
    let db = createTestDatabase(recording.driver)

    await db.transaction(
      async (transactionDatabase) => {
        await transactionDatabase
          .query(accounts)
          .insert({ id: 2, email: 'pm@studio.test', status: 'active' })
      },
      {
        isolationLevel: 'serializable',
        readOnly: true,
      },
    )

    assert.equal(recording.transactions[0].kind, 'begin')
    if (recording.transactions[0].kind === 'begin') {
      assert.deepEqual(recording.transactions[0].options, {
        isolationLevel: 'serializable',
        readOnly: true,
      })
    }
    assert.equal(recording.requests[0].transaction?.id, recording.transactions[0].token.id)
  })

  it('preserves commit failures without attempting an invalid rollback', async () => {
    let recording = createRecordingDriver()
    let driver: DatabaseDriver = {
      ...recording.driver,
      async commitTransaction(token) {
        await recording.driver.commitTransaction(token)
        throw new Error('commit failed')
      },
    }
    let db = createTestDatabase(driver)

    await assert.rejects(() => db.transaction(async () => 'done'), /commit failed/)
    assert.deepEqual(
      recording.transactions.map((transaction) => transaction.kind),
      ['begin', 'commit'],
    )
  })

  it('preserves callback and rollback failures', async () => {
    let recording = createRecordingDriver()
    let callbackError = new Error('callback failed')
    let rollbackError = new Error('rollback failed')
    let driver: DatabaseDriver = {
      ...recording.driver,
      async rollbackTransaction() {
        throw rollbackError
      },
    }
    let db = createTestDatabase(driver)

    await assert.rejects(
      () =>
        db.transaction(async () => {
          throw callbackError
        }),
      (error: unknown) =>
        error instanceof AggregateError &&
        error.cause === callbackError &&
        error.errors[0] === callbackError &&
        error.errors[1] === rollbackError,
    )
  })

  it('throws for nested transactions without savepoints', async () => {
    let recording = createRecordingDriver({ capabilities: { savepoints: false } })
    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.transaction(async (transactionDatabase) => {
          await transactionDatabase.transaction(async () => undefined)
        })
      },
      function (error: unknown) {
        return error instanceof DataTableQueryError
      },
    )
  })
})

describe('database errors', () => {
  it('wraps execution failures in DataTableDatabaseError', async () => {
    let recording = createRecordingDriver({
      dialect: 'failing',
      async execute() {
        throw new Error('boom')
      },
    })

    let db = createTestDatabase(recording.driver)

    await assert.rejects(
      async function () {
        await db.query(accounts).all()
      },
      function (error: unknown) {
        if (!(error instanceof DataTableDatabaseError)) {
          return false
        }

        return (
          error.metadata?.dialect === 'failing' &&
          error.metadata?.operationKind === 'select' &&
          error.cause instanceof Error &&
          error.cause.message === 'boom'
        )
      },
    )
  })
})

function createTestDatabase(driver: DatabaseDriver) {
  return new TestDatabase(driver, {
    now() {
      return '2026-01-01T00:00:00.000Z'
    },
  })
}

// Answers the account query at once and holds each project and invoice query until `answer()`,
// so a test can tell which relation queries are running together.
function holdRelationQueries(capabilities?: Partial<DatabaseCapabilities>) {
  let started: string[] = []
  let held: Array<() => void> = []
  let firstStarted = Promise.withResolvers<void>()
  let bothStarted = Promise.withResolvers<void>()
  let recording = createRecordingDriver({
    capabilities,
    async execute(request) {
      if (request.operation.kind !== 'select') {
        return {}
      }

      if (request.operation.table === accounts) {
        return { rows: [{ id: 1, email: 'amy@studio.test', status: 'active' }] }
      }

      started.push(getTableName(request.operation.table))
      firstStarted.resolve()

      if (started.length === 2) {
        bothStarted.resolve()
      }

      await new Promise<void>((resolve) => {
        held.push(resolve)
      })

      return {
        rows:
          request.operation.table === projects
            ? [{ id: 10, account_id: 1, name: 'Site', archived: false }]
            : [{ id: 20, account_id: 1, total: 500 }],
      }
    },
  })

  return {
    db: createTestDatabase(recording.driver),
    started,
    firstStarted: firstStarted.promise,
    bothStarted: bothStarted.promise,
    answer() {
      for (let resolve of held.splice(0)) {
        resolve()
      }
    },
  }
}
