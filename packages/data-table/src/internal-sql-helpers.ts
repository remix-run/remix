/**
 * Shared SQL helpers for the built-in database adapters.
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
  quotePath as quotePathInternal,
  quoteTableRef as quoteTableRefInternal,
} from './lib/sql-helpers.ts'
import type {
  QuoteIdentifier as QuoteIdentifierInternal,
  SqlCompileContext as SqlCompileContextInternal,
} from './lib/sql-helpers.ts'

/**
 * Not intended for public use.
 *
 * @private
 */
export type QuoteIdentifier = QuoteIdentifierInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export type SqlCompileContext = SqlCompileContextInternal

/**
 * Not intended for public use.
 *
 * @private
 */
export const collectColumns = collectColumnsInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileFromClause = compileFromClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileGroupByClause = compileGroupByClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileHavingClause = compileHavingClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileLimitOffsetClause = compileLimitOffsetClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileOrderByClause = compileOrderByClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileOrderByDirection = compileOrderByDirectionInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compilePredicate = compilePredicateInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileReturningClause = compileReturningClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileWhereClause = compileWhereClauseInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const normalizeJoinType = normalizeJoinTypeInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const quotePath = quotePathInternal
/**
 * Not intended for public use.
 *
 * @private
 */
export const quoteTableRef = quoteTableRefInternal
