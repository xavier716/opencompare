import { describe, expect, it } from 'vitest';
import { editDistanceOf } from '../src/core/diff/align.js';
import { myersDiff } from '../src/core/diff/myers.js';
import { diffBinary, hexDump } from '../src/core/diff/binaryDiff.js';
import { diffText, splitLines } from '../src/core/diff/textDiff.js';
import { compileRules, defaultComparisonRules } from '../src/domain/rules.js';

const rules = (overrides: Partial<typeof defaultComparisonRules> = {}) => {
  const compiled = compileRules({ ...defaultComparisonRules, ...overrides });
  if (!compiled.ok) throw new Error('bad rules');
  return compiled.value;
};

describe('Myers diff', () => {
  it('recognizes identical sequences', () => {
    const result = myersDiff(['a', 'b', 'c'], ['a', 'b', 'c']);
    expect(result.approximate).toBe(false);
    expect(result.ops.map((op) => op.type)).toEqual(['equal', 'equal', 'equal']);
  });

  it('finds a minimal edit script', () => {
    const result = myersDiff(['a', 'b', 'c'], ['a', 'x', 'c']);
    expect(result.ops.map((op) => op.type)).toEqual(['equal', 'delete', 'insert', 'equal']);
    expect(result.ops.map((op) => op.leftIndex)).toEqual([0, 1, -1, 2]);
    expect(result.ops.map((op) => op.rightIndex)).toEqual([0, -1, 1, 2]);
  });

  it('handles empty inputs', () => {
    expect(myersDiff([], ['a']).ops.map((op) => op.type)).toEqual(['insert']);
    expect(myersDiff(['a'], []).ops.map((op) => op.type)).toEqual(['delete']);
  });

  it('is exact on inputs far beyond any edit budget', () => {
    const left = Array.from({ length: 30_000 }, (_, index) => `l ${index}`);
    const right = left.filter((_, index) => index % 3 !== 0);
    // This asserts exactness, not speed. Coverage instrumentation can push a
    // 30k-row run past the ordinary deadline, which would test degradation
    // instead; give the search a budget large enough that it is not the subject.
    const result = myersDiff(left, right, { deadlineMs: 60_000 });
    expect(result.approximate).toBe(false);
    expect(result.ops.filter((op) => op.type === 'delete')).toHaveLength(10_000);
    expect(result.ops.filter((op) => op.type === 'insert')).toHaveLength(0);
    // V8 coverage instrumentation makes this large input several times slower.
  }, 60_000);

  it('keeps aligning by anchors when the minimal search is given no time', () => {
    const left = Array.from({ length: 5_000 }, (_, index) => `l ${index}`);
    const right = Array.from({ length: 5_000 }, (_, index) => `r ${index}`);
    const result = myersDiff(left, right, { deadlineMs: 0 });
    expect(result.approximate).toBe(false);
    expect(editDistanceOf(result.ops)).toBe(10_000);
  });
});

describe('text diff', () => {
  it('splits lines without a trailing empty line', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('')).toEqual([]);
  });

  it('reports equal files without changes', () => {
    const result = diffText('a\nb', 'a\nb', rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stats).toEqual({
      equal: 2,
      inserted: 0,
      deleted: 0,
      replaced: 0,
      moved: 0,
    });
  });

  it('pairs replacements and provides intra-line segments', () => {
    const result = diffText('hello world\n', 'hello there\n', rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const replaced = result.value.rows.filter((row) => row.kind === 'replace');
    expect(replaced).toHaveLength(1);
    expect(replaced[0]?.leftLine).toBe(1);
    expect(replaced[0]?.rightLine).toBe(1);
    expect(replaced[0]?.intra?.some((segment) => segment.kind === 'equal')).toBe(true);
    expect(replaced[0]?.intra?.some((segment) => segment.kind === 'delete')).toBe(true);
  });

  it('highlights whole words rather than scattered characters', () => {
    const result = diffText('total = 1200\n', 'total = 1300\n', rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const intra = result.value.rows[0]?.intra ?? [];
    // The unchanged part stays one unbroken segment; the number is one token.
    expect(intra).toEqual([
      { kind: 'equal', text: 'total = ' },
      { kind: 'delete', text: '1200' },
      { kind: 'insert', text: '1300' },
    ]);
  });

  it('does not call unrelated lines a replacement of each other', () => {
    const result = diffText('import os\n', 'def main():\n', rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows.map((row) => row.kind)).toEqual(['delete', 'insert']);
    expect(result.value.stats.replaced).toBe(0);
  });

  it('reports a line that changed position as moved, not lost and newly added', () => {
    const result = diffText('start\nalpha\nomega\nend\n', 'start\nomega\nalpha\nend\n', rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const moved = result.value.rows.filter((row) => row.moved !== undefined);
    expect(moved.map((row) => [row.kind, row.leftLine, row.rightLine, row.moved])).toEqual([
      ['delete', 2, null, 3],
      ['insert', null, 3, 2],
    ]);
    // start, omega and end line up; alpha alone is the line that changed place.
    expect(result.value.stats).toEqual({
      equal: 3,
      inserted: 0,
      deleted: 0,
      replaced: 0,
      moved: 1,
    });
  });

  it('can switch move detection off', () => {
    const result = diffText('start\nalpha\nomega\nend\n', 'start\nomega\nalpha\nend\n', rules(), {
      detectMoves: false,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stats.moved).toBe(0);
    expect(result.value.rows.some((row) => row.moved !== undefined)).toBe(false);
  });

  it('aligns a large file completely', () => {
    const left = Array.from({ length: 60_000 }, (_, index) => `line ${index}`).join('\n');
    const right = Array.from({ length: 60_000 }, (_, index) =>
      index % 7 === 0 ? `edited ${index}` : `line ${index}`,
    ).join('\n');
    const result = diffText(left, right, rules());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.approximate).toBe(false);
    const changed = Math.ceil(60_000 / 7);
    expect(result.value.stats.equal).toBe(60_000 - changed);
    // Every line of both files appears exactly once, whether or not a changed
    // line was similar enough to its counterpart to share a row.
    expect(result.value.rows.filter((row) => row.leftLine !== null)).toHaveLength(60_000);
    expect(result.value.rows.filter((row) => row.rightLine !== null)).toHaveLength(60_000);
    expect(result.value.rows).toHaveLength(60_000 + changed - result.value.stats.replaced);
  });

  it('applies ignore rules to equality but preserves display text', () => {
    const result = diffText(
      'Hello  World\n',
      'hello world\n',
      rules({ ignoreCase: true, whitespace: 'collapse' }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stats.replaced).toBe(0);
    expect(result.value.rows[0]?.leftText).toBe('Hello  World');
  });

  it('ignores lines by regular expression', () => {
    const result = diffText('keep\n# old\n', 'keep\n# new\n', rules({ ignoreLines: ['^#'] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stats.equal).toBe(2);
  });

  it('marks manually ignored line ranges', () => {
    const result = diffText('a\nb', 'a\nc', rules({ ignoredRanges: [{ start: 2, end: 2 }] }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows.some((row) => row.ignored === true)).toBe(true);
  });

  it('rejects invalid ignore patterns', () => {
    const compiled = compileRules({ ...defaultComparisonRules, ignoreLines: ['['] });
    expect(compiled.ok).toBe(false);
  });
});

describe('binary diff', () => {
  it('aligns a modified byte range between identical prefixes and suffixes', () => {
    const result = diffBinary(new Uint8Array([1, 2, 3, 4, 5]), new Uint8Array([1, 2, 9, 4, 5]));
    expect(result.regions).toEqual([
      { status: 'equal', leftOffset: 0, rightOffset: 0, length: 2 },
      { status: 'modified', leftOffset: 2, rightOffset: 2, length: 1 },
      { status: 'equal', leftOffset: 3, rightOffset: 3, length: 2 },
    ]);
  });

  it('matches repeated blocks by fingerprint', () => {
    const left = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const right = new Uint8Array([9, 9, 4, 5, 6, 7]);
    const result = diffBinary(left, right);
    expect(
      result.regions.find((region) => region.status === 'equal' && region.length === 4),
    ).toBeDefined();
  });

  it('renders a hex dump with ASCII column', () => {
    const lines = hexDump(new Uint8Array([0x41, 0x42, 0xff]), 0, 3);
    expect(lines[0]).toContain('41 42 ff');
    expect(lines[0]).toContain('|AB.|');
  });
});
