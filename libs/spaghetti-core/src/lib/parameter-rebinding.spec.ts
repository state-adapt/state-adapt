import { analyzeFile } from './spaghetti-analysis';

type Analysis = ReturnType<typeof analyzeFile>;
type Command = Analysis['commands'][number];

function commandsOf(result: Analysis, name: string): Command[] {
  const fn = result.functions.find(item => item.name === name);
  if (!fn) throw new Error(`No function named ${name}`);
  return fn.commands;
}

function only(result: Analysis, name: string): Command {
  const commands = commandsOf(result, name);
  expect(commands).toHaveLength(1);
  return commands[0];
}

/** The origin layer measures distance from the command (or call site) to the resource. */
function origin(command: Command, factor: string) {
  return command.scoreBreakdown.contributions.find(
    item => item.layer === 'origin' && item.factor === factor,
  );
}

describe('parameters supplied by project callers', () => {
  const source = `let shared = { x: 0 };
function setX(target: { x: number }) {
  target.x = 1;
}
function nearCaller() {
  const local = { x: 0 };
  setX(local);
}
function farCaller() {
  setX(shared);
}
function middle(outer: { x: number }) {
  setX(outer);
}
function root() {
  middle(shared);
}`;

  it('scores the callee against its own parameter declaration', () => {
    const command = only(analyzeFile(source), 'setX');

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resource: 'target',
      declaration: { name: 'target', kind: 'parameter' },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'declaration', parameterIndex: 0 }],
      },
      callPath: [],
    });
    expect(command.global).toBeUndefined();
    // `target` is declared one line above the write.
    expect(origin(command, 'declaration-line-distance')?.distance).toBe(1);
  });

  it('rebinds the command to each caller argument and scores each caller separately', () => {
    const result = analyzeFile(source);
    const near = only(result, 'nearCaller');
    const far = only(result, 'farCaller');

    expect(near).toMatchObject({
      kind: 'property-assignment',
      resource: 'local',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      callPath: [{ callee: 'source.ts:setX@2' }],
    });
    expect(far).toMatchObject({
      kind: 'property-assignment',
      resource: 'shared',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      callPath: [{ callee: 'source.ts:setX@2' }],
    });
    expect(near.resourceProvenance?.origins[0].parameterIndex).toBeUndefined();
    expect(far.resourceProvenance?.origins[0].parameterIndex).toBeUndefined();

    // Same callee, different resources: the module-level argument costs more.
    expect(far.score).toBeGreaterThan(near.score);
    expect(origin(far, 'scope-crossings')?.distance).toBeGreaterThan(
      origin(near, 'scope-crossings')?.distance ?? 0,
    );

    // The callee keeps its own command, still bound to its parameter.
    expect(only(result, 'setX').resource).toBe('target');
  });

  it('measures origin distance from the call site to the argument, not from the callee', () => {
    const result = analyzeFile(source);

    // `local` is declared one line above `setX(local)`.
    expect(
      origin(only(result, 'nearCaller'), 'declaration-line-distance')?.distance,
    ).toBe(1);
    // `shared` is declared on line 1; `setX(shared)` is on line 10.
    expect(origin(only(result, 'farCaller'), 'declaration-line-distance')?.distance).toBe(
      9,
    );
  });

  it('carries a parameter through intermediate callers to the root argument', () => {
    const result = analyzeFile(source);
    const intermediate = only(result, 'middle');
    const top = only(result, 'root');

    expect(intermediate).toMatchObject({
      resource: 'outer',
      declaration: { name: 'outer', kind: 'parameter' },
      resourceProvenance: { origins: [{ kind: 'declaration', parameterIndex: 0 }] },
    });
    expect(top).toMatchObject({
      resource: 'shared',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    });
    expect(top.callPath.map(hop => hop.callee)).toEqual([
      'source.ts:middle@12',
      'source.ts:setX@2',
    ]);
    // Each hop adds its own call distance on top of the rebound origin.
    expect(top.score).toBeGreaterThan(intermediate.score);
    expect(new Set(top.scoreBreakdown.contributions.map(item => item.layer))).toEqual(
      new Set(['source.ts:root@15', 'source.ts:middle@12', 'origin']),
    );
  });

  it('rebinds method arguments to the class field the caller passes', () => {
    const command = only(
      analyzeFile(`class Holder {
  items = { x: 0 };
  helper(target: { x: number }) {
    target.x = 1;
  }
  run() {
    this.helper(this.items);
  }
}`),
      'run',
    );

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resource: 'items',
      callPath: [{ callee: expect.stringContaining('helper@3') }],
    });
    expect(command.resourceProvenance?.origins[0].parameterIndex).toBeUndefined();
  });

  it('follows a nested parameter property into an object literal argument', () => {
    const command = only(
      analyzeFile(`let shared = { x: 0 };
function nested(state: { inner: { x: number } }) {
  state.inner.x = 1;
}
function caller() {
  nested({ inner: shared });
}`),
      'caller',
    );

    // The caller is charged for `shared`, not for the fresh `{ inner: shared }` literal.
    expect(command.resource).toBe('shared');
  });

  it('follows a two-level property path through nested object literals', () => {
    const command = only(
      analyzeFile(`let shared = { x: 0 };
function nested(state: { outer: { inner: { x: number } } }) {
  state.outer.inner.x = 1;
}
function caller() {
  nested({ outer: { inner: shared } });
}`),
      'caller',
    );

    expect(command).toMatchObject({
      kind: 'property-assignment',
      resource: 'shared',
      declaration: { name: 'shared', kind: 'variable' },
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    });
    // `shared` is declared on line 1; the call is on line 6.
    expect(origin(command, 'declaration-line-distance')?.distance).toBe(5);
  });

  it('follows the receiver path of a method call into an object literal argument', () => {
    const command = only(
      analyzeFile(`let shared: number[] = [];
function nested(state: { items: number[] }) {
  state.items.push(1);
}
function caller() {
  nested({ items: shared });
}`),
      'caller',
    );

    expect(command).toMatchObject({
      kind: 'discarded-call',
      call: 'state.items.push',
      resource: 'shared',
      declaration: { name: 'shared', kind: 'variable' },
      callPath: [{ callee: 'source.ts:nested@2' }],
    });
  });

  it('follows a shorthand property to the variable it names', () => {
    const command = only(
      analyzeFile(`let inner = { x: 0 };
function nested(state: { inner: { x: number } }) {
  state.inner.x = 1;
}
function caller() {
  nested({ inner });
}`),
      'caller',
    );

    expect(command).toMatchObject({
      resource: 'inner',
      declaration: { name: 'inner', kind: 'variable' },
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    });
    // Measured to `let inner` on line 1, not to the shorthand property on line 6.
    expect(origin(command, 'declaration-line-distance')?.distance).toBe(5);
  });

  it('composes property paths through intermediate functions', () => {
    const result = analyzeFile(`let shared = { x: 0 };
function leaf(target: { x: number }) {
  target.x = 1;
}
function passInner(state: { inner: { x: number } }) {
  leaf(state.inner);
}
function deep(state: { inner: { x: number } }) {
  state.inner.x = 1;
}
function passWhole(outer: { inner: { x: number } }) {
  deep(outer);
}
function viaInner() {
  passInner({ inner: shared });
}
function viaWhole() {
  passWhole({ inner: shared });
}`);

    expect(only(result, 'passInner')).toMatchObject({
      resource: 'state',
      resourceProvenance: { origins: [{ kind: 'declaration', parameterIndex: 0 }] },
    });
    expect(only(result, 'passWhole')).toMatchObject({
      resource: 'outer',
      resourceProvenance: { origins: [{ kind: 'declaration', parameterIndex: 0 }] },
    });
    expect(only(result, 'viaInner')).toMatchObject({
      resource: 'shared',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      callPath: [{ callee: 'source.ts:passInner@5' }, { callee: 'source.ts:leaf@2' }],
    });
    expect(only(result, 'viaWhole')).toMatchObject({
      resource: 'shared',
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      callPath: [{ callee: 'source.ts:passWhole@11' }, { callee: 'source.ts:deep@8' }],
    });
  });

  it('binds to the whole argument when it is not an object literal', () => {
    const command = only(
      analyzeFile(`let shared = { x: 0 };
function nested(state: { inner: { x: number } }) {
  state.inner.x = 1;
}
function caller() {
  const local = { inner: shared };
  nested(local);
}`),
      'caller',
    );

    expect(command).toMatchObject({
      resource: 'local',
      declaration: { name: 'local', kind: 'variable' },
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    });
    // `local` is declared one line above the call.
    expect(origin(command, 'declaration-line-distance')?.distance).toBe(1);
  });

  it('binds to the whole literal when it does not statically define the property', () => {
    const result = analyzeFile(`let shared = { x: 0 };
let base = { inner: { x: 0 } };
function nested(state: { inner: { x: number } }) {
  state.inner.x = 1;
}
function spreadAfter() {
  nested({ inner: shared, ...base });
}
function computed(key: 'inner') {
  nested({ inner: shared, [key]: base.inner });
}
function missing() {
  nested({ other: shared } as unknown as { inner: { x: number } });
}`);

    expect(only(result, 'spreadAfter').resource).toBe('{ inner: shared, ...base }');
    expect(only(result, 'computed').resource).toBe(
      '{ inner: shared, [key]: base.inner }',
    );
    expect(only(result, 'missing').resource).toBe('{ other: shared }');
  });

  it('charges the caller of a constructor for mutations of its arguments', () => {
    const result = analyzeFile(`let shared = { x: 0 };
class Ctor {
  constructor(target: { x: number }) {
    target.x = 1;
  }
}
function caller() {
  new Ctor(shared);
}`);

    expect(commandsOf(result, 'caller')).toEqual([
      expect.objectContaining({ kind: 'property-assignment', resource: 'shared' }),
    ]);
  });
});
