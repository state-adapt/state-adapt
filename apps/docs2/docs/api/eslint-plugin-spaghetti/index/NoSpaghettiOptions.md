---
definedIn: https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L45
---

# Interface: NoSpaghettiOptions

Defined in: [lib/no-spaghetti-options.ts:45](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L45)

Configures which commands the `@state-adapt/spaghetti/no-spaghetti` rule reports
and how it calculates each command's score.

## Example

A command is allowed when its aggregate score is at most `maxScore`; a higher
score produces a warning. In `.eslintrc.json`, the default policy is:

```json
{
  "rules": {
    "@state-adapt/spaghetti/no-spaghetti": [
      "warn",
      {
        "maxScore": 6,
        "declarationLineDistanceWeight": 0.4,
        "scopeWeight": 2,
        "fileWeight": 30,
        "folderWeight": 15,
        "globalPenalty": 100,
        "unknownPenalty": 100
      }
    ]
  }
}
```

Each measured count is multiplied by its weight. This configuration penalizes
file and folder crossings more heavily because they require more navigation than
nearby code. Resolved calls extend the trace instead of adding a fixed call cost.

```ts
function save(draft: { saved: boolean }): void {
  draft.saved = true;
}
```

Here the resource declaration is one line from the command, so its score is
`1 × 0.4 = 0.4` and it is allowed. A resolved call to a command in another file
or a direct reference to a resource in another file receives at least
`1 × 30 = 30`, so it is reported unless its API has a zero penalty.

## Properties

### apis?

> `optional` **apis**: [`ApiDefinition`](../../spaghetti-core/index/ApiDefinition.md)[]

Defined in: [lib/no-spaghetti-options.ts:123](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L123)

Recognizes, names, and optionally assigns leaf penalties to APIs. An entry with
only a name and penalty configures an already-recognized built-in API. A zero
penalty discards that command before propagation. Defaults include zero
penalties for common framework application entry points.

A call chain retains the name of the recognized API that started it. For
example, calling `.catch()` on the result of `bootstrapApplication()` is still
identified as `Angular.bootstrapApplication`. See [ApiDefinition](../../spaghetti-core/index/ApiDefinition.md) for
the supported definition shapes and examples.

***

### builtInRecognizers?

> `optional` **builtInRecognizers**: (`"javascript"` \| `"dom"` \| `"framework"`)[]

Defined in: [lib/no-spaghetti-options.ts:141](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L141)

Selects the API-specific recognizer families used in addition to general
command detection. JavaScript collection, DOM mutation, and framework entry
point recognizers are enabled by default; an empty list disables all three.

***

### crossFileAnalysis?

> `optional` **crossFileAnalysis**: `boolean`

Defined in: [lib/no-spaghetti-options.ts:99](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L99)

Determines whether a command found in another file is propagated back
through a resolved call and assessed at the caller. Setting this to `false`
retains direct-command and same-file analysis. Defaults to `true`.

***

### declarationLineDistanceWeight?

> `optional` **declarationLineDistanceWeight**: `number`

Defined in: [lib/no-spaghetti-options.ts:57](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L57)

Multiplies the source-line distance from a command to the declaration it
mutates. For resolved calls in the same file, it also multiplies the line
distance from each call site to the called function's declaration. Lines 1 and
7 are six line-distance units. Defaults to `0.4` points per unit.

***

### fileWeight?

> `optional` **fileWeight**: `number`

Defined in: [lib/no-spaghetti-options.ts:69](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L69)

Multiplies the number of trace edges that cross file boundaries. A resolved
call or imported resource in another analyzed file counts once, regardless of
directory depth. Defaults to `30` points per crossing.

***

### folderWeight?

> `optional` **folderWeight**: `number`

Defined in: [lib/no-spaghetti-options.ts:76](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L76)

Multiplies the number of directory edges between caller and callee files on a
cross-file trace edge. A call or resource reference from
`src/a/example.ts` to `src/b/example.ts` crosses two edges: one up to `src`,
then one down to `b`. Defaults to `15` points per edge.

***

### globalPenalty?

> `optional` **globalPenalty**: `number`

Defined in: [lib/no-spaghetti-options.ts:86](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L86)

Sets the penalty added when a command's resource is global: shared state from
outside the analyzed TypeScript program, such as `document`, `localStorage` or a
store that a library exports. Its distance from the command cannot be measured,
so this penalty stands in for it. Where the called implementation lives does not
matter, and imports resolved to another analyzed file use file and folder
weights instead. API-specific penalties can be configured with `apis`. Defaults
to `100`.

***

### libraryResults?

> `optional` **libraryResults**: [`LibraryResultDefinition`](../../spaghetti-core/index/LibraryResultDefinition.md)[]

Defined in: [lib/no-spaghetti-options.ts:135](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L135)

Says where the values that library calls return come from, for the calls the
analyzer guesses wrong. Library code cannot be read, so the analyzer guesses
from each call's inputs, the method's name and its types. Most guesses hold, and
a project usually needs an entry for only a few methods of each library. Each
entry matches methods, functions or whole packages and says whether their
result is `fresh`, comes from the object the method is called on (`receiver`),
or is `global`. These entries come before the built-in ones, which make
`document.createElement` and `document.createElementNS` fresh. See
[LibraryResultDefinition](../../spaghetti-core/index/LibraryResultDefinition.md) for an example.

***

### maxCallDepth?

> `optional` **maxCallDepth**: `number`

Defined in: [lib/no-spaghetti-options.ts:105](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L105)

Prevents recursive or cyclic call analysis from expanding without bound. Sets
the maximum number of resolved call hops followed from each function; longer
paths are omitted and reported as truncated. Defaults to `50` hops.

***

### maxCommandsPerFunction?

> `optional` **maxCommandsPerFunction**: `number`

Defined in: [lib/no-spaghetti-options.ts:111](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L111)

Prevents unbounded or combinatorial command-path expansion. Sets the maximum
number of direct and inherited command paths retained for each function;
additional paths are omitted and reported as truncated. Defaults to `10,000`.

***

### maxScore?

> `optional` **maxScore**: `number`

Defined in: [lib/no-spaghetti-options.ts:50](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L50)

Sets the greatest aggregate command score allowed without a warning. A score
equal to this value is allowed; a higher score is reported. Defaults to `6`.

***

### scopeWeight?

> `optional` **scopeWeight**: `number`

Defined in: [lib/no-spaghetti-options.ts:63](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L63)

Multiplies the number of lexical scope boundaries crossed while tracing a
command to the declaration it mutates or a call to the function it resolves.
Counts accumulate along a resolved call chain. Defaults to `2` points per scope.

***

### unknownPenalty?

> `optional` **unknownPenalty**: `number`

Defined in: [lib/no-spaghetti-options.ts:93](https://github.com/state-adapt/state-adapt/blob/main/libs/eslint-plugin-spaghetti/src/lib/no-spaghetti-options.ts#L93)

Sets the penalty added when a command's affected resource has an origin the
analyzer cannot identify, such as a parameter that nothing in the program
supplies or the result of `useDispatch()`. It is never added on top of
`globalPenalty`. Defaults to `100`.
