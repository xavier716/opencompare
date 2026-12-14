import type { BrowseEntry } from './api.js';
import { baseName } from './paths.js';

/**
 * File-type filter of the path picker, mirroring the "文件类型" box of a
 * Windows open dialog: a semicolon-separated list of extensions, or `*`.
 */

export const FILE_FILTER_PRESETS: Record<string, string> = {
  all: '*',
  text: '.txt;.log;.md;.json;.jsonl;.csv;.tsv;.xml;.yaml;.yml;.ini;.sql;.ts;.tsx;.js;.jsx;.py;.java;.go;.rs;.c;.h;.cpp;.html;.css',
  table: '.xlsx;.xls;.xlsm;.xlsb;.ods;.dbf;.csv;.tsv',
};

export const TABLE_EXTENSIONS = new Set([
  'xls',
  'xlsx',
  'xlsm',
  'xlsb',
  'ods',
  'dbf',
  'csv',
  'tsv',
]);

export function fileExtension(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

/** Parse a filter list once; matching thousands of names then costs one lookup each. */
export function compileFilter(filter: string): {
  every: boolean;
  extensions: Set<string>;
  words: string[];
} {
  const parts = filter
    .split(';')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
  if (parts.length === 0 || parts.includes('*'))
    return { every: true, extensions: new Set(), words: [] };
  const extensions = new Set<string>();
  const words: string[] = [];
  for (const part of parts) {
    // Both ways of writing an extension are accepted: `.xls` and the Windows `*.xls`.
    const pattern = /^\*\./.test(part) ? part.slice(1) : part;
    if (pattern.startsWith('.')) extensions.add(pattern);
    else words.push(part);
  }
  return { every: false, extensions, words };
}

export function matchesFilter(name: string, filter: string): boolean {
  return matchesCompiled(name, compileFilter(filter));
}

function matchesCompiled(name: string, compiled: ReturnType<typeof compileFilter>): boolean {
  if (compiled.every) return true;
  const lower = name.toLowerCase();
  if (compiled.extensions.has(`.${fileExtension(name)}`)) return true;
  return compiled.words.some((word) => lower.includes(word));
}

export interface PickerVisibility {
  /** Only folders can be chosen. */
  readonly dirsOnly: boolean;
  readonly filter: string;
  readonly search: string;
}

/** The entries the picker shows, in the order the server sorted them. */
export function visibleEntries(
  entries: readonly BrowseEntry[],
  visibility: PickerVisibility,
): readonly BrowseEntry[] {
  const compiled = compileFilter(visibility.filter);
  const query = visibility.search.trim().toLowerCase();
  return entries.filter((entry) => {
    if (visibility.dirsOnly && entry.kind !== 'dir') return false;
    if (entry.kind === 'file' && !matchesCompiled(entry.name, compiled)) return false;
    return query.length === 0 || entry.name.toLowerCase().includes(query);
  });
}

/**
 * The entry to preselect when the dialog opens on a path: the file itself when
 * the user is replacing an existing choice, so they see what they had before.
 */
export function preselectedEntry(
  entries: readonly BrowseEntry[],
  initial: string,
): BrowseEntry | null {
  const wanted = initial
    .replace(/[\\/]+$/, '')
    .replace(/[\\/]+/g, '/')
    .toLowerCase();
  return (
    entries.find((entry) => entry.path.replace(/[\\/]+/g, '/').toLowerCase() === wanted) ?? null
  );
}
