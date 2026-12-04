import { analyzeFile } from './spaghetti-analysis';

const lintScoring = {
  baseScores: {
    'discarded-call': 0 as const,
    assignment: 0 as const,
    'property-assignment': 0 as const,
    increment: 0 as const,
    decrement: 0 as const,
    delete: 0 as const,
    'api-command': 0 as const,
  },
  declarationLineDistanceWeight: 1,
  scopeCrossingWeight: 1,
  fileCrossingWeight: 30,
  folderCrossingWeight: 15,
  globalPenalty: 100,
};

describe('resource value provenance', () => {
  it('treats inline array allocations as zero-distance internal values', () => {
    const result = analyzeFile(
      `type BookSortOrder = 'asc' | 'desc';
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
}`,
      'books.ts',
      { scoring: lintScoring },
    );
    const commands = result.functions.find(fn => fn.name === 'sortBooks')?.commands;

    expect(commands).toHaveLength(2);
    expect(commands?.map(command => command.score)).toEqual([0, 0]);
    expect(commands?.every(command => command.global === undefined)).toBe(true);
    expect(commands?.map(command => command.resourceProvenance)).toMatchObject([
      { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    ]);
  });

  it('traces local aliases to their allocation definitions', () => {
    const command = analyzeFile(
      `function sortCopy(input: number[]) {
  const copy = [...input];
  return copy.sort();
}`,
      'alias.ts',
      { scoring: lintScoring },
    ).commands[0];

    expect(command).toMatchObject({
      resource: 'copy',
      distance: { declarationLine: 1, scope: 0 },
      declaration: { name: 'copy', kind: 'variable' },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'allocation', location: { start: { line: 2 } } }],
      },
    });
    expect(command.global).toBeUndefined();
  });

  it('does not launder a global value through a local alias', () => {
    const command = analyzeFile(
      `declare const sharedBooks: number[];
function run() {
  const local = sharedBooks;
  local.sort();
}`,
      'external-alias.ts',
      { scoring: lintScoring },
    ).commands[0];

    expect(command).toMatchObject({
      resource: 'local',
      global: true,
      scoreBreakdown: { global: 100 },
      resourceProvenance: {
        confidence: 'proven',
        origins: [{ kind: 'global', declaration: { name: 'sharedBooks' } }],
      },
    });
  });

  it('resolves shadowed globals to their local parameters', () => {
    const command = analyzeFile(
      `function run(window: number[]) {
  window.sort();
}
function caller() {
  run([]);
}`,
      'shadow.ts',
      { scoring: lintScoring },
    ).functions.find(fn => fn.name === 'run')?.commands[0];

    expect(command?.global).toBeUndefined();
    expect(command?.resourceProvenance).toMatchObject({
      confidence: 'proven',
      origins: [
        {
          kind: 'declaration',
          parameterIndex: 0,
          declaration: { name: 'window', kind: 'parameter' },
        },
      ],
    });
  });

  it('penalizes results of calls with no inputs as unknown, not global', () => {
    const direct = analyzeFile(
      `declare function getBooks(): number[];
function run() { return getBooks().sort(); }`,
      'unknown-call.ts',
      { scoring: lintScoring },
    ).commands[0];
    const anchored = analyzeFile(
      `declare function getBooks(): number[];
function run() {
  const books = getBooks();
  return books.sort();
}`,
      'anchored-call.ts',
      { scoring: lintScoring },
    ).commands[0];

    expect(direct).toMatchObject({
      score: 100,
      scoreBreakdown: { global: 0, unknown: 100 },
      resourceProvenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown', reason: 'opaque-result' }],
      },
    });
    expect(direct.global).toBeUndefined();
    expect(anchored).toMatchObject({
      scoreBreakdown: { global: 0, unknown: 100 },
      resourceProvenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown', reason: 'opaque-result' }],
      },
    });
    expect(anchored.global).toBeUndefined();
  });

  it('merges conditional origins without converting unknown paths to global', () => {
    const command = analyzeFile(
      `declare function maybeBooks(): number[];
function run(condition: boolean, input: number[]) {
  const books = condition ? [...input] : maybeBooks();
  return books.sort();
}`,
      'branches.ts',
      { scoring: lintScoring },
    ).commands[0];

    expect(command.global).toBeUndefined();
    expect(command.resourceProvenance).toMatchObject({ confidence: 'partial' });
    expect(command.resourceProvenance?.origins.map(origin => origin.kind).sort()).toEqual(
      ['allocation', 'unknown'],
    );
  });

  it('traces project-local return values and parameter-to-argument flow', () => {
    const commands = analyzeFile(
      `declare function consume(value: number[]): number[];
const shared: number[] = [];
function getShared() { return shared; }
function identity<T>(value: T): T { return value; }
function fresh(input: number[]) { return [...input]; }
function run(input: number[]) {
  return [consume(identity(getShared())), consume(fresh(input))];
}`,
      'returns.ts',
      {
        scoring: lintScoring,
        apis: [
          {
            name: 'Test.consume',
            functions: ['consume'],
            resource: 'argument',
          },
        ],
      },
    )
      .functions.find(fn => fn.name === 'run')
      ?.commands.filter(command => command.api === 'Test.consume');

    expect(commands).toHaveLength(2);
    expect(commands?.map(command => command.resourceProvenance)).toMatchObject([
      { confidence: 'proven', origins: [{ kind: 'allocation' }] },
      { confidence: 'proven', origins: [{ kind: 'allocation' }] },
    ]);
    expect(commands?.every(command => command.global === undefined)).toBe(true);
    expect(commands?.[0].resourceProvenance?.origins[0].location?.start.line).toBe(2);
    expect(commands?.[1].resourceProvenance?.origins[0].location?.start.line).toBe(5);
  });

  it('terminates recursive provenance traces as unknown', () => {
    const command = analyzeFile(
      `declare function consume(value: number[]): number[];
function recursive(): number[] { return recursive(); }
function run() { return consume(recursive()); }`,
      'recursive.ts',
      {
        scoring: lintScoring,
        apis: [
          {
            name: 'Test.consume',
            functions: ['consume'],
            resource: 'argument',
          },
        ],
      },
    ).commands.find(command => command.api === 'Test.consume');

    expect(command?.global).toBeUndefined();
    expect(command?.resourceProvenance).toMatchObject({
      confidence: 'unknown',
      origins: [{ kind: 'unknown' }],
    });
  });
});
