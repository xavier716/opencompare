import * as nodePath from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  handleCopy,
  handleDiff,
  handleFolders,
  handleHex,
  type HandlerContext,
} from '../src/server/handlers.js';
import { resolveWithinRoot } from '../src/ports/nodeFileSystem.js';
import { MemoryFileSystem } from './memoryFileSystem.js';

/**
 * The request handlers are plain functions: a parsed query and a context go
 * in, a status and a body come out. These tests exercise the behaviour the
 * interface relies on, without an HTTP server in the way.
 */

const ROOT = nodePath.resolve('root');

/** The key under which the memory file system keeps a file (it uses forward slashes). */
function keyOf(name: string): string {
  return nodePath.join(ROOT, name).replace(/\\/g, '/');
}

function setup(files: Record<string, string>, prepare?: (fs: MemoryFileSystem) => void) {
  const fileSystem = new MemoryFileSystem();
  fileSystem.seed(ROOT, files);
  prepare?.(fileSystem);
  const context: HandlerContext = {
    root: ROOT,
    resolvePath: (candidate) => resolveWithinRoot(ROOT, candidate),
    fileSystem,
  };
  return { fileSystem, context };
}

interface Answer {
  readonly ok: boolean;
  readonly value?: Record<string, unknown>;
  readonly error?: string;
}

const bodyOf = (reply: { readonly body: unknown }): Answer => reply.body as Answer;
const pathOf = (name: string): string => nodePath.join(ROOT, name);

describe('text comparison through the API', () => {
  const left = '{\n  "name": "opencompare",\n  "version": "1.1.0",\n  "private": true\n}\n';
  // The same document with its keys in another order and other indentation.
  const right = '{\n    "private": true,\n    "version": "1.1.0",\n    "name": "opencompare"\n}\n';

  it('reads two JSON documents by structure by default, so order and layout are not differences', async () => {
    const { context } = setup({ 'left.json': left, 'right.json': right });
    const reply = await handleDiff(new URLSearchParams('left=left.json&right=right.json'), context);
    expect(reply.status).toBe(200);
    const value = bodyOf(reply).value ?? {};
    expect(value.mode).toBe('structured');
    expect(value.canStructure).toBe(true);
    expect((value.stats as Record<string, number>).replaced).toBe(0);
  });

  it('compares the raw text when asked to, and then the layout does differ', async () => {
    const { context } = setup({ 'left.json': left, 'right.json': right });
    const reply = await handleDiff(
      new URLSearchParams('left=left.json&right=right.json&view=text'),
      context,
    );
    const value = bodyOf(reply).value ?? {};
    expect(value.mode).toBe('text');
    expect(value.canStructure).toBe(true);
    expect((value.stats as Record<string, number>).replaced).toBeGreaterThan(0);
  });

  it('refuses a structural view of something that is not JSON, and says why', async () => {
    const { context } = setup({ 'a.txt': 'hello\n', 'b.txt': 'world\n' });
    const reply = await handleDiff(
      new URLSearchParams('left=a.txt&right=b.txt&view=structured'),
      context,
    );
    expect(reply.status).toBe(400);
    expect(bodyOf(reply).error).toContain('无法按结构比较');
  });

  it('ignores a reading mode it does not know, and falls back to the automatic one', async () => {
    const { context } = setup({ 'a.json': left, 'b.json': right });
    const reply = await handleDiff(
      new URLSearchParams('left=a.json&right=b.json&view=nonsense'),
      context,
    );
    expect(bodyOf(reply).value?.mode).toBe('structured');
  });

  it('describes each file it read, so the reader knows the encoding and the line endings', async () => {
    const { context } = setup({ 'a.txt': 'one\r\n', 'b.txt': 'one\n' });
    const reply = await handleDiff(new URLSearchParams('left=a.txt&right=b.txt'), context);
    const profile = bodyOf(reply).value?.profile as Record<string, Record<string, unknown>>;
    expect(profile.left).toBeDefined();
    expect(profile.right).toBeDefined();
  });

  it('marks a line that moved instead of reporting one removed and one added', async () => {
    const text = (order: 'abc' | 'cab') =>
      order === 'abc' ? 'alpha\nbravo\ncharlie\n' : 'charlie\nalpha\nbravo\n';
    const { context } = setup({ 'a.txt': text('abc'), 'b.txt': text('cab') });
    const on = bodyOf(
      await handleDiff(new URLSearchParams('left=a.txt&right=b.txt'), context),
    ).value;
    expect((on?.stats as Record<string, number>).moved).toBeGreaterThan(0);
    const off = bodyOf(
      await handleDiff(new URLSearchParams('left=a.txt&right=b.txt&detectMoves=false'), context),
    ).value;
    expect((off?.stats as Record<string, number>).moved).toBe(0);
  });

  it('refuses a binary file as text, and points to the right viewer', async () => {
    const { context, fileSystem } = setup({ 'a.bin': '', 'b.bin': '' });
    // The first bytes of any PNG: its eight-byte signature, then a chunk length.
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d];
    fileSystem.files.set(keyOf('a.bin'), new Uint8Array(png));
    fileSystem.files.set(keyOf('b.bin'), new Uint8Array(png.length));
    const reply = await handleDiff(new URLSearchParams('left=a.bin&right=b.bin'), context);
    expect(reply.status).toBe(400);
    expect(bodyOf(reply).error).toContain('不是文本文件');
  });

  it('refuses a folder where a file is expected', async () => {
    const { context } = setup({ 'dir/keep.txt': 'x\n', 'b.txt': 'y\n' });
    const reply = await handleDiff(new URLSearchParams('left=dir&right=b.txt'), context);
    expect(reply.status).toBe(400);
    expect(bodyOf(reply).error).toContain('文件夹');
  });

  it('never reads outside its root', async () => {
    const { context, fileSystem } = setup({ 'a.txt': 'one\n' });
    fileSystem.files.set(nodePath.resolve('outside.txt'), new TextEncoder().encode('secret\n'));
    const reply = await handleDiff(new URLSearchParams('left=a.txt&right=../outside.txt'), context);
    expect(reply.status).toBe(403);
    expect(JSON.stringify(reply.body)).not.toContain('secret');
  });
});

describe('folder comparison through the API', () => {
  const files = {
    'src/main.ts': 'export const a = 1;\n',
    'src/deep/util.ts': 'export const b = 2;\n',
    'node_modules/lib/index.js': 'old\n',
    'logs/app.log': 'noise\n',
    'notes.log': 'noise\n',
  };
  const changed = {
    'node_modules/lib/index.js': 'new\n',
    'logs/app.log': 'other\n',
    'notes.log': 'other\n',
    'src/main.ts': 'export const a = 2;\n',
  };

  /** Both sides live under the one root the handler is confined to. */
  function sides(left: Record<string, string>, right: Record<string, string>) {
    const seeded: Record<string, string> = {};
    for (const [name, content] of Object.entries(left)) seeded['left/' + name] = content;
    for (const [name, content] of Object.entries(right)) seeded['right/' + name] = content;
    return setup(seeded);
  }

  const summaryOf = async (context: HandlerContext, query: string) => {
    const reply = await handleFolders(new URLSearchParams(query), context);
    expect(reply.status).toBe(200);
    return (bodyOf(reply).value?.summary ?? {}) as Record<string, number>;
  };

  it('applies an exclude pattern at every depth, to files and folders alike', async () => {
    const { context } = sides(files, { ...files, ...changed });
    const summary = await summaryOf(
      context,
      'left=left&right=right&exclude=' + encodeURIComponent('node_modules/**, *.log'),
    );
    // Only src/main.ts is left to differ; the log two folders down is gone too.
    expect(summary.modified).toBe(1);
    expect(summary.equal).toBe(1);
  });

  it('excludes by extension at any depth, and says how many files are left', async () => {
    const { context } = sides(files, { ...files, ...changed });
    const summary = await summaryOf(
      context,
      'left=left&right=right&exclude=' + encodeURIComponent('**/*.ts'),
    );
    // Three files differ once the TypeScript files are out of the picture.
    expect(summary.modified).toBe(3);
    expect(summary.equal).toBe(0);
  });

  it('takes the time tolerance in seconds from the query', async () => {
    // The same content, written a second and a half later on the other side.
    const { context, fileSystem } = sides(files, files);
    fileSystem.setMtime(pathOf('left/src/main.ts'), 10_000);
    fileSystem.setMtime(pathOf('right/src/main.ts'), 11_500);
    const query = (tolerance: string) =>
      'left=left&right=right&criterion=mtime&timeTolerance=' + tolerance;
    expect((await summaryOf(context, query('2'))).modified).toBe(0);
    expect((await summaryOf(context, query('1'))).modified).toBe(1);
    // A tolerance that is not a number is ignored rather than guessed at.
    expect((await summaryOf(context, query('soon'))).modified).toBe(1);
  });

  it('names the folder, not a file, when a folder is given where one is expected', async () => {
    const { context } = sides(files, files);
    const reply = await handleFolders(
      new URLSearchParams('left=left/src&right=right/src'),
      context,
    );
    expect(reply.status).toBe(200);
    expect(Object.keys(bodyOf(reply).value ?? {})).toContain('entries');
  });

  it('never reads outside its root', async () => {
    const { context } = sides(files, files);
    const reply = await handleFolders(new URLSearchParams('left=left&right=../elsewhere'), context);
    expect(reply.status).toBe(403);
  });
});

describe('the hex view through the API', () => {
  /** 2,000 rows, longer than any window; one byte changed in row 200 and one in row 1,500. */
  function pair() {
    const left = new Uint8Array(2000 * 16).map((_, index) => index % 251);
    const right = new Uint8Array(left);
    right[200 * 16 + 3] = (right[200 * 16 + 3] + 1) % 256;
    right[1500 * 16] = (right[1500 * 16] + 1) % 256;
    return { left, right };
  }

  function seeded() {
    const { context, fileSystem } = setup({ 'a.bin': '', 'b.bin': '' });
    const { left, right } = pair();
    fileSystem.files.set(keyOf('a.bin'), left);
    fileSystem.files.set(keyOf('b.bin'), right);
    return { context, fileSystem };
  }

  it('gives a window of whole rows, and says how many rows the files have in all', async () => {
    const { context } = seeded();
    const reply = await handleHex(
      new URLSearchParams('left=a.bin&right=b.bin&offset=1000'),
      context,
    );
    const value = bodyOf(reply).value ?? {};
    expect(value.totalRows).toBe(2000);
    expect(value.rowBytes).toBe(16);
    // 1000 is not a row boundary; the window starts at the row that holds it.
    expect(value.offset).toBe(992);
    expect(value.length).toBe(512);
    const rows = value.rows as { readonly offset: number }[];
    expect(rows.length).toBe(512);
    expect(rows[0]?.offset).toBe(992);
    expect(value).not.toHaveProperty('target');
  });

  it('caps the window at 4,096 rows and rounds a fractional request', async () => {
    const { context } = seeded();
    const value = bodyOf(
      await handleHex(new URLSearchParams('left=a.bin&right=b.bin&length=9000.7'), context),
    ).value;
    // `length` is the size of the window asked for; the file runs out first.
    expect(value?.length).toBe(4096);
    expect((value?.rows as unknown[]).length).toBe(2000);
  });

  it('lands a navigation on the difference, a few rows below the top of its window', async () => {
    const { context } = seeded();
    const first =
      bodyOf(await handleHex(new URLSearchParams('left=a.bin&right=b.bin&nav=first'), context))
        .value ?? {};
    expect(first.firstDifference).toBe(200 * 16 + 3);
    expect(first.target).toBe(200 * 16);
    expect(first.offset).toBe(200 * 16 - 4 * 16);
    const next =
      bodyOf(
        await handleHex(
          new URLSearchParams(`left=a.bin&right=b.bin&nav=next&from=${200 * 16 + 16}`),
          context,
        ),
      ).value ?? {};
    expect(next.target).toBe(1500 * 16);
    const previous =
      bodyOf(
        await handleHex(
          new URLSearchParams(`left=a.bin&right=b.bin&nav=previous&from=${1500 * 16}`),
          context,
        ),
      ).value ?? {};
    expect(previous.target).toBe(200 * 16);
  });

  it('says so, with a target of -1, when no difference is left in that direction', async () => {
    const { context } = seeded();
    // The reader is looking at rows near the end; the answer comes back for
    // those same rows, so nothing on screen goes blank.
    const query = `left=a.bin&right=b.bin&nav=next&from=${1500 * 16 + 1}&offset=${1200 * 16}&length=512`;
    const end = bodyOf(await handleHex(new URLSearchParams(query), context)).value ?? {};
    expect(end.target).toBe(-1);
    expect(end.offset).toBe(1200 * 16);
  });

  it('never moves the last window past the end of the file', async () => {
    const { context } = seeded();
    const value =
      bodyOf(
        await handleHex(
          new URLSearchParams(`left=a.bin&right=b.bin&offset=${1900 * 16}&length=512`),
          context,
        ),
      ).value ?? {};
    // 2,000 rows in all, a 512-row window: the latest it can start is row 1,488.
    expect(value.offset).toBe(1488 * 16);
    expect((value.rows as unknown[]).length).toBe(512);
  });

  it('never answers "first" with a row when the files are identical', async () => {
    const { context, fileSystem } = seeded();
    // The right file is rewritten to match, and says so through its time.
    fileSystem.files.set(keyOf('b.bin'), fileSystem.files.get(keyOf('a.bin')) ?? new Uint8Array());
    fileSystem.setMtime(keyOf('b.bin'), 2_000);
    const value =
      bodyOf(await handleHex(new URLSearchParams('left=a.bin&right=b.bin&nav=first'), context))
        .value ?? {};
    expect(value.firstDifference).toBe(-1);
    expect(value.target).toBe(-1);
  });

  it('never trusts bytes for long, even when size and time did not change', async () => {
    // A FAT volume stamps files in steps of two seconds: a file rewritten to
    // the same length inside one step looks untouched. Size and time cannot
    // tell the difference, so the cache must not live on them alone.
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { context, fileSystem } = seeded();
      const query = new URLSearchParams('left=a.bin&right=b.bin&nav=first');
      const firstDifference = () =>
        handleHex(query, context).then((reply) => bodyOf(reply).value?.firstDifference);
      expect(await firstDifference()).toBe(200 * 16 + 3);
      fileSystem.files.set(
        keyOf('b.bin'),
        fileSystem.files.get(keyOf('a.bin')) ?? new Uint8Array(),
      );
      // Inside one burst of requests the bytes read a moment ago are still
      // served: that is the cache's whole lifetime, and its only blind spot.
      expect(await firstDifference()).toBe(200 * 16 + 3);
      vi.setSystemTime(Date.now() + 6_000);
      expect(await firstDifference()).toBe(-1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the cache to one file system, never sharing bytes between two', async () => {
    const query = new URLSearchParams('left=a.bin&right=b.bin&nav=first');
    const first = seeded();
    expect(bodyOf(await handleHex(query, first.context)).value?.firstDifference).toBe(200 * 16 + 3);
    // A second root holds the same names with other contents; it must be read.
    const { left, right } = pair();
    const second = setup({ 'a.bin': '', 'b.bin': '' });
    second.fileSystem.files.set(keyOf('a.bin'), left);
    second.fileSystem.files.set(keyOf('b.bin'), left);
    expect(bodyOf(await handleHex(query, second.context)).value?.firstDifference).toBe(-1);
  });

  it('refuses a folder', async () => {
    const { context } = setup({ 'dir/keep.txt': 'x\n' });
    const reply = await handleHex(new URLSearchParams('left=dir&right=dir'), context);
    expect(reply.status).toBe(400);
  });
});

describe('copying one file to the other side', () => {
  it('does nothing without an explicit confirmation', async () => {
    const { context, fileSystem } = setup({ 'a.txt': 'left\n' });
    const reply = await handleCopy(
      { source: 'a.txt', destination: 'b.txt', confirm: 'yes' },
      context,
    );
    expect(reply.status).toBe(400);
    expect(fileSystem.files.has(keyOf('b.txt'))).toBe(false);
  });

  it('copies, then proves the copy by digest', async () => {
    const { context, fileSystem } = setup({ 'a.txt': 'left\n' });
    const reply = await handleCopy(
      { source: 'a.txt', destination: 'new/b.txt', confirm: true },
      context,
    );
    expect(reply.status).toBe(200);
    const value = bodyOf(reply).value ?? {};
    expect(value.verified).toBe('sha256');
    expect(value.size).toBe(5);
    expect(new TextDecoder().decode(fileSystem.files.get(keyOf('new/b.txt')))).toBe('left\n');
  });

  it('leaves an existing file alone until overwrite is chosen, then replaces it', async () => {
    const { context, fileSystem } = setup({ 'a.txt': 'newer\n', 'b.txt': 'older\n' });
    const refused = await handleCopy(
      { source: 'a.txt', destination: 'b.txt', confirm: true },
      context,
    );
    expect(refused.status).toBe(409);
    expect(new TextDecoder().decode(fileSystem.files.get(keyOf('b.txt')))).toBe('older\n');
    const replaced = await handleCopy(
      { source: 'a.txt', destination: 'b.txt', confirm: true, overwrite: true },
      context,
    );
    expect(replaced.status).toBe(200);
    expect(new TextDecoder().decode(fileSystem.files.get(keyOf('b.txt')))).toBe('newer\n');
  });

  it('never replaces a folder with a file', async () => {
    const { context, fileSystem } = setup({ 'a.txt': 'x\n', 'target/keep.txt': 'y\n' });
    const reply = await handleCopy(
      { source: 'a.txt', destination: 'target', confirm: true, overwrite: true },
      context,
    );
    expect(reply.status).toBe(400);
    expect(fileSystem.files.has(keyOf('target/keep.txt'))).toBe(true);
  });

  it('refuses a folder as the source, a file onto itself, and a path outside the root', async () => {
    const { context } = setup({ 'a.txt': 'x\n', 'dir/keep.txt': 'y\n' });
    const folder = await handleCopy(
      { source: 'dir', destination: 'c.txt', confirm: true },
      context,
    );
    expect(folder.status).toBe(400);
    const itself = await handleCopy(
      { source: 'a.txt', destination: 'a.txt', confirm: true },
      context,
    );
    expect(itself.status).toBe(400);
    const escaping = await handleCopy(
      { source: 'a.txt', destination: '../elsewhere.txt', confirm: true },
      context,
    );
    expect(escaping.status).toBe(403);
  });
});
