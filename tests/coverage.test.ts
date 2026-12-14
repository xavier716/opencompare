import { describe, expect, it } from 'vitest';
import { collect, err, flatMap, isErr, isOk, map, ok, unwrapOr } from '../src/domain/result.js';
import {
  conflictError,
  formatError,
  invalidPath,
  ioError,
  limitExceeded,
  parseError,
  validationError,
} from '../src/domain/errors.js';
import { compileRules, defaultComparisonRules, defaultSyncOptions } from '../src/domain/rules.js';
import { diffText } from '../src/core/diff/textDiff.js';
import { executePlan } from '../src/core/sync/executor.js';
import { planSync } from '../src/core/sync/planner.js';
import { compareTrees } from '../src/core/compare/treeCompare.js';
import { defaultCompareOptions } from '../src/domain/rules.js';
import { listSessions, loadSession, saveSession } from '../src/core/sessions.js';
import { MemoryFileSystem } from './memoryFileSystem.js';
import { readFileOnly } from '../src/ports/fileSystem.js';
import { resolveUserPath, resolveWithinRoot } from '../src/ports/nodeFileSystem.js';
import * as nodePath from 'node:path';

describe('result algebra', () => {
  it('maps and flat-maps successful values', () => {
    expect(map(ok(2), (value) => value * 3)).toEqual(ok(6));
    expect(flatMap(ok(2), (value) => ok(value + 1))).toEqual(ok(3));
    expect(flatMap(ok(2), () => err('boom'))).toEqual(err('boom'));
  });

  it('short-circuits failures', () => {
    const failure = err('bad');
    expect(map(failure, () => 1)).toBe(failure);
    expect(flatMap(failure, () => ok(1))).toBe(failure);
    expect(unwrapOr(failure, 7)).toBe(7);
    expect(isOk(ok(1))).toBe(true);
    expect(isErr(failure)).toBe(true);
  });

  it('collects values or the first error', () => {
    expect(collect([ok(1), ok(2)])).toEqual(ok([1, 2]));
    expect(collect([ok(1), err('no'), err('later')])).toEqual(err('no'));
  });
});

describe('tagged errors', () => {
  it('formats every error kind', () => {
    const errors = [
      invalidPath('../x', 'escapes'),
      ioError('/tmp/x', 'ENOENT'),
      parseError('bad json'),
      validationError('field', 'wrong'),
      limitExceeded('edits', 100, 'too many'),
      conflictError('a.txt', 'both changed'),
    ];
    for (const error of errors) {
      expect(formatError(error).length).toBeGreaterThan(0);
    }
    expect(formatError(errors[0]!)).toContain('Invalid path');
    expect(formatError(errors[5]!)).toContain('Conflict');
  });
});

describe('comparison rules', () => {
  const run = (left: string, right: string, overrides: Partial<typeof defaultComparisonRules>) => {
    const compiled = compileRules({ ...defaultComparisonRules, ...overrides });
    if (!compiled.ok) throw new Error('bad rules');
    const result = diffText(left, right, compiled.value);
    if (!result.ok) throw new Error('diff failed');
    return result.value;
  };

  it('supports trim, collapse and all whitespace modes', () => {
    expect(run(' a ', 'a', { whitespace: 'trim' }).stats.replaced).toBe(0);
    expect(run('a   b', 'a b', { whitespace: 'collapse' }).stats.replaced).toBe(0);
    expect(run('a b c', 'abc', { whitespace: 'all' }).stats.replaced).toBe(0);
  });

  it('ignores comments and blank lines', () => {
    expect(run('// old\n', '// new\n', { ignoreComments: ['//'] }).stats.replaced).toBe(0);
    // A blank line and an unrelated line share nothing: one is removed, one is
    // added. They are not shown as one line whose content differs.
    const blank = run('\n', 'x\n', { ignoreBlankLines: true });
    expect(blank.stats.replaced).toBe(0);
    expect(blank.stats.deleted).toBe(1);
    expect(blank.stats.inserted).toBe(1);
  });
});

describe('sync edge cases', () => {
  const LEFT = nodePath.resolve('/edge-left');
  const RIGHT = nodePath.resolve('/edge-right');

  it('deletes mirrored targets', async () => {
    const fs = new MemoryFileSystem();
    fs.seed(LEFT, { 'only-left.txt': 'a' });
    fs.seed(RIGHT, { 'only-right.txt': 'b' });
    const comparison = await compareTrees(fs, LEFT, RIGHT, defaultCompareOptions);
    if (!comparison.ok) throw new Error('comparison failed');
    const plan = planSync(comparison.value, { ...defaultSyncOptions, mirror: true });
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: false });
    expect(outcomes.ok).toBe(true);
    if (!outcomes.ok) return;
    expect(outcomes.value.some((item) => item.action.kind === 'delete' && item.ok)).toBe(true);
  });

  it('skips overwrites when configured', async () => {
    const fs = new MemoryFileSystem();
    fs.seed(LEFT, { 'same.txt': 'left' });
    fs.seed(RIGHT, { 'same.txt': 'right' });
    const comparison = await compareTrees(fs, LEFT, RIGHT, defaultCompareOptions);
    if (!comparison.ok) throw new Error('comparison failed');
    const plan = planSync(comparison.value, { ...defaultSyncOptions, overwriteModified: false });
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: false });
    expect(outcomes.ok).toBe(true);
    if (!outcomes.ok) return;
    expect(outcomes.value[0]?.action.kind).toBe('skip');
  });

  it('copies from right to left', async () => {
    const fs = new MemoryFileSystem();
    fs.seed(LEFT, { 'a.txt': 'left' });
    fs.seed(RIGHT, { 'a.txt': 'left', 'new.txt': 'from right' });
    const comparison = await compareTrees(fs, LEFT, RIGHT, defaultCompareOptions);
    if (!comparison.ok) throw new Error('comparison failed');
    const plan = planSync(comparison.value, { ...defaultSyncOptions, direction: 'rightToLeft' });
    if (!plan.ok) throw new Error('plan failed');
    const outcomes = await executePlan(fs, plan.value, { dryRun: false });
    expect(outcomes.ok).toBe(true);
    const copied = await fs.readFile(nodePath.join(LEFT, 'new.txt'));
    expect(copied.ok && new TextDecoder().decode(copied.value)).toBe('from right');
  });
});

describe('session persistence', () => {
  it('saves, loads and lists sessions through the filesystem port', async () => {
    const fs = new MemoryFileSystem();
    const directory = nodePath.resolve('/sessions');
    await fs.mkdir(directory);
    const session = {
      id: '1',
      name: 'demo',
      left: 'a.txt',
      right: 'b.txt',
      kind: 'files' as const,
      rules: defaultComparisonRules,
      filters: defaultCompareOptions.filters,
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const saved = await saveSession(fs, nodePath.join(directory, 'demo.json'), session);
    expect(saved.ok).toBe(true);
    const loaded = await loadSession(fs, nodePath.join(directory, 'demo.json'));
    expect(loaded.ok && loaded.value.name).toBe('demo');
    const listed = await listSessions(fs, directory);
    expect(listed.ok && listed.value).toHaveLength(1);
  });

  it('reports malformed session files', async () => {
    const fs = new MemoryFileSystem();
    const path = nodePath.resolve('/bad.json');
    await fs.writeFile(path, new TextEncoder().encode('{ broken'));
    const loaded = await loadSession(fs, path);
    expect(loaded.ok).toBe(false);
  });
});

describe('user path resolution', () => {
  const root = nodePath.resolve('demo-root');
  const outside = nodePath.resolve('outside-root', 'data');

  it('bounds absolute paths to root by default', () => {
    const blocked = resolveUserPath(root, outside, false);
    expect(blocked.ok).toBe(false);
    const inside = resolveUserPath(root, nodePath.join(root, 'sub'), false);
    expect(inside.ok && inside.value).toBe(nodePath.join(root, 'sub'));
  });

  it('accepts any absolute path when explicitly allowed', () => {
    const allowed = resolveUserPath(root, outside, true);
    expect(allowed.ok && allowed.value).toBe(outside);
  });

  it('still rejects relative traversal when any path is allowed', () => {
    expect(resolveUserPath(root, '../escape', true).ok).toBe(false);
    expect(resolveWithinRoot(root, 'ok/file').ok).toBe(true);
  });
});

describe('file-only reads', () => {
  it('reads files and rejects directories with a clear validation error', async () => {
    const fs = new MemoryFileSystem();
    fs.seed('/data', { 'a.txt': 'content' });
    const file = await readFileOnly(fs, '/data/a.txt');
    expect(file.ok).toBe(true);
    const directory = await readFileOnly(fs, '/data');
    expect(directory.ok).toBe(false);
    expect(directory.ok === false && directory.error.kind).toBe('Validation');
    expect(directory.ok === false && directory.error.message).toContain('请改用文件夹对比');
  });
});
