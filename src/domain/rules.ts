import type { AppError } from './errors.js';
import { validationError } from './errors.js';
import { err, ok, type Result } from './result.js';
import type {
  CompiledRules,
  CompareOptions,
  ComparisonRules,
  ContentCriterion,
  FilterOptions,
  SyncOptions,
} from './types.js';

export const defaultComparisonRules: ComparisonRules = {
  ignoreCase: false,
  whitespace: 'none',
  ignoreBlankLines: false,
  ignoreLines: [],
  ignoreComments: [],
  ignoredRanges: [],
};

export const defaultFilterOptions: FilterOptions = {
  include: [],
  exclude: [],
  caseSensitive: false,
  maxDepth: 64,
  followSymlinks: false,
};

export const defaultCompareOptions: CompareOptions = {
  filters: defaultFilterOptions,
  criterion: 'sha256',
  concurrency: 8,
  timeToleranceMs: 0,
  ignoreTimeShift: false,
  detectRenames: true,
};

export const defaultSyncOptions: SyncOptions = {
  direction: 'leftToRight',
  mirror: false,
  overwriteModified: true,
};

function isContentCriterion(value: unknown): value is ContentCriterion {
  return value === 'size' || value === 'mtime' || value === 'sizeAndMtime' || value === 'sha256';
}

function listOf(value: unknown): string[] {
  const items = Array.isArray(value) ? value.map(String) : String(value ?? '').split(',');
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
}

function isTrue(value: unknown): boolean {
  return value === true || value === 'true';
}

/**
 * Comparison options from loose request values (a query string, a JSON body
 * or command flags). Values that are absent or malformed fall back to the
 * defaults instead of failing, so one bad field never hides the comparison.
 */
export function compareOptionsFrom(source: Record<string, unknown>): CompareOptions {
  const criterion = source.criterion;
  const rawDepth = source.maxDepth;
  const depth =
    rawDepth === '' || rawDepth === undefined || rawDepth === null ? NaN : Number(rawDepth);
  const rawTolerance = source.timeTolerance;
  const seconds = rawTolerance === undefined || rawTolerance === null ? NaN : Number(rawTolerance);
  return {
    ...defaultCompareOptions,
    filters: {
      ...defaultFilterOptions,
      include: listOf(source.include),
      exclude: listOf(source.exclude),
      caseSensitive: isTrue(source.caseSensitive),
      followSymlinks: isTrue(source.followSymlinks),
      ...(Number.isInteger(depth) && depth >= 0 && depth <= 256 ? { maxDepth: depth } : {}),
    },
    ...(isContentCriterion(criterion) ? { criterion } : {}),
    ...(Number.isFinite(seconds) && seconds >= 0
      ? { timeToleranceMs: Math.round(seconds * 1000) }
      : {}),
    ignoreTimeShift: isTrue(source.ignoreTimeShift),
    detectRenames: source.detectRenames !== false && source.detectRenames !== 'false',
  };
}

/** Validate and precompile regex rules once, at the system boundary. */
export function compileRules(rules: ComparisonRules): Result<CompiledRules, AppError> {
  const compiled: RegExp[] = [];
  for (const [index, pattern] of rules.ignoreLines.entries()) {
    try {
      compiled.push(new RegExp(pattern));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      return err(validationError(`ignoreLines[${index}]`, message));
    }
  }
  for (const [index, range] of rules.ignoredRanges.entries()) {
    if (range.start < 1 || range.end < range.start) {
      return err(validationError(`ignoredRanges[${index}]`, 'expected 1 <= start <= end'));
    }
  }
  return ok({ ...rules, compiledIgnoreLines: compiled });
}

/** Normalize a line for equality checks only. Display always uses the original text. */
export function normalizeLine(line: string, rules: CompiledRules, lineNumber: number): string {
  let value = line.replace(/\r$/, '');
  if (rules.ignoreComments.length > 0) {
    const trimmed = value.trimStart();
    if (rules.ignoreComments.some((prefix) => prefix.length > 0 && trimmed.startsWith(prefix))) {
      value = '';
    }
  }
  if (rules.compiledIgnoreLines.some((pattern) => pattern.test(value))) value = '';
  switch (rules.whitespace) {
    case 'none':
      break;
    case 'trim':
      value = value.trim();
      break;
    case 'collapse':
      value = value.replace(/\s+/g, ' ').trim();
      break;
    case 'all':
      value = value.replace(/\s+/g, '');
      break;
  }
  if (rules.ignoreBlankLines && value.trim() === '') value = '';
  if (rules.ignoreCase) value = value.toLowerCase();
  if (isIgnoredLine(lineNumber, rules)) value = '';
  return value;
}

export function isIgnoredLine(lineNumber: number, rules: CompiledRules): boolean {
  return rules.ignoredRanges.some((range) => lineNumber >= range.start && lineNumber <= range.end);
}
