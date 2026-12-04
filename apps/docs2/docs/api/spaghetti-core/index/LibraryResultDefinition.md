---
definedIn: https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L213
---

# Interface: LibraryResultDefinition

Defined in: [lib/analysis/models.ts:213](https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L213)

Says where the value a library call returns comes from, in place of the analyzer's
guess. Library code cannot be read, so the analyzer guesses from the call's inputs,
the method's name and its types (see the Resource origin decisions in the spec).
An entry corrects one of those guesses for every call it matches.

## Example

`registry.entry(key)` returns an entry its registry keeps in a private field, but
`entry` is not a reading verb, so the guess is that it builds a new one. jotai's
`createStore()` takes no inputs, so the guess is unknown, but it builds a new store:

```json
{
  "libraryResults": [
    { "methods": ["Registry.entry"], "returns": "receiver" },
    { "functions": ["createStore"], "packages": ["jotai"], "returns": "fresh" }
  ]
}
```

## Properties

### functions?

> `optional` **functions**: `string`[]

Defined in: [lib/analysis/models.ts:221](https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L221)

Functions, by the name their library exports them under, such as `createStore`.

***

### methods?

> `optional` **methods**: `string`[]

Defined in: [lib/analysis/models.ts:219](https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L219)

Methods, by name or as `Type.method`, such as `entry` or `Registry.entry`.
`Type` is the class, interface or type alias that declares the method, or the
type of the object it is called on.

***

### packages?

> `optional` **packages**: `string`[]

Defined in: [lib/analysis/models.ts:227](https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L227)

Restricts the match to calls declared in these packages, such as `jotai` or
`@angular/forms`, or in these `declare module` blocks. Without `methods` or
`functions`, the entry covers every call into these packages.

***

### returns

> **returns**: `"receiver"` \| `"global"` \| `"fresh"`

Defined in: [lib/analysis/models.ts:237](https://github.com/state-adapt/state-adapt/blob/main/libs/spaghetti-core/src/lib/analysis/models.ts#L237)

- `fresh`: a new value the call creates. Commands on it are scored by their
  distance from the call.
- `receiver`: something the object the method is called on holds, so the result
  has that object's origin. A function has no such object, so its result is
  unknown.
- `global`: shared state from outside the program, so commands on it get
  `globalPenalty`.
