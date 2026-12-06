import * as ts from 'typescript';

import { ApiDefinition, BuiltInRecognizerName, CommandRecognizer } from '../recognizers';

export type CommandKind =
  | 'discarded-call'
  | 'assignment'
  | 'property-assignment'
  | 'increment'
  | 'decrement'
  | 'delete'
  | 'api-command';

export interface SourceLocation {
  filePath: string;
  start: { line: number; column: number };
  end: { line: number; column: number };
}
export interface Distance {
  /** Lines between a command and the declaration of its resource. */
  declarationLine: number;
  /** Caller-local offsets from function starts to command/call sites. */
  sameFunction: number;
  scope: number;
  functionCall: number;
  file: number;
  folder: number;
}
export type ScoreFactor =
  | 'base'
  | 'global'
  | 'unknown'
  | 'declaration-line-distance'
  | 'function-call-distance'
  | 'scope-crossings'
  | 'file-crossings'
  | 'folder-crossings'
  | 'same-function-distance'
  | 'function-size';
export interface ScoreContribution {
  factor: ScoreFactor;
  value: number;
  /** `origin` for the command itself; otherwise the caller function id. */
  layer: string;
  distance?: number;
  weight?: number;
}
export interface ScoreBreakdown {
  base: number;
  global: number;
  /** Penalty for a resource whose origin could not be identified. */
  unknown: number;
  declarationLineDistance: number;
  functionCallDistance: number;
  scopeCrossings: number;
  fileCrossings: number;
  folderCrossings: number;
  sameFunctionDistance: number;
  functionSize: number;
  total: number;
  /** Ordered, additive evidence; inherited layers are prepended caller-first. */
  contributions: ScoreContribution[];
}
export interface CommandHop {
  caller: string;
  callee: string;
  callLocation: SourceLocation;
  definitionLocation: SourceLocation;
  distance: Distance;
}
export interface Declaration {
  name: string;
  kind: 'variable' | 'parameter' | 'function' | 'import' | 'class' | 'unknown';
  location: SourceLocation;
}
/**
 * Where the resource a command targets comes from:
 * - `allocation`: a value the program creates, such as `{}`, `[]` or `new Map()`, or
 *   a fresh value that a library call returns, such as `fb.group(config)`.
 * - `declaration`: a variable or property the program declares, such as a class field.
 * - `global`: shared state from outside the analyzed program, such as `document`,
 *   `localStorage` or a store that a library exports. Its distance from the command
 *   cannot be measured, so commands on it get `globalPenalty` instead. The program's
 *   own module-level state is a `declaration` or an `allocation`, because its
 *   distance can be measured.
 * - `unknown`: an origin the analyzer cannot identify (see `UnknownOriginReason`).
 */
export type ResourceOriginKind = 'allocation' | 'declaration' | 'global' | 'unknown';
/**
 * Why an origin is unknown:
 * - `unsupplied-parameter`: nothing in the analyzed program passes this parameter.
 * - `opaque-result`: returned from code outside the program that received no inputs
 *   to derive it from, such as `useDispatch()` or a selector's state argument.
 * - `trace-limit`: tracing stopped at the configured depth or at a cycle.
 * - `unresolved`: the value flows through a construct the analyzer does not follow.
 */
export type UnknownOriginReason =
  | 'unsupplied-parameter'
  | 'opaque-result'
  | 'trace-limit'
  | 'unresolved';
export interface ResourceOrigin {
  /** What the analyzer could prove about the value targeted by the command. */
  kind: ResourceOriginKind;
  /** Present on unknown origins. */
  reason?: UnknownOriginReason;
  /** The value definition or best-known fallback location. */
  location?: SourceLocation;
  /** Present for declaration-backed origins and unknown declaration fallbacks. */
  declaration?: Declaration;
  /** Parameter position when the value originates at a function boundary. */
  parameterIndex?: number;
}
export interface ResourceProvenance {
  /** `partial` means at least one path is known and at least one remains unknown. */
  confidence: 'proven' | 'partial' | 'unknown';
  /** All distinct origins reachable through the supported value-flow constructs. */
  origins: ResourceOrigin[];
}
export interface Command {
  kind: CommandKind;
  location: SourceLocation;
  originFunction: string;
  callPath: CommandHop[];
  distance: Distance;
  score: number;
  scoreBreakdown: ScoreBreakdown;
  resource?: string;
  /** Stable API name supplied by the recognizer for API commands. */
  api?: string;
  /** Name of the recognizer that identified the API command. */
  recognizer?: string;
  /** Stable source-level name for a call, such as `notify` or `event.preventDefault`. */
  call?: string;
  /** Declaration of the called API operation, not the receiver instance. */
  callTarget?: SourceLocation;
  /** The command's resource is global: shared state from outside the analyzed program. */
  global?: boolean;
  declaration?: Declaration;
  /** Value-flow evidence used to resolve the command target. */
  resourceProvenance?: ResourceProvenance;
  remote: boolean;
}
export interface FunctionAnalysis {
  functionId: string;
  name: string;
  location: SourceLocation;
  size: number;
  commands: Command[];
  score: number;
  /** Neutral context metadata; consumers decide whether event handlers get exceptions. */
  jsxEventHandler?: boolean;
  /** True when configured limits made this function's analysis incomplete. */
  truncated?: boolean;
}
export interface FileAnalysis {
  filePath: string;
  functions: FunctionAnalysis[];
  commands: Command[];
  score: number;
  /** True when at least one function has incomplete command propagation. */
  truncated?: boolean;
}
export interface ProjectAnalysis {
  rootDir: string;
  files: FileAnalysis[];
  score: number;
  /** True when configured limits made the project analysis incomplete. */
  truncated?: boolean;
}

export interface ScoringConfig {
  baseScores: Record<CommandKind, number>;
  /**
   * Penalty added when the command's resource is global: shared state from outside
   * the analyzed program, such as `document` or a store that a library exports.
   */
  globalPenalty: number;
  /**
   * Penalty added when the command's resource origin cannot be identified, such as a
   * parameter nothing in the program supplies. Not added on top of `globalPenalty`.
   */
  unknownPenalty: number;
  declarationLineDistanceWeight: number;
  sameFunctionDistanceWeight: number;
  scopeCrossingWeight: number;
  fileCrossingWeight: number;
  folderCrossingWeight: number;
  functionCallDistanceWeight: number;
  functionSizeWeight: number;
}

/**
 * Says where the value a library call returns comes from, in place of the analyzer's
 * guess. Library code cannot be read, so the analyzer guesses from the call's inputs,
 * the method's name and its types (see the Resource origin decisions in the spec).
 * An entry corrects one of those guesses for every call it matches.
 *
 * @example Correct two guesses
 * `registry.entry(key)` returns an entry its registry keeps in a private field, but
 * `entry` is not a reading verb, so the guess is that it builds a new one. jotai's
 * `createStore()` takes no inputs, so the guess is unknown, but it builds a new store:
 *
 * ```json
 * {
 *   "libraryResults": [
 *     { "methods": ["Registry.entry"], "returns": "receiver" },
 *     { "functions": ["createStore"], "packages": ["jotai"], "returns": "fresh" }
 *   ]
 * }
 * ```
 */
export interface LibraryResultDefinition {
  /**
   * Methods, by name or as `Type.method`, such as `entry` or `Registry.entry`.
   * `Type` is the class, interface or type alias that declares the method, or the
   * type of the object it is called on.
   */
  methods?: string[];
  /** Functions, by the name their library exports them under, such as `createStore`. */
  functions?: string[];
  /**
   * Restricts the match to calls declared in these packages, such as `jotai` or
   * `@angular/forms`, or in these `declare module` blocks. Without `methods` or
   * `functions`, the entry covers every call into these packages.
   */
  packages?: string[];
  /**
   * - `fresh`: a new value the call creates. Commands on it are scored by their
   *   distance from the call.
   * - `receiver`: something the object the method is called on holds, so the result
   *   has that object's origin. A function has no such object, so its result is
   *   unknown.
   * - `global`: shared state from outside the program, so commands on it get
   *   `globalPenalty`.
   */
  returns: 'fresh' | 'receiver' | 'global';
}

export interface AnalysisOptions {
  scoring?: Partial<Omit<ScoringConfig, 'baseScores'>> & {
    baseScores?: Partial<Record<CommandKind, number>>;
  };
  extensions?: string[];
  exclude?: (string | RegExp)[];
  /** Programmatic extension point. These run before declarative and built-in recognizers. */
  recognizers?: CommandRecognizer[];
  /** JSON-friendly API recognition and leaf-penalty configuration. */
  apis?: ApiDefinition[];
  /**
   * Where the results of matching library calls come from, in place of the guess.
   * These entries come before the built-in ones, which make `document.createElement`
   * and `document.createElementNS` fresh.
   */
  libraryResults?: LibraryResultDefinition[];
  /** Select built-in families. All families are enabled by default. */
  builtInRecognizers?: BuiltInRecognizerName[];
  /** Reuse an existing compiler program, such as the one supplied by typescript-eslint. */
  program?: ts.Program;
  /** Predictable upper bound for inherited call-chain expansion. */
  maxCallDepth?: number;
  /** Predictable upper bound for materialized commands in each analyzed function. */
  maxCommandsPerFunction?: number;
  /** Predictable upper bound for tracing a command target's value provenance. */
  maxResourceTraceDepth?: number;
  /** Disable propagation across files while retaining checker-backed local analysis. */
  crossFileAnalysis?: boolean;
  /** Stop expanding a discarded call after its scored call boundary exceeds this limit. */
  maxCallBoundaryScore?: number;
}

export const defaultScoring: ScoringConfig = {
  baseScores: {
    'discarded-call': 0,
    assignment: 0,
    'property-assignment': 0,
    increment: 0,
    decrement: 0,
    delete: 0,
    'api-command': 0,
  },
  globalPenalty: 100,
  unknownPenalty: 100,
  declarationLineDistanceWeight: 0.4,
  sameFunctionDistanceWeight: 0,
  scopeCrossingWeight: 2,
  fileCrossingWeight: 30,
  folderCrossingWeight: 15,
  functionCallDistanceWeight: 0,
  functionSizeWeight: 0,
};
