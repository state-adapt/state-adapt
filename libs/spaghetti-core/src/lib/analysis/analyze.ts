import * as path from 'node:path';
import * as ts from 'typescript';
import {
  AnalysisOptions,
  CommandHop,
  FileAnalysis,
  FunctionAnalysis,
  ProjectAnalysis,
} from './models';
import { CallEdge, CommandDraft, FunctionDraft } from './internal-types';
import {
  collectFiles,
  createMemoryProgram,
  defaultCompilerOptions,
  scriptKind,
} from './compiler';
import { createFileDraft } from './source-collection';
import { hopDistance, resolveCall } from './call-resolution';
import { expandCommands, functionsReachingCycles } from './graph';
import {
  addDistance,
  inheritScoreBreakdown,
  locationRangeKey,
  scoringConfig,
} from './scoring';
import { stripFunctionDraft } from './jsx-context';
import {
  followPropertyPath,
  ResolvedResource,
  resolveResource,
  withRemainingPropertyPath,
} from './resource-resolution';
import { apiConfiguration } from './recognizer-config';
import { locationOf } from './ast';
import { AnalysisFacts, collectAnalysisFacts } from './analysis-facts';

export function analyzeFunction(
  sourceText: string,
  functionName: string,
  filePath = 'source.ts',
  options: AnalysisOptions = {},
): FunctionAnalysis | undefined {
  return analyzeFile(sourceText, filePath, options).functions.find(
    fn => fn.name === functionName || fn.functionId === functionName,
  );
}

export function analyzeFile(
  sourceText: string,
  filePath = 'source.ts',
  options: AnalysisOptions = {},
): FileAnalysis {
  return analyzeSources([{ filePath, sourceText }], options)[0];
}

export function analyzeProject(
  rootDir: string,
  options: AnalysisOptions = {},
): ProjectAnalysis {
  const absoluteRoot = path.resolve(rootDir);
  const extensions = options.extensions ?? ['.ts', '.tsx', '.js', '.jsx'];
  const fileNames = collectFiles(absoluteRoot, extensions, options.exclude ?? []);
  const configPath = ts.findConfigFile(absoluteRoot, ts.sys.fileExists);
  let program: ts.Program;
  if (configPath) {
    const config = ts.readConfigFile(configPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(
      config.config,
      ts.sys,
      path.dirname(configPath),
    );
    program = ts.createProgram({
      rootNames: [...new Set([...parsed.fileNames, ...fileNames])],
      options: parsed.options,
      projectReferences: parsed.projectReferences,
    });
  } else {
    program = ts.createProgram(fileNames, defaultCompilerOptions);
  }
  const files = analyzeProgram(program, { ...options, program }).files.filter(file =>
    fileNames.some(fileName => path.resolve(fileName) === path.resolve(file.filePath)),
  );
  return {
    rootDir: absoluteRoot,
    files,
    score: files.reduce((sum, file) => sum + file.score, 0),
    ...(files.some(file => file.truncated) ? { truncated: true } : {}),
  };
}

/** Analyze and reuse a compiler program without reparsing its source files. */
export function analyzeProgram(
  program: ts.Program,
  options: AnalysisOptions = {},
): ProjectAnalysis {
  const sourceFiles = program
    .getSourceFiles()
    .filter(
      source => !source.isDeclarationFile && !source.fileName.includes('/node_modules/'),
    );
  const files = analyzeSourceFiles(sourceFiles, program.getTypeChecker(), {
    ...options,
    program,
  });
  return {
    rootDir: program.getCurrentDirectory(),
    files,
    score: files.reduce((sum, file) => sum + file.score, 0),
    ...(files.some(file => file.truncated) ? { truncated: true } : {}),
  };
}

function analyzeSources(
  sources: Array<{ filePath: string; sourceText: string }>,
  options: AnalysisOptions,
): FileAnalysis[] {
  const program = options.program ?? createMemoryProgram(sources);
  const sourceFiles = sources.map(source => {
    const absolute = path.resolve(source.filePath);
    return (
      program.getSourceFile(source.filePath) ??
      program.getSourceFile(absolute) ??
      ts.createSourceFile(
        source.filePath,
        source.sourceText,
        ts.ScriptTarget.Latest,
        true,
        scriptKind(source.filePath),
      )
    );
  });
  return analyzeSourceFiles(sourceFiles, program.getTypeChecker(), options);
}

function analyzeSourceFiles(
  sourceFiles: ts.SourceFile[],
  checker: ts.TypeChecker,
  options: AnalysisOptions,
): FileAnalysis[] {
  const analyzedFiles = new Set(sourceFiles);
  const facts = collectAnalysisFacts(sourceFiles, checker, options.libraryResults);
  const drafts = sourceFiles.map(sourceFile =>
    createFileDraft(sourceFile, options, checker, analyzedFiles, facts),
  );
  const allFunctions = drafts.flatMap(file => file.functions);
  const byId = new Map(allFunctions.map(fn => [fn.functionId, fn]));
  const fileBySource = new Map(drafts.map(file => [file.sourceFile, file]));
  const edges = new Map<string, CallEdge[]>();
  const resolvedCallSpans = new Map<string, Set<string>>();
  const scoring = scoringConfig(options);
  allFunctions.forEach(caller => {
    const callerFile = fileBySource.get(caller.sourceFile);
    if (!callerFile) return;
    caller.calls.forEach(call => {
      const callee = resolveCall(call, caller, callerFile, drafts, checker);
      if (!callee) return;
      if (options.crossFileAnalysis === false && callee.sourceFile !== caller.sourceFile)
        return;
      const distance = hopDistance(call, caller, callee);
      const hop: CommandHop = {
        caller: caller.functionId,
        callee: callee.functionId,
        callLocation: call.location,
        definitionLocation: callee.location,
        distance,
      };
      if (
        options.maxCallBoundaryScore !== undefined &&
        weightedCallBoundary(distance, scoring) > options.maxCallBoundaryScore &&
        scoreDirectDiscardedCall(caller, call, hop, scoring)
      )
        return;
      const callerEdges = edges.get(caller.functionId) ?? [];
      callerEdges.push({
        callee,
        hop,
        argument: argumentResolver(
          call.node,
          caller,
          callee,
          checker,
          analyzedFiles,
          facts,
          options.maxResourceTraceDepth,
        ),
        constructorArgument: constructorArgumentResolver(
          call.node,
          caller,
          callee,
          checker,
          analyzedFiles,
          facts,
          options.maxResourceTraceDepth,
        ),
      });
      edges.set(caller.functionId, callerEdges);
      const spans = resolvedCallSpans.get(caller.functionId) ?? new Set<string>();
      spans.add(locationRangeKey(call.location));
      if (call.directCommandLocation)
        spans.add(locationRangeKey(call.directCommandLocation));
      resolvedCallSpans.set(caller.functionId, spans);
    });
  });
  const cyclicOrReachable = functionsReachingCycles(edges, allFunctions);
  const expansionCache = new Map<
    string,
    { commands: CommandDraft[]; truncated: boolean }
  >();
  allFunctions.forEach(fn => {
    // A resolved call's own discarded-call command is replaced by its expansion.
    // Commands on its result, such as `pick(state).x = 1`, start at the same
    // position but span more, so they are kept.
    const resolved = resolvedCallSpans.get(fn.functionId);
    if (resolved)
      fn.directCommands = fn.directCommands.filter(
        command => !resolved.has(locationRangeKey(command.location)),
      );
  });
  allFunctions.forEach(fn => {
    const expansion = expandCommands(
      fn,
      edges,
      byId,
      scoring,
      new Set(),
      0,
      options.maxCallDepth ?? 50,
      options.maxCommandsPerFunction ?? 10_000,
      cyclicOrReachable,
      expansionCache,
      apiConfiguration(options).penalties,
    );
    fn.commands = expansion.commands;
    fn.truncated =
      expansion.truncated ||
      expansion.commands.some(command => command.resourceTraceTruncated);
    fn.score = fn.commands.reduce((sum, command) => sum + command.score, 0);
  });
  return drafts.map(draft => {
    const functions: FunctionAnalysis[] = draft.functions.map(stripFunctionDraft);
    const commands = functions.flatMap(fn => fn.commands);
    const truncated = functions.some(fn => fn.truncated);
    return {
      filePath: draft.sourceFile.fileName,
      functions,
      commands,
      score: functions.reduce((sum, fn) => sum + fn.score, 0),
      ...(truncated ? { truncated: true } : {}),
    };
  });
}

function scoreDirectDiscardedCall(
  caller: FunctionDraft,
  call: FunctionDraft['calls'][number],
  hop: CommandHop,
  scoring: ReturnType<typeof scoringConfig>,
): boolean {
  const spans = new Set([locationRangeKey(call.location)]);
  if (call.directCommandLocation) spans.add(locationRangeKey(call.directCommandLocation));
  const command = caller.directCommands.find(
    item => item.kind === 'discarded-call' && spans.has(locationRangeKey(item.location)),
  );
  if (!command) return false;
  // The direct call may already include some of the same definition distance
  // through its target (notably an imported identifier). Add only boundary
  // distance that is not represented yet so the short circuit cannot hide or
  // double-score the call.
  const missingDistance = {
    declarationLine: Math.max(
      0,
      hop.distance.declarationLine - command.distance.declarationLine,
    ),
    sameFunction: Math.max(0, hop.distance.sameFunction - command.distance.sameFunction),
    scope: Math.max(0, hop.distance.scope - command.distance.scope),
    functionCall: Math.max(0, hop.distance.functionCall - command.distance.functionCall),
    file: Math.max(0, hop.distance.file - command.distance.file),
    folder: Math.max(0, hop.distance.folder - command.distance.folder),
  };
  command.distance = addDistance(command.distance, missingDistance);
  command.scoreBreakdown = inheritScoreBreakdown(
    command.scoreBreakdown,
    { ...hop, distance: missingDistance },
    scoring,
  );
  command.score = command.scoreBreakdown.total;
  return true;
}

function weightedCallBoundary(
  distance: CommandHop['distance'],
  scoring: ReturnType<typeof scoringConfig>,
): number {
  return (
    distance.declarationLine * scoring.declarationLineDistanceWeight +
    distance.scope * scoring.scopeCrossingWeight +
    distance.file * scoring.fileCrossingWeight +
    distance.folder * scoring.folderCrossingWeight
  );
}

/**
 * Value tracing an argument is expensive and most callee commands never carry a
 * parameter origin, so each parameter is resolved on first use and remembered.
 */
function argumentResolver(
  call: ts.CallExpression | ts.NewExpression,
  caller: FunctionDraft,
  callee: FunctionDraft,
  checker: ts.TypeChecker,
  analyzedFiles: ReadonlySet<ts.SourceFile>,
  facts: AnalysisFacts,
  maxResourceTraceDepth: number | undefined,
): CallEdge['argument'] {
  if (ts.isSourceFile(callee.node)) return () => undefined;
  const parameters = callee.node.parameters;
  const firstSpreadArgumentIndex = (call.arguments ?? []).findIndex(ts.isSpreadElement);
  const resolved = new Map<string, ResolvedResource | undefined>();
  return (parameterIndex, restElementIndex, propertyPath = []) => {
    const key = `${parameterIndex}:${String(restElementIndex)}:${JSON.stringify(
      propertyPath,
    )}`;
    if (resolved.has(key)) return resolved.get(key);
    const resource = resolveArgument(
      parameters[parameterIndex],
      parameterIndex,
      restElementIndex,
      propertyPath,
      firstSpreadArgumentIndex,
      call,
      caller,
      callee,
      checker,
      analyzedFiles,
      facts,
      maxResourceTraceDepth,
    );
    resolved.set(key, resource);
    return resource;
  };
}

/**
 * A method reads constructor parameters through `this`. When the call's receiver
 * traces back to `new C(...)` for the method's own class, those parameters are
 * supplied by that `new` expression's arguments.
 */
function constructorArgumentResolver(
  call: ts.CallExpression | ts.NewExpression,
  caller: FunctionDraft,
  callee: FunctionDraft,
  checker: ts.TypeChecker,
  analyzedFiles: ReadonlySet<ts.SourceFile>,
  facts: AnalysisFacts,
  maxResourceTraceDepth: number | undefined,
): CallEdge['constructorArgument'] {
  const method = callee.node;
  if (
    ts.isSourceFile(method) ||
    ts.isConstructorDeclaration(method) ||
    !ts.isClassLike(method.parent) ||
    !ts.isCallExpression(call)
  )
    return () => undefined;
  const constructor = method.parent.members.find(ts.isConstructorDeclaration);
  const invoked = unwrapExpression(call.expression);
  const receiver =
    ts.isPropertyAccessExpression(invoked) || ts.isElementAccessExpression(invoked)
      ? invoked.expression
      : undefined;
  const construction = receiver && constructionOf(receiver, checker);
  if (
    !constructor ||
    !construction ||
    checker.getResolvedSignature(construction)?.declaration !== constructor
  )
    return () => undefined;
  const resolved = new Map<string, ResolvedResource | undefined>();
  return (parameterIndex, propertyPath = []) => {
    const key = `${parameterIndex}:${JSON.stringify(propertyPath)}`;
    if (resolved.has(key)) return resolved.get(key);
    const argument = construction.arguments?.[parameterIndex];
    const resource =
      argument && !ts.isSpreadElement(argument)
        ? resolvePropertyPath(argument, propertyPath, expression =>
            resolveResource(
              expression,
              call,
              caller.sourceFile,
              caller.scopes,
              checker,
              analyzedFiles,
              maxResourceTraceDepth,
              false,
              facts,
            ),
          )
        : undefined;
    resolved.set(key, resource);
    return resource;
  };
}

/**
 * Resolve the value a callee reached through `propertyPath` in an argument. The
 * part of the path the argument's literals do not consume is appended to the
 * caller's own parameter paths, so paths compose across call hops.
 */
function resolvePropertyPath(
  argument: ts.Expression,
  propertyPath: readonly string[],
  resolve: (expression: ts.Expression) => ResolvedResource,
): ResolvedResource {
  const followed = followPropertyPath(argument, propertyPath);
  return withRemainingPropertyPath(resolve(followed.expression), followed.remaining);
}

/** The `new` expression a receiver was built by, through `const` aliases. */
function constructionOf(
  expression: ts.Expression,
  checker: ts.TypeChecker,
  depth = 0,
): ts.NewExpression | undefined {
  const value = unwrapExpression(expression);
  if (ts.isNewExpression(value)) return value;
  if (!ts.isIdentifier(value) || depth > 8) return undefined;
  const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;
  if (
    !declaration ||
    !ts.isVariableDeclaration(declaration) ||
    !declaration.initializer ||
    !(ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.Const)
  )
    return undefined;
  return constructionOf(declaration.initializer, checker, depth + 1);
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  )
    current = current.expression;
  return current;
}

function resolveArgument(
  parameter: ts.ParameterDeclaration | undefined,
  parameterIndex: number,
  restElementIndex: number | null | undefined,
  propertyPath: readonly string[],
  firstSpreadArgumentIndex: number,
  call: ts.CallExpression | ts.NewExpression,
  caller: FunctionDraft,
  callee: FunctionDraft,
  checker: ts.TypeChecker,
  analyzedFiles: ReadonlySet<ts.SourceFile>,
  facts: AnalysisFacts,
  maxResourceTraceDepth: number | undefined,
): ResolvedResource | undefined {
  if (!parameter) return undefined;
  if (parameter.dotDotDotToken && restElementIndex === undefined)
    return {
      name: parameter.name.getText(callee.sourceFile),
      provenance: {
        confidence: 'proven' as const,
        origins: [
          {
            kind: 'allocation' as const,
            location: locationOf(parameter, callee.sourceFile),
          },
        ],
      },
      distance: { declarationLine: 0, scope: 0, file: 0, folder: 0 },
      global: false,
      unknown: false,
      restElements: [],
      propertyPaths: [],
      truncated: false,
    };
  if (parameter.dotDotDotToken && restElementIndex === null)
    return {
      name: parameter.name.getText(callee.sourceFile),
      provenance: {
        confidence: 'unknown',
        origins: [{ kind: 'unknown', reason: 'unresolved' }],
      },
      distance: { declarationLine: 0, scope: 0, file: 0, folder: 0 },
      global: false,
      unknown: true,
      restElements: [],
      propertyPaths: [],
      truncated: false,
    };
  const argumentIndex = parameterIndex + (restElementIndex ?? 0);
  if (firstSpreadArgumentIndex >= 0 && argumentIndex >= firstSpreadArgumentIndex)
    return undefined;
  const argument = call.arguments?.[argumentIndex];
  if (argument && !ts.isSpreadElement(argument))
    return resolvePropertyPath(argument, propertyPath, expression =>
      resolveResource(
        expression,
        call,
        caller.sourceFile,
        caller.scopes,
        checker,
        analyzedFiles,
        maxResourceTraceDepth,
        false,
        facts,
      ),
    );
  const initializer = parameter.initializer;
  if (initializer)
    return resolvePropertyPath(initializer, propertyPath, expression =>
      resolveResource(
        expression,
        initializer,
        callee.sourceFile,
        callee.scopes,
        checker,
        analyzedFiles,
        maxResourceTraceDepth,
        false,
        facts,
      ),
    );
  return undefined;
}
