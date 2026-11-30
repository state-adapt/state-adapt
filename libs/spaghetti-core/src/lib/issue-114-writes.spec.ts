import { analyzeFile } from './spaghetti-analysis';

describe('issue #114: write targets', () => {
  it('finds the binding for compound writes and increments on primitive values', () => {
    const commands = analyzeFile(`let message = '';
function run() {
  let cycleCount = 0;
  message += 'a';
  cycleCount++;
}`).commands;

    expect(commands).toMatchObject([
      {
        kind: 'assignment',
        resource: 'message',
        distance: { declarationLine: 3, scope: 1 },
        declaration: { name: 'message', kind: 'variable' },
        resourceProvenance: {
          confidence: 'proven',
          origins: [{ kind: 'declaration', declaration: { name: 'message' } }],
        },
      },
      {
        kind: 'increment',
        resource: 'cycleCount',
        distance: { declarationLine: 2, scope: 0 },
        declaration: { name: 'cycleCount', kind: 'variable' },
        resourceProvenance: {
          confidence: 'proven',
          origins: [{ kind: 'declaration', declaration: { name: 'cycleCount' } }],
        },
      },
    ]);
  });

  it('distinguishes reassigning an alias or parameter from mutating the value', () => {
    const result = analyzeFile(`declare const shared: { item: number };
function update(param: { item: number }) {
  let alias = shared;
  alias = { item: 0 };
  param.item = 1;
  param = { item: 0 };
}
function caller() {
  update(shared);
}`);
    const direct = result.functions.find(fn => fn.name === 'update')?.commands ?? [];
    expect(direct.map(command => [command.resource, Boolean(command.external)])).toEqual([
      ['alias', false],
      ['param', false],
      ['param', false],
    ]);
    const inherited = result.functions.find(fn => fn.name === 'caller')?.commands ?? [];
    expect(
      inherited.map(command => [command.resource, Boolean(command.external)]),
    ).toEqual([['shared', true]]);
  });

  it('propagates writes to captured variables only across the relevant boundary', () => {
    const result = analyzeFile(`let moduleCount = 0;
function run() {
  let localCount = 0;
  function incrementBoth() {
    localCount++;
    moduleCount++;
  }
  incrementBoth();
}
function caller() {
  run();
}`);
    expect(
      result.functions.find(fn => fn.name === 'run')?.commands.map(c => c.resource),
    ).toEqual(['localCount', 'moduleCount']);
    expect(
      result.functions.find(fn => fn.name === 'caller')?.commands.map(c => c.resource),
    ).toEqual(['moduleCount']);
  });

  it('does not put a receiver cast in the resource label or change its provenance', () => {
    const [cast, plain, indexed] =
      analyzeFile(`function run(requestBody: { item: number }, x: number) {
  (requestBody as { item: number }).item = x;
  requestBody.item = x;
  (requestBody as { item: number })['item'] = x;
}`).commands;

    for (const command of [cast, indexed]) {
      expect(command.resource).toBe('requestBody');
      expect(command.resourceProvenance).toEqual(plain.resourceProvenance);
      expect(command.declaration).toEqual(plain.declaration);
    }
  });
});
