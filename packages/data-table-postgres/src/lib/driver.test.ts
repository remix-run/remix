import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import { column, Database, sql, table } from '@remix-run/data-table'
import pg from 'pg'

import { PostgresDatabaseDriver } from './driver.ts'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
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

type RecordedStatement = {
  text: string
  values: unknown[] | undefined
}

type QueryResult = {
  rows: unknown[]
  rowCount: number | null
}

function createFakeClient(
  options: {
    onQuery?: (text: string, values?: unknown[]) => QueryResult | Promise<QueryResult>
    withRelease?: boolean
    withConnect?: boolean
  } = {},
) {
  let statements: RecordedStatement[] = []
  let releaseArgs: unknown[][] = []
  let endCalls = 0

  let client: Record<string, unknown> = {
    async query(text: string, values?: unknown[]) {
      statements.push({ text, values })
      if (options.onQuery) {
        return options.onQuery(text, values)
      }
      return { rows: [], rowCount: 0 }
    },
    async end() {
      endCalls += 1
    },
  }

  if (options.withRelease) {
    client.release = (...args: unknown[]) => {
      releaseArgs.push(args)
    }
  }

  if (options.withConnect) {
    client.connect = async () => {
      throw new Error('reserved clients must not reconnect')
    }
  }

  return {
    client,
    statements,
    releaseArgs,
    get endCalls() {
      return endCalls
    },
  }
}

function createFakePool(
  connectClient?: Record<string, unknown>,
  options: {
    allowPoolQuery?: boolean
    onConnect?: () => void
  } = {},
) {
  let poolQueries: RecordedStatement[] = []
  let connectCalls = 0
  let endCalls = 0

  let pool = {
    async query(text: string, values?: unknown[]) {
      if (!options.allowPoolQuery) {
        throw new Error('unexpected pool query: ' + text)
      }
      poolQueries.push({ text, values })
      return { rows: [], rowCount: 0 }
    },
    async connect() {
      connectCalls += 1
      options.onConnect?.()
      if (!connectClient) {
        throw new Error('unexpected pool connect')
      }
      return connectClient
    },
    async end() {
      endCalls += 1
    },
  }

  return {
    pool,
    poolQueries,
    get connectCalls() {
      return connectCalls
    },
    get endCalls() {
      return endCalls
    },
  }
}

describe('postgres driver', () => {
  describe('capabilities', () => {
    it('reports concurrent queries for a pool and not for a single client', () => {
      let pooled = new PostgresDatabaseDriver(createFakePool().pool as never)
      let single = new PostgresDatabaseDriver(createFakeClient().client as never)

      assert.equal(pooled.capabilities.concurrentQueries, true)
      assert.equal(single.capabilities.concurrentQueries, false)
    })
  })

  describe('migration lock', () => {
    it('runs migration work on the pool connection that owns the lock', async () => {
      let reserved = createFakeClient({
        withRelease: true,
        withConnect: true,
        onQuery(text) {
          return {
            rows: text.includes('pg_advisory_unlock') ? [{ released: true }] : [],
            rowCount: 0,
          }
        },
      })
      let { pool } = createFakePool(reserved.client)
      let driver = new PostgresDatabaseDriver(pool as never)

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
      assert.deepEqual(reserved.statements, [
        { text: 'set lock_timeout to 60000', values: undefined },
        { text: 'select pg_advisory_lock(hashtext($1))', values: ['app_migrations'] },
        { text: 'set lock_timeout to default', values: undefined },
        { text: 'create table users (id integer)', values: undefined },
        { text: 'begin', values: undefined },
        { text: 'insert into users values (1)', values: undefined },
        { text: 'commit', values: undefined },
        {
          text: 'select pg_advisory_unlock(hashtext($1)) as "released"',
          values: ['app_migrations'],
        },
      ])
      assert.deepEqual(reserved.releaseArgs, [[]])
    })

    it('rejects a failed migration lock acquisition, resets lock_timeout, and destroys the pooled connection', async () => {
      let lockError = new Error('canceling statement due to lock timeout')
      let callbackCalls = 0
      let reserved = createFakeClient({
        withRelease: true,
        onQuery(text) {
          if (text.includes('pg_advisory_lock')) {
            throw lockError
          }
          return { rows: [], rowCount: 0 }
        },
      })
      let { pool } = createFakePool(reserved.client)
      let driver = new PostgresDatabaseDriver(pool as never)

      let thrown: unknown
      await assert.rejects(
        () =>
          driver.withMigrationLock('app_migrations', async () => {
            callbackCalls += 1
          }),
        (error: unknown) => {
          thrown = error
          return (
            error instanceof Error &&
            error.message === 'Postgres migration lock could not be acquired' &&
            error.cause === lockError
          )
        },
      )

      assert.equal(callbackCalls, 0)
      assert.deepEqual(
        reserved.statements.map((statement) => statement.text),
        [
          'set lock_timeout to 60000',
          'select pg_advisory_lock(hashtext($1))',
          'set lock_timeout to default',
        ],
      )
      assert.deepEqual(reserved.releaseArgs, [[thrown]])
    })

    it('destroys the reserved connection when migration work fails', async () => {
      let migrationError = new Error('migration failed')
      let reserved = createFakeClient({
        withRelease: true,
        onQuery(text) {
          return {
            rows: text.includes('pg_advisory_unlock') ? [{ released: true }] : [],
            rowCount: 0,
          }
        },
      })
      let { pool } = createFakePool(reserved.client)
      let driver = new PostgresDatabaseDriver(pool as never)

      await assert.rejects(
        () =>
          driver.withMigrationLock('app_migrations', async () => {
            throw migrationError
          }),
        (error: unknown) => error === migrationError,
      )

      assert.equal(
        reserved.statements.at(-1)?.text,
        'select pg_advisory_unlock(hashtext($1)) as "released"',
      )
      assert.deepEqual(reserved.releaseArgs, [[migrationError]])
    })

    it('runs migration work directly on client-backed connections', async () => {
      let fake = createFakeClient({
        onQuery(text) {
          return {
            rows: text.includes('pg_advisory_unlock') ? [{ released: true }] : [],
            rowCount: 0,
          }
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)

      let result = await driver.withMigrationLock('app_migrations', async (lockedDriver) => {
        assert.equal(lockedDriver, driver)
        return 'done'
      })

      assert.equal(result, 'done')
      assert.deepEqual(fake.statements, [
        { text: 'set lock_timeout to 60000', values: undefined },
        { text: 'select pg_advisory_lock(hashtext($1))', values: ['app_migrations'] },
        { text: 'set lock_timeout to default', values: undefined },
        {
          text: 'select pg_advisory_unlock(hashtext($1)) as "released"',
          values: ['app_migrations'],
        },
      ])
    })

    it('serializes migration locks on the same driver', async () => {
      let lifecycle: string[] = []
      let signalFirstStarted: () => void = () => undefined
      let firstStarted = new Promise<void>((resolve) => {
        signalFirstStarted = resolve
      })
      let releaseFirst: () => void = () => undefined
      let firstCanFinish = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })
      let fake = createFakeClient({
        onQuery(text) {
          if (text.includes('pg_advisory_lock')) {
            lifecycle.push('lock')
          }
          if (text.includes('pg_advisory_unlock')) {
            lifecycle.push('unlock')
            return { rows: [{ released: true }], rowCount: 1 }
          }
          return { rows: [], rowCount: 0 }
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)

      let firstMigration = driver.withMigrationLock('app_migrations', async () => {
        lifecycle.push('first:start')
        signalFirstStarted()
        await firstCanFinish
        lifecycle.push('first:end')
      })
      let secondMigration = driver.withMigrationLock('app_migrations', async () => {
        lifecycle.push('second')
      })

      await firstStarted
      assert.deepEqual(lifecycle, ['lock', 'first:start'])

      releaseFirst()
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

    it('preserves migration errors when releasing the lock also fails', async () => {
      let migrationError = new Error('migration failed')
      let fake = createFakeClient({
        onQuery(text) {
          if (text.includes('pg_advisory_unlock')) {
            throw new Error('lock cleanup failed')
          }
          return { rows: [], rowCount: 0 }
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)

      await assert.rejects(
        () =>
          driver.withMigrationLock('app_migrations', async () => {
            throw migrationError
          }),
        (error: unknown) => error === migrationError,
      )
    })

    it('reports lock release failures after successful migration work and destroys pooled connections', async () => {
      let reserved = createFakeClient({
        withRelease: true,
        onQuery(text) {
          return {
            rows: text.includes('pg_advisory_unlock') ? [{ released: false }] : [],
            rowCount: 0,
          }
        },
      })
      let { pool } = createFakePool(reserved.client)
      let driver = new PostgresDatabaseDriver(pool as never)

      let thrown: unknown
      await assert.rejects(
        () => driver.withMigrationLock('app_migrations', async () => 'done'),
        (error: unknown) => {
          thrown = error
          return (
            error instanceof Error &&
            error.message === 'Postgres migration lock was not held by the reserved connection'
          )
        },
      )
      assert.deepEqual(reserved.releaseArgs, [[thrown]])
    })

    it('throws instead of deadlocking when migration work re-enters the lock', async () => {
      let fake = createFakeClient({
        onQuery(text) {
          return {
            rows: text.includes('pg_advisory_unlock') ? [{ released: true }] : [],
            rowCount: 0,
          }
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)

      await assert.rejects(
        () =>
          driver.withMigrationLock('app_migrations', () =>
            driver.withMigrationLock('app_migrations', async () => undefined),
          ),
        /Postgres migration lock is already held by this database/,
      )
    })
  })

  describe('wipe and close', () => {
    it('preserves caller-supplied pools on wipe() error and close()', async () => {
      let fakePool = createFakePool(undefined, { allowPoolQuery: true })
      let driver = new PostgresDatabaseDriver(fakePool.pool as never)

      await assert.rejects(
        () => driver.wipe(),
        /Postgres database wipe\(\) requires config-based construction/,
      )
      await driver.close()
      assert.equal(fakePool.endCalls, 0)
    })

    it('wipes connection-string configured databases through a maintenance client and replaces the pool', async (t) => {
      let pools: Array<ReturnType<typeof createFakePool>> = []
      let maintenanceConfig: unknown
      let maintenanceConnected = 0
      let maintenance = createFakeClient()
      maintenance.client.connect = async () => {
        maintenanceConnected += 1
      }

      t.mock.method(pg, 'Pool', function () {
        let nextPool = createFakePool(undefined, { allowPoolQuery: true })
        pools.push(nextPool)
        return nextPool.pool
      } as never)
      t.mock.method(pg, 'Client', function (config: unknown) {
        maintenanceConfig = config
        return maintenance.client
      } as never)

      let driver = new PostgresDatabaseDriver({
        connectionString: 'postgres://user:password@localhost/app',
      })

      await driver.wipe()

      assert.deepEqual(maintenanceConfig, {
        connectionString: 'postgres://user:password@localhost/postgres',
        database: 'postgres',
      })
      assert.equal(maintenanceConnected, 1)
      assert.equal(maintenance.endCalls, 1)
      assert.deepEqual(maintenance.statements, [
        {
          text: 'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
          values: ['app'],
        },
        { text: 'drop database if exists "app"', values: undefined },
        { text: 'create database "app" template "template0"', values: undefined },
      ])
      assert.equal(pools.length, 2)
      assert.equal(pools[0].endCalls, 1)
      assert.equal(pools[1].endCalls, 0)

      await driver.executeScript('select 1')
      assert.deepEqual(pools[1].poolQueries, [{ text: 'select 1', values: undefined }])
    })

    it('uses custom maintenanceDatabase and template, and switches maintenance DB when wiping it directly', async (t) => {
      let maintenanceConfigs: unknown[] = []
      let statements: RecordedStatement[] = []

      t.mock.method(pg, 'Pool', function () {
        return createFakePool(undefined, { allowPoolQuery: true }).pool
      } as never)
      t.mock.method(pg, 'Client', function (config: unknown) {
        maintenanceConfigs.push(config)
        let client = createFakeClient({
          onQuery(text, values) {
            statements.push({ text, values })
            return { rows: [], rowCount: 0 }
          },
        })
        client.client.connect = async () => {}
        return client.client
      } as never)

      let defaultTarget = new PostgresDatabaseDriver({ database: 'postgres' })
      await defaultTarget.wipe()

      let customTarget = new PostgresDatabaseDriver(
        { database: 'admin' },
        { maintenanceDatabase: 'admin', template: 'custom_tpl' },
      )
      await customTarget.wipe()

      assert.deepEqual(maintenanceConfigs, [
        { connectionString: undefined, database: 'template1' },
        { connectionString: undefined, database: 'postgres' },
      ])
      assert.equal(statements[2].text, 'create database "postgres" template "template0"')
      assert.equal(statements[5].text, 'create database "admin" template "custom_tpl"')
    })

    it('requires a resolvable database name for wipe() and falls back to PGDATABASE', async (t) => {
      let pools: Array<ReturnType<typeof createFakePool>> = []
      let maintenance = createFakeClient()
      maintenance.client.connect = async () => {}

      t.mock.method(pg, 'Pool', function () {
        let nextPool = createFakePool(undefined, { allowPoolQuery: true })
        pools.push(nextPool)
        return nextPool.pool
      } as never)
      t.mock.method(pg, 'Client', function () {
        return maintenance.client
      } as never)

      let previousEnv = process.env.PGDATABASE
      delete process.env.PGDATABASE

      try {
        let driver = new PostgresDatabaseDriver({ host: 'localhost', user: 'app' })

        await assert.rejects(
          () => driver.wipe(),
          /Postgres database config requires a database name/,
        )
        assert.equal(pools[0].endCalls, 0)

        process.env.PGDATABASE = 'env_db'
        await driver.wipe()

        assert.deepEqual(maintenance.statements, [
          {
            text: 'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
            values: ['env_db'],
          },
          { text: 'drop database if exists "env_db"', values: undefined },
          { text: 'create database "env_db" template "template0"', values: undefined },
        ])
      } finally {
        if (previousEnv === undefined) {
          delete process.env.PGDATABASE
        } else {
          process.env.PGDATABASE = previousEnv
        }
      }
    })

    it('keeps the pool usable on invalid maintenance URL and restores the pool when wipe fails', async (t) => {
      let pools: Array<ReturnType<typeof createFakePool>> = []
      let maintenance = createFakeClient({
        onQuery(text) {
          if (text.startsWith('drop database')) {
            throw new Error('drop failed')
          }
          return { rows: [], rowCount: 0 }
        },
      })
      maintenance.client.connect = async () => {}

      t.mock.method(pg, 'Pool', function () {
        let nextPool = createFakePool(undefined, { allowPoolQuery: true })
        pools.push(nextPool)
        return nextPool.pool
      } as never)
      t.mock.method(pg, 'Client', function () {
        return maintenance.client
      } as never)

      let invalidUrlDriver = new PostgresDatabaseDriver({
        connectionString: 'not a valid url',
        database: 'app',
      })

      await assert.rejects(
        () => invalidUrlDriver.wipe(),
        /Postgres connection string must be a valid URL to resolve the maintenance database/,
      )
      assert.equal(pools[0].endCalls, 0)
      await invalidUrlDriver.executeScript('select 1')
      assert.deepEqual(pools[0].poolQueries, [{ text: 'select 1', values: undefined }])

      let failingWipeDriver = new PostgresDatabaseDriver({ database: 'app' })
      await assert.rejects(() => failingWipeDriver.wipe(), /drop failed/)
      assert.equal(maintenance.endCalls, 1)
      await failingWipeDriver.executeScript('select 2')
      assert.deepEqual(pools.at(-1)?.poolQueries, [{ text: 'select 2', values: undefined }])
    })

    it('closes config-backed pools idempotently and rejects close/wipe with open transactions', async (t) => {
      let reserved = createFakeClient({ withRelease: true })
      let fakePool = createFakePool(reserved.client, { allowPoolQuery: true })

      t.mock.method(pg, 'Pool', function () {
        return fakePool.pool
      } as never)

      let driver = new PostgresDatabaseDriver({ database: 'app' })
      let token = await driver.beginTransaction()

      await assert.rejects(
        () => driver.close(),
        /Postgres database cannot close while transactions are open/,
      )
      await assert.rejects(
        () => driver.wipe(),
        /Postgres database cannot wipe while transactions are open/,
      )
      assert.equal(fakePool.endCalls, 0)

      await driver.commitTransaction(token)
      await driver.close()
      await driver.close()
      assert.equal(fakePool.endCalls, 1)
    })
  })

  describe('introspection', () => {
    it('checks table and column existence and normalizes boolean and string results', async () => {
      let responses: QueryResult[] = [
        { rows: [{ exists: true }], rowCount: 1 },
        { rows: [{ exists: 't' }], rowCount: 1 },
        { rows: [{ exists: false }], rowCount: 1 },
        { rows: [], rowCount: 0 },
      ]
      let fake = createFakeClient({
        onQuery() {
          return responses.shift()!
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)

      assert.equal(await driver.hasTable({ schema: 'app', name: 'users' }), true)
      assert.equal(await driver.hasColumn({ schema: 'app', name: 'users' }, 'email'), true)
      assert.equal(await driver.hasTable({ name: 'missing' }), false)
      assert.equal(await driver.hasColumn({ name: 'users' }, 'missing'), false)

      assert.deepEqual(fake.statements, [
        { text: 'select to_regclass($1) is not null as "exists"', values: ['"app"."users"'] },
        {
          text: 'select exists (select 1 from pg_attribute where attrelid = to_regclass($1) and attname = $2 and attnum > 0 and not attisdropped) as "exists"',
          values: ['"app"."users"', 'email'],
        },
        { text: 'select to_regclass($1) is not null as "exists"', values: ['"missing"'] },
        {
          text: 'select exists (select 1 from pg_attribute where attrelid = to_regclass($1) and attname = $2 and attnum > 0 and not attisdropped) as "exists"',
          values: ['"users"', 'missing'],
        },
      ])
    })

    it('routes introspection through transaction clients when a token is provided', async () => {
      let transactionClient = createFakeClient({
        withRelease: true,
        onQuery() {
          return { rows: [{ exists: true }], rowCount: 1 }
        },
      })
      let fakePool = createFakePool(transactionClient.client)
      let driver = new PostgresDatabaseDriver(fakePool.pool as never)
      let token = await driver.beginTransaction()

      assert.equal(await driver.hasTable({ name: 'users' }, token), true)
      assert.equal(await driver.hasColumn({ name: 'users' }, 'email', token), true)
      await driver.commitTransaction(token)

      assert.deepEqual(transactionClient.statements, [
        { text: 'begin', values: undefined },
        { text: 'select to_regclass($1) is not null as "exists"', values: ['"users"'] },
        {
          text: 'select exists (select 1 from pg_attribute where attrelid = to_regclass($1) and attname = $2 and attnum > 0 and not attisdropped) as "exists"',
          values: ['"users"', 'email'],
        },
        { text: 'commit', values: undefined },
      ])
    })
  })

  describe('execution and normalization', () => {
    it('compiles operations through compileSql()', () => {
      let driver = new PostgresDatabaseDriver(createFakeClient().client as never)

      assert.deepEqual(
        driver.compileSql({
          kind: 'raw',
          sql: { text: 'select * from accounts where id = ?', values: [42] },
        }),
        [{ text: 'select * from accounts where id = $1', values: [42] }],
      )
    })

    it('short-circuits insertMany([]) with and without returning', async () => {
      let fake = createFakeClient()
      let driver = new PostgresDatabaseDriver(fake.client as never)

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
        { affectedRows: 0, insertId: undefined, rows: [] },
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
        { affectedRows: 0, insertId: undefined, rows: undefined },
      )

      assert.equal(fake.statements.length, 0)
    })

    it('converts raw sql placeholders and normalizes string, bigint, and fallback count rows', async () => {
      let responses: QueryResult[] = [
        { rows: [{ count: '2' }], rowCount: 1 },
        { rows: [{ count: 5n }], rowCount: 1 },
        { rows: [1, null, { count: 'oops' }], rowCount: 3 },
        { rows: [], rowCount: 0 },
      ]
      let fake = createFakeClient({
        onQuery() {
          return responses.shift()!
        },
      })
      let db = new Database(new PostgresDatabaseDriver(fake.client as never))

      assert.equal(await db.query(accounts).count(), 2)
      assert.equal(await db.query(accounts).count(), 5)
      assert.equal(await db.query(accounts).count(), 3)
      await db.exec(sql`select * from accounts where id = ${42}`)

      assert.deepEqual(fake.statements[3], {
        text: 'select * from accounts where id = $1',
        values: [42],
      })
    })

    it('normalizes affectedRows and insertId for writes, composite keys, reads, and raw queries', async () => {
      let responses: QueryResult[] = [
        { rows: [{ id: 1, email: 'a@example.com' }], rowCount: null },
        {
          rows: [
            { id: 10, email: 'a@example.com' },
            { id: 11, email: 'b@example.com' },
          ],
          rowCount: 2,
        },
        { rows: [{ account_id: 1, project_id: 2, email: 'team@example.com' }], rowCount: 1 },
        { rows: [{ id: 1, email: 'a@example.com' }], rowCount: 1 },
        { rows: [{ ok: true }], rowCount: null },
      ]
      let fake = createFakeClient({
        onQuery() {
          return responses.shift()!
        },
      })
      let driver = new PostgresDatabaseDriver(fake.client as never)
      let db = new Database(driver)

      let singleInsert = await db
        .query(accounts)
        .insert({ id: 1, email: 'a@example.com' }, { returning: '*' })
      assert.equal(singleInsert.affectedRows, 1)
      assert.equal(singleInsert.insertId, 1)

      let multiInsert = await driver.execute({
        operation: {
          kind: 'insertMany',
          table: accounts,
          values: [
            { id: 10, email: 'a@example.com' },
            { id: 11, email: 'b@example.com' },
          ],
          returning: '*',
        },
        transaction: undefined,
      })
      assert.equal(multiInsert.affectedRows, 2)
      assert.equal(multiInsert.insertId, 11)

      let compositeInsert = await db
        .query(accountProjects)
        .insert({ account_id: 1, project_id: 2, email: 'team@example.com' }, { returning: '*' })
      assert.equal(compositeInsert.affectedRows, 1)
      assert.equal(compositeInsert.insertId, undefined)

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
      assert.equal(selectResult.affectedRows, undefined)
      assert.equal(selectResult.insertId, undefined)

      let rawResult = await driver.execute({
        operation: {
          kind: 'raw',
          sql: { text: 'select 1', values: [] },
        },
        transaction: undefined,
      })
      assert.equal(rawResult.affectedRows, undefined)
      assert.deepEqual(rawResult.rows, [{ ok: true }])
    })

    it('executeScript forwards unparameterized SQL and routes through transactions when provided', async () => {
      let transactionClient = createFakeClient({ withRelease: true })
      let fakePool = createFakePool(transactionClient.client, { allowPoolQuery: true })
      let driver = new PostgresDatabaseDriver(fakePool.pool as never)

      await driver.executeScript('create table widgets (id int); insert into widgets values (1);')
      assert.deepEqual(fakePool.poolQueries, [
        {
          text: 'create table widgets (id int); insert into widgets values (1);',
          values: undefined,
        },
      ])

      let token = await driver.beginTransaction()
      await driver.executeScript('insert into widgets values (2);', token)
      await driver.commitTransaction(token)

      assert.deepEqual(transactionClient.statements, [
        { text: 'begin', values: undefined },
        { text: 'insert into widgets values (2);', values: undefined },
        { text: 'commit', values: undefined },
      ])
    })
  })

  describe('transactions and savepoints', () => {
    it('applies transaction isolationLevel and readOnly options', async () => {
      let fake = createFakeClient()
      let db = new Database(new PostgresDatabaseDriver(fake.client as never))

      await db.transaction(async () => undefined, {
        isolationLevel: 'serializable',
        readOnly: true,
      })
      await db.transaction(async () => undefined, { readOnly: false })

      assert.deepEqual(
        fake.statements.map((statement) => statement.text),
        [
          'begin',
          'set transaction isolation level serializable read only',
          'commit',
          'begin',
          'set transaction read write',
          'commit',
        ],
      )
    })

    it('uses savepoints for nested transactions and escapes savepoint names', async () => {
      let fake = createFakeClient()
      let driver = new PostgresDatabaseDriver(fake.client as never)
      let db = new Database(driver)

      await db.transaction(async (outerTransaction) => {
        await outerTransaction
          .transaction(async () => {
            throw new Error('Abort nested transaction')
          })
          .catch(() => undefined)
      })

      let token = await driver.beginTransaction()
      await driver.createSavepoint(token, 'sp"name')
      await driver.rollbackToSavepoint(token, 'sp"name')
      await driver.releaseSavepoint(token, 'sp"name')
      await driver.commitTransaction(token)

      assert.deepEqual(
        fake.statements.map((statement) => statement.text),
        [
          'begin',
          'savepoint "sp_0"',
          'rollback to savepoint "sp_0"',
          'release savepoint "sp_0"',
          'commit',
          'begin',
          'savepoint "sp""name"',
          'rollback to savepoint "sp""name"',
          'release savepoint "sp""name"',
          'commit',
        ],
      )
    })

    it('acquires and releases pooled clients on commit and rollback', async () => {
      let lifecycle: string[] = []
      let transactionClient = {
        async query(text: string) {
          lifecycle.push(text)
          return { rows: [], rowCount: 0 }
        },
        release() {
          lifecycle.push('release')
        },
      }
      let { pool } = createFakePool(transactionClient, {
        onConnect() {
          lifecycle.push('connect')
        },
      })
      let db = new Database(new PostgresDatabaseDriver(pool as never))

      await db.transaction(async () => undefined)
      await assert.rejects(
        () =>
          db.transaction(async () => {
            throw new Error('force rollback')
          }),
        /force rollback/,
      )

      assert.deepEqual(lifecycle, [
        'connect',
        'begin',
        'commit',
        'release',
        'connect',
        'begin',
        'rollback',
        'release',
      ])
    })

    it('supports pooled transactions when connect() clients omit release()', async () => {
      let lifecycle: string[] = []
      let transactionClient = {
        async query(text: string) {
          lifecycle.push(text)
          return { rows: [], rowCount: 0 }
        },
      }
      let { pool } = createFakePool(transactionClient, {
        onConnect() {
          lifecycle.push('connect')
        },
      })
      let db = new Database(new PostgresDatabaseDriver(pool as never))

      await db.transaction(async () => undefined)
      await assert.rejects(
        () =>
          db.transaction(async () => {
            throw new Error('force rollback')
          }),
        /force rollback/,
      )

      assert.deepEqual(lifecycle, ['connect', 'begin', 'commit', 'connect', 'begin', 'rollback'])
    })

    it('treats pg.Client instances as clients rather than pools during transactions', async (t) => {
      let client = new pg.Client()
      let statements: string[] = []

      t.mock.method(client, 'connect', async () => {
        throw new Error('pg.Client must not call connect() during transactions')
      })
      t.mock.method(client, 'query', (async (text: string) => {
        statements.push(text)
        return { rows: [], rowCount: 0 }
      }) as never)

      let driver = new PostgresDatabaseDriver(client)
      let token = await driver.beginTransaction()
      await driver.commitTransaction(token)

      assert.deepEqual(statements, ['begin', 'commit'])
    })

    it('destroys pooled clients and clears tokens when begin, commit, or rollback fails', async () => {
      let beginError = new Error('begin failed')
      let commitError = new Error('commit failed')
      let rollbackError = new Error('rollback failed')
      let failOn: 'begin' | 'commit' | 'rollback' = 'begin'

      let transactionClient = createFakeClient({
        withRelease: true,
        onQuery(text) {
          if (text === failOn) {
            if (failOn === 'begin') throw beginError
            if (failOn === 'commit') throw commitError
            throw rollbackError
          }
          return { rows: [], rowCount: 0 }
        },
      })
      let { pool } = createFakePool(transactionClient.client)
      let driver = new PostgresDatabaseDriver(pool as never)

      await assert.rejects(
        () => driver.beginTransaction(),
        (error: unknown) => error === beginError,
      )

      failOn = 'commit'
      let commitToken = await driver.beginTransaction()
      await assert.rejects(
        () => driver.commitTransaction(commitToken),
        (error: unknown) => error === commitError,
      )
      await assert.rejects(
        () => driver.commitTransaction(commitToken),
        new RegExp('Unknown transaction token: ' + commitToken.id),
      )

      failOn = 'rollback'
      let rollbackToken = await driver.beginTransaction()
      await assert.rejects(
        () => driver.rollbackTransaction(rollbackToken),
        (error: unknown) => error === rollbackError,
      )
      await assert.rejects(
        () => driver.rollbackTransaction(rollbackToken),
        new RegExp('Unknown transaction token: ' + rollbackToken.id),
      )

      assert.deepEqual(transactionClient.releaseArgs, [
        [beginError],
        [commitError],
        [rollbackError],
      ])
    })

    it('throws for unknown transaction tokens across transaction, savepoint, and execute methods', async () => {
      let driver = new PostgresDatabaseDriver(createFakeClient().client as never)
      let missing = { id: 'tx_missing' }

      await assert.rejects(
        () => driver.commitTransaction(missing),
        /Unknown transaction token: tx_missing/,
      )
      await assert.rejects(
        () => driver.rollbackTransaction(missing),
        /Unknown transaction token: tx_missing/,
      )
      await assert.rejects(
        () => driver.createSavepoint(missing, 'sp'),
        /Unknown transaction token: tx_missing/,
      )
      await assert.rejects(
        () => driver.rollbackToSavepoint(missing, 'sp'),
        /Unknown transaction token: tx_missing/,
      )
      await assert.rejects(
        () => driver.releaseSavepoint(missing, 'sp'),
        /Unknown transaction token: tx_missing/,
      )
      await assert.rejects(
        () =>
          driver.execute({
            operation: { kind: 'raw', sql: { text: 'select 1', values: [] } },
            transaction: missing,
          }),
        /Unknown transaction token: tx_missing/,
      )
    })
  })
})
