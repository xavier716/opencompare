import type { TreeComparison, TreeNode } from '../src/domain/types.js';
import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareTrees } from '../src/core/compare/treeCompare.js';
import { planSync } from '../src/core/sync/planner.js';
import { defaultCompareOptions, defaultSyncOptions } from '../src/domain/rules.js';
import { describeDifference } from '../src/domain/wording.js';
import { MemoryFileSystem } from './memoryFileSystem.js';

const LEFT = nodePath.resolve('/left');
const RIGHT = nodePath.resolve('/right');
const HOUR = 3_600_000;

async function compare(
  left: Record<string, string>,
  right: Record<string, string>,
  overrides: Partial<typeof defaultCompareOptions> = {},
  prepare?: (fs: MemoryFileSystem) => void,
) {
  const fs = new MemoryFileSystem();
  fs.seed(LEFT, left);
  fs.seed(RIGHT, right);
  prepare?.(fs);
  const comparison = await compareTrees(fs, LEFT, RIGHT, {
    ...defaultCompareOptions,
    ...overrides,
  });
  if (!comparison.ok) throw new Error(comparison.error.message);
  return { fs, tree: comparison.value };
}

function entryOf(tree: Awaited<ReturnType<typeof compare>>['tree'], path: string) {
  const walk = (nodes: typeof tree.entries): (typeof tree.entries)[number] | undefined => {
    for (const node of nodes) {
      if (node.path === path) return node;
      const below = node.children ? walk(node.children) : undefined;
      if (below) return below;
    }
    return undefined;
  };
  return walk(tree.entries);
}

describe('folder status', () => {
  it('never calls a folder equal when something below it differs', async () => {
    const { tree } = await compare(
      { 'src/a.txt': 'one', 'src/deep/b.txt': 'same', 'docs/readme.md': 'same' },
      { 'src/a.txt': 'two', 'src/deep/b.txt': 'same', 'docs/readme.md': 'same' },
    );
    expect(entryOf(tree, 'src')?.status).toBe('modified');
    expect(entryOf(tree, 'src')?.differences).toBe(1);
    expect(entryOf(tree, 'src/deep')?.status).toBe('equal');
    expect(entryOf(tree, 'docs')?.status).toBe('equal');
  });

  it('counts files and folders separately', async () => {
    const { tree } = await compare(
      { 'a.txt': 'same', 'only-left/b.txt': 'x' },
      { 'a.txt': 'same', 'only-right/c.txt': 'y' },
    );
    expect(tree.summary).toEqual({
      equal: 1,
      leftOnly: 1,
      rightOnly: 1,
      modified: 0,
      typeChanged: 0,
      folders: { equal: 0, modified: 0, leftOnly: 1, rightOnly: 1 },
    });
  });

  it('still reports the folder that exists on one side only', async () => {
    const { tree } = await compare({ 'a.txt': 'same' }, { 'a.txt': 'same', 'new/b.txt': 'x' });
    expect(entryOf(tree, 'new')?.status).toBe('rightOnly');
    expect(entryOf(tree, 'new')?.differences).toBe(1);
  });

  it('never lets a sync plan act on a folder', async () => {
    const { tree } = await compare(
      { 'a.txt': 'same', 'sub/b.txt': 'old' },
      { 'a.txt': 'same', 'sub/b.txt': 'new' },
    );
    const plan = planSync(tree, defaultSyncOptions);
    if (!plan.ok) throw new Error(plan.error.message);
    expect(plan.value.actions.map((action) => [action.kind, action.relativePath])).toEqual([
      ['update', 'sub/b.txt'],
    ]);
  });
});

describe('difference reasons', () => {
  it('says the size when the size differs', async () => {
    const { tree } = await compare({ 'a.txt': '12345' }, { 'a.txt': '123' });
    const node = entryOf(tree, 'a.txt');
    expect(node?.difference).toEqual({ kind: 'size', sizeDelta: -2 });
    expect(describeDifference(node ?? {})).toContain('右侧少 2 字节');
  });

  it('says the content when the size is the same', async () => {
    const { tree } = await compare({ 'a.txt': 'same' }, { 'a.txt': 'diff' });
    const node = entryOf(tree, 'a.txt');
    expect(node?.difference).toEqual({ kind: 'content' });
    expect(describeDifference(node ?? {})).toBe('大小相同，内容不同');
  });

  it('names both when size and time are compared together', async () => {
    const { tree } = await compare(
      { 'a.txt': 'one' },
      { 'a.txt': 'three' },
      { criterion: 'sizeAndMtime' },
      (fs) => fs.setMtime(nodePath.resolve('/right/a.txt'), 61_000),
    );
    expect(entryOf(tree, 'a.txt')?.difference).toEqual({
      kind: 'sizeAndMtime',
      sizeDelta: 2,
      timeDelta: 60_000,
    });
    expect(describeDifference(entryOf(tree, 'a.txt') ?? {})).toBe(
      '右侧多 2 字节，修改时间也晚 1 分钟',
    );
  });

  it('does not describe an entry that is the same', async () => {
    const { tree } = await compare({ 'a.txt': 'same' }, { 'a.txt': 'same' });
    const node = entryOf(tree, 'a.txt');
    expect(node?.difference).toBeUndefined();
    expect(describeDifference(node ?? {})).toBe('');
  });
});

describe('time tolerance and clock offsets', () => {
  const files = { 'a.txt': '1', 'b.txt': '2', 'c.txt': '3', 'd.txt': '4' };
  const shiftedBy = (ms: number) => (fs: MemoryFileSystem) => {
    for (const name of Object.keys(files))
      fs.setMtime(nodePath.resolve('/right', name), 1_000 + ms);
  };

  it('treats times within the tolerance as the same', async () => {
    const { tree } = await compare(
      files,
      files,
      { criterion: 'mtime', timeToleranceMs: 2_000 },
      shiftedBy(1_500),
    );
    expect(tree.summary.modified).toBe(0);
  });

  it('reports times outside the tolerance with the distance', async () => {
    const { tree } = await compare(
      files,
      files,
      { criterion: 'mtime', timeToleranceMs: 2_000 },
      shiftedBy(90_000),
    );
    expect(tree.summary.modified).toBe(4);
    expect(describeDifference(entryOf(tree, 'a.txt') ?? {})).toContain('右侧晚 1.5 分钟');
  });

  it('recognises one clock offset shared by most files when asked to', async () => {
    const { tree } = await compare(
      files,
      files,
      { criterion: 'mtime', ignoreTimeShift: true },
      shiftedBy(8 * HOUR),
    );
    expect(tree.summary.modified).toBe(0);
    expect(tree.timeShiftMs).toBe(8 * HOUR);
  });

  it('leaves the offset alone unless asked', async () => {
    const { tree } = await compare(files, files, { criterion: 'mtime' }, shiftedBy(8 * HOUR));
    expect(tree.summary.modified).toBe(4);
    expect(tree.timeShiftMs).toBeUndefined();
  });

  it('does not believe an offset that only a few files share', async () => {
    const { tree } = await compare(
      files,
      files,
      { criterion: 'mtime', ignoreTimeShift: true },
      (fs) => {
        fs.setMtime(nodePath.resolve('/right/a.txt'), 1_000 + 8 * HOUR);
        fs.setMtime(nodePath.resolve('/right/b.txt'), 1_000 + 8 * HOUR);
        fs.setMtime(nodePath.resolve('/right/c.txt'), 1_000 + 60_000);
        fs.setMtime(nodePath.resolve('/right/d.txt'), 1_000 + 120_000);
      },
    );
    expect(tree.summary.modified).toBe(4);
    expect(tree.timeShiftMs).toBeUndefined();
  });
});

describe('moved and renamed files', () => {
  it('finds a file that lives under another path on the other side', async () => {
    const { tree } = await compare(
      { 'docs/report.txt': 'the report', 'a.txt': 'same' },
      { 'reports/2026/report.txt': 'the report', 'a.txt': 'same' },
    );
    const left = entryOf(tree, 'docs/report.txt');
    const right = entryOf(tree, 'reports/2026/report.txt');
    expect(left?.status).toBe('leftOnly');
    expect(left?.counterpart).toBe('reports/2026/report.txt');
    expect(right?.status).toBe('rightOnly');
    expect(right?.counterpart).toBe('docs/report.txt');
    expect(tree.renamed).toBe(1);
  });

  it('does not pair files that merely share a name or a size', async () => {
    const { tree } = await compare({ 'old.txt': 'aaaa' }, { 'new.txt': 'bbbb' });
    expect(entryOf(tree, 'old.txt')?.counterpart).toBeUndefined();
    expect(tree.renamed).toBeUndefined();
  });

  it('can be switched off', async () => {
    const { tree } = await compare(
      { 'a/report.txt': 'same' },
      { 'b/report.txt': 'same' },
      { detectRenames: false },
    );
    expect(entryOf(tree, 'a/report.txt')?.counterpart).toBeUndefined();
  });

  it('pairs duplicates one to one, never one file with two', async () => {
    const { tree } = await compare(
      { 'x1.txt': 'twin', 'x2.txt': 'twin' },
      { 'y1.txt': 'twin', 'y2.txt': 'twin', 'y3.txt': 'twin' },
    );
    expect(entryOf(tree, 'x1.txt')?.counterpart).toBe('y1.txt');
    expect(entryOf(tree, 'x2.txt')?.counterpart).toBe('y2.txt');
    expect(entryOf(tree, 'y3.txt')?.counterpart).toBeUndefined();
    expect(tree.renamed).toBe(2);
  });
});

describe('filters at every depth', () => {
  const files = {
    'app.log': 'a',
    'src/main.ts': 'a',
    'src/deep/nested/util.ts': 'a',
    'node_modules/lib/index.js': 'a',
    'vendor/node_modules/dep/index.js': 'a',
  };

  /** Every path a comparison shows, folders included. */
  function shownPaths(tree: TreeComparison): string[] {
    const walk = (nodes: readonly TreeNode[]): string[] =>
      nodes.flatMap((node) => [node.path, ...(node.children ? walk(node.children) : [])]);
    return walk(tree.entries);
  }

  /** Compare with the default filters, except for the exclusions given. */
  const excluding = (
    left: Record<string, string>,
    right: Record<string, string>,
    exclude: string[],
  ) => compare(left, right, { filters: { ...defaultCompareOptions.filters, exclude } });

  it('excludes a name pattern wherever it is, not only at the top', async () => {
    const { tree } = await excluding(files, files, ['*.log']);
    expect(shownPaths(tree)).not.toContain('app.log');
    expect(shownPaths(tree)).toContain('src/main.ts');
  });

  it('excludes a folder as a whole, at the top and nested under another folder', async () => {
    const { tree } = await excluding(files, files, ['node_modules/**']);
    const shown = shownPaths(tree);
    expect(shown).not.toContain('node_modules');
    expect(shown).not.toContain('node_modules/lib/index.js');
    expect(shown).toContain('vendor');
    // The nested one is covered by the same pattern, wherever it sits, while
    // the folder above it stays because other things in it are compared.
    expect(shown).not.toContain('vendor/node_modules');
    expect(shown).not.toContain('vendor/node_modules/dep/index.js');
  });

  it('excludes a folder written with or without its trailing slash', async () => {
    const { tree } = await excluding(files, files, ['node_modules/']);
    expect(shownPaths(tree)).not.toContain('node_modules/lib/index.js');
  });

  it('never hides the only place a difference is reported', async () => {
    const { tree } = await excluding(files, { ...files, 'src/main.ts': 'b' }, [
      'node_modules/**',
      'src/deep/**',
    ]);
    expect(tree.summary.modified).toBe(1);
    expect(entryOf(tree, 'src/main.ts')?.status).toBe('modified');
  });
});
