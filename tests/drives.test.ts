import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DriveCatalog } from '../src/server/drives.js';

const OPTIONS = { platform: 'win32' as const, probeTimeoutMs: 1000, freshMs: 10_000 };

interface Harness {
  readonly catalog: DriveCatalog;
  readonly probes: string[];
  readonly pending: Map<string, (value: boolean) => void>;
}

/**
 * A catalog wired to a scripted disk: `present` drives answer at once, every
 * drive in `hanging` never answers until its resolver is called.
 */
function harness(present: readonly string[], hanging: readonly string[] = []): Harness {
  const probes: string[] = [];
  const pending = new Map<string, (value: boolean) => void>();
  const catalog = new DriveCatalog(
    (root) =>
      new Promise<boolean>((resolve, reject) => {
        probes.push(root);
        if (hanging.includes(root)) {
          pending.set(root, resolve);
          return;
        }
        if (present.includes(root)) resolve(true);
        else reject(new Error('ENOENT'));
      }),
    OPTIONS,
  );
  return { catalog, probes, pending };
}

/** Let already-settled promises run their continuations. */
async function flush(turns = 12): Promise<void> {
  for (let index = 0; index < turns; index++) await Promise.resolve();
}

describe('DriveCatalog', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('lists the drives that answer, in alphabetical order', async () => {
    const { catalog, probes } = harness(['D:\\', 'C:\\']);
    const listing = catalog.list();
    await flush();
    expect(await listing).toEqual(['C:\\', 'D:\\']);
    expect(probes).toHaveLength(26);
  });

  it('does not touch the disk on platforms without drive letters', async () => {
    const probe = vi.fn(async () => true);
    const catalog = new DriveCatalog(probe, { ...OPTIONS, platform: 'linux' });
    expect(await catalog.list()).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });

  it('answers without a drive that never responds, once the timeout passes', async () => {
    const { catalog } = harness(['C:\\'], ['Z:\\']);
    const listing = catalog.list();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await listing).toEqual(['C:\\']);
  });

  it('adds a slow drive once it finally answers', async () => {
    const { catalog, pending } = harness(['C:\\'], ['Z:\\']);
    const listing = catalog.list();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await listing).toEqual(['C:\\']);

    pending.get('Z:\\')?.(true);
    await flush();
    expect(catalog.peek()).toEqual(['C:\\', 'Z:\\']);
  });

  it('ignores a late answer that says the drive is absent', async () => {
    const { catalog, pending } = harness(['C:\\'], ['Z:\\']);
    const listing = catalog.list();
    await vi.advanceTimersByTimeAsync(1000);
    await listing;

    pending.get('Z:\\')?.(false);
    await flush();
    expect(catalog.peek()).toEqual(['C:\\']);
  });

  it('treats a probe that throws outright as an absent drive', async () => {
    const broken = new DriveCatalog(() => {
      throw new Error('disk gone');
    }, OPTIONS);
    expect(await broken.list()).toEqual([]);
    expect(broken.peek()).toEqual([]);
  });

  it('does not mistake "answered, but not a drive" for a present drive', async () => {
    const catalog = new DriveCatalog(async (root) => root === 'D:\\', OPTIONS);
    expect(await catalog.list()).toEqual(['D:\\']);
  });

  it('reuses a fresh answer instead of probing again', async () => {
    const { catalog, probes } = harness(['C:\\']);
    await catalog.list();
    await flush();
    vi.setSystemTime(5_000);

    expect(await catalog.list()).toEqual(['C:\\']);
    expect(probes).toHaveLength(26);
  });

  it('shares one probe round between concurrent callers', async () => {
    const { catalog, probes } = harness(['C:\\', 'E:\\']);
    const listings = [catalog.list(), catalog.list(), catalog.list()];
    await flush();

    expect(await Promise.all(listings)).toEqual([
      ['C:\\', 'E:\\'],
      ['C:\\', 'E:\\'],
      ['C:\\', 'E:\\'],
    ]);
    expect(probes).toHaveLength(26);
  });

  it('peek answers at once: empty before the first answer, cached afterwards', async () => {
    const { catalog } = harness(['C:\\']);
    expect(catalog.peek()).toEqual([]);

    await flush();
    expect(catalog.peek()).toEqual(['C:\\']);
  });

  it('peek refreshes a stale answer in the background without delaying the caller', async () => {
    const { catalog, probes } = harness(['C:\\']);
    await catalog.list();
    await flush();
    vi.setSystemTime(60_000);

    // The caller gets the old answer immediately; only afterwards does a new
    // probe round start.
    expect(catalog.peek()).toEqual(['C:\\']);
    expect(probes).toHaveLength(26);
    await flush();
    expect(probes).toHaveLength(52);
  });
});
