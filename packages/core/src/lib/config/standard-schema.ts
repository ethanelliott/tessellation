/** The [Standard Schema](https://standardschema.dev) interface, implemented by Zod, Valibot and others. */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly '~standard': StandardSchemaProps<Input, Output>;
}

interface StandardSchemaProps<Input = unknown, Output = Input> {
  readonly version: 1;
  readonly vendor: string;
  readonly validate: (
    value: unknown,
  ) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>;
  readonly types?: StandardSchemaTypes<Input, Output> | undefined;
}

type StandardSchemaResult<Output> =
  StandardSchemaSuccess<Output> | StandardSchemaFailure;

interface StandardSchemaSuccess<Output> {
  readonly value: Output;
  readonly issues?: undefined;
}

interface StandardSchemaFailure {
  readonly issues: readonly StandardSchemaIssue[];
}

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?:
    readonly (PropertyKey | StandardSchemaPathSegment)[] | undefined;
}

interface StandardSchemaPathSegment {
  readonly key: PropertyKey;
}

interface StandardSchemaTypes<Input = unknown, Output = Input> {
  readonly input: Input;
  readonly output: Output;
}

/** The type a schema produces. */
export type InferSchemaOutput<Schema extends StandardSchemaV1> = NonNullable<
  Schema['~standard']['types']
>['output'];

/** The type a schema accepts. */
export type InferSchemaInput<Schema extends StandardSchemaV1> = NonNullable<
  Schema['~standard']['types']
>['input'];
