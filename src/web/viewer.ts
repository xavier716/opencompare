import { baseName } from './paths.js';
import type { Tab } from './labels.js';

/**
 * Picks the screen that can show two files best, so one click on a differing
 * file in a folder comparison opens it in the right viewer.
 */

const TABLE_EXTENSIONS = new Set(['csv', 'tsv', 'xls', 'xlsx', 'xlsm', 'xlsb', 'ods', 'dbf']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg']);
const ARCHIVE_EXTENSIONS = new Set(['zip']);

/** The screens a file can be opened in. Text is the fallback. */
export type FileViewer = Extract<Tab, 'table' | 'image' | 'archive' | 'text'>;

/** Lower-case extension of a file name without the dot; empty when there is none. */
export function fileExtension(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

export function viewerForFileName(name: string): FileViewer {
  const extension = fileExtension(name);
  if (TABLE_EXTENSIONS.has(extension)) return 'table';
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (ARCHIVE_EXTENSIONS.has(extension)) return 'archive';
  return 'text';
}

/** True when the server refused a file as text, meaning it is binary. */
export function isNotTextRefusal(message: string): boolean {
  return message.includes('不是文本文件');
}
