import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { column, Database, eq, table } from '@remix-run/data-table'

import { createNativeSqliteDatabase } from '../../test/native-sqlite.ts'

import { SqliteDatabaseDriver, type SqliteDatabaseClient, type SqliteStatement } from './driver.ts'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
    status: column.text(),
  },
})

const projects = table({
  name: 'projects',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
    name: column.text(),
  },
})

const accountProjects = table({
  name: 'account_projects',
  columns: {
    account_id: column.integer(),
    project_id: column.integer(),
    email: column.text(),
  },
  primaryKey: ['account_id', 'project_id'],
})

function createFakeStatement(overrides: Partial<SqliteStatement> = {}): SqliteStatement {
  return {
    all() {
      return []
    },
    get() {
      return undefined
    },
    run() {
      return { changes: 0, lastInsertRowid: 0 }
    },
    ...overrides,
  }
}

function createFakeClient(overrides: Partial<SqliteDatabaseClient> = {}): SqliteDatabaseClient {
  return {
    prepare() {
      throw new Error('not used')
    },
    exec() {},
    ...overrides,
  }
}

async function readPragma(
  driver: SqliteDatabaseDriver,
  pragma: string,
): Promise<Record<string, unknown> | undefined> {
  let result = await driver.execute({
    operation: { kind: 'raw', sql: { text: 'pragma ' + pragma, values: [] } },
    transaction: undefined,
  })

  return result.rows?.[0]
}

describe('sqlite driver', () => {
  it('wipes and reopens config-backed databases', async () => {
    let driver = new SqliteDatabaseDriver({ filename: ':memory:' })

    try {
      await driver.executeScript('create table users (id integer primary key)')
      assert.equal(await driver.hasTable({ name: 'users' }), true)

      await driver.wipe()

      assert.equal(await driver.hasTable({ name: 'users' }), false)
    } finally {
      driver.close()
    }
  })

  it('re-enables configured foreign key enforcement after wiping', async () => {
    let driver = new SqliteDatabaseDriver({ filename: ':memory:', foreignKeys: true })

    async function assertForeignKeysEnabled(): Promise<void> {
      await driver.executeScript(`
        create table parents (id integer primary key);
        create table children (
          id integer primary key,
          parent_id integer not null references parents (id)
        );
      `)
      await assert.rejects(
        () => driver.executeScript('insert into children (id, parent_id) values (1, 1)'),
        /FOREIGN KEY constraint failed/,
      )
    }

    try {
      await assertForeignKeysEnabled()
      await driver.wipe()
      await assertForeignKeysEnabled()
    } finally {
      driver.close()
    }
  })

  it('applies foreign key and busy timeout pragmas according to config', async () => {
    let defaulted = new SqliteDatabaseDriver({ filename: ':memory:' })
    let disabled = new SqliteDatabaseDriver({
      filename: ':memory:',
      foreignKeys: false,
      busyTimeout: 0,
    })
    let configured = new SqliteDatabaseDriver({
      filename: ':memory:',
      foreignKeys: true,
      busyTimeout: 250,
    })

    try {
      assert.deepEqual(await readPragma(defaulted, 'foreign_keys'), { foreign_keys: 0 })
      assert.deepEqual(await readPragma(defaulted, 'busy_timeout'), { timeout: 5000 })

      assert.deepEqual(await readPragma(disabled, 'foreign_keys'), { foreign_keys: 0 })
      assert.deepEqual(await readPragma(disabled, 'busy_timeout'), { timeout: 0 })

      assert.deepEqual(await readPragma(configured, 'foreign_keys'), { foreign_keys: 1 })
      assert.deepEqual(await readPragma(configured, 'busy_timeout'), { timeout: 250 })
    } finally {
      defaulted.close()
      disabled.close()
      configured.close()
    }
  })

  it('wipes file-backed databases together with their sidecar files', async () => {
    let dir = await mkdtemp(join(tmpdir(), 'data-table-sqlite-'))
    let driver: SqliteDatabaseDriver | undefined

    try {
      let filename = join(dir, 'app.db')
      driver = new SqliteDatabaseDriver({ filename })

      await driver.executeScript('pragma journal_mode = wal')
      await driver.executeScript('create table users (id integer primary key)')
      await driver.executeScript('insert into users (id) values (1)')

      assert.equal(existsSync(filename + '-wal'), true)
      assert.equal(existsSync(filename + '-shm'), true)
      // simulate a crashed writer that left a rollback journal behind
      await writeFile(filename + '-journal', 'stale journal')

      await driver.wipe()

      // wipe reopens the database, so the main file exists again as a fresh, empty database
      assert.equal((await stat(filename)).size, 0)
      assert.equal(existsSync(filename + '-wal'), false)
      assert.equal(existsSync(filename + '-shm'), false)
      assert.equal(existsSync(filename + '-journal'), false)

      assert.equal(await driver.hasTable({ name: 'users' }), false)
      await driver.executeScript('create table projects (id integer primary key)')
      assert.equal(await driver.hasTable({ name: 'projects' }), true)
    } finally {
      // release the reopened handle so Windows can unlink the database file
      driver?.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('recreates missing parent directories when wiping file-backed databases', async () => {
    let dir = await mkdtemp(join(tmpdir(), 'data-table-sqlite-'))
    let driver: SqliteDatabaseDriver | undefined

    try {
      let filename = join(dir, 'nested', 'app.db')
      await mkdir(dirname(filename), { recursive: true })

      driver = new SqliteDatabaseDriver({ filename })
      await driver.executeScript('create table users (id integer primary key)')

      // close the handle so Windows can remove the parent directory, then let
      // wipe() recreate it
      driver.close()
      await rm(dirname(filename), { recursive: true, force: true })
      await driver.wipe()

      assert.equal(existsSync(dirname(filename)), true)
      await driver.executeScript('create table projects (id integer primary key)')
      assert.equal(await driver.hasTable({ name: 'projects' }), true)
    } finally {
      // release the reopened handle so Windows can unlink the database file
      driver?.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('blocks wipe() and close() while a transaction is open and rejects operations after close()', async () => {
    let driver = new SqliteDatabaseDriver({ filename: ':memory:' })
    let transaction = await driver.beginTransaction()

    await assert.rejects(() => driver.wipe(), {
      message: 'SQLite database cannot wipe while transactions are open',
    })
    assert.throws(() => driver.close(), {
      message: 'SQLite database cannot close while transactions are open',
    })

    await driver.rollbackTransaction(transaction)
    driver.close()
    driver.close()

    await assert.rejects(() => driver.executeScript('select 1'), {
      message: 'SQLite database is closed',
    })
    await assert.rejects(() => driver.hasTable({ name: 'accounts' }), {
      message: 'SQLite database is closed',
    })
    await assert.rejects(() => driver.hasColumn({ name: 'accounts' }, 'id'), {
      message: 'SQLite database is closed',
    })
    await assert.rejects(() => driver.beginTransaction(), {
      message: 'SQLite database is closed',
    })
  })

  it('preserves caller-owned clients on wipe() and close()', async () => {
    let closeCalls = 0
    let sqlite = {
      ...createFakeClient({
        close() {
          closeCalls += 1
        },
      }),
      filename: 'client-owned.sqlite',
    } satisfies SqliteDatabaseClient & { filename: string }
    let driver = new SqliteDatabaseDriver(sqlite)

    await assert.rejects(() => driver.wipe(), {
      message: 'SQLite database wipe() requires config-based construction',
    })
    driver.close()
    driver.close()
    assert.equal(closeCalls, 0)
  })

  it('rolls back and clears transaction state when commit fails', async () => {
    let execs: string[] = []
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        exec(sql) {
          execs.push(sql)
          if (sql === 'commit') throw new Error('commit failed')
        },
        close() {},
      }),
    )
    let token = await driver.beginTransaction()

    await assert.rejects(() => driver.commitTransaction(token), { message: 'commit failed' })
    assert.deepEqual(execs, ['begin', 'commit', 'rollback'])
    assert.doesNotThrow(() => driver.close())
  })

  it('preserves commit and rollback failures and discards the uncertain client connection', async () => {
    let commitError = new Error('commit failed')
    let rollbackError = new Error('rollback failed')
    let closeCalls = 0
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        exec(sql) {
          if (sql === 'commit') throw commitError
          if (sql === 'rollback') throw rollbackError
        },
        close() {
          closeCalls += 1
        },
      }),
    )
    let token = await driver.beginTransaction()

    await assert.rejects(
      () => driver.commitTransaction(token),
      (error: unknown) =>
        error instanceof AggregateError &&
        error.message === 'SQLite commit and rollback both failed' &&
        error.cause === commitError &&
        error.errors.length === 2 &&
        error.errors[0] === commitError &&
        error.errors[1] === rollbackError,
    )
    assert.equal(closeCalls, 0)
    await assert.rejects(() => driver.executeScript('select 1'), {
      message: 'SQLite database is closed',
    })
  })

  it('discards an uncertain client connection when rollback fails', async () => {
    let closeCalls = 0
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        exec(sql) {
          if (sql === 'rollback') throw new Error('rollback failed')
        },
        close() {
          closeCalls += 1
        },
      }),
    )
    let token = await driver.beginTransaction()

    await assert.rejects(() => driver.rollbackTransaction(token), { message: 'rollback failed' })
    assert.equal(closeCalls, 0)
    await assert.rejects(() => driver.executeScript('select 1'), {
      message: 'SQLite database is closed',
    })
    assert.doesNotThrow(() => driver.close())
  })

  it('replaces a config-backed connection when rollback fails', async () => {
    let driver = new SqliteDatabaseDriver({ filename: ':memory:' })

    try {
      await driver.executeScript('create table items (id integer primary key)')
      let token = await driver.beginTransaction()
      await driver.executeScript('rollback')

      await assert.rejects(
        () => driver.rollbackTransaction(token),
        /cannot rollback - no transaction is active/,
      )
      // Connection was closed and reopened cleanly, so the driver is usable on a fresh database
      assert.equal(await driver.hasTable({ name: 'items' }), false)
    } finally {
      driver.close()
    }
  })

  it('short-circuits insertMany([]) with and without returning', async () => {
    let prepareCalls = 0
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare() {
          prepareCalls += 1
          return createFakeStatement()
        },
      }),
    )

    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insertMany',
          table: accounts,
          values: [],
          returning: ['id'],
        },
        transaction: undefined,
      }),
      {
        affectedRows: 0,
        insertId: undefined,
        rows: [],
      },
    )

    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insertMany',
          table: accounts,
          values: [],
        },
        transaction: undefined,
      }),
      {
        affectedRows: 0,
        insertId: undefined,
        rows: undefined,
      },
    )

    assert.equal(prepareCalls, 0)
  })

  it('checks table and column existence with and without schema', async () => {
    let preparedStatements: string[] = []
    let getArgs: unknown[][] = []
    let getResults: unknown[] = [{ exists: 1 }, undefined, null]

    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare(statement) {
          preparedStatements.push(statement)

          if (statement.includes('sqlite_master')) {
            return createFakeStatement({
              get(...values) {
                getArgs.push(values)
                return getResults.shift()
              },
            })
          }

          return createFakeStatement({
            all() {
              return [{ name: 'id' }, { name: 'email' }]
            },
          })
        },
      }),
    )

    assert.equal(await driver.hasTable({ name: 'users' }), true)
    assert.equal(await driver.hasTable({ schema: 'app', name: 'missing' }), false)
    assert.equal(await driver.hasTable({ name: 'bun_missing' }), false)
    assert.equal(await driver.hasColumn({ schema: 'app', name: 'users' }, 'email'), true)
    assert.equal(await driver.hasColumn({ name: 'users' }, 'missing'), false)

    assert.deepEqual(preparedStatements, [
      'select 1 from sqlite_master where type = ? and name = ? limit 1',
      'select 1 from "app".sqlite_master where type = ? and name = ? limit 1',
      'select 1 from sqlite_master where type = ? and name = ? limit 1',
      'pragma "app".table_info("users")',
      'pragma table_info("users")',
    ])
    assert.deepEqual(getArgs, [
      ['table', 'users'],
      ['table', 'missing'],
      ['table', 'bun_missing'],
    ])
  })

  it('supports transaction isolation pragma, rollback, and escaped savepoint names', async () => {
    let execs: string[] = []
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        exec(statement) {
          execs.push(statement)
        },
      }),
    )

    let token1 = await driver.beginTransaction({ isolationLevel: 'read uncommitted' })
    await driver.commitTransaction(token1)

    let token2 = await driver.beginTransaction()
    await driver.createSavepoint(token2, 'sp"name')
    await driver.rollbackToSavepoint(token2, 'sp"name')
    await driver.releaseSavepoint(token2, 'sp"name')
    await driver.rollbackTransaction(token2)

    assert.deepEqual(execs, [
      'pragma read_uncommitted = true',
      'begin',
      'commit',
      'begin',
      'savepoint "sp""name"',
      'rollback to savepoint "sp""name"',
      'release savepoint "sp""name"',
      'rollback',
    ])
  })

  it('throws for unknown transaction tokens across all transaction-scoped methods', async () => {
    let driver = new SqliteDatabaseDriver(createFakeClient())
    let missing = { id: 'tx_missing' }
    let expected = { message: 'Unknown transaction token: tx_missing' }

    await assert.rejects(() => driver.commitTransaction(missing), expected)
    await assert.rejects(() => driver.rollbackTransaction(missing), expected)
    await assert.rejects(() => driver.createSavepoint(missing, 'sp'), expected)
    await assert.rejects(() => driver.rollbackToSavepoint(missing, 'sp'), expected)
    await assert.rejects(() => driver.releaseSavepoint(missing, 'sp'), expected)
    await assert.rejects(() => driver.executeScript('select 1', missing), expected)
    await assert.rejects(() => driver.hasTable({ name: 'users' }, missing), expected)
    await assert.rejects(() => driver.hasColumn({ name: 'users' }, 'email', missing), expected)
    await assert.rejects(
      () =>
        driver.execute({
          operation: {
            kind: 'insert',
            table: accounts,
            values: { id: 1, email: 'a@example.com', status: 'active' },
          },
          transaction: missing,
        }),
      expected,
    )
  })

  it('routes statements to all() or run() based on operation kind and statement metadata', async () => {
    let calls: string[] = []
    let track = (label: string, extra: Partial<SqliteStatement> = {}): SqliteStatement =>
      createFakeStatement({
        all() {
          calls.push(label + ':all')
          return [{ ok: 1 }]
        },
        run() {
          calls.push(label + ':run')
          return { changes: 2, lastInsertRowid: 0 }
        },
        ...extra,
      })

    let throwingColumnNames: SqliteStatement = {
      ...track('columnNames-throws'),
      get columnNames(): string[] {
        throw new Error('not a reader')
      },
    }

    let statements: SqliteStatement[] = [
      track('select', { reader: false }), // select always reads even when reader is false
      track('reader-true', { reader: true }),
      track('reader-false', { reader: false }),
      track('columns-nonempty', { columns: () => [{ name: 'ok' }] }),
      track('columns-empty', { columns: () => [] }),
      track('columnNames-nonempty', { columnNames: ['ok'] }),
      track('columnNames-empty', { columnNames: [] }),
      throwingColumnNames,
    ]

    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare() {
          let next = statements.shift()
          assert.ok(next)
          return next
        },
      }),
    )

    let selectResult = await driver.execute({
      operation: {
        kind: 'select',
        table: accounts,
        select: '*',
        joins: [],
        where: [],
        groupBy: [],
        having: [],
        orderBy: [],
        limit: undefined,
        offset: undefined,
        distinct: false,
      },
      transaction: undefined,
    })
    assert.deepEqual(selectResult, {
      rows: [{ ok: 1 }],
      affectedRows: undefined,
      insertId: undefined,
    })

    let raw = { kind: 'raw' as const, sql: { text: 'select 1', values: [] } }
    let runRaw = () => driver.execute({ operation: raw, transaction: undefined })
    assert.deepEqual((await runRaw()).rows, [{ ok: 1 }])
    assert.equal((await runRaw()).affectedRows, 2)
    assert.deepEqual((await runRaw()).rows, [{ ok: 1 }])
    assert.equal((await runRaw()).affectedRows, 2)
    assert.deepEqual((await runRaw()).rows, [{ ok: 1 }])
    assert.equal((await runRaw()).affectedRows, 2)
    assert.equal((await runRaw()).affectedRows, 2)

    assert.deepEqual(calls, [
      'select:all',
      'reader-true:all',
      'reader-false:run',
      'columns-nonempty:all',
      'columns-empty:run',
      'columnNames-nonempty:all',
      'columnNames-empty:run',
      'columnNames-throws:run',
    ])
  })

  it('normalizes non-object rows, count values, and bigint booleans', async () => {
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare() {
          return createFakeStatement({
            reader: true,
            all() {
              return [1, null, { count: '2' }, { count: 'oops' }, { count: 5n }]
            },
          })
        },
      }),
    )

    let result = await driver.execute({
      operation: {
        kind: 'count',
        table: accounts,
        joins: [],
        where: [],
        groupBy: [],
        having: [],
      },
      transaction: undefined,
    })

    assert.deepEqual(result, {
      rows: [{}, {}, { count: 2 }, { count: 'oops' }, { count: 5 }],
      affectedRows: undefined,
      insertId: undefined,
    })

    let boolColumn = column.boolean().build()
    let timestampColumn = column.timestamp().build()
    assert.equal(driver.decodeValue(0n, boolColumn), false)
    assert.equal(driver.decodeValue(1n, boolColumn), true)
    assert.equal(driver.decodeValue('not-a-timestamp', timestampColumn), 'not-a-timestamp')
  })

  it('normalizes affectedRows and insertId for single-PK, composite-PK, non-insert, and bigint results', async () => {
    let nextRows: unknown[] = []
    let nextRun = { changes: 1 as number | bigint, lastInsertRowid: 42 as unknown }
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare() {
          return createFakeStatement({
            all() {
              return nextRows
            },
            run() {
              return nextRun
            },
          })
        },
      }),
    )

    // Single-PK insert in run mode preserves lastInsertRowid and normalizes bigint changes
    nextRun = { changes: 1n, lastInsertRowid: 42 }
    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insert',
          table: accounts,
          values: { id: 42, email: 'a@example.com', status: 'active' },
        },
        transaction: undefined,
      }),
      { affectedRows: 1, insertId: 42 },
    )

    // Single-PK insertMany with returning uses last returned row's PK
    nextRows = [{ id: 10 }, { id: 11 }]
    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insertMany',
          table: accounts,
          values: [
            { id: 10, email: 'a@example.com', status: 'active' },
            { id: 11, email: 'b@example.com', status: 'active' },
          ],
          returning: ['id'],
        },
        transaction: undefined,
      }),
      { rows: [{ id: 10 }, { id: 11 }], affectedRows: 2, insertId: 11 },
    )

    // Composite-PK insert omits insertId in both run mode and reader mode
    nextRun = { changes: 1, lastInsertRowid: 42 }
    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insert',
          table: accountProjects,
          values: { account_id: 1, project_id: 2, email: 'team@example.com' },
        },
        transaction: undefined,
      }),
      { affectedRows: 1, insertId: undefined },
    )

    nextRows = [{ account_id: 1, project_id: 2 }]
    assert.deepEqual(
      await driver.execute({
        operation: {
          kind: 'insert',
          table: accountProjects,
          values: { account_id: 1, project_id: 2, email: 'team@example.com' },
          returning: ['account_id', 'project_id'],
        },
        transaction: undefined,
      }),
      { rows: [{ account_id: 1, project_id: 2 }], affectedRows: 1, insertId: undefined },
    )

    // Non-insert writes omit insertId and normalize bigint changes
    nextRun = { changes: 2n, lastInsertRowid: 99n }
    let db = new Database(driver)
    let updateResult = await db.updateMany(accounts, { status: 'inactive' }, { where: { id: 1 } })
    assert.deepEqual(updateResult, { affectedRows: 2, insertId: undefined })
  })

  it('normalizes undefined statement values to null for native sqlite clients', async () => {
    let boundValues: unknown[][] = []
    let driver = new SqliteDatabaseDriver(
      createFakeClient({
        prepare() {
          return createFakeStatement({
            all(...values) {
              boundValues.push(values)
              return [{ id: 1, email: null, status: 'active' }]
            },
            run(...values) {
              boundValues.push(values)
              return { changes: 1, lastInsertRowid: 1 }
            },
          })
        },
      }),
    )

    await driver.execute({
      operation: {
        kind: 'insert',
        table: accounts,
        values: { email: undefined, status: 'active' },
        returning: ['id', 'email', 'status'],
      },
      transaction: undefined,
    })
    await driver.execute({
      operation: {
        kind: 'insert',
        table: accounts,
        values: { email: undefined, status: 'active' },
      },
      transaction: undefined,
    })

    assert.deepEqual(boundValues, [
      [null, 'active'],
      [null, 'active'],
    ])
  })

  async function withNativeAccountsDb(
    run: (db: Database, driver: SqliteDatabaseDriver) => Promise<void>,
  ): Promise<void> {
    let sqlite = createNativeSqliteDatabase()

    try {
      sqlite.exec(
        'create table accounts (id integer primary key, email text not null, status text not null)',
      )
      let driver = new SqliteDatabaseDriver(sqlite)
      await run(new Database(driver), driver)
    } finally {
      sqlite.close()
    }
  }

  it('supports typed writes, reads, and nested transactions', async () => {
    await withNativeAccountsDb(async (db) => {
      await db.query(accounts).insert({ id: 1, email: 'a@example.com', status: 'active' })

      await db.transaction(async (outerTransaction) => {
        await outerTransaction
          .query(accounts)
          .insert({ id: 2, email: 'b@example.com', status: 'active' })

        await outerTransaction
          .transaction(async (innerTransactionDatabase) => {
            await innerTransactionDatabase
              .query(accounts)
              .insert({ id: 3, email: 'c@example.com', status: 'active' })

            throw new Error('rollback inner')
          })
          .catch(() => undefined)
      })

      let rows = await db.query(accounts).orderBy('id', 'asc').all()
      assert.equal(await db.query(accounts).count(), 2)
      assert.deepEqual(rows, [
        { id: 1, email: 'a@example.com', status: 'active' },
        { id: 2, email: 'b@example.com', status: 'active' },
      ])
    })
  })

  it('supports upsert and returning', async () => {
    await withNativeAccountsDb(async (db) => {
      await db.query(accounts).insert({ id: 1, email: 'a@example.com', status: 'active' })

      let result = await db
        .query(accounts)
        .upsert(
          { id: 1, email: 'a@example.com', status: 'inactive' },
          { conflictTarget: ['id'], returning: ['id', 'status'] },
        )

      assert.deepEqual(result, {
        affectedRows: 1,
        insertId: 1,
        row: { id: 1, status: 'inactive' },
      })
    })
  })

  it('accepts transaction options as best-effort hints', async () => {
    await withNativeAccountsDb(async (db) => {
      await db.transaction(
        async (transactionDatabase) => {
          await transactionDatabase
            .query(accounts)
            .insert({ id: 1, email: 'a@example.com', status: 'active' })
        },
        { isolationLevel: 'serializable', readOnly: true },
      )

      assert.deepEqual(await db.query(accounts).all(), [
        { id: 1, email: 'a@example.com', status: 'active' },
      ])
    })
  })

  it('binds dotted strings as values and treats dotted select aliases as single identifiers', async () => {
    await withNativeAccountsDb(async (db, driver) => {
      await driver.executeScript(
        'create table projects (id integer primary key, account_id integer not null, name text not null)',
      )

      await db.query(accounts).insert({ id: 1, email: 'a@example.com', status: 'active' })
      await db.query(projects).insert({ id: 10, account_id: 1, name: 'Alpha' })
      await db.query(projects).insert({ id: 11, account_id: 99, name: 'Beta' })

      let count = await db
        .query(accounts)
        .join(projects, eq(accounts.id, projects.account_id))
        .where(eq(accounts.email, 'accounts.email'))
        .count()
      assert.equal(count, 0)

      let rows = await db.query(accounts).select({ 'account.email': accounts.email }).all()
      assert.deepEqual(rows, [{ 'account.email': 'a@example.com' }])
    })
  })

  it('executeScript runs multi-statement SQL natively', async () => {
    await withNativeAccountsDb(async (_db, driver) => {
      await driver.executeScript(
        'create table widgets (id integer primary key); insert into widgets values (1); insert into widgets values (2);',
      )

      let result = await driver.execute({
        operation: {
          kind: 'raw',
          sql: { text: 'select id from widgets order by id asc', values: [] },
        },
        transaction: undefined,
      })
      assert.deepEqual(result.rows, [{ id: 1 }, { id: 2 }])
    })
  })
})
