/**
 * Formatting of the extra attributes shown in a folder comparison.
 *
 * Pure and DOM-free: the same rules render the cell and feed column
 * auto-fitting, so what is measured is exactly what the reader sees.
 */

import type { FileMeta, TreeNode } from '../domain/types.js';
import { formatSize, formatTime } from './selection.js';

export const KIND_LABELS: Record<TreeNode['kind'], string> = {
  file: '文件',
  dir: '文件夹',
  symlink: '符号链接',
};

/** POSIX-style permission glyphs from a stat mode; `—` when no metadata exists. */
export function formatMode(meta: FileMeta | undefined): string {
  if (!meta) return '—';
  const kind = meta.isSymbolicLink ? 'l' : '-';
  const bits = (shift: number): string => {
    const value = (meta.mode >> shift) & 7;
    return `${value & 4 ? 'r' : '-'}${value & 2 ? 'w' : '-'}${value & 1 ? 'x' : '-'}`;
  };
  return `${kind}${bits(6)}${bits(3)}${bits(0)}`;
}

/** A compact fingerprint: enough to recognise a hash without wrapping the cell. */
export function formatHash(meta: FileMeta | undefined): string {
  if (!meta?.sha256) return '—';
  return `${meta.sha256.slice(0, 12)}…`;
}

/** Exact size with the unit; folders report their entry count instead. */
export function formatSizeAttribute(node: TreeNode, meta: FileMeta | undefined): string {
  if (!meta) return '—';
  if (node.kind === 'dir') return node.children ? `${node.children.length} 项` : '文件夹';
  return formatSize(meta.size);
}

/** One line of text for an attribute column; shared by rendering and auto-fit. */
export function attributeText(
  key: 'kind' | 'date' | 'size' | 'mode' | 'hash',
  node: TreeNode,
  meta: FileMeta | undefined,
): string {
  switch (key) {
    case 'kind':
      return KIND_LABELS[node.kind];
    case 'date':
      return meta ? formatTime(meta.mtimeMs) : '—';
    case 'size':
      return formatSizeAttribute(node, meta);
    case 'mode':
      return formatMode(meta);
    case 'hash':
      return formatHash(meta);
  }
}
