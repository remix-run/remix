import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'
import {
  and,
  between,
  column,
  eq,
  gt,
  gte,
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
import type { DataManipulationOperation, SqlStatement } from '@remix-run/data-table'

import { createRecordingDriver, TestDatabase } from '../../../data-table/test/recording-driver.ts'
import { compileMysqlOperation } from './sql-compiler.ts'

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

const invoices = table({
  name: 'billing.inv`oices',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
  },
})

async function captureOperation(
  run: (db: TestDatabase) => Promise<unknown>,
): Promise<DataManipulationOperation> {
  let operations: DataManipulationOperation[] = []
  let recording = createRecordingDriver({
    capabilities: {
      upsert: true,
      returning: false,
    },
    async execute(request) {
      operations.push(request.operation)
      return {}
    },
  })
  let db = new TestDatabase(recording.driver)

  await run(db)
  assert.equal(operations.length, 1)
  return operations[0]
}

async function compile(run: (db: TestDatabase) => Promise<unknown>): Promise<SqlStatement> {
  return compileMysqlOperation(await captureOperation(run))
}

describe('mysql sql-compiler', () => {
  describe('select statement', () => {
    it('compiles wildcard, aliases, distinct, and wildcard segment paths', async () => {
      assert.deepEqual(await compile((db) => db.query(accounts).all()), {
        text: 'select * from `accounts`',
        values: [],
      })

      assert.deepEqual(
        await compile((db) =>
          db
            .query(accounts)
            .select({
              accountId: accounts.id,
              accountEmail: accounts.email,
            })
            .all(),
        ),
        {
          text: 'select `accounts`.`id` as `accountId`, `accounts`.`email` as `accountEmail` from `accounts`',
          values: [],
        },
      )

      assert.deepEqual(
        await compile((db) => db.query(accounts).distinct().orderBy('id', 'desc').all()),
        {
          text: 'select distinct * from `accounts` order by `id` DESC',
          values: [],
        },
      )

      assert.deepEqual(
        compileMysqlOperation({
          kind: 'select',
          table: accounts,
          select: [{ column: 'accounts.*', alias: 'allColumns' }],
          joins: [],
          where: [],
          groupBy: [],
          having: [],
          orderBy: [],
          limit: undefined,
          offset: undefined,
          distinct: false,
        }),
        {
          text: 'select `accounts`.* as `allColumns` from `accounts`',
          values: [],
        },
      )
    })

    it('compiles inner, left, and right joins', async () => {
      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).join(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from `accounts` inner join `tasks` on `accounts`.`id` = `tasks`.`account_id`',
          values: [],
        },
      )

      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).leftJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from `accounts` left join `tasks` on `accounts`.`id` = `tasks`.`account_id`',
          values: [],
        },
      )

      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).rightJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from `accounts` right join `tasks` on `accounts`.`id` = `tasks`.`account_id`',
          values: [],
        },
      )
    })

    it('compiles where filters, comparison predicates, null checks, and boolean bindings', async () => {
      assert.deepEqual(
        await compile((db) => db.query(accounts).where({ status: 'enabled', deleted: true }).all()),
        {
          text: 'select * from `accounts` where ((`status` = ?) and (`deleted` = ?))',
          values: ['enabled', true],
        },
      )

      assert.deepEqual(await compile((db) => db.query(accounts).where({ status: null }).all()), {
        text: 'select * from `accounts` where ((`status` is null))',
        values: [],
      })

      assert.deepEqual(
        await compile((db) =>
          db
            .query(accounts)
            .where(ne('status', 'disabled'))
            .where(gt('id', 10))
            .where(gte('id', 1))
            .where(lt('id', 20))
            .where(lte('id', 30))
            .where(between('id', 2, 9))
            .where(like('email', '%@example.com'))
            .where(isNull(accounts.status))
            .where(notNull(accounts.email))
            .all(),
        ),
        {
          text: 'select * from `accounts` where (`status` <> ?) and (`id` > ?) and (`id` >= ?) and (`id` < ?) and (`id` <= ?) and (`id` between ? and ?) and (`email` like ?) and (`accounts`.`status` is null) and (`accounts`.`email` is not null)',
          values: ['disabled', 10, 1, 20, 30, 2, 9, '%@example.com'],
        },
      )
    })

    it('compiles list predicates and logical combinators', async () => {
      assert.deepEqual(
        await compile((db) =>
          db
            .query(accounts)
            .where(inList('id', [1, 2]))
            .where(inList('id', []))
            .where(notInList('id', [3, 4]))
            .all(),
        ),
        {
          text: 'select * from `accounts` where (`id` in (?, ?)) and (1 = 0) and (`id` not in (?, ?))',
          values: [1, 2, 3, 4],
        },
      )

      assert.deepEqual(
        await compile((db) =>
          db
            .query(accounts)
            .where(
              and(
                eq(accounts.id, 1),
                or(eq(accounts.status, 'enabled'), eq(accounts.status, 'disabled')),
              ),
            )
            .where(and())
            .where(or())
            .all(),
        ),
        {
          text: 'select * from `accounts` where ((`accounts`.`id` = ?) and ((`accounts`.`status` = ?) or (`accounts`.`status` = ?))) and (1 = 1) and (1 = 0)',
          values: [1, 'enabled', 'disabled'],
        },
      )
    })

    it('compiles group by, having, ordering, and pagination', async () => {
      assert.deepEqual(
        await compile((db) =>
          db
            .query(tasks)
            .groupBy(tasks.account_id)
            .having({ account_id: 20 })
            .orderBy('name', 'asc')
            .orderBy('id', 'desc')
            .offset(5)
            .limit(10)
            .all(),
        ),
        {
          text: 'select * from `tasks` group by `tasks`.`account_id` having ((`account_id` = ?)) order by `name` ASC, `id` DESC limit ? offset ?',
          values: [20, 10, 5],
        },
      )
    })

    it('escapes embedded backticks and schema-qualified identifiers', async () => {
      assert.deepEqual(
        await compile((db) =>
          db
            .query(invoices)
            .select({ 'inv`id': invoices.id })
            .join(accounts, eq(accounts.id, invoices.account_id))
            .all(),
        ),
        {
          text: 'select `billing`.`inv``oices`.`id` as `inv``id` from `billing`.`inv``oices` inner join `accounts` on `accounts`.`id` = `billing`.`inv``oices`.`account_id`',
          values: [],
        },
      )
    })

    it('rejects invalid order by directions', async () => {
      let operation = await captureOperation((db) =>
        db
          .query(accounts)
          .orderBy('id', 'ascending' as 'asc')
          .all(),
      )

      assert.throws(() => compileMysqlOperation(operation), {
        name: 'TypeError',
        message: 'Invalid order by direction: expected "asc" or "desc"',
      })
    })
  })

  describe('count and exists statements', () => {
    it('compiles count and exists queries', async () => {
      let expected = {
        text: 'select count(*) as `count` from (select 1 from `tasks` where ((`account_id` = ?))) as `__dt_count`',
        values: [1],
      }

      assert.deepEqual(
        await compile((db) => db.query(tasks).where({ account_id: 1 }).count()),
        expected,
      )
      assert.deepEqual(
        await compile((db) => db.query(tasks).where({ account_id: 1 }).exists()),
        expected,
      )
    })
  })

  describe('insert statements', () => {
    it('compiles single-row and default-values inserts', async () => {
      assert.deepEqual(
        await compile((db) =>
          db.create(accounts, {
            id: 1,
            email: 'info@remix.run',
            status: 'enabled',
          }),
        ),
        {
          text: 'insert into `accounts` (`id`, `email`, `status`) values (?, ?, ?)',
          values: [1, 'info@remix.run', 'enabled'],
        },
      )

      assert.deepEqual(await compile((db) => db.create(accounts, {})), {
        text: 'insert into `accounts` () values ()',
        values: [],
      })
    })

    it('compiles multi-row, sparse, default-only, and empty inserts', async () => {
      assert.deepEqual(
        await compile((db) =>
          db.createMany(accounts, [
            { id: 1, email: 'info@remix.run' },
            { id: 2, status: 'draft' },
          ]),
        ),
        {
          text: 'insert into `accounts` (`id`, `email`, `status`) values (?, ?, ?), (?, ?, ?)',
          values: [1, 'info@remix.run', null, 2, null, 'draft'],
        },
      )

      assert.deepEqual(
        compileMysqlOperation({
          kind: 'insertMany',
          table: accounts,
          values: [{}, {}],
        }),
        {
          text: 'insert into `accounts` () values ()',
          values: [],
        },
      )

      assert.deepEqual(await compile((db) => db.createMany(accounts, [])), {
        text: 'select 0 where 1 = 0',
        values: [],
      })
    })
  })

  describe('update and delete statements', () => {
    it('compiles update statements', async () => {
      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).where({ id: 1 }).update({
            email: 'info@remix.run',
            status: 'enabled',
          }),
        ),
        {
          text: 'update `accounts` set `email` = ?, `status` = ? where ((`id` = ?))',
          values: ['info@remix.run', 'enabled', 1],
        },
      )
    })

    it('compiles delete statements', async () => {
      assert.deepEqual(await compile((db) => db.delete(accounts, 10)), {
        text: 'delete from `accounts` where ((`id` = ?))',
        values: [10],
      })
    })
  })

  describe('upsert statements', () => {
    it('throws without values', async () => {
      let operation = await captureOperation((db) =>
        db.query(accounts).upsert({}, { conflictTarget: ['id'] }),
      )

      assert.throws(() => compileMysqlOperation(operation), {
        message: 'upsert requires at least one value',
      })
    })

    it('compiles upsert with explicit, omitted, and empty update columns', async () => {
      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).upsert(
            {
              status: 'enabled',
              email: 'info@remix.run',
            },
            {
              conflictTarget: ['id'],
              update: {
                email: 'contact@remix.run',
              },
            },
          ),
        ),
        {
          text: 'insert into `accounts` (`status`, `email`) values (?, ?) on duplicate key update `email` = ?',
          values: ['enabled', 'info@remix.run', 'contact@remix.run'],
        },
      )

      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).upsert(
            {
              status: 'enabled',
              email: 'info@remix.run',
            },
            {
              conflictTarget: ['id'],
            },
          ),
        ),
        {
          text: 'insert into `accounts` (`status`, `email`) values (?, ?) on duplicate key update `status` = ?, `email` = ?',
          values: ['enabled', 'info@remix.run', 'enabled', 'info@remix.run'],
        },
      )

      assert.deepEqual(
        await compile((db) =>
          db.query(accounts).upsert(
            {
              status: 'enabled',
              email: 'info@remix.run',
            },
            {
              conflictTarget: ['id'],
              update: {},
            },
          ),
        ),
        {
          text: 'insert into `accounts` (`status`, `email`) values (?, ?) on duplicate key update `id` = `id`',
          values: ['enabled', 'info@remix.run'],
        },
      )
    })
  })

  describe('raw statements', () => {
    it('passes through raw SQL and clones bound values', () => {
      let inputValues = [10, 'active']
      let compiled = compileMysqlOperation({
        kind: 'raw',
        sql: {
          text: 'select * from accounts where id = ? and status = ?',
          values: inputValues,
        },
      })

      assert.deepEqual(compiled, {
        text: 'select * from accounts where id = ? and status = ?',
        values: [10, 'active'],
      })
      assert.notEqual(compiled.values, inputValues)
    })
  })

  describe('error handling', () => {
    it('throws for unsupported statements and predicates', () => {
      assert.throws(() => compileMysqlOperation({ kind: 'unknown' } as never), {
        message: 'Unsupported operation kind',
      })

      assert.throws(
        () =>
          compileMysqlOperation({
            kind: 'select',
            table: accounts,
            select: '*',
            joins: [],
            where: [{ type: 'unknown' } as never],
            groupBy: [],
            having: [],
            orderBy: [],
            limit: undefined,
            offset: undefined,
            distinct: false,
          }),
        /Unsupported predicate/,
      )
    })
  })
})
