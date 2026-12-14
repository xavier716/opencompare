import type { DiffStats, EntryStatus } from '../domain/types.js';
import { STATUS_LABELS } from '../domain/wording.js';

/**
 * Every word the interface uses to describe a comparison result.
 *
 * Comparison is read-only: nothing here may read as if the tool had changed a
 * file. "修改" is therefore reserved for a file's own modification time and
 * never used for a difference. The status names themselves live one layer
 * down, so the command line and the HTML reports say exactly the same.
 */

export { STATUS_LABELS };

/** One screen of the app. */
export type Tab =
  | 'text'
  | 'folders'
  | 'table'
  | 'image'
  | 'binary'
  | 'archive'
  | 'sync'
  | 'merge'
  | 'sessions'
  | 'about';

/** What the two panes are allowed to say about themselves; shown in the legend. */
export type Side = 'left' | 'right';

export function sideLabel(side: Side): string {
  return side === 'left' ? '左侧' : '右侧';
}

export interface DifferenceCounts {
  readonly equal: number;
  readonly modified: number;
  readonly leftOnly: number;
  readonly rightOnly: number;
  readonly typeChanged?: number;
}

/** Number of items that are not the same on both sides. */
export function differenceTotal(counts: DifferenceCounts): number {
  return counts.modified + counts.leftOnly + counts.rightOnly + (counts.typeChanged ?? 0);
}

export function isDifferentStatus(status: EntryStatus): boolean {
  return status !== 'equal';
}

/** The one-line verdict shown above every result. */
export function headline(counts: DifferenceCounts): string {
  const total = differenceTotal(counts);
  if (total === 0) {
    return counts.equal > 0 ? `两侧完全相同（${counts.equal} 项逐项一致）` : '没有可比较的内容';
  }
  return `两侧有 ${total} 处不同`;
}

/** The legend entries for a view, in reading order. */
export type LegendKey = 'leftOnly' | 'rightOnly' | 'modified' | 'typeChanged' | 'moved';

export const LEGEND_LABELS: Record<LegendKey, string> = {
  leftOnly: '仅左侧有',
  rightOnly: '仅右侧有',
  modified: '内容不同',
  typeChanged: '类型不同',
  moved: '移动',
};

export const LEGEND_HINTS: Record<LegendKey, string> = {
  leftOnly: '左边有、右边没有',
  rightOnly: '右边有、左边没有',
  modified: '两边都有，但内容不一样',
  typeChanged: '名称相同，一边是文件、另一边是文件夹',
  moved: '同一行在两边都有，但位置不同；点行尾的箭头可跳到另一侧',
};

export interface TextCounts {
  readonly deleted: number;
  readonly inserted: number;
  readonly replaced: number;
}

/** Text rows are counted the way they are shown: one differing line is one difference. */
export function textDifferenceCounts(stats: DiffStats): TextCounts {
  return { deleted: stats.deleted, inserted: stats.inserted, replaced: stats.replaced };
}

export function textHeadline(stats: DiffStats): string {
  const total = stats.deleted + stats.inserted + stats.replaced;
  const moved = stats.moved;
  if (total === 0 && moved === 0) return `两侧完全相同（${stats.equal} 行逐行一致）`;
  if (total === 0) return `两侧内容相同，有 ${moved} 行位置不同`;
  return `两侧有 ${total} 行不同${moved > 0 ? `，另有 ${moved} 行位置不同` : ''}`;
}

export const READ_ONLY_NOTE =
  '对比本身只读：不会修改、移动或删除两侧的任何文件。只有在你明确选择「复制到另一侧」或「执行同步」并确认后，才会写入文件。';
