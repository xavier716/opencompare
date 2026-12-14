import type { DiffStats, EntryStatus, TreeSummary } from './types.js';

/**
 * The only place that turns a comparison status into words.
 *
 * A comparison tool reads; it never writes. So nothing here may suggest the
 * tool changed anything: a differing file is "内容不同", never "已修改".
 * The interface, the command line, scripts and HTML reports all use these, so a
 * user sees the same verdict wherever they look.
 */

export const STATUS_LABELS: Record<EntryStatus, string> = {
  equal: '相同',
  leftOnly: '仅左侧有',
  rightOnly: '仅右侧有',
  modified: '内容不同',
  typeChanged: '类型不同',
};

/** Text lines are named by the side they are missing on, like everything else. */
const TEXT_LINE_LABELS: Record<keyof DiffStats, string> = {
  equal: '相同',
  deleted: '仅左侧有',
  inserted: '仅右侧有',
  replaced: '内容不同',
  moved: '移动',
};

/** `相同 3 · 仅左侧有 1` — every count, in reading order, including the zeros. */
export function countsLine(parts: readonly (readonly [string, number])[]): string {
  return parts.map(([label, count]) => `${label} ${count}`).join(' · ');
}

export function textSummaryLine(stats: DiffStats): string {
  const parts: readonly (readonly [string, number])[] = [
    [TEXT_LINE_LABELS.equal, stats.equal],
    [TEXT_LINE_LABELS.deleted, stats.deleted],
    [TEXT_LINE_LABELS.inserted, stats.inserted],
    [TEXT_LINE_LABELS.replaced, stats.replaced],
  ];
  // A moved line exists on both sides, so it is not added to the zero counts.
  return countsLine(stats.moved > 0 ? [...parts, [TEXT_LINE_LABELS.moved, stats.moved]] : parts);
}

/** A span of time in the largest unit that keeps it under three digits. */
export function formatDelta(seconds: number): string {
  const absolute = Math.abs(seconds);
  if (absolute < 1) return `${Math.round(absolute * 1000)} 毫秒`;
  if (absolute < 60) return `${Number(absolute.toFixed(1))} 秒`;
  if (absolute < 3600) return `${Number((absolute / 60).toFixed(1))} 分钟`;
  if (absolute < 86_400) return `${Number((absolute / 3600).toFixed(1))} 小时`;
  return `${Number((absolute / 86_400).toFixed(1))} 天`;
}

/** File times are kept in milliseconds; durations are said in seconds. */
export function formatSpan(milliseconds: number): string {
  return formatDelta(milliseconds / 1000);
}

export function treeSummaryLine(summary: TreeSummary): string {
  const parts: readonly (readonly [string, number])[] = [
    [STATUS_LABELS.equal, summary.equal],
    [STATUS_LABELS.leftOnly, summary.leftOnly],
    [STATUS_LABELS.rightOnly, summary.rightOnly],
    [STATUS_LABELS.modified, summary.modified],
    [STATUS_LABELS.typeChanged, summary.typeChanged],
  ];
  // Folders are counted apart from files and only mentioned when there are any.
  const folders = summary.folders;
  if (folders && folders.equal + folders.modified + folders.leftOnly + folders.rightOnly > 0) {
    return `${countsLine(parts)}；文件夹 ${countsLine([
      ['相同', folders.equal],
      ['有不同', folders.modified],
      ['仅左侧有', folders.leftOnly],
      ['仅右侧有', folders.rightOnly],
    ])}`;
  }
  return countsLine(parts);
}

const ENCODING_LABELS: Record<string, string> = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16 LE',
  'utf-16be': 'UTF-16 BE',
  gb18030: 'GB18030',
  'windows-1252': 'Windows-1252',
};

const LINE_ENDING_LABELS: Record<string, string> = {
  CRLF: 'CRLF',
  LF: 'LF',
  CR: 'CR',
  mixed: '混合行尾',
  none: '无换行',
};

/** The form of a text input in a few words: `UTF-8 · CRLF · 120 行 · 3.2 KB`. */
export function describeProfile(profile: {
  readonly encoding: string;
  readonly bom: boolean;
  readonly lineEnding: string;
  readonly lineCount: number;
  readonly trailingNewline: boolean;
  readonly bytes: number;
}): string {
  const encoding = ENCODING_LABELS[profile.encoding] ?? profile.encoding;
  return [
    `${encoding}${profile.bom ? '（含 BOM）' : ''}`,
    LINE_ENDING_LABELS[profile.lineEnding] ?? profile.lineEnding,
    `${profile.lineCount} 行`,
    formatSize(profile.bytes),
    profile.lineEnding === 'none' ? '' : profile.trailingNewline ? '末尾有换行' : '末尾无换行',
  ]
    .filter((part) => part.length > 0)
    .join(' · ');
}

/**
 * True when two inputs differ in form alone — the same characters in another
 * encoding or with other line endings — which is a difference a reader must be
 * told about because no row of the comparison shows it.
 */
export function formsDiffer(
  left: {
    readonly encoding: string;
    readonly bom: boolean;
    readonly lineEnding: string;
    readonly trailingNewline: boolean;
  },
  right: {
    readonly encoding: string;
    readonly bom: boolean;
    readonly lineEnding: string;
    readonly trailingNewline: boolean;
  },
): boolean {
  return (
    left.encoding !== right.encoding ||
    left.bom !== right.bom ||
    left.lineEnding !== right.lineEnding ||
    left.trailingNewline !== right.trailingNewline
  );
}

/** One clock offset found for most files, in words. */
export function describeTimeShift(timeShiftMs: number): string {
  const side = timeShiftMs >= 0 ? '右侧晚' : '右侧早';
  return `两侧文件时间整体相差固定偏移：${side} ${formatSpan(timeShiftMs)}，已按此偏移比较`;
}

/** Counts of a table, whose rows cannot differ in type. */
export function tableSummaryLine(summary: {
  readonly equal: number;
  readonly modified: number;
  readonly leftOnly: number;
  readonly rightOnly: number;
}): string {
  return countsLine([
    [STATUS_LABELS.equal, summary.equal],
    [STATUS_LABELS.modified, summary.modified],
    [STATUS_LABELS.leftOnly, summary.leftOnly],
    [STATUS_LABELS.rightOnly, summary.rightOnly],
  ]);
}

/** A size in words a person reads at a glance: `1.4 MB`, not `1400000`. */
export function formatSize(size: number): string {
  const absolute = Math.abs(size);
  if (absolute < 1024) return `${Math.round(absolute)} 字节`;
  const units = ['KB', 'MB', 'GB', 'TB'] as const;
  let value = absolute / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 100 ? Math.round(value) : Number(value.toFixed(1))} ${units[unit] ?? 'KB'}`;
}

const TIME_FORMAT = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

export function formatTimestamp(mtimeMs: number): string {
  return TIME_FORMAT.format(new Date(mtimeMs));
}

function signedSize(delta: number): string {
  if (delta === 0) return '大小相同';
  return delta > 0 ? `右侧多 ${formatSize(delta)}` : `右侧少 ${formatSize(-delta)}`;
}

/**
 * Say why two versions of an entry differ, in the terms a person can check:
 * the size, the modification time, the content, or the kind of entry.
 */
export function describeDifference(node: {
  readonly difference?: {
    readonly kind: string;
    readonly sizeDelta?: number;
    readonly timeDelta?: number;
  };
  readonly left?: { readonly size: number; readonly mtimeMs: number };
  readonly right?: { readonly size: number; readonly mtimeMs: number };
}): string {
  const difference = node.difference;
  if (!difference) return '';
  const left = node.left;
  const right = node.right;
  switch (difference.kind) {
    case 'size':
      return `大小不同（${left ? formatSize(left.size) : '?'} → ${right ? formatSize(right.size) : '?'}，${signedSize(difference.sizeDelta ?? 0)}）`;
    case 'mtime': {
      const delta = difference.timeDelta ?? 0;
      if (!left || !right) return '修改时间不同';
      return `修改时间不同（${formatTimestamp(left.mtimeMs)} → ${formatTimestamp(right.mtimeMs)}，${delta >= 0 ? '右侧晚' : '右侧早'} ${formatSpan(delta)}）`;
    }
    case 'sizeAndMtime':
      return `${signedSize(difference.sizeDelta ?? 0)}，修改时间也${(difference.timeDelta ?? 0) >= 0 ? '晚' : '早'} ${formatSpan(difference.timeDelta ?? 0)}`;
    case 'content':
      return '大小相同，内容不同';
    case 'type':
      return '类型不同：一侧是文件，另一侧是文件夹';
    default:
      return '';
  }
}
