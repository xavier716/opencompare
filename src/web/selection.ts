import type { DiffRow, EntryStatus, TreeNode } from '../domain/types.js';
import type { ResultFilter } from './settings.js';

/**
 * Pure selection logic shared by every comparison view: which rows are worth
 * showing, and which of them are on screen right now. Keeping it free of React
 * makes the behaviour testable.

 * The first principle of a comparison tool: what is identical is noise, what
 * differs is the answer. So the default view shows only differences, and the
 * user can widen it to everything.
 */

export function keepStatus(status: EntryStatus, filter: ResultFilter): boolean {
  return filter === 'all' || status !== 'equal';
}

/** Lines of unchanged context kept around each difference in a text view. */
export const TEXT_CONTEXT_LINES = 3;

/** A text row is a difference when it is not equal and not ruled out by an ignore rule. */
export function isDifferentTextRow(row: DiffRow): boolean {
  return row.kind !== 'equal' && row.ignored !== true;
}

/**
 * Indexes of the text rows to display. In `diff` mode every differing row is
 * kept together with a few unchanged lines around it, the way a patch shows
 * context, so a difference can still be read in place.
 */
export function selectTextRows(
  rows: readonly DiffRow[],
  filter: ResultFilter,
  contextLines: number = TEXT_CONTEXT_LINES,
): number[] {
  const selected: number[] = [];
  if (filter === 'all') {
    for (let index = 0; index < rows.length; index++) selected.push(index);
    return selected;
  }
  const reach = Math.max(0, contextLines);
  // `next` is the first row not yet decided, so each row is visited once and
  // the result stays in order even when the ranges of two differences overlap.
  let next = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row === undefined || !isDifferentTextRow(row)) continue;
    const from = Math.max(0, index - reach);
    const until = Math.min(rows.length - 1, index + reach);
    for (; next <= until; next++) {
      if (next >= from) selected.push(next);
    }
  }
  return selected;
}

/** Within a list of rows, the positions of the rows that are differences. */
export function differencePositions(
  getStatus: (index: number) => EntryStatus,
  count: number,
): number[] {
  const positions: number[] = [];
  for (let index = 0; index < count; index++) {
    if (getStatus(index) !== 'equal') positions.push(index);
  }
  return positions;
}

export function textDifferencePositions(
  rows: readonly DiffRow[],
  indexes: readonly number[],
): number[] {
  const positions: number[] = [];
  for (const [position, index] of indexes.entries()) {
    const row = rows[index];
    if (row !== undefined && isDifferentTextRow(row)) positions.push(position);
  }
  return positions;
}

export interface FlatEntry {
  readonly node: TreeNode;
  readonly depth: number;
}

/**
 * Depth-first list of a tree in display order. Children of a folder for which
 * `isCollapsed` returns true are left out; the folder itself stays, so it can be
 * opened again.
 */
export function flattenTree(
  nodes: readonly TreeNode[],
  depth = 0,
  isCollapsed?: (node: TreeNode) => boolean,
): FlatEntry[] {
  const flat: FlatEntry[] = [];
  const walk = (items: readonly TreeNode[], level: number): void => {
    for (const node of items) {
      flat.push({ node, depth: level });
      if (node.children && !(isCollapsed?.(node) ?? false)) walk(node.children, level + 1);
    }
  };
  walk(nodes, depth);
  return flat;
}

/**
 * Paths of the folders that hold nothing but equal entries. Starting a folder
 * view with these closed shows the differences at a glance, and a folder that
 * contains a difference anywhere below it stays open.
 */
export function equalFolderPaths(entries: readonly TreeNode[]): string[] {
  const paths: string[] = [];
  const walk = (items: readonly TreeNode[]): boolean => {
    let allEqual = true;
    for (const node of items) {
      if (node.kind === 'dir' && node.children) {
        if (walk(node.children)) paths.push(node.path);
        else allEqual = false;
      } else if (node.status !== 'equal') allEqual = false;
    }
    return allEqual;
  };
  walk(entries);
  return paths;
}

/** How many rows carry each status; the numbers shown on the status filters. */
export function statusCounts(rows: readonly FlatEntry[]): Record<EntryStatus, number> {
  const counts: Record<EntryStatus, number> = {
    equal: 0,
    leftOnly: 0,
    rightOnly: 0,
    modified: 0,
    typeChanged: 0,
  };
  for (const row of rows) counts[row.node.status] += 1;
  return counts;
}

/**
 * True when a file can be copied to the other side: it exists on one side as a
 * plain file, and on the other side there is either nothing or a plain file.
 */
export function canCopy(node: TreeNode): boolean {
  // A type change means the other side holds a folder: the server refuses it,
  // and the interface should not offer it.
  return node.kind === 'file' && node.status !== 'typeChanged' && node.status !== 'equal';
}

/**
 * Row indexes that remain under a set of statuses; an empty set keeps
 * everything. A folder stays when it is itself a difference or holds something
 * kept, so a file never appears without the path that leads to it, and no
 * empty folder is left behind by the filter.
 */
export function rowsWithStatus(
  rows: readonly FlatEntry[],
  statuses: ReadonlySet<EntryStatus>,
): number[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  if (statuses.size === 0) return keep.map((_, index) => index);
  // Equal folders are held back until something kept turns up below them.
  const waiting: { readonly index: number; readonly depth: number }[] = [];
  const confirm = (): void => {
    for (const folder of waiting) keep[folder.index] = true;
    waiting.length = 0;
  };
  for (const [index, row] of rows.entries()) {
    // A row at depth `d` sits inside folders at depths below `d`; any waiting
    // folder at `d` or deeper has just been closed without a kept child.
    while (waiting.length > 0 && (waiting[waiting.length - 1]?.depth ?? -1) >= row.depth)
      waiting.pop();
    if (row.node.kind === 'dir') {
      if (row.node.status !== 'equal') {
        keep[index] = true;
        confirm();
      } else {
        waiting.push({ index, depth: row.depth });
      }
    } else if (statuses.has(row.node.status)) {
      keep[index] = true;
      confirm();
    }
  }
  return keep.flatMap((kept, index) => (kept ? [index] : []));
}

/**
 * True when the node, or anything below it, differs. A folder that holds a
 * differing file must stay visible in a differences-only view, or the file
 * would appear without the path that leads to it.
 */
export function subtreeDiffers(node: TreeNode): boolean {
  if (node.status !== 'equal') return true;
  return node.children?.some(subtreeDiffers) === true;
}

/**
 * Files (not folders) that differ: the number a person means by "N 个文件不同".
 * A file that was moved or renamed appears on both sides and is one file, so
 * it is counted once: from its left-hand entry, which is where it came from.
 */
export function countDifferingFiles(entries: readonly TreeNode[]): number {
  let count = 0;
  const walk = (items: readonly TreeNode[]): void => {
    for (const node of items) {
      if (node.kind !== 'dir' && node.status !== 'equal') {
        const otherHalfOfMove = node.counterpart !== undefined && node.status === 'rightOnly';
        if (!otherHalfOfMove) count++;
      }
      if (node.children) walk(node.children);
    }
  };
  walk(entries);
  return count;
}

export function formatSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * `YYYY-MM-DD HH:mm` built by hand: `toLocaleString` constructs a formatter on
 * every call, which costs seconds across the tens of thousands of rows of a
 * large folder comparison.
 */
export function formatTime(mtimeMs: number): string {
  if (!Number.isFinite(mtimeMs)) return '—';
  const date = new Date(mtimeMs);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export interface VirtualWindow {
  /** Index of the first row to render. */
  readonly start: number;
  /** Index one past the last row to render. */
  readonly end: number;
}

/**
 * The slice of rows that can be seen in a viewport, widened by `overscan` rows
 * on both sides so fast scrolling does not expose an empty gap.
 */
export function virtualWindow(
  total: number,
  rowHeight: number,
  scrollTop: number,
  viewportHeight: number,
  overscan = 8,
): VirtualWindow {
  if (total <= 0 || rowHeight <= 0) return { start: 0, end: 0 };
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const visible = Math.ceil(Math.max(0, viewportHeight) / rowHeight) + 1;
  const start = Math.max(0, first - overscan);
  const end = Math.min(total, first + visible + overscan);
  return end <= start ? { start, end: Math.min(total, start + 1) } : { start, end };
}

/** Scroll offset that places a row about a third of the way down the viewport. */
export function scrollOffsetForRow(
  rowIndex: number,
  rowHeight: number,
  viewportHeight: number,
): number {
  return Math.max(0, rowIndex * rowHeight - viewportHeight / 3);
}
