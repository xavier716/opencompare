import { alignTokens, type AlignOptions, type AlignResult } from './align.js';

/**
 * Historical entry point of the alignment engine. A shortest edit script is
 * still the default; see `align.ts` for the guarantees and the options.
 */

export type EditType = 'equal' | 'delete' | 'insert';

export interface EditOp {
  readonly type: EditType;
  /** Zero-based index in the left sequence, or -1 for insertions. */
  readonly leftIndex: number;
  /** Zero-based index in the right sequence, or -1 for deletions. */
  readonly rightIndex: number;
}

export type MyersResult = AlignResult;

export function myersDiff<T>(
  left: readonly T[],
  right: readonly T[],
  options: AlignOptions = {},
): MyersResult {
  return alignTokens(left, right, { algorithm: 'myers', ...options });
}
