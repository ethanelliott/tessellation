import type { AnyTable } from '@tessellation/orm';
import {
  type ColumnConfig,
  metaOf,
  type TableMeta,
} from '@tessellation/orm/dialect';

import type { AdminTable, AdminTableOptions } from './admin-table.js';
import {
  cellOf,
  InvalidValue,
  isEditable,
  isHeavy,
  textOf,
  valueOf,
} from './values.js';

export type AdminRow = Readonly<Record<string, unknown>>;

export interface Field {
  readonly key: string;
  readonly label: string;
  readonly config: ColumnConfig;
  readonly isKey: boolean;
  readonly readOnly: boolean;
  readonly optional: boolean;
}

export interface Reference {
  readonly relation: string;
  readonly target: string;
  readonly to: string;
}

const SECRET = /password|secret|token|hash|recovery|api_?key/i;
const TITLES = ['name', 'title', 'label', 'email', 'subject', 'slug'];
const LIST_LENGTH = 8;

export class TableView {
  readonly table: AnyTable;
  readonly options: AdminTableOptions<AnyTable>;
  readonly meta: TableMeta;
  readonly name: string;
  readonly label: string;
  readonly fields: readonly Field[];
  readonly listed: readonly Field[];
  readonly searched: readonly Field[];
  readonly references: ReadonlyMap<string, Reference>;
  readonly lightKeys: readonly string[];
  readonly hasPages: boolean;
  readonly canCreate: boolean;
  readonly canDelete: boolean;

  constructor({ table, options }: AdminTable) {
    this.table = table;
    this.options = options;
    this.meta = metaOf(table);
    const { name, columns, keys, primaryKey, view } = this.meta;
    const readOnly = options.readOnly === true || view !== undefined;
    this.name = name;
    this.label = options.label ?? words(name);
    const hidden = keys.filter((key) => this.isHidden(key));
    this.fields = keys
      .filter((key) => !hidden.includes(key))
      .map((key) => this.field(key));
    this.listed = this.named(options.list) ?? this.fields.slice(0, LIST_LENGTH);
    this.searched =
      this.named(options.search) ??
      this.fields.filter(
        ({ config }) =>
          config.kind === 'text' &&
          config.values === undefined &&
          isEditable(config),
      );
    this.references = this.findReferences();
    this.lightKeys = keys.filter((key) => !isHeavy(columns[key].config));
    this.hasPages =
      primaryKey.length > 0 &&
      primaryKey.every((key) => isEditable(columns[key].config));
    this.canDelete = this.hasPages && options.delete !== false && !readOnly;
    this.canCreate =
      options.create !== false &&
      !readOnly &&
      hidden.every((key) => isOptional(columns[key].config)) &&
      this.fields.every(({ readOnly, optional }) => !readOnly || optional);
  }

  titleOf(row: AdminRow): string {
    const { title } = this.options;
    if (title !== undefined) {
      return title(row);
    }
    const field = TITLES.map((key) => this.fieldOf(key)).find(
      (named) => named !== undefined,
    );
    const text =
      field === undefined ? '' : cellOf(field.config, row[field.key]);
    return text === '' ? this.keyText(row) : text;
  }

  fieldOf(key: string): Field | undefined {
    return this.fields.find((field) => field.key === key);
  }

  keyText(row: AdminRow): string {
    return this.keyParts(row).join(', ');
  }

  keySegment(row: AdminRow): string {
    return encodeURIComponent(
      this.keyParts(row).map(encodeURIComponent).join(','),
    );
  }

  whereRow(row: AdminRow): Record<string, unknown> {
    return Object.fromEntries(
      this.meta.primaryKey.map((key) => [key, row[key]]),
    );
  }

  whereKey(segment: string): Record<string, unknown> | undefined {
    const { primaryKey, columns } = this.meta;
    const parts = segment.split(',');
    if (!this.hasPages || parts.length !== primaryKey.length) {
      return undefined;
    }
    try {
      return Object.fromEntries(
        primaryKey.map((key, index) => [
          key,
          valueOf(columns[key].config, decodeURIComponent(parts[index])),
        ]),
      );
    } catch (error) {
      if (error instanceof InvalidValue || error instanceof URIError) {
        return undefined;
      }
      throw error;
    }
  }

  private keyParts(row: AdminRow): string[] {
    const { primaryKey, columns } = this.meta;
    return primaryKey.map((key) => textOf(columns[key].config, row[key]));
  }

  private isHidden(key: string): boolean {
    const { hide = [], show = [] } = this.options;
    return hide.includes(key) || (SECRET.test(key) && !show.includes(key));
  }

  private named(keys: readonly string[] | undefined): Field[] | undefined {
    return keys?.map((key) => {
      const field = this.fieldOf(key);
      if (field === undefined) {
        throw new Error(
          `The admin site cannot list or search ${this.name}.${key}, which it hides. Add it to show.`,
        );
      }
      return field;
    });
  }

  private field(key: string): Field {
    const { columns, primaryKey } = this.meta;
    const { config } = columns[key];
    const { readOnly = [] } = this.options;
    return {
      key,
      label: words(key),
      config,
      isKey: primaryKey.includes(key),
      readOnly:
        readOnly === true ||
        this.meta.view !== undefined ||
        readOnly.includes(key) ||
        !isEditable(config) ||
        isManaged(config),
      optional: isOptional(config),
    };
  }

  private findReferences(): Map<string, Reference> {
    return new Map(
      Object.entries(this.meta.relations).flatMap(([relation, details]) =>
        details.kind === 'one'
          ? [
              [
                details.from,
                {
                  relation,
                  target: metaOf(details.target).name,
                  to: details.to,
                },
              ] as const,
            ]
          : [],
      ),
    );
  }
}

function isManaged({
  kind,
  role,
  onUpdate,
  generated,
  default: value,
}: ColumnConfig): boolean {
  return (
    kind === 'id' ||
    role !== undefined ||
    onUpdate !== undefined ||
    generated !== undefined ||
    value?.kind === 'now'
  );
}

function isOptional(config: ColumnConfig): boolean {
  return (
    config.kind === 'id' ||
    config.nullable ||
    config.generated !== undefined ||
    config.scopedTo !== undefined ||
    config.default !== undefined ||
    config.defaultFn !== undefined
  );
}

function words(name: string): string {
  const text = name
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .replaceAll('_', ' ')
    .toLowerCase()
    .replace(/ id$/, '');
  return text === 'id'
    ? 'ID'
    : `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
