import * as ts from 'typescript';
import { isFunction } from './ast';
import { defaultLibraryResults } from './library-results';
import { LibraryResultDefinition } from './models';

/** Whole-program facts that value tracing needs before any function is analyzed. */
export interface AnalysisFacts {
  /**
   * Function-like declarations that a call, `new` or `super(...)` in the analyzed
   * program invokes. Their parameters are supplied by callers, so commands on them
   * are rebound to caller arguments rather than treated as unknown.
   */
  called: ReadonlySet<ts.Node>;
  /** The JSX event attribute each handler function is attached to. */
  jsxHandlerSites: ReadonlyMap<ts.Node, ts.JsxAttribute>;
  /**
   * The `libraryResults` option followed by the built-in entries: where matching
   * library calls' results come from.
   */
  libraryResults: readonly LibraryResultDefinition[];
}

export const emptyAnalysisFacts: AnalysisFacts = {
  called: new Set(),
  jsxHandlerSites: new Map(),
  libraryResults: defaultLibraryResults,
};

export function collectAnalysisFacts(
  sourceFiles: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
  libraryResults: readonly LibraryResultDefinition[] = [],
): AnalysisFacts {
  const called = new Set<ts.Node>();
  const jsxHandlerSites = new Map<ts.Node, ts.JsxAttribute>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      invokedDeclarations(node, checker).forEach(declaration => called.add(declaration));
    if (ts.isJsxAttribute(node)) {
      const handler = jsxEventHandler(node, checker);
      if (handler && !jsxHandlerSites.has(handler)) jsxHandlerSites.set(handler, node);
    }
    ts.forEachChild(node, visit);
  };
  sourceFiles.forEach(visit);
  return {
    called,
    jsxHandlerSites,
    libraryResults: [...libraryResults, ...defaultLibraryResults],
  };
}

/** The implementation a call reaches, including the body behind an overload signature. */
function invokedDeclarations(
  call: ts.CallExpression | ts.NewExpression,
  checker: ts.TypeChecker,
): ts.Node[] {
  const declaration = checker.getResolvedSignature(call)?.declaration;
  if (!declaration || !isFunction(declaration)) return [];
  if (declaration.body) return [declaration];
  const symbol = declaration.name
    ? checker.getSymbolAtLocation(declaration.name)
    : ts.isConstructorDeclaration(declaration)
    ? checker.getSymbolAtLocation(declaration.parent.name ?? declaration)
    : undefined;
  const implementations = (symbol?.declarations ?? []).filter(
    item => isFunction(item) && !!item.body,
  );
  return [declaration, ...implementations];
}

function jsxEventHandler(
  attribute: ts.JsxAttribute,
  checker: ts.TypeChecker,
): ts.FunctionLikeDeclaration | undefined {
  if (!/^on[A-Z]/.test(attribute.name.getText())) return undefined;
  const initializer = attribute.initializer;
  if (!initializer || !ts.isJsxExpression(initializer) || !initializer.expression)
    return undefined;
  const expression = skipOuterExpressions(initializer.expression);
  if (isFunction(expression)) return expression.body ? expression : undefined;
  if (!ts.isIdentifier(expression)) return undefined;
  const declaration = checker.getSymbolAtLocation(expression)?.valueDeclaration;
  const candidate =
    declaration && ts.isVariableDeclaration(declaration)
      ? declaration.initializer && skipOuterExpressions(declaration.initializer)
      : declaration;
  return candidate && isFunction(candidate) && candidate.body ? candidate : undefined;
}

function skipOuterExpressions(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}
