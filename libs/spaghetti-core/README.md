# @state-adapt/spaghetti-core

Shared TypeScript AST analysis for discovering commands, propagating them through project-function call chains, measuring their distance, and calculating configurable spaghetti scores.

Known mutation APIs are represented as `api-command` commands only when general syntax
does not already identify the operation as imperative and the API returns a usable
value. For example, bare calls are general `discarded-call` commands, while a nested
`values.push(value)` needs API recognition because `push` returns the new length.
JavaScript, DOM, and framework recognizers are enabled by default. Void-only
mutation APIs, including RxJS subjects, React setters, Angular signals, and
StateAdapt stores, do not need built-in fallback recognizers. Programmatic core
consumers can supply `CommandRecognizer` objects or JSON-friendly `apis`
definitions. An API definition can recognize a call and assign its leaf penalty;
zero-penalty commands are discarded before propagation. Framework entry points
have zero penalties by default and can be overridden by name.

Scores have an additive `scoreBreakdown`. Configure command-kind bases, global
penalties, declaration-line distance, function-call distance, scope, file and
folder crossings, same-function distance, and function size through
`AnalysisOptions.scoring`. A command's penalty depends on where its resource comes
from, never on where the called implementation lives. A global resource is shared
state from outside the analyzed program, such as `document`, `localStorage` or a
store that a library exports, and it receives a `globalPenalty` of `100` by default,
because its distance from the command cannot be measured. The program's own
module-level state is scored by distance instead. Resources whose origin cannot be
identified, such as a parameter that nothing in the program supplies or the result
of `useDispatch()`, receive an `unknownPenalty` of `100` by default instead, and
each unknown origin records a `reason`. See "Resource origin decisions" in
`spec.md` for the full rules.

Library code cannot be read, so whether a library call returns a fresh value or
global state is an educated guess. A `Promise` or an `Observable` is always treated
as fresh, and any other result is guessed from the call's inputs, the method's name
and its types. When a guess is wrong for a library,
`AnalysisOptions.libraryResults` corrects it for every call to that method or
function: its result can be declared `fresh`, taken from the object the method is
called on (`receiver`), or `global`. One entry is built in, and it makes
`document.createElement` fresh, because a new element belongs to nothing until it is
inserted. A project's own entries come first, so they can replace it.

Analysis is type-aware. `analyzeFile` creates a reusable in-memory TypeScript
program, `analyzeProject` loads project compiler settings, and `analyzeProgram`
reuses an existing program. Project call paths are bounded by
`maxCallDepth` and `maxCommandsPerFunction`. Resource value tracing is bounded by
`maxResourceTraceDepth` (40 by default). Reaching any configured limit preserves
conservative results and sets `truncated` on the affected function, file, and project.

Propagation follows resource ownership across function boundaries. Mutations of
callee-owned allocations remain private until the allocation is stored somewhere
externally reachable; later mutations continue through the call graph. Returning a
fully constructed value alone does not expose its earlier mutations. Parameter
mutations are rebound to caller arguments, and shared, captured, class, module,
global, and unknown effects remain exportable. Unknown origins are penalized
separately from global ones and are never mislabeled as global. Method calls
rebind constructor parameters read through `this` to the arguments of the `new`
expression that built the receiver.

Functions used as JSX event handlers expose neutral `jsxEventHandler` context.
Core never removes a handler command from aggregate scores; consumer-specific
allowances belong to the consumer.

## Building

Run `nx build spaghetti-core` to build the library.

## Running unit tests

Run `nx test spaghetti-core` to execute the unit tests via [Jest](https://jestjs.io).
