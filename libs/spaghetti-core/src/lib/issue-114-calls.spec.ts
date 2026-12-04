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
  const penalty = (command: { scoreBreakdown: { global: number; unknown: number } }) =>
    command.scoreBreakdown.global + command.scoreBreakdown.unknown;

  it.each([false, true])(
    'decides global and unknown targets by resource origin, not by this (recognizers disabled: %s)',
    disableRecognizers => {
      const commands = fixtureCommands('origin', 'update', disableRecognizers);
      const byCall = new Map(commands.map(command => [command.call, command]));
      const command = (name: string) => {
        const found = byCall.get(name);
        if (!found) throw new Error(`No command for ${name}`);
        return found;
      };

      // Store is an interface here, so it cannot be an injection token: unknown.
      for (const name of ['this.store.dispatch', 'store.dispatch', 'alias.dispatch'])
        expect(command(name)).toMatchObject({
          scoreBreakdown: { global: 0, unknown: 100 },
          resourceProvenance: {
            origins: [{ kind: 'unknown', reason: 'unsupplied-parameter' }],
          },
        });
      // Subscribing commands the Observable, and an Observable that a library call
      // returns is always fresh, whichever store or dialog it came from.
      for (const name of [
        "_store.select('example').subscribe",
        "this.store.select('example').subscribe",
        'this.dialogRef.afterClosed().subscribe',
      ])
        expect(command(name)).toMatchObject({
          scoreBreakdown: { global: 0, unknown: 0 },
          resourceProvenance: { origins: [{ kind: 'allocation' }] },
        });
      // Nothing in the program calls `update`, so its parameter is unknown.
      expect(penalty(command('localInterface.mutate'))).toBe(100);
      // Derived from the global `document`.
      expect(command("document.querySelector('main').scrollIntoView")).toMatchObject({
        global: true,
        scoreBreakdown: { global: 100, unknown: 0 },
        resourceProvenance: { confidence: 'proven', origins: [{ kind: 'global' }] },
      });
      // Project fields and locals are scored by distance alone.
      for (const name of ['this.items.push', 'this.selected.add', 'items.push'])
        expect(penalty(command(name))).toBe(0);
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
