import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { AnalysisOptions, analyzeFile, analyzeProject } from './spaghetti-analysis';

/**
 * Where a command's resource comes from decides whether it gets the global or
 * unknown penalty. Where the called implementation lives never does. These tests
 * pin down each origin rule so a counterexample from a real project can be weighed
 * against what they expect.
 */

type Analysis = ReturnType<typeof analyzeFile>;
type Command = Analysis['commands'][number];

function commandsOf(result: Analysis, name: string): Command[] {
  const fn = result.functions.find(item => item.name === name);
  if (!fn) throw new Error(`No function named ${name}`);
  return fn.commands;
}

function byCall(commands: Command[], call: string): Command {
  const command = commands.find(item => item.call === call);
  if (!command) throw new Error(`No command for ${call}`);
  return command;
}

function byResource(commands: Command[], resource: string): Command {
  const command = commands.find(item => item.resource === resource);
  if (!command) throw new Error(`No command on ${resource}`);
  return command;
}

function penalties(command: Command) {
  return {
    global: command.scoreBreakdown.global,
    unknown: command.scoreBreakdown.unknown,
  };
}

/**
 * Analyze `source` as app.ts(x) in a real project whose libraries are declared as
 * ambient modules in a separate libs.d.ts, so imports resolve like node_modules.
 */
function analyzeWithLibraries(
  libraries: string,
  source: string,
  extension: 'ts' | 'tsx' = 'ts',
  options: AnalysisOptions = {},
): Analysis {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spaghetti-origins-'));
  fs.writeFileSync(
    path.join(root, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: { strict: true, jsx: 'preserve', lib: ['es2022', 'dom'] },
      include: ['*.ts', '*.tsx'],
    }),
  );
  fs.writeFileSync(path.join(root, 'libs.d.ts'), libraries);
  fs.writeFileSync(path.join(root, `app.${extension}`), source);
  try {
    const file = analyzeProject(root, options).files.find(item =>
      item.filePath.endsWith(`app.${extension}`),
    );
    if (!file) throw new Error('app file was not analyzed');
    return file;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const none = { global: 0, unknown: 0 };
const global = { global: 100, unknown: 0 };
const unknown = { global: 0, unknown: 100 };

describe('resource origins', () => {
  describe('global', () => {
    it('never comes from where the called implementation lives', () => {
      const commands = commandsOf(
        analyzeWithLibraries(
          `declare module 'forms' {
  export class FormGroup { reset(): void; }
  export class Subject<T> { next(value: T): void; }
}`,
          `import { FormGroup, Subject } from 'forms';
class Component {
  form = new FormGroup();
  changes = new Subject<number>();
  run() {
    const date = new Date();
    date.setHours(0);
    const params = new URLSearchParams();
    params.set('a', 'b');
    const controller = new AbortController();
    controller.abort();
    this.form.reset();
    this.changes.next(1);
  }
}`,
        ),
        'run',
      );

      expect(commands.map(command => command.call)).toEqual([
        'date.setHours',
        'params.set',
        'controller.abort',
        'this.form.reset',
        'this.changes.next',
      ]);
      commands.forEach(command => expect(penalties(command)).toEqual(none));
    });

    it('comes from the environment and from values that libraries export', () => {
      const commands = commandsOf(
        analyzeWithLibraries(
          `declare module 'analytics' {
  export function track(name: string): void;
  export const store: { dispatch(action: unknown): void };
}`,
          `import { track, store } from 'analytics';
declare function onEvent(): void;
function run() {
  console.log('x');
  localStorage.setItem('a', 'b');
  document.querySelector('main')?.scrollIntoView();
  track('x');
  store.dispatch({});
  onEvent();
}`,
        ),
        'run',
      );

      expect(commands).toHaveLength(6);
      commands.forEach(command => {
        expect(penalties(command)).toEqual(global);
        expect(command.global).toBe(true);
      });
    });

    it('scores a static helper like Object.assign against its first argument', () => {
      const command = commandsOf(
        analyzeFile(`function run() {
  const target = { x: 1 };
  Object.assign(target, { x: 2 });
}`),
        'run',
      )[0];

      expect(command).toMatchObject({ call: 'Object.assign', resource: 'target' });
      expect(penalties(command)).toEqual(none);
    });

    it('does not come from a type being declared in a project .d.ts file', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spaghetti-dts-'));
      fs.writeFileSync(
        path.join(root, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { strict: true }, include: ['*.ts'] }),
      );
      fs.writeFileSync(
        path.join(root, 'types.d.ts'),
        'interface AmbientThing { mutate(): void; }\n',
      );
      fs.writeFileSync(
        path.join(root, 'app.ts'),
        `export function run(thing: AmbientThing) {
  thing.mutate();
}
export function caller() {
  run({ mutate() {} });
}
`,
      );
      try {
        const file = analyzeProject(root).files.find(item =>
          item.filePath.endsWith('app.ts'),
        );
        const command = file?.functions.find(fn => fn.name === 'run')?.commands[0];

        expect(command?.call).toBe('thing.mutate');
        expect(command && penalties(command)).toEqual(none);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe('JSX event handlers', () => {
    const jsx = `declare namespace JSX {
  interface IntrinsicElements {
    button: { onClick?: (event: { preventDefault(): void }) => void };
  }
}`;

    it('take their parameters from the element the handler is attached to', () => {
      const result = analyzeFile(
        `${jsx}
export function Inline() {
  return <button onClick={event => {
    event.preventDefault();
  }} />;
}
export function Referenced() {
  const handle = (event: { preventDefault(): void }) => {
    event.preventDefault();
  };
  return <button onClick={handle} />;
}`,
        'view.tsx',
      );
      const [inline, referenced] = result.functions
        .filter(fn => fn.jsxEventHandler)
        .map(fn => byCall(fn.commands, 'event.preventDefault'));

      for (const command of [inline, referenced]) {
        expect(penalties(command)).toEqual(none);
        expect(command.resourceProvenance).toMatchObject({
          confidence: 'proven',
          origins: [
            { kind: 'declaration', declaration: { name: 'event', kind: 'parameter' } },
          ],
        });
      }
      // The origin is the attribute, so an inline handler is right next to it.
      expect(inline.resourceProvenance?.origins[0].location?.start.line).toBe(7);
      expect(referenced.resourceProvenance?.origins[0].location?.start.line).toBe(15);
    });
  });

  describe('parameters', () => {
    it('are unknown when nothing in the program supplies them', () => {
      const result =
        analyzeFile(`interface Props { onSave(value: number): void; items: number[] }
export function Child(props: Props) {
  props.onSave(1);
  props.items.push(1);
}
export function Destructured({ onSave }: Props) {
  onSave(1);
}`);
      const commands = [
        ...commandsOf(result, 'Child'),
        ...commandsOf(result, 'Destructured'),
      ];

      expect(commands).toHaveLength(3);
      commands.forEach(command => {
        expect(penalties(command)).toEqual(unknown);
        expect(command.resourceProvenance?.origins).toEqual([
          expect.objectContaining({ kind: 'unknown', reason: 'unsupplied-parameter' }),
        ]);
      });
    });

    it('are scored by distance in the callee when the program supplies them', () => {
      const result = analyzeFile(`function helper(list: number[]) {
  list.push(1);
}
function caller() {
  const local: number[] = [];
  helper(local);
}`);

      expect(penalties(commandsOf(result, 'helper')[0])).toEqual(none);
      expect(commandsOf(result, 'caller')[0]).toMatchObject({ resource: 'local' });
      expect(penalties(commandsOf(result, 'caller')[0])).toEqual(none);
    });

    it('of dependency-injected constructors come from their injection token', () => {
      const commands = commandsOf(
        analyzeWithLibraries(
          `declare module '@ngrx/store' {
  export class Store { dispatch(action: unknown): void; }
}`,
          `import { Store } from '@ngrx/store';
class CartService { items: number[] = []; }
interface Logger { log(): void; }
class Component {
  constructor(
    private store: Store,
    private cart: CartService,
    private logger: Logger,
  ) {}
  run() {
    this.store.dispatch({});
    this.cart.items.push(2);
    this.logger.log();
  }
}`,
        ),
        'run',
      );

      // A library class token is global, a project class is scored by distance,
      // and an interface cannot be a token, so it is unknown.
      expect(penalties(byCall(commands, 'this.store.dispatch'))).toEqual(global);
      expect(penalties(byCall(commands, 'this.cart.items.push'))).toEqual(none);
      expect(penalties(byCall(commands, 'this.logger.log'))).toEqual(unknown);
    });

    it('treat inject() the same as constructor injection', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          `declare module '@angular/core' {
  export function inject<T>(token: abstract new (...args: never[]) => T): T;
}
declare module 'rxjs' {
  export class Observable<T> { subscribe(next?: (value: T) => void): void; }
}
declare module '@ngrx/store' {
  import { Observable } from 'rxjs';
  export class Store<T = object> extends Observable<T> {
    dispatch(action: unknown): void;
  }
}`,
          `import { inject } from '@angular/core';
import { Store } from '@ngrx/store';
class Component {
  store = inject(Store);
  run() {
    this.store.dispatch({});
  }
}`,
        ),
        'run',
      )[0];

      // NgRx's Store extends Observable, but only a result whose type is named
      // Observable is fresh, so the Store that inject() returns stays global.
      expect(penalties(command)).toEqual(global);
    });
  });

  describe('callbacks', () => {
    it('receive values derived from the call they are passed to', () => {
      const result = analyzeFile(`const items: { done: boolean }[] = [];
function run() {
  items.forEach(item => {
    item.done = true;
  });
  for (const entry of items) entry.done = false;
  new Promise<void>(resolve => {
    resolve();
  });
}`);
      const forEach = byResource(commandsOf(result, '<anonymous>'), 'item');
      const forOf = byResource(commandsOf(result, 'run'), 'entry');
      const resolve = result.functions
        .flatMap(fn => fn.commands)
        .find(command => command.call === 'resolve');

      expect(forEach.resourceProvenance?.origins[0]).toMatchObject({
        kind: 'allocation',
        location: { start: { line: 1 } },
      });
      expect(penalties(forEach)).toEqual(none);
      expect(forOf.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 1 } },
      });
      expect(penalties(forOf)).toEqual(none);
      // A callback passed to `new` receives the object being constructed.
      expect(resolve && penalties(resolve)).toEqual(none);
    });

    it('with no other input receive unknown values, as selectors do', () => {
      const result = analyzeFile(`declare function useSelector<T>(
  select: (state: { cart: number[] }) => T,
): T;
export function View() {
  const cart = useSelector(state => state.cart);
  cart.push(1);
  useSelector(state => {
    state.cart.push(2);
    return 0;
  });
}`);
      const fromResult = byCall(commandsOf(result, 'View'), 'cart.push');
      const insideSelector = byCall(
        result.functions.flatMap(fn => fn.commands),
        'state.cart.push',
      );

      for (const command of [fromResult, insideSelector]) {
        expect(penalties(command)).toEqual(unknown);
        expect(command.resourceProvenance?.origins).toEqual([
          expect.objectContaining({ kind: 'unknown', reason: 'opaque-result' }),
        ]);
      }
    });
  });

  describe('values returned by library calls', () => {
    const react = `declare module 'react' {
  export function useState<S>(initial: S): [S, (value: S) => void];
  export function useRef<T>(initial: T | null): { current: T | null };
  export function useDispatch(): (action: unknown) => void;
}`;
    const header = `import { useState, useRef, useDispatch } from 'react';
const initialCart = { items: [] as number[] };`;

    it('derive from their most distant input, or are fresh when inputs are primitive', () => {
      const commands = commandsOf(
        analyzeWithLibraries(
          react,
          `${header}
export function Counter() {
  const [count, setCount] = useState(0);
  const [cart, setCart] = useState(initialCart);
  const ref = useRef<{ focus(): void }>(null);
  setCount(count + 1);
  setCart(cart);
  ref.current?.focus();
}`,
        ),
        'Counter',
      );
      const setCount = byCall(commands, 'setCount');
      const setCart = byCall(commands, 'setCart');
      const focus = byCall(commands, 'ref.current.focus');

      [setCount, setCart, focus].forEach(command =>
        expect(penalties(command)).toEqual(none),
      );
      // `useState(0)` creates its state at the call; `useState(initialCart)` does not.
      expect(setCount.resourceProvenance?.origins[0]).toMatchObject({
        kind: 'allocation',
        location: { start: { line: 4 } },
      });
      expect(setCart.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 2 } },
      });
      expect(setCart.score).toBeGreaterThan(setCount.score);
    });

    it('are unknown when the call has no inputs at all', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          react,
          `${header}
export function Checkout() {
  const dispatch = useDispatch();
  dispatch({ type: 'checkout' });
}`,
        ),
        'Checkout',
      )[0];

      expect(penalties(command)).toEqual(unknown);
      expect(command.resourceProvenance?.origins[0]).toMatchObject({
        kind: 'unknown',
        reason: 'opaque-result',
      });
    });

    it('skip static namespaces like Promise when looking for inputs', () => {
      const command = commandsOf(
        analyzeFile(`function run() {
  Promise.resolve(1).then(() => {});
}`),
        'run',
      )[0];

      expect(penalties(command)).toEqual(none);
    });

    const builderLibrary = `declare module 'lib' {
  export class Builder {
    constructor(initial?: { x: number });
    add(value: number): Builder;
  }
  export class Cache<T> {
    get(key: string): T;
  }
}`;

    it('ignore primitive inputs such as keys, even when nothing supplies them', () => {
      const result = analyzeWithLibraries(
        `${react}\n${builderLibrary}`,
        `import { useState } from 'react';
import { Cache } from 'lib';
const cache = new Cache<{ count: number }>();
export function Counter({ start }: { start: number }) {
  const [count, setCount] = useState(start);
  setCount(count + 1);
}
export function increment(id: string) {
  cache.get(id).count++;
}`,
      );
      const setCount = byCall(commandsOf(result, 'Counter'), 'setCount');
      const increment = commandsOf(result, 'increment')[0];

      // `start` is unknown, but a number cannot be the state `useState` hands back.
      expect(penalties(setCount)).toEqual(none);
      expect(setCount.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
      expect(setCount.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 5 } },
      });
      // Likewise `id` is only a key; what `get` returns comes from `cache`.
      expect(penalties(increment)).toEqual(none);
      expect(increment.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
      expect(increment.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 3 } },
      });
    });

    it('derive from their receiver, so a chain resolves to the object it starts from', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          builderLibrary,
          `import { Builder } from 'lib';
const builder = new Builder();
export function fluent() {
  builder.add(1).add(2);
}`,
        ),
        'fluent',
      )[0];

      // `add` returns a `Builder`, which its receiver is.
      expect(command.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
      expect(command.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 2 } },
      });
    });

    const receiverLibrary = `declare module 'lib' {
  export interface Subscription { unsubscribe(): void; }
  export interface Observable<T> {
    subscribe(next?: (value: T) => void): Subscription;
  }
  export class FormGroup { reset(): void; }
  export class FormBuilder {
    private options;
    group(config: Record<string, unknown>): FormGroup;
  }
  export class Store<S> {
    peek<K extends keyof S>(key: K): S[K];
    select<K extends keyof S>(key: K): Observable<S[K]>;
  }
  export class Registry {
    private entries;
    getEntry(key: string): { count: number };
    lookup(key: string): { count: number };
    current(): { count: number };
    entry(key: string): { count: number };
  }
  export class Client { request(url: string): Observable<string[]>; }
  export class Repository<T> { findOne(id: number): Promise<T>; }
  export const fb: FormBuilder;
  export const store: Store<{ todos: string[] }>;
  export const registry: Registry;
  export const client: Client;
  export const todos: Repository<{ done: boolean }>;
  export function createRegistry(): Registry;
}`;

    it('are new when nothing on the receiver could be them', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          receiverLibrary,
          `import { fb } from 'lib';
export function edit() {
  const form = fb.group({ name: '' });
  form.reset();
}`,
        ),
        'edit',
      )[0];

      // Nothing public on a FormBuilder is a FormGroup, so this reads like
      // `group({ name: '' })`, whose inputs are primitive.
      expect(penalties(command)).toEqual(none);
      expect(command.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation', location: expect.anything() }),
      ]);
      expect(command.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 3 } },
      });
    });

    it('ignore arguments whose types cannot hold the result, such as validators or lookup keys', () => {
      const formsLibrary = `declare module '@angular/forms' {
  export class Validators {
    static required(control: unknown): Record<string, unknown> | null;
  }
  export class FormControl<T> { value: T; }
  export class FormGroup<T> {
    controls: T;
    patchValue(value: Record<string, unknown>): void;
  }
  export class FormBuilder {
    group<T extends Record<string, unknown>>(controls: T): FormGroup<{
      [K in keyof T]: FormControl<string | null>;
    }>;
  }
  export const fb: FormBuilder;
}`;
      const result = analyzeWithLibraries(
        formsLibrary,
        `import { fb, FormControl, Validators } from '@angular/forms';
const sharedControl = new FormControl('');
const byProgram = new WeakMap<{ id: string }, Map<string, number>>();
export function edit() {
  const form = fb.group({ title: ['', Validators.required] });
  form.patchValue({ title: 'next' });
}
export function reuseControl() {
  const form = fb.group({ title: sharedControl });
  form.patchValue({ title: 'next' });
}
export function cache(program: { id: string }) {
  const map = byProgram.get(program);
  map?.set('a', 1);
}`,
      );
      const edit = commandsOf(result, 'edit')[0];
      const reuse = commandsOf(result, 'reuseControl')[0];
      const cache = commandsOf(result, 'cache')[0];

      // `Validators.required` is a validator function, not a FormGroup, so it does
      // not make the created form global.
      expect(penalties(edit)).toEqual(none);
      expect(edit.resourceProvenance?.origins).toEqual([
        expect.objectContaining({
          kind: 'allocation',
          location: expect.objectContaining({
            start: expect.objectContaining({ line: 5 }),
          }),
        }),
      ]);
      // A shared FormControl passed into `group` still matches the FormGroup's type.
      expect(penalties(reuse)).toEqual(none);
      expect(reuse.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 2 } },
      });
      // `program` is only the WeakMap key, not the Map returned by `get`.
      expect(penalties(cache)).toEqual(none);
      expect(cache.resourceProvenance?.origins).toEqual([
        expect.objectContaining({
          kind: 'allocation',
          location: expect.objectContaining({
            start: expect.objectContaining({ line: 3 }),
          }),
        }),
      ]);
    });

    it('come from a receiver whose type holds them', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          receiverLibrary,
          `import { store } from 'lib';
export function add() {
  store.peek('todos').push('x');
}`,
        ),
        'add',
      )[0];

      // `Store<{ todos: string[] }>` holds a `string[]` through its type argument.
      expect(penalties(command)).toEqual(global);
    });

    it('come from the receiver when the method reads or takes no arguments', () => {
      const result = analyzeWithLibraries(
        receiverLibrary,
        `import { registry } from 'lib';
export function viaGet() {
  registry.getEntry('a').count++;
}
export function viaLookup() {
  registry.lookup('a').count++;
}
export function withoutArguments() {
  registry.current().count++;
}
export function viaOtherName() {
  registry.entry('a').count++;
}`,
      );

      // The types show no `{ count: number }` on a Registry, because declaration files
      // list private fields without types. The method's name decides instead.
      expect(penalties(commandsOf(result, 'viaGet')[0])).toEqual(global);
      expect(penalties(commandsOf(result, 'viaLookup')[0])).toEqual(global);
      expect(penalties(commandsOf(result, 'withoutArguments')[0])).toEqual(global);
      // Any other name, with arguments, is missed: `entry` looks like a factory.
      expect(penalties(commandsOf(result, 'viaOtherName')[0])).toEqual(none);
    });

    it('are fresh when they are Promises, whatever the call is given', () => {
      const result = analyzeWithLibraries(
        receiverLibrary,
        `import { todos } from 'lib';
export async function complete() {
  const todo = await todos.findOne(1);
  todo.done = true;
}
export function completeLater() {
  todos.findOne(1).then(todo => {
    todo.done = true;
  });
}`,
      );

      // A `Repository<{ done: boolean }>` does hold todos, but a Promise always holds
      // a fresh resource, and the todo it resolves with is a copy loaded for this call.
      expect(penalties(commandsOf(result, 'complete')[0])).toEqual(none);
      expect(penalties(byResource(commandsOf(result, '<anonymous>'), 'todo'))).toEqual(
        none,
      );
    });

    it('are fresh when they are Observables, and so is what they emit', () => {
      const result = analyzeWithLibraries(
        receiverLibrary,
        `import { client, store } from 'lib';
export function load() {
  client.request('/todos').subscribe();
}
export function edit() {
  store.select('todos').subscribe(todos => {
    todos.push('x');
  });
}`,
      );

      // Subscribing commands the fresh Observable, not the client.
      expect(penalties(commandsOf(result, 'load')[0])).toEqual(none);
      // `select` is a reading verb, and the store does hold todos, but an Observable
      // always holds a fresh resource, so the todos it emits are fresh too. Code
      // almost never mutates what an Observable emits.
      expect(penalties(byCall(commandsOf(result, '<anonymous>'), 'todos.push'))).toEqual(
        none,
      );
    });

    it('follow `libraryResults` entries instead of the guess', () => {
      const libraryResults: AnalysisOptions['libraryResults'] = [
        { methods: ['Registry.entry'], returns: 'receiver' },
        { methods: ['FormBuilder.group'], packages: ['lib'], returns: 'global' },
        { functions: ['createRegistry'], returns: 'fresh' },
      ];
      const result = analyzeWithLibraries(
        receiverLibrary,
        `import { createRegistry, fb, registry } from 'lib';
export function viaOtherName() {
  registry.entry('a').count++;
}
export function edit() {
  fb.group({ name: '' }).reset();
}
export function count() {
  createRegistry().current().count++;
}`,
        'ts',
        { libraryResults },
      );

      // Each guess above, reversed.
      expect(penalties(commandsOf(result, 'viaOtherName')[0])).toEqual(global);
      expect(penalties(commandsOf(result, 'edit')[0])).toEqual(global);
      // A call with no inputs is unknown unless an entry says otherwise.
      expect(penalties(commandsOf(result, 'count')[0])).toEqual(none);
      expect(commandsOf(result, 'count')[0].resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
    });

    it('follow a `libraryResults` entry that names only packages for every call into them', () => {
      const source = `import { registry } from 'lib';
export function viaOtherName() {
  registry.entry('a').count++;
}`;
      const guessed = analyzeWithLibraries(receiverLibrary, source);
      const configured = analyzeWithLibraries(receiverLibrary, source, 'ts', {
        libraryResults: [{ packages: ['lib'], returns: 'receiver' }],
      });

      // Every method in `lib` now returns what its object holds, `entry` included.
      expect(penalties(commandsOf(guessed, 'viaOtherName')[0])).toEqual(none);
      expect(penalties(commandsOf(configured, 'viaOtherName')[0])).toEqual(global);
    });

    it('are fresh from `document.createElement`, by a built-in entry that projects can override', () => {
      const source = `export function render() {
  const item = document.createElement('li');
  item.textContent = 'x';
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  icon.setAttribute('width', '16');
  document.body.append(item, icon);
}`;
      const built = commandsOf(analyzeWithLibraries('', source), 'render');
      const overridden = commandsOf(
        analyzeWithLibraries('', source, 'ts', {
          libraryResults: [{ methods: ['Document.createElement'], returns: 'global' }],
        }),
        'render',
      );

      // A new element belongs to nothing until it is inserted, and inserting it
      // commands the document, which is global.
      expect(penalties(byResource(built, 'item'))).toEqual(none);
      expect(penalties(byResource(built, 'icon'))).toEqual(none);
      expect(penalties(byCall(built, 'document.body.append'))).toEqual(global);
      // The project's entries come before the built-in ones.
      expect(penalties(byResource(overridden, 'item'))).toEqual(global);
      expect(penalties(byResource(overridden, 'icon'))).toEqual(none);
    });

    it('do not treat a module namespace as an input', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          react,
          `import * as React from 'react';
export function Cart() {
  const [cart] = React.useState({ items: [] as number[] });
  cart.items.push(1);
}`,
        ),
        'Cart',
      )[0];

      // The same as `useState(...)` imported by name.
      expect(penalties(command)).toEqual(none);
      expect(command.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
    });

    it('from a library constructor are fresh, whatever is passed to it', () => {
      const command = commandsOf(
        analyzeWithLibraries(
          builderLibrary,
          `import { Builder } from 'lib';
const shared = { x: 0 };
export function wrap() {
  new Builder(shared).add(1);
}`,
        ),
        'wrap',
      )[0];

      // Unlike a project class, a library class's body cannot be seen, so this does not
      // charge `shared`. A library class that mutates what it is given is missed.
      expect(command.resourceProvenance?.origins).toEqual([
        expect.objectContaining({ kind: 'allocation' }),
      ]);
      expect(command.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 4 } },
      });
    });

    it('charge mutations of a copy to the original, which is strict on purpose', () => {
      const command = commandsOf(
        analyzeFile(`const shared = { x: 0 };
function run() {
  const copy = structuredClone(shared);
  copy.x = 1;
}`),
        'run',
      )[0];

      // Knowing that structuredClone returns a fresh value needs a list entry.
      expect(command.resourceProvenance?.origins[0]).toMatchObject({
        location: { start: { line: 1 } },
      });
    });
  });

  describe('methods', () => {
    it('bind `this` to the constructor arguments of the receiver', () => {
      const result = analyzeFile(`let shared: number[] = [];
class Cart {
  constructor(private items: number[]) {}
  add() {
    this.items.push(1);
  }
}
class Box {
  private items: number[];
  constructor(items: number[]) {
    this.items = items;
  }
  add() {
    this.items.push(2);
  }
}
function direct() {
  new Cart(shared).add();
}
function viaConst() {
  const cart = new Cart(shared);
  cart.add();
}
function assignedField() {
  new Box(shared).add();
}`);

      for (const name of ['direct', 'viaConst', 'assignedField']) {
        const command = commandsOf(result, name).find(item =>
          item.call?.endsWith('push'),
        );
        expect(command).toMatchObject({ resource: 'shared' });
        expect(command && penalties(command)).toEqual(none);
      }
      // Inside the class, the constructor parameter is supplied by `new Cart(...)`.
      const own = commandsOf(result, 'add')[0];
      expect(penalties(own)).toEqual(none);
    });
  });

  it('lets the unknown penalty be configured', () => {
    const command = analyzeFile(
      `export function run(list: number[]) {
  list.push(1);
}`,
      'source.ts',
      { scoring: { unknownPenalty: 7 } },
    ).commands[0];

    expect(penalties(command)).toEqual({ global: 0, unknown: 7 });
  });
});
