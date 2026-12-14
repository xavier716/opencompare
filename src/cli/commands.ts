import * as nodePath from 'node:path';
import { parseError, type AppError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import { classifyBytes, decodeText, decodeTextFile, inspectText } from '../core/text/encoding.js';
import { compileRules, defaultSyncOptions } from '../domain/rules.js';
import type { DiffRow, Session, SyncOptions, SyncDirection, TextProfile } from '../domain/types.js';
import {
  STATUS_LABELS,
  describeDifference,
  describeProfile,
  describeTimeShift,
  formsDiffer,
  formatSpan,
  textSummaryLine,
  treeSummaryLine,
} from '../domain/wording.js';
import { diffBinary, hexDump } from '../core/diff/binaryDiff.js';
import { compareTextViews, profiled } from '../core/diff/textCompare.js';
import { compareTrees } from '../core/compare/treeCompare.js';
import { executePlan } from '../core/sync/executor.js';
import { planSync } from '../core/sync/planner.js';
import { mergeThreeWay, mergeTwoWay, type TwoWayPreference } from '../core/merge/merge.js';
import { listSessions, loadSession, saveSession } from '../core/sessions.js';
import { NodeFileSystem } from '../ports/nodeFileSystem.js';
import {
  compareOptionsFromFlags,
  criterionFrom,
  emit,
  filtersFrom,
  rulesFrom,
  viewOptionsFromFlags,
  type CommonFlags,
  type DiffFlags,
} from './options.js';

export interface SyncFlags extends CommonFlags {
  readonly apply?: boolean;
  readonly direction?: string;
  readonly mirror?: boolean;
  readonly noOverwrite?: boolean;
}

export interface MergeFlags extends CommonFlags {
  readonly base?: string;
  readonly left: string;
  readonly right: string;
  readonly output?: string;
  readonly preference?: string;
}

export interface SessionSaveFlags extends CommonFlags {
  readonly name: string;
  readonly left: string;
  readonly right: string;
  readonly base?: string;
  readonly kind: string;
}

const fileSystem = new NodeFileSystem();

async function readText(path: string): Promise<Result<string, AppError>> {
  const bytes = await fileSystem.readFile(path);
  return bytes.ok ? decodeTextFile(path, bytes.value) : bytes;
}

async function readBytes(path: string): Promise<Result<Uint8Array, AppError>> {
  return fileSystem.readFile(path);
}

interface ProfiledText {
  readonly text: string;
  readonly profile: TextProfile;
}

async function readProfiled(path: string): Promise<Result<ProfiledText, AppError>> {
  const bytes = await fileSystem.readFile(path);
  if (!bytes.ok) return bytes;
  const kind = classifyBytes(bytes.value);
  if (kind.type === 'binary') {
    return err(
      parseError(
        `「${nodePath.basename(path)}」不是文本文件（${kind.label}），无法按文本对比。` +
          '请改用对应的查看器：十六进制、表格、图片或压缩包。',
      ),
    );
  }
  return ok({ text: decodeText(bytes.value), profile: inspectText(bytes.value) });
}

export async function diffCommand(left: string, right: string, flags: DiffFlags): Promise<void> {
  const compiled = compileRules(rulesFrom(flags));
  if (!compiled.ok) {
    emit(compiled, flags.json === true, () => undefined);
    return;
  }
  const viewOptions = viewOptionsFromFlags(flags);
  if (!viewOptions.ok) {
    emit(viewOptions, flags.json === true, () => undefined);
    return;
  }
  const leftRead = await readProfiled(left);
  if (!leftRead.ok) {
    emit(leftRead, flags.json === true, () => undefined);
    return;
  }
  const rightRead = await readProfiled(right);
  if (!rightRead.ok) {
    emit(rightRead, flags.json === true, () => undefined);
    return;
  }
  const compared = compareTextViews(
    leftRead.value.text,
    rightRead.value.text,
    compiled.value,
    viewOptions.value,
  );
  if (!compared.ok) {
    emit(compared, flags.json === true, () => undefined);
    return;
  }
  const value = profiled(compared.value, leftRead.value.profile, rightRead.value.profile);
  emit(ok(value), flags.json === true, (diff) => {
    const notes: string[] = [];
    if (diff.mode === 'structured') {
      const order = flags.structureMode === 'ordered' ? '保留键顺序' : '忽略键顺序';
      const arrays = flags.arrayKey ? `，数组按 "${flags.arrayKey}" 对齐` : '';
      notes.push(`按 JSON 结构比较（${order}${arrays}）`);
    }
    if (diff.profile && formsDiffer(diff.profile.left, diff.profile.right)) {
      notes.push(
        `两侧格式不同：左侧 ${describeProfile(diff.profile.left)}；右侧 ${describeProfile(diff.profile.right)}`,
      );
    }
    if (diff.approximate) {
      notes.push('文件改动量很大：部分区域按唯一行对齐，未逐行求最短编辑脚本');
    }
    for (const note of notes) console.log(`# ${note}`);

    for (const row of diff.rows) {
      console.log(
        `${markerOf(row)} ${lineCell(row.leftLine, row.leftText)} | ${lineCell(row.rightLine, row.rightText)}${moveNote(row)}`,
      );
    }
    console.log(`\n${textSummaryLine(diff.stats)}`);
  });
  if (compared.ok) {
    const { inserted, deleted, replaced, moved } = compared.value.diff.stats;
    if (inserted + deleted + replaced + moved > 0) process.exitCode = 1;
  }
}

function markerOf(row: DiffRow): string {
  if (row.moved !== undefined) return row.kind === 'delete' ? '>' : '<';
  if (row.kind === 'equal') return ' ';
  if (row.kind === 'insert') return '+';
  if (row.kind === 'delete') return '-';
  return '~';
}

function lineCell(line: number | null, text: string | null): string {
  return `${line ?? ''} ${text ?? ''}`.trimEnd();
}

function moveNote(row: DiffRow): string {
  if (row.moved === undefined) return '';
  return row.kind === 'delete' ? `  → 右侧第 ${row.moved} 行` : `  ← 左侧第 ${row.moved} 行`;
}

export async function foldersCommand(
  left: string,
  right: string,
  flags: CommonFlags,
): Promise<void> {
  const criterion = criterionFrom(flags);
  if (flags.criterion && !criterion) {
    process.exitCode = 2;
    console.error(`未知的比较方式: ${flags.criterion}`);
    return;
  }
  const options = compareOptionsFromFlags(flags);
  const result = await compareTrees(fileSystem, left, right, options);
  emit(result, flags.json === true, (value) => {
    console.log(`${left}  ↔  ${right}`);
    const print = (nodes: typeof value.entries, depth: number): void => {
      for (const node of nodes) {
        let note = '';
        if (node.counterpart !== undefined) {
          const side = node.status === 'leftOnly' ? '右侧' : '左侧';
          note = `↔ ${side} ${node.counterpart}（重命名或移动）`;
        } else if (node.difference) {
          note = describeDifference(node);
        } else if (node.differences !== undefined) {
          note = `${node.differences} 处不同`;
        }
        console.log(
          `${'  '.repeat(depth)}${STATUS_LABELS[node.status].padEnd(5)} ${node.path}${note ? `  ${note}` : ''}`,
        );
        if (node.children) print(node.children, depth + 1);
      }
    };
    print(value.entries, 0);
    const notes: string[] = [];
    if (value.timeShiftMs !== undefined) notes.push(describeTimeShift(value.timeShiftMs));
    if (value.renamed !== undefined) notes.push(`识别出 ${value.renamed} 个重命名或移动的文件`);
    if (options.timeToleranceMs) notes.push(`修改时间容差 ${formatSpan(options.timeToleranceMs)}`);
    for (const note of notes) console.log(`\n# ${note}`);
    console.log(`\n${treeSummaryLine(value.summary)}`);
  });
  if (result.ok) {
    const { leftOnly, rightOnly, modified, typeChanged } = result.value.summary;
    if (leftOnly + rightOnly + modified + typeChanged > 0) process.exitCode = 1;
  }
}

export async function syncCommand(left: string, right: string, flags: SyncFlags): Promise<void> {
  const direction: SyncDirection =
    flags.direction === 'rightToLeft' || flags.direction === 'twoWay'
      ? flags.direction
      : 'leftToRight';
  const options: SyncOptions = {
    ...defaultSyncOptions,
    direction,
    mirror: flags.mirror === true,
    overwriteModified: flags.noOverwrite !== true,
  };
  const criterion = criterionFrom(flags);
  if (flags.criterion && !criterion) {
    process.exitCode = 2;
    console.error(`未知的比较方式: ${flags.criterion}`);
    return;
  }
  const comparison = await compareTrees(fileSystem, left, right, compareOptionsFromFlags(flags));
  if (!comparison.ok) {
    emit(comparison, flags.json === true, () => undefined);
    return;
  }
  const plan = planSync(comparison.value, options);
  if (!plan.ok) {
    emit(plan, flags.json === true, () => undefined);
    return;
  }
  const outcomes = await executePlan(fileSystem, plan.value, { dryRun: flags.apply !== true });
  emit(outcomes, flags.json === true, (value) => {
    console.log(flags.apply === true ? '执行同步：' : '预览同步计划（加 --apply 才会写入）：');
    for (const item of value) {
      console.log(
        `${item.ok ? '✓' : '✗'} ${item.action.kind.padEnd(8)} ${item.action.relativePath} — ${item.message}`,
      );
    }
  });
  if (outcomes.ok && outcomes.value.some((item) => !item.ok)) process.exitCode = 1;
}

export async function mergeCommand(options: MergeFlags): Promise<void> {
  const leftText = await readText(options.left);
  if (!leftText.ok) {
    emit(leftText, options.json === true, () => undefined);
    return;
  }
  const rightText = await readText(options.right);
  if (!rightText.ok) {
    emit(rightText, options.json === true, () => undefined);
    return;
  }
  let result: Result<ReturnType<typeof mergeThreeWay>, AppError>;
  if (options.base) {
    const baseText = await readText(options.base);
    if (!baseText.ok) {
      emit(baseText, options.json === true, () => undefined);
      return;
    }
    result = ok(mergeThreeWay(baseText.value, leftText.value, rightText.value));
  } else {
    const preference: TwoWayPreference =
      options.preference === 'left' || options.preference === 'right'
        ? options.preference
        : 'manual';
    result = ok(mergeTwoWay(leftText.value, rightText.value, preference));
  }
  if (!result.ok) {
    emit(result, options.json === true, () => undefined);
    return;
  }
  const merged = result.value;
  if (options.output) {
    const written = await fileSystem.writeFile(
      options.output,
      new TextEncoder().encode(merged.output.join('\n') + (merged.output.length > 0 ? '\n' : '')),
    );
    if (!written.ok) {
      emit(written, options.json === true, () => undefined);
      return;
    }
  }
  emit(
    ok({
      conflicts: merged.conflicts,
      lines: merged.output.length,
      chunks: merged.chunks.length,
      ...(options.output ? { output: options.output } : {}),
    }),
    options.json === true,
    () => {
      for (const line of merged.output) console.log(line);
    },
  );
  if (merged.conflicts > 0) process.exitCode = 1;
}

export async function hexCommand(left: string, right: string, flags: CommonFlags): Promise<void> {
  const leftBytes = await readBytes(left);
  if (!leftBytes.ok) {
    emit(leftBytes, flags.json === true, () => undefined);
    return;
  }
  const rightBytes = await readBytes(right);
  if (!rightBytes.ok) {
    emit(rightBytes, flags.json === true, () => undefined);
    return;
  }
  const result = ok(diffBinary(leftBytes.value, rightBytes.value));
  emit(result, flags.json === true, (value) => {
    console.log(`${left} (${value.leftSize} bytes)  ↔  ${right} (${value.rightSize} bytes)`);
    for (const region of value.regions.filter((item) => item.status === 'modified').slice(0, 20)) {
      console.log(
        `\n@ 0x${region.leftOffset.toString(16)} / 0x${region.rightOffset.toString(16)} (${region.length} bytes)`,
      );
      for (const line of hexDump(leftBytes.value, region.leftOffset, Math.min(region.length, 64))) {
        console.log(`- ${line}`);
      }
      for (const line of hexDump(
        rightBytes.value,
        region.rightOffset,
        Math.min(region.length, 64),
      )) {
        console.log(`+ ${line}`);
      }
    }
  });
  if (result.ok && result.value.regions.some((region) => region.status === 'modified')) {
    process.exitCode = 1;
  }
}

export async function sessionSaveCommand(path: string, options: SessionSaveFlags): Promise<void> {
  const session: Session = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: options.name,
    left: options.left,
    right: options.right,
    kind: options.kind === 'folders' || options.kind === 'merge' ? options.kind : 'files',
    rules: rulesFrom({}),
    filters: filtersFrom({}),
    createdAt: new Date().toISOString(),
    ...(options.base ? { base: options.base } : {}),
  };
  const result = await saveSession(fileSystem, path, session);
  emit(result, options.json === true, () => console.log(`已保存会话 ${path}`));
}

export async function sessionListCommand(directory: string, json: boolean): Promise<void> {
  const result = await listSessions(fileSystem, directory);
  emit(result, json, (sessions) => {
    for (const session of sessions)
      console.log(`${session.name}\t${session.kind}\t${session.left} ↔ ${session.right}`);
  });
}

export async function sessionShowCommand(path: string, json: boolean): Promise<void> {
  const result = await loadSession(fileSystem, path);
  emit(result, json, (session) => console.log(JSON.stringify(session, null, 2)));
}
