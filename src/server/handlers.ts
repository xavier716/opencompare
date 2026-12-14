import { createHash } from 'node:crypto';
import * as nodePath from 'node:path';
import {
  formatError,
  limitExceeded,
  parseError,
  validationError,
  type AppError,
} from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import { compileRules, compareOptionsFrom } from '../domain/rules.js';
import type { ComparisonRules, TextProfile, WhitespaceMode } from '../domain/types.js';
import { compareTrees } from '../core/compare/treeCompare.js';
import { compareTextViews, profiled } from '../core/diff/textCompare.js';
import {
  firstDifference,
  HEX_ROW_BYTES,
  hexWindow,
  nextDifference,
  previousDifference,
  rowCountOf,
} from '../core/diff/hexView.js';
import { classifyBytes, decodeText, inspectText } from '../core/text/encoding.js';
import type { FileSystemPort } from '../ports/fileSystem.js';

/**
 * Request handlers of the local API. Each one receives what the route parsed,
 * returns a status and a body, and never writes to the response itself, so
 * it can be reasoned about (and tested) without an HTTP server.
 */

export interface HandlerContext {
  readonly root: string;
  readonly resolvePath: (candidate: string) => Result<string, AppError>;
  readonly fileSystem: FileSystemPort;
}

export interface Reply {
  readonly status: number;
  readonly body: unknown;
}

const accepted = (value: unknown): Reply => ({ status: 200, body: { ok: true, value } });
const rejected = (status: number, error: string): Reply => ({ status, body: { ok: false, error } });

/** Files above this size are not held in memory for the hex view. */
const HEX_LIMIT = 512 * 1024 * 1024;
/** Rows of the hex view fetched at a time: 512 by default, 4,096 at most. */
const HEX_WINDOW_DEFAULT = 512;
const HEX_WINDOW_MAX = 4_096;
/** Copies up to this size are verified by digest; larger ones by size alone. */
const VERIFY_LIMIT = 256 * 1024 * 1024;

export function pathFailureMessage(root: string, error: AppError): string {
  const path = error.kind === 'InvalidPath' ? error.path : '(未知)';
  return `路径超出允许的根目录: ${path || '(空)'}；允许的根目录: ${root}`;
}

export function rulesFromParams(params: URLSearchParams): ComparisonRules {
  const whitespace = params.get('whitespace');
  const mode: WhitespaceMode =
    whitespace === 'trim' || whitespace === 'collapse' || whitespace === 'all'
      ? whitespace
      : 'none';
  return {
    ignoreCase: params.get('ignoreCase') === 'true',
    whitespace: mode,
    ignoreBlankLines: params.get('ignoreBlankLines') === 'true',
    ignoreLines: listParam(params, 'ignoreLines'),
    ignoreComments: listParam(params, 'ignoreComments'),
    ignoredRanges: [],
  };
}

export function listParam(params: URLSearchParams, name: string): string[] {
  return (params.get(name) ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

interface ResolvedPair {
  readonly left: string;
  readonly right: string;
}

function resolvePair(
  params: URLSearchParams,
  context: HandlerContext,
): Result<ResolvedPair, Reply> {
  const names: readonly [string, string][] = [
    ['left', params.get('left') ?? params.get('path') ?? ''],
    ['right', params.get('right') ?? ''],
  ];
  const resolved: string[] = [];
  for (const [name, candidate] of names) {
    const path = context.resolvePath(candidate);
    if (!path.ok) {
      return err(
        rejected(
          403,
          `无法解析${name === 'left' ? '左侧' : '右侧'}路径：${pathFailureMessage(context.root, path.error)}`,
        ),
      );
    }
    resolved.push(path.value);
  }
  return ok({ left: resolved[0] ?? '', right: resolved[1] ?? '' });
}

interface ProfiledText {
  readonly text: string;
  readonly profile: TextProfile;
}

async function readProfiled(
  path: string,
  context: HandlerContext,
): Promise<Result<ProfiledText, AppError>> {
  const stat = await context.fileSystem.stat(path);
  if (!stat.ok) return stat;
  if (stat.value.kind === 'dir') {
    return err(validationError('path', `路径是文件夹，请改用文件夹对比: ${path}`));
  }
  const content = await context.fileSystem.readFile(path);
  if (!content.ok) return content;
  const kind = classifyBytes(content.value);
  if (kind.type === 'binary') {
    return err(
      parseError(
        `「${nodePath.basename(path)}」不是文本文件（${kind.label}），无法按文本对比。` +
          '请改用对应的查看器：表格、图片、压缩包或十六进制。',
      ),
    );
  }
  return ok({ text: decodeText(content.value), profile: inspectText(content.value) });
}

/** Compare two text files line by line, or two JSON documents by their structure. */
export async function handleDiff(params: URLSearchParams, context: HandlerContext): Promise<Reply> {
  const paths = resolvePair(params, context);
  if (!paths.ok) return paths.error;
  const compiled = compileRules(rulesFromParams(params));
  if (!compiled.ok) return rejected(400, formatError(compiled.error));

  const [leftRead, rightRead] = await Promise.all([
    readProfiled(paths.value.left, context),
    readProfiled(paths.value.right, context),
  ]);
  if (!leftRead.ok) return rejected(400, formatError(leftRead.error));
  if (!rightRead.ok) return rejected(400, formatError(rightRead.error));
  const left = leftRead.value;
  const right = rightRead.value;

  const view = params.get('view');
  const structureMode = params.get('structureMode');
  const arrayKey = params.get('arrayKey') ?? undefined;
  const compared = compareTextViews(left.text, right.text, compiled.value, {
    ...(view === 'text' || view === 'structured' ? { view } : {}),
    algorithm: params.get('algorithm') === 'myers' ? 'myers' : 'patience',
    detectMoves: params.get('detectMoves') !== 'false',
    structureMode: structureMode === 'ordered' ? 'ordered' : 'semantic',
    ...(arrayKey && arrayKey.length > 0 ? { arrayKey } : {}),
  });
  if (!compared.ok) return rejected(400, formatError(compared.error));
  return accepted(profiled(compared.value, left.profile, right.profile));
}

/** Compare two folder trees. */
export async function handleFolders(
  params: URLSearchParams,
  context: HandlerContext,
): Promise<Reply> {
  const paths = resolvePair(params, context);
  if (!paths.ok) return paths.error;
  const comparison = await compareTrees(
    context.fileSystem,
    paths.value.left,
    paths.value.right,
    compareOptionsFrom(Object.fromEntries(params)),
  );
  if (!comparison.ok) return rejected(400, formatError(comparison.error));
  return accepted(comparison.value);
}

/** A window of two files as hex, with enough to navigate between differences. */
export async function handleHex(params: URLSearchParams, context: HandlerContext): Promise<Reply> {
  const paths = resolvePair(params, context);
  if (!paths.ok) return paths.error;
  const [leftRead, rightRead] = await Promise.all([
    hexBytes(paths.value.left, context),
    hexBytes(paths.value.right, context),
  ]);
  if (!leftRead.ok) return rejected(400, formatError(leftRead.error));
  if (!rightRead.ok) return rejected(400, formatError(rightRead.error));
  const left = leftRead.value;
  const right = rightRead.value;

  const totalRows = rowCountOf(left.length, right.length);
  const first = firstDifference(left, right);
  const wantedRows = Number(params.get('length'));
  const rows =
    Number.isFinite(wantedRows) && wantedRows >= 1
      ? Math.min(Math.floor(wantedRows), HEX_WINDOW_MAX)
      : HEX_WINDOW_DEFAULT;
  const windowBytes = rows * HEX_ROW_BYTES;
  const from = Math.max(0, Number(params.get('from')) || 0);
  const navigation = params.get('nav');
  let offset = Math.max(
    0,
    Math.floor((Number(params.get('offset')) || 0) / HEX_ROW_BYTES) * HEX_ROW_BYTES,
  );
  // A difference is shown a few rows below the top of the window, so the
  // bytes before it stay in sight. When there is no further difference the
  // window stays where it is rather than jumping back to the start, and the
  // answer says so with a target of -1, so the reader's cursor stays put.
  const lead = HEX_ROW_BYTES * 4;
  // Row of the difference a navigation landed on; -1 when there is none in
  // that direction; undefined for a plain window.
  let target: number | undefined;
  if (navigation === 'first') {
    target = -1;
    if (first >= 0) {
      target = Math.floor(first / HEX_ROW_BYTES) * HEX_ROW_BYTES;
      offset = first - lead;
    }
  } else if (navigation === 'next') {
    const found = nextDifference(left, right, from);
    target = -1;
    if (found >= 0) {
      target = found;
      offset = found - lead;
    }
  } else if (navigation === 'previous') {
    const found = previousDifference(left, right, from);
    target = -1;
    if (found >= 0) {
      target = found;
      offset = found - lead;
    }
  }
  // The last window never reaches past the end, so scrolling to the bottom
  // shows the tail of both files rather than an empty page.
  offset = Math.max(0, Math.min(offset, totalRows * HEX_ROW_BYTES - windowBytes));
  const window = hexWindow(left, right, offset, windowBytes);
  const shown = window.length > 0 ? (window[0]?.offset ?? offset) : offset;
  return accepted({
    leftPath: paths.value.left,
    leftSize: left.length,
    rightPath: paths.value.right,
    rightSize: right.length,
    totalRows,
    rowBytes: HEX_ROW_BYTES,
    offset: shown,
    /** Rows in `rows`; the window covers `offset` to `offset + length * rowBytes`. */
    length: rows,
    rows: window,
    firstDifference: first,
    /**
     * Row offset of the difference a navigation landed on, -1 when there is
     * none further in that direction, absent for a plain window.
     */
    ...(target !== undefined ? { target } : {}),
    nextDifference: nextDifference(left, right, shown + windowBytes),
    previousDifference: previousDifference(left, right, shown),
  });
}

/** Copy one file to the other side, on the reader's explicit request. */
export async function handleCopy(
  body: Record<string, unknown>,
  context: HandlerContext,
): Promise<Reply> {
  const source = context.resolvePath(stringValue(body.source));
  const destination = context.resolvePath(stringValue(body.destination));
  if (!source.ok) return rejected(403, pathFailureMessage(context.root, source.error));
  if (!destination.ok) return rejected(403, pathFailureMessage(context.root, destination.error));
  if (source.value === destination.value) return rejected(400, '源与目标是同一个文件');
  if (body.confirm !== true) return rejected(400, '复制文件需要 confirm: true');
  const info = await context.fileSystem.stat(source.value);
  if (!info.ok) return rejected(400, formatError(info.error));
  if (info.value.kind !== 'file' || info.value.isSymbolicLink) {
    return rejected(400, '只能复制普通文件；文件夹请使用同步功能。');
  }
  const existing = await context.fileSystem.stat(destination.value);
  if (existing.ok && (existing.value.kind !== 'file' || existing.value.isSymbolicLink)) {
    return rejected(400, '目标位置已存在，且不是普通文件；为避免数据丢失，未覆盖。');
  }
  if (existing.ok && body.overwrite !== true) {
    return rejected(409, '目标位置已有同名文件；如需覆盖，请明确选择“覆盖”。');
  }
  const made = await context.fileSystem.mkdir(nodePath.dirname(destination.value));
  if (!made.ok) return rejected(400, formatError(made.error));
  const copied = await context.fileSystem.copyFile(source.value, destination.value);
  if (!copied.ok) return rejected(400, formatError(copied.error));

  const after = await context.fileSystem.stat(destination.value);
  if (!after.ok || after.value.size !== info.value.size) {
    return rejected(
      500,
      `文件已复制到 ${destination.value}，但复制后的大小与源文件不一致，请人工检查。`,
    );
  }
  let verified: 'sha256' | 'size' = 'size';
  if (info.value.size <= VERIFY_LIMIT) {
    const [sourceDigest, destinationDigest] = await Promise.all([
      digestOf(context.fileSystem, source.value),
      digestOf(context.fileSystem, destination.value),
    ]);
    if (
      !sourceDigest.ok ||
      !destinationDigest.ok ||
      sourceDigest.value !== destinationDigest.value
    ) {
      return rejected(
        500,
        `文件已复制到 ${destination.value}，但复制后的校验未能通过，请人工检查。`,
      );
    }
    verified = 'sha256';
  }
  return accepted({
    source: source.value,
    destination: destination.value,
    size: info.value.size,
    verified,
  });
}

async function digestOf(
  fileSystem: FileSystemPort,
  path: string,
): Promise<Result<string, AppError>> {
  const bytes = await fileSystem.readFile(path);
  if (!bytes.ok) return bytes;
  return ok(createHash('sha256').update(bytes.value).digest('hex'));
}

interface CachedBytes {
  readonly bytes: Uint8Array;
  readonly size: number;
  readonly mtimeMs: number;
  /** When the bytes were read; an entry never serves for long. */
  readonly readAt: number;
}

/**
 * The two files of an open hex view are read once and reused while the
 * reader scrolls or steps through differences, which is a burst of requests
 * within a second or two.
 *
 * Size and modification time alone cannot prove the bytes are current: a file
 * rewritten with the same length inside the timestamp granularity of its
 * disk (two seconds on FAT volumes, a second on some network shares) would
 * be served stale, and a comparison tool must never call stale bytes "the
 * same". So every entry also expires after `HEX_CACHE_TTL_MS`, whatever the
 * file says about itself. The cache belongs to one file system instance, so
 * nothing is ever shared between two roots or two tests.
 */
const hexCaches = new WeakMap<FileSystemPort, Map<string, CachedBytes>>();
const HEX_CACHE_ENTRIES = 4;
const HEX_CACHE_TTL_MS = 5_000;

async function hexBytes(
  path: string,
  context: HandlerContext,
): Promise<Result<Uint8Array, AppError>> {
  const stat = await context.fileSystem.stat(path);
  if (!stat.ok) return stat;
  if (stat.value.kind !== 'file') {
    return err(validationError('path', `路径是文件夹，无法按十六进制查看: ${path}`));
  }
  let cache = hexCaches.get(context.fileSystem);
  if (!cache) {
    cache = new Map();
    hexCaches.set(context.fileSystem, cache);
  }
  const cached = cache.get(path);
  const fresh =
    cached !== undefined &&
    cached.size === stat.value.size &&
    cached.mtimeMs === stat.value.mtimeMs &&
    Date.now() - cached.readAt < HEX_CACHE_TTL_MS;
  if (cached && fresh) {
    // Most recently used is evicted last.
    cache.delete(path);
    cache.set(path, cached);
    return ok(cached.bytes);
  }
  if (stat.value.size > HEX_LIMIT) {
    return err(
      limitExceeded(
        '512MB',
        stat.value.size,
        `文件超过 512 MB，无法整体读入以按十六进制查看: ${path}`,
      ),
    );
  }
  const content = await context.fileSystem.readFile(path);
  if (!content.ok) return content;
  cache.set(path, {
    bytes: content.value,
    size: stat.value.size,
    mtimeMs: stat.value.mtimeMs,
    readAt: Date.now(),
  });
  while (cache.size > HEX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  return ok(content.value);
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}
