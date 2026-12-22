import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { column, Database, eq, ilike, inList, table } from '@remix-run/data-table'
import mysql from 'mysql2/promise'

import { MysqlDatabaseDriver } from './driver.ts'

const GET_LOCK_SQL =
  "select lock_name, get_lock(lock_name, 60) as `acquired` from (select sha2(concat(coalesce(database(), ''), ':', ?), 256) as lock_name) as migration_lock"
const RELEASE_LOCK_SQL = 'select release_lock(?) as `released`'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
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

const invoices = table({
  name: 'billing.invoices',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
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

type QueryCall = {
  text: string
  values: unknown[] | undefined
}

type FakeConnectionOptions = {
  query?: (text: string, values?: unknown[]) => Promise<unknown>
  beginTransaction?: () => Promise<void>
  commit?: () => Promise<void>
  rollback?: () => Promise<void>
  release?: () => void
  destroy?: () => void
  end?: () => Promise<void>
}

function createFakeConnection(options: FakeConnectionOptions = {}) {
  let connection: Record<string, unknown> = {
    escape: mysql.escape,
    async query(text: string, values?: unknown[]) {
      if (options.query) {
        return options.query(text, values)
      }

      return [[], []]
    },
    async beginTransaction() {
      await options.beginTransaction?.()
    },
    async commit() {
      await options.commit?.()
    },
    async rollback() {
      await options.rollback?.()
    },
    async end() {
      await options.end?.()
    },
  }

  if (options.release) {
    connection.release = options.release
  }

  if (options.destroy) {
    connection.destroy = options.destroy
  }

  return connection
}

function createFakePool(
  connection: Record<string, unknown>,
  options: {
    query?: (text: string, values?: unknown[]) => Promise<unknown>
    onGetConnection?: () => void
    end?: () => Promise<void>
  } = {},
) {
  return {
    escape: mysql.escape,
    async query(text: string, values?: unknown[]) {
      if (options.query) {
        return options.query(text, values)
      }

      throw new Error('unexpected root pool query')
    },
    async getConnection() {
      options.onGetConnection?.()
      return connection
    },
    async end() {
      await options.end?.()
    },
  }
}

describe('mysql driver', () => {
  it('reports concurrent queries for a pool and not for a single connection', () => {
    let connection = createFakeConnection()
    let pooled = new MysqlDatabaseDriver(createFakePool(connection) as never)
    let single = new MysqlDatabaseDriver(connection as never)

    assert.equal(pooled.capabilities.concurrentQueries, true)
    assert.equal(single.capabilities.concurrentQueries, false)
  })

  it('runs migration work on the pool connection that owns the lock', async () => {
    let events: Array<string | QueryCall> = []
    let releaseCalls = 0
    let destroyCalls = 0
    let connection = createFakeConnection({
      async query(text, values) {
        events.push({ text, values })

        if (text === GET_LOCK_SQL) {
          return [[{ acquired: 1, lock_name: 'hashed-lock-name' }], []]
        }

        if (text === RELEASE_LOCK_SQL) {
          return [[{ released: 1 }], []]
        }

        return [[], []]
      },
      async beginTransaction() {
        events.push('begin')
      },
      async commit() {
        events.push('commit')
      },
      release() {
        releaseCalls += 1
      },
      destroy() {
        destroyCalls += 1
      },
    })
    let driver = new MysqlDatabaseDriver(createFakePool(connection) as never)

    let result = await driver.withMigrationLock('app_migrations', async (lockedDriver) => {
      assert.notEqual(lockedDriver, driver)
      assert.equal(lockedDriver.capabilities.concurrentQueries, false)
      await lockedDriver.executeScript('create table users (id integer)')
      let transaction = await lockedDriver.beginTransaction()
      await lockedDriver.executeScript('insert into users values (1)', transaction)
      await lockedDriver.commitTransaction(transaction)
      return 'done'
    })

    assert.equal(result, 'done')
    assert.deepEqual(events, [
      { text: GET_LOCK_SQL, values: ['app_migrations'] },
      { text: 'create table users (id integer)', values: undefined },
      'begin',
      { text: 'insert into users values (1)', values: undefined },
      'commit',
      { text: RELEASE_LOCK_SQL, values: ['hashed-lock-name'] },
    ])
    assert.equal(releaseCalls, 1)
    assert.equal(destroyCalls, 0)
  })

  it('runs migration work directly on client-backed connections', async () => {
    let calls: QueryCall[] = []
    let connection = createFakeConnection({
      async query(text, values) {
        calls.push({ text, values })

        if (text === GET_LOCK_SQL) {
          return [[{ acquired: true, lock_name: 'hashed-lock-name' }], []]
        }

        return [[{ released: 'true' }], []]
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    let result = await driver.withMigrationLock('app_migrations', async (lockedDriver) => {
      assert.equal(lockedDriver, driver)
      return 'done'
    })

    assert.equal(result, 'done')
    assert.deepEqual(calls, [
      { text: GET_LOCK_SQL, values: ['app_migrations'] },
      { text: RELEASE_LOCK_SQL, values: ['hashed-lock-name'] },
    ])
  })

  it('serializes migration locks on the same driver', async () => {
    let lifecycle: string[] = []
    let signalFirstMigrationStarted: () => void = () => undefined
    let firstMigrationStarted = new Promise<void>((resolve) => {
      signalFirstMigrationStarted = resolve
    })
    let releaseFirstMigration: () => void = () => undefined
    let firstMigrationCanFinish = new Promise<void>((resolve) => {
      releaseFirstMigration = resolve
    })
    let connection = createFakeConnection({
      async query(text) {
        lifecycle.push(text === GET_LOCK_SQL ? 'lock' : 'unlock')
        return text === GET_LOCK_SQL
          ? [[{ acquired: 1n, lock_name: 'hashed-lock-name' }], []]
          : [[{ released: 1 }], []]
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    let firstMigration = driver.withMigrationLock('app_migrations', async () => {
      lifecycle.push('first:start')
      signalFirstMigrationStarted()
      await firstMigrationCanFinish
      lifecycle.push('first:end')
    })
    let secondMigration = driver.withMigrationLock('app_migrations', async () => {
      lifecycle.push('second')
    })

    await firstMigrationStarted
    assert.deepEqual(lifecycle, ['lock', 'first:start'])

    releaseFirstMigration()
    await Promise.all([firstMigration, secondMigration])

    assert.deepEqual(lifecycle, [
      'lock',
      'first:start',
      'first:end',
      'unlock',
      'lock',
      'second',
      'unlock',
    ])
  })

  it('throws instead of deadlocking when migration work re-enters the lock', async () => {
    let connection = createFakeConnection({
      async query(text) {
        return text === GET_LOCK_SQL
          ? [[{ acquired: 1, lock_name: 'hashed-lock-name' }], []]
          : [[{ released: 1 }], []]
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    await assert.rejects(
      () =>
        driver.withMigrationLock('app_migrations', () =>
          driver.withMigrationLock('app_migrations', async () => undefined),
        ),
      { message: 'MySQL migration lock is already held by this database' },
    )
  })

  it('rejects failed or malformed migration lock acquisitions and destroys pooled connections', async () => {
    let responses: unknown[] = [
      [[{ acquired: 0, lock_name: 'hashed-lock-name' }], []],
      [[{ acquired: null, lock_name: 'hashed-lock-name' }], []],
      [[{ acquired: 1 }], []],
    ]
    let releaseCalls = 0
    let destroyCalls = 0
    let callbackCalls = 0
    let connection = createFakeConnection({
      async query() {
        return responses.shift()
      },
      release() {
        releaseCalls += 1
      },
      destroy() {
        destroyCalls += 1
      },
    })
    let driver = new MysqlDatabaseDriver(createFakePool(connection) as never)

    for (let i = 0; i < 3; i += 1) {
      await assert.rejects(
        () =>
          driver.withMigrationLock('app_migrations', async () => {
            callbackCalls += 1
          }),
        { message: 'MySQL migration lock could not be acquired' },
      )
    }

    assert.equal(callbackCalls, 0)
    assert.equal(releaseCalls, 0)
    assert.equal(destroyCalls, 3)
  })

  it('releases the lock and destroys the reserved connection when migration work fails', async () => {
    let calls: QueryCall[] = []
    let releaseCalls = 0
    let destroyCalls = 0
    let connection = createFakeConnection({
      async query(text, values) {
        calls.push({ text, values })

        if (text === GET_LOCK_SQL) {
          return [[{ acquired: 1, lock_name: 'hashed-lock-name' }], []]
        }

        return [[{ released: 1 }], []]
      },
      release() {
        releaseCalls += 1
      },
      destroy() {
        destroyCalls += 1
      },
    })
    let driver = new MysqlDatabaseDriver(createFakePool(connection) as never)

    await assert.rejects(
      () =>
        driver.withMigrationLock('app_migrations', async () => {
          throw new Error('migration failed')
        }),
      { message: 'migration failed' },
    )
    assert.deepEqual(calls, [
      { text: GET_LOCK_SQL, values: ['app_migrations'] },
      { text: RELEASE_LOCK_SQL, values: ['hashed-lock-name'] },
    ])
    assert.equal(releaseCalls, 0)
    assert.equal(destroyCalls, 1)
  })

  it('preserves migration errors when releasing the lock also fails', async () => {
    let migrationError = new Error('migration failed')
    let connection = createFakeConnection({
      async query(text) {
        if (text === GET_LOCK_SQL) {
          return [[{ acquired: '1', lock_name: 'hashed-lock-name' }], []]
        }

        throw new Error('lock cleanup failed')
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    await assert.rejects(
      () =>
        driver.withMigrationLock('app_migrations', async () => {
          throw migrationError
        }),
      (error: unknown) => error === migrationError,
    )
  })

  it('reports lock release failures after successful migration work and destroys pooled connections', async () => {
    let releaseResponses: unknown[] = [
      [{ released: 1 }, []],
      [[{ released: 0 }], []],
    ]
    let releaseCalls = 0
    let destroyCalls = 0
    let connection = createFakeConnection({
      async query(text) {
        if (text === GET_LOCK_SQL) {
          return [[{ acquired: 1, lock_name: 'hashed-lock-name' }], []]
        }

        return releaseResponses.shift()
      },
      release() {
        releaseCalls += 1
      },
      destroy() {
        destroyCalls += 1
      },
    })
    let driver = new MysqlDatabaseDriver(createFakePool(connection) as never)

    await assert.rejects(() => driver.withMigrationLock('app_migrations', async () => 'done'), {
      message: 'MySQL migration lock was not held by the reserved connection',
    })
    await assert.rejects(() => driver.withMigrationLock('app_migrations', async () => 'done'), {
      message: 'MySQL migration lock was not held by the reserved connection',
    })
    assert.equal(releaseCalls, 0)
    assert.equal(destroyCalls, 2)
  })

  it('wipes URI, string URL, and object-configured databases through a server connection', async (t) => {
    let maintenanceConfigs: unknown[] = []
    let statements: string[] = []
    let maintenanceConnection = {
      async query(statement: string) {
        statements.push(statement)
        return [[], []]
      },
      async end() {},
    }

    t.mock.method(
      mysql,
      'createConnection',
      async (config: Parameters<typeof mysql.createConnection>[0]) => {
        maintenanceConfigs.push(config)
        return maintenanceConnection as never
      },
    )

    let uriDriver = new MysqlDatabaseDriver(
      {
        uri: 'mysql://user:password@localhost/app?ssl=false',
        connectionLimit: 5,
        maxIdle: 5,
        idleTimeout: 1000,
        queueLimit: 10,
        waitForConnections: true,
      },
      {
        characterSet: 'utf8mb4',
        collation: 'utf8mb4_unicode_ci',
      },
    )
    t.after(() => uriDriver.close())
    await uriDriver.wipe()

    let stringDriver = new MysqlDatabaseDriver('mysql://user:password@localhost/my%20app?ssl=false')
    t.after(() => stringDriver.close())
    await stringDriver.wipe()

    let objectDriver = new MysqlDatabaseDriver({
      host: 'localhost',
      user: 'root',
      database: 'billing',
      connectionLimit: 4,
    })
    t.after(() => objectDriver.close())
    await objectDriver.wipe()

    let [uriConfig, stringConfig, objectConfig] = maintenanceConfigs

    assert.ok(typeof uriConfig === 'object' && uriConfig !== null)
    assert.equal((uriConfig as { uri?: unknown }).uri, 'mysql://user:password@localhost/?ssl=false')
    assert.equal('database' in uriConfig, false)
    assert.equal('connectionLimit' in uriConfig, false)
    assert.equal('maxIdle' in uriConfig, false)
    assert.equal('idleTimeout' in uriConfig, false)
    assert.equal('queueLimit' in uriConfig, false)
    assert.equal('waitForConnections' in uriConfig, false)
    assert.equal(stringConfig, 'mysql://user:password@localhost/?ssl=false')
    assert.deepEqual(objectConfig, { host: 'localhost', user: 'root' })
    assert.deepEqual(statements, [
      'drop database if exists `app`',
      'create database `app` character set `utf8mb4` collate `utf8mb4_unicode_ci`',
      'drop database if exists `my app`',
      'create database `my app`',
      'drop database if exists `billing`',
      'create database `billing`',
    ])
  })

  it('requires a database name for wipe() even when MYSQL_DATABASE is set', async (t) => {
    let previousEnv = process.env.MYSQL_DATABASE
    process.env.MYSQL_DATABASE = 'env_db'

    try {
      let driver = new MysqlDatabaseDriver({ host: 'localhost', user: 'root' })
      t.after(() => driver.close())

      await assert.rejects(() => driver.wipe(), {
        message: 'MySQL database config requires a database name',
      })
    } finally {
      if (previousEnv === undefined) {
        delete process.env.MYSQL_DATABASE
      } else {
        process.env.MYSQL_DATABASE = previousEnv
      }
    }
  })

  it('preserves caller-owned connections on close() and rejects wipe()', async () => {
    let endCalls = 0
    let connection = createFakeConnection({
      async end() {
        endCalls += 1
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    await assert.rejects(() => driver.wipe(), {
      message: 'MySQL database wipe() requires config-based construction',
    })
    await driver.close()
    assert.equal(endCalls, 0)
  })

  it('closes config-backed pools idempotently and rejects close() or wipe() with open transactions', async (t) => {
    let endCalls = 0
    let poolConnection = createFakeConnection({
      release() {},
    })
    let fakePool = createFakePool(poolConnection, {
      async end() {
        endCalls += 1
      },
    })
    t.mock.method(mysql, 'createPool', () => fakePool as never)

    let driver = new MysqlDatabaseDriver({ host: 'localhost', database: 'app' })
    let token = await driver.beginTransaction()

    await assert.rejects(() => driver.close(), {
      message: 'MySQL database cannot close while transactions are open',
    })
    await assert.rejects(() => driver.wipe(), {
      message: 'MySQL database cannot wipe while transactions are open',
    })

    await driver.commitTransaction(token)
    await driver.close()
    await driver.close()
    assert.equal(endCalls, 1)
  })

  it('checks table and column existence through driver introspection hooks', async () => {
    let statements: QueryCall[] = []
    let responses: unknown[] = [
      [[{ exists: 1 }], []],
      [[{ exists: 0 }], []],
      [[{ exists: 1 }], []],
      [{ affectedRows: 0 }, []],
    ]
    let connection = createFakeConnection({
      async query(text, values) {
        statements.push({ text, values })
        return responses.shift()
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

    assert.equal(await driver.hasTable({ schema: 'app', name: 'users' }), true)
    assert.equal(await driver.hasTable({ name: 'missing' }), false)
    assert.equal(await driver.hasColumn({ name: 'users' }, 'email'), true)
    assert.equal(await driver.hasColumn({ schema: 'app', name: 'users' }, 'missing'), false)

    assert.deepEqual(statements, [
      {
        text: 'select exists(select 1 from information_schema.tables where table_schema = ? and table_name = ?) as `exists`',
        values: ['app', 'users'],
      },
      {
        text: 'select exists(select 1 from information_schema.tables where table_schema = database() and table_name = ?) as `exists`',
        values: ['missing'],
      },
      {
        text: 'select exists(select 1 from information_schema.columns where table_schema = database() and table_name = ? and column_name = ?) as `exists`',
        values: ['users', 'email'],
      },
      {
        text: 'select exists(select 1 from information_schema.columns where table_schema = ? and table_name = ? and column_name = ?) as `exists`',
        values: ['app', 'users', 'missing'],
      },
    ])
  })

  it('routes introspection and executeScript through transaction connections when a token is provided', async () => {
    let rootCalls: QueryCall[] = []
    let connectionEvents: Array<string | QueryCall> = []
    let connection = createFakeConnection({
      async query(text, values) {
        connectionEvents.push({ text, values })
        return [[{ exists: 1 }], []]
      },
      async beginTransaction() {
        connectionEvents.push('begin')
      },
      async commit() {
        connectionEvents.push('commit')
      },
      release() {},
    })
    let pool = createFakePool(connection, {
      async query(text, values) {
        rootCalls.push({ text, values })
        return [[], []]
      },
    })
    let driver = new MysqlDatabaseDriver(pool as never)

    await driver.executeScript('create table widgets (id int); insert into widgets values (1);')
    let token = await driver.beginTransaction()
    await driver.hasTable({ name: 'users' }, token)
    await driver.hasColumn({ name: 'users' }, 'email', token)
    await driver.executeScript('insert into users values (1)', token)
    await driver.commitTransaction(token)

    assert.deepEqual(rootCalls, [
      {
        text: 'create table widgets (id int); insert into widgets values (1);',
        values: undefined,
      },
    ])
    assert.deepEqual(connectionEvents, [
      'begin',
      {
        text: 'select exists(select 1 from information_schema.tables where table_schema = database() and table_name = ?) as `exists`',
        values: ['users'],
      },
      {
        text: 'select exists(select 1 from information_schema.columns where table_schema = database() and table_name = ? and column_name = ?) as `exists`',
        values: ['users', 'email'],
      },
      {
        text: 'insert into users values (1)',
        values: undefined,
      },
      'commit',
    ])
  })

  it('starts, commits, and rolls back transactions on pooled connections', async () => {
    let lifecycle: string[] = []
    let poolConnection = createFakeConnection({
      async query() {
        return [{ affectedRows: 1, insertId: 1 }, []]
      },
      async beginTransaction() {
        lifecycle.push('begin')
      },
      async commit() {
        lifecycle.push('commit')
      },
      async rollback() {
        lifecycle.push('rollback')
      },
      release() {
        lifecycle.push('release')
      },
    })
    let pool = createFakePool(poolConnection, {
      onGetConnection() {
        lifecycle.push('getConnection')
      },
    })
    let db = new Database(new MysqlDatabaseDriver(pool as never))

    await db.transaction(async (tx) => {
      await tx.query(accounts).insert({ id: 1, email: 'a@example.com' })
    })

    await assert.rejects(
      () =>
        db.transaction(async () => {
          throw new Error('force rollback')
        }),
      { message: 'force rollback' },
    )

    assert.deepEqual(lifecycle, [
      'getConnection',
      'begin',
      'commit',
      'release',
      'getConnection',
      'begin',
      'rollback',
      'release',
    ])
  })

  it('commits and rolls back pooled transactions when connections omit release()', async () => {
    let lifecycle: string[] = []
    let poolConnection = createFakeConnection({
      async query() {
        return [{ affectedRows: 1, insertId: 1 }, []]
      },
      async beginTransaction() {
        lifecycle.push('begin')
      },
      async commit() {
        lifecycle.push('commit')
      },
      async rollback() {
        lifecycle.push('rollback')
      },
    })
    let pool = createFakePool(poolConnection, {
      onGetConnection() {
        lifecycle.push('getConnection')
      },
    })
    let db = new Database(new MysqlDatabaseDriver(pool as never))

    await db.transaction(async (tx) => {
      await tx.query(accounts).insert({ id: 1, email: 'a@example.com' })
    })
    await assert.rejects(
      () =>
        db.transaction(async () => {
          throw new Error('force rollback')
        }),
      { message: 'force rollback' },
    )

    assert.deepEqual(lifecycle, [
      'getConnection',
      'begin',
      'commit',
      'getConnection',
      'begin',
      'rollback',
    ])
  })

  it('destroys or ends pooled connections when transaction startup, commit, or rollback fails', async () => {
    let lifecycle: string[] = []
    let startupPool = createFakePool(
      createFakeConnection({
        async beginTransaction() {
          throw new Error('begin failed')
        },
        destroy() {
          lifecycle.push('destroy:begin')
        },
      }),
    )
    await assert.rejects(() => new MysqlDatabaseDriver(startupPool as never).beginTransaction(), {
      message: 'begin failed',
    })

    let commitPool = createFakePool(
      createFakeConnection({
        async commit() {
          throw new Error('commit failed')
        },
        destroy() {
          lifecycle.push('destroy:commit')
        },
      }),
    )
    let commitDriver = new MysqlDatabaseDriver(commitPool as never)
    let commitToken = await commitDriver.beginTransaction()
    await assert.rejects(() => commitDriver.commitTransaction(commitToken), {
      message: 'commit failed',
    })

    let rollbackPool = createFakePool(
      createFakeConnection({
        async rollback() {
          throw new Error('rollback failed')
        },
        async end() {
          lifecycle.push('end:rollback')
        },
      }),
    )
    let rollbackDriver = new MysqlDatabaseDriver(rollbackPool as never)
    let rollbackToken = await rollbackDriver.beginTransaction()
    await assert.rejects(() => rollbackDriver.rollbackTransaction(rollbackToken), {
      message: 'rollback failed',
    })

    assert.deepEqual(lifecycle, ['destroy:begin', 'destroy:commit', 'end:rollback'])
  })

  it('applies transaction isolation level and read mode options', async () => {
    let lifecycle: string[] = []
    let connection = createFakeConnection({
      async query(text) {
        lifecycle.push(text)
        return [{ affectedRows: 0, insertId: undefined }, []]
      },
      async beginTransaction() {
        lifecycle.push('begin')
      },
      async commit() {
        lifecycle.push('commit')
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    await db.transaction(async () => undefined, {
      isolationLevel: 'serializable',
      readOnly: true,
    })
    await db.transaction(async () => undefined, { readOnly: false })

    assert.deepEqual(lifecycle, [
      'set transaction isolation level serializable',
      'set transaction read only',
      'begin',
      'commit',
      'set transaction read write',
      'begin',
      'commit',
    ])
  })

  it('supports savepoint lifecycle and escapes savepoint names', async () => {
    let statements: string[] = []
    let connection = createFakeConnection({
      async query(text) {
        statements.push(text)
        return [{ affectedRows: 0, insertId: undefined }, []]
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)
    let token = await driver.beginTransaction()

    await driver.createSavepoint(token, 'sp`0')
    await driver.rollbackToSavepoint(token, 'sp`0')
    await driver.releaseSavepoint(token, 'sp`0')
    await driver.commitTransaction(token)

    assert.deepEqual(statements, [
      'savepoint `sp``0`',
      'rollback to savepoint `sp``0`',
      'release savepoint `sp``0`',
    ])
  })

  it('throws for unknown transaction tokens', async () => {
    let driver = new MysqlDatabaseDriver(createFakeConnection() as never)
    let expected = { message: 'Unknown transaction token: tx_missing' }

    await assert.rejects(() => driver.commitTransaction({ id: 'tx_missing' }), expected)
    await assert.rejects(() => driver.rollbackTransaction({ id: 'tx_missing' }), expected)
    await assert.rejects(() => driver.createSavepoint({ id: 'tx_missing' }, 'sp'), expected)
  })

  it('short-circuits insertMany([]) with and without returning', async () => {
    let calls = 0
    let connection = createFakeConnection({
      async query() {
        calls += 1
        return [{ affectedRows: 0, insertId: undefined }, []]
      },
    })
    let driver = new MysqlDatabaseDriver(connection as never)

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
    assert.equal(calls, 0)
  })

  it('formats compiled queries with ilike, joins, cross-schema tables, dotted aliases, and inList', async () => {
    let statements: string[] = []
    let connection = createFakeConnection({
      async query(text) {
        statements.push(text)
        return [[{ count: '0' }], []]
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    await db.query(accounts).where(ilike('email', '%EXAMPLE%')).count()
    await db
      .query(accounts)
      .join(projects, eq(accounts.id, projects.account_id))
      .where(eq(accounts.email, 'accounts.email'))
      .count()
    await db.query(invoices).join(accounts, eq(accounts.id, invoices.account_id)).count()
    await db.query(accounts).select({ 'account.email': accounts.email }).all()
    await db
      .query(accounts)
      .where(inList('id', [1, 3]))
      .count()

    assert.deepEqual(statements, [
      "select count(*) as `count` from (select 1 from `accounts` where (lower(`email`) like lower('%EXAMPLE%'))) as `__dt_count`",
      "select count(*) as `count` from (select 1 from `accounts` inner join `projects` on `accounts`.`id` = `projects`.`account_id` where (`accounts`.`email` = 'accounts.email')) as `__dt_count`",
      'select count(*) as `count` from (select 1 from `billing`.`invoices` inner join `accounts` on `accounts`.`id` = `billing`.`invoices`.`account_id`) as `__dt_count`',
      'select `accounts`.`email` as `account.email` from `accounts`',
      'select count(*) as `count` from (select 1 from `accounts` where (`id` in (1, 3))) as `__dt_count`',
    ])
  })

  it('loads the inserted row for create({ returnRow: true }) without RETURNING support', async () => {
    let statements: string[] = []
    let connection = createFakeConnection({
      async query(text) {
        statements.push(text)

        if (statements.length === 1) {
          return [{ affectedRows: 1, insertId: 2 }, []]
        }

        if (statements.length === 2) {
          return [[{ id: 2, email: 'fallback@example.com' }], []]
        }

        throw new Error('unexpected query call')
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    let created = await db.create(accounts, { email: 'fallback@example.com' }, { returnRow: true })

    assert.deepEqual(created, { id: 2, email: 'fallback@example.com' })
    assert.deepEqual(statements, [
      "insert into `accounts` (`email`) values ('fallback@example.com')",
      'select * from `accounts` where ((`id` = 2)) limit 1',
    ])
  })

  it('decodes tinyint and bigint boolean columns returned by mysql2', async () => {
    let flags = table({
      name: 'flags',
      columns: { id: column.integer(), enabled: column.boolean() },
    })
    let connection = createFakeConnection({
      async query() {
        return [
          [
            { id: 1, enabled: 1 },
            { id: 2, enabled: 0 },
            { id: 3, enabled: 1n },
            { id: 4, enabled: 0n },
            { id: 5, enabled: null },
          ],
          [],
        ]
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    assert.deepEqual(await db.query(flags).all(), [
      { id: 1, enabled: true },
      { id: 2, enabled: false },
      { id: 3, enabled: true },
      { id: 4, enabled: false },
      { id: 5, enabled: null },
    ])
  })

  it('normalizes string, bigint, and numeric count results', async () => {
    let counts: unknown[] = ['3', 5n, 7]
    let connection = createFakeConnection({
      async query() {
        return [[{ count: counts.shift() }], []]
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    assert.equal(await db.query(accounts).count(), 3)
    assert.equal(await db.query(accounts).count(), 5)
    assert.equal(await db.query(accounts).count(), 7)
  })

  it('normalizes write headers and insertId across primary key shapes and write kinds', async () => {
    let headers: unknown[] = [
      0,
      { affectedRows: 1, insertId: 123 },
      { affectedRows: 1, insertId: 99 },
    ]
    let connection = createFakeConnection({
      async query() {
        return [headers.shift(), []]
      },
    })
    let db = new Database(new MysqlDatabaseDriver(connection as never))

    let nonObjectHeader = await db.query(accounts).insert({ id: 1, email: 'a@example.com' })
    assert.equal(nonObjectHeader.affectedRows, 0)
    assert.equal(nonObjectHeader.insertId, undefined)

    let compositePkInsert = await db.query(accountProjects).insert({
      account_id: 1,
      project_id: 2,
      email: 'team@example.com',
    })
    assert.equal(compositePkInsert.affectedRows, 1)
    assert.equal(compositePkInsert.insertId, undefined)

    let nonInsertWrite = await db.updateMany(
      accounts,
      { email: 'updated@example.com' },
      { where: { id: 1 } },
    )
    assert.equal(nonInsertWrite.affectedRows, 1)
    assert.equal(nonInsertWrite.insertId, undefined)
  })
})
