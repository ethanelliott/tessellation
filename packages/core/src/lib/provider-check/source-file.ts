import { blank, maskSource } from './mask-source.js';

export const EVERYTHING = '*';

export interface Imported {
  readonly from: string;
  readonly name: string;
}

export interface Mention {
  readonly name: string;
  readonly line: number;
}

type Groups = readonly (string | undefined)[];

const IMPORT =
  /\bimport\b(?!\s+type\s+(?!from\b|,))\s*(?:([\w$\s{},*]+?)\s*\bfrom\s*)?(['"])( *)\2/g;
const EXPORT_FROM =
  /\bexport\s*(?:\*(?:\s*as\s+([\w$]+))?|\{([^}]*)\})\s*from\s*(['"])( *)\3/g;
const EXPORT_LIST = /\bexport\s*\{([^}]*)\}(?!\s*from\b)/g;
const EXPORT_DECLARATION =
  /\bexport\s+(?:abstract\s+|async\s+)*(?:const|let|var|class|function\*?|enum)\s+(?:([\w$]+)|\{([^}]*)\})/g;
const INJECTING = new Set(['inject', 'liveConfig']);
const CALL = /(?<![\w$.])([\w$]+)\s*(?:<[^<>()]*>)?\(\s*([\w$]+)\s*,?\s*\)/g;
const CREATED = /\buse(?:Class|Existing)\s*:\s*([\w$]+)/g;
const PROVIDED = /\bprovide(?:\s*\(|\s*:)\s*([\w$]+)/g;
const CORE = '@tessellation/core';

export class SourceFile {
  readonly imports = new Map<string, Imported>();
  readonly loads: string[] = [];
  readonly exports = new Map<string, Imported | undefined>();
  readonly spreads: string[] = [];
  private readonly code: string;
  private readonly body: string;

  constructor(private readonly source: string) {
    this.code = maskSource(source);
    this.body = [IMPORT, EXPORT_FROM, EXPORT_LIST].reduce(
      (code, pattern) => code.replaceAll(pattern, blank),
      this.code,
    );
    this.readImports();
    this.readExports();
  }

  get createsInjectors(): boolean {
    return /\bInjector\s*\.\s*create\s*\(/.test(this.code);
  }

  provided(): string[] {
    return [...this.code.matchAll(PROVIDED)].map(([, name = '']) => name);
  }

  injected(): Mention[] {
    return [...this.passedToInject(), ...this.createdByProviders()];
  }

  private createdByProviders(): Mention[] {
    return [...this.code.matchAll(CREATED)].map(({ index, 1: name = '' }) =>
      this.mention(name, index),
    );
  }

  private passedToInject(): Mention[] {
    return [...this.code.matchAll(CALL)]
      .filter(([, callee = '']) => {
        const imported = this.imports.get(callee);
        return imported?.from === CORE && INJECTING.has(imported.name);
      })
      .map(({ index, 2: name }) => this.mention(name, index));
  }

  mentions(name: string): Mention[] {
    const text = name.replaceAll('$', String.raw`\$`);
    const used = String.raw`(?<![\w$]|(?<!\.\.)\.)${text}(?=\s*[.(])`;
    const passed = String.raw`(?<=[(,]\s*)${text}(?=\s*[,)])`;
    return [...this.body.matchAll(new RegExp(`${used}|${passed}`, 'g'))].map(
      ({ index }) => this.mention(name, index),
    );
  }

  private mention(name: string, index: number): Mention {
    return { name, line: this.code.slice(0, index).split('\n').length };
  }

  private readImports(): void {
    for (const match of this.code.matchAll(IMPORT)) {
      const [, clause, , blanks] = groupsOf(match);
      const from = this.specifier(match, blanks);
      const [named = '', list] = groupsOf(clause?.split('{') ?? []);
      const [main = '', namespace] = groupsOf(named.split('*'));
      const byDefault = main.replaceAll(/[\s,]/g, '');
      if (clause === undefined || namespace !== undefined) {
        this.loads.push(from);
      }
      if (byDefault !== '') {
        this.imports.set(byDefault, { from, name: 'default' });
      }
      for (const [name, local] of namesOf(list?.replace('}', ''))) {
        this.imports.set(local, { from, name });
      }
    }
  }

  private readExports(): void {
    this.readPassedOn();
    for (const [, list] of this.code.matchAll(EXPORT_LIST)) {
      for (const [name, exported] of namesOf(list)) {
        this.exports.set(exported, this.imports.get(name));
      }
    }
    for (const match of this.code.matchAll(EXPORT_DECLARATION)) {
      const [, name, pattern = ''] = groupsOf(match);
      for (const declared of name === undefined ? boundBy(pattern) : [name]) {
        this.exports.set(declared, undefined);
      }
    }
    if (/\bexport\s+default\b/.test(this.code)) {
      this.exports.set('default', undefined);
    }
  }

  private readPassedOn(): void {
    for (const match of this.code.matchAll(EXPORT_FROM)) {
      const [, space, list, , blanks] = groupsOf(match);
      const from = this.specifier(match, blanks);
      if (space !== undefined) {
        this.exports.set(space, { from, name: EVERYTHING });
      } else if (list === undefined) {
        this.spreads.push(from);
      }
      for (const [name, exported] of namesOf(list)) {
        this.exports.set(exported, { from, name });
      }
    }
  }

  private specifier(match: RegExpExecArray, blanks = ''): string {
    const end = match.index + match[0].length - 1;
    return this.source.slice(end - blanks.length, end);
  }
}

function groupsOf(found: Groups): Groups {
  return found;
}

function boundBy(pattern: string): string[] {
  return pattern
    .split(',')
    .map((entry) => /([\w$]+)\s*(?:=[^=].*)?$/.exec(entry)?.[1])
    .filter((name) => name !== undefined);
}

function namesOf(list = ''): [name: string, local: string][] {
  return list
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && !/^type\s/.test(entry))
    .map((entry) => {
      const [name = '', local = name] = groupsOf(entry.split(/\s+as\s+/));
      return [name, local];
    });
}
