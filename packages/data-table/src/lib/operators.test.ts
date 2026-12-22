import * as assert from '@remix-run/assert'
import { describe, it } from '@remix-run/test'

import { column } from './column.ts'
import { DataTableQueryError } from './errors.ts'
import type { Predicate } from './operators.ts'
import {
  and,
  between,
  eq,
  getPredicateColumns,
  gt,
  gte,
  ilike,
  inList,
  isNull,
  isPredicate,
  like,
  lt,
  lte,
  ne,
  normalizeWhereInput,
  notInList,
  notNull,
  or,
} from './operators.ts'
import { table } from './table.ts'

const accounts = table({
  name: 'accounts',
  columns: {
    id: column.integer(),
  },
})

const projects = table({
  name: 'projects',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
  },
})

const invoices = table({
  name: 'billing.invoices',
  columns: {
    id: column.integer(),
    account_id: column.integer(),
    total: column.integer(),
  },
})

describe('comparison predicates', () => {
  it('treats qualified string values as scalar values', () => {
    let predicate = eq('accounts.id', 'projects.account_id')

    assert.deepEqual(predicate, {
      type: 'comparison',
      operator: 'eq',
      column: 'accounts.id',
      value: 'projects.account_id',
      valueType: 'value',
    })

    assert.deepEqual(ne('accounts.id', 'projects.account_id'), {
      ...predicate,
      operator: 'ne',
    })
    assert.deepEqual(gt('accounts.id', 'projects.account_id'), {
      ...predicate,
      operator: 'gt',
    })
    assert.deepEqual(gte('accounts.id', 'projects.account_id'), {
      ...predicate,
      operator: 'gte',
    })
    assert.deepEqual(lt('accounts.id', 'projects.account_id'), {
      ...predicate,
      operator: 'lt',
    })
    assert.deepEqual(lte('accounts.id', 'projects.account_id'), {
      ...predicate,
      operator: 'lte',
    })
  })

  it('supports column reference inputs', () => {
    let predicate = eq(accounts.id, projects.account_id)

    assert.deepEqual(predicate, {
      type: 'comparison',
      operator: 'eq',
      column: 'accounts.id',
      value: 'projects.account_id',
      valueType: 'column',
    })
  })

  it('supports cross schema column reference inputs', () => {
    let predicate = eq(accounts.id, invoices.account_id)

    assert.deepEqual(predicate, {
      type: 'comparison',
      operator: 'eq',
      column: 'accounts.id',
      value: 'billing.invoices.account_id',
      valueType: 'column',
    })
  })

  it('treats unqualified values as scalar values', () => {
    let predicate = eq('id', 'projects.account_id')

    assert.deepEqual(predicate, {
      type: 'comparison',
      operator: 'eq',
      column: 'id',
      value: 'projects.account_id',
      valueType: 'value',
    })
  })

  it('builds standard comparison predicates', () => {
    assert.deepEqual(ne('status', 'active'), {
      type: 'comparison',
      operator: 'ne',
      column: 'status',
      value: 'active',
      valueType: 'value',
    })

    assert.deepEqual(gt('score', 10), {
      type: 'comparison',
      operator: 'gt',
      column: 'score',
      value: 10,
      valueType: 'value',
    })

    assert.deepEqual(gte('score', 10), {
      type: 'comparison',
      operator: 'gte',
      column: 'score',
      value: 10,
      valueType: 'value',
    })

    assert.deepEqual(lt('score', 10), {
      type: 'comparison',
      operator: 'lt',
      column: 'score',
      value: 10,
      valueType: 'value',
    })

    assert.deepEqual(lte('score', 10), {
      type: 'comparison',
      operator: 'lte',
      column: 'score',
      value: 10,
      valueType: 'value',
    })

    assert.deepEqual(like('email', '%@example.com'), {
      type: 'comparison',
      operator: 'like',
      column: 'email',
      value: '%@example.com',
      valueType: 'value',
    })

    assert.deepEqual(ilike('email', '%@example.com'), {
      type: 'comparison',
      operator: 'ilike',
      column: 'email',
      value: '%@example.com',
      valueType: 'value',
    })
  })
})

describe('collection and null predicates', () => {
  it('clones inList and notInList arrays', () => {
    let values = [1, 2, 3]
    let inPredicate = inList('id', values)
    let notInPredicate = notInList('id', values)
    values.push(4)

    assert.deepEqual(inPredicate, {
      type: 'comparison',
      operator: 'in',
      column: 'id',
      value: [1, 2, 3],
      valueType: 'value',
    })
    assert.deepEqual(notInPredicate, {
      type: 'comparison',
      operator: 'notIn',
      column: 'id',
      value: [1, 2, 3],
      valueType: 'value',
    })
  })

  it('builds between and null predicates', () => {
    assert.deepEqual(between('created_at', 1, 10), {
      type: 'between',
      column: 'created_at',
      lower: 1,
      upper: 10,
    })
    assert.deepEqual(isNull('deleted_at'), {
      type: 'null',
      operator: 'isNull',
      column: 'deleted_at',
    })
    assert.deepEqual(notNull('deleted_at'), {
      type: 'null',
      operator: 'notNull',
      column: 'deleted_at',
    })
  })
})

describe('logical predicates', () => {
  it('normalizes object filters into and(eq()) predicates', () => {
    let predicate = normalizeWhereInput({
      id: 10,
      status: 'active',
    })

    assert.equal(predicate.type, 'logical')
    assert.equal(predicate.operator, 'and')
    assert.equal(predicate.predicates.length, 2)
    assert.deepEqual(predicate.predicates[0], eq('id', 10))
    assert.deepEqual(predicate.predicates[1], eq('status', 'active'))
  })

  it('returns predicate inputs unchanged', () => {
    let input = eq('status', 'active')
    let normalized = normalizeWhereInput(input)

    assert.equal(normalized, input)
  })

  it('normalizes object filters in logical predicates', () => {
    let input = 'user@example.com'
    let predicate = or({ username: input }, { email: input })
    let typedPredicate: Predicate<'username' | 'email'> = predicate

    assert.deepEqual(typedPredicate, {
      type: 'logical',
      operator: 'or',
      predicates: [
        {
          type: 'logical',
          operator: 'and',
          predicates: [eq('username', input)],
        },
        {
          type: 'logical',
          operator: 'and',
          predicates: [eq('email', input)],
        },
      ],
    })
  })

  it('combines object filters with normalized predicates', () => {
    let predicate = and({ active: true }, or({ role: 'admin' }, eq('owner_id', 1)))
    let typedPredicate: Predicate<'active' | 'role' | 'owner_id'> = predicate

    assert.deepEqual(getPredicateColumns(typedPredicate), ['active', 'role', 'owner_id'])
  })

  it('filters falsy values when combining logical predicates', () => {
    let predicate = and(eq('id', 10), null as never, undefined as never)

    assert.deepEqual(predicate, {
      type: 'logical',
      operator: 'and',
      predicates: [eq('id', 10)],
    })

    let disjunction = or(eq('status', 'active'), false as never)

    assert.deepEqual(disjunction, {
      type: 'logical',
      operator: 'or',
      predicates: [eq('status', 'active')],
    })
  })

  it('collects columns across nested predicates', () => {
    let predicate = and(
      eq(accounts.id, projects.account_id),
      or(
        between('accounts.id', 1, 5),
        and(isNull('projects.deleted_at'), notNull('accounts.email')),
      ),
    )

    assert.deepEqual(getPredicateColumns(predicate), [
      'accounts.id',
      'projects.account_id',
      'accounts.id',
      'projects.deleted_at',
      'accounts.email',
    ])
  })

  it('collects columns for scalar comparison predicates', () => {
    assert.deepEqual(getPredicateColumns(eq('accounts.id', 1)), ['accounts.id'])
  })

  it('identifies and freezes only operator-created predicates', () => {
    let comparison = eq('id', 1)
    let list = inList('id', [1, 2])
    let logical = and(comparison, list)

    for (let predicate of [
      comparison,
      eq(accounts.id, projects.account_id),
      ne('id', 1),
      gt('id', 1),
      gte('id', 1),
      lt('id', 1),
      lte('id', 1),
      list,
      notInList('id', [1]),
      like('email', '%'),
      ilike('email', '%'),
      between('created_at', 1, 10),
      isNull('deleted_at'),
      notNull('deleted_at'),
      logical,
      or(),
    ]) {
      assert.equal(isPredicate(predicate), true)
      assert.equal(Object.isFrozen(predicate), true)
    }

    assert.equal(list.type === 'comparison' && Object.isFrozen(list.value), true)
    assert.equal(logical.type === 'logical' && Object.isFrozen(logical.predicates), true)

    for (let invalid of [
      { ...comparison },
      JSON.parse(JSON.stringify(comparison)),
      Object.create(comparison),
      new Proxy(comparison, {}),
      { type: 'logical', operator: 'and', predicates: [] },
      { type: 'null', operator: 'notNull', column: 'id' },
      {},
      null,
      { type: 'unknown' },
    ]) {
      assert.equal(isPredicate(invalid), false)
    }
  })

  it('normalizes plain objects with a type property as column equality filters', () => {
    for (let typeValue of ['comparison', 'between', 'null', 'logical']) {
      assert.deepEqual(normalizeWhereInput({ type: typeValue, column: 'id', tenant_id: 42 }), {
        type: 'logical',
        operator: 'and',
        predicates: [eq('type', typeValue), eq('column', 'id'), eq('tenant_id', 42)],
      })
    }

    let nullProto = Object.assign(Object.create(null) as Record<string, unknown>, {
      type: 'null',
      tenant_id: 42,
    })
    assert.deepEqual(normalizeWhereInput(nullProto), {
      type: 'logical',
      operator: 'and',
      predicates: [eq('type', 'null'), eq('tenant_id', 42)],
    })
  })

  it('rejects non-plain-object inputs in normalizeWhereInput()', () => {
    for (let input of [
      [],
      123,
      false,
      '',
      null,
      undefined,
      new Date(),
      Object.create(eq('id', 1)),
    ]) {
      assert.throws(
        () => normalizeWhereInput(input as never),
        (error: unknown) =>
          error instanceof DataTableQueryError &&
          error.message === 'Where input must be a predicate or plain object',
      )
    }
  })
})
