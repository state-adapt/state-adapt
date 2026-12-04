import * as path from 'node:path';
import * as ts from 'typescript';
import {
  Declaration,
  Distance,
  ResourceOrigin,
  ResourceProvenance,
  SourceLocation,
  UnknownOriginReason,
} from './models';
import { isAssignmentOperator, isFunction, locationOf } from './ast';
import { folderDistance } from './call-resolution';
import { AnalysisFacts, emptyAnalysisFacts } from './analysis-facts';
import { isStaticNamespace } from './call-metadata';
import { configuredLibraryResult } from './library-results';
import {
  resultMayComeFromArgument,
  resultMayComeFromReceiver,
  returnsPromiseOrObservable,
} from './receiver-types';
import { distinctResourceOrigins, resourceDistanceRank } from './resource-provenance';
import { resolveDeclaration, Scope } from './scopes';

export interface ResolvedResource {
  name: string;
  declaration?: Declaration;
  provenance: ResourceProvenance;
  distance: Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'>;
  global: boolean;
  /** At least one origin could not be identified. */
  unknown: boolean;
  /** Rest-parameter elements reached while tracing this value. */
  restElements: RestElementBinding[];
  /** Property paths from each parameter origin to this value. */
  propertyPaths: PropertyPathBinding[];
  /** True when value tracing reached its configured depth limit. */
  truncated: boolean;
}

export interface RestElementBinding {
  /** The rest parameter declaration, as in the parameter origin's `location`. */
  parameter: SourceLocation;
  parameterIndex: number;
  /** Null when the element cannot be selected statically. */
  elementIndex: number | null;
}

/**
 * How a value was reached from a parameter: `state.inner.x = 1` mutates `state`
 * through the path `['inner']`. Callers follow the path into the argument they pass.
 */
export interface PropertyPathBinding {
  /** The parameter declaration, as in the parameter origin's `location`. */
  parameter: SourceLocation;
  /** The rest element the path starts from, as in `RestElementBinding`. */
  elementIndex?: number | null;
  /** Static property names from the parameter, or its rest element, to the value. */
  path: string[];
  /**
   * The value derives from the end of the path without being a property of it, as
   * with `state.items[i]`, so nothing may be appended to the path.
   */
  closed: boolean;
}

interface OriginCandidate {
  kind: ResourceOrigin['kind'];
  reason?: UnknownOriginReason;
  node?: ts.Node;
  declarationNode?: ts.Declaration;
  scopeDistance: number;
  parameterIndex?: number;
  restElementIndex?: number | null;
  /** See `PropertyPathBinding.path`; only kept for parameter origins. */
  propertyPath?: readonly string[];
  /** See `PropertyPathBinding.closed`. */
  propertyPathClosed?: boolean;
}

interface Anchor {
  node: ts.Declaration;
  scopeDistance: number;
}

interface TraceResult {
  origins: OriginCandidate[];
  fallback?: Anchor;
  truncated?: boolean;
}

interface TraceContext {
  checker: ts.TypeChecker;
  facts: AnalysisFacts;
  analyzedFiles: ReadonlySet<ts.SourceFile>;
  scopes: Map<ts.Node, Scope>;
  substitutions: ReadonlyMap<ts.ParameterDeclaration, ts.Expression>;
  active: Set<ts.Node>;
  depth: number;
  maxDepth: number;
}

const defaultMaxResourceTraceDepth = 40;

export function resolveResource(
  target: ts.Expression,
  from: ts.Node,
  sourceFile: ts.SourceFile,
  scopes: Map<ts.Node, Scope>,
  checker: ts.TypeChecker,
  analyzedFiles: ReadonlySet<ts.SourceFile>,
  maxDepth = defaultMaxResourceTraceDepth,
  writesBinding = false,
  facts: AnalysisFacts = emptyAnalysisFacts,
): ResolvedResource {
  const expression = unwrap(target);
  const identifier = displayIdentifier(expression);
  const name = identifier?.text ?? expression.getText(sourceFile);
  const context: TraceContext = {
    checker,
    facts,
    analyzedFiles,
    scopes,
    substitutions: new Map(),
    active: new Set(),
    depth: 0,
    maxDepth,
  };
  const traced =
    writesBinding && ts.isIdentifier(expression)
      ? traceIdentifier(expression, context, true)
      : traceValue(expression, context);
  const origins = distinctOrigins(
    traced.origins.map(origin =>
      origin.kind === 'unknown' && !origin.node && traced.fallback
        ? {
            ...origin,
            node: traced.fallback.node,
            declarationNode: traced.fallback.node,
            scopeDistance: traced.fallback.scopeDistance,
          }
        : origin,
    ),
  );
  const isGlobal = origins.some(origin => origin.kind === 'global');
  const distanceOrigin = worstOrigin(origins, traced.fallback, from, sourceFile);
  const declarationNode = distanceOrigin?.declarationNode ?? traced.fallback?.node;
  const declaration = declarationNode
    ? declarationFrom(declarationNode, identifier?.text ?? name)
    : undefined;
  const publicOrigins = distinctResourceOrigins(
    origins.map(origin => publicOrigin(origin, identifier?.text ?? name)),
  );
  const unknownCount = publicOrigins.filter(origin => origin.kind === 'unknown').length;
  const provenance: ResourceProvenance = {
    confidence:
      unknownCount === publicOrigins.length
        ? 'unknown'
        : unknownCount > 0
        ? 'partial'
        : 'proven',
    origins: publicOrigins,
  };
  return {
    name,
    ...(declaration ? { declaration } : {}),
    provenance,
    distance: distanceOrigin?.distance ?? zeroDistance(),
    global: isGlobal,
    unknown: provenance.confidence !== 'proven',
    truncated: Boolean(traced.truncated),
    restElements: origins.flatMap(origin =>
      origin.parameterIndex !== undefined &&
      origin.restElementIndex !== undefined &&
      origin.node
        ? [
            {
              parameter: locationOf(origin.node, origin.node.getSourceFile()),
              parameterIndex: origin.parameterIndex,
              elementIndex: origin.restElementIndex,
            },
          ]
        : [],
    ),
    propertyPaths: origins.flatMap(origin =>
      origin.parameterIndex !== undefined && origin.node
        ? [
            {
              parameter: locationOf(origin.node, origin.node.getSourceFile()),
              ...(origin.restElementIndex !== undefined
                ? { elementIndex: origin.restElementIndex }
                : {}),
              path: [...(origin.propertyPath ?? [])],
              closed: Boolean(origin.propertyPathClosed),
            },
          ]
        : [],
    ),
  };
}

/**
 * Follow a callee's property path into the argument a caller passed. Object literals,
 * nested literals and shorthand properties are followed one property at a time. The
 * first value that is not an object literal stands for the value at the rest of the
 * path. When a literal does not statically define the next property, as with a
 * spread or computed key, the whole argument stands for the value.
 */
export function followPropertyPath(
  argument: ts.Expression,
  path: readonly string[],
): { expression: ts.Expression; remaining: string[] } {
  let expression = argument;
  for (let index = 0; index < path.length; index += 1) {
    const value = unwrap(expression);
    if (!ts.isObjectLiteralExpression(value))
      return { expression, remaining: path.slice(index) };
    const property = literalProperty(value, path[index]);
    if (!property) return { expression: argument, remaining: [] };
    expression = property;
  }
  return { expression, remaining: [] };
}

/** Extend a resolved argument's own parameter paths by the part the caller did not consume. */
export function withRemainingPropertyPath(
  resource: ResolvedResource,
  remaining: readonly string[],
): ResolvedResource {
  if (remaining.length === 0) return resource;
  return {
    ...resource,
    propertyPaths: resource.propertyPaths.map(binding =>
      binding.closed ? binding : { ...binding, path: [...binding.path, ...remaining] },
    ),
  };
}

/** The value a literal gives `name`, unless a later spread or computed key may replace it. */
function literalProperty(
  literal: ts.ObjectLiteralExpression,
  name: string,
): ts.Expression | undefined {
  for (let index = literal.properties.length - 1; index >= 0; index -= 1) {
    const property = literal.properties[index];
    if (ts.isSpreadAssignment(property)) return undefined;
    const key = staticPropertyName(property.name);
    if (key === undefined) return undefined;
    if (key !== name) continue;
    if (ts.isPropertyAssignment(property)) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property)) return property.name;
    return undefined;
  }
  return undefined;
}

function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name)) return name.text;
  if (ts.isNumericLiteral(name)) return String(Number(name.text));
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression))
    return name.expression.text;
  return undefined;
}

/**
 * Add property steps to the path of every parameter origin that is still open. A
 * null step is a value derived from the path, such as an element or a call result,
 * and closes it. A path only starts once a rest element has been selected.
 */
function extendPropertyPath(
  result: TraceResult,
  steps: ReadonlyArray<string | null>,
): TraceResult {
  if (steps.length === 0) return result;
  const end = steps.indexOf(null);
  const named = (end < 0 ? steps : steps.slice(0, end)) as string[];
  return {
    ...result,
    origins: result.origins.map(origin => {
      if (origin.parameterIndex === undefined || origin.propertyPathClosed) return origin;
      if (isWholeRestParameter(origin)) return { ...origin, propertyPathClosed: true };
      return {
        ...origin,
        propertyPath: [...(origin.propertyPath ?? []), ...named],
        ...(end >= 0 ? { propertyPathClosed: true } : {}),
      };
    }),
  };
}

function isWholeRestParameter(origin: OriginCandidate): boolean {
  return Boolean(
    origin.node &&
      ts.isParameter(origin.node) &&
      origin.node.dotDotDotToken &&
      origin.restElementIndex === undefined,
  );
}

function traceValue(expression: ts.Expression, context: TraceContext): TraceResult {
  if (context.depth >= context.maxDepth) return unknown('trace-limit', true);
  if (context.active.has(expression)) return unknown('trace-limit');
  const unwrapped = unwrap(expression);
  if (unwrapped !== expression) return traceValue(unwrapped, context);
  const next = enter(context, expression);

  if (isAllocationExpression(expression) || isPrimitiveValue(expression))
    return { origins: [{ kind: 'allocation', node: expression, scopeDistance: 0 }] };
  if (ts.isIdentifier(expression)) return traceIdentifier(expression, next);
  if (ts.isPropertyAccessExpression(expression)) {
    if (
      expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isIdentifier(expression.name)
    )
      return traceIdentifier(expression.name, next);
    const traced = traceValue(expression.expression, next);
    // The written property is the slot being changed, not a step to the mutated object.
    if (isDirectlyMutated(expression)) return traced;
    return extendPropertyPath(traced, [
      ts.isIdentifier(expression.name) ? expression.name.text : null,
    ]);
  }
  if (ts.isElementAccessExpression(expression)) {
    const traced = traceValue(expression.expression, next);
    const elementIndex = numericElementIndex(expression.argumentExpression);
    const mutated = isDirectlyMutated(expression);
    const key = expression.argumentExpression;
    const step = ts.isStringLiteralLike(key) ? key.text : null;
    return {
      ...traced,
      origins: traced.origins.map(origin =>
        origin.parameterIndex !== undefined &&
        origin.declarationNode &&
        ts.isParameter(origin.declarationNode) &&
        origin.declarationNode.dotDotDotToken &&
        !mutated &&
        origin.restElementIndex === undefined
          ? { ...origin, restElementIndex: elementIndex }
          : mutated
          ? origin
          : extendPropertyPath({ origins: [origin] }, [step]).origins[0],
      ),
    };
  }
  if (ts.isCallExpression(expression)) return traceCall(expression, next);
  if (ts.isConditionalExpression(expression))
    return merge([
      traceValue(expression.whenTrue, next),
      traceValue(expression.whenFalse, next),
    ]);
  if (ts.isBinaryExpression(expression)) {
    if (expression.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return traceValue(expression.right, next);
    if (
      expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
      expression.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      expression.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
    )
      return merge([
        traceValue(expression.left, next),
        traceValue(expression.right, next),
      ]);
    if (expression.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      return traceValue(expression.right, next);
  }
  if (ts.isAwaitExpression(expression) || ts.isYieldExpression(expression))
    return expression.expression
      ? extendPropertyPath(traceValue(expression.expression, next), [null])
      : unknown('unresolved');
  return unknown('unresolved');
}

function traceIdentifier(
  identifier: ts.Identifier,
  context: TraceContext,
  writesBinding = false,
): TraceResult {
  // The name of a shorthand property `{ inner }` also reads the variable `inner`.
  let symbol =
    ts.isShorthandPropertyAssignment(identifier.parent) &&
    identifier.parent.name === identifier
      ? context.checker.getShorthandAssignmentValueSymbol(identifier.parent)
      : context.checker.getSymbolAtLocation(identifier);
  if (!symbol) return unknown('unresolved');
  const localScope = resolveDeclaration(
    identifier.text,
    context.scopes.get(identifier),
  )?.scopeDistance;
  const aliasDeclarations =
    symbol.flags & ts.SymbolFlags.Alias ? uniqueDeclarations(symbol) : [];
  if (symbol.flags & ts.SymbolFlags.Alias)
    symbol = context.checker.getAliasedSymbol(symbol);
  const declarations = uniqueDeclarations(symbol);
  if (identifier.text === 'globalThis' && declarations.length === 0)
    return {
      origins: [{ kind: 'global', node: identifier, scopeDistance: 0 }],
    };
  const declaration = declarations.find(item =>
    context.analyzedFiles.has(item.getSourceFile()),
  );
  const scopeDistance =
    localScope ??
    (declaration
      ? ts.isPropertyDeclaration(declaration)
        ? 0
        : lexicalScopeDistance(identifier, declaration)
      : 0);

  if (!declaration) {
    if (declarations.length > 0)
      return {
        origins: declarations.map(item => ({
          kind: 'global',
          node: item,
          declarationNode: item,
          scopeDistance,
        })),
      };
    if (aliasDeclarations.length > 0)
      return {
        origins: aliasDeclarations.map(item => ({
          kind: 'global',
          node: item,
          declarationNode: item,
          scopeDistance: localScope ?? 0,
        })),
      };
    return unknown('unresolved');
  }

  if (ts.isParameter(declaration)) {
    const argument = context.substitutions.get(declaration);
    if (argument) return traceValue(argument, context);
    return parameterOrigin(
      declaration,
      declaration,
      scopeDistance,
      context,
      writesBinding,
    );
  }

  if (ts.isBindingElement(declaration)) {
    const root = bindingRoot(declaration);
    const steps = bindingPath(declaration);
    if (ts.isParameter(root)) {
      const argument = context.substitutions.get(root);
      if (argument) return extendPropertyPath(traceValue(argument, context), steps);
      return extendPropertyPath(
        parameterOrigin(root, declaration, scopeDistance, context, writesBinding),
        steps,
      );
    }
    const source = writesBinding ? undefined : traceVariableSource(root, context);
    if (source)
      return derivedFrom(extendPropertyPath(source, steps), declaration, scopeDistance);
  }

  if (!writesBinding && ts.isVariableDeclaration(declaration)) {
    const source = traceVariableSource(declaration, context);
    if (source) return derivedFrom(source, declaration, scopeDistance);
  }

  if (!writesBinding && ts.isPropertyDeclaration(declaration)) {
    const field = traceField(declaration, scopeDistance, context);
    if (field) return field;
  }

  if (isAmbientDeclaration(declaration))
    return {
      origins: [
        {
          kind: 'global',
          node: declaration,
          declarationNode: declaration,
          scopeDistance,
        },
      ],
    };

  return {
    origins: [
      {
        kind: 'declaration',
        node: declaration,
        declarationNode: declaration,
        scopeDistance,
      },
    ],
    fallback: { node: declaration, scopeDistance },
  };
}

function traceCall(call: ts.CallExpression, context: TraceContext): TraceResult {
  const declaration = functionImplementation(call, context.checker);
  if (
    !declaration ||
    !declaration.body ||
    !context.analyzedFiles.has(declaration.getSourceFile())
  )
    return opaqueCallResult(call, context);
  const substitutions = new Map(context.substitutions);
  declaration.parameters.forEach((parameter, index) => {
    const argument = call.arguments[index];
    if (argument) substitutions.set(parameter, argument);
    else if (parameter.initializer) substitutions.set(parameter, parameter.initializer);
  });
  const nested = { ...context, substitutions };
  if (!ts.isBlock(declaration.body)) return traceValue(declaration.body, nested);
  const returns: ts.Expression[] = [];
  collectReturns(declaration.body, declaration, returns);
  return returns.length
    ? merge(returns.map(expression => traceValue(expression, nested)))
    : unknown('unresolved');
}

function collectReturns(
  node: ts.Node,
  owner: ts.FunctionLikeDeclaration,
  output: ts.Expression[],
): void {
  if (node !== owner.body && ts.isFunctionLike(node)) return;
  if (ts.isReturnStatement(node)) {
    if (node.expression) output.push(node.expression);
    return;
  }
  ts.forEachChild(node, child => collectReturns(child, owner, output));
}

function functionImplementation(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): ts.FunctionLikeDeclaration | undefined {
  const resolved = checker.getResolvedSignature(call)?.declaration;
  if (resolved && isFunction(resolved) && resolved.body) return resolved;
  const symbol = checker.getSymbolAtLocation(call.expression);
  return symbol?.declarations?.find(
    (item): item is ts.FunctionLikeDeclaration => isFunction(item) && !!item.body,
  );
}

function isAllocationExpression(expression: ts.Expression): boolean {
  return (
    ts.isArrayLiteralExpression(expression) ||
    ts.isObjectLiteralExpression(expression) ||
    ts.isNewExpression(expression) ||
    ts.isClassExpression(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isArrowFunction(expression) ||
    ts.isRegularExpressionLiteral(expression)
  );
}

function numericElementIndex(expression: ts.Expression | undefined): number | null {
  if (!expression || !ts.isNumericLiteral(expression)) return null;
  const index = Number(expression.text);
  return Number.isSafeInteger(index) && index >= 0 ? index : null;
}

/** True for the slot an assignment, update or `delete` writes, as in `target.slot = 1`. */
function isDirectlyMutated(expression: ts.Expression): boolean {
  let node: ts.Node = expression;
  // Step out of parentheses and type assertions around the slot.
  while (unwrap(node.parent as ts.Expression) !== node.parent) node = node.parent;
  const parent = node.parent;
  return (
    (ts.isBinaryExpression(parent) &&
      parent.left === node &&
      isAssignmentOperator(parent.operatorToken.kind)) ||
    ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
      parent.operand === node) ||
    (ts.isDeleteExpression(parent) && parent.expression === node)
  );
}

function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isPartiallyEmittedExpression(current)
  )
    current = current.expression;
  return current;
}

function enter(context: TraceContext, node: ts.Node): TraceContext {
  const active = new Set(context.active);
  active.add(node);
  return { ...context, active, depth: context.depth + 1 };
}

function merge(results: TraceResult[]): TraceResult {
  return {
    origins: results.flatMap(result => result.origins),
    fallback: results.find(result => result.fallback)?.fallback,
    ...(results.some(result => result.truncated) ? { truncated: true } : {}),
  };
}

function withMinimumScope(result: TraceResult, minimum: number): TraceResult {
  return {
    ...result,
    origins: result.origins.map(origin => ({
      ...origin,
      scopeDistance: Math.max(origin.scopeDistance, minimum),
    })),
    ...(result.fallback
      ? {
          fallback: {
            ...result.fallback,
            scopeDistance: Math.max(result.fallback.scopeDistance, minimum),
          },
        }
      : {}),
  };
}

function distinctOrigins(origins: OriginCandidate[]): OriginCandidate[] {
  const unique = new Map<string, OriginCandidate>();
  for (const origin of origins) {
    const location = origin.node
      ? locationOf(origin.node, origin.node.getSourceFile()).start
      : undefined;
    const key = `${origin.kind}:${origin.node?.getSourceFile().fileName ?? ''}:${
      location?.line ?? 0
    }:${location?.column ?? 0}:${origin.parameterIndex ?? ''}:${String(
      origin.restElementIndex,
    )}:${JSON.stringify(origin.propertyPath ?? [])}:${Boolean(
      origin.propertyPathClosed,
    )}`;
    if (!unique.has(key)) unique.set(key, origin);
  }
  return [...unique.values()];
}

function worstOrigin(
  origins: OriginCandidate[],
  fallback: Anchor | undefined,
  from: ts.Node,
  sourceFile: ts.SourceFile,
):
  | (OriginCandidate & {
      distance: Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'>;
    })
  | undefined {
  const candidates = origins
    .filter(
      origin =>
        origin.node &&
        (origin.kind !== 'global' ||
          Boolean(
            origin.declarationNode &&
              !origin.declarationNode.getSourceFile().isDeclarationFile,
          )),
    )
    .map(origin => ({ ...origin, distance: distanceFrom(origin, from, sourceFile) }));
  if (
    candidates.length === 0 &&
    fallback &&
    origins.some(origin => origin.kind === 'unknown')
  ) {
    const origin: OriginCandidate = {
      kind: 'unknown',
      node: fallback.node,
      declarationNode: fallback.node,
      scopeDistance: fallback.scopeDistance,
    };
    candidates.push({ ...origin, distance: distanceFrom(origin, from, sourceFile) });
  }
  return candidates.sort(
    (left, right) =>
      resourceDistanceRank(right.distance) - resourceDistanceRank(left.distance),
  )[0];
}

function distanceFrom(
  origin: OriginCandidate,
  from: ts.Node,
  sourceFile: ts.SourceFile,
): Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'> {
  if (!origin.node) return zeroDistance();
  const originFile = origin.node.getSourceFile();
  const sameFile = originFile === sourceFile;
  return {
    declarationLine: sameFile
      ? Math.abs(
          locationOf(from, sourceFile).start.line -
            locationOf(origin.node, originFile).start.line,
        )
      : 0,
    scope: origin.scopeDistance,
    file: sameFile ? 0 : 1,
    folder: sameFile
      ? 0
      : folderDistance(
          path.dirname(path.resolve(sourceFile.fileName)),
          path.dirname(path.resolve(originFile.fileName)),
        ),
  };
}

function publicOrigin(origin: OriginCandidate, name: string): ResourceOrigin {
  const declaration = origin.declarationNode
    ? declarationFrom(origin.declarationNode, name)
    : undefined;
  return {
    kind: origin.kind,
    ...(origin.reason ? { reason: origin.reason } : {}),
    ...(origin.node
      ? { location: locationOf(origin.node, origin.node.getSourceFile()) }
      : {}),
    ...(declaration ? { declaration } : {}),
    ...(origin.parameterIndex !== undefined
      ? { parameterIndex: origin.parameterIndex }
      : {}),
  };
}

function uniqueDeclarations(symbol: ts.Symbol): ts.Declaration[] {
  return [...new Set([symbol.valueDeclaration, ...(symbol.declarations ?? [])])].filter(
    (item): item is ts.Declaration => item !== undefined,
  );
}

function isAmbientDeclaration(declaration: ts.Declaration): boolean {
  if (declaration.getSourceFile().isDeclarationFile) return true;
  let current: ts.Node | undefined = declaration;
  while (current) {
    if (
      ts.canHaveModifiers(current) &&
      (ts.getCombinedModifierFlags(current as ts.Declaration) &
        ts.ModifierFlags.Ambient) !==
        0
    )
      return true;
    current = current.parent;
  }
  return false;
}

function lexicalScopeDistance(use: ts.Node, declaration: ts.Declaration): number {
  if (use.getSourceFile() !== declaration.getSourceFile()) return 0;
  const target = declarationScope(declaration);
  let scope = containingScope(use);
  let distance = 0;
  while (scope && scope !== target) {
    scope = containingScope(scope.parent);
    distance += 1;
  }
  return scope === target ? distance : 0;
}

function declarationScope(declaration: ts.Declaration): ts.Node | undefined {
  if (ts.isParameter(declaration)) return declaration.parent;
  if (ts.isFunctionDeclaration(declaration)) return containingScope(declaration.parent);
  return containingScope(declaration);
}

function containingScope(node: ts.Node | undefined): ts.Node | undefined {
  let current = node;
  while (current) {
    if (
      ts.isSourceFile(current) ||
      ts.isFunctionLike(current) ||
      ts.isCatchClause(current)
    )
      return current;
    if (ts.isBlock(current) && !ts.isFunctionLike(current.parent)) return current;
    current = current.parent;
  }
  return undefined;
}

function displayIdentifier(expression: ts.Expression): ts.Identifier | undefined {
  expression = unwrap(expression);
  if (ts.isIdentifier(expression)) return expression;
  if (ts.isPropertyAccessExpression(expression)) {
    if (
      expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isIdentifier(expression.name)
    )
      return expression.name;
    return displayIdentifier(expression.expression);
  }
  if (ts.isElementAccessExpression(expression))
    return displayIdentifier(expression.expression);
  return undefined;
}

function declarationFrom(node: ts.Declaration, name: string): Declaration {
  return {
    name: declarationName(node) ?? name,
    kind: declarationKind(node),
    location: locationOf(node, node.getSourceFile()),
  };
}

function declarationName(node: ts.Declaration): string | undefined {
  const named = node as ts.NamedDeclaration;
  return named.name && ts.isIdentifier(named.name) ? named.name.text : undefined;
}

function declarationKind(node: ts.Declaration): Declaration['kind'] {
  if (ts.isParameter(node)) return 'parameter';
  if (ts.isFunctionLike(node)) return 'function';
  if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) return 'class';
  if (ts.isImportSpecifier(node) || ts.isImportClause(node) || ts.isNamespaceImport(node))
    return 'import';
  if (ts.isVariableDeclaration(node) || ts.isPropertyDeclaration(node)) return 'variable';
  return 'unknown';
}

function unknown(reason: UnknownOriginReason, truncated = false): TraceResult {
  return {
    origins: [{ kind: 'unknown', reason, scopeDistance: 0 }],
    ...(truncated ? { truncated: true } : {}),
  };
}

function zeroDistance(): Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'> {
  return { declarationLine: 0, scope: 0, file: 0, folder: 0 };
}

/**
 * Where a parameter's value comes from, in order:
 * 1. A JSX event handler's parameters come from the element it is attached to.
 * 2. A function the program calls is supplied by its callers. Commands keep the
 *    parameter as their resource here and are rebound to each caller's argument.
 * 3. A function passed directly to a call receives values derived from that call's
 *    other inputs, such as `items` in `items.forEach(item => ...)`.
 * 4. A constructor that nothing constructs is supplied by dependency injection, and
 *    the declared class is the injection token, as it would be in `inject(Store)`.
 * 5. Otherwise nothing in the program supplies it, so its origin is unknown.
 */
function parameterOrigin(
  parameter: ts.ParameterDeclaration,
  binding: ts.Declaration,
  scopeDistance: number,
  context: TraceContext,
  writesBinding: boolean,
): TraceResult {
  const fallback = { node: parameter, scopeDistance };
  const declared = (parameterIndex?: number): TraceResult => ({
    origins: [
      {
        kind: 'declaration',
        node: parameter,
        declarationNode: binding,
        scopeDistance,
        ...(parameterIndex !== undefined && parameterIndex >= 0
          ? { parameterIndex }
          : {}),
      },
    ],
    fallback,
  });
  // Reassigning a parameter binding never touches the caller's value.
  if (writesBinding) return declared();
  const owner = parameter.parent;
  const site = context.facts.jsxHandlerSites.get(owner);
  if (site)
    return {
      origins: [
        { kind: 'declaration', node: site, declarationNode: binding, scopeDistance: 0 },
      ],
      fallback,
    };
  if (context.facts.called.has(owner))
    return declared(owner.parameters.indexOf(parameter));
  const call = invokingCall(owner);
  if (call) return { ...callbackArgumentOrigins(call, context), fallback };
  if (ts.isConstructorDeclaration(owner)) {
    const injected = injectionToken(parameter, context);
    if (injected) return { ...injected, fallback };
  }
  return {
    origins: [
      {
        kind: 'unknown',
        reason: 'unsupplied-parameter',
        node: parameter,
        declarationNode: binding,
        scopeDistance,
      },
    ],
    fallback,
  };
}

function bindingRoot(element: ts.BindingElement): ts.Node {
  let current: ts.Node = element;
  while (
    ts.isBindingElement(current) ||
    ts.isObjectBindingPattern(current) ||
    ts.isArrayBindingPattern(current)
  )
    current = current.parent;
  return current;
}

/** The value a variable holds: its initializer, or the iterated value in `for...of`. */
function variableSource(node: ts.Node): ts.Expression | undefined {
  if (!ts.isVariableDeclaration(node)) return undefined;
  if (node.initializer) return node.initializer;
  const list = node.parent;
  return ts.isVariableDeclarationList(list) && ts.isForOfStatement(list.parent)
    ? list.parent.expression
    : undefined;
}

/** Trace a variable's source. An iterated element is not the iterated value itself. */
function traceVariableSource(
  node: ts.Node,
  context: TraceContext,
): TraceResult | undefined {
  const source = variableSource(node);
  if (!source) return undefined;
  const traced = traceValue(source, context);
  return ts.isVariableDeclaration(node) && node.initializer
    ? traced
    : extendPropertyPath(traced, [null]);
}

/**
 * Property steps from a destructured binding's root to the binding: `inner` in
 * `{ outer: { inner } }` is `['outer', 'inner']`. Array elements, object rests and
 * computed keys are not static steps.
 */
function bindingPath(element: ts.BindingElement): Array<string | null> {
  const steps: Array<string | null> = [];
  let current = element;
  for (;;) {
    const pattern = current.parent;
    const name = current.propertyName ?? current.name;
    steps.unshift(
      ts.isObjectBindingPattern(pattern) &&
        !current.dotDotDotToken &&
        !ts.isObjectBindingPattern(name) &&
        !ts.isArrayBindingPattern(name)
        ? staticPropertyName(name) ?? null
        : null,
    );
    if (!ts.isBindingElement(pattern.parent)) return steps;
    current = pattern.parent;
  }
}

function derivedFrom(
  traced: TraceResult,
  declaration: ts.Declaration,
  scopeDistance: number,
): TraceResult {
  return {
    ...withMinimumScope(traced, scopeDistance),
    fallback: traced.fallback ?? { node: declaration, scopeDistance },
  };
}

/**
 * A class field takes the origin of a call that initializes it, such as
 * `store = inject(Store)` or `count = signal(0)`, or of the constructor parameter
 * assigned to it. Other initializers are values created at the field itself.
 */
function traceField(
  property: ts.PropertyDeclaration,
  scopeDistance: number,
  context: TraceContext,
): TraceResult | undefined {
  const initializer = property.initializer && unwrap(property.initializer);
  if (initializer && ts.isCallExpression(initializer))
    return derivedFrom(traceValue(initializer, context), property, scopeDistance);
  if (property.initializer) return undefined;
  const parameter = constructorParameterAssignedTo(property);
  return parameter
    ? parameterOrigin(parameter, property, scopeDistance, context, false)
    : undefined;
}

function constructorParameterAssignedTo(
  property: ts.PropertyDeclaration,
): ts.ParameterDeclaration | undefined {
  if (!ts.isIdentifier(property.name) || !ts.isClassLike(property.parent))
    return undefined;
  const name = property.name.text;
  const constructor = property.parent.members.find(
    (member): member is ts.ConstructorDeclaration =>
      ts.isConstructorDeclaration(member) && !!member.body,
  );
  for (const statement of constructor?.body?.statements ?? []) {
    if (!ts.isExpressionStatement(statement)) continue;
    const expression = statement.expression;
    if (
      !ts.isBinaryExpression(expression) ||
      expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken ||
      !ts.isPropertyAccessExpression(expression.left) ||
      expression.left.expression.kind !== ts.SyntaxKind.ThisKeyword ||
      expression.left.name.text !== name
    )
      continue;
    const value = unwrap(expression.right);
    return ts.isIdentifier(value)
      ? constructor?.parameters.find(
          parameter =>
            ts.isIdentifier(parameter.name) && parameter.name.text === value.text,
        )
      : undefined;
  }
  return undefined;
}

/** The call or `new` that receives this function expression directly as an argument. */
function invokingCall(fn: ts.Node): ts.CallExpression | ts.NewExpression | undefined {
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return undefined;
  let node: ts.Node = fn;
  while (
    ts.isParenthesizedExpression(node.parent) ||
    ts.isAsExpression(node.parent) ||
    ts.isSatisfiesExpression(node.parent)
  )
    node = node.parent;
  const parent = node.parent;
  return (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
    parent.arguments?.some(argument => argument === node)
    ? parent
    : undefined;
}

/**
 * Values a call hands to its callbacks are assumed to come from its most distant
 * other input: `item` in `items.forEach(item => ...)` comes from `items`. A callback
 * passed to `new` receives the object being constructed. With no other inputs, as in
 * `useSelector(state => ...)`, the value is unknown.
 */
function callbackArgumentOrigins(
  call: ts.CallExpression | ts.NewExpression,
  context: TraceContext,
): TraceResult {
  if (ts.isNewExpression(call))
    return { origins: [{ kind: 'allocation', node: call, scopeDistance: 0 }] };
  const inputs = callInputs(call, context, 'callback-arguments');
  return inputs.results.length
    ? merge(inputs.results)
    : {
        origins: [
          { kind: 'unknown', reason: 'opaque-result', node: call, scopeDistance: 0 },
        ],
      };
}

/**
 * Where the value a call into code outside the program comes from. The first rule
 * that applies decides:
 *
 * 1. A matching `libraryResults` entry says where it comes from.
 * 2. A `Promise` or an `Observable` is always fresh (see `returnsPromiseOrObservable`).
 * 3. Otherwise the value derives from the call's most distant input: its receiver,
 *    its arguments (including values inside literal arguments) and whatever its
 *    callbacks return, as with selectors. The receiver is left out when the result
 *    cannot come from it (see `resultMayComeFromReceiver`), non-callback arguments
 *    are left out when their types cannot hold the result (see
 *    `resultMayComeFromArgument`), and a module namespace, as in `React.useState(0)`,
 *    is never an input. A call whose inputs are all ruled out, like `useState(0)` or
 *    `fb.group({ name: ['', Validators.required] })`, returns a value created right
 *    there, and a call with no inputs at all, like `useDispatch()`, can only return
 *    something it already held, so its result is unknown.
 */
function opaqueCallResult(call: ts.CallExpression, context: TraceContext): TraceResult {
  const configured = configuredResult(call, context);
  if (configured) return configured;
  if (returnsPromiseOrObservable(call, context.checker))
    return { origins: [{ kind: 'allocation', node: call, scopeDistance: 0 }] };
  const inputs = callInputs(call, context, 'result');
  if (inputs.results.length) return merge(inputs.results);
  return inputs.any
    ? { origins: [{ kind: 'allocation', node: call, scopeDistance: 0 }] }
    : {
        origins: [
          { kind: 'unknown', reason: 'opaque-result', node: call, scopeDistance: 0 },
        ],
      };
}

/** The result a matching `libraryResults` entry declares, in place of the guess. */
function configuredResult(
  call: ts.CallExpression,
  context: TraceContext,
): TraceResult | undefined {
  const callee = unwrap(call.expression);
  const receiver =
    (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
    !isModuleNamespace(callee.expression, context.checker)
      ? callee.expression
      : undefined;
  const configured = configuredLibraryResult(
    call,
    receiver,
    context.facts.libraryResults,
    context.checker,
  );
  if (!configured) return undefined;
  if (configured.returns === 'fresh')
    return { origins: [{ kind: 'allocation', node: call, scopeDistance: 0 }] };
  if (configured.returns === 'global') {
    const declaration = configured.declaration;
    return {
      origins: [
        {
          kind: 'global',
          node: declaration ?? call,
          ...(declaration ? { declarationNode: declaration } : {}),
          scopeDistance: 0,
        },
      ],
    };
  }
  if (receiver)
    return extendPropertyPath(traceValue(receiver, enter(context, call)), [null]);
  return {
    origins: [{ kind: 'unknown', reason: 'opaque-result', node: call, scopeDistance: 0 }],
  };
}

/**
 * `result` collects what the call's result may derive from. `callback-arguments`
 * collects what the call may hand to its callbacks, such as the items of `items` in
 * `items.forEach(item => ...)`.
 */
function callInputs(
  call: ts.CallExpression,
  context: TraceContext,
  purpose: 'result' | 'callback-arguments',
): { results: TraceResult[]; any: boolean } {
  const includeCallbackReturns = purpose === 'result';
  const next = enter(context, call);
  const results: TraceResult[] = [];
  let any = false;
  const callee = unwrap(call.expression);
  if (
    (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) &&
    !isStaticNamespace(callee.expression, context.checker) &&
    !isModuleNamespace(callee.expression, context.checker)
  ) {
    any = true;
    // A receiver the result cannot come from, like the `FormBuilder` in
    // `fb.group({ name: '' })`, is ignored, so the call reads like
    // `group({ name: '' })`. Callbacks are handed what the receiver holds either way,
    // as with `item` in `items.forEach(item => ...)`.
    if (
      !hasPrimitiveType(callee.expression, context.checker) &&
      (purpose === 'callback-arguments' ||
        resultMayComeFromReceiver(callee.expression, call, context.checker))
    )
      results.push(traceValue(callee.expression, next));
  }
  const visit = (expression: ts.Expression): void => {
    const value = unwrap(expression);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      if (!includeCallbackReturns) return;
      any = true;
      returnedExpressions(value).forEach(visit);
      return;
    }
    any = true;
    if (isPrimitiveValue(value)) return;
    if (ts.isSpreadElement(value)) return visit(value.expression);
    if (hasPrimitiveType(value, context.checker)) return;
    if (ts.isArrayLiteralExpression(value)) return value.elements.forEach(visit);
    if (ts.isObjectLiteralExpression(value)) {
      value.properties.forEach(property => {
        if (ts.isPropertyAssignment(property)) visit(property.initializer);
        else if (ts.isShorthandPropertyAssignment(property)) visit(property.name);
        else if (ts.isSpreadAssignment(property)) visit(property.expression);
        else if (includeCallbackReturns && ts.isMethodDeclaration(property))
          returnedExpressions(property).forEach(visit);
      });
      return;
    }
    results.push(traceValue(value, next));
  };
  call.arguments.forEach(argument => {
    const value = unwrap(argument);
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
      visit(value);
      return;
    }
    any = true;
    if (purpose === 'result') {
      const checked = ts.isSpreadElement(value) ? unwrap(value.expression) : value;
      if (!resultMayComeFromArgument(checked, call, context.checker)) return;
    }
    visit(value);
  });
  // What a call derives from its inputs is not a property path of them.
  return { results: results.map(result => extendPropertyPath(result, [null])), any };
}

function returnedExpressions(fn: ts.FunctionLikeDeclaration): ts.Expression[] {
  if (!fn.body) return [];
  if (!ts.isBlock(fn.body)) return [fn.body];
  const returns: ts.Expression[] = [];
  collectReturns(fn.body, fn, returns);
  return returns;
}

/**
 * `React.useState(0)` calls a function exported by a module, the same as
 * `useState(0)`. The module is not an object the result could come from.
 */
function isModuleNamespace(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  const unwrapped = unwrap(expression);
  if (!ts.isIdentifier(unwrapped)) return false;
  let symbol = checker.getSymbolAtLocation(unwrapped);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  return !!symbol && (symbol.flags & ts.SymbolFlags.Module) !== 0;
}

const primitiveTypeFlags =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void;

/**
 * A primitive input, such as the key in `cache.get(id)`, cannot be the value a
 * library call hands back, so it is an input but never the result's source.
 */
function hasPrimitiveType(expression: ts.Expression, checker: ts.TypeChecker): boolean {
  const type = checker.getTypeAtLocation(expression);
  const parts = type.isUnion() ? type.types : [type];
  return parts.every(part => (part.flags & primitiveTypeFlags) !== 0);
}

function isPrimitiveValue(expression: ts.Expression): boolean {
  return (
    ts.isStringLiteralLike(expression) ||
    ts.isNumericLiteral(expression) ||
    ts.isBigIntLiteral(expression) ||
    ts.isTemplateExpression(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword ||
    expression.kind === ts.SyntaxKind.NullKeyword ||
    (ts.isIdentifier(expression) && expression.text === 'undefined') ||
    ts.isVoidExpression(expression) ||
    (ts.isPrefixUnaryExpression(expression) && ts.isNumericLiteral(expression.operand))
  );
}

/** The class a dependency-injected constructor parameter is declared as. */
function injectionToken(
  parameter: ts.ParameterDeclaration,
  context: TraceContext,
): TraceResult | undefined {
  const type = parameter.type;
  if (!type || !ts.isTypeReferenceNode(type)) return undefined;
  // A class instance type points back to its class; an interface has no value.
  const symbol = context.checker.getTypeFromTypeNode(type).getSymbol();
  if (!symbol || !(symbol.flags & ts.SymbolFlags.Class)) return undefined;
  const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
  if (!declaration) return undefined;
  const internal =
    context.analyzedFiles.has(declaration.getSourceFile()) &&
    !isAmbientDeclaration(declaration);
  return {
    origins: [
      {
        kind: internal ? 'declaration' : 'global',
        node: declaration,
        declarationNode: declaration,
        scopeDistance: 0,
      },
    ],
  };
}
