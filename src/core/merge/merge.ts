import { normalizeLine } from '../../domain/rules.js';
import type { CompiledRules, MergeChunk, MergeResult } from '../../domain/types.js';
import { myersDiff, type EditOp } from '../diff/myers.js';
import { splitLines } from '../diff/textDiff.js';

interface Range {
  start: number;
  end: number;
  replacement: string[];
}

function keys(lines: readonly string[], rules?: CompiledRules): string[] {
  return rules ? lines.map((line, index) => normalizeLine(line, rules, index + 1)) : [...lines];
}

/** Convert an edit script into base-anchored change ranges. */
function rangesFrom(side: readonly string[], ops: readonly EditOp[]): Range[] {
  const ranges: Range[] = [];
  let cursor = 0;
  let index = 0;
  while (index < ops.length) {
    const op = ops[index]!;
    if (op.type === 'equal') {
      cursor = op.leftIndex + 1;
      index++;
      continue;
    }
    let start = op.leftIndex >= 0 ? op.leftIndex : cursor;
    let end = start;
    const replacement: string[] = [];
    while (index < ops.length && ops[index]!.type !== 'equal') {
      const current = ops[index]!;
      if (current.type === 'delete') {
        end = Math.max(end, current.leftIndex + 1);
      } else {
        replacement.push(side[current.rightIndex] ?? '');
      }
      index++;
    }
    start = Math.min(start, cursor);
    end = Math.max(end, start);
    ranges.push({ start, end, replacement });
    cursor = end;
  }
  return ranges;
}

function projectSide(
  base: readonly string[],
  ranges: readonly Range[],
  start: number,
  end: number,
): string[] {
  const output: string[] = [];
  let cursor = start;
  for (const range of ranges) {
    if (range.end < start || range.start > end) continue;
    const rangeStart = Math.max(range.start, start);
    const rangeEnd = Math.min(range.end, end);
    output.push(...base.slice(cursor, rangeStart));
    if (range.start >= start && range.end <= end) output.push(...range.replacement);
    cursor = Math.max(cursor, rangeEnd);
  }
  output.push(...base.slice(cursor, end));
  return output;
}

function equalLines(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((line, index) => line === right[index]);
}

function withMarkers(left: readonly string[], right: readonly string[]): string[] {
  return ['<<<<<<< left', ...left, '=======', ...right, '>>>>>>> right'];
}

function assemble(chunks: readonly MergeChunk[]): MergeResult {
  const output: string[] = [];
  let conflicts = 0;
  for (const chunk of chunks) {
    switch (chunk.kind) {
      case 'stable':
        output.push(...chunk.leftLines);
        break;
      case 'left':
        output.push(...chunk.leftLines);
        break;
      case 'right':
        output.push(...chunk.rightLines);
        break;
      case 'conflict':
        conflicts++;
        output.push(...withMarkers(chunk.leftLines, chunk.rightLines));
        break;
    }
  }
  return { chunks, output, conflicts };
}

/**
 * Diff3-style three-way merge. Changes that touch overlapping base ranges are
 * reported as conflicts; all other changes are applied automatically.
 */
export function mergeThreeWay(
  baseText: string,
  leftText: string,
  rightText: string,
  rules?: CompiledRules,
): MergeResult {
  const base = splitLines(baseText);
  const left = splitLines(leftText);
  const right = splitLines(rightText);
  const leftRanges = rangesFrom(left, myersDiff(keys(base, rules), keys(left, rules)).ops);
  const rightRanges = rangesFrom(right, myersDiff(keys(base, rules), keys(right, rules)).ops);

  const allRanges = [
    ...leftRanges.map((range) => ({ range, side: 'left' as const })),
    ...rightRanges.map((range) => ({ range, side: 'right' as const })),
  ].sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);

  interface Group {
    start: number;
    end: number;
    left: Range[];
    right: Range[];
  }
  const groups: Group[] = [];
  for (const item of allRanges) {
    const last = groups[groups.length - 1];
    if (last && item.range.start < last.end) {
      last.end = Math.max(last.end, item.range.end);
      last[item.side].push(item.range);
    } else {
      groups.push({
        start: item.range.start,
        end: item.range.end,
        left: item.side === 'left' ? [item.range] : [],
        right: item.side === 'right' ? [item.range] : [],
      });
    }
  }

  const chunks: MergeChunk[] = [];
  let cursor = 0;
  const emitStable = (end: number): void => {
    if (end <= cursor) return;
    const span = base.slice(cursor, end);
    chunks.push({ kind: 'stable', baseLines: span, leftLines: span, rightLines: span });
    cursor = end;
  };

  for (const group of groups) {
    emitStable(group.start);
    const leftLines = projectSide(base, group.left, group.start, group.end);
    const rightLines = projectSide(base, group.right, group.start, group.end);
    let kind: MergeChunk['kind'];
    if (equalLines(leftLines, rightLines)) kind = 'stable';
    else if (group.right.length === 0) kind = 'left';
    else if (group.left.length === 0) kind = 'right';
    else kind = 'conflict';
    chunks.push({ kind, baseLines: base.slice(group.start, group.end), leftLines, rightLines });
    cursor = Math.max(cursor, group.end);
  }
  emitStable(base.length);

  return assemble(chunks);
}

export type TwoWayPreference = 'left' | 'right' | 'manual';

/** Two-way merge with an explicit preference for every changed region. */
export function mergeTwoWay(
  leftText: string,
  rightText: string,
  preference: TwoWayPreference = 'manual',
): MergeResult {
  const left = splitLines(leftText);
  const right = splitLines(rightText);
  const ops = myersDiff(left, right).ops;
  const chunks: MergeChunk[] = [];
  const stable: string[] = [];
  const flushStable = (): void => {
    if (stable.length === 0) return;
    const lines = [...stable];
    chunks.push({ kind: 'stable', baseLines: lines, leftLines: lines, rightLines: lines });
    stable.length = 0;
  };
  let cursor = 0;
  let index = 0;

  while (index < ops.length) {
    const op = ops[index]!;
    if (op.type === 'equal') {
      stable.push(left[op.leftIndex] ?? '');
      cursor = op.leftIndex + 1;
      index++;
      continue;
    }
    flushStable();
    const start = cursor;
    const leftLines: string[] = [];
    const rightLines: string[] = [];
    while (index < ops.length && ops[index]!.type !== 'equal') {
      const current = ops[index]!;
      if (current.type === 'delete') leftLines.push(left[current.leftIndex] ?? '');
      else rightLines.push(right[current.rightIndex] ?? '');
      index++;
    }
    const end = start + leftLines.length;
    let kind: MergeChunk['kind'];
    if (preference === 'left') kind = 'left';
    else if (preference === 'right') kind = 'right';
    else kind = 'conflict';
    chunks.push({
      kind,
      baseLines: left.slice(start, end),
      leftLines,
      rightLines,
    });
    cursor = end;
  }
  flushStable();
  if (chunks.length === 0) {
    return { chunks: [], output: [...right], conflicts: 0 };
  }
  return assemble(chunks);
}
