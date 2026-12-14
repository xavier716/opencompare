import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import nodePath from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const launch = require('../src/desktop/launch.cjs') as {
  clampBounds: (
    bounds: { x: number; y: number; width: number; height: number } | null,
    workArea: { x: number; y: number; width: number; height: number },
  ) => { x: number; y: number; width: number; height: number } | null;
  comparisonQuery: (
    paths: string[],
    stat?: (path: string) => { isDirectory: () => boolean },
  ) => string | null;
  pathsFromArgv: (argv: string[], ignore?: string[]) => string[];
};

const workArea = { x: 0, y: 0, width: 1920, height: 1080 };
const isFile = () => ({ isDirectory: () => false });
const isDir = () => ({ isDirectory: () => true });
const queryObject = (query: string): URLSearchParams => new URLSearchParams(query);

function fixture() {
  const root = mkdtempSync(nodePath.join(tmpdir(), 'opencmp-launch-'));
  mkdirSync(nodePath.join(root, 'one'));
  mkdirSync(nodePath.join(root, 'two'));
  writeFileSync(nodePath.join(root, 'a.txt'), 'a');
  writeFileSync(nodePath.join(root, 'b.txt'), 'b');
  return root;
}

describe('desktop startup', () => {
  it('takes only paths that exist, and leaves flags and the app itself out', () => {
    const root = fixture();
    const left = nodePath.join(root, 'a.txt');
    const right = nodePath.join(root, 'b.txt');
    const paths = launch.pathsFromArgv(
      ['electron.exe', '.', '--flag', left, right, nodePath.join(root, 'gone'), left],
      ['electron.exe', root],
    );
    expect(paths).toEqual([left, right]);
  });

  it('opens two folders on the folder screen', () => {
    const query = launch.comparisonQuery(['C:/a', 'C:/b'], isDir);
    expect(query).not.toBeNull();
    expect(queryObject(query ?? '').get('tab')).toBe('folders');
    expect(queryObject(query ?? '').get('left')).toBe('C:/a');
    expect(queryObject(query ?? '').get('right')).toBe('C:/b');
  });

  it('opens two binary files on the hex screen and mixed types as text', () => {
    const binary = launch.comparisonQuery(['C:/a.png', 'C:/b.PNG'], isFile);
    expect(queryObject(binary ?? '').get('tab')).toBe('binary');
    const mixed = launch.comparisonQuery(['C:/a.png', 'C:/b.txt'], isFile);
    expect(queryObject(mixed ?? '').get('tab')).toBe('text');
  });

  it('accepts one path as the left side only', () => {
    const query = launch.comparisonQuery(['C:/a.txt'], isFile);
    expect(queryObject(query ?? '').get('left')).toBe('C:/a.txt');
    expect(queryObject(query ?? '').has('right')).toBe(false);
    expect(launch.comparisonQuery([])).toBeNull();
  });

  it('brings a restored window back onto the current screen', () => {
    expect(
      launch.clampBounds({ x: -2000, y: -2000, width: 1440, height: 920 }, workArea),
    ).toMatchObject({ x: 0, y: 0, width: 1440, height: 920 });
    expect(
      launch.clampBounds({ x: 10, y: 10, width: 10000, height: 8000 }, workArea),
    ).toMatchObject({ width: 1920, height: 1080 });
    expect(launch.clampBounds({ x: 0, y: 0, width: 200, height: 200 }, workArea)).toBeNull();
  });
});
