/**
 * Columns of the folder-tree view: widths and which attributes are shown.
 *
 * A pane is often only half the window, so a percentage-based name column
 * leaves long paths ellipsized with no way to see them. Widths here are in
 * pixels, repaired on load and clamped on every edit: a stored value can
 * never make the header unusable, and a drag can never collapse a column.
 *
 * The visible set is kept separately from the widths: a reader can hide an
 * attribute they do not care about without losing its width, and the table
 * scrolls sideways rather than silently dropping data. Everything here is
 * pure so the rules can be tested without a DOM.
 */

export const FOLDER_COLUMN_KEYS = [
  'status',
  'name',
  'kind',
  'date',
  'size',
  'mode',
  'hash',
  'reason',
] as const;
export type FolderColumnKey = (typeof FOLDER_COLUMN_KEYS)[number];
export type FolderColumnWidths = Record<FolderColumnKey, number>;
export type FolderColumnVisibility = Record<FolderColumnKey, boolean>;

/** Bounds per column. The name is the column people widen; the others stay compact. */
export const FOLDER_COLUMN_BOUNDS: Record<
  FolderColumnKey,
  { readonly min: number; readonly max: number; readonly default: number }
> = {
  status: { min: 56, max: 180, default: 62 },
  name: { min: 110, max: 1600, default: 140 },
  kind: { min: 56, max: 140, default: 70 },
  date: { min: 88, max: 260, default: 100 },
  size: { min: 60, max: 200, default: 70 },
  mode: { min: 72, max: 180, default: 84 },
  hash: { min: 96, max: 460, default: 130 },
  reason: { min: 80, max: 640, default: 180 },
};

export const DEFAULT_FOLDER_COLUMNS: FolderColumnWidths = {
  status: FOLDER_COLUMN_BOUNDS.status.default,
  name: FOLDER_COLUMN_BOUNDS.name.default,
  kind: FOLDER_COLUMN_BOUNDS.kind.default,
  date: FOLDER_COLUMN_BOUNDS.date.default,
  size: FOLDER_COLUMN_BOUNDS.size.default,
  mode: FOLDER_COLUMN_BOUNDS.mode.default,
  hash: FOLDER_COLUMN_BOUNDS.hash.default,
  reason: FOLDER_COLUMN_BOUNDS.reason.default,
};

/**
 * Status and name are the frame of a comparison: hiding them would leave a
 * table of unlabelled numbers. Every other attribute is optional.
 */
export const PINNED_COLUMNS: readonly FolderColumnKey[] = ['status', 'name'];

/**
 * Size and time are what people usually check, so they are on from the start.
 * Reason is off by default: the status cell already names the difference, and
 * this widest column is the one that pushes the others out of a narrow pane.
 * It is one click away in the column menu.
 */
export const DEFAULT_FOLDER_COLUMN_VISIBILITY: FolderColumnVisibility = {
  status: true,
  name: true,
  kind: false,
  date: true,
  size: true,
  mode: false,
  hash: false,
  reason: false,
};

export function clampFolderColumn(key: FolderColumnKey, value: unknown): number {
  const bounds = FOLDER_COLUMN_BOUNDS[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, Math.round(value)));
}

/** Repairs a stored, possibly damaged partial record. Missing keys keep their default. */
export function loadFolderColumns(raw: unknown): FolderColumnWidths {
  const widths = { ...DEFAULT_FOLDER_COLUMNS };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return widths;
  const stored = raw as Record<string, unknown>;
  for (const key of FOLDER_COLUMN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(stored, key))
      widths[key] = clampFolderColumn(key, stored[key]);
  }
  return widths;
}

/**
 * Repairs a stored visibility record. Unknown keys are ignored; required
 * columns are always forced back on, so a corrupt value cannot empty a view.
 */
export function loadFolderColumnVisibility(raw: unknown): FolderColumnVisibility {
  const shown = { ...DEFAULT_FOLDER_COLUMN_VISIBILITY };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return shown;
  const stored = raw as Record<string, unknown>;
  for (const key of FOLDER_COLUMN_KEYS) {
    if (Object.prototype.hasOwnProperty.call(stored, key)) shown[key] = stored[key] === true;
  }
  for (const key of PINNED_COLUMNS) shown[key] = true;
  return shown;
}

/** Toggles one optional column; pinned columns stay put. */
export function toggleFolderColumn(
  visibility: FolderColumnVisibility,
  key: FolderColumnKey,
): FolderColumnVisibility {
  if (PINNED_COLUMNS.includes(key)) return visibility;
  return { ...visibility, [key]: !visibility[key] };
}

/** Column keys in display order that are currently switched on. */
export function visibleFolderColumns(
  visibility: FolderColumnVisibility,
): readonly FolderColumnKey[] {
  return FOLDER_COLUMN_KEYS.filter((key) => visibility[key]);
}

/**
 * Status is the verdict on a pair of rows, not an attribute of either file, so
 * it is drawn once in its own lane between the panes instead of twice. This
 * strips it from the columns a content pane renders: both panes then start
 * with the name, stay perfectly aligned, and get back the width the repeated
 * badge used to take.
 */
export function contentFolderColumns(
  visible: readonly FolderColumnKey[],
): readonly FolderColumnKey[] {
  return visible.filter((key) => key !== 'status');
}

/** Applies a pointer delta to one column, clamping to its own range. */
export function resizeFolderColumn(
  widths: FolderColumnWidths,
  key: FolderColumnKey,
  delta: number,
): FolderColumnWidths {
  if (!Number.isFinite(delta) || delta === 0) return widths;
  const next = clampFolderColumn(key, widths[key] + delta);
  if (next === widths[key]) return widths;
  return { ...widths, [key]: next };
}

/**
 * Width that shows the widest sample. `measure` reports the rendered width of
 * one line of text so the caller can use canvas or the DOM; `padding` covers
 * the cell's own padding, icon and indent.
 */
export function fittedColumnWidth(
  key: FolderColumnKey,
  samples: readonly string[],
  measure: (text: string) => number,
  padding: number,
): number {
  let widest = 0;
  for (const sample of samples) widest = Math.max(widest, measure(sample));
  return clampFolderColumn(key, Math.ceil(widest + padding));
}

/**
 * Grow columns to the widths their content needs, never shrink one. A width
 * the reader dragged wider survives; only columns that are too narrow change.
 * Returns the original object when nothing needs to grow, so callers can skip
 * a settings write entirely.
 */
export function grownColumnWidths(
  current: FolderColumnWidths,
  fitted: Readonly<Partial<Record<FolderColumnKey, number>>>,
): FolderColumnWidths {
  let next: FolderColumnWidths | undefined;
  for (const key of FOLDER_COLUMN_KEYS) {
    const want = fitted[key];
    if (want === undefined || want <= current[key]) continue;
    if (next === undefined) next = { ...current };
    next[key] = want;
  }
  return next ?? current;
}

/** Total width of a set of columns, used to give the table a stable min-width. */
export function totalColumnWidth(
  widths: FolderColumnWidths,
  keys: readonly FolderColumnKey[],
): number {
  return keys.reduce((total, key) => total + widths[key], 0);
}
