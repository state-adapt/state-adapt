## Architecture

Build three packages/tools.

### `@state-adapt/spaghetti-core`

Shared TypeScript utilities. This is the only place that understands ASTs, commands, call chains, distance, and scoring.

It exposes something like:

```ts
analyzeProject(...)
analyzeFile(...)
analyzeFunction(...)
```

and returns:

```ts
interface FunctionAnalysis {
  functionId: string;
  commands: Command[];
  score: number;
}

interface Command {
  kind: string;
  location: SourceLocation;

  // Where the actual command originates
  originFunction: string;

  // Every function call between the analyzed function
  // and the original command.
  callPath: CommandHop[];

  // Distance accumulated through that path.
  distance: Distance;

  score: number;
}
```

A caller inherits the actual downstream commands. Commands are never collapsed into a generic “effect count.”

### `@state-adapt/eslint-plugin-spaghetti`

Thin ESLint rules that call `@state-adapt/spaghetti-core`.

Examples:

```text
max-spaghetti-score
max-command-distance
max-commands
no-remote-mutation
```

The ESLint package should not independently implement AST analysis.

### `@state-adapt/spaghetti-analyzer`

CLI/reporting tool that also calls `@state-adapt/spaghetti-core`.

Outputs:

```text
function scores
file scores
directory scores
whole-project score
command chains
distance metrics
JSON for visualizations
```

Later, charts/UI consume that JSON.

---

# Version 1 — Useful local analysis

Release all three packages.

The analysis package detects commands directly inside each function:

```ts
foo(); // discarded call
x = value;
x++;
obj.x = value;
delete obj.x;
```

It also tracks where referenced variables were declared and measures:

```text
line distance
scope distance
function size
```

It distinguishes nearby local mutation from mutation of values declared farther away.

No cross-function propagation yet.

The ESLint plugin provides rules based on these direct commands.

The reporting CLI produces project-wide scores by aggregating those same direct analyses.

So V1 is already a complete usable product.

---

# Version 2 — Call-chain analysis

Keep the same three packages and public architecture.

Enhance `@state-adapt/spaghetti-core` so calls to project functions are resolved.

```ts
function a() {
  window.foo = 1;
  window.bar = 2;
}

function b() {
  a();
}
```

`b` receives both commands from `a`.

Each inherited command gets a hop:

```ts
{
  caller: "b",
  callee: "a",
  callLocation: ...,
  definitionLocation: ...,
  distance: ...
}
```

For:

```text
d → c → b → a → command
```

the analysis for `d` contains the original command plus all three hops and accumulated distance.

Handle recursive call graphs without infinite expansion.

Both ESLint and reporting automatically become stronger because they already consume this analysis.

---

# Version 3 — Known mutation APIs

Enhance the shared analysis package with pluggable command recognizers for cases syntax alone cannot identify.

Examples:

```ts
array.push(x)
map.set(k, v)
signal.set(v)
subject.next(v)
store.update(...)
dispatch(...)
```

Organize recognizers separately:

```text
javascript
dom
state-adapt
react
angular
rxjs
```

Each recognizer only answers:

```ts
Does this AST operation represent a command?
If so, what resource does it command?
```

Everything afterward—distance, propagation, scoring—is shared.

Users can also configure custom APIs.

---

# Version 4 — Better scoring and visualizations

Do not change command analysis architecture.

Add configurable scoring:

```text
base score by command kind
+ declaration distance
+ function-call distance
+ scope crossings
+ file crossings
+ same-function spaghetti distance
```

Each inherited command accumulates additional distance/score at every call layer.

Example:

```text
global mutation        100
b → a distance           5
c → b distance           8
d → c distance           4
---------------------------
command score from d    117
```

The reporting package adds visualizations for:

```text
spaghetti hotspots
highest-scoring functions
highest-scoring files
longest command chains
largest command distances
score trends over time
```

---

## One invariant across every version

```text
Function
  ↓
flat array of every command it ultimately causes
  ↓
each command retains its original location
  + complete call path
  + accumulated distance
  + score
```

That shared representation is the foundation. ESLint rules and codebase reporting are just two different consumers of it.

Alright, now here is a description of what I would like to build. Feel free to use subagents if useful. Notice that instead of calling it imperative analysis, I'm calling it a spaghetti. Because imperative doesn't distinguish between distance, but a lot of what I want to analyze is stuff that's messing with stuff from far away, as you'll see in this description. So that's why I'm calling it spaghetti. Now the one thing this does not describe is event handlers in JSX and Angular templates. There may need to be separate packages for both of those situations. But basically, the rule should be in those situations that the event handler function should be inline and basically One imperative statement is allowed because it's simply unavoidable in current frameworks. Anyway, here it is. There may not be enough detail here to implement it all the way. Feel free to ask any clarifying question. But I'm interested in what you can do with this.

It's important to have tests for the ESLint plugin that include a variety of examples.

I have checked out a branch called Spaghetti and feel free to commit once you have completed each version, following the conventional commits pattern we've been following in this repo.

Actually, it would be good for you to take on sort of a project manager role and spin up a different developer sub-agent to work on each version.

Keep in mind that the various weights and scores should be configurable.

Okay, actually I pasted the description of what needs to be built inside this file. libs/spaghetti-core/spec.md
And I have committed the work done up to now.

---

## Stable V1 decisions

- Package names, Nx projects, and library directories align: `libs/spaghetti-core` publishes `@state-adapt/spaghetti-core`, `libs/eslint-plugin-spaghetti` publishes `@state-adapt/eslint-plugin-spaghetti`, and `libs/spaghetti-analyzer` publishes `@state-adapt/spaghetti-analyzer`.
- The shared package owns `analyzeFunction`, `analyzeFile`, and `analyzeProject`, plus the public command, distance, declaration, function, file, and project result types.
- Scoring begins with configurable base scores per command kind and configurable line-distance, scope-distance, and function-size weights. Consumer thresholds remain independently configurable.
- ESLint rules and the reporting CLI consume shared analysis results. They do not walk or interpret ASTs themselves; the report exposes both readable text and complete JSON.

---

## Stable V2 decisions

- A call that resolves to a project function contributes that function's actual downstream commands instead of a generic discarded-call command. Calls that cannot be resolved remain direct discarded-call commands.
- Each inherited command keeps its original command location and origin function. Its ordered call path runs from the analyzed caller toward the origin, and each hop records caller, callee, call and definition locations, and line, scope, function-call, and file distance.
- Project analysis resolves lexical same-file calls and named, aliased, default, and namespace calls through relative TypeScript/JavaScript imports. Single-file analysis applies the same propagation to functions available in that file.
- Recursive expansion is bounded by the functions already visited on the current path. Distinct acyclic call paths remain distinct because they represent distinct ways a caller can cause a command.
- Call-chain distance is accumulated onto the command. Function-call and file scoring weights are available with zero defaults, while the broader scoring model remains reserved for V4.
- Call-graph propagation exports effects rather than every implementation command. Mutations of callee-owned allocations remain private until the allocation is stored somewhere externally reachable; mutations after that storage point cross the boundary. Returning a fully constructed value alone does not expose its earlier mutations. Parameter-derived effects also cross and are rebound to caller argument provenance before further propagation; shared, captured, class, module, global, and unresolved effects remain exportable.

---

## Stable V3 decisions

- Known APIs produce a single `api-command` carrying stable API and recognizer names; resolved project functions still expand to their downstream commands instead.
- Recognizers only identify the API and resource expression. Shared analysis owns declarations, remoteness, distance, propagation, recursion handling, and score.
- The JavaScript and DOM recognizer families are enabled by default and can be selected individually. Programmatic recognizers run first, followed by JSON-friendly custom patterns and built-ins.
- Custom patterns support method or function calls, optional receiver/import constraints, and receiver- or argument-based resources. The same shape is accepted by ESLint and report CLI configuration.
- V3 adds one configurable `api-command` base score; richer per-API scoring remains V4 work.

---

## Stable V4 decisions

- A command exposes an additive score breakdown containing its base, declaration-line, call, scope-crossing, file-crossing, folder-crossing, same-function, and function-size contributions. API names can override the base for individual known APIs; all bases and weights are JSON-configurable.
- Same-function spaghetti distance is the non-negative line offset from a function's declaration/start line to the command or project-function call site inside it. A direct command contributes its origin offset, and every inherited layer contributes the caller's call-site offset. This stays distinct from command-to-resource declaration distance.
- Inheritance creates a new command and prepends both the hop and that hop's score contributions. Origin commands and their breakdowns are not mutated, and the contribution list provides caller-first evidence for the total.
- Report JSON includes deterministic, top-limited datasets for command hotspots, functions, files, call-chain lengths, and aggregate command distances. Text output renders the same data with dependency-free tables/bars.
- Score trends consume an optional JSON-friendly array of `{ label, score, timestamp? }` historical snapshots and append the current analysis with per-point deltas. History is caller-owned input; analysis and reporting perform no hidden persistence.

---

## Recognizer precedence refinement

- General syntax detection takes precedence over API-specific recognition. Bare call statements, including awaited or syntax-wrapped calls, are `discarded-call` commands without consulting recognizers.
- API-specific, custom, and programmatic recognizers are fallbacks only for imperative calls embedded in value-producing contexts that the general statement rule would otherwise miss.
- Built-in fallbacks are limited to JavaScript and DOM mutation APIs with usable return values.

---

## Recognizer return-value audit

- A built-in API recognizer exists only when a mutation returns a value that can realistically participate in an initializer, return, argument, condition, or other value context. Bare calls are already covered by general discarded-call detection.
- JavaScript retains mutating Array methods and the value-returning Map/Set methods `add`, `delete`, and `set`. `clear` is omitted because it returns `void`.
- DOM retains `appendChild`, `insertAdjacentElement`, `removeChild`, `replaceChild`, and `toggleAttribute`, plus `DOMTokenList.replace` and `DOMTokenList.toggle`. Other previously listed DOM mutations return `void`.

---

## Type-aware and project-wide analysis decisions

- Type-aware analysis is required. Analysis uses a reusable TypeScript program and checker, and a concise arrow body whose expression is definitely `void` is a command.
- Cross-file analysis is enabled by default with an explicit opt-out. It resolves the project graph and accumulates call, scope, file, and folder crossings without rebuilding the program per file. Folder distance counts directory edges between caller and callee; file- and folder-crossing weights are independently configurable.
- ESLint reuses and caches the parser's TypeScript program and project graph. Call-path expansion is bounded, and incomplete results are surfaced rather than silently treated as complete.
- JSX attributes named like events (`on` followed by an uppercase letter) receive an allowance for one over-threshold imperative command. Handlers may be concise, multiline, or block-bodied.

---

## Unified ESLint policy decisions

- Aggregate function, file, and project scores remain analyzer concerns. ESLint reports individual command or caller lines.
- The ESLint plugin exposes one primary `no-spaghetti` rule instead of independently enforcing maximum score, command count, command distance, and remote mutation.
- `no-spaghetti` assesses each command using configurable declaration-line, scope, file, and folder weights. `maxScore` is the maximum aggregate command score allowed and defaults to `6`. It does not use aggregate function scores, fixed call penalties, or function-size penalties.
- Generic method calls use their receiver as the resource, and calls to a function value use that value. Whether the resource is global or unknown comes from its origin; see Resource origin decisions.
- Resources originating outside the program receive a numeric penalty of `100` by default, as do resources with unknown origins; explicit API and call allowlists take precedence.
- JSX event handlers receive one allowance for an over-threshold command. Subsequent over-threshold commands are reported normally; allowlisted commands do not consume the allowance.
- API-specific and consumer-configured recognizers only improve command and resource detection; they do not create separate lint policies.

---

## Trace-based scoring defaults

- Command scores model the effort required to trace cause and effect across `spaghetti-core`, `spaghetti-analyzer`, and `eslint-plugin-spaghetti`: base scores default to `0`, declaration-line distance defaults to `0.4`, lexical scope crossings to `2`, file crossings to `30`, directory edges to `15`, and global or unknown resource origins to `100`.
- Resolved calls extend the trace. Same-file calls accumulate call-to-declaration line distance; cross-file calls accumulate file and folder crossings. Calls have no fixed score merely for existing.
- Direct references to resources in other analyzed files use the same file and folder units as resolved calls. Only global resources, which come from outside the analyzed program, receive the global penalty.
- `maxScore` defaults to `6`; equal scores are allowed and higher scores are reported.
- ESLint scoring stops once a command is known to exceed `maxScore`. A discarded call whose resolved boundary already exceeds the limit is retained and scored from that boundary; other calls retain full call-chain analysis.
- JavaScript and DOM are the only built-in API recognizer families. Redux support belongs outside this plugin.

---

## Resource origin decisions

A command is scored by its distance from the resource it controls, and whether it also gets a penalty depends only on where that resource comes from.

- **Where an implementation lives never matters.** A method declared in a `.d.ts` file, in a library or in a project `.d.ts` file does not make a command global. `date.setHours(0)` on a local `Date` and `event.preventDefault()` are scored by distance like any other command.
- **Global** (`globalPenalty`, default `100`): the resource is shared state from outside the analyzed program, such as `document`, `localStorage`, `console`, an ambient `declare` value or a value that a library exports. Its distance from the command cannot be measured, so the penalty stands in for that distance. The program's own module-level state is shared too, but it is scored by distance, because its distance can be measured.
- **Unknown** (`unknownPenalty`, default `100`): the analyzer cannot identify where the resource comes from. This penalty is never added on top of the global penalty, and each unknown origin records a `reason`: `unsupplied-parameter`, `opaque-result`, `trace-limit` or `unresolved`.
- **Parameters** get their origin from the first of these rules that applies:
  1. A JSX event handler's parameters come from the attribute the handler is attached to, whether the handler is inline or referenced by name.
  2. When a call, `new` or `super(...)` in the program invokes the function, its own commands are scored against the parameter, and each caller gets the command rebound to the argument it passed.
  3. A function passed directly to a call receives values derived from that call's other inputs, so `item` in `items.forEach(item => ...)` comes from `items`. A callback passed to `new` receives the object being constructed.
  4. A constructor that nothing constructs is supplied by dependency injection, and its parameter's declared class is the injection token. A library class token is global, a project class token is scored by distance, and an interface cannot be a token, so it is unknown. `inject(Token)` is treated the same way.
  5. Otherwise nothing in the program supplies the parameter, so it is unknown. This includes React props and exported functions that are only called from outside the program.

### Library call results

The analyzer cannot read a library's code, so it cannot know for sure whether a value that a library call hands back is fresh or global. It makes an educated guess from the call's inputs, the method's name and the types. These guesses are tricks rather than guarantees, but most of them hold, and when one is wrong, a `libraryResults` entry corrects it for every call to that method or function. A project needs only a few entries per library, and once those are in place, the rest of the analysis is about the project's own code, which the analyzer can read.

The first of these rules that applies decides where a library call's result comes from:

1. **A matching `libraryResults` entry** says where it comes from. The project's own entries come first, followed by the built-in entry that makes `document.createElement` fresh (see below).
2. **A `Promise` or an `Observable` is always fresh.** Both are containers, and their types cannot tell whether what they hold is fresh or global. A Promise usually resolves with data that was loaded for the call, as with `axios.get(url)` and `repo.findOne(id)`, while an Observable can carry anything from server data to a store's state. Code almost never mutates what comes out of either one, so the analyzer treats both as fresh instead of guessing. As a result, `.subscribe(...)`, `.then(...)` and `.pipe(...)` are local commands, and the values that `subscribe` and `then` callbacks receive are fresh too. Only types named `Promise`, `PromiseLike` and `Observable` count, and their subclasses do not, because NgRx's `Store` extends `Observable` and the `Store` that `inject(Store)` returns is global.
3. **Otherwise the result derives from the call's most distant input.** The inputs are the receiver (the object before the dot), the arguments, including values inside literal arguments, and whatever the callbacks return. This needs no list of library APIs.
   - When every input is ruled out by type — primitives like `useState(0)`, or configuration values like `Validators.required` in `fb.group({ title: ['', Validators.required] })` — the call creates a fresh value.
   - When a call has no inputs at all, as with `useDispatch()`, it can only return something it already held, so its result is unknown.
   - The parameter of a selector with no other input, as in `useSelector(state => ...)`, is unknown, so the selector's result is unknown too.
   - A module namespace is never an input, so `React.useState(0)` is the same as `useState(0)`.
   - Static calls on built-in namespaces such as `Object`, `Promise` and `JSON` act on their arguments, so a discarded `Object.assign(target, value)` commands `target`.

**The receiver is an input only when the result may come from it.** When it is not, the call reads like a standalone function that takes the same arguments. The first of these receiver rules that applies decides:

1. **No arguments.** A method called without arguments, such as `builder.build()` or `App.useApp()`, has nothing else to build its result from, so its result comes from its receiver.
2. **Reading verb.** A method named with a reading verb returns something its receiver holds. The verbs are `get`, `read`, `peek`, `lookup`, `find` and `select`, and a name matches when it is the verb alone or the verb followed by an uppercase letter, a digit, `_` or `$`, as in `map.get(key)`, `program.getSourceFiles()`, `registry.lookup(key)` and `store.selectSignal(selector)`. The verbs catch state that a library keeps in private fields, which declaration files list without types. In the app code of the projects measured below, removing the verbs changes no result. In the fixture and in this repository's tests, `injector.get(Token)`, `canvas.getContext('2d')`, `queryClient.getQueryData(key)`, `registry.lookup(key)` and Testing Library's `screen.getAllByTestId(id)` depend on them, and each one is right.
3. **Loose types.** When the types cannot tell, the result comes from the receiver. That happens when the result or the receiver is `any`, `unknown`, `object`, `{}` or a type parameter, or when the receiver's type arguments include one, as in `Map<string, any>`.
4. **A place to hold it.** When the receiver's type shows a place that could hold the result, the result comes from the receiver. Those places are the receiver itself, its type arguments, the type arguments that its class passes to its base class, its index signatures' values and its public properties, followed through two levels. `store.peek('todos')` on a `Store<{ todos: string[] }>` keeps its receiver, because the store's type argument holds a `string[]`. `document.querySelector(selector)` keeps its receiver too, because it returns an `Element` and `document.body` shows that a document holds elements. A receiver with more than 400 types to inspect is kept without finishing the check.
5. **Otherwise fresh.** `fb.group({ name: '' })` returns a `FormGroup`, and no public property of a `FormBuilder` holds one, so the call reads like `group({ name: '' })`, which creates a fresh form group.

**Non-callback arguments are inputs only when the result may come from them.** Each non-callback argument goes through the same "loose types" and "a place to hold it" check as a receiver (comparing against the result and its type arguments). A class token like `Store` in `inject(Store)` still matches through its `prototype` property, and an `InjectionToken<T>` matches through its type argument. Arguments whose types cannot hold the result are ignored, so Angular's `Validators.required` in `fb.group({ title: ['', Validators.required] })` does not taint the fresh `FormGroup`, and a non-primitive lookup key in `weakMap.get(key)` does not taint the value returned from the map. Callback arguments (such as selectors in `useSelector(state => state.cart)`) are still traced through their return expressions.

**Callbacks always receive what the receiver holds.** `item` in `items.forEach(item => ...)` comes from `items`, and `todo` in `repo.findOne(id).then(todo => ...)` comes from `repo.findOne(id)`, which is fresh because it is a Promise.

**`libraryResults` entries replace the guess.** An entry names methods (`entry`, or `Registry.entry`, where `Registry` is the class, interface or type alias that declares the method or the type of the object it is called on), functions (`createStore`), packages (`jotai`, `@angular/forms`), or a combination. An entry that names only packages covers every call into those packages. `returns` says what the result is:

- `fresh`: a new value the call creates, scored by its distance from the call.
- `receiver`: something the object the method is called on holds, so the result has that object's origin. A function has no such object, so its result is unknown.
- `global`: shared state from outside the program, so commands on it get `globalPenalty`.

```json
{
  "libraryResults": [
    { "methods": ["Registry.entry"], "returns": "receiver" },
    { "functions": ["createStore"], "packages": ["jotai"], "returns": "fresh" },
    { "methods": ["CacheStorage.open"], "returns": "global" }
  ]
}
```

**One entry is built in.** It makes `Document.createElement` and `Document.createElementNS` fresh, because a new element belongs to nothing until it is inserted, while the receiver rules would keep the document as its origin, since `document.body` shows that a document holds elements. The project's own entries come before the built-in one, so an entry for the same method replaces it.

### Other origin decisions

- **Methods treat `this` as a hidden parameter.** When a method reads a constructor parameter through `this`, whether a parameter property or a field assigned from a parameter, and its receiver traces back to `new C(...)`, the command is rebound to that constructor argument.
- **Property paths follow literals.** When a callee mutates `state.inner`, a caller passing `{ inner: shared }` is charged for `shared`.

### Known trade-offs, kept on purpose

- Copies are charged to their source, so mutating `structuredClone(shared)` counts against `shared`.
- Factories that take no inputs, such as `createStore()`, come out unknown, and `{ "functions": ["createStore"], "returns": "fresh" }` makes them fresh.
- Some libraries keep their state in private fields and return it from a method that takes arguments and is not named with a reading verb, such as `registry.entry(key)`. Declaration files list private fields without types, so the method looks like a factory and its result comes out fresh. `{ "methods": ["Registry.entry"], "returns": "receiver" }` corrects it.
- A Promise or an Observable that holds shared state still comes out fresh. `caches.open(name)` resolves with a handle on the browser's shared cache storage, and NgRx's `store.select(selector)` emits the store's state, so mutating what either one holds is not penalized. Code almost never mutates what an Observable emits, and `{ "methods": ["CacheStorage.open"], "returns": "global" }` corrects a handle like the cache.
- The reading verbs go by name, so they can be wrong both ways: a method named `getCopy` that builds a new object comes out global, and a method named `entry` that returns stored state comes out fresh.
- Wrapper handles whose return type hides the resource they wrap, such as `ReactDOM.createRoot(document.getElementById('root')!)` (whose `Root` type exposes no `HTMLElement`), come out fresh because neither the receiver nor the argument's type matches `Root`. `{ "functions": ["createRoot"], "packages": ["react-dom"], "returns": "global" }` marks them global when needed.
- Methods that only frameworks call, such as Angular template handlers, have unknown parameters.

### Library call results by example

"Before" is how each result was classified before these rules existed, when a library call's receiver was always an input and Promises and Observables had no rule of their own. Each result is one of:

- **global**: gets `globalPenalty`;
- **unknown**: gets `unknownPenalty`;
- **local**: a value the project declares, scored by distance;
- **fresh**: a new value created at the call, scored by distance.

The "Why" column names the rule that decides. Most rows come from a fixture written against the published declaration files of Angular 16 (forms, common/http, router, core), NgRx 16, RxJS 7, React 18, TanStack Query and axios, plus hand-written copies of the Redux 5, Zustand 4 and jotai 2 store types. The rows that name a project come from that project's app code.

**Changed**

| Call                                                                                                                                               | Before  | After          | Why                                                                                                                                               |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `this.fb.group({ title: ['', Validators.required] })`, `this.fb.control('')`, `this.fb.nonNullable.group({...})` (angular-scifi-shop)              | global  | fresh          | Neither `FormBuilder` nor `Validators.required` can hold a `FormGroup` or a `FormControl`.                                                        |
| `weakMap.get(objectKey)` (this repository's ESLint plugin)                                                                                         | unknown | local          | `objectKey` cannot hold the value type returned by `get`, so only the `WeakMap` receiver counts.                                                  |
| `React.useState({...})`, also with a default `React` import                                                                                        | global  | fresh          | A module namespace is never an input, so this is `useState({...})`.                                                                               |
| `this.http.get(url)`, `this.http.put(url, body)`, and `.subscribe(...)` on either, including the values its callback receives (angular-challenges) | global  | fresh          | An Observable.                                                                                                                                    |
| NgRx `this.store.select(selector)`, and the values its `subscribe` callback receives                                                               | global  | fresh          | An Observable.                                                                                                                                    |
| `this.modal.open(...).afterClosed().subscribe(...)` (angular-challenges)                                                                           | global  | fresh          | `afterClosed()` returns an Observable.                                                                                                            |
| `this.pushService.notification$.pipe(filter(Boolean)).subscribe(...)` (angular-challenges)                                                         | global  | fresh          | An Observable, so passing the global `Boolean` to `filter` no longer matters.                                                                     |
| `timer(0, 4000).pipe(...).subscribe()` (angular-challenges)                                                                                        | unknown | fresh          | An Observable, so what the operators inside `pipe` return no longer matters.                                                                      |
| ComponentStore `this.usersStore.select(...)`                                                                                                       | local   | fresh          | An Observable.                                                                                                                                    |
| `subject.asObservable()`, `subject.pipe(map(...))`                                                                                                 | local   | fresh          | An Observable.                                                                                                                                    |
| `axios.get(url)`, `axios.get(url).then(...)`, `await axios.get(url)`, `axiosInstance.request(config)` (slash-admin)                                | global  | fresh          | A Promise.                                                                                                                                        |
| `await repo.findOne(id)` on a `Repository<Todo>`                                                                                                   | global  | fresh          | A Promise, even though the repository's type holds todos.                                                                                         |
| `subject.subscribe(value => ...)`, then `.unsubscribe()` on its result                                                                             | local   | fresh          | Otherwise fresh: nothing on an Observable holds a `Subscription`.                                                                                 |
| `Object.entries(state).map(...).filter(...).sort(...)` (this repository's cart adapter)                                                            | unknown | fresh          | Otherwise fresh: nothing on an array of `[string, number]` pairs holds a cart line, so `map` builds a new array, and `sort` sorts that new array. |
| `document.createElement('li')`, `document.createElementNS(ns, 'svg')`                                                                              | global  | fresh          | The built-in `libraryResults` entry: a new element belongs to nothing until it is inserted.                                                       |
| `registry.entry(key)`, with the state in a private field                                                                                           | global  | fresh (missed) | Otherwise fresh: the private field has no type in the declaration file, and `entry` is not a reading verb.                                        |

**Unchanged**

| Call                                                                                                                                    | Before  | After   | Why                                                                                        |
| --------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------ |
| `this.injector.get(Token)`, `canvas.getContext('2d')`                                                                                   | global  | global  | Reading verb `get`.                                                                        |
| `registry.lookup(key)`, `.read(key)`, `.peek(key)`, `.find(key)`                                                                        | global  | global  | Reading verbs.                                                                             |
| `this.router.getCurrentNavigation()`, `el.getBoundingClientRect()`, `App.useApp()`, Redux `store.getState()`, `legacyStore.readTodos()` | global  | global  | No arguments.                                                                              |
| `document.querySelector(sel)`, `document.body.closest(sel)`                                                                             | global  | global  | A place to hold it: `document.body` is an `HTMLElement`.                                   |
| `this.el.nativeElement.querySelector(sel)`                                                                                              | global  | global  | A place to hold it: an `HTMLElement` receiver can be an `Element`.                         |
| `queryClient.getQueryData(key)`                                                                                                         | unknown | unknown | Reading verb `get`, and the client comes from `useQueryClient()`, which has no inputs.     |
| jotai `store.get(atom)`, with `store = createStore()`                                                                                   | unknown | unknown | Reading verb `get`, and `createStore()` has no inputs.                                     |
| `this.form.get('name')` on a form the class created                                                                                     | local   | local   | Reading verb `get`.                                                                        |
| ComponentStore `this.usersStore.state()`, `subject.getValue()`, `subject.subscribe()`                                                   | local   | local   | No arguments.                                                                              |
| `map.get(key)`, `map.values()`, `array.find(...)`                                                                                       | local   | local   | Reading verb, no arguments, reading verb.                                                  |
| `array.filter(...)`, `array.map(...)`                                                                                                   | local   | local   | A place to hold it: `Array<T>` holds `T`.                                                  |
| `new QueryBuilder().where('a').build()`                                                                                                 | fresh   | fresh   | A place to hold it for `where`, which returns its receiver, then no arguments for `build`. |
| `useState(...)`, `useRef(...)`, `useQuery(...)`, Zustand `useStore.getState()`                                                          | fresh   | fresh   | Standalone calls whose inputs are primitive or created in place.                           |

### Cost

The receiver rules run only for library calls that a command's value is traced through and that return neither a Promise nor an Observable. The type check behind "a place to hold it" runs only when the earlier receiver rules do not decide, its answers are cached per pair of receiver type and result type, and it inspects at most 400 types per receiver. The decision counts below were measured before Promises and Observables skipped the receiver rules, which only removes work from them, and the whole-analysis times are current.

| Project                                | Receiver decisions | Type checks | Distinct type pairs | Time in the decision | Whole analysis |
| -------------------------------------- | ------------------ | ----------- | ------------------- | -------------------- | -------------- |
| angular-scifi-shop frontend, 193 files | —                  | —           | —                   | —                    | 0.69 s         |
| angular-challenges, 377 files          | 34                 | 28          | 19                  | 3.5 ms               | 0.68 s         |
| slash-admin, 170 files                 | 27                 | 19          | 9                   | 2.8 ms               | 1.23 s         |
| This repository, 448 files             | 2,896              | 2,501       | 184                 | 57 ms                | 3.18 s         |
