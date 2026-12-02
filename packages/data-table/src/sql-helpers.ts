/**
 * Deprecated `/sql-helpers` import path for shared SQL helpers.
 *
 * These helpers are not intended for public consumption and are exported to share
 * implementation code across the built-in database adapters. Exports remain available
 * through this path until the next major release of Data Table.
 *
 * @module
 * @private
 */
import {
  collectColumns as collectColumnsInternal,
  compileFromClause as compileFromClauseInternal,
  compileGroupByClause as compileGroupByClauseInternal,
  compileHavingClause as compileHavingClauseInternal,
  compileLimitOffsetClause as compileLimitOffsetClauseInternal,
  compileOrderByClause as compileOrderByClauseInternal,
  compileOrderByDirection as compileOrderByDirectionInternal,
  compilePredicate as compilePredicateInternal,
  compileReturningClause as compileReturningClauseInternal,
  compileWhereClause as compileWhereClauseInternal,
  normalizeJoinType as normalizeJoinTypeInternal,
  quoteLiteral as quoteLiteralInternal,
  quotePath as quotePathInternal,
  quoteTableRef as quoteTableRefInternal,
} from './lib/sql-helpers.ts'
import type {
  QuoteIdentifier as QuoteIdentifierInternal,
  SqlCompileContext as SqlCompileContextInternal,
} from './lib/sql-helpers.ts'

/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export type QuoteIdentifier = QuoteIdentifierInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export type SqlCompileContext = SqlCompileContextInternal

/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const collectColumns = collectColumnsInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileFromClause = compileFromClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileGroupByClause = compileGroupByClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileHavingClause = compileHavingClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileLimitOffsetClause = compileLimitOffsetClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileOrderByClause = compileOrderByClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileOrderByDirection = compileOrderByDirectionInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compilePredicate = compilePredicateInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileReturningClause = compileReturningClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const compileWhereClause = compileWhereClauseInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const normalizeJoinType = normalizeJoinTypeInternal
/**
 * Do not use `quoteLiteral()` to interpolate values into queries on MySQL or
 * MySQL-compatible databases in their default SQL mode. Bind values with `sql`
 * or `rawSql()`.
 *
 * @deprecated The `sql-helpers` entry point will be removed in the next major release.
 */
export const quoteLiteral = quoteLiteralInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const quotePath = quotePathInternal
/** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
export const quoteTableRef = quoteTableRefInternal
