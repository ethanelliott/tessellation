/** A value for a placeholder. Numbers and dates are written the way of the locale. */
export type MessageValue = string | number | Date;

/**
 * The forms of a message that depends on the number `count`, by the plural
 * categories of its language, such as `one` and `other`, or an exact number,
 * such as `=0`.
 */
export type PluralMessage = {
  readonly other: string;
} & Readonly<
  Partial<Record<`=${number}` | Exclude<Intl.LDMLPluralRule, 'other'>, string>>
>;

/** Text with placeholders such as `{name}`, or its plural forms. */
export type Message = string | PluralMessage;

/** Messages by key. */
export type MessageCatalog = Readonly<Record<string, Message>>;

type Trim<S extends string> = S extends ` ${infer Rest}` | `${infer Rest} `
  ? Trim<Rest>
  : S;

type ValueOf<Format extends string> =
  Trim<Format> extends `number${string}`
    ? number
    : Trim<Format> extends `${'date' | 'time'}${string}`
      ? Date | number
      : never;

type Placeholder<Inside extends string> =
  Inside extends `${infer Name},${infer Format}`
    ? [Trim<Name>, ValueOf<Format>]
    : [Trim<Inside>, MessageValue];

type Placeholders<Text extends string> =
  Text extends `${string}{${infer Inside}}${infer Rest}`
    ? Placeholder<Inside> | Placeholders<Rest>
    : never;

type Named<Text extends string> = {
  readonly [P in Placeholders<Text> as P[0]]: P[1];
};

/** The parameters a message needs, from its placeholders. */
export type MessageParams<M> = M extends string
  ? string extends M
    ? Readonly<Record<string, MessageValue>>
    : Named<M>
  : { readonly count: number } & Omit<Named<M[keyof M] & string>, 'count'>;

export type ParamsArgument<M> = string extends M
  ? [params?: MessageParams<M>]
  : keyof MessageParams<M> extends never
    ? []
    : [params: MessageParams<M>];

/** Messages in another language. Those left out are shown in the source language. */
export type Translation<M> = { readonly [Key in keyof M]?: Message };
