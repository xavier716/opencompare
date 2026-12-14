import type { AppError } from '../../domain/errors.js';
import { ok, type Result } from '../../domain/result.js';
import { isIgnoredLine, normalizeLine } from '../../domain/rules.js';
import type {
  CompiledRules,
  DiffRow,
  IntraSegment,
  TextDiff,
  TextProfile,
} from '../../domain/types.js';
import { DEFAULT_ALIGN_DEADLINE_MS, type DiffAlgorithm, alignTokens } from './align.js';
import type { EditOp } from './myers.js';

export interface TextDiffOptions {
  readonly algorithm: DiffAlgorithm;
  /** Budget of the minimal line search before patience alignment takes over. */
  readonly deadlineMs: number;
  /** Total budget for within-line highlights of the whole file. */
  readonly intraDeadlineMs: number;
  /** Report a line deleted here and inserted elsewhere as moved, not replaced. */
  readonly detectMoves: boolean;
}

/**
 * The default anchors on lines that occur once on both sides and minimises the
 * gaps between them. For ordinary inputs that is the shortest edit script; for
 * large rewrites it stays fast where a pure minimal search would time out.
 */
export const defaultTextDiffOptions: TextDiffOptions = {
  algorithm: 'patience',
  deadlineMs: DEFAULT_ALIGN_DEADLINE_MS,
  intraDeadlineMs: 1_500,
  detectMoves: true,
};

/** Deleted and inserted lines are paired by similarity up to this many comparisons. */
const PAIR_BUDGET = 40_000;
/** Below this similarity (Dice coefficient of character pairs) lines stay unpaired. */
const PAIR_THRESHOLD = 0.3;
/** A text that occurs more often than this on a side is noise, not a moved line. */
const MOVE_LIMIT = 4;
/** Lines longer than this many tokens are highlighted as a whole. */
const INTRA_TOKEN_LIMIT = 4_000;

/** Split text into logical lines, treating a trailing newline as a terminator. */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines = text.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

type MutableSegment = { kind: IntraSegment['kind']; text: string };

/**
 * Words, single Han characters, runs of blanks and single symbols. Highlighting
 * whole words reads far better than scattered single characters: a changed
 * number lights up as one token instead of a stripe of digits.
 */
const TOKEN = /[\p{Script=Han}]|[\p{L}\p{N}_$]+|\s+|./gu;

function tokensOf(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

function mergeSegments(
  ops: readonly EditOp[],
  left: readonly string[],
  right: readonly string[],
): IntraSegment[] {
  const segments: MutableSegment[] = [];
  for (const op of ops) {
    const text = op.type === 'delete' ? (left[op.leftIndex] ?? '') : (right[op.rightIndex] ?? '');
    const last = segments[segments.length - 1];
    if (last && last.kind === op.type) {
      last.text += text;
    } else {
      segments.push({ kind: op.type, text });
    }
  }
  return segments.filter((segment) => segment.text.length > 0);
}

function wholeLine(leftText: string, rightText: string): IntraSegment[] {
  return [
    { kind: 'delete', text: leftText },
    { kind: 'insert', text: rightText },
  ];
}

/** Word-level detail for a replaced line pair. */
export function intraLineDiff(
  leftText: string,
  rightText: string,
  deadline = Infinity,
): IntraSegment[] {
  if (leftText === rightText) return [{ kind: 'equal', text: leftText }];
  const left = tokensOf(leftText);
  const right = tokensOf(rightText);
  if (left.length + right.length > INTRA_TOKEN_LIMIT || Date.now() > deadline) {
    return wholeLine(leftText, rightText);
  }
  const shared = new Set(left);
  let common = false;
  for (const token of right) {
    if (shared.has(token)) {
      common = true;
      break;
    }
  }
  if (!common) return wholeLine(leftText, rightText);
  return mergeSegments(alignTokens(left, right, { deadlineMs: 100 }).ops, left, right);
}

function addCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Multiset of character pairs, or of the characters themselves for a single one. */
function characterPairs(text: string): Map<string, number> {
  const pairs = new Map<string, number>();
  const points = Array.from(text);
  if (points.length < 2) {
    for (const point of points) addCount(pairs, point);
    return pairs;
  }
  for (let index = 0; index + 1 < points.length; index++) {
    addCount(pairs, `${points[index]}${points[index + 1]}`);
  }
  return pairs;
}

/** Dice coefficient of character pairs: how much of two lines is made of the same text. */
export function lineSimilarity(left: string, right: string): number {
  if (left === right) return 1;
  if (left.length === 0 || right.length === 0) return 0;
  const leftPairs = characterPairs(left);
  const rightPairs = characterPairs(right);
  let leftCount = 0;
  let rightCount = 0;
  let shared = 0;
  for (const [pair, count] of leftPairs) {
    leftCount += count;
    const other = rightPairs.get(pair);
    if (other !== undefined) shared += Math.min(count, other);
  }
  for (const count of rightPairs.values()) rightCount += count;
  if (leftCount === 0 || rightCount === 0) return 0;
  return (2 * shared) / (leftCount + rightCount);
}

/**
 * Decide which deleted lines were edited into which inserted lines. Pairs of
 * similar lines become one replacement row with a word-level highlight; lines
 * that share nothing stay separate removals and additions, which is the truth.
 * Lines already known to have moved are left alone.
 */
function pairBySimilarity(
  deletes: readonly EditOp[],
  inserts: readonly EditOp[],
  leftLines: readonly string[],
  rightLines: readonly string[],
  movedLeft: ReadonlySet<number>,
  movedRight: ReadonlySet<number>,
): Map<number, number> {
  const rightOf = new Map<number, number>();
  if (deletes.length * inserts.length > PAIR_BUDGET) return rightOf;
  const candidates: { score: number; left: number; right: number }[] = [];
  for (let d = 0; d < deletes.length; d++) {
    if (movedLeft.has(d)) continue;
    const leftText = leftLines[deletes[d]?.leftIndex ?? -1] ?? '';
    for (let i = 0; i < inserts.length; i++) {
      if (movedRight.has(i)) continue;
      const score = lineSimilarity(leftText, rightLines[inserts[i]?.rightIndex ?? -1] ?? '');
      if (score >= PAIR_THRESHOLD) candidates.push({ score, left: d, right: i });
    }
  }
  candidates.sort((x, y) => y.score - x.score || x.left - y.left || x.right - y.right);
  const leftTaken = new Set<number>();
  const rightTaken = new Set<number>();
  for (const candidate of candidates) {
    if (leftTaken.has(candidate.left) || rightTaken.has(candidate.right)) continue;
    leftTaken.add(candidate.left);
    rightTaken.add(candidate.right);
    rightOf.set(candidate.left, candidate.right);
  }
  return rightOf;
}

/**
 * Compare two texts into display-ready rows. Ignore rules affect equality only;
 * rows always retain the original text for rendering.
 */
export function diffText(
  leftText: string,
  rightText: string,
  rules: CompiledRules,
  options: Partial<TextDiffOptions> = {},
): Result<TextDiff, AppError> {
  const resolved: TextDiffOptions = { ...defaultTextDiffOptions, ...options };
  const leftLines = splitLines(leftText);
  const rightLines = splitLines(rightText);
  const leftKeys = leftLines.map((line, index) => normalizeLine(line, rules, index + 1));
  const rightKeys = rightLines.map((line, index) => normalizeLine(line, rules, index + 1));

  const alignment = alignTokens(leftKeys, rightKeys, {
    algorithm: resolved.algorithm,
    deadlineMs: resolved.deadlineMs,
  });
  const rows: DiffRow[] = [];
  const pendingDeletes: EditOp[] = [];
  const pendingInserts: EditOp[] = [];
  const intraDeadline = Date.now() + resolved.intraDeadlineMs;
  let moved = 0;

  const ignored = (line: number): boolean => isIgnoredLine(line, rules);

  // A line removed in one block and added in another with the same comparison
  // key moved. The two blocks can be far apart, so this is decided once for
  // the whole file rather than inside a single block.
  const moveTarget = new Map<number, number>();
  const moveSource = new Map<number, number>();
  if (resolved.detectMoves) {
    const countLeft = new Map<string, number>();
    const countRight = new Map<string, number>();
    for (const op of alignment.ops) {
      if (op.type === 'delete') addCount(countLeft, leftKeys[op.leftIndex] ?? '');
      else if (op.type === 'insert') addCount(countRight, rightKeys[op.rightIndex] ?? '');
    }
    const queue = new Map<string, number[]>();
    for (const op of alignment.ops) {
      if (op.type !== 'insert') continue;
      const key = rightKeys[op.rightIndex] ?? '';
      if (key === '') continue;
      const bucket = queue.get(key);
      if (bucket) bucket.push(op.rightIndex);
      else queue.set(key, [op.rightIndex]);
    }
    for (const op of alignment.ops) {
      if (op.type !== 'delete') continue;
      const key = leftKeys[op.leftIndex] ?? '';
      if (key === '') continue;
      if ((countLeft.get(key) ?? 0) > MOVE_LIMIT || (countRight.get(key) ?? 0) > MOVE_LIMIT) {
        continue;
      }
      const target = queue.get(key)?.shift();
      if (target === undefined) continue;
      moveTarget.set(op.leftIndex, target);
      moveSource.set(target, op.leftIndex);
    }
  }

  /** Lay out one block of deletions and insertions between two equal runs. */
  const emitBlock = (deletes: readonly EditOp[], inserts: readonly EditOp[]): void => {
    // A line known to have moved is never also presented as an edited line,
    // wherever its other copy ended up.
    const movedDeletes = new Set<number>();
    for (const [index, deleted] of deletes.entries()) {
      if (moveTarget.has(deleted.leftIndex)) movedDeletes.add(index);
    }
    const movedInserts = new Set<number>();
    for (const [index, inserted] of inserts.entries()) {
      if (moveSource.has(inserted.rightIndex)) movedInserts.add(index);
    }

    const rightOf = pairBySimilarity(
      deletes,
      inserts,
      leftLines,
      rightLines,
      movedDeletes,
      movedInserts,
    );
    const pairedInserts = new Set(rightOf.values());

    for (const [index, deleted] of deletes.entries()) {
      const leftLine = deleted.leftIndex + 1;
      const leftTextValue = leftLines[deleted.leftIndex] ?? '';
      const dim = ignored(leftLine);
      const target = moveTarget.get(deleted.leftIndex);
      const paired = rightOf.get(index);
      if (target === undefined && paired !== undefined) {
        const inserted = inserts[paired];
        if (!inserted) continue;
        const rightLine = inserted.rightIndex + 1;
        const rightTextValue = rightLines[inserted.rightIndex] ?? '';
        rows.push({
          kind: 'replace',
          leftLine,
          rightLine,
          leftText: leftTextValue,
          rightText: rightTextValue,
          intra: intraLineDiff(leftTextValue, rightTextValue, intraDeadline),
          ...(dim || ignored(rightLine) ? { ignored: true } : {}),
        });
        continue;
      }
      rows.push({
        kind: 'delete',
        leftLine,
        rightLine: null,
        leftText: leftTextValue,
        rightText: null,
        ...(target !== undefined ? { moved: target + 1 } : {}),
        ...(dim ? { ignored: true } : {}),
      });
    }
    for (const [index, inserted] of inserts.entries()) {
      const source = moveSource.get(inserted.rightIndex);
      if (source !== undefined) moved += 1;
      if (pairedInserts.has(index)) continue;
      const rightLine = inserted.rightIndex + 1;
      const dim = ignored(rightLine);
      rows.push({
        kind: 'insert',
        leftLine: null,
        rightLine,
        leftText: null,
        rightText: rightLines[inserted.rightIndex] ?? '',
        ...(source !== undefined ? { moved: source + 1 } : {}),
        ...(dim ? { ignored: true } : {}),
      });
    }
  };

  for (const op of alignment.ops) {
    if (op.type === 'equal') {
      emitBlock(pendingDeletes, pendingInserts);
      pendingDeletes.length = 0;
      pendingInserts.length = 0;
      const dim = ignored(op.leftIndex + 1) || ignored(op.rightIndex + 1);
      rows.push({
        kind: 'equal',
        leftLine: op.leftIndex + 1,
        rightLine: op.rightIndex + 1,
        leftText: leftLines[op.leftIndex] ?? '',
        rightText: rightLines[op.rightIndex] ?? '',
        ...(dim ? { ignored: true } : {}),
      });
    } else if (op.type === 'delete') {
      pendingDeletes.push(op);
    } else {
      pendingInserts.push(op);
    }
  }
  emitBlock(pendingDeletes, pendingInserts);

  // A moved line exists on both sides, so it is neither lost nor newly added.
  const counts: Record<DiffRow['kind'], number> = { equal: 0, delete: 0, insert: 0, replace: 0 };
  for (const row of rows) if (row.moved === undefined) counts[row.kind] += 1;

  return ok({
    rows,
    stats: {
      equal: counts.equal,
      inserted: counts.insert,
      deleted: counts.delete,
      replaced: counts.replace,
      moved,
    },
    approximate: alignment.approximate,
  });
}

/** Attach what is known about the two inputs to an existing comparison. */
export function withProfiles(
  diff: TextDiff,
  left: TextProfile,
  right: TextProfile,
  mode: 'text' | 'structured' = 'text',
  canStructure?: boolean,
): TextDiff {
  return {
    ...diff,
    profile: { left, right },
    mode,
    ...(canStructure !== undefined ? { canStructure } : {}),
  };
}
