import type { StandardSchemaV1 } from '@standard-schema/spec'

import type { CoerceSchemaNode } from './coerce.ts'
import type { FormDataObjectSchemaNode } from './form-data.ts'
import type { LazySchemaNode } from './lazy.ts'

/**
 * A validation issue returned by a schema, compatible with Standard Schema v1.
 *
 * Issues include a human-readable `message` and an optional `path` that points to the
 * failing location in the input (e.g. `['user', 'email']` or `[0, 'id']`).
 */
export type Issue = StandardSchemaV1.Issue

/**
 * The result of schema validation.
 *
 * On success, `value` is present and `issues` is absent. On failure, `issues` is present.
 */
export type ValidationResult<output> = StandardSchemaV1.Result<output>

/**
 * Options passed to `~standard.validate`.
 */
export type ValidationOptions = StandardSchemaV1.Options

/**
 * Context passed to `errorMap` to customize issue messages.
 */
export type ErrorMapContext = {
  code: string
  defaultMessage: string
  path?: Issue['path']
  values?: Record<string, unknown>
  input: unknown
  locale?: string
}

/**
 * Function used to customize issue messages.
 *
 * Return `undefined` to use the default message.
 */
export type ErrorMap = (context: ErrorMapContext) => string | undefined

/**
 * Options passed to {@link parse} and {@link parseSafe}.
 *
 * This mirrors {@link ValidationOptions}, but also supports a convenience `abortEarly`
 * option at the top level.
 */
export type ParseOptions = StandardSchemaV1.Options & {
  abortEarly?: boolean
  errorMap?: ErrorMap
  locale?: string
}

type SyncStandardSchemaProps<input, output> = Omit<
  StandardSchemaV1.Props<input, output>,
  'validate'
> & {
  // data-schema is sync-first; keep validate sync.
  validate: (value: unknown, options?: ValidationOptions) => ValidationResult<output>
  // Preserve Standard Schema's compile-time type channel.
  types?: StandardSchemaV1.Types<input, output> | undefined
}

type SyncStandardSchema<input, output = input> = {
  '~standard': SyncStandardSchemaProps<input, output>
}

/**
 * A reusable check for use with `schema.pipe(...)`.
 */
export type Check<output> = {
  check: (value: output) => boolean
  message?: string
  code?: string
  values?: Record<string, unknown>
}

/**
 * Descriptive metadata for a schema check, independent of its validation function.
 *
 * This experimental API may change or be removed in patch releases.
 */
export interface SchemaCheckMetadata {
  /** The schema/domain issue code, when supplied by the check. */
  readonly code?: string
  /** Parameters associated with the check, such as a minimum or maximum. */
  readonly values?: Record<string, unknown>
}

/**
 * Schema facts available to adapters without interpreting presentation concerns.
 *
 * This experimental API may change or be removed in patch releases.
 */
export interface SchemaMetadata {
  /** Checks retained through schema composition. Arbitrary refinements are not described. */
  readonly checks: readonly SchemaCheckMetadata[]
  /** Checks on the original input; present when transforms separate later output checks. */
  readonly inputChecks?: readonly SchemaCheckMetadata[]
  /** Known undefined handling from schema wrappers; absent when validation must be evaluated. */
  readonly acceptsUndefined?: boolean
  /** Original property schemas when the inspected schema describes an object. */
  readonly shape?: ObjectShape
}

/**
 * Reads experimental metadata with the original, typed object property schemas.
 * This API may change or be removed in patch releases.
 *
 * @param schema The schema to inspect.
 * @returns Metadata including the object's property schemas.
 */
export function getSchemaMetadata<shape extends ObjectShape>(
  schema: ObjectSchema<shape>,
): SchemaMetadata & { readonly shape: shape }
/**
 * Reads experimental schema metadata without running validators or default factories.
 * This API may change or be removed in patch releases.
 *
 * @param schema The schema to inspect.
 * @returns Check descriptions, known undefined handling, and property schemas when available.
 */
export function getSchemaMetadata<input, output>(schema: Schema<input, output>): SchemaMetadata
export function getSchemaMetadata(schema: object): SchemaMetadata {
  let node = schema as SchemaNode

  switch (node.kind) {
    case 'any':
    case 'undefined':
      return { checks: [], acceptsUndefined: true }
    case 'defaulted':
    case 'optional':
      return { ...getSchemaMetadata(node.source), acceptsUndefined: true }
    case 'nullable':
    case 'refine':
      return getSchemaMetadata(node.source)
    case 'object':
      return { checks: [], shape: node.entries }
    case 'pipe': {
      let metadata = getSchemaMetadata(node.source)
      return {
        ...metadata,
        checks: [
          ...metadata.checks,
          ...node.checks.map((check) => ({ code: check.code, values: check.values })),
        ],
      }
    }
    case 'transform': {
      let metadata = getSchemaMetadata(node.source)
      return { ...metadata, inputChecks: metadata.inputChecks ?? metadata.checks }
    }
    default:
      return { checks: [] }
  }
}

/**
 * A sync, Standard Schema v1-compatible schema with a small chainable API.
 */
export interface Schema<input, output = input> extends SyncStandardSchema<input, output> {
  /**
   * Compose one or more reusable checks onto this schema.
   *
   * Checks run after the underlying schema has validated and produced an `output` value.
   * If any check fails, validation fails with an issue using the check's `message` if provided.
   * Coded checks support `errorMap`; checks without a code keep their own message.
   *
   * @param checks One or more `Check`s to apply in order
   * @returns A new schema with the checks applied
   */
  pipe: (...checks: Check<output>[]) => Schema<input, output>
  /**
   * Add an inline predicate check onto this schema.
   *
   * The predicate runs after the underlying schema has validated and produced an `output` value.
   * If the predicate returns `false`, validation fails with an issue.
   *
   * @param predicate A function that returns `true` for valid values
   * @param message Issue message when the predicate fails; bypasses `errorMap` when provided
   * @returns A new schema with the refinement applied
   */
  refine: (predicate: (value: output) => boolean, message?: string) => Schema<input, output>
  /**
   * Transform the output of this schema with a function.
   *
   * The transform function runs after the underlying schema has validated and produced an `output` value.
   * The returned schema has a different output type.
   *
   * @param transformer A function that transforms the validated output
   * @returns A new schema with the transformation applied
   */
  transform: <newOutput>(transformer: (value: output) => newOutput) => Schema<input, newOutput>
  /**
   * Internal validator used to validate nested values while preserving `path`/`options`.
   */
  '~run': (value: unknown, context: ValidationContext) => ValidationResult<output>
}

/**
 * A mapping of object property names to their schemas.
 */
type ObjectShape = Record<string, Schema<any, any>>

/**
 * A schema created by {@link object} that retains its property schemas for composition.
 */
type ObjectSchema<shape extends ObjectShape> = Schema<
  unknown,
  { [key in keyof shape]: InferOutput<shape[key]> }
> & {
  // Compile-time channel for getSchemaMetadata(); at runtime the shape is read from `entries`.
  readonly '~shape': shape | undefined
}

/**
 * Infers the input type of a schema-like value.
 */
export type InferInput<schema> = schema extends StandardSchemaV1<infer input, any> ? input : never

/**
 * Infers the output type of a schema-like value.
 */
export type InferOutput<schema> =
  schema extends StandardSchemaV1<any, infer output> ? output : never

export type ValidationContext = {
  path: NonNullable<Issue['path']>
  options?: ParseOptions
}

type InternalValidationContext = ValidationContext & {
  mutablePath?: boolean
}

type Validator<output> = (value: unknown, context: ValidationContext) => ValidationResult<output>

export type BaseSchemaNode<kind extends string> = Schema<any, any> & {
  kind: kind
}

// The inspectable shapes below describe the rule data stored on schema objects. They are
// internal and intentionally absent from the public `Schema` type. Field names must not collide
// with the shared methods (`pipe`, `refine`, `transform`, `~standard`) on the schema prototype.

export type PipeSchemaNode = BaseSchemaNode<'pipe'> & {
  source: Schema<any, any>
  checks: Check<any>[]
}

export type RefineSchemaNode = BaseSchemaNode<'refine'> & {
  source: Schema<any, any>
  predicate: (value: any) => boolean
  message: string | undefined
}

export type TransformSchemaNode = BaseSchemaNode<'transform'> & {
  source: Schema<any, any>
  transformer: (value: any) => unknown
}

/**
 * A schema made with {@link createSchema}. Its validator is opaque: tools that inspect schemas
 * cannot describe it as data.
 */
export type CustomSchemaNode = BaseSchemaNode<'custom'> & {
  validator: Validator<any>
}

// Primitive schemas have no rule data beyond their kind.
export type PrimitiveSchemaNode = BaseSchemaNode<
  'any' | 'bigint' | 'boolean' | 'null' | 'number' | 'string' | 'symbol' | 'undefined'
>

export type ArraySchemaNode = BaseSchemaNode<'array'> & {
  item: Schema<any, any>
}

export type ObjectSchemaNode = BaseSchemaNode<'object'> & {
  entries: ObjectShape
  unknownKeys: UnknownKeys
}

export type WrapperSchemaNode = BaseSchemaNode<'nullable' | 'optional'> & {
  source: Schema<any, any>
}

export type DefaultedSchemaNode = BaseSchemaNode<'defaulted'> & {
  source: Schema<any, any>
  // A function default is a factory called for every missing value.
  defaultValue: unknown
}

export type UnionSchemaNode = BaseSchemaNode<'union'> & {
  members: Schema<any, any>[]
}

export type EnumSchemaNode = BaseSchemaNode<'enum'> & {
  values: readonly unknown[]
}

export type InstanceofSchemaNode = BaseSchemaNode<'instanceof'> & {
  class: abstract new (...args: any[]) => any
}

export type LiteralSchemaNode = BaseSchemaNode<'literal'> & {
  literal: unknown
}

export type MapSchemaNode = BaseSchemaNode<'map'> & {
  key: Schema<any, any>
  value: Schema<any, any>
}

export type RecordSchemaNode = BaseSchemaNode<'record'> & {
  key: Schema<any, PropertyKey>
  value: Schema<any, any>
}

export type SetSchemaNode = BaseSchemaNode<'set'> & {
  value: Schema<any, any>
}

export type TupleSchemaNode = BaseSchemaNode<'tuple'> & {
  items: Schema<any, any>[]
}

export type VariantSchemaNode = BaseSchemaNode<'variant'> & {
  discriminator: PropertyKey
  variants: Record<PropertyKey, Schema<any, any>>
}

export type SchemaNode =
  | ArraySchemaNode
  | CoerceSchemaNode
  | CustomSchemaNode
  | DefaultedSchemaNode
  | EnumSchemaNode
  | FormDataObjectSchemaNode
  | InstanceofSchemaNode
  | LazySchemaNode
  | LiteralSchemaNode
  | MapSchemaNode
  | ObjectSchemaNode
  | PipeSchemaNode
  | PrimitiveSchemaNode
  | RecordSchemaNode
  | RefineSchemaNode
  | SetSchemaNode
  | TransformSchemaNode
  | TupleSchemaNode
  | UnionSchemaNode
  | VariantSchemaNode
  | WrapperSchemaNode

type RunFunction<node> = (
  this: node,
  value: unknown,
  context: InternalValidationContext,
) => ValidationResult<any>

// Schemas get their chain methods and Standard Schema props on first access.
const SchemaReceiver = /* @__PURE__ */ (() => {
  class SchemaReceiver {
    #cacheTarget = this

    static getCacheTarget(receiver: object): object | undefined {
      if (#cacheTarget in receiver) {
        return receiver.#cacheTarget
      }
    }
  }

  // Keep the shared prototype's inherited Object constructor.
  Reflect.deleteProperty(SchemaReceiver.prototype, 'constructor')
  Object.defineProperties(SchemaReceiver.prototype, {
    '~standard': {
      configurable: true,
      enumerable: true,
      get(this: object): SyncStandardSchemaProps<unknown, unknown> {
        let schema = this as SchemaNode
        let props: SyncStandardSchemaProps<unknown, unknown> = {
          version: 1,
          vendor: 'data-schema',
          validate(value: unknown, options?: ValidationOptions) {
            let context: InternalValidationContext = {
              path: [],
              options,
              mutablePath: schema.kind !== 'custom',
            }
            return schema['~run'](value, context)
          },
        }
        // A proxy can forward a property definition to its target. Cache only on direct schemas.
        let target = SchemaReceiver.getCacheTarget(this)
        if (target !== undefined) {
          // Frozen schemas skip the cache.
          Reflect.defineProperty(target, '~standard', { value: props })
        }
        return props
      },
    },
    pipe: schemaMethod('pipe', pipe),
    refine: schemaMethod('refine', refine),
    transform: schemaMethod('transform', transform),
  })
  return SchemaReceiver
})()

function schemaMethod<args extends unknown[], result>(
  key: 'pipe' | 'refine' | 'transform',
  method: (this: Schema<any, any>, ...args: args) => result,
): PropertyDescriptor {
  let cacheKey = Symbol(key)
  type Receiver = Schema<any, any> & { [cacheKey]?: (...args: args) => result }
  let boundMethods = new WeakMap<Receiver, (...args: args) => result>()
  return {
    configurable: true,
    enumerable: true,
    get(this: Receiver) {
      // A proxy can forward property writes to its target. Only use the schema's own cache
      // when the receiver has the private field that the constructor installed.
      let target = SchemaReceiver.getCacheTarget(this) as Receiver | undefined
      if (target !== undefined) {
        let bound = target[cacheKey]
        if (bound !== undefined) {
          return bound
        }
        if (Object.isExtensible(target)) {
          bound = method.bind(this)
          target[cacheKey] = bound
          return bound
        }
      }

      let bound = boundMethods.get(this)
      if (bound === undefined) {
        bound = method.bind(this)
        boundMethods.set(this, bound)
      }
      return bound
    },
    set(this: Schema<any, any>, value: (...args: args) => result) {
      Object.defineProperty(this, key, {
        value,
        configurable: true,
        enumerable: true,
        writable: true,
      })
    },
  }
}

function pipe(this: Schema<any, any>, ...checks: Check<any>[]): Schema<any, any> {
  if (checks.length === 0) {
    return this
  }

  let schema = createSchemaNode<PipeSchemaNode>('pipe', runPipe)
  schema.source = this
  schema.checks = checks
  return schema
}

function refine(
  this: Schema<any, any>,
  predicate: (value: any) => boolean,
  message?: string,
): Schema<any, any> {
  let schema = createSchemaNode<RefineSchemaNode>('refine', runRefine)
  schema.source = this
  schema.predicate = predicate
  schema.message = message
  return schema
}

function transform(this: Schema<any, any>, transformer: (value: any) => unknown): Schema<any, any> {
  let schema = createSchemaNode<TransformSchemaNode>('transform', runTransform)
  schema.source = this
  schema.transformer = transformer
  return schema
}

/**
 * Creates a schema object of the given kind. Callers assign the kind's rule data to the
 * returned object, and `run` reads it from `this`.
 *
 * @param kind The schema kind
 * @param run The validation function, called with the schema object as `this`
 * @returns A schema object without its rule data
 */
export function createSchemaNode<node extends SchemaNode>(
  kind: node['kind'],
  run: RunFunction<node>,
): node {
  let schema = new SchemaReceiver() as unknown as node
  schema.kind = kind
  schema['~run'] = run
  return schema
}

function runPipe(this: PipeSchemaNode, value: unknown, context: InternalValidationContext) {
  let result = this.source['~run'](value, context)

  if (result.issues) {
    return result
  }

  for (let check of this.checks) {
    if (!check.check(result.value)) {
      if (!check.code) {
        return { issues: [createIssue(check.message ?? 'Check failed', [...context.path])] }
      }

      return {
        issues: [
          createIssueFromContext(context, {
            code: check.code,
            defaultMessage: check.message ?? 'Check failed',
            input: result.value,
            values: check.values,
          }),
        ],
      }
    }
  }

  return result
}

function runRefine(this: RefineSchemaNode, value: unknown, context: InternalValidationContext) {
  let result = this.source['~run'](value, context)

  if (result.issues) {
    return result
  }

  let predicate = this.predicate

  if (!predicate(result.value)) {
    if (this.message !== undefined) {
      return { issues: [createIssue(this.message, [...context.path])] }
    }

    return {
      issues: [
        createIssueFromContext(context, {
          code: 'refine.failed',
          defaultMessage: 'Refinement failed',
          input: result.value,
        }),
      ],
    }
  }

  return result
}

function runTransform(
  this: TransformSchemaNode,
  value: unknown,
  context: InternalValidationContext,
) {
  let result = this.source['~run'](value, context)

  if (result.issues) {
    return result
  }

  let transformer = this.transformer
  return { value: transformer(result.value) }
}

type IssueDescriptor = {
  code: string
  defaultMessage: string
  input: unknown
  path?: Issue['path']
  values?: Record<string, unknown>
}

/**
 * Creates a sync Standard Schema-compatible schema from a validation function.
 *
 * The validator is opaque: unlike built-in schemas, a custom schema does not describe its rules
 * as data that other tools can read.
 *
 * @param validator Validator that returns either a parsed value or validation issues.
 * @returns A chainable schema object.
 */
export function createSchema<input, output>(validator: Validator<output>): Schema<input, output> {
  let schema = createSchemaNode<CustomSchemaNode>('custom', runCustom)
  schema.validator = validator
  return schema
}

// Built-in validators share one mutable path and copy it when creating issues. Custom validators
// may keep `context.path`, so they always receive their own copy.
function runCustom(this: CustomSchemaNode, value: unknown, context: InternalValidationContext) {
  let validator = this.validator

  if (context.mutablePath) {
    return validator(value, { path: [...context.path], options: context.options })
  }

  return validator(value, context)
}

// Callers load the child's `~run` function themselves. Collections that reuse the same child
// load it once per validation. Loading it here for every kind of child would make the lookup
// megamorphic.
function runAtPath<output>(
  run: Schema<any, output>['~run'],
  schema: Schema<any, output>,
  value: unknown,
  context: InternalValidationContext,
  key: PropertyKey,
): ValidationResult<output> {
  if (context.mutablePath !== true || !Array.isArray(context.path)) {
    let childContext: InternalValidationContext = {
      path: withPath(context.path, key),
      options: context.options,
      mutablePath: false,
    }
    return run.call(schema, value, childContext)
  }

  context.path.push(key)
  try {
    return run.call(schema, value, context)
  } finally {
    context.path.pop()
  }
}

function shouldAbortEarly(options?: ParseOptions): boolean {
  let libraryAbortEarly = (options?.libraryOptions as { abortEarly?: unknown } | undefined)
    ?.abortEarly
  let abortEarly = options?.abortEarly ?? libraryAbortEarly
  return Boolean(abortEarly)
}

function withPath(path: NonNullable<Issue['path']>, key: PropertyKey): NonNullable<Issue['path']> {
  return path.length === 0 ? [key] : [...path, key]
}

function getErrorMap(options?: ParseOptions): ErrorMap | undefined {
  let libraryErrorMap = (options?.libraryOptions as { errorMap?: unknown } | undefined)?.errorMap

  if (typeof options?.errorMap === 'function') {
    return options.errorMap
  }

  if (typeof libraryErrorMap === 'function') {
    return libraryErrorMap as ErrorMap
  }
}

function getLocale(options?: ParseOptions): string | undefined {
  let libraryLocale = (options?.libraryOptions as { locale?: unknown } | undefined)?.locale

  if (typeof options?.locale === 'string') {
    return options.locale
  }

  if (typeof libraryLocale === 'string') {
    return libraryLocale
  }
}

function resolveIssueMessage(options: ParseOptions | undefined, context: ErrorMapContext): string {
  let errorMap = getErrorMap(options)

  if (!errorMap) {
    return context.defaultMessage
  }

  let message = errorMap(context)
  return message ?? context.defaultMessage
}

function createIssueFromContext(context: ValidationContext, descriptor: IssueDescriptor): Issue {
  let path = [...(descriptor.path ?? context.path)]
  let message = resolveIssueMessage(context.options, {
    code: descriptor.code,
    defaultMessage: descriptor.defaultMessage,
    path,
    values: descriptor.values,
    input: descriptor.input,
    locale: getLocale(context.options),
  })

  return createIssue(message, path)
}

/**
 * Creates a Standard Schema issue object.
 *
 * @param message Human-readable validation message.
 * @param path Optional issue path within the input value.
 * @returns A Standard Schema issue.
 */
export function createIssue(message: string, path: Issue['path']): Issue {
  return !path || path.length === 0 ? { message } : { message, path }
}

/**
 * Creates a Standard Schema failure result with a single issue.
 *
 * @param message Human-readable validation message.
 * @param path Optional issue path within the input value.
 * @param options Optional issue metadata used for localized error mapping.
 * @param options.code Optional error code passed to the error map.
 * @param options.values Optional values passed to the error map.
 * @param options.input Optional input value passed to the error map.
 * @param options.parseOptions Optional parse options used for localization and error mapping.
 * @returns A failure result containing one issue.
 */
export function fail(
  message: string,
  path: Issue['path'],
  options?: {
    code?: string
    values?: Record<string, unknown>
    input?: unknown
    parseOptions?: ParseOptions
  },
): StandardSchemaV1.FailureResult {
  if (!options?.code) {
    return { issues: [createIssue(message, path)] }
  }

  path = path && [...path]
  let resolvedMessage = resolveIssueMessage(options.parseOptions, {
    code: options.code,
    defaultMessage: message,
    path,
    values: options.values,
    input: options.input,
    locale: getLocale(options.parseOptions),
  })

  return { issues: [createIssue(resolvedMessage, path)] }
}

/**
 * Create a schema that accepts any value without validation.
 *
 * @returns A schema that produces `unknown`
 */
export function any(): Schema<any, unknown> {
  return createSchemaNode<PrimitiveSchemaNode>('any', runAny)
}

function runAny(value: unknown) {
  return { value }
}

/**
 * Create a schema that validates an array by validating each element with `elementSchema`.
 *
 * @param elementSchema The schema to validate each element
 * @returns A schema that produces an array of validated outputs
 */
export function array<input, output>(
  elementSchema: Schema<input, output>,
): Schema<unknown, output[]> {
  let schema = createSchemaNode<ArraySchemaNode>('array', runArray)
  schema.item = elementSchema
  return schema
}

function runArray(this: ArraySchemaNode, value: unknown, context: InternalValidationContext) {
  if (!Array.isArray(value)) {
    return fail('Expected array', context.path, {
      code: 'type.array',
      input: value,
      parseOptions: context.options,
    })
  }

  let item = this.item
  let run = item?.['~run']
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputValues: unknown[] = new Array(value.length)
  let index = 0

  for (let element of value) {
    let result = runAtPath(run, item, element, context, index)

    if (result.issues) {
      if (abortEarly) {
        return result
      }

      issues.push(...result.issues)
    } else {
      outputValues[index] = result.value
    }

    index += 1
  }

  if (issues.length > 0) {
    return { issues }
  }

  outputValues.length = index
  return { value: outputValues }
}

/**
 * Create a schema that accepts bigints.
 *
 * @returns A schema that produces a `bigint`
 */
export function bigint(): Schema<unknown, bigint> {
  return createSchemaNode<PrimitiveSchemaNode>('bigint', runBigint)
}

function runBigint(value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'bigint') {
    return fail('Expected bigint', context.path, {
      code: 'type.bigint',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value }
}

/**
 * Create a schema that accepts booleans.
 *
 * @returns A schema that produces a `boolean`
 */
export function boolean(): Schema<unknown, boolean> {
  return createSchemaNode<PrimitiveSchemaNode>('boolean', runBoolean)
}

function runBoolean(value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'boolean') {
    return fail('Expected boolean', context.path, {
      code: 'type.boolean',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value }
}

/**
 * Provide a default when the input is `undefined`.
 *
 * @param schema The wrapped schema
 * @param defaultValue A value or function used to produce the default
 * @returns A schema that produces the default when the input is `undefined`
 */
export function defaulted<input, output>(
  schema: Schema<input, output>,
  defaultValue: output | (() => output),
): Schema<input | undefined, output> {
  let node = createSchemaNode<DefaultedSchemaNode>('defaulted', runDefaulted)
  node.source = schema
  node.defaultValue = defaultValue
  return node
}

function runDefaulted(
  this: DefaultedSchemaNode,
  value: unknown,
  context: InternalValidationContext,
) {
  if (value === undefined) {
    let defaultValue = this.defaultValue
    return { value: typeof defaultValue === 'function' ? defaultValue() : defaultValue }
  }

  return this.source['~run'](value, context)
}

/**
 * Create a schema that accepts one of the given values using strict equality (`===`).
 *
 * @param values The allowed values
 * @returns A schema that produces the union of allowed value types
 */
export function enum_<const values extends readonly [unknown, ...unknown[]]>(
  values: values,
): Schema<unknown, values[number]> {
  let schema = createSchemaNode<EnumSchemaNode>('enum', runEnum)
  schema.values = values
  return schema
}

function runEnum(this: EnumSchemaNode, value: unknown, context: InternalValidationContext) {
  let values = this.values

  for (let allowed of values) {
    if (value === allowed) {
      return { value }
    }
  }

  return fail('Expected one of: ' + values.map(String).join(', '), context.path, {
    code: 'enum.invalid_value',
    input: value,
    values: { values: [...values] },
    parseOptions: context.options,
  })
}

/**
 * Create a schema that validates a value is an instance of a class.
 *
 * @param constructor The class constructor to check against
 * @returns A schema that produces the instance type
 */
export function instanceof_<constructor extends abstract new (...args: any[]) => any>(
  constructor: constructor,
): Schema<unknown, InstanceType<constructor>> {
  let schema = createSchemaNode<InstanceofSchemaNode>('instanceof', runInstanceof)
  schema.class = constructor
  return schema
}

function runInstanceof(
  this: InstanceofSchemaNode,
  value: unknown,
  context: InternalValidationContext,
) {
  let constructor = this.class

  if (!(value instanceof constructor)) {
    return fail('Expected instance of ' + constructor.name, context.path, {
      code: 'instanceof.invalid_type',
      input: value,
      values: { constructorName: constructor.name },
      parseOptions: context.options,
    })
  }

  return { value }
}

/**
 * Create a schema that accepts a single literal value using strict equality (`===`).
 *
 * @param literalValue The literal value to match
 * @returns A schema that produces the literal type
 */
export function literal<const value>(literalValue: value): Schema<unknown, value> {
  let schema = createSchemaNode<LiteralSchemaNode>('literal', runLiteral)
  schema.literal = literalValue
  return schema
}

function runLiteral(this: LiteralSchemaNode, value: unknown, context: InternalValidationContext) {
  let literalValue = this.literal

  if (value !== literalValue) {
    return fail('Expected literal value', context.path, {
      code: 'literal.invalid_value',
      input: value,
      values: { expected: literalValue },
      parseOptions: context.options,
    })
  }

  return { value: literalValue }
}

/**
 * Create a schema that validates a Map with typed keys and values.
 *
 * @param keySchema Schema for Map keys
 * @param valueSchema Schema for Map values
 * @returns A schema that produces a `Map<keyOutput, valueOutput>`
 */
export function map<keyInput, keyOutput, valueInput, valueOutput>(
  keySchema: Schema<keyInput, keyOutput>,
  valueSchema: Schema<valueInput, valueOutput>,
): Schema<unknown, Map<keyOutput, valueOutput>> {
  let schema = createSchemaNode<MapSchemaNode>('map', runMap)
  schema.key = keySchema
  schema.value = valueSchema
  return schema
}

function runMap(this: MapSchemaNode, value: unknown, context: InternalValidationContext) {
  if (!(value instanceof Map)) {
    return fail('Expected Map', context.path, {
      code: 'type.map',
      input: value,
      parseOptions: context.options,
    })
  }

  let keySchema = this.key
  let keyRun = keySchema?.['~run']
  let valueSchema = this.value
  let valueRun = valueSchema?.['~run']
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputMap = new Map<unknown, unknown>()

  for (let [key, val] of value) {
    let keyResult = runAtPath(keyRun, keySchema, key, context, key)

    if (keyResult.issues) {
      if (abortEarly) {
        return keyResult
      }

      issues.push(...keyResult.issues)
      continue
    }

    let valueResult = runAtPath(valueRun, valueSchema, val, context, key)

    if (valueResult.issues) {
      if (abortEarly) {
        return valueResult
      }

      issues.push(...valueResult.issues)
      continue
    }

    outputMap.set(keyResult.value, valueResult.value)
  }

  if (issues.length > 0) {
    return { issues }
  }

  return { value: outputMap }
}

/**
 * Create a schema that accepts `null`.
 *
 * @returns A schema that produces `null`
 */
export function null_(): Schema<unknown, null> {
  return createSchemaNode<PrimitiveSchemaNode>('null', runNull)
}

function runNull(value: unknown, context: InternalValidationContext) {
  if (value !== null) {
    return fail('Expected null', context.path, {
      code: 'type.null',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value: null }
}

/**
 * Allow `null` as an input value, short-circuiting validation when `null` is provided.
 *
 * @param schema The wrapped schema
 * @returns A schema that accepts `null` in addition to the wrapped schema
 */
export function nullable<input, output>(
  schema: Schema<input, output>,
): Schema<input | null, output | null> {
  let node = createSchemaNode<WrapperSchemaNode>('nullable', runNullable)
  node.source = schema
  return node
}

function runNullable(this: WrapperSchemaNode, value: unknown, context: InternalValidationContext) {
  if (value === null) {
    return { value: null }
  }

  return this.source['~run'](value, context)
}

/**
 * Create a schema that accepts finite numbers (excluding `NaN` and `Infinity`).
 *
 * @returns A schema that produces a `number`
 */
export function number(): Schema<unknown, number> {
  return createSchemaNode<PrimitiveSchemaNode>('number', runNumber)
}

function runNumber(value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fail('Expected number', context.path, {
      code: 'type.number',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value }
}

function setOutputProperty<value>(
  output: Record<PropertyKey, value>,
  key: PropertyKey,
  value: value,
) {
  if (typeof key === 'string' && key !== '__proto__') {
    output[key] = value
    return
  }

  // Define the property directly with the same attributes as an ordinary assignment.
  Object.defineProperty(output, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

type UnknownKeys = 'strip' | 'passthrough' | 'error'

type ObjectOptions = {
  unknownKeys?: UnknownKeys
}

/**
 * Create a schema that validates an object with a fixed shape.
 *
 * By default, unknown keys are stripped. You can change this via `options.unknownKeys`.
 *
 * @param shape A mapping of keys to schemas
 * @param options Controls unknown key behavior
 * @returns A schema that produces a typed object matching the shape
 */
export function object<shape extends ObjectShape>(
  shape: shape,
  options?: ObjectOptions,
): ObjectSchema<shape> {
  let schema = createSchemaNode<ObjectSchemaNode>('object', runObject)
  schema.entries = shape
  schema.unknownKeys = options?.unknownKeys ?? 'strip'
  return schema as unknown as ObjectSchema<shape>
}

function runObject(this: ObjectSchemaNode, value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('Expected object', context.path, {
      code: 'type.object',
      input: value,
      parseOptions: context.options,
    })
  }

  let entries = this.entries
  let unknownKeys = this.unknownKeys
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputValues: Record<string, unknown> = {}
  let input = value as Record<string, unknown>

  for (let key of Object.keys(entries)) {
    let entry = entries[key]
    let result = runAtPath(entry['~run'], entry, input[key], context, key)

    if (result.issues) {
      if (abortEarly) {
        return result
      }

      issues.push(...result.issues)
    } else {
      if (Object.prototype.hasOwnProperty.call(input, key) || result.value !== undefined) {
        setOutputProperty(outputValues, key, result.value)
      }
    }
  }

  if (unknownKeys === 'passthrough' || unknownKeys === 'error') {
    for (let key in input) {
      if (!Object.prototype.hasOwnProperty.call(input, key)) {
        continue
      }

      if (Object.prototype.hasOwnProperty.call(entries, key)) {
        continue
      }

      if (unknownKeys === 'passthrough') {
        setOutputProperty(outputValues, key, input[key])
      } else {
        let issue = createIssueFromContext(context, {
          code: 'object.unknown_key',
          defaultMessage: 'Unknown key',
          input: input[key],
          path: withPath(context.path, key),
          values: { key },
        })

        if (abortEarly) {
          return { issues: [issue] }
        }

        issues.push(issue)
      }
    }
  }

  if (issues.length > 0) {
    return { issues }
  }

  return { value: outputValues }
}

/**
 * Allow `undefined` as an input value, short-circuiting validation when `undefined` is provided.
 *
 * @param schema The wrapped schema
 * @returns A schema that accepts `undefined` in addition to the wrapped schema
 */
export function optional<input, output>(
  schema: Schema<input, output>,
): Schema<input | undefined, output | undefined> {
  let node = createSchemaNode<WrapperSchemaNode>('optional', runOptional)
  node.source = schema
  return node
}

function runOptional(this: WrapperSchemaNode, value: unknown, context: InternalValidationContext) {
  if (value === undefined) {
    return { value: undefined }
  }

  return this.source['~run'](value, context)
}

/**
 * Create a schema that validates a record (object map) by validating each key and value.
 *
 * @param keySchema Schema used to validate and transform each key
 * @param valueSchema Schema used to validate and transform each value
 * @returns A schema that produces a record of validated keys and values
 */
export function record<keyInput, keyOutput extends PropertyKey, valueInput, valueOutput>(
  keySchema: Schema<keyInput, keyOutput>,
  valueSchema: Schema<valueInput, valueOutput>,
): Schema<unknown, Record<keyOutput, valueOutput>> {
  let schema = createSchemaNode<RecordSchemaNode>('record', runRecord)
  schema.key = keySchema
  schema.value = valueSchema
  return schema
}

function runRecord(this: RecordSchemaNode, value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('Expected object', context.path, {
      code: 'type.object',
      input: value,
      parseOptions: context.options,
    })
  }

  let keySchema = this.key
  let keyRun = keySchema?.['~run']
  let valueSchema = this.value
  let valueRun = valueSchema?.['~run']
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputValues: Record<PropertyKey, unknown> = {}
  let input = value as Record<string, unknown>

  for (let key in input) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) {
      continue
    }

    let keyResult = runAtPath(keyRun, keySchema, key, context, key)

    if (keyResult.issues) {
      if (abortEarly) {
        return keyResult
      }

      issues.push(...keyResult.issues)
      continue
    }

    let valueResult = runAtPath(valueRun, valueSchema, input[key], context, key)

    if (valueResult.issues) {
      if (abortEarly) {
        return valueResult
      }

      issues.push(...valueResult.issues)
      continue
    }

    setOutputProperty(outputValues, keyResult.value, valueResult.value)
  }

  if (issues.length > 0) {
    return { issues }
  }

  return { value: outputValues }
}

/**
 * Create a schema that validates a Set with typed values.
 *
 * @param valueSchema Schema for Set values
 * @returns A schema that produces a `Set<valueOutput>`
 */
export function set<valueInput, valueOutput>(
  valueSchema: Schema<valueInput, valueOutput>,
): Schema<unknown, Set<valueOutput>> {
  let schema = createSchemaNode<SetSchemaNode>('set', runSet)
  schema.value = valueSchema
  return schema
}

function runSet(this: SetSchemaNode, value: unknown, context: InternalValidationContext) {
  if (!(value instanceof Set)) {
    return fail('Expected Set', context.path, {
      code: 'type.set',
      input: value,
      parseOptions: context.options,
    })
  }

  let valueSchema = this.value
  let valueRun = valueSchema?.['~run']
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputSet = new Set<unknown>()
  let index = 0

  for (let item of value) {
    let result = runAtPath(valueRun, valueSchema, item, context, index)

    if (result.issues) {
      if (abortEarly) {
        return result
      }

      issues.push(...result.issues)
    } else {
      outputSet.add(result.value)
    }

    index++
  }

  if (issues.length > 0) {
    return { issues }
  }

  return { value: outputSet }
}

/**
 * Create a schema that accepts strings.
 *
 * @returns A schema that produces a `string`
 */
export function string(): Schema<unknown, string> {
  return createSchemaNode<PrimitiveSchemaNode>('string', runString)
}

function runString(value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'string') {
    return fail('Expected string', context.path, {
      code: 'type.string',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value }
}

/**
 * Create a schema that accepts symbols.
 *
 * @returns A schema that produces a `symbol`
 */
export function symbol(): Schema<unknown, symbol> {
  return createSchemaNode<PrimitiveSchemaNode>('symbol', runSymbol)
}

function runSymbol(value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'symbol') {
    return fail('Expected symbol', context.path, {
      code: 'type.symbol',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value }
}

/**
 * Create a schema that validates a fixed-length tuple.
 *
 * @param items Schemas for each tuple position
 * @returns A schema that produces a typed tuple
 */
export function tuple<items extends Schema<any, any>[]>(
  items: items,
): Schema<unknown, { [index in keyof items]: InferOutput<items[index]> }> {
  let schema = createSchemaNode<TupleSchemaNode>('tuple', runTuple)
  schema.items = items
  return schema
}

function runTuple(this: TupleSchemaNode, value: unknown, context: InternalValidationContext) {
  if (!Array.isArray(value)) {
    return fail('Expected array', context.path, {
      code: 'type.array',
      input: value,
      parseOptions: context.options,
    })
  }

  let items = this.items
  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []
  let outputValues: unknown[] = []

  if (value.length !== items.length) {
    let issue = createIssueFromContext(context, {
      code: 'tuple.length',
      defaultMessage: 'Expected tuple length ' + String(items.length),
      input: value,
      values: { length: items.length },
    })

    if (abortEarly) {
      return { issues: [issue] }
    }

    issues.push(issue)
  }

  let index = 0
  let max = Math.min(value.length, items.length)

  while (index < max) {
    let result = runAtPath(items[index]['~run'], items[index], value[index], context, index)

    if (result.issues) {
      if (abortEarly) {
        return result
      }

      issues.push(...result.issues)
    } else {
      outputValues[index] = result.value
    }

    index += 1
  }

  if (issues.length > 0) {
    return { issues }
  }

  return { value: outputValues }
}

/**
 * Create a schema that accepts `undefined`.
 *
 * @returns A schema that produces `undefined`
 */
export function undefined_(): Schema<unknown, undefined> {
  return createSchemaNode<PrimitiveSchemaNode>('undefined', runUndefined)
}

function runUndefined(value: unknown, context: InternalValidationContext) {
  if (value !== undefined) {
    return fail('Expected undefined', context.path, {
      code: 'type.undefined',
      input: value,
      parseOptions: context.options,
    })
  }

  return { value: undefined }
}

/**
 * Create a discriminated-union schema.
 *
 * The returned schema expects an object with a `discriminator` property and selects a variant schema
 * based on that value.
 *
 * @param discriminator The property name used to select a variant
 * @param variants A mapping from discriminator value to schema
 * @returns A schema that produces the selected variant output type
 */
export function variant<
  key extends PropertyKey,
  variants extends Record<PropertyKey, Schema<any, any>>,
>(discriminator: key, variants: variants): Schema<unknown, InferOutput<variants[keyof variants]>> {
  let schema = createSchemaNode<VariantSchemaNode>('variant', runVariant)
  schema.discriminator = discriminator
  schema.variants = variants
  return schema
}

function runVariant(this: VariantSchemaNode, value: unknown, context: InternalValidationContext) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return fail('Expected object', context.path, {
      code: 'type.object',
      input: value,
      parseOptions: context.options,
    })
  }

  let discriminator = this.discriminator
  let variants = this.variants
  let input = value as Record<PropertyKey, unknown>
  let tag = input[discriminator]

  if (tag === undefined) {
    return fail('Expected discriminator', [...context.path, discriminator], {
      code: 'variant.missing_discriminator',
      input: value,
      values: { discriminator: String(discriminator) },
      parseOptions: context.options,
    })
  }

  if (typeof tag !== 'string' && typeof tag !== 'number' && typeof tag !== 'symbol') {
    return fail('Unknown discriminator', [...context.path, discriminator], {
      code: 'variant.unknown_discriminator',
      input: tag,
      values: { discriminator: String(discriminator) },
      parseOptions: context.options,
    })
  }

  if (!Object.prototype.hasOwnProperty.call(variants, tag)) {
    return fail('Unknown discriminator', [...context.path, discriminator], {
      code: 'variant.unknown_discriminator',
      input: tag,
      values: { discriminator: String(discriminator) },
      parseOptions: context.options,
    })
  }

  return variants[tag]['~run'](value, context)
}

/**
 * Create a schema that tries multiple schemas in order and returns the first success.
 *
 * When `abortEarly` is disabled (default), issues are collected from all failing variants.
 *
 * @param schemas Candidate schemas to try
 * @returns A schema that produces the first successful variant output
 */
export function union<schemas extends Schema<any, any>[]>(
  schemas: schemas,
): Schema<unknown, InferOutput<schemas[number]>> {
  let schema = createSchemaNode<UnionSchemaNode>('union', runUnion)
  schema.members = schemas
  return schema
}

function runUnion(this: UnionSchemaNode, value: unknown, context: InternalValidationContext) {
  let members = this.members

  if (members.length === 0) {
    return fail('No union variant matched', context.path, {
      code: 'union.no_variants',
      input: value,
      parseOptions: context.options,
    })
  }

  let abortEarly = shouldAbortEarly(context.options)
  let issues: Issue[] = []

  for (let member of members) {
    let result = member['~run'](value, context)

    if (result.issues) {
      if (abortEarly) {
        return { issues: result.issues }
      }

      issues.push(...result.issues)

      continue
    }

    return result
  }

  return { issues }
}

/**
 * Error thrown by {@link parse} when validation fails.
 */
export class ValidationError extends Error {
  /**
   * The validation issues produced by the schema.
   */
  issues: ReadonlyArray<Issue>

  /**
   * @param issues The issues produced by schema validation
   * @param message Optional error message (defaults to "Validation failed")
   */
  constructor(issues: ReadonlyArray<Issue>, message = 'Validation failed') {
    super(message)
    this.name = 'ValidationError'
    this.issues = issues
  }
}

/**
 * Validate a value and return the typed output or throw a {@link ValidationError}.
 *
 * @param schema The schema to validate against
 * @param value The value to validate
 * @param options Validation options
 * @returns The validated output value
 * @throws {ValidationError} If validation fails
 */
export function parse<input, output>(
  schema: StandardSchemaV1<input, output>,
  value: unknown,
  options?: ParseOptions,
): output {
  let result = schema['~standard'].validate(value, options) as ValidationResult<output>

  if (result.issues) {
    throw new ValidationError(result.issues)
  }

  return result.value
}

/**
 * Validate a value without throwing.
 *
 * @param schema The schema to validate against
 * @param value The value to validate
 * @param options Validation options
 * @returns A success result with the value, or a failure result with issues
 */
export function parseSafe<input, output>(
  schema: StandardSchemaV1<input, output>,
  value: unknown,
  options?: ParseOptions,
):
  | { success: true; value: output }
  | { success: false; issues: ReadonlyArray<StandardSchemaV1.Issue> } {
  let result = schema['~standard'].validate(value, options) as ValidationResult<output>

  if (result.issues) {
    return { success: false, issues: result.issues }
  }

  return { success: true, value: result.value }
}
