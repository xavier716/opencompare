import { parseError, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import { decodeText } from '../text/encoding.js';
import type { SheetGrid } from './spreadsheet.js';

/**
 * xBase (dBASE III/IV, FoxPro, Visual FoxPro, Clipper) `.dbf` reader.
 *
 * Layout (all integers little-endian):
 * - 32-byte file header: version, last-update date, record count, header size,
 *   record size.
 * - 32-byte field descriptors, terminated by `0x0D`. Visual FoxPro appends a
 *   263-byte backlink block after the terminator.
 * - Fixed-size records, each starting with a deletion flag (`0x20` live,
 *   `0x2A` deleted), ending with an `0x1A` marker.
 *
 * The header is validated structurally (sizes consistent with the field list,
 * known field types, printable names) before a file is accepted, so ordinary
 * text or other binaries are never mistaken for a DBF.
 */

const FILE_HEADER_SIZE = 32;
const FIELD_DESCRIPTOR_SIZE = 32;
const DESCRIPTOR_TERMINATOR = 0x0d;
const VFP_BACKLINK_SIZE = 263;
const EOF_MARKER = 0x1a;
const RECORD_LIVE = 0x20;

/** Version bytes that use the xBase field-descriptor layout. */
const KNOWN_VERSIONS: ReadonlySet<number> = new Set([
  0x03, 0x04, 0x05, 0x07, 0x30, 0x31, 0x32, 0x43, 0x63, 0x7b, 0x83, 0x8b, 0x8e, 0xf5, 0xfa, 0xfb,
]);

/** Field types whose values are stored as plain text inside the record. */
const TEXT_TYPES: ReadonlySet<string> = new Set(['C', 'N', 'F', 'D', 'L', 'M', 'G', 'Q', 'V']);
const INT_TYPES: ReadonlySet<string> = new Set(['I']);
const DOUBLE_TYPES: ReadonlySet<string> = new Set(['B', 'O']);
const CURRENCY_TYPES: ReadonlySet<string> = new Set(['Y']);
const DATETIME_TYPES: ReadonlySet<string> = new Set(['T', '@']);
const VALID_TYPES: ReadonlySet<string> = new Set([
  ...TEXT_TYPES,
  ...INT_TYPES,
  ...DOUBLE_TYPES,
  ...CURRENCY_TYPES,
  ...DATETIME_TYPES,
]);

/** Fixed byte lengths the spec prescribes for binary field types. */
const FIXED_LENGTHS: ReadonlyMap<string, number> = new Map([
  ['D', 8],
  ['L', 1],
  ['I', 4],
  ['B', 8],
  ['O', 8],
  ['Y', 8],
  ['T', 8],
  ['@', 8],
]);

/** Visual FoxPro stores dates as days since 0001-01-01 (proleptic Gregorian). */
const VFP_EPOCH_MS = Date.UTC(2000, 0, 1) - 730_119 * 86_400_000;
const DAY_MS = 86_400_000;

interface DbfField {
  readonly name: string;
  readonly type: string;
  readonly length: number;
  readonly offset: number;
}

interface DbfHeader {
  readonly fields: readonly DbfField[];
  readonly recordCount: number;
  readonly recordSize: number;
  readonly dataOffset: number;
}

function isPrintable(byte: number | undefined): boolean {
  return byte !== undefined && byte >= 0x20 && byte !== 0x7f;
}

function isBlank(bytes: Uint8Array): boolean {
  for (const byte of bytes) {
    if (byte !== 0x20 && byte !== 0) return false;
  }
  return true;
}

function parseHeader(bytes: Uint8Array): Result<DbfHeader, string> {
  if (bytes.length < FILE_HEADER_SIZE + 1) return err('文件过短');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (!KNOWN_VERSIONS.has(bytes[0]!)) return err('不是 xBase 版本');

  const recordCount = view.getUint32(4, true);
  const headerSize = view.getUint16(8, true);
  const recordSize = view.getUint16(10, true);
  if (headerSize < FILE_HEADER_SIZE + 1 || headerSize > bytes.length) return err('文件头长度非法');
  if (recordSize < 1) return err('记录长度非法');

  // Two header shapes exist; accept whichever is internally consistent.
  let terminator = -1;
  if ((headerSize - FILE_HEADER_SIZE - 1) % FIELD_DESCRIPTOR_SIZE === 0) {
    terminator = headerSize - 1;
  } else if (
    (headerSize - FILE_HEADER_SIZE - 1 - VFP_BACKLINK_SIZE) % FIELD_DESCRIPTOR_SIZE === 0 &&
    headerSize >= FILE_HEADER_SIZE + 1 + VFP_BACKLINK_SIZE
  ) {
    terminator = headerSize - 1 - VFP_BACKLINK_SIZE;
  }
  if (terminator < 0 || bytes[terminator] !== DESCRIPTOR_TERMINATOR) return err('缺少字段终止符');

  const fieldCount = Math.floor((terminator - FILE_HEADER_SIZE) / FIELD_DESCRIPTOR_SIZE);
  if (fieldCount < 1) return err('没有字段');
  const fields: DbfField[] = [];
  let offset = 1; // deletion flag
  for (let index = 0; index < fieldCount; index++) {
    const base = FILE_HEADER_SIZE + index * FIELD_DESCRIPTOR_SIZE;
    if (bytes[base] === DESCRIPTOR_TERMINATOR) return err('字段数量与文件头不一致');
    if (!isPrintable(bytes[base]) || bytes[base] === 0x20) return err('字段名非法');
    let nameEnd = base;
    while (nameEnd < base + 11 && nameEnd < terminator && bytes[nameEnd] !== 0) nameEnd++;
    for (let position = base; position < nameEnd; position++) {
      if (!isPrintable(bytes[position])) return err('字段名非法');
    }
    const type = String.fromCharCode(bytes[base + 11] ?? 0);
    const length = bytes[base + 16] ?? 0;
    if (!VALID_TYPES.has(type)) return err(`不支持的字段类型 ${type}`);
    const fixed = FIXED_LENGTHS.get(type);
    if (length < 1 || (fixed !== undefined && length !== fixed)) return err('字段长度非法');
    // Field names may be written in the file's legacy encoding (FoxPro allows
    // non-ASCII identifiers), so decode them the same way as character data.
    const name = decodeText(bytes.subarray(base, nameEnd)).replace(/\s+$/, '');
    if (name.length === 0) return err('字段名为空');
    fields.push({ name, type, length, offset });
    offset += length;
  }
  if (offset !== recordSize) return err('记录长度与字段长度之和不符');
  return ok({ fields, recordCount, recordSize, dataOffset: headerSize });
}

/** Structural check: are these bytes an xBase table? */
export function isDbf(bytes: Uint8Array): boolean {
  return parseHeader(bytes).ok;
}

function pad(value: number, size: number): string {
  return String(value).padStart(size, '0');
}

function formatDateTime(days: number, milliseconds: number): string {
  if (days <= 0) return '';
  const date = new Date(VFP_EPOCH_MS + (days - 1) * DAY_MS);
  const day = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1, 2)}-${pad(date.getUTCDate(), 2)}`;
  if (milliseconds <= 0) return day;
  const time = new Date(milliseconds);
  return `${day} ${pad(time.getUTCHours(), 2)}:${pad(time.getUTCMinutes(), 2)}:${pad(time.getUTCSeconds(), 2)}`;
}

function logical(raw: string): string {
  const value = raw.trim();
  if (/^[TtYy]$/.test(value)) return 'T';
  if (/^[FfNn]$/.test(value)) return 'F';
  return value;
}

function renderField(record: Uint8Array, field: DbfField): string {
  const start = field.offset;
  const raw = record.subarray(start, start + field.length);
  const view = new DataView(record.buffer, record.byteOffset, record.byteLength);
  if (INT_TYPES.has(field.type) || DOUBLE_TYPES.has(field.type) || CURRENCY_TYPES.has(field.type)) {
    if (isBlank(raw)) return '';
    if (INT_TYPES.has(field.type)) return String(view.getInt32(start, true));
    if (CURRENCY_TYPES.has(field.type)) {
      const scaled = view.getBigInt64(start, true);
      const negative = scaled < 0n;
      const magnitude = (negative ? -scaled : scaled).toString().padStart(5, '0');
      const text = `${magnitude.slice(0, -4)}.${magnitude.slice(-4)}`;
      return negative && scaled !== 0n ? `-${text}` : text;
    }
    const value = view.getFloat64(start, true);
    return Number.isFinite(value) ? String(value) : '';
  }
  if (DATETIME_TYPES.has(field.type)) {
    if (isBlank(raw) || raw.every((byte) => byte === 0)) return '';
    return formatDateTime(view.getUint32(start, true), view.getUint32(start + 4, true));
  }
  // Text-like storage. Character fields carry the file's legacy encoding.
  const text = field.type === 'C' ? decodeText(raw) : Buffer.from(raw).toString('latin1');
  const trimmed = text.replace(/\0+$/, '').trim();
  if (field.type === 'D') {
    return /^\d{8}$/.test(trimmed)
      ? `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`
      : trimmed;
  }
  if (field.type === 'L') return logical(trimmed);
  if (field.type === 'M' || field.type === 'G') return trimmed.length > 0 ? '(memo)' : '';
  return trimmed;
}

/** Parse a DBF table into a single sheet of display strings. */
export function readDbf(path: string, bytes: Uint8Array): Result<readonly SheetGrid[], AppError> {
  const header = parseHeader(bytes);
  if (!header.ok) {
    return err(parseError(`「${path}」不是有效的 DBF 文件: ${header.error}`));
  }
  const { fields, recordCount, recordSize, dataOffset } = header.value;
  const rows: string[][] = [];
  const available = Math.floor((bytes.length - dataOffset) / recordSize);
  const count = Math.min(recordCount, available);
  for (let index = 0; index < count; index++) {
    const offset = dataOffset + index * recordSize;
    const flag = bytes[offset];
    if (flag === EOF_MARKER) break;
    if (flag !== RECORD_LIVE) continue; // deleted records are not shown
    const record = bytes.subarray(offset, offset + recordSize);
    rows.push(fields.map((field) => renderField(record, field)));
  }
  const name =
    path
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.dbf$/i, '') || 'DBF';
  // Field descriptors are the column header; records follow as data rows.
  return ok([{ name, rows: [fields.map((field) => field.name), ...rows] }]);
}
