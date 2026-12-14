import * as nodePath from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareTrees } from '../src/core/compare/treeCompare.js';
import { executePlan } from '../src/core/sync/executor.js';
import { planSync, validatePlan } from '../src/core/sync/planner.js';
import { defaultCompareOptions, defaultSyncOptions } from '../src/domain/rules.js';
import { normalizeRelativePath, resolveWithinRoot } from '../src/ports/nodeFileSystem.js';
import { MemoryFileSystem } from './memoryFileSystem.js';

const LEFT = nodePath.resolve('/left');
const RIGHT = nodePath.resolve('/right');

async function fixture() {
  const fs = new MemoryFileSystem();
  fs.seed(LEFT, { 'a.txt': 'same', 'b.txt': 'left', 'only.txt': 'x' });
  fs.seed(RIGHT, { 'a.txt': 'same', 'b.txt': 'right', 'extra.txt': 'y' });
  const comparison = await compareTrees(fs, LEFT, RIGHT, defaultCompareOptions);
  if (!comparison.ok) throw new Error('comparison failed');
  return { fs, comparison: comparison.value };
}

describe('directory comparison', () => {
  it('classifies files by content digest', async () => {
    const { comparison } = await fixture();
    expect(comparison.summary).toEqual({
      equal: 1,
      leftOnly: 1,
      rightOnly: 1,
      modified: 1,
      typeChanged: 0,
      folders: { equal: 0, modified: 0, leftOnly: 0, rightOnly: 0 },
    });
    const modified = comparison.entries.find((entry) => entry.path === 'b.txt');
    expect(modified?.status).toBe('modified');
    expect(modified?.left?.size).not.toBe(modified?.right?.size);
  });

  it('supports include and exclude globs', async () => {
    const fs = new MemoryFileSystem();
    fs.seed('/l', { 'keep.ts': 'a', 'skip.log': 'b' });
    fs.seed('/r', { 'keep.ts': 'c', 'skip.log': 'b' });
    const comparison = await compareTrees(fs, '/l', '/r', {
      ...defaultCompareOptions,
      filters: { ...defaultCompareOptions.filters, exclude: ['**/*.log'] },
    });
    expect(comparison.ok).toBe(true);
    if (!comparison.ok) return;
    expect(comparison.value.summary.modified).toBe(1);
    expect(comparison.value.entries.some((entry) => entry.path === 'skip.log')).toBe(false);
  });

  it('reports missing directories as errors', async () => {
    const fs = new MemoryFileSystem();
    const result = await compareTrees(fs, '/missing', '/also-missing', defaultCompareOptions);
    expect(result.ok).toBe(false);
  });
});

describe('sync planner', () => {
  it('is deterministic and respects direction', async () => {
    const { comparison } = await fixture();
    const plan = planSync(comparison, defaultSyncOptions);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.actions.map((action) => action.relativePath)).toEqual(['b.txt', 'only.txt']);
    expect(plan.value.actions.map((action) => action.kind)).toEqual(['update', 'copy']);
  });

  it('deletes extra targets only in mirror mode', async () => {
    const { comparison } = await fixture();
    const plan = planSync(comparison, { ...defaultSyncOptions, mirror: true });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(
      plan.value.actions.some(
        (action) => action.kind === 'delete' && action.relativePath === 'extra.txt',
      ),
    ).toBe(true);
  });

  it('marks modifications as conflicts in two-way mode', async () => {
    const { comparison } = await fixture();
    const plan = planSync(comparison, { ...defaultSyncOptions, direction: 'twoWay' });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.value.summary.conflict).toBe(1);
    expect(validatePlan(plan.value).ok).toBe(true);
  });
});

describe('sync executor', () => {
  it('does not write anything in dry-run mode', async () => {
    const { fs, comparison } = await fixture();
    const plan = planSync(comparison, defaultSyncOptions);
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: true });
    expect(outcomes.ok).toBe(true);
    expect(fs.writes).toBe(0);
    expect(outcomes.ok && outcomes.value.every((item) => item.ok)).toBe(true);
  });

  it('copies and verifies content when applied', async () => {
    const { fs, comparison } = await fixture();
    const plan = planSync(comparison, defaultSyncOptions);
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: false });
    expect(outcomes.ok).toBe(true);
    const copied = await fs.readFile(nodePath.join(RIGHT, 'only.txt'));
    expect(copied.ok && new TextDecoder().decode(copied.value)).toBe('x');
    const updated = await fs.readFile(nodePath.join(RIGHT, 'b.txt'));
    expect(updated.ok && new TextDecoder().decode(updated.value)).toBe('left');
  });

  it('refuses to write through symbolic links', async () => {
    const { fs, comparison } = await fixture();
    const target = nodePath.join(RIGHT, 'only.txt').split(nodePath.sep).join('/');
    fs.files.set(target, new TextEncoder().encode('old'));
    fs.links.add(target);
    const plan = planSync(comparison, defaultSyncOptions);
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: false });
    expect(outcomes.ok).toBe(true);
    if (!outcomes.ok) return;
    const action = outcomes.value.find((item) => item.action.relativePath === 'only.txt');
    expect(action?.ok).toBe(false);
    expect(action?.message).toContain('symbolic link');
  });
});

describe('path safety', () => {
  it('rejects absolute and parent-traversing relative paths', () => {
    expect(normalizeRelativePath('../secret').ok).toBe(false);
    expect(normalizeRelativePath('/etc/passwd').ok).toBe(false);
    expect(resolveWithinRoot('/root', 'sub/../../escape').ok).toBe(false);
    expect(resolveWithinRoot('/root', 'sub/file.txt').ok).toBe(true);
  });
});
