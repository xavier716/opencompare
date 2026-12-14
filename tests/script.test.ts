import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseScript, runScript } from '../src/core/script/runner.js';

let directory: string;
const pathOf = (name: string): string => nodePath.join(directory, name);

beforeAll(async () => {
  directory = await mkdtemp(nodePath.join(tmpdir(), 'opencompare-script-'));
  await writeFile(pathOf('a.txt'), 'alpha\nbeta\n');
  await writeFile(pathOf('b.txt'), 'alpha\nBETA\n');
  await writeFile(pathOf('a.csv'), 'id,v\n1,10\n');
  await writeFile(pathOf('b.csv'), 'id,v\n1,12\n');
  await writeFile(pathOf('script.json'), '');
});

afterAll(async () => {
  await import('node:fs/promises').then((fs) => fs.rm(directory, { recursive: true, force: true }));
});

describe('script processor', () => {
  it('validates the script schema', () => {
    expect(parseScript('{ broken').ok).toBe(false);
    expect(parseScript('{"version":2,"steps":[]}').ok).toBe(false);
    expect(parseScript('{"version":1,"steps":[]}').ok).toBe(false);
    const valid = parseScript(
      '{"version":1,"steps":[{"op":"text","left":"a.txt","right":"b.txt"}]}',
    );
    expect(valid.ok).toBe(true);
  });

  it('runs text, table and report steps', async () => {
    const script = parseScript(
      JSON.stringify({
        version: 1,
        steps: [
          { op: 'text', left: 'a.txt', right: 'b.txt', name: '文本对比' },
          { op: 'table', left: 'a.csv', right: 'b.csv', name: '表格对比' },
          { op: 'report', path: 'result.html', name: '生成报告' },
        ],
      }),
    );
    expect(script.ok).toBe(true);
    if (!script.ok) return;
    const result = await runScript(script.value, { cwd: directory, dryRun: false });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.failed).toBe(0);
    expect(result.value.logs).toHaveLength(3);
    expect(result.value.html).toContain('OpenCompare 脚本报告');
    expect(await readFile(pathOf('result.html'), 'utf8')).toContain('文本对比');
  });

  it('respects dry-run and reports failures', async () => {
    const script = parseScript(
      JSON.stringify({
        version: 1,
        steps: [
          { op: 'text', left: 'missing.txt', right: 'b.txt' },
          { op: 'report', path: 'dry.html' },
        ],
      }),
    );
    expect(script.ok).toBe(true);
    if (!script.ok) return;
    const result = await runScript(script.value, { cwd: directory, dryRun: true });
    expect(result.ok && result.value.failed).toBe(1);
    expect(result.ok && result.value.logs[1]?.detail).toContain('dry-run');
  });

  it('refuses sync-apply without confirmation', async () => {
    const script = parseScript(
      JSON.stringify({
        version: 1,
        steps: [{ op: 'sync-apply', left: '.', right: '.', name: '同步' }],
      }),
    );
    expect(script.ok).toBe(true);
    if (!script.ok) return;
    const result = await runScript(script.value, { cwd: directory, dryRun: false });
    expect(result.ok && result.value.logs[0]?.detail).toContain('confirm');
  });
});
