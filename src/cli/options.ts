import { formatError, validationError, type AppError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import {
  compareOptionsFrom,
  defaultComparisonRules,
  defaultFilterOptions,
} from '../domain/rules.js';
import type {
  CompareOptions,
  ComparisonRules,
  ContentCriterion,
  DiffAlgorithm,
  FilterOptions,
  TextViewMode,
  TextViewOptions,
  WhitespaceMode,
} from '../domain/types.js';

export interface CommonFlags {
  readonly json?: boolean;
  readonly ignoreCase?: boolean;
  readonly ignoreBlankLines?: boolean;
  readonly whitespace?: string;
  readonly ignoreLine?: string[];
  readonly ignoreComment?: string[];
  readonly include?: string[];
  readonly exclude?: string[];
  readonly maxDepth?: string;
  readonly followSymlinks?: boolean;
  readonly criterion?: string;
  readonly timeTolerance?: string;
  readonly ignoreTimeShift?: boolean;
  /** Set to false by `--no-renames`. */
  readonly renames?: boolean;
}

export interface DiffFlags extends CommonFlags {
  readonly algorithm?: string;
  /** Set to false by `--no-moves`. */
  readonly moves?: boolean;
  readonly view?: string;
  readonly structureMode?: string;
  readonly arrayKey?: string;
}

export const ALGORITHMS = ['patience', 'myers'] as const;
export const VIEWS = ['text', 'structured'] as const;
export const STRUCTURE_MODES = ['semantic', 'ordered'] as const;

export function rulesFrom(flags: CommonFlags): ComparisonRules {
  const whitespace: WhitespaceMode = isWhitespaceMode(flags.whitespace)
    ? flags.whitespace
    : defaultComparisonRules.whitespace;
  return {
    ...defaultComparisonRules,
    ignoreCase: flags.ignoreCase === true,
    ignoreBlankLines: flags.ignoreBlankLines === true,
    whitespace,
    ignoreLines: flags.ignoreLine ?? [],
    ignoreComments: flags.ignoreComment ?? [],
  };
}

function isWhitespaceMode(value: string | undefined): value is WhitespaceMode {
  return value === 'none' || value === 'trim' || value === 'collapse' || value === 'all';
}

/**
 * Folder comparison options from command flags, through the same reading of
 * loose values the local API uses. An unknown `--criterion` is reported by the
 * command; here it simply falls back to the default.
 */
export function compareOptionsFromFlags(flags: CommonFlags): CompareOptions {
  return compareOptionsFrom({
    criterion: flags.criterion,
    include: flags.include,
    exclude: flags.exclude,
    maxDepth: flags.maxDepth,
    followSymlinks: flags.followSymlinks,
    timeTolerance: flags.timeTolerance,
    ignoreTimeShift: flags.ignoreTimeShift,
    detectRenames: flags.renames !== false,
  });
}

/** Options of the text view from command flags, with unknown values rejected. */
export function viewOptionsFromFlags(flags: DiffFlags): Result<TextViewOptions, AppError> {
  if (flags.algorithm !== undefined && !ALGORITHMS.includes(flags.algorithm as DiffAlgorithm)) {
    return err(
      validationError('algorithm', `未知的算法: ${flags.algorithm}（可选 patience | myers）`),
    );
  }
  if (flags.view !== undefined && !VIEWS.includes(flags.view as TextViewMode)) {
    return err(validationError('view', `未知的视图: ${flags.view}（可选 text | structured）`));
  }
  if (
    flags.structureMode !== undefined &&
    !STRUCTURE_MODES.includes(flags.structureMode as 'semantic' | 'ordered')
  ) {
    return err(
      validationError(
        'structureMode',
        `未知的结构模式: ${flags.structureMode}（可选 semantic | ordered）`,
      ),
    );
  }
  return ok({
    ...(flags.algorithm ? { algorithm: flags.algorithm as DiffAlgorithm } : {}),
    ...(flags.view ? { view: flags.view as TextViewMode } : {}),
    ...(flags.structureMode
      ? { structureMode: flags.structureMode as 'semantic' | 'ordered' }
      : {}),
    ...(flags.arrayKey ? { arrayKey: flags.arrayKey } : {}),
    detectMoves: flags.moves !== false,
  });
}

export function filtersFrom(flags: CommonFlags): FilterOptions {
  const parsed = flags.maxDepth === undefined ? undefined : Number(flags.maxDepth);
  return {
    ...defaultFilterOptions,
    include: flags.include ?? [],
    exclude: flags.exclude ?? [],
    followSymlinks: flags.followSymlinks === true,
    maxDepth:
      parsed !== undefined && Number.isInteger(parsed) && parsed >= 0
        ? parsed
        : defaultFilterOptions.maxDepth,
  };
}

export function criterionFrom(flags: CommonFlags): ContentCriterion | undefined {
  const value = flags.criterion;
  if (value === 'sha256' || value === 'size' || value === 'mtime' || value === 'sizeAndMtime') {
    return value;
  }
  return undefined;
}

/**
 * Parse a comma-separated list of column indexes ("0", "0,2"). An absent or
 * blank option means "none": it must never degrade into a single 0, because
 * `Number('')` is 0.
 */
export function indexesFrom(value: unknown): number[] {
  if (value === undefined || value === null) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim())
    .filter((item) => /^\d+$/.test(item))
    .map(Number);
}

export function emit<T>(
  result: Result<T, AppError>,
  json: boolean,
  render: (value: T) => void,
): void {
  if (!result.ok) {
    if (json) console.error(JSON.stringify({ ok: false, error: result.error }));
    else console.error(formatError(result.error));
    process.exitCode = 2;
    return;
  }
  if (json) console.log(JSON.stringify({ ok: true, value: result.value }, null, 2));
  else render(result.value);
}
