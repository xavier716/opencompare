import { createHash } from 'node:crypto';
import picomatch from 'picomatch';
import type { AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import type {
  CompareOptions,
  EntryDifference,
  EntryStatus,
  FileMeta,
  FilterOptions,
  TreeNode,
  TreeComparison,
  TreeSummary,
} from '../../domain/types.js';
import type { DirEntry, FileStat, FileSystemPort } from '../../ports/fileSystem.js';
import { normalizeRelativePath } from '../../ports/nodeFileSystem.js';

interface CollectedEntry {
  readonly relative: string;
  readonly kind: FileStat['kind'];
  readonly stat: FileStat;
}

interface StatusRow {
  readonly relative: string;
  readonly kind: CollectedEntry['kind'];
  readonly status: EntryStatus;
  readonly left?: FileMeta;
  readonly right?: FileMeta;
  readonly difference?: EntryDifference;
}

function toPosix(relative: string): string {
  return relative.split('\\').join('/');
}

interface CompiledPatterns {
  readonly match: (value: string) => boolean;
  readonly empty: boolean;
}

/**
 * Compile the include and exclude patterns once per comparison.
 *
 * A pattern is tried as given, anchored at the root of the compared folder,
 * and again at any depth below it. So `*.log` matches `install.log` and
 * `logs/build.log` alike, and `node_modules/**` matches the folder at the root
 * and one nested deep inside a package, which is what a reader expects from
 * a filter rather than a glob rooted at the top.
 */
function compilePatterns(patterns: readonly string[]): CompiledPatterns {
  const options = { dot: true } as const;
  const matchers = patterns.flatMap((pattern) => [
    picomatch(pattern, options),
    picomatch(`**/${pattern}`, options),
  ]);
  return {
    empty: patterns.length === 0,
    match: (value) => matchers.some((matcher) => matcher(value)),
  };
}

interface CompiledFilters {
  readonly include: CompiledPatterns;
  readonly exclude: CompiledPatterns;
  readonly maxDepth: number;
}

function compileFilters(filters: FilterOptions): CompiledFilters {
  return {
    include: compilePatterns(filters.include),
    exclude: compilePatterns(filters.exclude),
    maxDepth: filters.maxDepth,
  };
}

function isIncluded(relative: string, filters: CompiledFilters): boolean {
  const value = toPosix(relative);
  if (!filters.include.empty && !filters.include.match(value)) return false;
  // A folder is excluded as a whole when its path matches, so nothing below it
  // is ever listed; the trailing slash covers patterns written for a folder.
  return !filters.exclude.match(value) && !filters.exclude.match(`${value}/`);
}

/** Metadata calls are cheap individually, so more of them run at once than content hashes. */
const STAT_CONCURRENCY = 32;

/** At least this many files must share a clock offset before it is believed. */
const TIME_SHIFT_MIN_FILES = 3;
/** …and make up at least this share of the files whose times differ. */
const TIME_SHIFT_MIN_SHARE = 0.6;

interface Candidate {
  readonly relative: string;
  /** Depth of the directory listing that contains the entry; the root is 0. */
  readonly depth: number;
  readonly entry: DirEntry;
}

/**
 * Walk one side of the comparison. Directory levels are walked one after
 * another, which keeps depth limiting exact, while the listings and metadata
 * calls inside a level run concurrently: a serial walk spends most of its time
 * waiting for the disk between two entries.
 */
async function collect(
  fsPort: FileSystemPort,
  root: string,
  rawFilters: FilterOptions,
): Promise<Result<Map<string, CollectedEntry>, AppError>> {
  const filters = compileFilters(rawFilters);
  const found = new Map<string, CollectedEntry>();
  const depthOf = new Map<string, number>([['', 0]]);
  let level: string[] = [''];
  const limit = STAT_CONCURRENCY;
  while (level.length > 0) {
    const current = level;
    level = [];
    const listings = await mapWithConcurrency(current, limit, (relative) => {
      const directory = relative.length === 0 ? root : `${root}/${toPosix(relative)}`;
      return fsPort.readDir(directory);
    });
    const candidates: Candidate[] = [];
    for (const [index, listed] of listings.entries()) {
      if (!listed.ok) return listed;
      const parent = current[index] ?? '';
      const depth = depthOf.get(parent) ?? 0;
      for (const entry of listed.value) {
        const childRelative = parent.length === 0 ? entry.name : `${parent}/${entry.name}`;
        const pathResult = normalizeRelativePath(childRelative);
        if (!pathResult.ok) return pathResult;
        const normalized = pathResult.value;
        if (!isIncluded(normalized, filters)) continue;
        candidates.push({ relative: normalized, depth, entry });
      }
    }
    const stats = await mapWithConcurrency(candidates, limit, (candidate) =>
      fsPort.stat(`${root}/${toPosix(candidate.relative)}`),
    );
    for (const [index, statResult] of stats.entries()) {
      if (!statResult.ok) return statResult;
      const candidate = candidates[index];
      if (!candidate) continue;
      const kind = candidate.entry.kind === 'symlink' ? 'symlink' : statResult.value.kind;
      found.set(candidate.relative, {
        relative: candidate.relative,
        kind,
        stat: statResult.value,
      });
      if (kind === 'dir' && candidate.depth < filters.maxDepth) {
        depthOf.set(candidate.relative, candidate.depth + 1);
        level.push(candidate.relative);
      }
    }
  }
  return ok(found);
}

function toMeta(entry: CollectedEntry, digest?: string): FileMeta {
  return {
    size: entry.stat.size,
    mtimeMs: entry.stat.mtimeMs,
    mode: entry.stat.mode,
    isSymbolicLink: entry.kind === 'symlink',
    ...(digest === undefined ? {} : { sha256: digest }),
  };
}

async function mapWithConcurrency<T, U>(
  items: readonly T[],
  limit: number,
  transform: (item: T) => Promise<U>,
): Promise<U[]> {
  const results = new Array<U>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await transform(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

function sizeDifference(left: FileMeta, right: FileMeta): EntryDifference {
  return { kind: 'size', sizeDelta: right.size - left.size };
}

function timeDifference(left: FileMeta, right: FileMeta): EntryDifference {
  return { kind: 'mtime', timeDelta: right.mtimeMs - left.mtimeMs };
}

/**
 * One clock offset shared by most of the files whose times differ: the sign of
 * an archive extracted in another time zone or of a copy between file systems
 * with different time resolution. Returns the offset in milliseconds, or null.
 */
function detectTimeShift(deltas: readonly number[], toleranceMs: number): number | null {
  if (deltas.length < TIME_SHIFT_MIN_FILES) return null;
  const buckets = new Map<number, number[]>();
  for (const delta of deltas) {
    const second = Math.round(delta / 1_000);
    const bucket = buckets.get(second);
    if (bucket) bucket.push(delta);
    else buckets.set(second, [delta]);
  }
  let best: number[] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length > best.length) best = bucket;
  }
  if (best.length < TIME_SHIFT_MIN_FILES || best.length / deltas.length < TIME_SHIFT_MIN_SHARE) {
    return null;
  }
  // The median rather than the bucket edge: file systems round times
  // differently, so the individual offsets sit close around the true one.
  best.sort((x, y) => x - y);
  const middle = Math.floor(best.length / 2);
  const median =
    best.length % 2 === 1
      ? (best[middle] as number)
      : ((best[middle - 1] as number) + (best[middle] as number)) / 2;
  if (Math.abs(median) <= toleranceMs) return null;
  return median;
}

/**
 * Recursively compare two directory trees through the filesystem port.
 * Directory entries are compared by name; files by the selected criterion.
 */
export async function compareTrees(
  fsPort: FileSystemPort,
  leftRoot: string,
  rightRoot: string,
  options: CompareOptions,
): Promise<Result<TreeComparison, AppError>> {
  const leftResult = await collect(fsPort, leftRoot, options.filters);
  if (!leftResult.ok) return leftResult;
  const rightResult = await collect(fsPort, rightRoot, options.filters);
  if (!rightResult.ok) return rightResult;
  const left = leftResult.value;
  const right = rightResult.value;
  const toleranceMs = Math.max(0, options.timeToleranceMs ?? 0);
  const usesTime = options.criterion === 'mtime' || options.criterion === 'sizeAndMtime';

  const paths = [...new Set([...left.keys(), ...right.keys()])].sort();
  const hashTargets: {
    relative: string;
    side: 'left' | 'right';
    path: string;
    orphan: boolean;
  }[] = [];
  const bothSides: { relative: string; left: CollectedEntry; right: CollectedEntry }[] = [];
  for (const relative of paths) {
    const leftEntry = left.get(relative);
    const rightEntry = right.get(relative);
    if (leftEntry && rightEntry) bothSides.push({ relative, left: leftEntry, right: rightEntry });
  }

  for (const pair of bothSides) {
    if (pair.left.kind !== 'file' || pair.right.kind !== 'file') continue;
    if (options.criterion !== 'sha256' || pair.left.stat.size !== pair.right.stat.size) continue;
    hashTargets.push({
      relative: pair.relative,
      side: 'left',
      path: `${leftRoot}/${toPosix(pair.relative)}`,
      orphan: false,
    });
    hashTargets.push({
      relative: pair.relative,
      side: 'right',
      path: `${rightRoot}/${toPosix(pair.relative)}`,
      orphan: false,
    });
  }

  // A file present on one side only may live under another name on the other.
  // Only files whose size has a counterpart are ever read, so a tree full of
  // unmatched files costs nothing extra.
  const detectRenames = options.detectRenames !== false;
  const orphanLeft = new Map<number, string[]>();
  const orphanRight = new Map<number, string[]>();
  if (detectRenames) {
    for (const [relative, entry] of left) {
      if (entry.kind === 'file' && entry.stat.size > 0 && !right.has(relative)) {
        push(orphanLeft, entry.stat.size, relative);
      }
    }
    for (const [relative, entry] of right) {
      if (entry.kind === 'file' && entry.stat.size > 0 && !left.has(relative)) {
        push(orphanRight, entry.stat.size, relative);
      }
    }
    for (const [size, relatives] of orphanLeft) {
      if (!orphanRight.has(size)) continue;
      for (const relative of relatives) {
        hashTargets.push({
          relative,
          side: 'left',
          path: `${leftRoot}/${toPosix(relative)}`,
          orphan: true,
        });
      }
      for (const relative of orphanRight.get(size) ?? []) {
        hashTargets.push({
          relative,
          side: 'right',
          path: `${rightRoot}/${toPosix(relative)}`,
          orphan: true,
        });
      }
    }
  }

  const digests = await mapWithConcurrency(hashTargets, options.concurrency, async (target) => {
    const result = await fsPort.readFile(target.path);
    if (!result.ok) return { ...target, digest: undefined, error: result.error };
    // Digest here rather than in the port so any filesystem port can be used.
    return {
      ...target,
      digest: createHash('sha256').update(result.value).digest('hex'),
      error: undefined,
    };
  });
  for (const digest of digests) {
    if (digest.error) return err(digest.error);
  }
  const digestMap = new Map(
    digests.map((item) => [`${item.side}:${item.relative}`, item.digest ?? '']),
  );

  // Pair files that live under different paths but hold the same bytes.
  const counterpart = new Map<string, string>();
  if (detectRenames) {
    const byDigest = new Map<string, { left: string[]; right: string[] }>();
    for (const item of digests) {
      // Only files without a path counterpart can be renamed or moved.
      if (!item.orphan) continue;
      const row = relativeRow(item);
      if (!row) continue;
      const group = byDigest.get(item.digest ?? '') ?? { left: [], right: [] };
      group[row.side].push(row.relative);
      byDigest.set(item.digest ?? '', group);
    }
    for (const group of byDigest.values()) {
      const count = Math.min(group.left.length, group.right.length);
      for (let index = 0; index < count; index++) {
        const from = group.left[index] as string;
        const to = group.right[index] as string;
        counterpart.set(`left:${from}`, to);
        counterpart.set(`right:${to}`, from);
      }
    }
  }

  // One clock offset for the whole pair of trees, decided before any file is
  // judged, so the same rule applies everywhere.
  let timeShift = 0;
  if (usesTime && options.ignoreTimeShift === true) {
    const deltas: number[] = [];
    for (const pair of bothSides) {
      if (pair.left.kind !== 'file' || pair.right.kind !== 'file') continue;
      const delta = pair.right.stat.mtimeMs - pair.left.stat.mtimeMs;
      if (Math.abs(delta) > toleranceMs) deltas.push(delta);
    }
    timeShift = detectTimeShift(deltas, toleranceMs) ?? 0;
  }
  const sameTime = (leftTime: number, rightTime: number): boolean =>
    Math.abs(rightTime - leftTime - timeShift) <= toleranceMs;

  const rows: StatusRow[] = [];
  for (const relative of paths) {
    const leftEntry = left.get(relative);
    const rightEntry = right.get(relative);
    if (!leftEntry) {
      const entry = rightEntry!;
      rows.push({
        relative,
        kind: entry.kind,
        status: 'rightOnly',
        right: toMeta(entry),
      });
      continue;
    }
    if (!rightEntry) {
      rows.push({
        relative,
        kind: leftEntry.kind,
        status: 'leftOnly',
        left: toMeta(leftEntry),
      });
      continue;
    }
    if (leftEntry.kind !== rightEntry.kind) {
      rows.push({
        relative,
        kind: 'file',
        status: 'typeChanged',
        left: toMeta(leftEntry),
        right: toMeta(rightEntry),
        difference: { kind: 'type' },
      });
      continue;
    }
    if (leftEntry.kind === 'dir') {
      rows.push({ relative, kind: 'dir', status: 'equal' });
      continue;
    }
    const leftMeta = toMeta(leftEntry, digestMap.get(`left:${relative}`));
    const rightMeta = toMeta(rightEntry, digestMap.get(`right:${relative}`));
    const sameSize = leftEntry.stat.size === rightEntry.stat.size;
    const sameStamp = sameTime(leftEntry.stat.mtimeMs, rightEntry.stat.mtimeMs);
    let equal: boolean;
    let difference: EntryDifference | undefined;
    switch (options.criterion) {
      case 'sha256':
        equal = sameSize && leftMeta.sha256 === rightMeta.sha256;
        // Say what can be seen: a size that differs is the first thing to
        // notice, even though the content differs too.
        difference = sameSize ? { kind: 'content' } : sizeDifference(leftMeta, rightMeta);
        break;
      case 'size':
        equal = sameSize;
        difference = sizeDifference(leftMeta, rightMeta);
        break;
      case 'mtime':
        equal = sameStamp;
        difference = timeDifference(leftMeta, rightMeta);
        break;
      case 'sizeAndMtime':
        equal = sameSize && sameStamp;
        difference = sameSize
          ? timeDifference(leftMeta, rightMeta)
          : sameStamp
            ? sizeDifference(leftMeta, rightMeta)
            : {
                kind: 'sizeAndMtime',
                sizeDelta: rightMeta.size - leftMeta.size,
                timeDelta: rightMeta.mtimeMs - leftMeta.mtimeMs,
              };
        break;
    }
    rows.push({
      relative,
      kind: leftEntry.kind,
      status: equal ? 'equal' : 'modified',
      left: leftMeta,
      right: rightMeta,
      ...(equal ? {} : { difference }),
    });
  }

  const tree = buildTree(rows, counterpart);
  return ok({
    leftRoot,
    rightRoot,
    entries: tree.entries,
    summary: tree.summary,
    ...(timeShift !== 0 ? { timeShiftMs: timeShift } : {}),
    ...(tree.renamed > 0 ? { renamed: tree.renamed } : {}),
  });
}

function push(map: Map<number, string[]>, key: number, value: string): void {
  const bucket = map.get(key);
  if (bucket) bucket.push(value);
  else map.set(key, [value]);
}

/** The side and path a hashed file belongs to; hashed pairs and orphans both count. */
function relativeRow(item: { side: 'left' | 'right'; relative: string }): {
  side: 'left' | 'right';
  relative: string;
} | null {
  if (item.relative.length === 0) return null;
  return { side: item.side, relative: item.relative };
}

interface MutableNode {
  path: string;
  name: string;
  kind: TreeNode['kind'];
  status: EntryStatus;
  left?: FileMeta;
  right?: FileMeta;
  difference?: EntryDifference;
  counterpart?: string;
  /** Number of files below this folder whose two sides differ. */
  differences?: number;
  children: MutableNode[];
}

/**
 * Nest the flat rows, then let every folder inherit what its content says: a
 * folder is only "equal" when nothing below it differs.
 */
function buildTree(
  rows: readonly StatusRow[],
  counterpart: ReadonlyMap<string, string>,
): { entries: TreeNode[]; summary: TreeSummary; renamed: number } {
  const nodes = new Map<string, MutableNode>();
  const ensureParent = (relative: string): MutableNode | undefined => {
    const slash = relative.lastIndexOf('/');
    if (slash < 0) return undefined;
    const parentPath = relative.slice(0, slash);
    let parent = nodes.get(parentPath);
    if (!parent) {
      const name = parentPath.slice(parentPath.lastIndexOf('/') + 1);
      parent = { path: parentPath, name, kind: 'dir', status: 'equal', children: [] };
      nodes.set(parentPath, parent);
      ensureParent(parentPath);
    }
    return parent;
  };

  let renamed = 0;
  for (const row of rows) {
    const name = row.relative.slice(row.relative.lastIndexOf('/') + 1);
    const other =
      row.status === 'leftOnly'
        ? counterpart.get(`left:${row.relative}`)
        : row.status === 'rightOnly'
          ? counterpart.get(`right:${row.relative}`)
          : undefined;
    if (other !== undefined && row.kind === 'file' && row.status === 'leftOnly') renamed += 1;
    nodes.set(row.relative, {
      path: row.relative,
      name,
      kind: row.kind,
      status: row.status,
      ...(row.left ? { left: row.left } : {}),
      ...(row.right ? { right: row.right } : {}),
      ...(row.difference ? { difference: row.difference } : {}),
      ...(other !== undefined && row.kind === 'file' ? { counterpart: other } : {}),
      children: [],
    });
  }

  const roots: MutableNode[] = [];
  for (const node of nodes.values()) {
    const parent = ensureParent(node.path);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortRecursively = (items: MutableNode[]): void => {
    items.sort((a, b) =>
      a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1,
    );
    for (const item of items) sortRecursively(item.children);
  };
  sortRecursively(roots);

  /** Returns the number of differing files at any depth below `node`. */
  const rollUp = (node: MutableNode): number => {
    let count = 0;
    for (const child of node.children) {
      if (child.kind === 'dir') count += rollUp(child);
      else if (child.status !== 'equal') count += 1;
    }
    if (node.kind === 'dir' && count > 0) {
      if (node.status === 'equal') node.status = 'modified';
      node.differences = count;
    }
    return count;
  };
  for (const root of roots) rollUp(root);

  const summary: Record<EntryStatus, number> = {
    equal: 0,
    leftOnly: 0,
    rightOnly: 0,
    modified: 0,
    typeChanged: 0,
  };
  const folders: Record<'equal' | 'modified' | 'leftOnly' | 'rightOnly', number> = {
    equal: 0,
    modified: 0,
    leftOnly: 0,
    rightOnly: 0,
  };
  for (const node of nodes.values()) {
    if (node.kind === 'dir') folders[node.status as keyof typeof folders] += 1;
    else summary[node.status] += 1;
  }

  const toTreeNode = (node: MutableNode): TreeNode => ({
    path: node.path,
    name: node.name,
    kind: node.kind,
    status: node.status,
    ...(node.left ? { left: node.left } : {}),
    ...(node.right ? { right: node.right } : {}),
    ...(node.difference ? { difference: node.difference } : {}),
    ...(node.counterpart ? { counterpart: node.counterpart } : {}),
    ...(node.differences !== undefined ? { differences: node.differences } : {}),
    ...(node.children.length > 0 ? { children: node.children.map(toTreeNode) } : {}),
  });
  return { entries: roots.map(toTreeNode), summary: { ...summary, folders }, renamed };
}
