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
import type { DataManipulationOperation, SqlStatement } from '@remix-run/data-table'

import { createRecordingDriver, TestDatabase } from '../../../data-table/test/recording-driver.ts'
import { compilePostgresOperation, quoteIdentifier } from './sql-compiler.ts'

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
  name: 'billing.invoices',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
  },
})

let recordedOperations: DataManipulationOperation[] = []

const recording = createRecordingDriver({
  capabilities: {
    upsert: true,
    returning: true,
  },
  async execute(request) {
    recordedOperations.push(request.operation)
    return {}
  },
})

const db = new TestDatabase(recording.driver)

async function compile(run: () => Promise<unknown>): Promise<SqlStatement> {
  recordedOperations = []
  await run()
  assert.equal(recordedOperations.length, 1)
  return compilePostgresOperation(recordedOperations[0])
}

function compileRaw(text: string, values: unknown[] = []): SqlStatement {
  return compilePostgresOperation({
    kind: 'raw',
    sql: { text, values },
  })
}

describe('postgres sql-compiler', () => {
  describe('quoteIdentifier', () => {
    it('quotes identifiers and escapes embedded double quotes', () => {
      assert.equal(quoteIdentifier('accounts'), '"accounts"')
      assert.equal(quoteIdentifier('weird"name'), '"weird""name"')
    })
  })

  describe('select statement', () => {
    it('compiles wildcard, aliased, dotted-alias, and wildcard-segment selections', async () => {
      assert.deepEqual(await compile(() => db.query(accounts).all()), {
        text: 'select * from "accounts"',
        values: [],
      })

      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .select({
              accountId: accounts.id,
              'account.email': accounts.email,
            })
            .all(),
        ),
        {
          text: 'select "accounts"."id" as "accountId", "accounts"."email" as "account.email" from "accounts"',
          values: [],
        },
      )

      assert.deepEqual(
        compilePostgresOperation({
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
          text: 'select "accounts".* as "allColumns" from "accounts"',
          values: [],
        },
      )
    })

    it('compiles inner, left, right, and cross-schema joins', async () => {
      assert.deepEqual(
        await compile(() =>
          db.query(accounts).join(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from "accounts" inner join "tasks" on "accounts"."id" = "tasks"."account_id"',
          values: [],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db.query(accounts).leftJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from "accounts" left join "tasks" on "accounts"."id" = "tasks"."account_id"',
          values: [],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db.query(accounts).rightJoin(tasks, eq(accounts.id, tasks.account_id)).all(),
        ),
        {
          text: 'select * from "accounts" right join "tasks" on "accounts"."id" = "tasks"."account_id"',
          values: [],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db
            .query(invoices)
            .join(accounts, eq(accounts.id, invoices.account_id))
            .where(eq(accounts.email, 'accounts.email'))
            .all(),
        ),
        {
          text: 'select * from "billing"."invoices" inner join "accounts" on "accounts"."id" = "billing"."invoices"."account_id" where ("accounts"."email" = $1)',
          values: ['accounts.email'],
        },
      )
    })

    it('compiles object, null, boolean, and null-check where filters', async () => {
      assert.deepEqual(
        await compile(() => db.query(accounts).where({ status: 'enabled', deleted: true }).all()),
        {
          text: 'select * from "accounts" where (("status" = $1) and ("deleted" = $2))',
          values: ['enabled', true],
        },
      )

      assert.deepEqual(await compile(() => db.query(accounts).where({ status: null }).all()), {
        text: 'select * from "accounts" where (("status" is null))',
        values: [],
      })

      assert.deepEqual(
        await compile(() =>
          db.query(accounts).where(isNull(accounts.status)).where(notNull(accounts.email)).all(),
        ),
        {
          text: 'select * from "accounts" where ("accounts"."status" is null) and ("accounts"."email" is not null)',
          values: [],
        },
      )
    })

    it('compiles comparison and pattern predicates with sequential $n bindings', async () => {
      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .where(ne('status', 'disabled'))
            .where(gt('id', 10))
            .where(gte('id', 1))
            .where(lt('id', 20))
            .where(lte('id', 30))
            .where(between('id', 2, 9))
            .where(like('email', '%@example.com'))
            .where(ilike('email', '%@example.com'))
            .all(),
        ),
        {
          text: 'select * from "accounts" where ("status" <> $1) and ("id" > $2) and ("id" >= $3) and ("id" < $4) and ("id" <= $5) and ("id" between $6 and $7) and ("email" like $8) and ("email" ilike $9)',
          values: ['disabled', 10, 1, 20, 30, 2, 9, '%@example.com', '%@example.com'],
        },
      )
    })

    it('compiles inList, empty inList, and notInList predicates', async () => {
      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .where(inList('id', [1, 2]))
            .where(notInList('id', [3, 4]))
            .all(),
        ),
        {
          text: 'select * from "accounts" where ("id" in ($1, $2)) and ("id" not in ($3, $4))',
          values: [1, 2, 3, 4],
        },
      )

      assert.deepEqual(await compile(() => db.query(accounts).where(inList('id', [])).all()), {
        text: 'select * from "accounts" where (1 = 0)',
        values: [],
      })
    })

    it('compiles nested and empty logical combinators', async () => {
      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .where(
              and(
                eq(accounts.id, 1),
                or(eq(accounts.status, 'enabled'), eq(accounts.status, 'disabled')),
              ),
            )
            .all(),
        ),
        {
          text: 'select * from "accounts" where (("accounts"."id" = $1) and (("accounts"."status" = $2) or ("accounts"."status" = $3)))',
          values: [1, 'enabled', 'disabled'],
        },
      )

      assert.deepEqual(await compile(() => db.query(accounts).where(and()).where(or()).all()), {
        text: 'select * from "accounts" where (1 = 1) and (1 = 0)',
        values: [],
      })
    })

    it('compiles groupBy, having, distinct, orderBy, limit, and offset', async () => {
      assert.deepEqual(
        await compile(() =>
          db.query(tasks).groupBy(tasks.account_id).having({ account_id: 20 }).all(),
        ),
        {
          text: 'select * from "tasks" group by "tasks"."account_id" having (("account_id" = $1))',
          values: [20],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .distinct()
            .orderBy('email', 'asc')
            .orderBy('id', 'desc')
            .offset(5)
            .limit(10)
            .all(),
        ),
        {
          text: 'select distinct * from "accounts" order by "email" ASC, "id" DESC limit $1 offset $2',
          values: [10, 5],
        },
      )
    })

    it('rejects invalid order by directions', async () => {
      recordedOperations = []
      await db
        .query(accounts)
        .orderBy('id', 'ascending' as 'asc')
        .all()

      assert.throws(() => compilePostgresOperation(recordedOperations[0]), {
        name: 'TypeError',
        message: 'Invalid order by direction: expected "asc" or "desc"',
      })
    })
  })

  describe('count and exists statements', () => {
    it('compiles count and exists queries', async () => {
      let expected = {
        text: 'select count(*) as "count" from (select 1 from "tasks" where (("account_id" = $1))) as "__dt_count"',
        values: [1],
      }

      assert.deepEqual(
        await compile(() => db.query(tasks).where({ account_id: 1 }).count()),
        expected,
      )
      assert.deepEqual(
        await compile(() => db.query(tasks).where({ account_id: 1 }).exists()),
        expected,
      )
    })
  })

  describe('insert statement', () => {
    it('compiles single-row inserts with returning and default values', async () => {
      assert.deepEqual(
        await compile(() =>
          db.create(accounts, {
            id: 1,
            email: 'info@remix.run',
            status: 'enabled',
          }),
        ),
        {
          text: 'insert into "accounts" ("id", "email", "status") values ($1, $2, $3)',
          values: [1, 'info@remix.run', 'enabled'],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db.query(accounts).insert(
            {
              id: 1,
              email: 'info@remix.run',
              status: 'enabled',
            },
            { returning: '*' },
          ),
        ),
        {
          text: 'insert into "accounts" ("id", "email", "status") values ($1, $2, $3) returning *',
          values: [1, 'info@remix.run', 'enabled'],
        },
      )

      assert.deepEqual(
        await compile(() =>
          db.query(accounts).insert(
            {
              id: 2,
              email: 'contact@remix.run',
              status: 'active',
            },
            { returning: ['id', 'email'] },
          ),
        ),
        {
          text: 'insert into "accounts" ("id", "email", "status") values ($1, $2, $3) returning "id", "email"',
          values: [2, 'contact@remix.run', 'active'],
        },
      )

      assert.deepEqual(await compile(() => db.query(accounts).insert({}, { returning: ['id'] })), {
        text: 'insert into "accounts" default values returning "id"',
        values: [],
      })
    })

    it('compiles multi-row inserts including sparse rows, default values, and empty input', async () => {
      assert.deepEqual(
        await compile(() =>
          db.createMany(accounts, [
            { id: 1, email: 'info@remix.run' },
            { id: 2, status: 'draft' },
          ]),
        ),
        {
          text: 'insert into "accounts" ("id", "email", "status") values ($1, $2, $3), ($4, $5, $6)',
          values: [1, 'info@remix.run', null, 2, null, 'draft'],
        },
      )

      assert.deepEqual(
        compilePostgresOperation({
          kind: 'insertMany',
          table: accounts,
          values: [{}, {}],
        }),
        {
          text: 'insert into "accounts" default values',
          values: [],
        },
      )

      assert.deepEqual(await compile(() => db.createMany(accounts, [])), {
        text: 'select 0 where 1 = 0',
        values: [],
      })
    })
  })

  describe('update and delete statements', () => {
    it('compiles update with where and returning clauses', async () => {
      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .where({ id: 1 })
            .update(
              {
                email: 'info@remix.run',
                status: 'enabled',
              },
              { returning: ['id', 'email'] },
            ),
        ),
        {
          text: 'update "accounts" set "email" = $1, "status" = $2 where (("id" = $3)) returning "id", "email"',
          values: ['info@remix.run', 'enabled', 1],
        },
      )
    })

    it('compiles delete with where and returning clauses', async () => {
      assert.deepEqual(await compile(() => db.delete(accounts, 10)), {
        text: 'delete from "accounts" where (("id" = $1))',
        values: [10],
      })

      assert.deepEqual(
        await compile(() =>
          db
            .query(accounts)
            .where({ status: 'disabled' })
            .delete({ returning: ['id'] }),
        ),
        {
          text: 'delete from "accounts" where (("status" = $1)) returning "id"',
          values: ['disabled'],
        },
      )
    })
  })

  describe('upsert statement', () => {
    it('compiles upsert with default conflict target, explicit update, do nothing, and returning', async () => {
      assert.deepEqual(
        await compile(() =>
          db.query(accounts).upsert(
            {
              id: 1,
              email: 'info@remix.run',
            },
            { returning: '*' },
          ),
        ),
        {
          text: 'insert into "accounts" ("id", "email") values ($1, $2) on conflict ("id") do update set "id" = $3, "email" = $4 returning *',
          values: [1, 'info@remix.run', 1, 'info@remix.run'],
        },
      )

      assert.deepEqual(
        await compile(() =>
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
          text: 'insert into "accounts" ("status", "email") values ($1, $2) on conflict ("id") do update set "email" = $3',
          values: ['enabled', 'info@remix.run', 'contact@remix.run'],
        },
      )

      assert.deepEqual(
        await compile(() =>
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
          text: 'insert into "accounts" ("status", "email") values ($1, $2) on conflict ("id") do nothing',
          values: ['enabled', 'info@remix.run'],
        },
      )
    })

    it('throws when upsert has no values', async () => {
      recordedOperations = []
      await db.query(accounts).upsert({}, { conflictTarget: ['id'] })

      assert.throws(
        () => compilePostgresOperation(recordedOperations[0]),
        /upsert requires at least one value/,
      )
    })
  })

  describe('raw statement', () => {
    it('rewrites positional placeholders and leaves queries without placeholders unchanged', () => {
      assert.deepEqual(
        compileRaw('select * from accounts where id = ? and status = ?', [10, 'active']),
        {
          text: 'select * from accounts where id = $1 and status = $2',
          values: [10, 'active'],
        },
      )

      assert.deepEqual(compileRaw('select 1'), {
        text: 'select 1',
        values: [],
      })

      assert.deepEqual(
        compileRaw("select ?::text || '?' || ?::text as label where id in (?,?)", [
          'left',
          'right',
          1,
          2,
        ]),
        {
          text: "select $1::text || '?' || $2::text as label where id in ($3,$4)",
          values: ['left', 'right', 1, 2],
        },
      )
    })

    it('skips placeholders inside single-quoted and escape string literals', () => {
      assert.deepEqual(compileRaw("select '?' as literal, 'it''s ?' as escaped, ? as value", [1]), {
        text: "select '?' as literal, 'it''s ?' as escaped, $1 as value",
        values: [1],
      })

      assert.deepEqual(compileRaw("select E'it\\'s ?', e'back\\\\', ? as value", [2]), {
        text: "select E'it\\'s ?', e'back\\\\', $1 as value",
        values: [2],
      })

      assert.deepEqual(compileRaw("select 'unterminated ? literal, ? as value"), {
        text: "select 'unterminated ? literal, ? as value",
        values: [],
      })
    })

    it('skips placeholders inside double-quoted identifiers', () => {
      assert.deepEqual(
        compileRaw('select "is ? active", "is ""?"" active" from accounts where id = ?', [10]),
        {
          text: 'select "is ? active", "is ""?"" active" from accounts where id = $1',
          values: [10],
        },
      )
    })

    it('skips placeholders inside line and block comments', () => {
      assert.deepEqual(
        compileRaw('select ? as value -- keep ? in comment\nfrom accounts where id = ?', [123, 10]),
        {
          text: 'select $1 as value -- keep ? in comment\nfrom accounts where id = $2',
          values: [123, 10],
        },
      )

      assert.deepEqual(
        compileRaw(
          'select ? as value -- keep ? in comment\r\nfrom accounts where id = ?',
          [123, 10],
        ),
        {
          text: 'select $1 as value -- keep ? in comment\r\nfrom accounts where id = $2',
          values: [123, 10],
        },
      )

      assert.deepEqual(
        compileRaw(
          'select ? as value /* keep ? /* nested ? */ still ? */ from accounts where id = ?',
          [123, 10],
        ),
        {
          text: 'select $1 as value /* keep ? /* nested ? */ still ? */ from accounts where id = $2',
          values: [123, 10],
        },
      )

      assert.deepEqual(
        compileRaw('select ? as value /* keep ? in unterminated comment where id = ?', [123]),
        {
          text: 'select $1 as value /* keep ? in unterminated comment where id = ?',
          values: [123],
        },
      )
    })

    it('skips placeholders inside dollar-quoted strings while preserving non-delimiter $ tokens', () => {
      assert.deepEqual(
        compileRaw(
          'select $$literal ?$$, $tag$tagged ?$tag$, $_tag9$a ?$_tag9$, $tag_2$b ?$tag_2$, ? as value',
          [123],
        ),
        {
          text: 'select $$literal ?$$, $tag$tagged ?$tag$, $_tag9$a ?$_tag9$, $tag_2$b ?$tag_2$, $1 as value',
          values: [123],
        },
      )

      assert.deepEqual(compileRaw('select $1, $not_a_tag, ? as value', [456]), {
        text: 'select $1, $not_a_tag, $1 as value',
        values: [456],
      })
    })
  })

  describe('error handling', () => {
    it('throws for unsupported statements and predicates', () => {
      assert.throws(
        () => compilePostgresOperation({ kind: 'unknown' } as never),
        /Unsupported operation kind/,
      )

      assert.throws(
        () =>
          compilePostgresOperation({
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
