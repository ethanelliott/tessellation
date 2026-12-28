import type ts from 'typescript';

import type { TypeScript } from './load-typescript.js';

export function importedName(specifier: ts.ImportSpecifier): string {
  return (specifier.propertyName ?? specifier.name).text;
}

export function isDeclared(
  compiler: TypeScript,
  identifier: ts.Identifier,
): boolean {
  const { parent } = identifier;
  const declares = [
    compiler.isVariableDeclaration,
    compiler.isParameter,
    compiler.isBindingElement,
    compiler.isFunctionDeclaration,
    compiler.isFunctionExpression,
    compiler.isClassDeclaration,
    compiler.isClassExpression,
    compiler.isInterfaceDeclaration,
    compiler.isTypeAliasDeclaration,
    compiler.isEnumDeclaration,
    compiler.isModuleDeclaration,
    compiler.isTypeParameterDeclaration,
    compiler.isImportClause,
    compiler.isNamespaceImport,
    compiler.isImportEqualsDeclaration,
    compiler.isImportSpecifier,
  ];
  return declares.some(
    (matches) => matches(parent) && parent.name === identifier,
  );
}

export function namesProperty(
  compiler: TypeScript,
  { parent }: ts.Identifier,
): boolean {
  return (
    compiler.isShorthandPropertyAssignment(parent) ||
    compiler.isExportSpecifier(parent)
  );
}
