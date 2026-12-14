/** Path helpers for the interface. Paths are strings from the user or the server; nothing here touches the disk. */

/** Pseudo-path that lists the drives of this computer. */
export const DRIVES_TOKEN = '::drives';

export function isAbsoluteLike(path: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(path) || /^[\\/]/.test(path);
}

/** The last segment of a path, whichever slash style it uses. */
export function baseName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

function separatorOf(path: string): '\\' | '/' {
  return path.includes('\\') ? '\\' : '/';
}

/** Join a child onto a base path, keeping the separator style of the base. */
export function joinPath(base: string, child: string): string {
  if (isAbsoluteLike(child)) return child;
  const separator = separatorOf(base);
  const trimmed = base.replace(/[\\/]+$/, '');
  const normalizedChild = child
    .split(/[\\/]+/)
    .filter((part) => part.length > 0)
    .join(separator);
  return normalizedChild.length === 0 ? trimmed : `${trimmed}${separator}${normalizedChild}`;
}

export interface Crumb {
  readonly label: string;
  readonly path: string;
}

/** Address bar segments of a path, from the drive (or the root) down to the folder. */
export function breadcrumbs(path: string): readonly Crumb[] {
  if (path === DRIVES_TOKEN) return [{ label: '此电脑', path }];
  if (!isAbsoluteLike(path)) return [{ label: path || '.', path: path || '.' }];
  const separator = separatorOf(path);
  const drive = path.match(/^([A-Za-z]:)[\\/]/)?.[1] ?? '';
  const parts = path.split(/[\\/]+/).filter((part) => part.length > 0 && part !== drive);
  const result: Crumb[] = [
    { label: drive || separator, path: drive ? `${drive}${separator}` : separator },
  ];
  let prefix = result[0]?.path ?? separator;
  for (const part of parts) {
    prefix = prefix.endsWith(separator) ? `${prefix}${part}` : `${prefix}${separator}${part}`;
    result.push({ label: part, path: prefix });
  }
  return result;
}

interface Shortcut {
  readonly label: string;
  readonly path: string;
  readonly icon: string;
}

/** The places worth one click: the user's own folders, the current folder and every drive. */
export function quickAccess(path: string, drives: readonly string[]): readonly Shortcut[] {
  const crumbs = breadcrumbs(path);
  const parts = path.split(/[\\/]+/);
  const usersIndex = parts.findIndex((part) => part.toLowerCase() === 'users');
  const userHome =
    usersIndex >= 0 ? joinPath(crumbs[usersIndex]?.path ?? '', parts[usersIndex + 1] ?? '') : '';
  const items: Shortcut[] = [];
  if (userHome) {
    items.push(
      { label: '桌面', path: joinPath(userHome, 'Desktop'), icon: '🖥' },
      { label: '下载', path: joinPath(userHome, 'Downloads'), icon: '⬇' },
      { label: '文档', path: joinPath(userHome, 'Documents'), icon: '📄' },
      { label: '图片', path: joinPath(userHome, 'Pictures'), icon: '🖼' },
    );
  }
  items.push({ label: '当前文件夹', path, icon: '📁' });
  items.push({ label: '此电脑', path: DRIVES_TOKEN, icon: '💻' });
  for (const drive of drives) items.push({ label: drive, path: drive, icon: '🖴' });
  return items;
}

/** Two paths are the same entry when they only differ in letter case or slash style (Windows rules). */
export function sameEntryPath(left: string, right: string): boolean {
  return left.replace(/[\\/]+/g, '/').toLowerCase() === right.replace(/[\\/]+/g, '/').toLowerCase();
}
