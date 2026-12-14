import { z } from 'zod';
import { readFile, writeFile } from 'node:fs/promises';
import * as nodePath from 'node:path';
import { err, ok, type Result } from '../../domain/result.js';
import { formatError, parseError, validationError, type AppError } from '../../domain/errors.js';
import {
  compileRules,
  defaultCompareOptions,
  defaultComparisonRules,
  defaultSyncOptions,
} from '../../domain/rules.js';
import type {
  ComparisonRules,
  DiffStats,
  TableComparison,
  TreeSummary,
} from '../../domain/types.js';
import { tableSummaryLine, textSummaryLine, treeSummaryLine } from '../../domain/wording.js';
import { diffText } from '../diff/textDiff.js';
import { diffBinary } from '../diff/binaryDiff.js';
import { compareTrees } from '../compare/treeCompare.js';
import { planSync } from '../sync/planner.js';
import { executePlan } from '../sync/executor.js';
import { compareTables } from '../table/tableCompare.js';
import { compareImages } from '../image/imageCompare.js';
import { compareArchives } from '../archive/archiveCompare.js';
import { renderTextReport, renderTreeReport } from '../report.js';
import { NodeFileSystem } from '../../ports/nodeFileSystem.js';
import { readFileOnly } from '../../ports/fileSystem.js';
import { decodeTextFile } from '../text/encoding.js';

const stepSchema = z.object({
  op: z.enum([
    'text',
    'folders',
    'table',
    'image',
    'archive',
    'binary',
    'sync-plan',
    'sync-apply',
    'report',
  ]),
  left: z.string().optional(),
  right: z.string().optional(),
  name: z.string().optional(),
  direction: z.enum(['leftToRight', 'rightToLeft', 'twoWay']).optional(),
  mirror: z.boolean().optional(),
  confirm: z.boolean().optional(),
  path: z.string().optional(),
  rules: z
    .object({
      ignoreCase: z.boolean().optional(),
      whitespace: z.enum(['none', 'trim', 'collapse', 'all']).optional(),
      ignoreBlankLines: z.boolean().optional(),
      ignoreLines: z.array(z.string()).optional(),
      ignoreComments: z.array(z.string()).optional(),
    })
    .optional(),
});

export const scriptSchema = z.object({
  version: z.literal(1),
  steps: z.array(stepSchema).min(1),
});

export type Script = z.infer<typeof scriptSchema>;

export interface ScriptLog {
  readonly index: number;
  readonly op: string;
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface ScriptReport {
  readonly logs: readonly ScriptLog[];
  readonly html: string;
  readonly failed: number;
}

const fileSystem = new NodeFileSystem();

export function parseScript(text: string): Result<Script, AppError> {
  try {
    const parsed = scriptSchema.safeParse(JSON.parse(text) as unknown);
    return parsed.success
      ? ok(parsed.data)
      : err(parseError(parsed.error.issues.map((issue) => issue.message).join('; ')));
  } catch (cause) {
    return err(parseError(cause instanceof Error ? cause.message : String(cause)));
  }
}

async function readText(path: string): Promise<Result<string, AppError>> {
  const content = await readFileOnly(fileSystem, path);
  return content.ok ? decodeTextFile(path, content.value) : content;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function rulesOf(
  step: Script['steps'][number],
): Result<ReturnType<typeof compileRules> extends Result<infer T, unknown> ? T : never, AppError> {
  const rules: ComparisonRules = {
    ...defaultComparisonRules,
    ...(step.rules?.ignoreCase !== undefined ? { ignoreCase: step.rules.ignoreCase } : {}),
    ...(step.rules?.whitespace !== undefined ? { whitespace: step.rules.whitespace } : {}),
    ...(step.rules?.ignoreBlankLines !== undefined
      ? { ignoreBlankLines: step.rules.ignoreBlankLines }
      : {}),
    ...(step.rules?.ignoreLines !== undefined ? { ignoreLines: step.rules.ignoreLines } : {}),
    ...(step.rules?.ignoreComments !== undefined
      ? { ignoreComments: step.rules.ignoreComments }
      : {}),
  };
  return compileRules(rules);
}

export async function runScript(
  script: Script,
  options: { readonly cwd: string; readonly dryRun: boolean; readonly reportPath?: string } = {
    cwd: process.cwd(),
    dryRun: false,
  },
): Promise<Result<ScriptReport, AppError>> {
  const logs: ScriptLog[] = [];
  const resolve = (value: string | undefined): string =>
    value ? nodePath.resolve(options.cwd, value) : '';
  let lastTextHtml = '';
  let lastTreeHtml = '';

  for (const [index, step] of script.steps.entries()) {
    const name = step.name ?? `${step.op} #${index + 1}`;
    const push = (result: Result<unknown, AppError>, detail: (value: never) => string): void => {
      logs.push({
        index: index + 1,
        op: step.op,
        name,
        ok: result.ok,
        detail: result.ok ? detail(result.value as never) : formatError(result.error),
      });
    };
    try {
      switch (step.op) {
        case 'text': {
          const left = await readText(resolve(step.left));
          if (!left.ok) {
            push(left, () => '');
            break;
          }
          const right = await readText(resolve(step.right));
          if (!right.ok) {
            push(right, () => '');
            break;
          }
          const rules = rulesOf(step);
          if (!rules.ok) {
            push(rules, () => '');
            break;
          }
          const diff = diffText(left.value, right.value, rules.value);
          if (diff.ok) lastTextHtml = renderTextReport(diff.value, name);
          push(diff, (value: never) => {
            return textSummaryLine((value as unknown as { stats: DiffStats }).stats);
          });
          break;
        }
        case 'folders': {
          const result = await compareTrees(
            fileSystem,
            resolve(step.left),
            resolve(step.right),
            defaultCompareOptions,
          );
          if (result.ok) lastTreeHtml = renderTreeReport(result.value, name);
          push(result, (value: never) => {
            return treeSummaryLine((value as unknown as { summary: TreeSummary }).summary);
          });
          break;
        }
        case 'table': {
          const result = await compareTables(resolve(step.left), resolve(step.right));
          push(result, (value: never) => {
            return tableSummaryLine(
              (value as unknown as { summary: TableComparison['summary'] }).summary,
            );
          });
          break;
        }
        case 'image': {
          const result = await compareImages(resolve(step.left), resolve(step.right));
          push(result, (value: never) => {
            const image = value as unknown as { changedPixels: number; totalPixels: number };
            return `差异像素 ${image.changedPixels}/${image.totalPixels}`;
          });
          break;
        }
        case 'archive': {
          const result = await compareArchives(resolve(step.left), resolve(step.right));
          push(result, (value: never) => {
            return tableSummaryLine(
              (value as unknown as { summary: TableComparison['summary'] }).summary,
            );
          });
          break;
        }
        case 'binary': {
          const left = await readFileOnly(fileSystem, resolve(step.left));
          if (!left.ok) {
            push(left, () => '');
            break;
          }
          const right = await readFileOnly(fileSystem, resolve(step.right));
          if (!right.ok) {
            push(right, () => '');
            break;
          }
          push(ok(diffBinary(left.value, right.value)), (value: never) => {
            const diff = value as unknown as { regions: readonly unknown[] };
            return `差异区段 ${diff.regions.length}`;
          });
          break;
        }
        case 'sync-plan':
        case 'sync-apply': {
          const comparison = await compareTrees(
            fileSystem,
            resolve(step.left),
            resolve(step.right),
            defaultCompareOptions,
          );
          if (!comparison.ok) {
            push(comparison, () => '');
            break;
          }
          const plan = planSync(comparison.value, {
            ...defaultSyncOptions,
            ...(step.direction ? { direction: step.direction } : {}),
            ...(step.mirror !== undefined ? { mirror: step.mirror } : {}),
          });
          if (!plan.ok) {
            push(plan, () => '');
            break;
          }
          if (step.op === 'sync-plan' || options.dryRun) {
            push(ok(plan.value), (value: never) => {
              const actions = (value as unknown as { actions: readonly unknown[] }).actions;
              return `${actions.length} 项计划${options.dryRun ? '（dry-run，未执行）' : ''}`;
            });
            break;
          }
          if (step.confirm !== true) {
            push(err(validationError('confirm', 'sync-apply 需要 confirm: true')), () => '');
            break;
          }
          const outcomes = await executePlan(fileSystem, plan.value, { dryRun: false });
          push(
            outcomes,
            (value: never) => `${(value as unknown as readonly unknown[]).length} 项已执行`,
          );
          break;
        }
        case 'report': {
          const html = lastTextHtml || lastTreeHtml || '<p>没有可生成的对比报告</p>';
          const target = nodePath.resolve(
            options.cwd,
            step.path ?? options.reportPath ?? 'opencompare-report.html',
          );
          if (!options.dryRun) await writeFile(target, html, 'utf8');
          push(ok(target), () => `${target}${options.dryRun ? '（dry-run，未写入）' : ''}`);
          break;
        }
      }
    } catch (cause) {
      logs.push({
        index: index + 1,
        op: step.op,
        name,
        ok: false,
        detail: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }

  const rows = logs
    .map(
      (log) =>
        `<tr><td>${log.index}</td><td>${escapeHtml(log.op)}</td><td>${escapeHtml(log.name)}</td><td>${log.ok ? '成功' : '失败'}</td><td>${escapeHtml(log.detail)}</td></tr>`,
    )
    .join('');
  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>OpenCompare 脚本报告</title><style>body{font-family:system-ui,sans-serif;margin:32px;color:#16202e}table{border-collapse:collapse;width:100%}th,td{border:1px solid #e1e7ef;padding:8px;text-align:left;font-size:13px}th{background:#f7f9fc}h1{font-size:22px}</style></head><body><h1>OpenCompare 脚本报告</h1><p>共 ${logs.length} 步，失败 ${logs.filter((log) => !log.ok).length} 步。</p><table><thead><tr><th>#</th><th>操作</th><th>名称</th><th>状态</th><th>详情</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
  return ok({ logs, html, failed: logs.filter((log) => !log.ok).length });
}

export async function loadScript(path: string): Promise<Result<Script, AppError>> {
  try {
    return parseScript(await readFile(path, 'utf8'));
  } catch (cause) {
    return err(parseError(cause instanceof Error ? cause.message : String(cause)));
  }
}
