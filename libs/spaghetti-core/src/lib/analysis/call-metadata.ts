import * as ts from 'typescript';
import { isFunction, locationOf } from './ast';

/**
 * A discarded call commands its receiver, or the called function value itself.
 * Whether that resource is global is decided by tracing its origin, never by
 * where the called implementation lives.
 */
export function discardedCall(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  recognizedApi: boolean,
) {
  const expression = unwrapExpression(call.expression as ts.Expression);
  const signature = checker.getResolvedSignature(call)?.declaration;
  const helper = staticHelperReceiver(call.expression, checker);
  const target = helper ? firstArgument(call) : callReceiver(call.expression);
  // Identify opaque operations by method symbol, not by overload or receiver spelling.
  const method =
    !ts.isIdentifier(expression) && !recognizedApi && hasExternalImplementation(signature)
      ? checker.getSymbolAtLocation(expression)
      : undefined;
  const operation = method?.valueDeclaration ?? method?.declarations?.[0];
  return {
    kind: 'discarded-call' as const,
    ...(target ? { target } : {}),
    call: callName(call.expression),
    ...(operation
      ? { callTarget: locationOf(operation, operation.getSourceFile()) }
      : {}),
  };
}

/** Default-library namespaces whose static methods act on their arguments. */
const staticNamespaces = new Set(['JSON', 'Math', 'Reflect', 'Atomics', 'Intl']);

/**
 * True for a built-in constructor or namespace such as `Object`, `Promise` or
 * `JSON`. A static call like `Object.assign(target, value)` acts on its
 * arguments; the namespace itself is not a resource.
 */
export function isStaticNamespace(
  expression: ts.Expression,
  checker: ts.TypeChecker,
): boolean {
  const unwrapped = unwrapExpression(expression);
  if (!ts.isIdentifier(unwrapped)) return false;
  const declarations = checker.getSymbolAtLocation(unwrapped)?.declarations ?? [];
  if (
    declarations.length === 0 ||
    !declarations.every(declaration => declaration.getSourceFile().hasNoDefaultLib)
  )
    return false;
  return (
    staticNamespaces.has(unwrapped.text) ||
    checker.getTypeAtLocation(unwrapped).getConstructSignatures().length > 0
  );
}

function staticHelperReceiver(
  expression: ts.LeftHandSideExpression,
  checker: ts.TypeChecker,
): ts.Expression | undefined {
  const unwrapped = unwrapExpression(expression as ts.Expression);
  if (
    (ts.isPropertyAccessExpression(unwrapped) ||
      ts.isElementAccessExpression(unwrapped)) &&
    isStaticNamespace(unwrapped.expression, checker)
  )
    return unwrapped.expression;
  return undefined;
}

function firstArgument(call: ts.CallExpression): ts.Expression | undefined {
  const argument = call.arguments[0];
  return argument && !ts.isSpreadElement(argument) ? argument : undefined;
}

function callReceiver(expression: ts.LeftHandSideExpression): ts.Expression | undefined {
  const unwrapped = unwrapExpression(expression as ts.Expression);
  if (ts.isPropertyAccessExpression(unwrapped)) return unwrapped.expression;
  if (ts.isElementAccessExpression(unwrapped)) return unwrapped.expression;
  return ts.isIdentifier(unwrapped) ? unwrapped : undefined;
}

function callName(expression: ts.LeftHandSideExpression): string {
  const unwrapped = unwrapExpression(expression as ts.Expression);
  if (ts.isIdentifier(unwrapped)) return unwrapped.text;
  if (ts.isPropertyAccessExpression(unwrapped))
    return `${callName(unwrapped.expression as ts.LeftHandSideExpression)}.${
      unwrapped.name.text
    }`;
  if (
    ts.isElementAccessExpression(unwrapped) &&
    unwrapped.argumentExpression &&
    ts.isStringLiteralLike(unwrapped.argumentExpression)
  )
    return `${callName(unwrapped.expression as ts.LeftHandSideExpression)}.${
      unwrapped.argumentExpression.text
    }`;
  return unwrapped.getText();
}

function hasExternalImplementation(declaration: ts.Signature['declaration']): boolean {
  if (!declaration || declaration.getSourceFile().isDeclarationFile) return true;
  return !isFunction(declaration) || !declaration.body;
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let unwrapped = expression;
  while (
    ts.isParenthesizedExpression(unwrapped) ||
    ts.isAsExpression(unwrapped) ||
    ts.isTypeAssertionExpression(unwrapped) ||
    ts.isNonNullExpression(unwrapped) ||
    ts.isSatisfiesExpression(unwrapped) ||
    ts.isPartiallyEmittedExpression(unwrapped)
  )
    unwrapped = unwrapped.expression;
  return unwrapped;
}
