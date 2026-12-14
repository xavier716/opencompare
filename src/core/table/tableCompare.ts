import { readFile } from 'node:fs/promises';
import { err, ok, type Result } from '../../domain/result.js';
import { ioError, parseError, type AppError } from '../../domain/errors.js';
import type { CellStatus, TableCell, TableComparison, TableRow } from '../../domain/types.js';
import { decodeTextFile } from '../text/encoding.js';
import { containerKind, readWorkbook } from './spreadsheet.js';
import { readDbf } from './dbf.js';

/**
 * - `true`: the first row is the header.
 * - `false`: no header; columns are named `列 N`.
 * - `'auto'` (default): the header is the first row with the most filled cells
 *   near the top, so sparse title blocks above the real column header (common
 *   in exported financial reports) are not mistaken for it.
 */
export type HeaderMode = boolean | 'auto';

export interface TableOptions {
  /** Column indexes used to align rows. Empty means positional alignment. */
  readonly keyColumns?: readonly number[];
  readonly numericTolerance?: number;
  readonly dateToleranceMs?: number;
  readonly hiddenColumns?: readonly number[];
  readonly sort?: boolean;
  readonly sheet?: string;
  readonly header?: HeaderMode;
}

interface TableData {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly sheets?: readonly string[];
}

const AUTO_HEADER_SCAN = 20;

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function countDelimiter(line: string, delimiter: string): number {
  let count = 0;
  for (let index = 0; index < line.length; index++) {
    if (line[index] === delimiter) count++;
  }
  return count;
}

/**
 * Pick the delimiter from the first line by majority. Ties go to the earlier
 * candidate, so tabs beat commas and commas beat semicolons.
 */
export function detectDelimiter(text: string): string {
  const firstLine = text.split('\n', 1)[0] ?? '';
  const candidates: readonly string[] = ['\t', ',', ';'];
  let best = ',';
  let bestCount = 0;
  for (const delimiter of candidates) {
    const count = countDelimiter(firstLine, delimiter);
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

function splitDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === delimiter) {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field.replace(/\r$/, ''));
      rows.push(row);
      row = [];
      field = '';
    } else field += char;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.replace(/\r$/, ''));
    rows.push(row);
  }
  return rows.filter((candidate) => candidate.some((value) => value.trim().length > 0));
}

function filledCells(row: readonly string[]): number {
  let count = 0;
  for (const value of row) {
    if (value.trim().length > 0) count++;
  }
  return count;
}

/**
 * Index of the row that holds the column header for `'auto'` mode: the first
 * row with the most filled cells among the top rows. Report titles and date
 * lines are sparse, so the real header wins; ordinary tables decide on row one.
 */
export function headerRowIndex(grid: readonly (readonly string[])[]): number {
  const limit = Math.min(grid.length, AUTO_HEADER_SCAN);
  let best = 0;
  let bestCount = 0;
  for (let index = 0; index < limit; index++) {
    const count = filledCells(grid[index] ?? []);
    if (count > bestCount) {
      best = index;
      bestCount = count;
    }
  }
  return best;
}

function toTableData(grid: readonly (readonly string[])[], header: HeaderMode): TableData {
  if (grid.length === 0) return { headers: [], rows: [] };
  const width = grid.reduce((max, row) => Math.max(max, row.length), 0);
  if (header === false) {
    return {
      headers: Array.from({ length: width }, (_, index) => `列 ${index + 1}`),
      rows: grid,
    };
  }
  const index = header === 'auto' ? headerRowIndex(grid) : 0;
  const first = grid[index] ?? [];
  const headers = Array.from(
    { length: width },
    (_, column) => first[column]?.trim() || `列 ${column + 1}`,
  );
  // Rows above the header (report titles, dates) are real content: keep them.
  const rows = [...grid.slice(0, index), ...grid.slice(index + 1)];
  return { headers, rows };
}

async function readBytes(path: string): Promise<Result<Buffer, AppError>> {
  try {
    return ok(await readFile(path));
  } catch (cause) {
    return err(ioError(path, describe(cause)));
  }
}

/**
 * Read a tabular file into headers and rows of display strings.
 *
 * The format is decided by the file's content, not its name: an OLE2 or ZIP
 * container is parsed as a workbook (legacy `.xls`, `.xlsx`, `.xlsm`, `.xlsb`,
 * `.ods`), anything else is decoded as delimited text with encoding detection.
 * Unreadable input yields an error instead of garbage rows.
 */
export async function readTable(
  path: string,
  options: TableOptions = {},
): Promise<Result<TableData, AppError>> {
  const bytes = await readBytes(path);
  if (!bytes.ok) return bytes;
  const header = options.header ?? 'auto';

  const container = containerKind(bytes.value);
  if (container === 'dbf') {
    // A DBF always carries its own column names (the field descriptors), so the
    // first row is the header unless the caller explicitly disabled headers.
    const table = readDbf(path, bytes.value);
    if (!table.ok) return table;
    const sheet = table.value[0];
    if (!sheet) return err(parseError(`「${path}」中没有数据记录`));
    return ok(toTableData(sheet.rows, header === false ? false : true));
  }
  if (container) {
    const workbook = await readWorkbook(path, bytes.value);
    if (!workbook.ok) return workbook;
    const sheets = workbook.value.map((sheet) => sheet.name);
    const wanted = options.sheet ?? sheets[0];
    const sheet = workbook.value.find((candidate) => candidate.name === wanted);
    if (!sheet) {
      return err(parseError(`未找到工作表「${wanted ?? ''}」，可用工作表: ${sheets.join(', ')}`));
    }
    return ok({ ...toTableData(sheet.rows, header), sheets });
  }

  const text = decodeTextFile(path, bytes.value);
  if (!text.ok) return text;
  return ok(toTableData(splitDelimited(text.value, detectDelimiter(text.value)), header));
}

/** Names of the worksheets in a workbook; plain text tables report none. */
export async function listSheets(path: string): Promise<Result<readonly string[], AppError>> {
  const bytes = await readBytes(path);
  if (!bytes.ok) return bytes;
  if (containerKind(bytes.value) === null || containerKind(bytes.value) === 'dbf') {
    return ok([]);
  }
  const workbook = await readWorkbook(path, bytes.value);
  return workbook.ok ? ok(workbook.value.map((sheet) => sheet.name)) : workbook;
}

function numeric(value: string): number | null {
  const trimmed = value.trim().replace(/,/g, '');
  if (!/^[-+]?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(trimmed)) return null;
  return Number(trimmed);
}

function timestamp(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}([ T]\d{1,2}:\d{2}(:\d{2})?)?/.test(trimmed)) return null;
  const parsed = Date.parse(trimmed.replace(/\//g, '-'));
  return Number.isNaN(parsed) ? null : parsed;
}

function cellsEqual(left: string, right: string, options: TableOptions): boolean {
  if (left === right) return true;
  const leftNumber = numeric(left);
  const rightNumber = numeric(right);
  const numericTolerance = options.numericTolerance ?? 0;
  if (leftNumber !== null && rightNumber !== null && numericTolerance > 0) {
    return Math.abs(leftNumber - rightNumber) <= numericTolerance;
  }
  const leftDate = timestamp(left);
  const rightDate = timestamp(right);
  const dateTolerance = options.dateToleranceMs ?? 0;
  if (leftDate !== null && rightDate !== null && dateTolerance > 0) {
    return Math.abs(leftDate - rightDate) <= dateTolerance;
  }
  return false;
}

function rowKey(row: readonly string[], keys: readonly number[]): string {
  return keys.map((index) => row[index] ?? '').join('\u0000');
}

/** One aligned line of the comparison; a side is `undefined` when it is absent. */
export interface RowPair {
  readonly key: string;
  readonly left: readonly string[] | undefined;
  readonly right: readonly string[] | undefined;
}

/** Align rows by their position in each table. */
export function pairPositionally(
  left: readonly (readonly string[])[],
  right: readonly (readonly string[])[],
): RowPair[] {
  const pairs: RowPair[] = [];
  const count = Math.max(left.length, right.length);
  for (let index = 0; index < count; index++) {
    pairs.push({ key: String(index + 1), left: left[index], right: right[index] });
  }
  return pairs;
}

function groupByKey(
  rows: readonly (readonly string[])[],
  keys: readonly number[],
): Map<string, (readonly string[])[]> {
  const groups = new Map<string, (readonly string[])[]>();
  for (const row of rows) {
    const key = rowKey(row, keys);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/**
 * Align rows by key columns. Rows that share a key (including the empty key,
 * common for detail lines under a parent account) are matched in order of
 * appearance, so no row is ever dropped. Keys appear in first-seen order,
 * left table first, unless sorting is requested.
 */
export function pairByKey(
  left: readonly (readonly string[])[],
  right: readonly (readonly string[])[],
  keys: readonly number[],
  sort = false,
): RowPair[] {
  const leftGroups = groupByKey(left, keys);
  const rightGroups = groupByKey(right, keys);
  const allKeys = [...new Set([...leftGroups.keys(), ...rightGroups.keys()])];
  if (sort) allKeys.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  const pairs: RowPair[] = [];
  for (const key of allKeys) {
    const leftRows = leftGroups.get(key) ?? [];
    const rightRows = rightGroups.get(key) ?? [];
    const displayKey = key.split('\u0000').join(' | ');
    const count = Math.max(leftRows.length, rightRows.length);
    for (let index = 0; index < count; index++) {
      pairs.push({ key: displayKey, left: leftRows[index], right: rightRows[index] });
    }
  }
  return pairs;
}

function toTableRow(
  pair: RowPair,
  width: number,
  hidden: ReadonlySet<number>,
  options: TableOptions,
): TableRow {
  const { key, left, right } = pair;
  if (left && right) {
    const compared = compareRows(left, right, width, hidden, options);
    return {
      key,
      status: compared.changed ? 'modified' : 'equal',
      cells: compared.cells,
    };
  }
  if (left) {
    return {
      key,
      status: 'leftOnly',
      cells: Array.from({ length: width }, (_, column) => ({
        status: 'leftOnly' as const,
        left: left[column] ?? '',
        right: null,
      })),
    };
  }
  return {
    key,
    status: 'rightOnly',
    cells: Array.from({ length: width }, (_, column) => ({
      status: 'rightOnly' as const,
      left: null,
      right: right?.[column] ?? '',
    })),
  };
}

function maxWidth(rows: readonly (readonly string[])[]): number {
  return rows.reduce((max, row) => Math.max(max, row.length), 0);
}

function compareRows(
  left: readonly string[],
  right: readonly string[],
  width: number,
  hidden: ReadonlySet<number>,
  options: TableOptions,
): { cells: TableCell[]; changed: boolean } {
  const cells: TableCell[] = [];
  let changed = false;
  for (let column = 0; column < width; column++) {
    const leftValue = left[column] ?? '';
    const rightValue = right[column] ?? '';
    const equal = cellsEqual(leftValue, rightValue, options);
    const status: CellStatus = equal ? 'equal' : 'modified';
    if (!hidden.has(column) && status !== 'equal') changed = true;
    cells.push({ status, left: leftValue, right: rightValue });
  }
  return { cells, changed };
}

export async function compareTables(
  leftPath: string,
  rightPath: string,
  options: TableOptions = {},
): Promise<Result<TableComparison, AppError>> {
  const left = await readTable(leftPath, options);
  if (!left.ok) return left;
  const right = await readTable(rightPath, options);
  if (!right.ok) return right;
  const width = Math.max(
    maxWidth(left.value.rows),
    maxWidth(right.value.rows),
    left.value.headers.length,
  );
  const headers = Array.from(
    { length: width },
    (_, index) => left.value.headers[index] ?? right.value.headers[index] ?? `列 ${index + 1}`,
  );
  const hidden = new Set(options.hiddenColumns ?? []);
  const keys = options.keyColumns ?? [];
  const pairs =
    keys.length === 0
      ? pairPositionally(left.value.rows, right.value.rows)
      : pairByKey(left.value.rows, right.value.rows, keys, options.sort === true);
  const rows = pairs.map((pair) => toTableRow(pair, width, hidden, options));

  const summary = rows.reduce(
    (acc, row) => {
      acc[row.status] += 1;
      return acc;
    },
    { equal: 0, modified: 0, leftOnly: 0, rightOnly: 0 },
  );
  return ok({
    leftPath,
    rightPath,
    headers,
    hiddenColumns: [...hidden].sort((a, b) => a - b),
    rows,
    summary,
  });
}
