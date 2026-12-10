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
export type {
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  QuoteIdentifier,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  SqlCompileContext,
} from './lib/sql-helpers.ts'
export {
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  collectColumns,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileFromClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileGroupByClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileHavingClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileLimitOffsetClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileOrderByClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileOrderByDirection,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compilePredicate,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileReturningClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  compileWhereClause,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  normalizeJoinType,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  quoteLiteral,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  quotePath,
  /** @deprecated The `sql-helpers` entry point will be removed in the next major release. */
  quoteTableRef,
} from './lib/sql-helpers.ts'
