import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { analyzeFile, analyzeProject } from './spaghetti-analysis';

describe('function effect boundaries', () => {
  it('does not propagate the Fidelity sortBooks local-allocation commands', () => {
    const result = analyzeFile(
      `declare function computed<T>(factory: () => T): T;
type BookSortOrder = 'asc' | 'desc';
type BookSortProp = 'name' | 'earnings';
interface BookModel { name: string; earnings: string; }
export function sortBooks(
  order: BookSortOrder,
  prop: BookSortProp,
  books: BookModel[]
): BookModel[] {
  const direction = order === 'asc' ? 1 : -1;
  if (prop === 'name') {
    return [...books].sort((a, b) => direction * a.name.localeCompare(b.name));
  }
  return [...books].sort((a, b) => {
    return direction * (parseFloat(a.earnings) - parseFloat(b.earnings));
  });
}
class BooksPage {
  booksList = { sortOrder: () => 'asc' as BookSortOrder, sortProp: () => 'name' as BookSortProp };
  booksAll = () => [] as BookModel[];
  booksSorted = computed(() =>
    sortBooks(
      this.booksList.sortOrder(),
      this.booksList.sortProp(),
      this.booksAll()
    )
  );
}`,
      'books-page.ts',
    );
    const sortBooks = result.functions.find(fn => fn.name === 'sortBooks');
    const computedFactories = result.functions.filter(fn => fn.name === '<anonymous>');
    const computedFactory = computedFactories[computedFactories.length - 1];

    expect(sortBooks?.commands).toHaveLength(2);
    expect(sortBooks?.commands.every(command => command.api === 'Array.sort')).toBe(true);
    expect(computedFactory).toMatchObject({ commands: [], score: 0 });
  });

  it('applies local-allocation boundaries across files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spaghetti-effects-'));
    try {
      fs.writeFileSync(
        path.join(root, 'sort.ts'),
        `export function sortBooks(books: number[]) {
  return [...books].sort();
}`,
      );
      fs.writeFileSync(
        path.join(root, 'page.ts'),
        `import { sortBooks } from './sort';
declare function computed<T>(factory: () => T): T;
const books: number[] = [];
const booksSorted = computed(() => sortBooks(books));`,
      );
      const project = analyzeProject(root);
      const callerFile = project.files.find(file => file.filePath.endsWith('page.ts'));
      const computedFactory = callerFile?.functions.find(fn => fn.name === '<anonymous>');

      expect(computedFactory).toMatchObject({ commands: [], score: 0 });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('propagates parameter mutations and rebinds them to caller arguments', () => {
    const result = analyzeFile(`function sortInPlace(values: number[]) {
  return values.sort();
}
function caller(input: number[]) {
  return sortInPlace(input);
}`);
    const command = result.functions.find(fn => fn.name === 'caller')?.commands[0];

    // Nothing in the program calls \`caller\`, so the value it passes on is unknown.
    expect(command).toMatchObject({
      api: 'Array.sort',
      resource: 'input',
      declaration: { name: 'input', kind: 'parameter' },
      resourceProvenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown', reason: 'unsupplied-parameter' }],
      },
      callPath: [{ callee: 'source.ts:sortInPlace@1' }],
    });
  });

  it('keeps module, class, closure, and proven-global effects exported', () => {
    const result = analyzeFile(`declare const external: number[];
const moduleValues: number[] = [];
class Holder {
  values: number[] = [];
  mutateClass() { this.values.sort(); }
}
function mutateModule() { moduleValues.sort(); }
function mutateExternal() { external.sort(); }
function outer() {
  const captured: number[] = [];
  function mutateClosure() { captured.sort(); }
  mutateClosure();
}
function classCaller(holder: Holder) { holder.mutateClass(); }
function moduleCaller() { mutateModule(); }
function externalCaller() { mutateExternal(); }`);

    expect(result.functions.find(fn => fn.name === 'outer')?.commands).toHaveLength(1);
    expect(result.functions.find(fn => fn.name === 'classCaller')?.commands).toHaveLength(
      1,
    );
    expect(
      result.functions.find(fn => fn.name === 'moduleCaller')?.commands,
    ).toHaveLength(1);
    expect(
      result.functions.find(fn => fn.name === 'externalCaller')?.commands[0],
    ).toMatchObject({ global: true });
  });

  it('keeps local allocation commands in their owner but not its callers', () => {
    const result = analyzeFile(`function makeSorted(input: number[]) {
  const copy = [...input];
  copy.sort();
  return copy;
}
function caller(input: number[]) { return makeSorted(input); }`);

    expect(result.functions.find(fn => fn.name === 'makeSorted')?.commands).toHaveLength(
      1,
    );
    expect(result.functions.find(fn => fn.name === 'caller')).toMatchObject({
      commands: [],
      score: 0,
    });
  });

  it('exports mutations after a local allocation is stored in reachable state', () => {
    const result = analyzeFile(`const registry: unknown[] = [];
function makeThing() {
  const thing = { id: 0 };
  registry.push(thing);
  thing.id = 1;
  return thing;
}
function caller() { makeThing(); }`);

    const command = result.functions
      .find(fn => fn.name === 'caller')
      ?.commands.find(item => item.resource === 'thing');

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resourceProvenance: { origins: [{ kind: 'allocation' }] },
      callPath: [{ callee: 'source.ts:makeThing@2' }],
    });
  });

  it('keeps construct-mutate-return effects private', () => {
    const result = analyzeFile(`function create() {
  const value = { x: 0 };
  value.x = 1;
  return value;
}
function caller() { return create(); }`);

    expect(result.functions.find(fn => fn.name === 'caller')).toMatchObject({
      commands: [],
      score: 0,
    });
  });

  it('only exports mutations after the allocation escapes', () => {
    const result = analyzeFile(`const registry: unknown[] = [];
function makeThing() {
  const thing = { id: 0 };
  thing.id = 1;
  registry.push(thing);
  thing.id = 2;
}
function caller() { makeThing(); }`);
    const makeThing = result.functions.find(fn => fn.name === 'makeThing');
    const caller = result.functions.find(fn => fn.name === 'caller');

    expect(
      makeThing?.commands.filter(command => command.resource === 'thing'),
    ).toHaveLength(2);
    expect(
      caller?.commands.filter(command => command.resource === 'thing'),
    ).toMatchObject([
      {
        kind: 'property-assignment',
        location: { start: { line: 6 } },
      },
    ]);
  });

  it('recognizes outer bindings, shared properties, and this fields as storage escapes', () => {
    const result = analyzeFile(`let outer: { x: number } | undefined;
const shared: { value?: { x: number } } = {};
function storeInOuter() {
  const value = { x: 0 };
  outer = value;
  value.x = 1;
}
function storeOnShared() {
  const value = { x: 0 };
  shared.value = value;
  value.x = 1;
}
class Holder {
  value?: { x: number };
  storeOnThis() {
    const value = { x: 0 };
    this.value = value;
    value.x = 1;
  }
}
function outerCaller() { storeInOuter(); }
function sharedCaller() { storeOnShared(); }
function thisCaller(holder: Holder) { holder.storeOnThis(); }`);

    for (const name of ['outerCaller', 'sharedCaller', 'thisCaller'])
      expect(
        result.functions
          .find(fn => fn.name === name)
          ?.commands.some(command => command.resource === 'value'),
      ).toBe(true);
  });

  it('does not treat storage in caller-owned local state as an escape', () => {
    const result = analyzeFile(`function create() {
  const container: { value?: { x: number } } = {};
  const value = { x: 0 };
  container.value = value;
  value.x = 1;
  return container;
}
function caller() { return create(); }`);

    expect(
      result.functions
        .find(fn => fn.name === 'caller')
        ?.commands.some(command => command.resource === 'value'),
    ).toBe(false);
  });

  it('exports effects after a caller-owned allocation is handed to another function', () => {
    const result = analyzeFile(`function leaf(values: number[]) { values.sort(); }
function middle(input: number[]) {
  const copy = [...input];
  leaf(copy);
}
function root(input: number[]) { middle(input); }`);

    const middle = result.functions.find(fn => fn.name === 'middle');
    expect(middle?.commands).toMatchObject([
      {
        resource: 'copy',
        resourceProvenance: { origins: [{ kind: 'allocation' }] },
        callPath: [{ callee: 'source.ts:leaf@1' }],
      },
    ]);
    expect(result.functions.find(fn => fn.name === 'root')?.commands).toHaveLength(1);
  });

  it('rebinds parameter effects through aliases and multiple call hops', () => {
    const result = analyzeFile(`function leaf(values: number[]) { values.sort(); }
function middle(values: number[]) {
  const alias = values;
  leaf(alias);
}
function root(input: number[]) { middle(input); }`);
    const command = result.functions.find(fn => fn.name === 'root')?.commands[0];

    // Nothing in the program calls \`root\`, so the value it passes on is unknown.
    expect(command).toMatchObject({
      resource: 'input',
      declaration: { name: 'input', kind: 'parameter' },
      resourceProvenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown', reason: 'unsupplied-parameter' }],
      },
    });
    expect(command?.callPath.map(hop => hop.callee)).toEqual([
      'source.ts:middle@2',
      'source.ts:leaf@1',
    ]);
  });

  it('stops positional argument binding at the first spread argument', () => {
    const result = analyzeFile(`const shared = { x: 0 };
function mutate(a: { x: number }, b: { x: number }, c: { x: number }) {
  a.x = 1;
  b.x = 2;
  c.x = 3;
}
function caller(rest: [{ x: number }, { x: number }]) {
  const tmp = { x: 0 };
  mutate(shared, ...rest, tmp);
}
function top(rest: [{ x: number }, { x: number }]) { caller(rest); }`);
    const caller = result.functions.find(fn => fn.name === 'caller');
    const top = result.functions.find(fn => fn.name === 'top');

    expect(caller?.commands).toHaveLength(3);
    expect(caller?.commands[0]).toMatchObject({
      resource: 'shared',
      declaration: { name: 'shared', kind: 'variable' },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'allocation' }],
      },
    });
    expect(caller?.commands.slice(1).map(command => command.resourceProvenance)).toEqual([
      { confidence: 'unknown', origins: [{ kind: 'unknown', reason: 'unresolved' }] },
      { confidence: 'unknown', origins: [{ kind: 'unknown', reason: 'unresolved' }] },
    ]);
    expect(caller?.commands.some(command => command.resource === 'tmp')).toBe(false);
    expect(top?.commands).toHaveLength(3);
    expect(top?.commands.slice(1).map(command => command.resourceProvenance)).toEqual([
      { confidence: 'unknown', origins: [{ kind: 'unknown', reason: 'unresolved' }] },
      { confidence: 'unknown', origins: [{ kind: 'unknown', reason: 'unresolved' }] },
    ]);
  });

  it('propagates unknown origins conservatively without making them global', () => {
    const result = analyzeFile(`declare function getValues(): number[];
function mutate(values: number[]) { values.sort(); }
function caller() { mutate(getValues()); }
function root() { caller(); }`);
    const caller = result.functions.find(fn => fn.name === 'caller')?.commands[0];
    const root = result.functions.find(fn => fn.name === 'root')?.commands[0];

    // \`getValues()\` has no inputs to derive its result from.
    expect(caller?.resourceProvenance).toMatchObject({
      confidence: 'unknown',
      origins: [{ kind: 'unknown', reason: 'opaque-result' }],
    });
    expect(caller?.scoreBreakdown.unknown).toBe(100);
    expect(caller?.global).toBeUndefined();
    expect(root?.resourceProvenance).toEqual(caller?.resourceProvenance);
    expect(root?.global).toBeUndefined();
    expect(caller).not.toHaveProperty('global');
    expect(root).not.toHaveProperty('global');
  });

  it('treats allocation defaults and rest arrays as callee-owned values', () => {
    const result = analyzeFile(`function mutateDefault(values: number[] = []) {
  values.sort();
}
function mutateRest(...values: number[]) {
  values.sort();
}
function replaceRestElement(...values: number[]) {
  values[0] = 3;
}
function caller() {
  mutateDefault();
  mutateRest(2, 1);
  replaceRestElement(1, 2);
}`);

    expect(result.functions.find(fn => fn.name === 'caller')).toMatchObject({
      commands: [],
      score: 0,
    });
  });

  it('propagates effects through rest parameter elements', () => {
    const command = analyzeFile(`const shared = { x: 0 };
function collect(...items: { x: number }[]) { items[0].x = 1; }
function caller() { collect(shared); }`).functions.find(fn => fn.name === 'caller')
      ?.commands[0];

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resource: 'shared',
      declaration: { name: 'shared', kind: 'variable' },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'allocation' }],
      },
      callPath: [{ callee: 'source.ts:collect@2' }],
    });
  });

  describe('a closure acting on its own parameter or an outer rest element', () => {
    // Both `target` and `items` are parameter 0, of different functions.
    const source = `let first = { x: 0 };
let second = { x: 0 };
let p = { x: 0 };
let q = { x: 0 };
function outer(...items: { x: number }[]) {
  const inner = (target: { x: number }, other: { x: number }) => {
    const chosen = Math.random() > 0.5 ? target : items[1];
    chosen.x = 1;
  };
  inner(first, second);
}
function root() {
  outer(p, q);
}`;
    const commandIn = (name: string) => {
      const commands =
        analyzeFile(source).functions.find(fn => fn.name === name)?.commands ?? [];
      expect(commands).toHaveLength(1);
      return commands[0];
    };

    it('binds the closure parameter by its own position, not the rest element index', () => {
      const command = commandIn('outer');

      // `target` is the first argument; `items[1]` must not select the second.
      expect(command.resource).toBe('first');
      expect(command.resourceProvenance?.origins).toEqual([
        expect.objectContaining({
          kind: 'allocation',
          location: expect.objectContaining({
            start: expect.objectContaining({ line: 1 }),
          }),
        }),
        expect.objectContaining({ kind: 'declaration', parameterIndex: 0 }),
      ]);
    });

    it('keeps the outer rest element for the call that supplies it', () => {
      const command = commandIn('root');

      // `items[1]` is `q`, the second argument to `outer`, not the whole rest array.
      expect(command.resource).toBe('q');
      expect(
        command.resourceProvenance?.origins.map(origin => origin.location?.start.line),
      ).toEqual([1, 4]);
    });
  });

  it('propagates dynamic rest element effects with unknown provenance', () => {
    const command = analyzeFile(`const shared = { x: 0 };
function collect(index: number, ...items: { x: number }[]) { items[index].x = 1; }
function caller(index: number) { collect(index, shared); }`).functions.find(
      fn => fn.name === 'caller',
    )?.commands[0];

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resourceProvenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown' }],
      },
      callPath: [{ callee: 'source.ts:collect@2' }],
    });
  });

  it('recalculates global evidence after parameter rebinding', () => {
    const command = analyzeFile(`declare const shared: number[];
function mutate(values: number[]) { values.sort(); }
function caller() { mutate(shared); }`).functions.find(fn => fn.name === 'caller')
      ?.commands[0];

    expect(command).toMatchObject({
      resource: 'shared',
      global: true,
      scoreBreakdown: { global: 100 },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'global', declaration: { name: 'shared' } }],
      },
    });
  });

  it('keeps a known non-parameter declaration when another origin cannot resolve', () => {
    const command = analyzeFile(`declare function getValues(): number[];
let shared: number[];
function mutate(values: number[], useShared: boolean) {
  const selected = useShared ? shared : values;
  selected.sort();
}
function caller(useShared: boolean) { mutate(getValues(), useShared); }`).functions.find(
      fn => fn.name === 'caller',
    )?.commands[0];

    expect(command).toMatchObject({
      declaration: { name: 'shared', kind: 'variable' },
      resourceProvenance: {
        confidence: 'partial',
        origins: [
          { kind: 'declaration', declaration: { name: 'shared' } },
          { kind: 'unknown' },
        ],
      },
    });
  });

  it('rebinds a called parameter to the project function the caller passes', () => {
    const command = analyzeFile(`function invoke(callback: () => void) { callback(); }
function localCallback() {}
function caller() { invoke(localCallback); }`).functions.find(fn => fn.name === 'caller')
      ?.commands[0];

    // Where the called implementation lives never makes a command global.
    expect(command).toMatchObject({
      call: 'callback',
      resource: 'localCallback',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'declaration' }] },
      scoreBreakdown: { global: 0, unknown: 0 },
    });
    expect(command?.global).toBeUndefined();
  });
});
