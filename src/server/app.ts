import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import * as nodePath from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatError, type AppError } from '../domain/errors.js';
import { ok, type Result } from '../domain/result.js';
import {
  compareOptionsFrom,
  defaultComparisonRules,
  defaultFilterOptions,
  defaultSyncOptions,
} from '../domain/rules.js';
import type { SyncDirection } from '../domain/types.js';
import { compareTables, listSheets, type TableOptions } from '../core/table/tableCompare.js';
import { compareImages, type ImageOptions } from '../core/image/imageCompare.js';
import { compareArchives } from '../core/archive/archiveCompare.js';
import { renderTextReport, renderTreeReport } from '../core/report.js';
import { saveSession } from '../core/sessions.js';
import { diffBinary } from '../core/diff/binaryDiff.js';
import { compareTrees } from '../core/compare/treeCompare.js';
import { executePlan } from '../core/sync/executor.js';
import { planSync } from '../core/sync/planner.js';
import { mergeThreeWay, mergeTwoWay } from '../core/merge/merge.js';
import { listSessions } from '../core/sessions.js';
import { readFileOnly } from '../ports/fileSystem.js';
import { NodeFileSystem, resolveUserPath, resolveWithinRoot } from '../ports/nodeFileSystem.js';
import { decodeTextFile } from '../core/text/encoding.js';
import { DriveCatalog, probeDriveRoot } from './drives.js';
import {
  handleDiff,
  handleFolders,
  handleHex,
  handleCopy,
  listParam,
  pathFailureMessage,
  type HandlerContext,
} from './handlers.js';

const fileSystem = new NodeFileSystem();
const DRIVES_TOKEN = '::drives';

/**
 * Drive letters come from a cache, never from the disk on a request's critical
 * path: probing an unreachable mapped drive blocks for about twenty seconds.
 */
const drives = new DriveCatalog(probeDriveRoot);

export interface ServerOptions {
  readonly port: number;
  readonly root: string;
  /** When true, absolute paths outside `root` are accepted. */
  readonly allowAnyPath?: boolean;
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

function sendError(response: ServerResponse, status: number, message: string): void {
  sendJson(response, status, { ok: false, error: message });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
  }
  if (chunks.length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

async function readText(path: string): Promise<Result<string, AppError>> {
  const content = await readFileOnly(fileSystem, path);
  return content.ok ? decodeTextFile(path, content.value) : content;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function staticDirectory(): string {
  const here = nodePath.dirname(fileURLToPath(import.meta.url));
  return nodePath.resolve(here, '..', 'web');
}

async function serveStatic(response: ServerResponse, requestPath: string): Promise<void> {
  const relative =
    requestPath === '/' || requestPath === '' ? 'index.html' : requestPath.replace(/^\/+/, '');
  const resolved = resolveWithinRoot(staticDirectory(), relative);
  if (!resolved.ok) {
    sendError(response, 403, formatError(resolved.error));
    return;
  }
  const content = await fileSystem.readFile(resolved.value);
  if (!content.ok) {
    sendError(response, 404, '未找到页面，请先运行 npm run build:web');
    return;
  }
  response.writeHead(200, {
    'content-type': MIME[nodePath.extname(resolved.value)] ?? 'application/octet-stream',
  });
  response.end(Buffer.from(content.value));
}

export async function startServer(options: ServerOptions): Promise<Server> {
  const root = nodePath.resolve(options.root);
  const allowAnyPath = options.allowAnyPath === true;
  const resolvePath = (candidate: string): Result<string, AppError> =>
    resolveUserPath(root, candidate, allowAnyPath);
  const context: HandlerContext = { root, resolvePath, fileSystem };
  // Warm the drive cache while the window is still opening, so the first
  // directory listing already carries the answer.
  void drives.list().catch(() => undefined);
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const pathname = url.pathname;

      if (pathname.startsWith('/api/')) {
        if (pathname === '/api/health') {
          sendJson(response, 200, { ok: true, root, allowAnyPath });
          return;
        }

        if (pathname === '/api/diff') {
          const reply = await handleDiff(url.searchParams, context);
          sendJson(response, reply.status, reply.body);
          return;
        }

        if (pathname === '/api/folders') {
          const reply = await handleFolders(url.searchParams, context);
          sendJson(response, reply.status, reply.body);
          return;
        }

        if (pathname === '/api/sync/plan' || pathname === '/api/sync/apply') {
          const body = await readBody(request);
          const left = resolvePath(stringValue(body.left));
          const right = resolvePath(stringValue(body.right));
          if (!left.ok) {
            sendError(response, 403, pathFailureMessage(root, left.error));
            return;
          }
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const directionParam = stringValue(body.direction, 'leftToRight');
          const direction: SyncDirection =
            directionParam === 'rightToLeft' || directionParam === 'twoWay'
              ? directionParam
              : 'leftToRight';
          const comparison = await compareTrees(
            fileSystem,
            left.value,
            right.value,
            compareOptionsFrom(body),
          );
          if (!comparison.ok) {
            sendError(response, 400, formatError(comparison.error));
            return;
          }
          const plan = planSync(comparison.value, {
            ...defaultSyncOptions,
            direction,
            mirror: body.mirror === true,
          });
          if (!plan.ok) {
            sendError(response, 400, formatError(plan.error));
            return;
          }
          if (pathname === '/api/sync/plan') {
            sendJson(response, 200, { ok: true, value: plan.value });
            return;
          }
          if (body.confirm !== true) {
            sendError(response, 400, '执行同步需要 confirm: true');
            return;
          }
          const outcomes = await executePlan(fileSystem, plan.value, { dryRun: false });
          if (!outcomes.ok) {
            sendError(response, 400, formatError(outcomes.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: outcomes.value });
          return;
        }

        if (pathname === '/api/merge') {
          const body = await readBody(request);
          const left = resolvePath(stringValue(body.left));
          const right = resolvePath(stringValue(body.right));
          if (!left.ok) {
            sendError(response, 403, pathFailureMessage(root, left.error));
            return;
          }
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const leftText = await readText(left.value);
          const rightText = await readText(right.value);
          if (!leftText.ok) {
            sendError(response, 400, formatError(leftText.error));
            return;
          }
          if (!rightText.ok) {
            sendError(response, 400, formatError(rightText.error));
            return;
          }
          if (typeof body.base === 'string' && body.base.length > 0) {
            const base = resolvePath(body.base);
            if (!base.ok) {
              sendError(response, 403, pathFailureMessage(root, base.error));
              return;
            }
            const baseText = await readText(base.value);
            if (!baseText.ok) {
              sendError(response, 400, formatError(baseText.error));
              return;
            }
            sendJson(response, 200, {
              ok: true,
              value: mergeThreeWay(baseText.value, leftText.value, rightText.value),
            });
          } else {
            sendJson(response, 200, {
              ok: true,
              value: mergeTwoWay(leftText.value, rightText.value),
            });
          }
          return;
        }

        if (pathname === '/api/binary') {
          const left = resolvePath(stringValue(url.searchParams.get('left')));
          const right = resolvePath(stringValue(url.searchParams.get('right')));
          if (!left.ok) {
            sendError(response, 403, pathFailureMessage(root, left.error));
            return;
          }
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const leftBytes = await readFileOnly(fileSystem, left.value);
          const rightBytes = await readFileOnly(fileSystem, right.value);
          if (!leftBytes.ok) {
            sendError(response, 400, formatError(leftBytes.error));
            return;
          }
          if (!rightBytes.ok) {
            sendError(response, 400, formatError(rightBytes.error));
            return;
          }
          sendJson(response, 200, {
            ok: true,
            value: diffBinary(leftBytes.value, rightBytes.value),
          });
          return;
        }

        if (pathname === '/api/sessions') {
          const directory = resolvePath(stringValue(url.searchParams.get('directory'), '.'));
          if (!directory.ok) {
            sendError(response, 403, pathFailureMessage(root, directory.error));
            return;
          }
          const sessions = await listSessions(fileSystem, directory.value);
          if (!sessions.ok) {
            sendError(response, 400, formatError(sessions.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: sessions.value });
          return;
        }

        if (pathname === '/api/browse') {
          const requested = stringValue(url.searchParams.get('path'));
          if (requested === DRIVES_TOKEN) {
            const known = await drives.list();
            sendJson(response, 200, {
              ok: true,
              value: {
                current: DRIVES_TOKEN,
                parent: null,
                entries: known.map((drive) => ({
                  name: drive,
                  path: drive,
                  kind: 'dir' as const,
                })),
                drives: known,
              },
            });
            return;
          }
          const target = requested.length > 0 ? resolvePath(requested) : ok(root);
          if (!target.ok) {
            sendError(response, 403, pathFailureMessage(root, target.error));
            return;
          }
          const stat = await fileSystem.stat(target.value);
          if (!stat.ok) {
            sendError(response, 400, formatError(stat.error));
            return;
          }
          const directory =
            stat.value.kind === 'dir' ? target.value : nodePath.dirname(target.value);
          const listed = await fileSystem.readDir(directory);
          if (!listed.ok) {
            sendError(response, 400, formatError(listed.error));
            return;
          }
          const entries = listed.value
            .map((entry) => ({ name: entry.name, path: entry.path, kind: entry.kind }))
            .sort((a, b) => {
              if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
              return a.name.localeCompare(b.name, 'zh-CN');
            });
          const parent = nodePath.dirname(directory);
          sendJson(response, 200, {
            ok: true,
            value: {
              current: directory,
              parent: parent === directory ? null : parent,
              entries,
              // Served from cache: listing a folder never waits for a drive.
              drives: drives.peek(),
            },
          });
          return;
        }

        if (pathname === '/api/table' || pathname === '/api/table/sheets') {
          const leftOrPath = resolvePath(
            stringValue(url.searchParams.get('left') ?? url.searchParams.get('path')),
          );
          if (!leftOrPath.ok) {
            sendError(response, 403, pathFailureMessage(root, leftOrPath.error));
            return;
          }
          if (pathname === '/api/table/sheets') {
            const sheets = await listSheets(leftOrPath.value);
            if (!sheets.ok) {
              sendError(response, 400, formatError(sheets.error));
              return;
            }
            sendJson(response, 200, { ok: true, value: sheets.value });
            return;
          }
          const right = resolvePath(stringValue(url.searchParams.get('right')));
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const ints = (name: string): number[] =>
            listParam(url.searchParams, name)
              .map((value) => Number(value))
              .filter((value) => Number.isInteger(value) && value >= 0);
          const options: TableOptions = {
            ...(ints('keyColumns').length > 0 ? { keyColumns: ints('keyColumns') } : {}),
            ...(ints('hiddenColumns').length > 0 ? { hiddenColumns: ints('hiddenColumns') } : {}),
            numericTolerance: Number(url.searchParams.get('numericTolerance')) || 0,
            dateToleranceMs: Number(url.searchParams.get('dateToleranceMs')) || 0,
            sort: url.searchParams.get('sort') === 'true',
            header:
              url.searchParams.get('header') === 'false'
                ? false
                : url.searchParams.get('header') === 'true'
                  ? true
                  : 'auto',
            ...(url.searchParams.get('sheet') ? { sheet: url.searchParams.get('sheet')! } : {}),
          };
          const table = await compareTables(leftOrPath.value, right.value, options);
          if (!table.ok) {
            sendError(response, 400, formatError(table.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: table.value });
          return;
        }

        if (pathname === '/api/image') {
          const left = resolvePath(stringValue(url.searchParams.get('left')));
          const right = resolvePath(stringValue(url.searchParams.get('right')));
          if (!left.ok) {
            sendError(response, 403, pathFailureMessage(root, left.error));
            return;
          }
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const rotate = Number(url.searchParams.get('rotate'));
          const flip = url.searchParams.get('flip');
          const options: ImageOptions = {
            tolerance: Number(url.searchParams.get('tolerance')) || 0,
            ...(rotate === 90 || rotate === 180 || rotate === 270 ? { rotate } : {}),
            ...(flip === 'horizontal' || flip === 'vertical' ? { flip } : {}),
          };
          const image = await compareImages(left.value, right.value, options);
          if (!image.ok) {
            sendError(response, 400, formatError(image.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: image.value });
          return;
        }

        if (pathname === '/api/archive') {
          const left = resolvePath(stringValue(url.searchParams.get('left')));
          const right = resolvePath(stringValue(url.searchParams.get('right')));
          if (!left.ok) {
            sendError(response, 403, pathFailureMessage(root, left.error));
            return;
          }
          if (!right.ok) {
            sendError(response, 403, pathFailureMessage(root, right.error));
            return;
          }
          const archive = await compareArchives(left.value, right.value);
          if (!archive.ok) {
            sendError(response, 400, formatError(archive.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: archive.value });
          return;
        }

        if (pathname === '/api/hex') {
          const reply = await handleHex(url.searchParams, context);
          sendJson(response, reply.status, reply.body);
          return;
        }

        if (pathname === '/api/files/copy' && request.method === 'POST') {
          const reply = await handleCopy(await readBody(request), context);
          sendJson(response, reply.status, reply.body);
          return;
        }

        if (pathname === '/api/report' && request.method === 'POST') {
          const body = await readBody(request);
          const title = stringValue(body.title, 'OpenCompare 对比报告');
          if (body.type === 'text') {
            sendJson(response, 200, {
              ok: true,
              value: renderTextReport(body.value as never, title),
            });
            return;
          }
          if (body.type === 'tree') {
            sendJson(response, 200, {
              ok: true,
              value: renderTreeReport(body.value as never, title),
            });
            return;
          }
          sendError(response, 400, '报告类型必须是 text 或 tree');
          return;
        }

        if (pathname === '/api/sessions/save' && request.method === 'POST') {
          const body = await readBody(request);
          const target = resolvePath(stringValue(body.path));
          if (!target.ok) {
            sendError(response, 403, pathFailureMessage(root, target.error));
            return;
          }
          const kind = stringValue(body.kind, 'files');
          const saved = await saveSession(fileSystem, target.value, {
            id: `${Date.now()}`,
            name: stringValue(body.name, '未命名会话'),
            left: stringValue(body.left),
            right: stringValue(body.right),
            ...(typeof body.base === 'string' && body.base.length > 0 ? { base: body.base } : {}),
            kind: kind === 'folders' || kind === 'merge' ? kind : 'files',
            rules: defaultComparisonRules,
            filters: defaultFilterOptions,
            createdAt: new Date().toISOString(),
          });
          if (!saved.ok) {
            sendError(response, 400, formatError(saved.error));
            return;
          }
          sendJson(response, 200, { ok: true, value: target.value });
          return;
        }

        sendError(response, 404, '未知接口');
        return;
      }

      await serveStatic(response, pathname);
    } catch (cause) {
      sendError(response, 500, cause instanceof Error ? cause.message : String(cause));
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(options.port, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : options.port;
      console.log(`OpenCompare 已启动: http://127.0.0.1:${port}`);
      console.log(`允许访问的根目录: ${root}`);
      resolve();
    });
  });
  return server;
}
