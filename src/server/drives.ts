import { stat } from 'node:fs/promises';

/**
 * Drive letter catalog for the browse endpoint.
 *
 * Asking the operating system whether `Z:\` exists can block for as long as the
 * device takes to answer. A mapped network drive whose server is unreachable
 * holds the call for the full SMB timeout — about twenty seconds on Windows —
 * and the answer is cached by the OS for only a minute or two afterwards.
 *
 * Listing a directory must never wait on that, so the catalog answers from
 * cache and bounds every probe. `peek()` is the call for anything on a request's
 * critical path; `list()` is for the one screen that really needs the answer.
 */

export interface DriveCatalogOptions {
  /** A drive that has not answered within this time counts as absent for that round. */
  readonly probeTimeoutMs?: number;
  /** A cached answer younger than this is returned without touching the disk. */
  readonly freshMs?: number;
  readonly platform?: NodeJS.Platform;
}

export type DriveProbe = (root: string) => Promise<boolean>;

const DEFAULTS = { probeTimeoutMs: 1500, freshMs: 60_000, platform: process.platform } as const;

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

interface RequiredOptions {
  readonly probeTimeoutMs: number;
  readonly freshMs: number;
  readonly platform: NodeJS.Platform;
}

export class DriveCatalog {
  private readonly options: RequiredOptions;
  private cached: string[] | null = null;
  private answeredAt = 0;
  private refreshing: Promise<readonly string[]> | null = null;

  constructor(
    private readonly probe: DriveProbe,
    options: DriveCatalogOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  /**
   * The last known drive list, returned at once. A stale answer triggers a
   * refresh in the background; an absent one comes back empty rather than
   * waiting, and the first probe is started so the answer exists next time.
   */
  peek(): readonly string[] {
    if (this.cached === null || Date.now() - this.answeredAt > this.options.freshMs) {
      void this.refresh().catch(() => undefined);
    }
    return this.cached ?? [];
  }

  /** The drive list, waiting for a probe only when no fresh answer exists. */
  list(): Promise<readonly string[]> {
    if (this.cached !== null && Date.now() - this.answeredAt <= this.options.freshMs) {
      return Promise.resolve(this.cached);
    }
    return this.refresh();
  }

  /** Concurrent callers share one probe round instead of piling up on the disk. */
  private refresh(): Promise<readonly string[]> {
    if (this.refreshing) return this.refreshing;
    const round = (async () => {
      const found = this.options.platform === 'win32' ? await this.probeAll() : [];
      this.cached = found;
      this.answeredAt = Date.now();
      return found;
    })();
    this.refreshing = round.finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private async probeAll(): Promise<string[]> {
    const roots = LETTERS.map((letter) => `${letter}:\\`);
    // Deferred, so a probe that throws synchronously is still only a rejected answer.
    const pending = roots.map((root) =>
      Promise.resolve()
        .then(() => this.probe(root))
        .then(
          (present) => present === true,
          () => false,
        ),
    );
    const answered = await Promise.all(pending.map((result) => this.withinTimeout(result)));
    const found = roots.filter((_root, index) => answered[index] === true);
    // A slow device may still answer later. Fold it into the answer so an
    // unreachable network drive reappears as soon as it is back, without ever
    // having delayed anyone.
    pending.forEach((result, index) => {
      const root = roots[index];
      if (root === undefined || answered[index] === true) return;
      void result.then((present) => {
        if (present && this.cached !== null && !this.cached.includes(root)) {
          this.cached = [...this.cached, root].sort();
        }
      });
    });
    return found;
  }

  private withinTimeout(result: Promise<boolean>): Promise<boolean> {
    return new Promise((resolve) => {
      let settled = false;
      const settle = (value: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => settle(false), this.options.probeTimeoutMs);
      result.then(settle);
    });
  }
}

/** True when the path is a drive root that can be entered. */
export async function probeDriveRoot(root: string): Promise<boolean> {
  try {
    return (await stat(root)).isDirectory();
  } catch {
    return false;
  }
}
