import * as ts from 'typescript';
import { isFunction, locationOf } from './ast';

export function discardedCall(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
  recognizedApi: boolean,
) {
  const expression = unwrapExpression(call.expression as ts.Expression);
  const signature = checker.getResolvedSignature(call)?.declaration;
  const receiver = callReceiver(call.expression);
  const externalMethod =
    !ts.isIdentifier(expression) &&
    !!receiver &&
    !recognizedApi &&
    !!signature &&
    isExternalMethod(signature);
  // Use the method symbol, not the selected overload or the receiver spelling.
  const method = externalMethod ? checker.getSymbolAtLocation(expression) : undefined;
  const operation = method?.valueDeclaration ?? method?.declarations?.[0];
  return {
    kind: 'discarded-call' as const,
    ...(receiver ? { target: receiver } : {}),
    call: callName(call.expression),
    ...(operation
      ? { callTarget: locationOf(operation, operation.getSourceFile()) }
      : {}),
    external: ts.isIdentifier(expression)
      ? hasExternalImplementation(signature)
      : externalMethod,
  };
}

// External implementation and receiver value provenance are different questions.
function isExternalMethod(
  declaration: NonNullable<ts.Signature['declaration']>,
): boolean {
  if (!hasExternalImplementation(declaration)) return false;
  const source = declaration.getSourceFile();
  if (!source.isDeclarationFile) {
    let node: ts.Node | undefined = declaration;
    while (
      node &&
      !(
        ts.canHaveModifiers(node) &&
        ts
          .getModifiers(node)
          ?.some(modifier => modifier.kind === ts.SyntaxKind.DeclareKeyword)
      )
    )
      node = node.parent;
    if (!node) return false;
  }
  const parent = declaration.parent;
  // Native collection operations mutate their receiver, not the outside world.
  return !(
    source.hasNoDefaultLib &&
    ts.isInterfaceDeclaration(parent) &&
    ['Array', 'ReadonlyArray', 'Map', 'Set', 'WeakMap', 'WeakSet'].includes(
      parent.name.text,
    )
  );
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
