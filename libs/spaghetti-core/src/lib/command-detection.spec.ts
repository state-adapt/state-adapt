import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as ts from 'typescript';

import { analyzeFile, analyzeProject } from './spaghetti-analysis';
import { CommandRecognizer } from './recognizers';

describe('spaghetti command-detection', () => {
  it('analyzes commands executed at module scope without absorbing nested functions', () => {
    const result = analyzeFile(`declare function enableProdMode(): void;
declare function bootstrapApplication(): Promise<void>;
if (true) {
  enableProdMode();
}
bootstrapApplication().catch(() => {});`);
    const module = result.functions.find(fn => fn.name === '<module>');

    expect(module?.commands).toMatchObject([
      { kind: 'discarded-call', call: 'enableProdMode', global: true },
      { kind: 'discarded-call', call: 'bootstrapApplication().catch' },
    ]);
  });

  it('propagates commands from top-level calls through the existing call graph', () => {
    const result = analyzeFile(`function write() { globalThis.value = 1; }
write();`);
    const module = result.functions.find(fn => fn.name === '<module>');

    expect(module?.commands).toMatchObject([
      {
        kind: 'property-assignment',
        callPath: [{ caller: module?.functionId, callee: 'source.ts:write@1' }],
      },
    ]);
  });

  it('propagates commands through class-field function aliases regardless of distance', () => {
    const result = analyzeFile(`function doThing() {
  console.log('asdf');
}

class AppComponent {
  doThing2 = doThing;
  a = 1;

  constructor() {
    this.a = 4;
  }

  doStuff() {
    this.doThing2();
    this.a++;
  }
}`);
    const command = result.functions
      .find(fn => fn.name === 'doStuff')
      ?.commands.find(item => item.callPath.length > 0);

    expect(command).toMatchObject({
      kind: 'discarded-call',
      call: 'console.log',
      global: true,
      callPath: [{ callee: 'source.ts:doThing@1' }],
    });
  });

  it('resolves class fields and leaves call-produced targets unknown', () => {
    const result = analyzeFile(`class Counter {
  state = { value: 0 };
  update() {
    this.state.value++;
    getState().value++;
  }
}`);
    const commands = result.functions.find(fn => fn.name === 'update')?.commands;

    expect(commands?.[0]).toMatchObject({
      resource: 'state',
      distance: { declarationLine: 2, scope: 0, file: 0, folder: 0 },
      declaration: { name: 'state', kind: 'variable' },
    });
    expect(commands?.[0].global).toBeUndefined();
    expect(commands?.[1]).toMatchObject({
      resource: 'getState().value',
      distance: { declarationLine: 0, scope: 0, file: 0, folder: 0 },
      resourceProvenance: { confidence: 'unknown' },
    });
    expect(commands?.[1].global).toBeUndefined();
  });

  it('traces injected project services and treats a library injection token as global', () => {
    const result = analyzeFile(`declare class ExternalService { mutate(): void; }
class LocalService { mutate() { globalThis.value = 1; } }
class Component {
  constructor(
    private local: LocalService,
    private external: ExternalService,
  ) {}
  run() {
    this.local.mutate();
    this.external.mutate();
  }
}`);
    const commands = result.functions.find(fn => fn.name === 'run')?.commands;
    const local = commands?.find(command => command.kind === 'property-assignment');
    const external = commands?.find(command => command.kind === 'discarded-call');

    expect(commands).toHaveLength(2);
    expect(local).toMatchObject({
      kind: 'property-assignment',
      resource: 'globalThis',
      global: true,
      callPath: [expect.objectContaining({ callee: 'source.ts:mutate@2' })],
    });
    expect(external).toMatchObject({
      kind: 'discarded-call',
      call: 'this.external.mutate',
      resource: 'external',
      global: true,
      // Nothing constructs Component, so \`external\` is injected by its declared class.
      declaration: { name: 'ExternalService', kind: 'class' },
      resourceProvenance: { confidence: 'proven', origins: [{ kind: 'global' }] },
    });
  });

  it('detects every command kind without traversing into nested functions', () => {
    const result = analyzeFile(`
let distant = 0;
const obj = { x: 0 };
function work(local: number) {
  api();
  local = 1;
  local++;
  --local;
  obj.x = local;
  delete obj.x;
  function nested() { distant++; }
}`);
    expect(
      result.functions.find(fn => fn.name === 'work')?.commands.map(c => c.kind),
    ).toEqual([
      'discarded-call',
      'assignment',
      'increment',
      'decrement',
      'property-assignment',
      'delete',
    ]);
    expect(result.functions.find(fn => fn.name === 'nested')?.commands).toHaveLength(1);
  });

  it('tracks declaration, line and scope distance and configurable scores', () => {
    const [command] = analyzeFile(
      `let shared = 0;\nfunction update() {\n  shared++;\n}`,
      'sample.ts',
      {
        scoring: {
          baseScores: { increment: 10 },
          declarationLineDistanceWeight: 2,
          scopeCrossingWeight: 5,
        },
      },
    ).commands;
    expect(command.declaration?.name).toBe('shared');
    expect(command.distance).toMatchObject({ declarationLine: 2, scope: 1 });
    expect(command.remote).toBe(true);
    expect(command.score).toBe(19);
  });

  it('treats parameters and block locals as nearby resources', () => {
    const commands = analyzeFile(`function local(value: number) {
      value = 2;
      { let inside = 0; inside++; }
    }`).commands;
    expect(commands.every(command => !command.remote)).toBe(true);
  });

  it('replaces a resolved call with every downstream command and preserves direct commands', () => {
    const result = analyzeFile(`function write() {
  window.foo = 1;
  window.bar = 2;
}
async function run() {
  await write();
}`);
    const write = result.functions.find(fn => fn.name === 'write');
    const run = result.functions.find(fn => fn.name === 'run');

    expect(write?.commands).toHaveLength(2);
    expect(run?.commands).toHaveLength(2);
    expect(run?.commands.map(command => command.originFunction)).toEqual([
      write?.functionId,
      write?.functionId,
    ]);
    expect(run?.commands.every(command => command.location.start.line < 4)).toBe(true);
    expect(run?.commands.every(command => command.callPath.length === 1)).toBe(true);
    expect(run?.commands[0].callPath[0]).toMatchObject({
      caller: run?.functionId,
      callee: write?.functionId,
      distance: { functionCall: 1, file: 0 },
    });
  });

  it('accumulates ordered hops and configurable distance scoring through multiple functions', () => {
    const result = analyzeFile(
      `function leaf() { globalThis.value = 1; }
function middle() { leaf(); }
function root() { middle(); }`,
      'chain.ts',
      {
        scoring: {
          declarationLineDistanceWeight: 0,
          scopeCrossingWeight: 0,
          functionCallDistanceWeight: 3,
        },
      },
    );
    const root = result.functions.find(fn => fn.name === 'root');
    const command = root?.commands[0];

    expect(root?.commands).toHaveLength(1);
    expect(command?.callPath.map(hop => [hop.caller, hop.callee])).toEqual([
      ['chain.ts:root@3', 'chain.ts:middle@2'],
      ['chain.ts:middle@2', 'chain.ts:leaf@1'],
    ]);
    expect(command?.distance).toMatchObject({ functionCall: 2, file: 0 });
    expect(command?.score).toBe(109);
  });

  it('resolves aliased, namespace and default relative imports across project files', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spaghetti-v2-'));
    try {
      fs.writeFileSync(
        path.join(root, 'effects.ts'),
        `export function mutate() { globalThis.one = 1; }
export default function remove() { delete globalThis.two; }`,
      );
      fs.writeFileSync(
        path.join(root, 'caller.ts'),
        `import remove, { mutate as change } from './effects';
import * as effects from './effects';
export function run() { change(); remove(); effects.mutate(); }`,
      );
      const project = analyzeProject(root, {
        scoring: { scopeCrossingWeight: 0, fileCrossingWeight: 5 },
      });
      const run = project.files
        .flatMap(file => file.functions)
        .find(fn => fn.name === 'run');

      expect(run?.commands.map(command => command.kind)).toEqual([
        'property-assignment',
        'delete',
        'property-assignment',
      ]);
      expect(run?.commands.every(command => command.distance.file === 1)).toBe(true);
      expect(
        run?.commands.every(command => command.callPath[0].distance.file === 1),
      ).toBe(true);
      expect(run?.commands[0].score).toBe(108);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
