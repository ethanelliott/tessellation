import type ts from 'typescript';

import { Edits } from './edits.js';
import type { TypeScript } from './load-typescript.js';
import { importedName, isDeclared, namesProperty } from './names.js';
import { parse } from './parse.js';

const TYPE_ONLY_IMPORT = /^import\s+type\s*\{/;

interface NamedImport {
  readonly declaration: ts.ImportDeclaration;
  readonly module: string;
  readonly isTypeOnly: boolean;
  readonly elements: readonly ts.ImportSpecifier[];
}

export class Source {
  private readonly checker: ts.TypeChecker;
  private readonly edits = new Edits();
  private readonly removed = new Set<ts.ImportSpecifier>();
  private readonly renamed = new Map<ts.ImportSpecifier, string>();
  private readonly replaced = new Map<ts.ImportDeclaration, string>();
  private readonly imports: readonly NamedImport[];
  private readonly identifiers: readonly ts.Identifier[];
  private readonly file: ts.SourceFile;

  constructor(
    readonly compiler: TypeScript,
    path: string,
    private readonly text: string,
  ) {
    const { file, checker } = parse(compiler, path, text);
    this.checker = checker;
    this.file = file;
    this.imports = file.statements.flatMap((statement) =>
      this.namedImport(statement),
    );
    this.identifiers = this.nodes(compiler.isIdentifier);
  }

  imported(module: string, name: string): ts.ImportSpecifier[] {
    return this.importsOf(module)
      .flatMap(({ elements }) => elements)
      .filter((element) => importedName(element) === name);
  }

  references(specifier: ts.ImportSpecifier): ts.Identifier[] {
    const symbol = this.checker.getSymbolAtLocation(specifier.name);
    return this.identifiers.filter(
      (identifier) =>
        identifier.text === specifier.name.text &&
        identifier.parent !== specifier &&
        this.checker.getSymbolAtLocation(identifier) === symbol,
    );
  }

  callsOf(specifier: ts.ImportSpecifier): ts.CallExpression[] {
    return this.references(specifier).flatMap((reference) =>
      this.compiler.isCallExpression(reference.parent) &&
      reference.parent.expression === reference
        ? [reference.parent]
        : [],
    );
  }

  nodes<T extends ts.Node>(matches: (node: ts.Node) => node is T): T[] {
    return this.within(this.file, matches);
  }

  within<T extends ts.Node>(
    root: ts.Node,
    matches: (node: ts.Node) => node is T,
  ): T[] {
    const found: T[] = matches(root) ? [root] : [];
    root.forEachChild((child) => {
      found.push(...this.within(child, matches));
    });
    return found;
  }

  symbolOf(node: ts.Node): ts.Symbol | undefined {
    return this.checker.getSymbolAtLocation(node);
  }

  slice(start: number, end: number): string {
    return this.text.slice(start, end);
  }

  replaceRange(start: number, end: number, text: string): void {
    this.edits.replace(start, end, text);
  }

  replace(node: ts.Node, text: string): void {
    this.edits.replace(node.getStart(), node.getEnd(), text);
  }

  insertBefore(node: ts.Node, text: string): void {
    this.edits.insert(node.getStart(), text);
  }

  insertAfter(node: ts.Node, text: string): void {
    this.edits.insert(node.getEnd(), text);
  }

  addOnlyArgument(call: ts.CallExpression, text: string): void {
    this.edits.insert(call.getEnd() - 1, text);
  }

  rename(specifier: ts.ImportSpecifier, name: string): void {
    const siblings = this.siblingsOf(specifier);
    if (
      specifier.propertyName !== undefined ||
      this.mustKeepLocalName(specifier, name)
    ) {
      const modifier = specifier.isTypeOnly ? 'type ' : '';
      this.replace(specifier, `${modifier}${name} as ${specifier.name.text}`);
      return;
    }
    for (const reference of this.references(specifier)) {
      this.replace(reference, name);
    }
    if (siblings.some((sibling) => this.bindsName(sibling, name))) {
      this.removed.add(specifier);
    } else {
      this.replace(specifier.name, name);
      this.renamed.set(specifier, name);
    }
  }

  moveImports(from: string, to: string, names: ReadonlySet<string>): void {
    for (const source of this.importsOf(from)) {
      const moved = source.elements.filter((element) =>
        names.has(importedName(element)),
      );
      if (moved.length > 0) {
        this.move(source, moved, to);
      }
    }
  }

  result(): string {
    for (const named of this.imports) {
      if (named.elements.every((element) => this.removed.has(element))) {
        this.replaceDeclaration(named);
      } else {
        this.removeElements(named);
      }
    }
    return this.edits.applyTo(this.text);
  }

  private importsOf(module: string): NamedImport[] {
    return this.imports.filter((candidate) => candidate.module === module);
  }

  private namedImport(statement: ts.Statement): NamedImport[] {
    const { compiler } = this;
    if (
      !compiler.isImportDeclaration(statement) ||
      !compiler.isStringLiteral(statement.moduleSpecifier)
    ) {
      return [];
    }
    const bindings = statement.importClause?.namedBindings;
    if (
      bindings === undefined ||
      !compiler.isNamedImports(bindings) ||
      bindings.elements.length === 0
    ) {
      return [];
    }
    return [
      {
        declaration: statement,
        module: statement.moduleSpecifier.text,
        isTypeOnly: TYPE_ONLY_IMPORT.test(statement.getText()),
        elements: bindings.elements,
      },
    ];
  }

  private siblingsOf(specifier: ts.ImportSpecifier): ts.ImportSpecifier[] {
    const module = this.imports.find(({ elements }) =>
      elements.includes(specifier),
    )?.module;
    return this.imports
      .filter((candidate) => candidate.module === module)
      .flatMap(({ elements }) => elements);
  }

  private bindsName(element: ts.ImportSpecifier, name: string): boolean {
    return (
      this.renamed.get(element) === name ||
      (element.name.text === name && importedName(element) === name)
    );
  }

  private mustKeepLocalName(
    specifier: ts.ImportSpecifier,
    name: string,
  ): boolean {
    const own = new Set<ts.Node>(
      this.siblingsOf(specifier).filter((sibling) =>
        this.bindsName(sibling, name),
      ),
    );
    return this.identifiers.some(
      (identifier) =>
        (identifier.text === specifier.name.text &&
          namesProperty(this.compiler, identifier)) ||
        (identifier.text === name &&
          isDeclared(this.compiler, identifier) &&
          !own.has(identifier.parent)),
    );
  }

  private move(
    { declaration, elements, isTypeOnly }: NamedImport,
    moved: readonly ts.ImportSpecifier[],
    to: string,
  ): void {
    for (const element of moved) {
      this.removed.add(element);
    }
    const names = moved.map((element) => element.getText()).join(', ');
    const target = this.importsOf(to).find(
      (candidate) => candidate.isTypeOnly === isTypeOnly,
    );
    const last = target?.elements.at(-1);
    if (last !== undefined) {
      this.insertAfter(last, `, ${names}`);
      return;
    }
    const keyword = isTypeOnly ? 'import type' : 'import';
    const quote = declaration.moduleSpecifier.getText().charAt(0);
    const semicolon = declaration.getText().endsWith(';') ? ';' : '';
    const statement = `${keyword} { ${names} } from ${quote}${to}${quote}${semicolon}`;
    if (moved.length === elements.length) {
      this.replaced.set(declaration, statement);
    } else {
      this.insertAfter(declaration, `\n${statement}`);
    }
  }

  private replaceDeclaration({ declaration }: NamedImport): void {
    const statement = this.replaced.get(declaration);
    if (statement !== undefined) {
      this.replace(declaration, statement);
      return;
    }
    const end = declaration.getEnd();
    const lineBreak = /^\r?\n/.exec(this.text.slice(end))?.[0] ?? '';
    this.edits.replace(declaration.getStart(), end + lineBreak.length, '');
  }

  private removeElements({ elements }: NamedImport): void {
    const lastKept = elements.findLastIndex(
      (element) => !this.removed.has(element),
    );
    for (const [index, element] of elements.entries()) {
      if (!this.removed.has(element)) {
        continue;
      }
      const [start, end] =
        index < lastKept
          ? [element.getStart(), elements[index + 1].getStart()]
          : [elements[index - 1].getEnd(), element.getEnd()];
      this.edits.replace(start, end, '');
    }
  }
}
