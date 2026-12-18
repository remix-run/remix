import { createSchemaNode } from './schema.ts'
import type {
  BaseSchemaNode,
  InferInput,
  InferOutput,
  Schema,
  ValidationContext,
} from './schema.ts'

export type LazySchemaNode = BaseSchemaNode<'lazy'> & {
  getter: () => Schema<any, any>
}

const resolvedSchemas = new WeakMap<LazySchemaNode, Schema<any, any>>()

/**
 * Create a lazily-evaluated schema.
 *
 * This is useful for recursive schemas without circular module references.
 *
 * @param getSchema A function that returns the schema when first needed
 * @returns A schema that delegates validation to the resolved schema
 */
export function lazy<schema extends Schema<any, any>>(
  getSchema: () => schema,
): Schema<InferInput<schema>, InferOutput<schema>> {
  let node = createSchemaNode<LazySchemaNode>('lazy', runLazy)
  node.getter = getSchema
  return node
}

/**
 * Returns the schema behind a lazy schema, calling its getter only once. Code that walks
 * recursive schemas should track the lazy schemas it has already visited.
 *
 * @param node The lazy schema
 * @returns The resolved schema
 */
export function resolveLazySchema(node: LazySchemaNode): Schema<any, any> {
  let schema = resolvedSchemas.get(node)
  if (schema === undefined) {
    let getter = node.getter
    schema = getter()
    resolvedSchemas.set(node, schema)
  }

  return schema
}

function runLazy(this: LazySchemaNode, value: unknown, context: ValidationContext) {
  return resolveLazySchema(this)['~run'](value, context)
}
