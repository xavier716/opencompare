import { ioError, validationError, type AppError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';

export type EntryKind = 'file' | 'dir' | 'symlink';

export interface DirEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: EntryKind;
}

export interface FileStat {
  readonly size: number;
  readonly mtimeMs: number;
  readonly mode: number;
  readonly kind: EntryKind;
  readonly isSymbolicLink: boolean;
}

/**
 * The only I/O boundary of the domain. Swap this port to compare archives,
 * remote locations, or in-memory fixtures without touching comparison logic.
 */
export interface FileSystemPort {
  readDir(path: string): Promise<Result<readonly DirEntry[], AppError>>;
  stat(path: string): Promise<Result<FileStat, AppError>>;
  readFile(path: string): Promise<Result<Uint8Array, AppError>>;
  writeFile(path: string, data: Uint8Array): Promise<Result<void, AppError>>;
  copyFile(from: string, to: string): Promise<Result<void, AppError>>;
  mkdir(path: string): Promise<Result<void, AppError>>;
  remove(path: string): Promise<Result<void, AppError>>;
  exists(path: string): Promise<Result<boolean, AppError>>;
  realpath(path: string): Promise<Result<string, AppError>>;
}

export function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export async function attemptAsync<T>(
  path: string,
  action: () => Promise<T>,
): Promise<Result<T, AppError>> {
  try {
    return ok(await action());
  } catch (cause) {
    return err(ioError(path, describeCause(cause)));
  }
}

/** Read a path only when it is a file, with a clear error for directories. */
export async function readFileOnly(
  port: FileSystemPort,
  path: string,
): Promise<Result<Uint8Array, AppError>> {
  const stat = await port.stat(path);
  if (!stat.ok) return stat;
  if (stat.value.kind === 'dir') {
    return err(validationError('path', `路径是目录，请改用文件夹对比: ${path}`));
  }
  return port.readFile(path);
}
