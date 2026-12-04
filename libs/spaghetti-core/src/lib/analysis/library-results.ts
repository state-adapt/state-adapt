import * as ts from 'typescript';
import { LibraryResultDefinition } from './models';

/**
 * Entries that always apply after the project's own `libraryResults`, so a project
 * entry for the same method wins. A new element belongs to nothing until it is
 * inserted, but `document.body` shows that a document holds elements, so without this
 * entry the guess would be that `document.createElement('div')` returns global state.
 */
export const defaultLibraryResults: readonly LibraryResultDefinition[] = [
  { methods: ['Document.createElement', 'Document.createElementNS'], returns: 'fresh' },
];

export interface ConfiguredLibraryResult {
  returns: LibraryResultDefinition['returns'];
  /** Where the called method or function is declared, when the checker knows. */
  declaration?: ts.Declaration;
}

/**
 * The first `libraryResults` entry that matches a call. `receiver` is the object a
 * method is called on, and is absent for a function call, including a call through a
 * module namespace such as `jotai.createStore()`.
 */
export function configuredLibraryResult(
  call: ts.CallExpression,
  receiver: ts.Expression | undefined,
  definitions: readonly LibraryResultDefinition[],
  checker: ts.TypeChecker,
): ConfiguredLibraryResult | undefined {
  const callee = skipParentheses(call.expression);
  const nameNode = ts.isPropertyAccessExpression(callee)
    ? callee.name
    : ts.isElementAccessExpression(callee)
    ? callee.argumentExpression
    : callee;
  let symbol = checker.getSymbolAtLocation(nameNode);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  const declarations = symbol?.declarations ?? [];
  const packages = new Set(declarations.flatMap(packagesOf));
  const name =
    ts.isIdentifier(nameNode) || ts.isStringLiteralLike(nameNode)
      ? nameNode.text
      : undefined;

  let typeNames: Set<string> | undefined;
  const isMethod = (method: string): boolean => {
    const dot = method.lastIndexOf('.');
    if (dot === -1) return method === name;
    if (method.slice(dot + 1) !== name || !receiver) return false;
    if (!typeNames) typeNames = ownerNames(receiver, declarations, checker);
    return typeNames.has(method.slice(0, dot));
  };
  // `export default function createStore()` is exported as `default`.
  const functionNames = new Set(symbol ? [symbol.name] : []);
  for (const declaration of declarations) {
    const declared = ts.getNameOfDeclaration(declaration);
    if (declared && ts.isIdentifier(declared)) functionNames.add(declared.text);
  }

  const definition = definitions.find(definition => {
    if (definition.packages && !definition.packages.some(item => packages.has(item)))
      return false;
    // An entry with only `packages` covers every call into those packages.
    if (!definition.methods && !definition.functions)
      return !!definition.packages?.length;
    return receiver
      ? !!name && !!definition.methods?.some(isMethod)
      : !!definition.functions?.some(fn => functionNames.has(fn));
  });
  return definition
    ? {
        returns: definition.returns,
        ...(declarations[0] ? { declaration: declarations[0] } : {}),
      }
    : undefined;
}

/**
 * The names a method can be qualified with: the types that declare it, as
 * `ComponentStore` declares `select`, and the type of the object it is called on, as
 * in `UsersStore`, which extends `ComponentStore`.
 */
function ownerNames(
  receiver: ts.Expression,
  declarations: readonly ts.Declaration[],
  checker: ts.TypeChecker,
): Set<string> {
  const names = new Set<string>();
  for (const declaration of declarations) {
    const owner = declaration.parent;
    if ((ts.isClassLike(owner) || ts.isInterfaceDeclaration(owner)) && owner.name)
      names.add(owner.name.text);
    else if (ts.isTypeLiteralNode(owner) && ts.isTypeAliasDeclaration(owner.parent))
      names.add(owner.parent.name.text);
  }
  const type = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  for (const part of type.isUnion() ? type.types : [type]) {
    if (part.aliasSymbol) names.add(part.aliasSymbol.name);
    if (part.symbol && !part.symbol.name.startsWith('__')) names.add(part.symbol.name);
  }
  return names;
}

/**
 * The package a declaration comes from: the `declare module` block around it, or the
 * `node_modules` folder its file is in. Types from `@types/react` belong to `react`.
 */
function packagesOf(declaration: ts.Declaration): string[] {
  for (let node: ts.Node | undefined = declaration; node; node = node.parent)
    if (ts.isModuleDeclaration(node) && ts.isStringLiteral(node.name))
      return [node.name.text];
  const fileName = declaration.getSourceFile().fileName.replace(/\\/g, '/');
  const start = fileName.lastIndexOf('/node_modules/');
  if (start === -1) return [];
  const name = /^(@[^/]+\/)?[^/]+/.exec(
    fileName.slice(start + '/node_modules/'.length),
  )?.[0];
  if (!name) return [];
  const typesFor = /^@types\/(.+)$/.exec(name)?.[1];
  return typesFor ? [name, typesFor.replace(/^(.+)__(.+)$/, '@$1/$2')] : [name];
}

function skipParentheses(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isNonNullExpression(current))
    current = current.expression;
  return current;
}
