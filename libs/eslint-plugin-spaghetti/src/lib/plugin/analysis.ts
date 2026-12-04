import {
  analyzeProgram,
  AnalysisOptions,
  defaultScoring,
  FileAnalysis,
} from '@state-adapt/spaghetti-core';
import { Rule } from 'eslint';
import { RuleOptions } from './types';
import { commandPolicy } from './policy';
import { numberOption } from './reporting';

const cacheByProgram = new WeakMap<object, Map<string, FileAnalysis[]>>();

function analysisOptions(options: RuleOptions): AnalysisOptions {
  const builtIns = options['builtInRecognizers'];
  const policy = commandPolicy(options);
  return {
    ...(options.apis ? { apis: options.apis } : {}),
    ...(options.libraryResults ? { libraryResults: options.libraryResults } : {}),
    ...(Array.isArray(builtIns)
      ? { builtInRecognizers: builtIns as AnalysisOptions['builtInRecognizers'] }
      : {}),
    ...(typeof options['maxCallDepth'] === 'number'
      ? { maxCallDepth: options['maxCallDepth'] }
      : {}),
    ...(typeof options['maxCommandsPerFunction'] === 'number'
      ? { maxCommandsPerFunction: options['maxCommandsPerFunction'] }
      : {}),
    crossFileAnalysis: options['crossFileAnalysis'] !== false,
    maxCallBoundaryScore: policy.maxScore,
    scoring: {
      ...defaultScoring,
      globalPenalty: numberOption(options, 'globalPenalty', defaultScoring.globalPenalty),
      unknownPenalty: numberOption(
        options,
        'unknownPenalty',
        defaultScoring.unknownPenalty,
      ),
      declarationLineDistanceWeight: numberOption(
        options,
        'declarationLineDistanceWeight',
        defaultScoring.declarationLineDistanceWeight,
      ),
      scopeCrossingWeight: numberOption(
        options,
        'scopeWeight',
        defaultScoring.scopeCrossingWeight,
      ),
      fileCrossingWeight: numberOption(
        options,
        'fileWeight',
        defaultScoring.fileCrossingWeight,
      ),
      folderCrossingWeight: numberOption(
        options,
        'folderWeight',
        defaultScoring.folderCrossingWeight,
      ),
    },
  };
}

export function analysisForLintFile(
  source: Rule.RuleContext['sourceCode'],
  fileName: string,
  options: RuleOptions,
): FileAnalysis {
  const parserServices = source.parserServices as
    | { program?: { getSourceFiles(): unknown[] } }
    | undefined;
  const program = parserServices?.program;
  if (!program)
    throw new Error(
      'eslint-plugin-spaghetti requires type-aware parser services. Configure @typescript-eslint/parser with parserOptions.project.',
    );

  const configured = analysisOptions(options);
  const cacheKey = JSON.stringify(configured);
  let cache = cacheByProgram.get(program);
  if (!cache) {
    cache = new Map();
    cacheByProgram.set(program, cache);
  }
  let files = cache.get(cacheKey);
  if (!files) {
    files = analyzeProgram(program as never, configured).files;
    cache.set(cacheKey, files);
  }
  const normalized = fileName.replace(/\\/g, '/');
  const match = files.find(file => file.filePath.replace(/\\/g, '/') === normalized);
  if (!match)
    throw new Error(
      `eslint-plugin-spaghetti could not find ${fileName} in the configured TypeScript project.`,
    );
  return match;
}
