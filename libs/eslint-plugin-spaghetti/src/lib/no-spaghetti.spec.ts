import * as path from 'node:path';
import { RuleTester } from 'eslint';
import { rules } from './rules';

const fixtureDir = path.resolve(__dirname, 'fixtures/typed-project');
const typedProject = path.join(fixtureDir, 'tsconfig.json');
const typedScratch = path.join(fixtureDir, 'lint.ts');
const typedTsx = path.join(fixtureDir, 'lint-jsx.tsx');
const typedCaller = path.join(fixtureDir, 'caller.ts');
const nestedCaller = path.join(fixtureDir, 'root-caller.ts');
const resourceCaller = path.join(fixtureDir, 'resource-caller.ts');
const nestedResourceCaller = path.join(fixtureDir, 'other/resource-caller.ts');
const ruleTester = new RuleTester({
  parser: require.resolve('@typescript-eslint/parser'),
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    project: typedProject,
    tsconfigRootDir: fixtureDir,
  },
} as never);

const zeroWeights = {
  declarationLineDistanceWeight: 0,
  scopeWeight: 0,
  fileWeight: 0,
  folderWeight: 0,
};

ruleTester.run('no-spaghetti command policy', rules['no-spaghetti'], {
  valid: [
    {
      filename: typedScratch,
      code: 'function local(value: number) { value++; }',
    },
    {
      filename: typedScratch,
      code: `declare function bootstrapApplication(component: unknown): Promise<void>;
class Root {}
bootstrapApplication(Root).catch(() => {});`,
      options: [{ ...zeroWeights }],
    },
    {
      // `createStore()` takes no inputs, so its result would be unknown.
      filename: typedScratch,
      code: `declare function createStore(): { count: number };
function count() { createStore().count++; }`,
      options: [
        {
          ...zeroWeights,
          libraryResults: [{ functions: ['createStore'], returns: 'fresh' }],
        },
      ],
    },
    {
      filename: typedScratch,
      code: `type BookSortOrder = 'asc' | 'desc';
type BookSortProp = 'name' | 'earnings';
interface BookModel { name: string; earnings: string; }
function sortBooks(order: BookSortOrder, prop: BookSortProp, books: BookModel[]) {
  const direction = order === 'asc' ? 1 : -1;
  if (prop === 'name') {
    return [...books].sort((a, b) => direction * a.name.localeCompare(b.name));
  }
  return [...books].sort((a, b) =>
    direction * (parseFloat(a.earnings) - parseFloat(b.earnings))
  );
}`,
    },
    {
      // Default declarationLineDistanceWeight is 0.4: 15 lines * 0.4 = 6 (at maxScore).
      filename: typedScratch,
      code: `function atDefaultLimit(value: number) {














  value++;
}`,
    },
    {
      // Default scopeWeight is 2 and declarationLineDistanceWeight is 0.4:
      // 1 scope crossing (2) + 10 lines (4) = 6 (at maxScore).
      filename: typedScratch,
      code: `function atDefaultScopeLimit(flag: boolean) {
  let count = 0;
  if (flag) {
    // 1
    // 2
    // 3
    // 4
    // 5
    // 6
    // 7
    // 8
    count++;
  }
  return count;
}`,
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [{ ...zeroWeights, globalPenalty: 2, maxScore: 2 }],
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [{ apis: [{ name: 'External.call', calls: ['external'], penalty: 0 }] }],
    },
    {
      filename: typedScratch,
      code: 'declare function start(): void; function run() { start(); }',
      options: [
        {
          apis: [
            {
              name: 'App.start',
              functions: ['start'],
              resource: 'callee',
              penalty: 0,
            },
          ],
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare function external(): void;
function leaf() { external(); }
function wrapper() { leaf(); }`,
      options: [
        {
          ...zeroWeights,
          maxScore: 0,
          apis: [{ name: 'External.call', calls: ['external'], penalty: 0 }],
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [
        {
          ...zeroWeights,
          globalPenalty: 100,
          maxScore: 5,
          apis: [{ name: 'External.call', calls: ['external'], penalty: 5 }],
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'const cache = makeCache(); function flush() { cache.flush(); }',
      options: [
        {
          apis: [
            {
              name: 'Cache.flush',
              methods: ['flush'],
              receiverNames: ['cache'],
              resource: 'receiver',
              penalty: 0,
            },
          ],
        },
      ],
    },
    {
      filename: typedTsx,
      code: `declare namespace JSX { interface IntrinsicElements { button: unknown } }
declare function onEvent(event: unknown): void;
const view = <button onClick={event => {
  event.preventDefault();
  onEvent(event);
}} />;`,
    },
    {
      filename: typedTsx,
      code: `declare namespace JSX { interface IntrinsicElements { button: unknown } }
declare function onEvent(event: unknown): void;
const handler = (event: { preventDefault(): void }) => {
  event.preventDefault();
  onEvent(event);
};
const view = <button onClick={handler} />;`,
    },
    {
      filename: typedTsx,
      code: `declare namespace JSX { interface IntrinsicElements { button: unknown } }
declare function onEvent(): void;
const view = <button onClick={() => onEvent()} />;`,
    },
    {
      filename: typedScratch,
      code: `declare module '@angular/core' {
  export function enableProdMode(): void;
}
declare module '@angular/platform-browser' {
  export function bootstrapApplication(component: unknown): Promise<void>;
}
declare module 'react-dom/client' {
  export function createRoot(element: unknown): { render(value: unknown): void };
}
declare module 'vue' {
  export function createApp(component: unknown): { mount(target: string): void };
}
declare module 'svelte' {
  export function mount(component: unknown): void;
}
declare module 'solid-js/web' {
  export function render(view: unknown, target: unknown): void;
}
declare module 'preact' {
  export function hydrate(view: unknown, target: unknown): void;
}
import { enableProdMode } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { createRoot as createReactRoot } from 'react-dom/client';
import { createApp as createVueApp } from 'vue';
import { mount as mountSvelte } from 'svelte';
import { render as renderSolid } from 'solid-js/web';
import { hydrate as hydratePreact } from 'preact';
enableProdMode();
bootstrapApplication({}).catch(() => {});
const reactRoot = createReactRoot({});
reactRoot.render({});
const vueApp = createVueApp({});
vueApp.mount('#app');
mountSvelte({});
renderSolid({}, {});
hydratePreact({}, {});`,
    },
  ],
  invalid: [
    {
      filename: typedScratch,
      code: `function doThing() {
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
}`,
      options: [{ maxScore: 10 }],
      errors: [
        { messageId: 'spaghetti', line: 2 },
        { messageId: 'spaghetti', line: 14 },
      ],
    },
    {
      filename: typedScratch,
      code: `declare module '@angular/core' {
  export function enableProdMode(): void;
}
import { enableProdMode } from '@angular/core';
enableProdMode();`,
      options: [
        {
          ...zeroWeights,
          maxScore: 0,
          apis: [{ name: 'Angular.enableProdMode', penalty: 5 }],
        },
      ],
      errors: [
        {
          messageId: 'spaghetti',
          line: 5,
          data: {
            kind: 'Discarded call',
            score: '5',
            maxScore: '0',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare function external(): void; function leaf() { external(); }
function wrapper() { leaf(); }`,
      options: [
        {
          scopeWeight: 0,
          fileWeight: 0,
          folderWeight: 0,
          maxScore: 5,
          apis: [{ name: 'External.call', calls: ['external'], penalty: 5 }],
        },
      ],
      errors: [
        {
          messageId: 'spaghetti',
          line: 2,
          data: {
            kind: 'Discarded call',
            score: '5.40',
            maxScore: '5',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare function render(): void;
render();`,
      options: [{ ...zeroWeights }],
      errors: [
        {
          messageId: 'spaghetti',
          line: 2,
          data: {
            kind: 'Discarded call',
            score: '100',
            maxScore: '6',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare function enableProdMode(): void;
declare function bootstrapApplication(): Promise<void>;
if (true) enableProdMode();
bootstrapApplication().catch(() => {});`,
      options: [{ ...zeroWeights }],
      errors: [
        {
          messageId: 'spaghetti',
          line: 3,
          data: {
            kind: 'Discarded call',
            score: '100',
            maxScore: '6',
            reason: ': global resource.',
          },
        },
        // Line 4 is fine: `.catch()` commands the fresh Promise that
        // `bootstrapApplication()` returns.
      ],
    },
    {
      filename: typedScratch,
      code: `declare function getState(): { value: number };
function update() {
  getState().value++;
}`,
      options: [{ ...zeroWeights }],
      errors: [
        {
          // Mutating what an input-less accessor returns targets an unknown resource.
          messageId: 'spaghetti',
          line: 3,
          data: {
            kind: 'Increment',
            score: '100',
            maxScore: '6',
            reason: ': unknown origin.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `function component(onEvent: () => void) {
  return () => { onEvent(); };
}`,
      options: [{ ...zeroWeights }],
      errors: [
        {
          // Nothing in the program calls \`component\`, so \`onEvent\` is unknown.
          messageId: 'spaghetti',
          line: 2,
          data: {
            kind: 'Discarded call',
            score: '100',
            maxScore: '6',
            reason: ': unknown origin.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'function update() { globalThis.value = 1; }',
      options: [{ ...zeroWeights }],
      errors: [
        {
          messageId: 'spaghetti',
          data: {
            kind: 'Property assignment',
            score: '100',
            maxScore: '6',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare module 'external-package' { const api: { write(): void }; export default api; }
import api from 'external-package';
function update() { api.write(); }`,
      options: [{ ...zeroWeights }],
      errors: [{ messageId: 'spaghetti', line: 3 }],
    },
    {
      // Without the entry, `entry` looks like it builds a new object.
      filename: typedScratch,
      code: `declare class Registry { private entries; entry(key: string): { count: number }; }
declare const registry: Registry;
function bump() { registry.entry('a').count++; }`,
      options: [
        {
          ...zeroWeights,
          libraryResults: [{ methods: ['Registry.entry'], returns: 'receiver' }],
        },
      ],
      errors: [{ messageId: 'spaghetti', line: 3 }],
    },
    {
      filename: typedScratch,
      code: `let shared = 0;
function update() {
  shared++;
}`,
      options: [{ maxScore: 0 }],
      errors: [{ messageId: 'spaghetti', line: 3, column: 3 }],
    },
    {
      // Default declarationLineDistanceWeight is 0.4: 16 lines * 0.4 = 6.40 (over maxScore 6).
      filename: typedScratch,
      code: `function beyondDefaultLimit(value: number) {















  value++;
}`,
      errors: [
        {
          messageId: 'spaghetti',
          line: 17,
          data: {
            kind: 'Increment',
            score: '6.40',
            maxScore: '6',
            reason: '.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `function spaced(value: number) {
  // distance
  value++;
}`,
      options: [
        {
          ...zeroWeights,
          declarationLineDistanceWeight: 2,
          maxScore: 3,
        },
      ],
      errors: [{ messageId: 'spaghetti', line: 3, column: 3 }],
    },
    {
      filename: typedScratch,
      code: `class Counter {
  state = { value: 0 };
  update() {
    this.state.value++;
  }
}`,
      options: [{ maxScore: 0 }],
      errors: [
        {
          messageId: 'spaghetti',
          line: 4,
          data: { kind: 'Increment', score: '0.80', maxScore: '0', reason: '.' },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `let shared = 0;
function outer() {
  function inner() {
    shared++;
  }
}`,
      options: [
        {
          ...zeroWeights,
          scopeWeight: 2,
          maxScore: 3,
        },
      ],
      errors: [{ messageId: 'spaghetti', line: 4, column: 5 }],
    },
    {
      filename: typedScratch,
      code: `function leaf(value: { current: number }) { value.current = 1; }

function caller(value: { current: number }) { leaf(value); }`,
      options: [{ ...zeroWeights, declarationLineDistanceWeight: 2, maxScore: 3 }],
      errors: [{ messageId: 'spaghetti', line: 3 }],
    },
    {
      filename: typedScratch,
      code: `function leaf(value: { current: number }) { value.current = 1; return value.current; }
function caller(value: { current: number }) { return leaf(value); }`,
      // The rule stops adding once the limit is passed, and the unknown penalty is
      // added last. A limit of 100 makes the full score visible.
      options: [{ ...zeroWeights, declarationLineDistanceWeight: 1, maxScore: 100 }],
      errors: [
        {
          // Nothing in the program calls \`caller\`, so the value it passes is unknown.
          messageId: 'spaghetti',
          line: 2,
          data: {
            kind: 'Property assignment',
            score: '101',
            maxScore: '100',
            reason: ': unknown origin.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [{ ...zeroWeights }],
      errors: [
        {
          messageId: 'spaghetti',
          data: {
            kind: 'Discarded call',
            score: '100',
            maxScore: '6',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: `declare class ExternalService { mutate(): void; }
class Component {
  constructor(private service: ExternalService) {}
  run() { this.service.mutate(); }
}`,
      options: [{ ...zeroWeights }],
      errors: [
        {
          messageId: 'spaghetti',
          data: {
            kind: 'Discarded call',
            score: '100',
            maxScore: '6',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [{ ...zeroWeights, globalPenalty: 2, maxScore: 1 }],
      errors: [
        {
          messageId: 'spaghetti',
          data: {
            kind: 'Discarded call',
            score: '2',
            maxScore: '1',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'declare function external(): void; function run() { external(); }',
      options: [
        {
          ...zeroWeights,
          globalPenalty: 100,
          maxScore: 4,
          apis: [{ name: 'External.call', calls: ['external'], penalty: 5 }],
        },
      ],
      errors: [
        {
          messageId: 'spaghetti',
          data: {
            kind: 'Discarded call',
            score: '5',
            maxScore: '4',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedScratch,
      code: 'const cache = makeCache(); function flush() { return cache.flush(); }',
      options: [
        {
          // High enough that the reported score includes the unknown penalty.
          maxScore: 100,
          apis: [
            {
              name: 'Cache.flush',
              methods: ['flush'],
              receiverNames: ['cache'],
              resource: 'receiver',
            },
          ],
        },
      ],
      errors: [
        {
          // \`makeCache()\` has no inputs, so the cache it returns has no known source.
          messageId: 'spaghetti',
          data: {
            kind: 'API command',
            score: '102',
            maxScore: '100',
            reason: ': unknown origin.',
          },
        },
      ],
    },
    {
      // Default scopeWeight is 2 and declarationLineDistanceWeight is 0.4:
      // 1 scope crossing (2) + 11 lines (4.40) = 6.40 (over maxScore 6).
      filename: typedScratch,
      code: `function overDefaultScopeLimit(flag: boolean) {
  let count = 0;
  if (flag) {
    // 1
    // 2
    // 3
    // 4
    // 5
    // 6
    // 7
    // 8
    // 9
    count++;
  }
  return count;
}`,
      errors: [
        {
          messageId: 'spaghetti',
          line: 13,
          data: { kind: 'Increment', score: '6.40', maxScore: '6', reason: '.' },
        },
      ],
    },
    {
      filename: typedTsx,
      code: `declare namespace JSX { interface IntrinsicElements { button: unknown } }
declare function first(): void;
const view = <button onClick={event => {
  event.preventDefault();
  first();
}} />;`,
      options: [{ maxScore: 0 }],
      errors: [
        {
          messageId: 'spaghetti',
          line: 5,
          data: {
            kind: 'Discarded call',
            score: '1.20',
            maxScore: '0',
            reason: ': global resource.',
          },
        },
      ],
    },
    {
      filename: typedTsx,
      code: `declare namespace JSX { interface IntrinsicElements { button: unknown } }
declare function first(): void;
declare function second(): void;
const view = <button onClick={event => {
  first();
  event.preventDefault();
  second();
}} />;`,
      options: [
        {
          maxScore: 0,
          apis: [{ name: 'First.call', calls: ['first'], penalty: 0 }],
        },
      ],
      errors: [
        {
          messageId: 'spaghetti',
          line: 7,
          data: {
            kind: 'Discarded call',
            score: '1.60',
            maxScore: '0',
            reason: ': global resource.',
          },
        },
      ],
    },
  ],
});

ruleTester.run('no-spaghetti project distance', rules['no-spaghetti'], {
  valid: [
    {
      filename: typedCaller,
      code: `import { mutate } from './effect';
export function run(): void { mutate(); }`,
      options: [{ ...zeroWeights, maxScore: 0 }],
    },
  ],
  invalid: [
    {
      filename: resourceCaller,
      code: `import { state } from './state';

export function mutateResource(): void {
  state.value++;
}`,
      errors: [
        {
          messageId: 'spaghetti',
          line: 4,
          data: { kind: 'Increment', score: '32', maxScore: '6', reason: '.' },
        },
      ],
    },
    {
      filename: nestedResourceCaller,
      code: `import { nestedState } from '../feature/state';

export function mutateNestedResource(): void {
  nestedState.value++;
}`,
      // Above the same-folder score of 32, so the reported score includes the
      // folder crossing.
      options: [{ maxScore: 60 }],
      errors: [
        {
          messageId: 'spaghetti',
          line: 4,
          data: { kind: 'Increment', score: '62', maxScore: '60', reason: '.' },
        },
      ],
    },
    {
      filename: typedCaller,
      code: `import { mutate } from './effect';
export function run(): void {
  mutate();
}`,
      options: [
        {
          declarationLineDistanceWeight: 0,
          scopeWeight: 0,
          folderWeight: 0,
          maxScore: 29,
        },
      ],
      errors: [
        {
          messageId: 'spaghetti',
          line: 3,
          column: 3,
          data: {
            kind: 'Discarded call',
            score: '30',
            maxScore: '29',
            reason: '.',
          },
        },
      ],
    },
    {
      filename: typedCaller,
      code: `import { mutate } from './effect';
export function run(): void {
  mutate();
}`,
      options: [
        {
          declarationLineDistanceWeight: 0,
          scopeWeight: 0,
          folderWeight: 0,
          maxScore: 29,
          apis: [{ name: 'Unrelated.call', calls: ['unrelated'], penalty: 0 }],
        },
      ],
      errors: [{ messageId: 'spaghetti', line: 3, column: 3 }],
    },
    {
      filename: nestedCaller,
      code: `import { mutateNested } from './feature/effect';
export function runNested(): void {
  mutateNested();
}`,
      options: [
        {
          declarationLineDistanceWeight: 0,
          scopeWeight: 0,
          fileWeight: 0,
          maxScore: 9,
        },
      ],
      errors: [{ messageId: 'spaghetti', line: 3, column: 3 }],
    },
  ],
});
