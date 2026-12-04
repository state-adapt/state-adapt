import * as ts from 'typescript';

/** How far into the receiver's type to look for something the result could be. */
const maxHeldDepth = 2;
/** Types inspected per receiver before giving up and keeping the receiver. */
const maxHeldTypes = 400;

/**
 * Method names that say the method returns something its object already holds, such
 * as `map.get(key)`, `registry.lookup(key)` or `store.selectSignal(selector)`. A name
 * matches when it is the verb itself or the verb followed by an uppercase letter,
 * digit, `_` or `$`, as in `getSourceFiles` or `selectSignal`.
 */
const readingVerbs = ['get', 'read', 'peek', 'lookup', 'find', 'select'];

const readingVerbPattern = new RegExp(`^(${readingVerbs.join('|')})($|[A-Z_$\\d])`);

/** Result types that always hold a fresh resource when a library call returns them. */
const containerNames = ['Promise', 'PromiseLike', 'Observable'];

const cache = new WeakMap<ts.TypeChecker, Map<ts.Type, Map<ts.Type, boolean>>>();

/**
 * Whether a library call returns a `Promise` or an `Observable`, which always holds a
 * fresh resource. These are containers whose contents the types cannot place: a
 * Promise usually resolves with data loaded for the call, as with `axios.get(url)` or
 * `repo.findOne(id)`, and an Observable can carry anything from server data to a
 * store's state. Code almost never mutates what comes out of either, so the analyzer
 * treats them as fresh instead of guessing.
 *
 * Only the types named `Promise`, `PromiseLike` and `Observable` count, in every part
 * of a union. Subclasses do not, because NgRx's `Store` extends `Observable`, and the
 * `Store` that `inject(Store)` returns is global.
 */
export function returnsPromiseOrObservable(
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): boolean {
  const result = checker.getNonNullableType(checker.getTypeAtLocation(call));
  return flatten(result).every(part =>
    [part.getSymbol(), part.aliasSymbol].some(
      symbol => !!symbol && containerNames.includes(symbol.name),
    ),
  );
}

/**
 * Whether a library method's result could come from the object it is called on, its
 * receiver. The method's code cannot be read, so this is an educated guess from the
 * method's name and types, never a certainty. The first rule that applies decides:
 *
 * 1. A method called without arguments, like `builder.build()` or `App.useApp()`,
 *    has nothing else to build its result from, so its result comes from the
 *    receiver.
 * 2. A method named with a reading verb (see `readingVerbs`) returns what the
 *    receiver holds, like `map.get(key)` or `program.getSourceFiles()`. This covers
 *    state kept in private fields, which declaration files list without types.
 * 3. When the types cannot tell, because the result or the receiver is `any`,
 *    `unknown`, `object`, `{}` or a type parameter, or the receiver's type arguments
 *    include one, as in `Map<string, any>`, the result comes from the receiver.
 * 4. The result comes from the receiver when the receiver's type shows a place that
 *    could hold it: the receiver itself, a type argument, a type argument the
 *    receiver's class passes to its base class, an index signature's value, or a
 *    public property, followed through two levels. `map.values()` returns the `V` of
 *    `Map<K, V>`, and `document.querySelector()` returns an `Element`, which can come
 *    from the document because `document.body` is an `Element` too. A receiver with
 *    too many types to inspect is kept as well.
 * 5. Otherwise the result is fresh. `fb.group(config)` returns a `FormGroup`, and no
 *    public property of a `FormBuilder` holds one, so `fb.group` builds a new one.
 *
 * Results that are Promises or Observables never reach these rules, because
 * `returnsPromiseOrObservable` decides them first. A library that keeps its state in
 * private fields and returns it from a method that takes arguments and is not named
 * with a reading verb is missed, and the `libraryResults` option corrects such
 * methods one by one.
 */
export function resultMayComeFromReceiver(
  receiver: ts.Expression,
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): boolean {
  if (call.arguments.length === 0) return true;
  if (readingVerbPattern.test(methodName(call))) return true;
  // Present at runtime from TypeScript 4.9 on, but only typed as public in newer
  // versions. If it is ever missing, keep the receiver.
  if (typeof checker.isTypeAssignableTo !== 'function') return true;
  const result = checker.getNonNullableType(checker.getTypeAtLocation(call));
  const held = checker.getNonNullableType(checker.getTypeAtLocation(receiver));
  return cachedCanHold(held, result, checker);
}

/**
 * Whether a library call's result could come from one of its arguments. Uses the same
 * type check as `resultMayComeFromReceiver`: an argument whose type cannot hold the
 * result (or a part of it, as `useState(initial)` returns `[S, setter]`) is ignored,
 * so configuration values such as Angular's `Validators.required` or non-primitive
 * map lookup keys do not taint a fresh or receiver-owned result. A class token such
 * as `Store` in `inject(Store)` still matches through its `prototype` property.
 */
export function resultMayComeFromArgument(
  argument: ts.Expression,
  call: ts.CallExpression,
  checker: ts.TypeChecker,
): boolean {
  if (typeof checker.isTypeAssignableTo !== 'function') return true;
  const result = checker.getNonNullableType(checker.getTypeAtLocation(call));
  const arg = checker.getNonNullableType(checker.getTypeAtLocation(argument));
  if (flatten(result).every(isPrimitive) || flatten(arg).every(isPrimitive)) return false;
  return cachedCanHold(arg, result, checker);
}

function cachedCanHold(held: ts.Type, result: ts.Type, checker: ts.TypeChecker): boolean {
  let byResult = cache.get(checker);
  if (!byResult) cache.set(checker, (byResult = new Map()));
  let answers = byResult.get(held);
  if (!answers) byResult.set(held, (answers = new Map()));
  let answer = answers.get(result);
  if (answer === undefined)
    answers.set(result, (answer = canHold(held, result, checker)));
  return answer;
}

function methodName(call: ts.CallExpression): string {
  let callee: ts.Expression = call.expression;
  while (ts.isParenthesizedExpression(callee) || ts.isNonNullExpression(callee))
    callee = callee.expression;
  return ts.isPropertyAccessExpression(callee)
    ? callee.name.text
    : ts.isElementAccessExpression(callee) &&
      ts.isStringLiteralLike(callee.argumentExpression)
    ? callee.argumentExpression.text
    : '';
}

function canHold(receiver: ts.Type, result: ts.Type, checker: ts.TypeChecker): boolean {
  if (isLoose(result, checker) || isLoose(receiver, checker)) return true;
  const resultParts = componentsOf(result, checker);
  if (resultParts.length === 0) return true;
  const matches = (held: ts.Type): boolean =>
    resultParts.some(
      part =>
        checker.isTypeAssignableTo(held, part) || checker.isTypeAssignableTo(part, held),
    );
  const receiverParts = flatten(receiver);
  // A fluent method can return the receiver itself.
  if (receiverParts.some(matches)) return true;
  // A container that declares it holds anything, like `Map<string, any>` or an untyped
  // NgRx `Store<object>`, could return anything.
  const contents = receiverParts.flatMap(part => contentsOf(part, checker));
  if (contents.some(type => isLoose(type, checker))) return true;
  const visited = new Set<ts.Type>(receiverParts);
  let level: ts.Type[] = [
    ...contents,
    ...receiverParts.flatMap(part => propertiesOf(part, checker)),
  ];
  for (let depth = 1; depth <= maxHeldDepth && level.length; depth++) {
    const next: ts.Type[] = [];
    for (const type of flatten(level)) {
      if (visited.has(type) || isPrimitive(type)) continue;
      if (visited.size >= maxHeldTypes) return true;
      visited.add(type);
      // A slot typed `any` or `{ [key: string]: any }` accepts every result, so it
      // says nothing about this one.
      if (isLoose(type, checker)) continue;
      if (matches(type)) return true;
      if (depth < maxHeldDepth)
        next.push(...contentsOf(type, checker), ...propertiesOf(type, checker));
    }
    level = next;
  }
  return false;
}

/**
 * The result and the types inside it, so `Observable<User[]>` can be matched through
 * `User[]` and `User`. Loose parts, such as the `Object` in `Observable<Object>`, say
 * nothing about where the value came from, so they are dropped.
 */
function componentsOf(result: ts.Type, checker: ts.TypeChecker): ts.Type[] {
  const parts: ts.Type[] = [];
  const visit = (type: ts.Type, depth: number): void => {
    for (const part of flatten(type)) {
      if (parts.includes(part) || isPrimitive(part) || isLoose(part, checker)) continue;
      parts.push(part);
      if (depth < 2) typeArgumentsOf(part, checker).forEach(arg => visit(arg, depth + 1));
    }
  };
  visit(result, 0);
  return parts;
}

/**
 * What a type declares it contains: its type arguments, and for a non-generic class
 * the type arguments it passes to its base classes, as `class UsersStore extends
 * ComponentStore<UsersState>` contains a `UsersState`. A generic class's base types
 * are written with its type parameters, and its own type arguments already say what
 * it holds.
 */
function contentsOf(type: ts.Type, checker: ts.TypeChecker): ts.Type[] {
  const contents = [...typeArgumentsOf(type, checker)];
  if (type.flags & ts.TypeFlags.Object) {
    const objectFlags = (type as ts.ObjectType).objectFlags;
    if (
      objectFlags & ts.ObjectFlags.ClassOrInterface &&
      !(type as ts.InterfaceType).typeParameters?.length
    )
      for (const base of checker.getBaseTypes(type as ts.InterfaceType))
        flatten(base).forEach(part => contents.push(...contentsOf(part, checker)));
  }
  return contents;
}

/** The types of public properties and index signatures. */
function propertiesOf(type: ts.Type, checker: ts.TypeChecker): ts.Type[] {
  const types = checker.getIndexInfosOfType(type).map(info => info.type);
  for (const property of checker.getPropertiesOfType(type)) {
    if (property.flags & ts.SymbolFlags.Method || !isPublic(property)) continue;
    // A function-valued property is a method written differently, so what it returns
    // is not held. A signal's value is still reached through its type argument.
    types.push(checker.getTypeOfSymbol(property));
  }
  return types;
}

function typeArgumentsOf(type: ts.Type, checker: ts.TypeChecker): readonly ts.Type[] {
  const objectFlags =
    type.flags & ts.TypeFlags.Object ? (type as ts.ObjectType).objectFlags : 0;
  const args =
    objectFlags & ts.ObjectFlags.Reference
      ? checker.getTypeArguments(type as ts.TypeReference)
      : [];
  return [...args, ...(type.aliasTypeArguments ?? [])];
}

function isPublic(property: ts.Symbol): boolean {
  if (property.escapedName.toString().startsWith('__#')) return false;
  return !(property.declarations ?? []).some(
    declaration =>
      ts.getCombinedModifierFlags(declaration) &
      (ts.ModifierFlags.Private | ts.ModifierFlags.Protected),
  );
}

function flatten(type: ts.Type | readonly ts.Type[]): ts.Type[] {
  const types = Array.isArray(type) ? type : [type as ts.Type];
  return types.flatMap(item =>
    item.isUnionOrIntersection() ? flatten(item.types) : [item],
  );
}

const primitiveFlags =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void |
  ts.TypeFlags.Never;

function isPrimitive(type: ts.Type): boolean {
  return (type.flags & primitiveFlags) !== 0;
}

/** A type that could be any object, so it cannot rule anything out. */
function isLoose(type: ts.Type, checker: ts.TypeChecker): boolean {
  if (
    type.flags &
    (ts.TypeFlags.Any |
      ts.TypeFlags.Unknown |
      ts.TypeFlags.NonPrimitive |
      ts.TypeFlags.TypeParameter)
  )
    return true;
  if (!(type.flags & ts.TypeFlags.Object)) return false;
  if (type.symbol?.escapedName === 'Object' && isDefaultLibrary(type.symbol)) return true;
  // `{}`, or `{ [key: string]: any }`, which accepts every object.
  return (
    checker.getPropertiesOfType(type).length === 0 &&
    type.getCallSignatures().length === 0 &&
    type.getConstructSignatures().length === 0 &&
    checker.getIndexInfosOfType(type).every(info => isLoose(info.type, checker))
  );
}

function isDefaultLibrary(symbol: ts.Symbol): boolean {
  return (symbol.declarations ?? []).every(
    declaration => declaration.getSourceFile().hasNoDefaultLib,
  );
}
