import { createHash } from 'node:crypto';
import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as nodePath from 'node:path';
import { invalidPath, type AppError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import {
  attemptAsync,
  describeCause,
  type DirEntry,
  type FileStat,
  type FileSystemPort,
} from './fileSystem.js';

const WINDOWS = process.platform === 'win32';

function samePath(left: string, right: string): boolean {
  return WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function within(root: string, candidate: string): boolean {
  const prefix = root.endsWith(nodePath.sep) ? root : root + nodePath.sep;
  const candidateLower = WINDOWS ? candidate.toLowerCase() : candidate;
  const rootLower = WINDOWS ? root.toLowerCase() : root;
  const prefixLower = WINDOWS ? prefix.toLowerCase() : prefix;
  return samePath(rootLower, candidateLower) || candidateLower.startsWith(prefixLower);
}

/** Normalize a user-supplied relative path. Absolute paths and `..` are rejected. */
export function normalizeRelativePath(input: string): Result<string, AppError> {
  if (input.length === 0 || input.includes('\0') || nodePath.isAbsolute(input)) {
    return err(invalidPath(input, 'expected a non-empty relative path'));
  }
  const normalized = nodePath.normalize(input).split(nodePath.sep).join('/');
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    return err(invalidPath(input, 'path escapes its root'));
  }
  return ok(normalized);
}

/** Resolve a relative path and prove it stays inside the given root. */
export function resolveWithinRoot(root: string, relative: string): Result<string, AppError> {
  const normalized = normalizeRelativePath(relative);
  if (!normalized.ok) return normalized;
  const rootAbs = nodePath.resolve(root);
  const candidate = nodePath.resolve(rootAbs, normalized.value);
  return within(rootAbs, candidate)
    ? ok(candidate)
    : err(invalidPath(relative, 'path escapes its root'));
}

/**
 * Resolve a user-supplied path. By default absolute paths must stay inside
 * `root`; with `allowAnyPath` an absolute path may point anywhere on this
 * machine. Relative paths are always bounded to `root` and reject `..`.
 */
export function resolveUserPath(
  root: string,
  candidate: string,
  allowAnyPath: boolean,
): Result<string, AppError> {
  if (nodePath.isAbsolute(candidate)) {
    if (allowAnyPath) return ok(nodePath.resolve(candidate));
    return resolveWithinRoot(root, nodePath.relative(root, nodePath.resolve(candidate)));
  }
  return resolveWithinRoot(root, candidate);
}

function entryKind(dirent: Dirent): DirEntry['kind'] {
  if (dirent.isSymbolicLink()) return 'symlink';
  if (dirent.isDirectory()) return 'dir';
  return 'file';
}

export class NodeFileSystem implements FileSystemPort {
  async readDir(path: string): Promise<Result<readonly DirEntry[], AppError>> {
    return attemptAsync(path, async () => {
      const dirents = await fs.readdir(path, { withFileTypes: true });
      return dirents.map((dirent) => ({
        name: dirent.name,
        path: nodePath.join(path, dirent.name),
        kind: entryKind(dirent),
      }));
    });
  }

  async stat(path: string): Promise<Result<FileStat, AppError>> {
    return attemptAsync(path, async () => {
      const info = await fs.lstat(path);
      const kind: FileStat['kind'] = info.isSymbolicLink()
        ? 'symlink'
        : info.isDirectory()
          ? 'dir'
          : 'file';
      return {
        size: info.size,
        mtimeMs: info.mtimeMs,
        mode: info.mode,
        kind,
        isSymbolicLink: info.isSymbolicLink(),
      };
    });
  }

  async readFile(path: string): Promise<Result<Uint8Array, AppError>> {
    return attemptAsync(path, async () => new Uint8Array(await fs.readFile(path)));
  }

  async writeFile(path: string, data: Uint8Array): Promise<Result<void, AppError>> {
    return attemptAsync(path, () => fs.writeFile(path, data));
  }

  async copyFile(from: string, to: string): Promise<Result<void, AppError>> {
    return attemptAsync(to, () => fs.copyFile(from, to));
  }

  async mkdir(path: string): Promise<Result<void, AppError>> {
    return attemptAsync(path, async () => {
      await fs.mkdir(path, { recursive: true });
    });
  }

  async remove(path: string): Promise<Result<void, AppError>> {
    return attemptAsync(path, () => fs.rm(path, { recursive: true, force: true }));
  }

  async exists(path: string): Promise<Result<boolean, AppError>> {
    return attemptAsync(path, async () => {
      try {
        await fs.access(path);
        return true;
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw cause;
      }
    });
  }

  async realpath(path: string): Promise<Result<string, AppError>> {
    return attemptAsync(path, async () => fs.realpath(path));
  }
}

/** Content digest used for content-based comparison and post-copy verification. */
export async function sha256File(
  fsPort: FileSystemPort,
  path: string,
): Promise<Result<string, AppError>> {
  const bytes = await fsPort.readFile(path);
  if (!bytes.ok) return bytes;
  return ok(createHash('sha256').update(bytes.value).digest('hex'));
}

export { describeCause };
