/**
 * Layout and display preferences that survive a restart. Everything here is
 * pure: `loadSettings` repairs whatever a damaged or outdated stored value
 * contains, so a corrupt entry can never break the layout.
 */

import {
  DEFAULT_FOLDER_COLUMNS,
  DEFAULT_FOLDER_COLUMN_VISIBILITY,
  loadFolderColumnVisibility,
  loadFolderColumns,
  type FolderColumnVisibility,
  type FolderColumnWidths,
} from './folderColumns.js';

export type Theme = 'light' | 'dark';

/** `diff` shows only what differs; `all` shows everything, colour-coded. */
export type ResultFilter = 'diff' | 'all';

export interface UiSettings {
  readonly theme: Theme;
  /** Font size, in pixels, of comparison content (lines, table cells). */
  readonly contentFont: number;
  readonly navCollapsed: boolean;
  readonly navWidth: number;
  readonly optionsCollapsed: boolean;
  readonly optionsWidth: number;
  readonly resultFilter: ResultFilter;
  /** Long text lines wrap instead of scrolling sideways. */
  readonly wrap: boolean;
  /** `side`: two panes facing each other; `single`: both sides in one column, in order. */
  readonly textLayout: TextLayout;
  /** Colours comments, strings, numbers and keywords in the text views. */
  readonly syntax: boolean;
  /** Pixel widths of the folder-tree columns, so long names can be widened. */
  readonly folderColumns: FolderColumnWidths;
  /** Which folder attributes are shown; widths survive toggling a column off. */
  readonly folderColumnVisibility: FolderColumnVisibility;
}

export type TextLayout = 'side' | 'single';

export { DEFAULT_FOLDER_COLUMNS, DEFAULT_FOLDER_COLUMN_VISIBILITY } from './folderColumns.js';

export const FONT = { min: 9, max: 22, default: 12 } as const;
export const NAV = { min: 132, max: 420, collapsed: 52, default: 204 } as const;
/** When folded, the settings give their whole column back to the comparison. */
export const OPTIONS = { min: 260, max: 760, collapsed: 0, default: 340 } as const;

/** Vertical padding and the bottom border that a table row adds around one line. */
export const TABLE_ROW_EXTRA = 5;

export const DEFAULT_SETTINGS: UiSettings = {
  theme: 'light',
  contentFont: FONT.default,
  navCollapsed: false,
  navWidth: NAV.default,
  optionsCollapsed: false,
  optionsWidth: OPTIONS.default,
  /** A comparison lists every file and folder; differences are colour-coded. */
  resultFilter: 'all',
  wrap: false,
  textLayout: 'side',
  syntax: true,
  folderColumns: DEFAULT_FOLDER_COLUMNS,
  folderColumnVisibility: DEFAULT_FOLDER_COLUMN_VISIBILITY,
};

export const SETTINGS_KEY = 'opencompare-ui-v1';

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function boolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Height of one line of comparison content for a font size. */
export function lineHeightFor(font: number): number {
  return Math.round(clamp(font, FONT.min, FONT.max, FONT.default) * 1.5);
}

/** Height of one table row for a font size. */
export function tableRowHeightFor(font: number): number {
  return lineHeightFor(font) + TABLE_ROW_EXTRA;
}

/** The next font size after zooming one step; returns null at the limit. */
export function zoomedFont(current: number, direction: 1 | -1): number | null {
  const next = clamp(current, FONT.min, FONT.max, FONT.default) + direction;
  return next > FONT.max || next < FONT.min ? null : next;
}

export function loadSettings(raw: string | null): UiSettings {
  if (raw === null) return DEFAULT_SETTINGS;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    return DEFAULT_SETTINGS;
  }
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored))
    return DEFAULT_SETTINGS;
  const value = stored as Record<string, unknown>;
  return {
    theme: value.theme === 'dark' ? 'dark' : 'light',
    contentFont: clamp(value.contentFont, FONT.min, FONT.max, FONT.default),
    navCollapsed: boolean(value.navCollapsed, DEFAULT_SETTINGS.navCollapsed),
    navWidth: clamp(value.navWidth, NAV.min, NAV.max, NAV.default),
    optionsCollapsed: boolean(value.optionsCollapsed, DEFAULT_SETTINGS.optionsCollapsed),
    optionsWidth: clamp(value.optionsWidth, OPTIONS.min, OPTIONS.max, OPTIONS.default),
    resultFilter:
      value.resultFilter === 'diff' || value.resultFilter === 'all'
        ? value.resultFilter
        : DEFAULT_SETTINGS.resultFilter,
    wrap: boolean(value.wrap, DEFAULT_SETTINGS.wrap),
    textLayout: value.textLayout === 'single' ? 'single' : 'side',
    syntax: boolean(value.syntax, DEFAULT_SETTINGS.syntax),
    folderColumns: loadFolderColumns(value.folderColumns),
    folderColumnVisibility: loadFolderColumnVisibility(value.folderColumnVisibility),
  };
}

export function resizePanel(width: number, delta: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(width + delta)));
}
