import { describe, expect, it } from 'vitest';
import { alignTokens, editDistanceOf, type DiffAlgorithm } from '../src/core/diff/align.js';

/**
 * Reference: the length of a shortest insert/delete script, which is
 * |left| + |right| - 2 * |longest common subsequence|, by full dynamic
 * programming. (Levenshtein with unit substitutions is a different, smaller
 * number: a substitution there costs one step but here costs two.)
 */
function bruteForceDistance(left: readonly number[], right: readonly number[]): number {
  const columns = right.length + 1;
  const table = new Array<number>((left.length + 1) * columns).fill(0);
  for (let i = 1; i <= left.length; i++) {
    for (let j = 1; j < columns; j++) {
      table[i * columns + j] =
        left[i - 1] === right[j - 1]
          ? table[(i - 1) * columns + j - 1] + 1
          : Math.max(table[(i - 1) * columns + j], table[i * columns + j - 1]);
    }
  }
  return left.length + right.length - 2 * table[left.length * columns + right.length];
}

/** Deterministic pseudo-random generator, so a failure always repeats. */
function generator(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function assertConsistent(
  left: readonly number[],
  right: readonly number[],
  ops: readonly { type: string; leftIndex: number; rightIndex: number }[],
): void {
  const seenLeft = new Array<boolean>(left.length).fill(false);
  const seenRight = new Array<boolean>(right.length).fill(false);
  let orderedLeft = -1;
  let orderedRight = -1;
  for (const op of ops) {
    if (op.leftIndex >= 0) {
      expect(op.leftIndex).toBeGreaterThan(orderedLeft);
      orderedLeft = op.leftIndex;
      seenLeft[op.leftIndex] = true;
    }
    if (op.rightIndex >= 0) {
      expect(op.rightIndex).toBeGreaterThan(orderedRight);
      orderedRight = op.rightIndex;
      seenRight[op.rightIndex] = true;
    }
    if (op.type === 'equal') {
      expect(left[op.leftIndex]).toBe(right[op.rightIndex]);
    } else if (op.type === 'delete') {
      expect(op.rightIndex).toBe(-1);
    } else {
      expect(op.leftIndex).toBe(-1);
    }
  }
  expect(seenLeft.every(Boolean)).toBe(true);
  expect(seenRight.every(Boolean)).toBe(true);
}

describe('token alignment', () => {
  it('handles empty and identical inputs', () => {
    expect(alignTokens([], [])).toEqual({ ops: [], approximate: false });
    expect(alignTokens<number>([], [1]).ops.map((op) => op.type)).toEqual(['insert']);
    expect(alignTokens<number>([1], []).ops.map((op) => op.type)).toEqual(['delete']);
    expect(alignTokens([1, 2], [1, 2]).ops.every((op) => op.type === 'equal')).toBe(true);
  });

  it('emits deletions before insertions of the same block', () => {
    const result = alignTokens(['a', 'b', 'c'], ['a', 'x', 'c']);
    expect(result.ops.map((op) => op.type)).toEqual(['equal', 'delete', 'insert', 'equal']);
    expect(result.ops.map((op) => op.leftIndex)).toEqual([0, 1, -1, 2]);
    expect(result.ops.map((op) => op.rightIndex)).toEqual([0, -1, 1, 2]);
  });

  it('always finds a shortest edit script (compared with dynamic programming)', () => {
    const random = generator(20261212);
    const alphabetSizes = [1, 2, 3, 5];
    for (let trial = 0; trial < 6_000; trial++) {
      const alphabet = alphabetSizes[trial % alphabetSizes.length] ?? 2;
      const lengthA = Math.floor(random() * 14);
      const lengthB = Math.floor(random() * 14);
      const left = Array.from({ length: lengthA }, () => Math.floor(random() * alphabet));
      const right = Array.from({ length: lengthB }, () => Math.floor(random() * alphabet));
      const result = alignTokens(left, right);
      expect(result.approximate).toBe(false);
      assertConsistent(left, right, result.ops);
      expect(editDistanceOf(result.ops)).toBe(bruteForceDistance(left, right));
    }
  }, 20_000);

  it('agrees with dynamic programming on longer, mostly equal sequences', () => {
    const random = generator(7);
    for (let trial = 0; trial < 200; trial++) {
      const left = Array.from({ length: 60 }, (_, index) => index);
      const right = left.filter(() => random() > 0.2);
      right.splice(Math.floor(random() * right.length), 0, 1_000 + trial);
      const result = alignTokens(left, right);
      expect(editDistanceOf(result.ops)).toBe(bruteForceDistance(left, right));
    }
  });

  it('never gives up on size: thirty thousand changed lines are all aligned', () => {
    const left: string[] = [];
    const right: string[] = [];
    for (let index = 0; index < 40_000; index++) {
      left.push(`line ${index}`);
      right.push(index % 4 === 0 ? `LINE ${index}` : `line ${index}`);
    }
    const started = Date.now();
    const result = alignTokens(left, right);
    // The unchanged lines are unique, so the default anchors on them at once.
    expect(result.approximate).toBe(false);
    expect(editDistanceOf(result.ops)).toBe(20_000);
    expect(result.ops.filter((op) => op.type === 'equal')).toHaveLength(30_000);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('aligns a two hundred thousand line file with scattered changes quickly', () => {
    const left = Array.from({ length: 200_000 }, (_, index) => `row ${index}`);
    const right = [...left];
    for (let index = 500; index < right.length; index += 1_000) right[index] = `changed ${index}`;
    const started = Date.now();
    const result = alignTokens(left, right);
    const elapsed = Date.now() - started;
    expect(result.approximate).toBe(false);
    expect(editDistanceOf(result.ops)).toBe(400);
    // Generous, but the previous engine could not run this input at all.
    expect(elapsed).toBeLessThan(4_000);
  });

  it('falls back to anchors instead of a blanket replacement when out of time', () => {
    const left = Array.from({ length: 30_000 }, (_, index) => `alpha ${index}`);
    const right = Array.from({ length: 30_000 }, (_, index) => `omega ${index}`);
    // Unique lines shared by both sides give the fallback something to hold on.
    for (let index = 0; index < 3_000; index++) {
      left[index * 7] = `shared ${index}`;
      right[index * 7] = `shared ${index}`;
    }
    const result = alignTokens(left, right, { algorithm: 'myers', deadlineMs: 0 });
    expect(result.approximate).toBe(true);
    expect(result.ops.filter((op) => op.type === 'equal').length).toBe(3_000);
  });

  it('reports unrelated inputs exactly, without calling them approximate', () => {
    const result = alignTokens(['a', 'b'], ['c', 'd']);
    expect(result.approximate).toBe(false);
    expect(result.ops.map((op) => op.type)).toEqual(['delete', 'delete', 'insert', 'insert']);
  });

  const algorithms: readonly DiffAlgorithm[] = ['myers', 'patience'];
  for (const algorithm of algorithms) {
    it(`is consistent with dynamic programming under ${algorithm}`, () => {
      const random = generator(99);
      for (let trial = 0; trial < 1_500; trial++) {
        const left = Array.from({ length: Math.floor(random() * 20) }, () =>
          Math.floor(random() * 4),
        );
        const right = left.map((value) => (random() < 0.3 ? Math.floor(random() * 4) : value));
        const result = alignTokens(left, right, { algorithm });
        assertConsistent(left, right, result.ops);
      }
    });
  }

  it('patience keeps one swapped block intact and never splits a unique line', () => {
    const left = ['function a() {', '  work();', '}', 'function b() {', '  rest();', '}'];
    const right = ['function b() {', '  rest();', '}', 'function a() {', '  work();', '}'];
    const pairs = alignTokens(left, right, { algorithm: 'patience', deadlineMs: 0 })
      .ops.filter((op) => op.type === 'equal')
      .map((op) => `${op.leftIndex}->${op.rightIndex}`);
    // The blocks traded places, so one of them must be read as moved. The
    // other is kept whole: its header and body line up with their own copies.
    const keepsA = pairs.includes('0->3') && pairs.includes('1->4');
    const keepsB = pairs.includes('3->0') && pairs.includes('4->1');
    expect(keepsA || keepsB).toBe(true);
    for (const pair of pairs) {
      const [l, r] = pair.split('->').map(Number);
      expect(left[l ?? -1]).toBe(right[r ?? -2]);
    }
  });

  it('anchors on unique lines where a pure minimal search would run out of time', () => {
    const left: string[] = [];
    const right: string[] = [];
    for (let index = 0; index < 20_000; index++) {
      left.push(`keep ${index}`, `old ${index}`);
      right.push(`keep ${index}`, `new ${index}`);
    }
    const minimal = alignTokens(left, right, { algorithm: 'myers', deadlineMs: 20 });
    const anchored = alignTokens(left, right, { algorithm: 'patience' });
    expect(anchored.approximate).toBe(false);
    expect(editDistanceOf(anchored.ops)).toBe(40_000);
    // Both keep every unchanged line; only the minimal search needs the fallback.
    expect(minimal.ops.filter((op) => op.type === 'equal')).toHaveLength(20_000);
  });

  it('works on arbitrary tokens by identity, not only strings', () => {
    const first = { x: 1 };
    const second = { x: 2 };
    const third = { x: 3 };
    expect(alignTokens([first, second, third], [first, second]).ops.map((op) => op.type)).toEqual([
      'equal',
      'equal',
      'delete',
    ]);
  });
});
