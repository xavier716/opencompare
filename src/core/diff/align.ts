import type { DiffAlgorithm } from '../../domain/types.js';
import type { EditOp, MyersResult } from './myers.js';

/**
 * Token alignment: the one place that decides which lines of two files line up.
 *
 * The previous engine kept a full trace of Myers' algorithm and gave up after
 * twenty thousand tokens, reporting the whole input as "everything deleted,
 * everything inserted". For files above a few thousand differing lines that is
 * not a comparison. This implementation:
 *
 * - compares integer fingerprints instead of strings, so equality is one
 *   machine word and memory stays proportional to the input;
 * - uses the linear-space variant (middle-snake bisection), so there is no
 *   edit budget to exhaust;
 * - gives up only on *time*: a pathological input then falls back to patience
 *   alignment, which always finishes and still lines the files up.
 */

export type { DiffAlgorithm };

export interface AlignOptions {
  /**
   * `myers` finds a shortest edit script. `patience` first anchors on lines
   * that occur exactly once on both sides, which keeps repeated lines such as
   * a lone `}` from being matched across unrelated blocks, then refines the
   * gaps between anchors.
   */
  readonly algorithm?: DiffAlgorithm;
  /** Wall-clock budget for the minimal search; the patience fallback is free. */
  readonly deadlineMs?: number;
}

export interface AlignResult {
  readonly ops: readonly EditOp[];
  /** True when a range was aligned by patience rather than a shortest script. */
  readonly approximate: boolean;
}

export const DEFAULT_ALIGN_DEADLINE_MS = 2_000;

/** Gaps between patience anchors up to this many tokens per side are minimised. */
const REFINE_LIMIT = 8_000;

const TIMEOUT = Symbol('timeout');

/** Replace tokens by stable integer fingerprints, shared across both sides. */
export function fingerprint<T>(
  left: readonly T[],
  right: readonly T[],
): {
  readonly a: Int32Array;
  readonly b: Int32Array;
} {
  const ids = new Map<T, number>();
  const a = new Int32Array(left.length);
  const b = new Int32Array(right.length);
  const idOf = (value: T): number => {
    const known = ids.get(value);
    if (known !== undefined) return known;
    const assigned = ids.size;
    ids.set(value, assigned);
    return assigned;
  };
  for (let index = 0; index < left.length; index++) a[index] = idOf(left[index] as T);
  for (let index = 0; index < right.length; index++) b[index] = idOf(right[index] as T);
  return { a, b };
}

class Session {
  private readonly a: Int32Array;
  private readonly b: Int32Array;
  private readonly deadline: number;
  private readonly algorithm: DiffAlgorithm;
  readonly equals: number[] = [];
  private expired = false;
  approximate = false;

  constructor(a: Int32Array, b: Int32Array, algorithm: DiffAlgorithm, deadlineMs: number) {
    this.a = a;
    this.b = b;
    this.algorithm = algorithm;
    this.deadline = Date.now() + deadlineMs;
  }

  private timeIsUp(): boolean {
    if (!this.expired) this.expired = Date.now() > this.deadline;
    return this.expired;
  }

  /** Record `length` equal tokens starting at `aStart` on the left and `bStart` on the right. */
  private equal(aStart: number, bStart: number, length: number): void {
    if (length <= 0) return;
    const last = this.equals.length - 3;
    if (
      last >= 0 &&
      (this.equals[last] as number) + (this.equals[last + 2] as number) === aStart &&
      (this.equals[last + 1] as number) + (this.equals[last + 2] as number) === bStart
    ) {
      this.equals[last + 2] = (this.equals[last + 2] as number) + length;
      return;
    }
    this.equals.push(aStart, bStart, length);
  }

  run(): void {
    // Ranges are taken from an explicit stack: a deeply nested input must not
    // depend on the JavaScript call stack.
    const stack: number[] = [0, this.a.length, 0, this.b.length];
    while (stack.length > 0) {
      const b1 = stack.pop() as number;
      const b0 = stack.pop() as number;
      const a1 = stack.pop() as number;
      const a0 = stack.pop() as number;
      // `start`/`startB` walk over the common prefix, `endA`/`endB` back over
      // the common suffix; the range in between is what still has to be split.
      let start = a0;
      let startB = b0;
      let endA = a1;
      let endB = b1;
      while (start < endA && startB < endB && this.a[start] === this.b[startB]) {
        start++;
        startB++;
      }
      this.equal(a0, b0, start - a0);
      while (endA > start && endB > startB && this.a[endA - 1] === this.b[endB - 1]) {
        endA--;
        endB--;
      }
      this.equal(endA, endB, a1 - endA);
      if (start === endA || startB === endB) {
        continue;
      }
      const size = endA - start + (endB - startB);
      const usePatience = this.algorithm === 'patience' && size > REFINE_LIMIT;
      if (usePatience && this.anchor(start, endA, startB, endB, stack)) {
        continue;
      }
      const snake = this.bisect(start, endA, startB, endB);
      if (snake === TIMEOUT) {
        // Out of time for the minimal search: align the rest by anchors. That
        // is still a line-by-line alignment, unlike giving up on the range.
        // A range with no anchor at all is exactly one replacement, so only a
        // range that really was aligned by anchors counts as approximate.
        if (this.anchor(start, endA, startB, endB, stack)) this.approximate = true;
        continue;
      }
      if (snake === null) continue;
      const [x, y] = snake;
      if ((x === start && y === startB) || (x === endA && y === endB)) {
        // Cannot happen for a correct middle snake; never loop on a mistake.
        this.approximate = true;
        continue;
      }
      stack.push(x, endA, y, endB);
      stack.push(start, x, startB, y);
    }
  }

  /**
   * Anchor on lines that occur exactly once on both sides of the range. Pushes
   * the gaps between anchors back onto the stack. Returns false when there was
   * no anchor at all, so the range is one plain replacement.
   */
  private anchor(a0: number, a1: number, b0: number, b1: number, stack: number[]): boolean {
    const counts = new Map<number, number>();
    for (let index = a0; index < a1; index++) {
      const value = this.a[index] as number;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    const position = new Map<number, number>();
    let uniqueRight = 0;
    for (let index = b0; index < b1; index++) {
      const value = this.b[index] as number;
      if (counts.get(value) !== 1) continue;
      const seen = position.get(value);
      if (seen !== undefined) {
        position.delete(value);
        counts.set(value, 2);
      } else {
        position.set(value, index);
        uniqueRight++;
      }
    }
    if (uniqueRight === 0) return false;

    // Longest increasing subsequence of right positions, read in left order.
    const sequence: number[] = [];
    for (let index = a0; index < a1; index++) {
      const target = position.get(this.a[index] as number);
      if (target !== undefined) sequence.push(target);
    }
    if (sequence.length === 0) return false;
    const pileOf = new Int32Array(sequence.length);
    const previous = new Int32Array(sequence.length).fill(-1);
    const tops: number[] = [];
    const pileIndex: number[] = [];
    for (let index = 0; index < sequence.length; index++) {
      const value = sequence[index] as number;
      let low = 0;
      let high = tops.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if ((tops[middle] as number) < value) low = middle + 1;
        else high = middle;
      }
      tops[low] = value;
      pileIndex[low] = index;
      pileOf[index] = low;
      if (low > 0) previous[index] = pileIndex[low - 1] as number;
    }

    const chain: number[] = [];
    for (let cursor = pileIndex[tops.length - 1] as number; cursor >= 0;) {
      chain.push(sequence[cursor] as number);
      cursor = previous[cursor] as number;
    }
    chain.reverse();

    // Follow the left side once: the next anchor is the first line from here
    // whose content sits at the next position of the chain.
    let leftCursor = a0;
    const anchors: [number, number][] = [];
    for (const right of chain) {
      while (this.a[leftCursor] !== this.b[right]) leftCursor++;
      anchors.push([leftCursor, right]);
      leftCursor++;
    }

    let rangeA = a0;
    let rangeB = b0;
    for (const [x, y] of anchors) {
      if (x > rangeA && y > rangeB) stack.push(rangeA, x, rangeB, y);
      this.equal(x, y, 1);
      rangeA = x + 1;
      rangeB = y + 1;
    }
    if (rangeA < a1 && rangeB < b1) stack.push(rangeA, a1, rangeB, b1);
    return true;
  }

  /**
   * The middle snake of the trimmed range (Myers 1986, linear-space form).
   * Returns the forward coordinate of a point every shortest path crosses, null
   * when the two ranges share no token, or TIMEOUT when the budget ran out.
   */
  private bisect(
    a0: number,
    a1: number,
    b0: number,
    b1: number,
  ): [number, number] | null | typeof TIMEOUT {
    const a = this.a;
    const b = this.b;
    const n = a1 - a0;
    const m = b1 - b0;
    const maxD = Math.ceil((n + m) / 2);
    const vOffset = maxD;
    const vLength = 2 * maxD + 2;
    const v1 = new Int32Array(vLength).fill(-1);
    const v2 = new Int32Array(vLength).fill(-1);
    v1[vOffset + 1] = 0;
    v2[vOffset + 1] = 0;
    const delta = n - m;
    const front = delta % 2 !== 0;
    let k1start = 0;
    let k1end = 0;
    let k2start = 0;
    let k2end = 0;

    for (let d = 0; d <= maxD; d++) {
      if ((d & 31) === 0 && this.timeIsUp()) return TIMEOUT;

      for (let k1 = -d + k1start; k1 <= d - k1end; k1 += 2) {
        const k1o = vOffset + k1;
        const before = v1[k1o - 1] as number;
        const after = v1[k1o + 1] as number;
        let x = k1 === -d || (k1 !== d && before < after) ? after : before + 1;
        let y = x - k1;
        while (x < n && y < m && (a[a0 + x] as number) === (b[b0 + y] as number)) {
          x++;
          y++;
        }
        v1[k1o] = x;
        if (x > n) k1end += 2;
        else if (y > m) k1start += 2;
        else if (front) {
          const k2o = vOffset + delta - k1;
          if (k2o >= 0 && k2o < vLength && x >= n - (v2[k2o] as number) && v2[k2o] !== -1) {
            return [a0 + x, b0 + y];
          }
        }
      }

      for (let k2 = -d + k2start; k2 <= d - k2end; k2 += 2) {
        const k2o = vOffset + k2;
        const before = v2[k2o - 1] as number;
        const after = v2[k2o + 1] as number;
        let x = k2 === -d || (k2 !== d && before < after) ? after : before + 1;
        let y = x - k2;
        while (x < n && y < m && (a[a1 - x - 1] as number) === (b[b1 - y - 1] as number)) {
          x++;
          y++;
        }
        v2[k2o] = x;
        if (x > n) k2end += 2;
        else if (y > m) k2start += 2;
        else if (!front) {
          const k1o = vOffset + delta - k2;
          if (
            k1o >= 0 &&
            k1o < vLength &&
            (v1[k1o] as number) !== -1 &&
            (v1[k1o] as number) >= n - x
          ) {
            return [a0 + (n - x), b0 + (m - y)];
          }
        }
      }
    }
    return null;
  }
}

/** Turn recorded equal runs into an ordered edit script. */
function toOps(a: Int32Array, b: Int32Array, triples: number[]): EditOp[] {
  const runs: { a: number; b: number; length: number }[] = [];
  for (let index = 0; index < triples.length; index += 3) {
    runs.push({
      a: triples[index] as number,
      b: triples[index + 1] as number,
      length: triples[index + 2] as number,
    });
  }
  runs.sort((x, y) => x.a - y.a || x.b - y.b);
  const ops: EditOp[] = [];
  let cursorA = 0;
  let cursorB = 0;
  for (const run of runs) {
    for (; cursorA < run.a; cursorA++)
      ops.push({ type: 'delete', leftIndex: cursorA, rightIndex: -1 });
    for (; cursorB < run.b; cursorB++)
      ops.push({ type: 'insert', leftIndex: -1, rightIndex: cursorB });
    for (let k = 0; k < run.length; k++) {
      ops.push({ type: 'equal', leftIndex: run.a + k, rightIndex: run.b + k });
    }
    cursorA = run.a + run.length;
    cursorB = run.b + run.length;
  }
  for (; cursorA < a.length; cursorA++)
    ops.push({ type: 'delete', leftIndex: cursorA, rightIndex: -1 });
  for (; cursorB < b.length; cursorB++)
    ops.push({ type: 'insert', leftIndex: -1, rightIndex: cursorB });
  return ops;
}

/**
 * Align two token sequences. The result never depends on an edit budget: only
 * a real time limit can switch to patience alignment, and that is reported.
 */
export function alignTokens<T>(
  left: readonly T[],
  right: readonly T[],
  options: AlignOptions = {},
): AlignResult {
  // One default for every caller: anchors first, shortest scripts in the gaps.
  const algorithm: DiffAlgorithm = options.algorithm ?? 'patience';
  const deadlineMs =
    typeof options.deadlineMs === 'number' && Number.isFinite(options.deadlineMs)
      ? Math.max(0, options.deadlineMs)
      : DEFAULT_ALIGN_DEADLINE_MS;
  if (left.length === 0 && right.length === 0) return { ops: [], approximate: false };
  const { a, b } = fingerprint(left, right);
  const session = new Session(a, b, algorithm, deadlineMs);
  session.run();
  return { ops: toOps(a, b, session.equals), approximate: session.approximate };
}

/** Edit distance of an alignment: one per deleted or inserted token. */
export function editDistanceOf(ops: readonly EditOp[]): number {
  let distance = 0;
  for (const op of ops) if (op.type !== 'equal') distance++;
  return distance;
}

export type { MyersResult };
