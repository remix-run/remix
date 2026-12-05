import { DataTableQueryError } from './errors.ts'
import { isColumnReference, normalizeColumnInput } from './references.ts'
import type { ColumnInput, ColumnReferenceLike, NormalizeColumnInput } from './references.ts'

/**
 * Comparison operators supported by `comparison` predicates.
 */
export type ComparisonOperator =
  | 'eq'
  | 'ne'
  | 'gt'
  | 'gte'
  | 'lt'
  | 'lte'
  | 'in'
  | 'notIn'
  | 'like'
  | 'ilike'

type QualifiedColumnReference = `${string}.${string}`

type PredicateColumn<input extends string | ColumnReferenceLike> = NormalizeColumnInput<input> &
  string

/**
 * Normalized predicate representation consumed by drivers.
 *
 * Predicates passed to query and relation builders must be created with the
 * operator helpers (such as {@link eq}, {@link and}, {@link or}, {@link isNull},
 * and {@link notNull}) from the same loaded copy of the package.
 */
export type Predicate<column extends string = string> =
  | {
      type: 'comparison'
      operator: ComparisonOperator
      column: column
      value: unknown
      valueType: 'value'
    }
  | {
      type: 'comparison'
      operator: Exclude<ComparisonOperator, 'in' | 'notIn'>
      column: column
      value: column
      valueType: 'column'
    }
  | {
      type: 'between'
      column: column
      lower: unknown
      upper: unknown
    }
  | {
      type: 'null'
      operator: 'isNull' | 'notNull'
      column: column
    }
  | {
      type: 'logical'
      operator: 'and' | 'or'
      predicates: Predicate<column>[]
    }

// Track operator-created predicates separately from plain where-object inputs.
const predicateObjects = new WeakSet<object>()

export function createPredicate<predicate extends Predicate>(predicate: predicate): predicate {
  if (predicate.type === 'logical') {
    Object.freeze(predicate.predicates)
  } else if (
    predicate.type === 'comparison' &&
    (predicate.operator === 'in' || predicate.operator === 'notIn') &&
    Array.isArray(predicate.value)
  ) {
    Object.freeze(predicate.value)
  }

  Object.freeze(predicate)
  predicateObjects.add(predicate)
  return predicate
}

/**
 * Object shorthand accepted in `where` clauses.
 */
export type WhereObject<column extends string = string> = Partial<Record<column, unknown>>

/**
 * User-facing where input accepted by `query.where()`, `query.having()`,
 * logical operators, and relation `where()` modifiers.
 *
 * Plain objects (including those with a `type` property) are normalized as
 * {@link WhereObject} column equality filters. Only values created by this
 * module's operator helpers are treated as {@link Predicate} objects.
 */
export type WhereInput<column extends string = string> = Predicate<column> | WhereObject<column>

type WhereInputColumn<input extends WhereInput> =
  input extends Predicate<infer column> ? column : keyof input & string

/**
 * Builds an equality predicate.
 */
export function eq<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function eq<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function eq(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('eq', column, value)
}

/**
 * Builds an inequality predicate.
 */
export function ne<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function ne<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function ne(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('ne', column, value)
}

/**
 * Builds a greater-than predicate.
 */
export function gt<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function gt<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function gt(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('gt', column, value)
}

/**
 * Builds a greater-than-or-equal predicate.
 */
export function gte<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function gte<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function gte(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('gte', column, value)
}

/**
 * Builds a less-than predicate.
 */
export function lt<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function lt<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function lt(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('lt', column, value)
}

/**
 * Builds a less-than-or-equal predicate.
 */
export function lte<
  left extends ColumnInput<QualifiedColumnReference>,
  right extends ColumnReferenceLike<QualifiedColumnReference>,
>(column: left, value: right): Predicate<PredicateColumn<left> | PredicateColumn<right>>
export function lte<column extends string | ColumnReferenceLike>(
  column: column,
  value: unknown,
): Predicate<PredicateColumn<column>>
export function lte(column: string | ColumnReferenceLike, value: unknown): Predicate<string> {
  return createComparisonPredicate('lte', column, value)
}

/**
 * Builds an `IN` predicate.
 * @param column Column to compare.
 * @param values Candidate values.
 * @returns An `in` comparison predicate.
 */
export function inList<column extends string | ColumnReferenceLike>(
  column: column,
  values: readonly unknown[],
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'comparison',
    operator: 'in',
    column: resolvePredicateColumn(column),
    value: [...values],
    valueType: 'value',
  })
}

/**
 * Builds a `NOT IN` predicate.
 * @param column Column to compare.
 * @param values Candidate values.
 * @returns A `notIn` comparison predicate.
 */
export function notInList<column extends string | ColumnReferenceLike>(
  column: column,
  values: readonly unknown[],
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'comparison',
    operator: 'notIn',
    column: resolvePredicateColumn(column),
    value: [...values],
    valueType: 'value',
  })
}

/**
 * Builds a case-sensitive SQL `LIKE` predicate.
 * @param column Column to compare.
 * @param value Match pattern.
 * @returns A `like` comparison predicate.
 */
export function like<column extends string | ColumnReferenceLike>(
  column: column,
  value: string,
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'comparison',
    operator: 'like',
    column: resolvePredicateColumn(column),
    value,
    valueType: 'value',
  })
}

/**
 * Builds a case-insensitive SQL `LIKE` predicate.
 * @param column Column to compare.
 * @param value Match pattern.
 * @returns An `ilike` comparison predicate.
 */
export function ilike<column extends string | ColumnReferenceLike>(
  column: column,
  value: string,
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'comparison',
    operator: 'ilike',
    column: resolvePredicateColumn(column),
    value,
    valueType: 'value',
  })
}

/**
 * Builds a `BETWEEN` predicate.
 * @param column Column to compare.
 * @param lower Lower bound value.
 * @param upper Upper bound value.
 * @returns A `between` predicate.
 */
export function between<column extends string | ColumnReferenceLike>(
  column: column,
  lower: unknown,
  upper: unknown,
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'between',
    column: resolvePredicateColumn(column),
    lower,
    upper,
  })
}

/**
 * Builds an `IS NULL` predicate.
 * @param column Column to compare.
 * @returns An `isNull` predicate.
 */
export function isNull<column extends string | ColumnReferenceLike>(
  column: column,
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'null',
    operator: 'isNull',
    column: resolvePredicateColumn(column),
  })
}

/**
 * Builds an `IS NOT NULL` predicate.
 * @param column Column to compare.
 * @returns A `notNull` predicate.
 */
export function notNull<column extends string | ColumnReferenceLike>(
  column: column,
): Predicate<PredicateColumn<column>> {
  return createPredicate({
    type: 'null',
    operator: 'notNull',
    column: resolvePredicateColumn(column),
  })
}

/**
 * Combines where inputs with logical `AND`.
 * @param inputs Child predicates or object shorthand filters.
 * @returns A logical `and` predicate.
 */
export function and<inputs extends WhereInput[]>(
  ...inputs: inputs
): Predicate<WhereInputColumn<inputs[number]>> {
  type column = WhereInputColumn<inputs[number]>
  let predicates = inputs
    .filter(Boolean)
    .map((input) => normalizeWhereInput(input) as Predicate<column>)
  return createPredicate({ type: 'logical', operator: 'and', predicates })
}

/**
 * Combines where inputs with logical `OR`.
 * @param inputs Child predicates or object shorthand filters.
 * @returns A logical `or` predicate.
 */
export function or<inputs extends WhereInput[]>(
  ...inputs: inputs
): Predicate<WhereInputColumn<inputs[number]>> {
  type column = WhereInputColumn<inputs[number]>
  let predicates = inputs
    .filter(Boolean)
    .map((input) => normalizeWhereInput(input) as Predicate<column>)
  return createPredicate({ type: 'logical', operator: 'or', predicates })
}

/**
 * Returns `true` when a value is a predicate created by this module's operator helpers.
 * @param value Value to inspect.
 * @returns Whether the value is a predicate.
 */
export function isPredicate<column extends string = string>(
  value: unknown,
): value is Predicate<column> {
  return typeof value === 'object' && value !== null && predicateObjects.has(value)
}

/**
 * Normalizes object shorthand into a predicate tree.
 * @param input Predicate object or shorthand where map.
 * @returns A normalized predicate.
 */
export function normalizeWhereInput<column extends string>(
  input: WhereInput<column>,
): Predicate<column> {
  if (isPredicate(input)) {
    return input
  }

  if (!isPlainObject(input)) {
    throw new DataTableQueryError('Where input must be a predicate or plain object')
  }

  let keys = Object.keys(input) as column[]
  let predicates = keys.map((column) => eq(column, input[column]) as Predicate<column>)

  return and(...predicates)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  let prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * Collects referenced columns from a predicate tree.
 * @param predicate Predicate to inspect.
 * @returns Referenced column names.
 */
export function getPredicateColumns(predicate: Predicate): string[] {
  if (predicate.type === 'comparison') {
    if (predicate.valueType === 'column') {
      return [predicate.column, predicate.value]
    }

    return [predicate.column]
  }

  if (predicate.type === 'between') {
    return [predicate.column]
  }

  if (predicate.type === 'null') {
    return [predicate.column]
  }

  let columns: string[] = []

  for (let child of predicate.predicates) {
    columns.push(...getPredicateColumns(child))
  }

  return columns
}

function isQualifiedColumnReference(value: unknown): value is QualifiedColumnReference {
  if (typeof value !== 'string') {
    return false
  }

  return /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(value)
}

function resolvePredicateColumn<input extends string | ColumnReferenceLike>(
  column: input,
): PredicateColumn<input> {
  return normalizeColumnInput(column) as PredicateColumn<input>
}

function resolveComparisonValue(value: unknown): unknown {
  if (isColumnReference(value)) {
    return normalizeColumnInput(value)
  }

  return value
}

function createComparisonPredicate(
  operator: Exclude<ComparisonOperator, 'in' | 'notIn'>,
  column: string | ColumnReferenceLike,
  value: unknown,
): Predicate<string> {
  let normalizedColumn = resolvePredicateColumn(column)
  let normalizedValue = resolveComparisonValue(value)

  if (isQualifiedColumnReference(normalizedColumn) && isColumnReference(value)) {
    return createPredicate({
      type: 'comparison',
      operator,
      column: normalizedColumn,
      value: normalizeColumnInput(value),
      valueType: 'column',
    })
  }

  return createPredicate({
    type: 'comparison',
    operator,
    column: normalizedColumn,
    value: normalizedValue,
    valueType: 'value',
  })
}
