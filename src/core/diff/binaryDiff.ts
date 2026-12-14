import type { BinaryDiff, BinaryRegion } from '../../domain/types.js';

const BLOCK_SIZE = 64;
const MAX_BLOCKS = 200_000;

function fnv1a(bytes: Uint8Array, start: number, end: number): number {
  let hash = 0x811c9dc5;
  for (let i = start; i < end; i++) {
    hash ^= bytes[i] ?? 0;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function bytesEqual(
  left: Uint8Array,
  leftStart: number,
  right: Uint8Array,
  rightStart: number,
  length: number,
): boolean {
  if (
    leftStart < 0 ||
    rightStart < 0 ||
    leftStart + length > left.length ||
    rightStart + length > right.length
  ) {
    return false;
  }
  for (let i = 0; i < length; i++) {
    if (left[leftStart + i] !== right[rightStart + i]) return false;
  }
  return true;
}

/**
 * Align binary content by fixed-size block fingerprints, with exact byte
 * verification to avoid hash collisions. Conservative and deterministic.
 */
export function diffBinary(left: Uint8Array, right: Uint8Array): BinaryDiff {
  let prefix = 0;
  while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < left.length - prefix &&
    suffix < right.length - prefix &&
    left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
  ) {
    suffix++;
  }

  const leftEnd = left.length - suffix;
  const rightEnd = right.length - suffix;
  const leftBlocks = Math.floor((leftEnd - prefix) / BLOCK_SIZE);
  const rightBlocks = Math.floor((rightEnd - prefix) / BLOCK_SIZE);
  const approximate = leftBlocks > MAX_BLOCKS || rightBlocks > MAX_BLOCKS;

  type MutableRegion = {
    status: BinaryRegion['status'];
    leftOffset: number;
    rightOffset: number;
    length: number;
  };
  const regions: MutableRegion[] = [];
  const append = (status: BinaryRegion['status'], l: number, r: number, length: number): void => {
    if (length <= 0) return;
    const previous = regions[regions.length - 1];
    if (
      previous &&
      previous.status === status &&
      previous.leftOffset + previous.length === l &&
      previous.rightOffset + previous.length === r
    ) {
      previous.length += length;
    } else {
      regions.push({ status, leftOffset: l, rightOffset: r, length });
    }
  };

  if (approximate) {
    const coarse: MutableRegion[] = [];
    if (prefix > 0) coarse.push({ status: 'equal', leftOffset: 0, rightOffset: 0, length: prefix });
    coarse.push({
      status: 'modified',
      leftOffset: prefix,
      rightOffset: prefix,
      length: Math.max(leftEnd - prefix, rightEnd - prefix),
    });
    if (suffix > 0) {
      coarse.push({ status: 'equal', leftOffset: leftEnd, rightOffset: rightEnd, length: suffix });
    }
    return { leftSize: left.length, rightSize: right.length, regions: coarse, approximate: true };
  }

  const leftHashes: number[] = [];
  for (let i = 0; i < leftBlocks; i++) {
    const start = prefix + i * BLOCK_SIZE;
    leftHashes.push(fnv1a(left, start, start + BLOCK_SIZE));
  }

  // Blocks grouped by fingerprint: a right block looks its candidates up
  // instead of walking every left block, which made large files quadratic.
  const blocksByHash = new Map<number, number[]>();
  for (let i = 0; i < leftBlocks; i++) {
    const hash = leftHashes[i] as number;
    const bucket = blocksByHash.get(hash);
    if (bucket) bucket.push(i);
    else blocksByHash.set(hash, [i]);
  }

  const usedLeft = new Set<number>();
  let rightIndex = prefix;
  let leftIndex = prefix;
  let pendingLeft = prefix;
  let pendingRight = prefix;

  const flushPending = (): void => {
    const length = Math.min(leftIndex - pendingLeft, rightIndex - pendingRight);
    if (length > 0) {
      append('modified', pendingLeft, pendingRight, length);
      pendingLeft += length;
      pendingRight += length;
    }
    if (leftIndex > pendingLeft) {
      append('modified', pendingLeft, rightIndex, leftIndex - pendingLeft);
      pendingLeft = leftIndex;
    }
    if (rightIndex > pendingRight) {
      append('modified', leftIndex, pendingRight, rightIndex - pendingRight);
      pendingRight = rightIndex;
    }
  };

  while (rightIndex + BLOCK_SIZE <= rightEnd) {
    const rightHash = fnv1a(right, rightIndex, rightIndex + BLOCK_SIZE);
    let matchedBlock = -1;
    for (const candidate of blocksByHash.get(rightHash) ?? []) {
      if (usedLeft.has(candidate)) continue;
      if (bytesEqual(left, prefix + candidate * BLOCK_SIZE, right, rightIndex, BLOCK_SIZE)) {
        matchedBlock = candidate;
        break;
      }
    }
    if (matchedBlock < 0) {
      rightIndex += BLOCK_SIZE;
      continue;
    }

    let run = 1;
    while (
      matchedBlock + run < leftBlocks &&
      !usedLeft.has(matchedBlock + run) &&
      rightIndex + (run + 1) * BLOCK_SIZE <= rightEnd &&
      leftHashes[matchedBlock + run] ===
        fnv1a(right, rightIndex + run * BLOCK_SIZE, rightIndex + (run + 1) * BLOCK_SIZE) &&
      bytesEqual(
        left,
        prefix + (matchedBlock + run) * BLOCK_SIZE,
        right,
        rightIndex + run * BLOCK_SIZE,
        BLOCK_SIZE,
      )
    ) {
      run++;
    }

    const leftStart = prefix + matchedBlock * BLOCK_SIZE;
    leftIndex = leftStart;
    flushPending();
    append('equal', leftStart, rightIndex, run * BLOCK_SIZE);
    for (let i = 0; i < run; i++) usedLeft.add(matchedBlock + i);
    rightIndex += run * BLOCK_SIZE;
    leftIndex = leftStart + run * BLOCK_SIZE;
    pendingLeft = leftIndex;
    pendingRight = rightIndex;
  }

  leftIndex = leftEnd;
  rightIndex = rightEnd;
  flushPending();
  if (prefix > 0) append('equal', 0, 0, prefix);
  if (suffix > 0) append('equal', leftEnd, rightEnd, suffix);

  // Regions can be appended out of order (prefix/suffix last); sort and coalesce.
  regions.sort((a, b) => a.leftOffset - b.leftOffset || a.rightOffset - b.rightOffset);
  const coalesced: MutableRegion[] = [];
  for (const region of regions) {
    const previous = coalesced[coalesced.length - 1];
    if (
      previous &&
      previous.status === region.status &&
      previous.leftOffset + previous.length === region.leftOffset &&
      previous.rightOffset + previous.length === region.rightOffset
    ) {
      previous.length += region.length;
    } else {
      coalesced.push(region);
    }
  }

  return {
    leftSize: left.length,
    rightSize: right.length,
    regions: coalesced,
    approximate: false,
  };
}

/** Render a byte range as a traditional hex dump. */
export function hexDump(bytes: Uint8Array, offset: number, length: number): string[] {
  const lines: string[] = [];
  const end = Math.min(offset + length, bytes.length);
  for (let position = offset; position < end; position += 16) {
    const chunk: number[] = [];
    for (let i = position; i < Math.min(position + 16, end); i++) chunk.push(bytes[i] ?? 0);
    const hex = chunk
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join(' ')
      .padEnd(47, ' ');
    const ascii = chunk
      .map((byte) => (byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.'))
      .join('');
    lines.push(`${position.toString(16).padStart(8, '0')}  ${hex}  |${ascii}|`);
  }
  return lines;
}
