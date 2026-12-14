#!/usr/bin/env node
import { Command } from 'commander';
import { tableSummaryLine, treeSummaryLine } from '../domain/wording.js';
import { APP_VERSION } from '../domain/version.js';
import { decodeText } from '../core/text/encoding.js';
import {
  diffCommand,
  foldersCommand,
  hexCommand,
  mergeCommand,
  sessionListCommand,
  sessionSaveCommand,
  sessionShowCommand,
  syncCommand,
  type SessionSaveFlags,
} from './commands.js';

const collect = (value: string, previous: string[]): string[] => [...previous, value];

function addComparisonOptions(command: Command): Command {
  return command
    .option('--json', '以 JSON 输出结果')
    .option('--ignore-case', '忽略大小写')
    .option('--ignore-blank-lines', '忽略空行')
    .option('--whitespace <mode>', '空白处理: none | trim | collapse | all')
    .option('--ignore-line <pattern>', '忽略匹配该正则的行（可重复）', collect, [])
    .option('--ignore-comment <prefix>', '将以此前缀开头的行视为注释（可重复）', collect, [])
    .option('--include <glob>', '仅包含匹配的文件（可重复）', collect, [])
    .option('--exclude <glob>', '排除匹配的文件（可重复）', collect, [])
    .option('--max-depth <number>', '目录递归深度上限')
    .option('--follow-symlinks', '跟随符号链接')
    .option('--criterion <name>', '文件比较依据: sha256 | size | mtime | sizeAndMtime')
    .option(
      '--time-tolerance <seconds>',
      '修改时间相差不超过这么多秒视为时间相同（用于 mtime / sizeAndMtime）',
    )
    .option(
      '--ignore-time-shift',
      '识别两侧文件时间整体的固定偏移（如解压到不同时区造成），按偏移比较',
    )
    .option('--no-renames', '不识别重命名或移动的文件');
}

/** Options that decide how two texts are read and aligned. */
function addTextOptions(command: Command): Command {
  return command
    .option('--algorithm <name>', '对齐算法: patience（默认，唯一行锚定） | myers（最短编辑脚本）')
    .option('--no-moves', '不识别移动的行')
    .option(
      '--view <name>',
      '视图: text（按行） | structured（JSON 按结构，两侧均为合法 JSON 时默认）',
    )
    .option(
      '--structure-mode <name>',
      '结构比较模式: semantic（默认，忽略键顺序） | ordered（保留键顺序）',
    )
    .option('--array-key <key>', '结构比较时按该键对齐数组元素（默认按位置）');
}

const program = new Command();
program
  .name('opencmp')
  .description('开源、本地优先的文件/文件夹对比、合并与同步工具')
  .version(APP_VERSION);

addTextOptions(
  addComparisonOptions(program.command('diff <left> <right>').description('对比两个文本文件')),
).action((left: string, right: string, flags: Record<string, unknown>) => {
  void diffCommand(left, right, flags);
});

addComparisonOptions(
  program.command('folders <left> <right>').description('递归对比两个文件夹'),
).action((left: string, right: string, flags: Record<string, unknown>) => {
  void foldersCommand(left, right, flags);
});

addComparisonOptions(program.command('sync <left> <right>').description('生成并可选执行同步计划'))
  .option('--apply', '实际执行（默认只预览）')
  .option('--direction <name>', '方向: leftToRight | rightToLeft | twoWay')
  .option('--mirror', '镜像模式：删除目标端多余文件')
  .option('--no-overwrite', '不覆盖目标端已修改的文件')
  .action((left: string, right: string, flags: Record<string, unknown>) => {
    const adapted = {
      ...flags,
      noOverwrite: flags.overwrite === false,
    };
    void syncCommand(left, right, adapted);
  });

program
  .command('merge <left> <right>')
  .description('合并两个文件；提供 --base 时执行三向合并')
  .option('--base <path>', '共同祖先文件')
  .option('-o, --output <path>', '输出文件路径')
  .option('--preference <name>', '二向合并偏好: left | right | manual')
  .option('--json', '以 JSON 输出结果')
  .action((left: string, right: string, flags: Record<string, unknown>) => {
    void mergeCommand({ ...flags, left, right });
  });

program
  .command('hex <left> <right>')
  .description('对比两个二进制文件并以十六进制展示差异')
  .option('--json', '以 JSON 输出结果')
  .action((left: string, right: string, flags: Record<string, unknown>) => {
    void hexCommand(left, right, flags);
  });

const session = program.command('session').description('管理对比会话');
session
  .command('save <path>')
  .description('保存会话为 JSON')
  .requiredOption('--name <name>', '会话名称')
  .requiredOption('--left <path>', '左侧路径')
  .requiredOption('--right <path>', '右侧路径')
  .option('--base <path>', '三向合并的基准路径')
  .option('--kind <kind>', 'files | folders | merge', 'files')
  .option('--json', '以 JSON 输出结果')
  .action((path: string, flags: Record<string, unknown>) => {
    void sessionSaveCommand(path, flags as unknown as SessionSaveFlags);
  });
session
  .command('list <directory>')
  .description('列出目录中的会话')
  .option('--json', '以 JSON 输出结果')
  .action((directory: string, flags: Record<string, unknown>) => {
    void sessionListCommand(directory, flags.json === true);
  });
session
  .command('show <path>')
  .description('显示一个会话')
  .option('--json', '以 JSON 输出结果')
  .action((path: string, flags: Record<string, unknown>) => {
    void sessionShowCommand(path, flags.json === true);
  });

program
  .command('serve')
  .description('启动本地 Web 界面')
  .option('--port <number>', '监听端口', '4173')
  .option('--root <path>', '相对路径的根目录', process.cwd())
  .option('--allow-any-path', '允许绝对路径指向本机任意位置（仅监听 127.0.0.1）')
  .action(async (flags: Record<string, unknown>) => {
    const { startServer } = await import('../server/app.js');
    await startServer({
      port: Number(flags.port) || 4173,
      root: String(flags.root),
      allowAnyPath: flags.allowAnyPath === true,
    });
  });

program
  .command('table <left> <right>')
  .description('对比 CSV / TSV / Excel(.xls/.xlsx) / DBF 表格')
  .option('--key-columns <list>', '用于对齐行的列序号，逗号分隔')
  .option('--hidden-columns <list>', '忽略差异的列序号，逗号分隔')
  .option('--numeric-tolerance <number>', '数值容差')
  .option('--date-tolerance <number>', '日期容差（毫秒）')
  .option('--sheet <name>', 'Excel 工作表名称')
  .option('--no-header', '首行不是表头')
  .option('--sort', '按键列排序')
  .option('--json', '以 JSON 输出结果')
  .action(async (left: string, right: string, flags: Record<string, unknown>) => {
    const { compareTables } = await import('../core/table/tableCompare.js');
    const { emit, indexesFrom } = await import('./options.js');
    const result = await compareTables(left, right, {
      keyColumns: indexesFrom(flags.keyColumns),
      hiddenColumns: indexesFrom(flags.hiddenColumns),
      numericTolerance: Number(flags.numericTolerance) || 0,
      dateToleranceMs: Number(flags.dateTolerance) || 0,
      header: flags.header === false ? false : 'auto',
      sort: flags.sort === true,
      ...(flags.sheet ? { sheet: String(flags.sheet) } : {}),
    });
    emit(result, flags.json === true, (value) => {
      const summary = value.summary;
      console.log(`\n${tableSummaryLine(summary)}`);
    });
  });

program
  .command('image <left> <right>')
  .description('像素级对比 PNG / JPEG 图片')
  .option('--tolerance <number>', 'RGB 容差')
  .option('--rotate <degrees>', '旋转角度 0/90/180/270')
  .option('--flip <mode>', '翻转 none | horizontal | vertical')
  .option('--json', '以 JSON 输出结果')
  .action(async (left: string, right: string, flags: Record<string, unknown>) => {
    const { compareImages } = await import('../core/image/imageCompare.js');
    const { emit } = await import('./options.js');
    const rotate = Number(flags.rotate);
    const flip = flags.flip;
    const result = await compareImages(left, right, {
      tolerance: Number(flags.tolerance) || 0,
      ...(rotate === 90 || rotate === 180 || rotate === 270 ? { rotate } : {}),
      ...(flip === 'horizontal' || flip === 'vertical' ? { flip } : {}),
    });
    emit(result, flags.json === true, (value) => {
      console.log(`差异像素 ${value.changedPixels}/${value.totalPixels} · 容差 ${value.tolerance}`);
    });
  });

program
  .command('archive <left> <right>')
  .description('对比 ZIP 压缩包或目录快照')
  .option('--json', '以 JSON 输出结果')
  .action(async (left: string, right: string, flags: Record<string, unknown>) => {
    const { compareArchives } = await import('../core/archive/archiveCompare.js');
    const { emit } = await import('./options.js');
    const result = await compareArchives(left, right);
    emit(result, flags.json === true, (value) => {
      console.log(`\n${treeSummaryLine(value.summary)}`);
    });
  });

program
  .command('report <left> <right>')
  .description('生成 HTML 对比报告')
  .option('--kind <name>', 'text | tree', 'text')
  .option('-o, --output <path>', '报告输出路径')
  .action(async (left: string, right: string, flags: Record<string, unknown>) => {
    const { readFile, writeFile } = await import('node:fs/promises');
    const { emit } = await import('./options.js');
    const { ok, err } = await import('../domain/result.js');
    const { parseError } = await import('../domain/errors.js');
    try {
      let html: string;
      if (flags.kind === 'tree') {
        const { compareTrees } = await import('../core/compare/treeCompare.js');
        const { NodeFileSystem } = await import('../ports/nodeFileSystem.js');
        const { defaultCompareOptions } = await import('../domain/rules.js');
        const { renderTreeReport } = await import('../core/report.js');
        const comparison = await compareTrees(
          new NodeFileSystem(),
          left,
          right,
          defaultCompareOptions,
        );
        if (!comparison.ok) {
          emit(comparison, false, () => undefined);
          return;
        }
        html = renderTreeReport(comparison.value, 'OpenCompare 文件夹对比报告');
      } else {
        const { diffText } = await import('../core/diff/textDiff.js');
        const { compileRules, defaultComparisonRules } = await import('../domain/rules.js');
        const { renderTextReport } = await import('../core/report.js');
        const rules = compileRules(defaultComparisonRules);
        if (!rules.ok) {
          emit(rules, false, () => undefined);
          return;
        }
        const content = await Promise.all([readFile(left), readFile(right)]);
        const diff = diffText(decodeText(content[0]), decodeText(content[1]), rules.value);
        if (!diff.ok) {
          emit(diff, false, () => undefined);
          return;
        }
        html = renderTextReport(diff.value, 'OpenCompare 文本对比报告');
      }
      const target = String(flags.output ?? 'opencompare-report.html');
      await writeFile(target, html, 'utf8');
      emit(ok(target), false, (value) => console.log(`报告已生成: ${value}`));
    } catch (cause) {
      emit(
        err(parseError(cause instanceof Error ? cause.message : String(cause))),
        false,
        () => undefined,
      );
    }
  });

program
  .command('script <file>')
  .description('执行 JSON 自动化脚本（可用于计划任务）')
  .option('--cwd <path>', '脚本中相对路径的基准目录', process.cwd())
  .option('--dry-run', '只预览，不写入任何文件')
  .option('--report <path>', '额外写出脚本执行报告')
  .action(async (file: string, flags: Record<string, unknown>) => {
    const { loadScript, runScript } = await import('../core/script/runner.js');
    const { writeFile } = await import('node:fs/promises');
    const script = await loadScript(file);
    if (!script.ok) {
      console.error(script.error.message);
      process.exitCode = 2;
      return;
    }
    const cwd = String(flags.cwd ?? process.cwd());
    const dryRun = flags.dryRun === true;
    const result = await runScript(script.value, {
      cwd,
      dryRun,
      ...(flags.report ? { reportPath: String(flags.report) } : {}),
    });
    if (!result.ok) {
      console.error(result.error.message);
      process.exitCode = 2;
      return;
    }
    for (const log of result.value.logs) {
      console.log(`${log.ok ? '✓' : '✗'} [${log.index}] ${log.op} ${log.name}: ${log.detail}`);
    }
    if (flags.report && !dryRun) {
      await writeFile(String(flags.report), result.value.html, 'utf8');
      console.log(`脚本报告已生成: ${String(flags.report)}`);
    }
    if (result.value.failed > 0) process.exitCode = 1;
  });

program
  .command('git-diff <left> <right>')
  .description('Git difftool 兼容入口（等价于 diff）')
  .action((left: string, right: string) => {
    void diffCommand(left, right, {});
  });

program
  .command('git-merge <base> <left> <right> <output>')
  .description('Git mergetool 兼容入口（三向合并并写入输出文件）')
  .action((base: string, left: string, right: string, output: string) => {
    void mergeCommand({ base, left, right, output });
  });

void program.parseAsync(process.argv);
