import * as ts from 'typescript';
import {
  CommandHop,
  Distance,
  ResourceOrigin,
  ResourceProvenance,
  ScoringConfig,
  SourceLocation,
} from './models';
import {
  CallEdge,
  CommandDraft,
  FunctionDraft,
  MODULE_FUNCTION_NAME,
} from './internal-types';
import {
  addDistance,
  inheritScoreBreakdown,
  rebaseResourceScoreBreakdown,
} from './scoring';
import { ResolvedResource } from './resource-resolution';
import { distinctResourceOrigins, resourceDistanceRank } from './resource-provenance';
import { locationOf } from './ast';

export function expandCommands(
  fn: FunctionDraft,
  edges: Map<string, CallEdge[]>,
  functions: Map<string, FunctionDraft>,
  scoring: ScoringConfig,
  ancestors: Set<string>,
  depth: number,
  maxDepth: number,
  maxCommands: number,
  cyclicOrReachable: Set<string>,
  cache: Map<string, { commands: CommandDraft[]; truncated: boolean }>,
  apiPenalties: ReadonlyMap<string, number>,
): { commands: CommandDraft[]; truncated: boolean } {
  if (ancestors.has(fn.functionId)) return { commands: [], truncated: false };
  if (depth > maxDepth) return { commands: [], truncated: true };
  const cacheKey = `${fn.functionId}\0${maxDepth - depth}\0${maxCommands}`;
  if (!cyclicOrReachable.has(fn.functionId)) {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
  }
  const nextAncestors = new Set(ancestors).add(fn.functionId);
  let descendantTruncated = false;
  const expanded = fn.directCommands.slice(0, maxCommands);
  let truncated = fn.directCommands.length > maxCommands;
  for (const edge of edges.get(fn.functionId) ?? []) {
    const { callee } = edge;
    if (expanded.length >= maxCommands) {
      truncated = true;
      break;
    }
    const target = functions.get(callee.functionId);
    if (!target || nextAncestors.has(target.functionId)) continue;
    const expansion = expandCommands(
      target,
      edges,
      functions,
      scoring,
      nextAncestors,
      depth + 1,
      maxDepth,
      maxCommands - expanded.length,
      cyclicOrReachable,
      cache,
      apiPenalties,
    );
    descendantTruncated ||= expansion.truncated;
    for (const command of expansion.commands) {
      if (expanded.length >= maxCommands) {
        truncated = true;
        break;
      }
      const bound = bindParameterOrigins(command, edge, scoring, apiPenalties);
      if (isPrivateToBoundary(bound, target, functions)) continue;
      expanded.push(inheritCommand(bound, edge.hop, scoring));
    }
  }
  const result = { commands: expanded, truncated: truncated || descendantTruncated };
  if (!cyclicOrReachable.has(fn.functionId)) cache.set(cacheKey, result);
  return result;
}

export function functionsReachingCycles(
  edges: Map<string, Array<{ callee: FunctionDraft }>>,
  functions: FunctionDraft[],
): Set<string> {
  const unsafe = new Set<string>();
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const stack: string[] = [];
  const visit = (id: string): boolean => {
    if (visiting.has(id)) {
      stack.slice(stack.indexOf(id)).forEach(item => unsafe.add(item));
      return true;
    }
    if (visited.has(id)) return unsafe.has(id);
    visiting.add(id);
    stack.push(id);
    let reaches = false;
    for (const edge of edges.get(id) ?? [])
      reaches = visit(edge.callee.functionId) || reaches;
    stack.pop();
    visiting.delete(id);
    visited.add(id);
    if (reaches) unsafe.add(id);
    return reaches;
  };
  functions.forEach(fn => visit(fn.functionId));
  return unsafe;
}

function inheritCommand(
  command: CommandDraft,
  hop: CommandHop,
  scoring: ScoringConfig,
): CommandDraft {
  const scoreBreakdown = inheritScoreBreakdown(command.scoreBreakdown, hop, scoring);
  return {
    ...command,
    callPath: [hop, ...command.callPath],
    distance: addDistance(command.distance, hop.distance),
    scoreBreakdown,
    score: scoreBreakdown.total,
  };
}

function isPrivateToBoundary(
  command: CommandDraft,
  boundary: FunctionDraft,
  functions: Map<string, FunctionDraft>,
): boolean {
  const origins = command.resourceProvenance?.origins;
  if (command.writesBinding)
    return Boolean(
      origins?.length &&
        origins.every(
          origin =>
            origin.kind === 'declaration' &&
            origin.location?.filePath === boundary.location.filePath &&
            contains(boundary.location, origin.location),
        ),
    );

  const occurrence =
    command.callPath.find(hop => hop.caller === boundary.functionId)?.callLocation ??
    command.location;
  return Boolean(
    origins?.length &&
      origins.every(
        origin =>
          origin.kind === 'allocation' &&
          allocationOwner(origin.location, functions)?.functionId ===
            boundary.functionId &&
          !escapedBefore(origin, occurrence, boundary),
      ),
  );
}

function escapedBefore(
  origin: ResourceOrigin,
  occurrence: SourceLocation,
  boundary: FunctionDraft,
): boolean {
  if (!origin.location) return false;
  const allocationLocation = origin.location;
  return boundary.allocationEscapes.some(
    escape =>
      sameLocation(escape.allocation, allocationLocation) &&
      compareLocation(escape.location, occurrence) <= 0,
  );
}

function sameLocation(left: SourceLocation, right: SourceLocation): boolean {
  return (
    left.filePath === right.filePath &&
    comparePosition(left.start, right.start) === 0 &&
    comparePosition(left.end, right.end) === 0
  );
}

function compareLocation(left: SourceLocation, right: SourceLocation): number {
  if (left.filePath !== right.filePath)
    return left.filePath.localeCompare(right.filePath);
  return comparePosition(left.start, right.start);
}

function allocationOwner(
  location: SourceLocation | undefined,
  functions: Map<string, FunctionDraft>,
): FunctionDraft | undefined {
  if (!location) return undefined;
  return [...functions.values()]
    .filter(
      fn =>
        fn.name !== MODULE_FUNCTION_NAME &&
        fn.sourceFile.fileName === location.filePath &&
        contains(fn.location, location),
    )
    .sort((left, right) => locationSize(left.location) - locationSize(right.location))[0];
}

function contains(container: SourceLocation, location: SourceLocation): boolean {
  return (
    comparePosition(container.start, location.start) <= 0 &&
    comparePosition(container.end, location.end) >= 0
  );
}

function comparePosition(
  left: SourceLocation['start'],
  right: SourceLocation['start'],
): number {
  return left.line - right.line || left.column - right.column;
}

function locationSize(location: SourceLocation): number {
  return (
    (location.end.line - location.start.line) * 1_000_000 +
    location.end.column -
    location.start.column
  );
}

interface OriginBinding {
  origins: ResourceOrigin[];
  resources: ResolvedResource[];
  bound: boolean;
}

/**
 * Rebind parameter origins to what the caller supplied. A parameter of the callee
 * is bound to the call's argument. A constructor parameter read through `this` in a
 * method is bound to the argument of the `new` expression that built the receiver.
 * Parameters of any other function are left for the call that supplies them.
 */
function bindParameterOrigins(
  command: CommandDraft,
  edge: CallEdge,
  scoring: ScoringConfig,
  apiPenalties: ReadonlyMap<string, number>,
): CommandDraft {
  const provenance = command.resourceProvenance;
  if (!provenance?.origins.some(origin => origin.parameterIndex !== undefined))
    return command;

  const owners = parameterOwners(edge.callee);
  const bindings = provenance.origins.map(origin =>
    bindOrigin(origin, command, edge, owners),
  );
  if (!bindings.some(binding => binding.bound)) return command;
  const origins = bindings.flatMap(binding => binding.origins);
  const boundResources = bindings.flatMap(binding => binding.resources);
  const boundParameters = new Set(
    provenance.origins.flatMap((origin, index) =>
      bindings[index].bound && origin.location ? [locationKey(origin.location)] : [],
    ),
  );
  const distance = combinedResourceDistance(
    command,
    boundResources,
    bindings.some(binding => !binding.bound),
  );
  const resourceProvenance = provenanceFrom(origins);
  const isGlobal = origins.some(origin => origin.kind === 'global');
  const unknown = resourceProvenance.confidence !== 'proven';
  const scoreBreakdown = rebaseResourceScoreBreakdown(
    command.scoreBreakdown,
    distance,
    isGlobal,
    unknown,
    !command.api || !apiPenalties.has(command.api),
    scoring,
  );
  const primary = worstResource(boundResources);
  const { global: _global, ...withoutGlobal } = command;
  void _global;
  return {
    ...withoutGlobal,
    ...(primary?.name ? { resource: primary.name } : {}),
    ...(primary?.declaration || command.declaration
      ? { declaration: primary?.declaration ?? command.declaration }
      : {}),
    resourceProvenance,
    ...(isGlobal ? { global: true } : {}),
    remote: isGlobal || distance.scope > 0 || distance.file > 0,
    distance: replaceResourceDistance(command, distance),
    resourceDistance: distance,
    scoreBreakdown,
    score: scoreBreakdown.total,
    // Rest elements and paths of parameters this call does not supply wait for the
    // call that does.
    restElements: [
      ...command.restElements.filter(
        binding => !boundParameters.has(locationKey(binding.parameter)),
      ),
      ...boundResources.flatMap(resource => resource.restElements),
    ],
    propertyPaths: [
      ...command.propertyPaths.filter(
        binding => !boundParameters.has(locationKey(binding.parameter)),
      ),
      ...boundResources.flatMap(resource => resource.propertyPaths),
    ],
    ...(command.resourceTraceTruncated ||
    boundResources.some(resource => resource.truncated)
      ? { resourceTraceTruncated: true }
      : {}),
  };
}

function bindOrigin(
  origin: ResourceOrigin,
  command: CommandDraft,
  edge: CallEdge,
  owners: ParameterOwners,
): OriginBinding {
  const unchanged = { origins: [origin], resources: [], bound: false };
  const parameterIndex = origin.parameterIndex;
  if (parameterIndex === undefined || !origin.location) return unchanged;
  const parameter = locationKey(origin.location);
  if (owners.callee.has(parameter)) {
    const resources = restElementIndexes(command, parameter).flatMap(elementIndex =>
      propertyPaths(command, parameter, elementIndex).map(path =>
        edge.argument(parameterIndex, elementIndex, path),
      ),
    );
    return {
      origins: resources.flatMap(
        resource => resource?.provenance.origins ?? [unknownOrigin()],
      ),
      resources: resources.filter((item): item is ResolvedResource => item !== undefined),
      bound: true,
    };
  }
  if (owners.constructor.has(parameter)) {
    const resources = propertyPaths(command, parameter, undefined)
      .map(path => edge.constructorArgument(parameterIndex, path))
      .filter((item): item is ResolvedResource => item !== undefined);
    return resources.length
      ? {
          origins: resources.flatMap(resource => resource.provenance.origins),
          resources,
          bound: true,
        }
      : unchanged;
  }
  return unchanged;
}

/**
 * The distinct property paths a command reached one parameter through. Without a
 * recorded path the command acts on the parameter value itself.
 */
function propertyPaths(
  command: CommandDraft,
  parameter: string,
  elementIndex: number | null | undefined,
): string[][] {
  const paths = new Map<string, string[]>();
  for (const binding of command.propertyPaths)
    if (
      locationKey(binding.parameter) === parameter &&
      binding.elementIndex === elementIndex
    )
      paths.set(JSON.stringify(binding.path), binding.path);
  return paths.size > 0 ? [...paths.values()] : [[]];
}

interface ParameterOwners {
  callee: Set<string>;
  constructor: Set<string>;
}

function parameterOwners(callee: FunctionDraft): ParameterOwners {
  const keys = (parameters: readonly ts.ParameterDeclaration[] = []) =>
    new Set(
      parameters.map(parameter => locationKey(locationOf(parameter, callee.sourceFile))),
    );
  const node = callee.node;
  if (ts.isSourceFile(node)) return { callee: new Set(), constructor: new Set() };
  const constructor = ts.isClassLike(node.parent)
    ? node.parent.members.find(ts.isConstructorDeclaration)
    : undefined;
  return { callee: keys(node.parameters), constructor: keys(constructor?.parameters) };
}

function locationKey(location: SourceLocation): string {
  return `${location.filePath}:${location.start.line}:${location.start.column}`;
}

function restElementIndexes(
  command: CommandDraft,
  parameter: string,
): Array<number | null | undefined> {
  const indexes = command.restElements
    .filter(item => locationKey(item.parameter) === parameter)
    .map(item => item.elementIndex);
  // One element can be reached through several property paths.
  return indexes.length > 0 ? [...new Set(indexes)] : [undefined];
}

function unknownOrigin(): ResourceOrigin {
  return { kind: 'unknown', reason: 'unresolved' };
}

function provenanceFrom(origins: ResourceOrigin[]): ResourceProvenance {
  const distinct = distinctResourceOrigins(origins);
  const unknown = distinct.filter(origin => origin.kind === 'unknown').length;
  return {
    confidence:
      unknown === distinct.length ? 'unknown' : unknown > 0 ? 'partial' : 'proven',
    origins: distinct,
  };
}

function combinedResourceDistance(
  command: CommandDraft,
  resources: ResolvedResource[],
  includeCurrent: boolean,
): Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'> {
  const distances = resources.map(resource => resource.distance);
  if (includeCurrent || distances.length === 0) distances.push(command.resourceDistance);
  return distances.reduce((worst, distance) =>
    resourceDistanceRank(distance) > resourceDistanceRank(worst) ? distance : worst,
  );
}

function worstResource(resources: ResolvedResource[]): ResolvedResource | undefined {
  return resources
    .slice()
    .sort(
      (left, right) =>
        resourceDistanceRank(right.distance) - resourceDistanceRank(left.distance),
    )[0];
}

function replaceResourceDistance(
  command: CommandDraft,
  replacement: Pick<Distance, 'declarationLine' | 'scope' | 'file' | 'folder'>,
): Distance {
  const current = command.resourceDistance;
  return {
    ...command.distance,
    declarationLine:
      command.distance.declarationLine -
      current.declarationLine +
      replacement.declarationLine,
    scope: command.distance.scope - current.scope + replacement.scope,
    file: command.distance.file - current.file + replacement.file,
    folder: command.distance.folder - current.folder + replacement.folder,
  };
}
