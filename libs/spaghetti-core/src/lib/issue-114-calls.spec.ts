import * as path from 'node:path';
import { analyzeProject, SourceLocation } from './spaghetti-analysis';

function fixtureCommands(fixture: string, method: string, disableRecognizers = false) {
  const directory = path.resolve(__dirname, '../../../../repro-114/fixtures', fixture);
  return (
    analyzeProject(directory, disableRecognizers ? { builtInRecognizers: [] } : {})
      .files.flatMap(file => file.functions)
      .find(fn => fn.name === method)?.commands ?? []
  );
}

describe('issue #114: call targets', () => {
  it.each([false, true])(
    'classifies confirmed external methods without relying on this (recognizers disabled: %s)',
    disableRecognizers => {
      const commands = fixtureCommands('origin', 'update', disableRecognizers);
      const byCall = new Map(commands.map(command => [command.call, command]));
      for (const name of ['this.store.dispatch', 'store.dispatch', 'alias.dispatch']) {
        expect(byCall.get(name)).toMatchObject({ scoreBreakdown: { external: 100 } });
      }
      for (const name of [
        "_store.select('example').subscribe",
        "this.store.select('example').subscribe",
        'this.dialogRef.afterClosed().subscribe',
        "document.querySelector('main').scrollIntoView",
      ]) {
        expect(byCall.get(name)).toMatchObject({
          scoreBreakdown: { external: 100 },
          resourceProvenance: { confidence: 'unknown' },
        });
      }
      for (const name of [
        'this.items.push',
        'this.selected.add',
        'localInterface.mutate',
      ]) {
        expect(byCall.get(name)).toMatchObject({ scoreBreakdown: { external: 0 } });
      }
      expect(commands).toContainEqual(
        expect.objectContaining({
          kind: 'property-assignment',
          resource: 'state',
          callPath: expect.arrayContaining([
            expect.objectContaining({
              callee: expect.stringContaining(':mutate@'),
            }),
          ]),
        }),
      );
    },
  );

  it('identifies API operations independently of aliases and overload selection', () => {
    const commands = fixtureCommands('targets', 'run');
    expect(commands.map(command => command.call)).toEqual([
      'this._store.dispatch',
      'this.store.dispatch',
      'this.extraStore.dispatch',
      'this.otherStore.dispatch',
      'this._store.select',
    ]);
    const operations: Array<{ call?: string; callTarget?: SourceLocation }> = commands;
    const targets = operations.map(command => command.callTarget);
    expect(targets).toEqual(
      Array(5).fill(
        expect.objectContaining({
          filePath: expect.stringContaining('library.d.ts'),
        }),
      ),
    );
    expect(targets[0]).toEqual(targets[1]);
    expect(targets[0]).toEqual(targets[2]);
    expect(targets[0]).not.toEqual(targets[3]);
    expect(targets[0]).not.toEqual(targets[4]);
  });
});
