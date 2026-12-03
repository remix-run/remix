/**
 * Shared SQL helpers for the built-in database adapters.
 * @module
 * @private
 */
import * as helpers from './lib/sql-helpers.ts'

/**
 * Not intended for public use.
 *
 * @private
 */
export type QuoteIdentifier = helpers.QuoteIdentifier
/**
 * Not intended for public use.
 *
 * @private
 */
export type SqlCompileContext = helpers.SqlCompileContext

/**
 * Not intended for public use.
 *
 * @private
 */
export const collectColumns = helpers.collectColumns
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileFromClause = helpers.compileFromClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileGroupByClause = helpers.compileGroupByClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileHavingClause = helpers.compileHavingClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileLimitOffsetClause = helpers.compileLimitOffsetClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileOrderByClause = helpers.compileOrderByClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileOrderByDirection = helpers.compileOrderByDirection
/**
 * Not intended for public use.
 *
 * @private
 */
export const compilePredicate = helpers.compilePredicate
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileReturningClause = helpers.compileReturningClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const compileWhereClause = helpers.compileWhereClause
/**
 * Not intended for public use.
 *
 * @private
 */
export const normalizeJoinType = helpers.normalizeJoinType
/**
 * Not intended for public use.
 *
 * @private
 */
export const quotePath = helpers.quotePath
/**
 * Not intended for public use.
 *
 * @private
 */
export const quoteTableRef = helpers.quoteTableRef
