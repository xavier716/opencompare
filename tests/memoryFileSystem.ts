import type { Result } from '../src/domain/result.js';
import { err, ok } from '../src/domain/result.js';
import { ioError, type AppError } from '../src/domain/errors.js';
import type { DirEntry, FileStat, FileSystemPort } from '../src/ports/fileSystem.js';

/** Minimal deterministic filesystem for domain tests. */
export class MemoryFileSystem implements FileSystemPort {
  readonly files = new Map<string, Uint8Array>();
  readonly directories = new Set<string>(['']);
  readonly links = new Set<string>();
  /** Modification times that differ from the default; keyed by normalised path. */
  readonly mtimes = new Map<string, number>();
  writes = 0;
  removes = 0;

  seed(root: string, entries: Record<string, string>): void {
    const normalizedRoot = this.normalize(root);
    this.directories.add(normalizedRoot);
    for (const [relative, content] of Object.entries(entries)) {
      const path = this.normalize(`${normalizedRoot}/${relative}`);
      // Every ancestor must be listed, as a real directory listing would show
      // it; a file three levels deep sits in two folders, not in one.
      let ancestor = path.slice(0, path.lastIndexOf('/'));
      while (ancestor.length > 0 && !this.directories.has(ancestor)) {
        this.directories.add(ancestor);
        ancestor = ancestor.slice(0, ancestor.lastIndexOf('/'));
      }
      this.files.set(path, new TextEncoder().encode(content));
    }
  }

  /** Give one file a modification time other than the default. */
  setMtime(path: string, mtimeMs: number): void {
    this.mtimes.set(this.normalize(path), mtimeMs);
  }

  private normalize(path: string): string {
    return path.replace(/\\/g, '/').replace(/\/+$/, '');
  }

  async readDir(path: string): Promise<Result<readonly DirEntry[], AppError>> {
    const normalized = this.normalize(path);
    if (!this.directories.has(normalized)) return err(ioError(path, 'ENOENT'));
    const prefix = normalized === '' ? '' : normalized + '/';
    const names = new Map<string, DirEntry['kind']>();
    for (const key of this.directories) {
      if (!key.startsWith(prefix) || key === normalized) continue;
      const rest = key.slice(prefix.length);
      const name = rest.split('/')[0];
      if (name && !rest.includes('/')) names.set(name, 'dir');
    }
    for (const key of this.files.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const name = rest.split('/')[0];
      if (name && !rest.includes('/')) names.set(name, this.links.has(key) ? 'symlink' : 'file');
    }
    return ok(
      [...names.entries()].map(([name, kind]) => ({
        name,
        path: prefix + name,
        kind,
      })),
    );
  }

  async stat(path: string): Promise<Result<FileStat, AppError>> {
    const normalized = this.normalize(path);
    if (this.files.has(normalized)) {
      const bytes = this.files.get(normalized)!;
      return ok({
        size: bytes.length,
        mtimeMs: this.mtimes.get(normalized) ?? 1_000,
        mode: 0o644,
        kind: this.links.has(normalized) ? 'symlink' : 'file',
        isSymbolicLink: this.links.has(normalized),
      });
    }
    if (this.directories.has(normalized)) {
      return ok({ size: 0, mtimeMs: 1_000, mode: 0o755, kind: 'dir', isSymbolicLink: false });
    }
    return err(ioError(path, 'ENOENT'));
  }

  async readFile(path: string): Promise<Result<Uint8Array, AppError>> {
    const bytes = this.files.get(this.normalize(path));
    return bytes ? ok(bytes) : err(ioError(path, 'ENOENT'));
  }

  async writeFile(path: string, data: Uint8Array): Promise<Result<void, AppError>> {
    this.files.set(this.normalize(path), data);
    this.writes++;
    return ok(undefined);
  }

  async copyFile(from: string, to: string): Promise<Result<void, AppError>> {
    const bytes = this.files.get(this.normalize(from));
    if (!bytes) return err(ioError(from, 'ENOENT'));
    this.files.set(this.normalize(to), bytes);
    return ok(undefined);
  }

  async mkdir(path: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(path);
    // A POSIX absolute path must keep its leading slash: readDir and the
    // production port both work with resolve()'d absolute paths. Dropping it
    // here makes the directory invisible on Linux and macOS.
    const absolute = normalized.startsWith('/');
    let cursor = '';
    for (const part of normalized.split('/')) {
      if (part === '') continue;
      cursor = cursor === '' ? (absolute ? `/${part}` : part) : `${cursor}/${part}`;
      this.directories.add(cursor);
    }
    return ok(undefined);
  }

  async remove(path: string): Promise<Result<void, AppError>> {
    const normalized = this.normalize(path);
    for (const key of this.files.keys()) {
      if (key === normalized || key.startsWith(normalized + '/')) this.files.delete(key);
    }
    this.directories.delete(normalized);
    this.removes++;
    return ok(undefined);
  }

  async exists(path: string): Promise<Result<boolean, AppError>> {
    const normalized = this.normalize(path);
    return ok(this.files.has(normalized) || this.directories.has(normalized));
  }

  async realpath(path: string): Promise<Result<string, AppError>> {
    return ok(this.normalize(path));
  }
}
