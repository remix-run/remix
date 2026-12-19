import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import {
  and,
  between,
  column,
  eq,
  gt,
  gte,
  ilike,
  inList,
  isNull,
  like,
  lt,
  lte,
  ne,
  notInList,
  notNull,
  or,
  table,
} from '@remix-run/data-table'
import type { DataManipulationOperation } from '@remix-run/data-table'

import { createRecordingDriver, TestDatabase } from '../../../data-table/test/recording-driver.ts'

import { compileSqliteOperation, quoteIdentifier } from './sql-compiler.ts'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
    email: column.text(),
    status: column.text(),
    deleted: column.boolean(),
  },
})

const tasks = table({
  name: 'tasks',
  columns: {
    id: column.integer(),
    name: column.text(),
    account_id: column.integer(),
  },
})

const memberships = table({
  name: 'memberships',
  columns: {
    account_id: column.integer(),
    team_id: column.integer(),
    role: column.text(),
  },
  primaryKey: ['account_id', 'team_id'],
})

let operations: DataManipulationOperation[] = []

const recording = createRecordingDriver({
  capabilities: {
    upsert: true,
    returning: true,
  },
  async execute(request) {
    operations.push(request.operation)

    if (request.operation.kind === 'select') {
      return { rows: [{ id: 1 }] }
    }

    if (request.operation.kind === 'insert' && request.operation.returning) {
      return { rows: [{ id: 10 }] }
    }

    return {}
  },
})

const db = new TestDatabase(recording.driver)

async function recordOperation(run: () => Promise<unknown>): Promise<DataManipulationOperation> {
  operations = []
  await run()
  assert.equal(operations.length, 1)
  return operations[0]
}

async function assertQuerySql(
  run: () => Promise<unknown>,
  text: string,
  values: unknown[] = [],
): Promise<void> {
  assert.deepEqual(compileSqliteOperation(await recordOperation(run)), { text, values })
}

describe('sqlite sql-compiler', () => {
  it('quotes identifiers and escapes embedded double quotes', () => {
    assert.equal(quoteIdentifier('accounts'), '"accounts"')
    assert.equal(quoteIdentifier('bad"name'), '"bad""name"')
  })

  describe('select statement', () => {
    it('compiles wildcard, distinct, aliased selections, and joins', async () => {
      await assertQuerySql(() => db.query(accounts).all(), 'select * from "accounts"')
      await assertQuerySql(
        () => db.query(accounts).distinct().all(),
        'select distinct * from "accounts"',
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .select({ accountId: accounts.id, 'account.email': accounts.email })
            .all(),
        'select "accounts"."id" as "accountId", "accounts"."email" as "account.email" from "accounts"',
      )
      await assertQuerySql(
        () => db.query(accounts).join(tasks, eq(accounts.id, tasks.account_id)).all(),
        'select * from "accounts" inner join "tasks" on "accounts"."id" = "tasks"."account_id"',
      )
      await assertQuerySql(
        () => db.query(accounts).leftJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        'select * from "accounts" left join "tasks" on "accounts"."id" = "tasks"."account_id"',
      )
      await assertQuerySql(
        () => db.query(accounts).rightJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        'select * from "accounts" right join "tasks" on "accounts"."id" = "tasks"."account_id"',
      )
    })

    it('compiles comparison and null predicates', async () => {
      await assertQuerySql(
        () => db.query(accounts).where({}).all(),
        'select * from "accounts" where (1 = 1)',
      )
      await assertQuerySql(
        () => db.query(accounts).where({ status: 'enabled' }).all(),
        'select * from "accounts" where (("status" = ?))',
        ['enabled'],
      )
      await assertQuerySql(
        () => db.query(accounts).where({ status: null }).all(),
        'select * from "accounts" where (("status" is null))',
      )
      await assertQuerySql(
        () => db.query(accounts).where({ status: undefined }).all(),
        'select * from "accounts" where (("status" is null))',
      )
      await assertQuerySql(
        () => db.query(accounts).where(ne('status', 'enabled')).all(),
        'select * from "accounts" where ("status" <> ?)',
        ['enabled'],
      )
      await assertQuerySql(
        () => db.query(accounts).where(ne('status', null)).all(),
        'select * from "accounts" where ("status" is not null)',
      )
      await assertQuerySql(
        () => db.query(accounts).where(ne('status', undefined)).all(),
        'select * from "accounts" where ("status" is not null)',
      )
      await assertQuerySql(
        () => db.query(accounts).where(gt('id', 100)).all(),
        'select * from "accounts" where ("id" > ?)',
        [100],
      )
      await assertQuerySql(
        () => db.query(accounts).where(gte('id', 100)).all(),
        'select * from "accounts" where ("id" >= ?)',
        [100],
      )
      await assertQuerySql(
        () => db.query(accounts).where(lt('id', 100)).all(),
        'select * from "accounts" where ("id" < ?)',
        [100],
      )
      await assertQuerySql(
        () => db.query(accounts).where(lte('id', 100)).all(),
        'select * from "accounts" where ("id" <= ?)',
        [100],
      )
      await assertQuerySql(
        () => db.query(accounts).where(isNull(accounts.status)).all(),
        'select * from "accounts" where ("accounts"."status" is null)',
      )
      await assertQuerySql(
        () => db.query(accounts).where(notNull(accounts.status)).all(),
        'select * from "accounts" where ("accounts"."status" is not null)',
      )
    })

    it('compiles list, range, pattern, and boolean predicates', async () => {
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(inList('id', [100, 101]))
            .all(),
        'select * from "accounts" where ("id" in (?, ?))',
        [100, 101],
      )
      await assertQuerySql(
        () => db.query(accounts).where(inList('id', [])).all(),
        'select * from "accounts" where (1 = 0)',
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(notInList('id', [100, 101]))
            .all(),
        'select * from "accounts" where ("id" not in (?, ?))',
        [100, 101],
      )
      await assertQuerySql(
        () => db.query(accounts).where(notInList('id', [])).all(),
        'select * from "accounts" where (1 = 1)',
      )
      await assertQuerySql(
        () => db.query(accounts).where(like('status', 'ena')).all(),
        'select * from "accounts" where ("status" like ?)',
        ['ena'],
      )
      await assertQuerySql(
        () => db.query(accounts).where(ilike('status', 'EnA')).all(),
        'select * from "accounts" where (lower("status") like lower(?))',
        ['EnA'],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(between(accounts.id, 20, 50))
            .all(),
        'select * from "accounts" where ("accounts"."id" between ? and ?)',
        [20, 50],
      )
      await assertQuerySql(
        () => db.query(accounts).where({ deleted: true }).all(),
        'select * from "accounts" where (("deleted" = ?))',
        [1],
      )
      await assertQuerySql(
        () => db.query(accounts).where({ deleted: false }).all(),
        'select * from "accounts" where (("deleted" = ?))',
        [0],
      )
    })

    it('compiles logical predicate composition', async () => {
      await assertQuerySql(
        () => db.query(accounts).where({ status: 'enabled' }).where(gt(accounts.id, 10)).all(),
        'select * from "accounts" where (("status" = ?)) and ("accounts"."id" > ?)',
        ['enabled', 10],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(or(eq(accounts.status, 'enabled'), eq(accounts.status, 'disabled')))
            .all(),
        'select * from "accounts" where (("accounts"."status" = ?) or ("accounts"."status" = ?))',
        ['enabled', 'disabled'],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(or({ status: 'enabled' }, { email: 'admin@example.com' }))
            .all(),
        'select * from "accounts" where ((("status" = ?)) or (("email" = ?)))',
        ['enabled', 'admin@example.com'],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .where(
              and(
                eq(accounts.id, 1),
                or(eq(accounts.status, 'enabled'), eq(accounts.status, 'disabled')),
              ),
            )
            .all(),
        'select * from "accounts" where (("accounts"."id" = ?) and (("accounts"."status" = ?) or ("accounts"."status" = ?)))',
        [1, 'enabled', 'disabled'],
      )
    })

    it('compiles groupBy, having, ordering, and pagination', async () => {
      await assertQuerySql(
        () => db.query(tasks).groupBy(tasks.account_id).having({ account_id: 20 }).all(),
        'select * from "tasks" group by "tasks"."account_id" having (("account_id" = ?))',
        [20],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .orderBy('email', 'asc')
            .orderBy('id', 'desc')
            .offset(5)
            .limit(10)
            .all(),
        'select * from "accounts" order by "email" ASC, "id" DESC limit ? offset ?',
        [10, 5],
      )
    })

    it('rejects invalid order by directions', async () => {
      let operation = await recordOperation(() =>
        db
          .query(accounts)
          .orderBy('id', 'ascending' as 'asc')
          .all(),
      )

      assert.throws(() => compileSqliteOperation(operation), {
        name: 'TypeError',
        message: 'Invalid order by direction: expected "asc" or "desc"',
      })
    })
  })

  describe('count and exists statements', () => {
    it('compiles count and exists wrapped in a subquery', async () => {
      await assertQuerySql(
        () =>
          db
            .query(tasks)
            .join(accounts, eq(tasks.account_id, accounts.id))
            .where({ account_id: 1 })
            .groupBy(tasks.account_id)
            .having({ account_id: 1 })
            .count(),
        'select count(*) as "count" from (select 1 from "tasks" inner join "accounts" on "tasks"."account_id" = "accounts"."id" where (("account_id" = ?)) group by "tasks"."account_id" having (("account_id" = ?))) as "__dt_count"',
        [1, 1],
      )
      await assertQuerySql(
        () => db.query(tasks).where({ account_id: 1 }).exists(),
        'select count(*) as "count" from (select 1 from "tasks" where (("account_id" = ?))) as "__dt_count"',
        [1],
      )
    })
  })

  describe('insert statement', () => {
    it('compiles single-row inserts with values, returning, and default values', async () => {
      await assertQuerySql(
        () => db.create(accounts, { id: 1, email: 'info@remix.run', status: 'enabled' }),
        'insert into "accounts" ("id", "email", "status") values (?, ?, ?)',
        [1, 'info@remix.run', 'enabled'],
      )
      await assertQuerySql(
        () =>
          db.create(
            accounts,
            { id: 1, email: 'info@remix.run', status: 'enabled' },
            { returnRow: true },
          ),
        'insert into "accounts" ("id", "email", "status") values (?, ?, ?) returning *',
        [1, 'info@remix.run', 'enabled'],
      )
      await assertQuerySql(() => db.create(accounts, {}), 'insert into "accounts" default values')
      assert.deepEqual(
        compileSqliteOperation({ kind: 'insert', table: accounts, values: {}, returning: ['id'] }),
        { text: 'insert into "accounts" default values returning "id"', values: [] },
      )
    })

    it('compiles multi-row inserts, missing columns, default values, and empty lists', async () => {
      await assertQuerySql(
        () =>
          db.createMany(accounts, [
            { id: 1, email: 'info@remix.run', status: 'enabled' },
            { id: 2, email: 'contact@remix.run', status: 'draft' },
          ]),
        'insert into "accounts" ("id", "email", "status") values (?, ?, ?), (?, ?, ?)',
        [1, 'info@remix.run', 'enabled', 2, 'contact@remix.run', 'draft'],
      )
      assert.deepEqual(
        compileSqliteOperation({
          kind: 'insertMany',
          table: accounts,
          values: [{ id: 1, email: 'info@remix.run' }, { id: 2 }],
        }),
        {
          text: 'insert into "accounts" ("id", "email") values (?, ?), (?, ?)',
          values: [1, 'info@remix.run', 2, null],
        },
      )
      assert.deepEqual(
        compileSqliteOperation({ kind: 'insertMany', table: accounts, values: [{}, {}] }),
        { text: 'insert into "accounts" default values', values: [] },
      )
      await assertQuerySql(() => db.createMany(accounts, []), 'select 0 where 1 = 0')
    })
  })

  describe('update and delete statements', () => {
    it('compiles updates with where and returning clauses', async () => {
      await assertQuerySql(
        () =>
          db.query(accounts).where({ id: 1 }).update({
            email: 'info@remix.run',
            status: 'enabled',
          }),
        'update "accounts" set "email" = ?, "status" = ? where (("id" = ?))',
        ['info@remix.run', 'enabled', 1],
      )
      await assertQuerySql(
        () =>
          db.updateMany(
            accounts,
            { email: 'info@remix.run', status: 'enabled' },
            { where: { status: 'disabled' } },
          ),
        'update "accounts" set "email" = ?, "status" = ? where (("status" = ?))',
        ['info@remix.run', 'enabled', 'disabled'],
      )
      assert.deepEqual(
        compileSqliteOperation({
          kind: 'update',
          table: accounts,
          changes: { status: 'inactive' },
          where: [],
          returning: ['id', 'status'],
        }),
        {
          text: 'update "accounts" set "status" = ? returning "id", "status"',
          values: ['inactive'],
        },
      )
    })

    it('compiles deletes with where and returning clauses', async () => {
      await assertQuerySql(
        () => db.delete(accounts, 10),
        'delete from "accounts" where (("id" = ?))',
        [10],
      )
      await assertQuerySql(
        () => db.deleteMany(accounts, { where: { status: 'enabled' } }),
        'delete from "accounts" where (("status" = ?))',
        ['enabled'],
      )
      assert.deepEqual(
        compileSqliteOperation({ kind: 'delete', table: accounts, where: [], returning: '*' }),
        { text: 'delete from "accounts" returning *', values: [] },
      )
    })
  })

  describe('upsert statement', () => {
    it('compiles default conflict target, explicit updates, do nothing, and returning', async () => {
      assert.deepEqual(
        compileSqliteOperation({
          kind: 'upsert',
          table: accounts,
          values: { id: 1, email: 'info@remix.run' },
        }),
        {
          text: 'insert into "accounts" ("id", "email") values (?, ?) on conflict ("id") do update set "id" = ?, "email" = ?',
          values: [1, 'info@remix.run', 1, 'info@remix.run'],
        },
      )
      assert.deepEqual(
        compileSqliteOperation({
          kind: 'upsert',
          table: memberships,
          values: { account_id: 1, team_id: 2, role: 'admin' },
          returning: ['role'],
        }),
        {
          text: 'insert into "memberships" ("account_id", "team_id", "role") values (?, ?, ?) on conflict ("account_id", "team_id") do update set "account_id" = ?, "team_id" = ?, "role" = ? returning "role"',
          values: [1, 2, 'admin', 1, 2, 'admin'],
        },
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .upsert(
              { status: 'enabled', email: 'info@remix.run' },
              { conflictTarget: ['id'], update: { email: 'contact@remix.run' } },
            ),
        'insert into "accounts" ("status", "email") values (?, ?) on conflict ("id") do update set "email" = ?',
        ['enabled', 'info@remix.run', 'contact@remix.run'],
      )
      await assertQuerySql(
        () =>
          db
            .query(accounts)
            .upsert(
              { status: 'enabled', email: 'info@remix.run' },
              { conflictTarget: ['id'], update: {} },
            ),
        'insert into "accounts" ("status", "email") values (?, ?) on conflict ("id") do nothing',
        ['enabled', 'info@remix.run'],
      )
    })

    it('throws when upsert has no values', async () => {
      let operation = await recordOperation(() =>
        db.query(accounts).upsert({}, { conflictTarget: ['id'] }),
      )

      assert.throws(() => compileSqliteOperation(operation), {
        message: 'upsert requires at least one value',
      })
    })
  })

  describe('raw and unsupported statements', () => {
    it('passes raw statements through and clones the values array', () => {
      let values = [10]
      let compiled = compileSqliteOperation({
        kind: 'raw',
        sql: { text: 'select * from accounts where id = ?', values },
      })

      assert.deepEqual(compiled, { text: 'select * from accounts where id = ?', values: [10] })
      assert.notEqual(compiled.values, values)
    })

    it('throws for unsupported operation kinds', () => {
      assert.throws(
        () => compileSqliteOperation({ kind: 'unknown' } as unknown as DataManipulationOperation),
        { message: 'Unsupported operation kind' },
      )
    })
  })
})
