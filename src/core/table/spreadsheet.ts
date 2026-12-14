import type * as XLSX from '@e965/xlsx';
import { parseError, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import { isOleContainer, isZipContainer } from '../text/signatures.js';
import { isDbf } from './dbf.js';

/**
 * Spreadsheet workbook reader for container-based formats.
 *
 * - OLE2 compound documents: legacy `.xls` (BIFF8) and friends.
 * - ZIP containers: `.xlsx`, `.xlsm`, `.xlsb`, `.ods`.
 *
 * Cells are returned as the text Excel displays (numbers keep their thousands
 * separators, dates follow the cell format), which is exactly what a person
 * compares when eyeballing two exported reports.
 */

export type ContainerKind = 'ole' | 'zip' | 'dbf' | null;

export interface SheetGrid {
  readonly name: string;
  readonly rows: readonly (readonly string[])[];
}

/** Identify a structured tabular format by content; `null` means plain text. */
export function containerKind(bytes: Uint8Array): ContainerKind {
  if (isOleContainer(bytes)) return 'ole';
  if (isZipContainer(bytes)) return 'zip';
  if (isDbf(bytes)) return 'dbf';
  return null;
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Load the parser lazily so processes that never open a spreadsheet do not pay
 * for it, and so a missing optional parser surfaces as a normal application
 * error instead of a startup crash.
 */
async function loadParser(): Promise<typeof XLSX | null> {
  try {
    return await import('@e965/xlsx');
  } catch {
    return null;
  }
}

/** Parse workbook bytes into per-sheet grids of display strings. */
export async function readWorkbook(
  path: string,
  bytes: Uint8Array,
): Promise<Result<readonly SheetGrid[], AppError>> {
  const parser = await loadParser();
  if (!parser) {
    return err(parseError(`无法加载表格解析器，不能读取「${path}」`));
  }
  let workbook: XLSX.WorkBook;
  try {
    workbook = parser.read(Buffer.from(bytes), {
      type: 'buffer',
      cellDates: true,
      cellText: true,
      cellFormula: false,
    });
  } catch (cause) {
    return err(parseError(`「${path}」不是受支持的表格文件: ${describe(cause)}`));
  }
  const sheets: SheetGrid[] = [];
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) continue;
    let raw: unknown;
    try {
      raw = parser.utils.sheet_to_json(sheet, {
        header: 1,
        raw: false,
        defval: '',
        blankrows: true,
      });
    } catch (cause) {
      return err(parseError(`读取工作表「${name}」失败: ${describe(cause)}`));
    }
    if (!Array.isArray(raw)) continue;
    sheets.push({
      name,
      rows: raw.map((row) =>
        Array.isArray(row)
          ? row.map((cell: unknown) => (cell === null || cell === undefined ? '' : String(cell)))
          : [],
      ),
    });
  }
  if (sheets.length === 0) return err(parseError(`「${path}」中没有可读取的工作表`));
  return ok(sheets);
}
