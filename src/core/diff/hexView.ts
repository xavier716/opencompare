import type { HexRow } from '../../domain/types.js';

/** One row of a hex dump holds this many bytes. */
export const HEX_ROW_BYTES = 16;

/**
 * The whole file is the view. Rows are produced on demand for the window the
 * reader is looking at, so a two-gigabyte file costs no more to open than a
 * small one, and nothing is cut off after the first few kilobytes.
 */

function hexOf(bytes: Uint8Array, start: number, end: number): string {
  let text = '';
  for (let index = start; index < end; index++)
    text += `${(bytes[index] as number).toString(16).padStart(2, '0')} `;
  return text.trimEnd();
}

/** Offset of the first row of the dump. */
export function rowOffsetOf(byteOffset: number): number {
  return Math.floor(byteOffset / HEX_ROW_BYTES) * HEX_ROW_BYTES;
}

/** Total number of rows the two dumps need when shown side by side. */
export function rowCountOf(leftSize: number, rightSize: number): number {
  return Math.ceil(Math.max(leftSize, rightSize) / HEX_ROW_BYTES);
}

/** Byte offset at which the two files first differ, or -1 when they are equal. */
export function firstDifference(left: Uint8Array, right: Uint8Array): number {
  const shared = Math.min(left.length, right.length);
  for (let index = 0; index < shared; index++) {
    if ((left[index] as number) !== (right[index] as number)) return index;
  }
  return left.length === right.length ? -1 : shared;
}

/**
 * Rows of the window starting at `offset`. The answer is aligned to row
 * boundaries, so the caller's scroll position always maps onto whole rows.
 */
export function hexWindow(
  left: Uint8Array,
  right: Uint8Array,
  offset: number,
  length: number,
): HexRow[] {
  const start = rowOffsetOf(Math.max(0, offset));
  const end = Math.min(
    rowCountOf(left.length, right.length) * HEX_ROW_BYTES,
    start + Math.max(0, length),
  );
  const rows: HexRow[] = [];
  for (let position = start; position < end; position += HEX_ROW_BYTES) {
    const leftSlice = left.subarray(position, position + HEX_ROW_BYTES);
    const rightSlice = right.subarray(position, position + HEX_ROW_BYTES);
    const same =
      leftSlice.length === rightSlice.length &&
      leftSlice.every((byte, index) => byte === rightSlice[index]);
    rows.push({
      offset: position,
      left: hexOf(left, position, Math.min(position + HEX_ROW_BYTES, left.length)),
      right: hexOf(right, position, Math.min(position + HEX_ROW_BYTES, right.length)),
      status: same ? 'equal' : 'modified',
    });
  }
  return rows;
}

/**
 * Offset of the next row that differs, at or after `from`; -1 when there is
 * none. Scans in row-sized steps and stops at the first hit.
 */
export function nextDifference(left: Uint8Array, right: Uint8Array, from: number): number {
  const total = rowCountOf(left.length, right.length) * HEX_ROW_BYTES;
  // Start on the first row boundary at or after the byte given, so a position
  // in the middle of a row never answers with the row that holds it.
  const start = Math.ceil(Math.max(0, from) / HEX_ROW_BYTES) * HEX_ROW_BYTES;
  for (let position = start; position < total; position += HEX_ROW_BYTES) {
    const limit = Math.min(position + HEX_ROW_BYTES, Math.max(left.length, right.length));
    for (let cursor = position; cursor < limit; cursor++) {
      if ((left[cursor] ?? -1) !== (right[cursor] ?? -1)) return position;
    }
  }
  return -1;
}

/** Offset of the previous row that differs, before `from`; -1 when there is none. */
export function previousDifference(left: Uint8Array, right: Uint8Array, from: number): number {
  for (
    let position = rowOffsetOf(Math.max(0, from)) - HEX_ROW_BYTES;
    position >= 0;
    position -= HEX_ROW_BYTES
  ) {
    const limit = Math.min(position + HEX_ROW_BYTES, Math.max(left.length, right.length));
    for (let cursor = position; cursor < limit; cursor++) {
      if ((left[cursor] ?? -1) !== (right[cursor] ?? -1)) return position;
    }
  }
  return -1;
}
