import type { TextDecoder as NodeTextDecoder } from 'node:util';
import type { LineEndingStyle, TextProfile } from '../../domain/types.js';
import { parseError, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import { SIGNATURES, startsWith, startsWithHex } from './signatures.js';

/**
 * Text decoding with encoding detection.
 *
 * Decoding everything as UTF-8 silently produces mojibake for GBK/GB18030 files
 * (very common for files exported by Chinese business systems) and for UTF-16
 * files. Binary files decoded as text produce pure garbage. This module detects
 * the real encoding and refuses binary content with an explicit error instead of
 * returning unreadable text.
 */

export type TextEncoding = 'utf-8' | 'utf-16le' | 'utf-16be' | 'gb18030' | 'windows-1252';

/** How the first bytes were read, so callers can explain a refusal. */
export type ByteKind =
  { readonly type: 'text' } | { readonly type: 'binary'; readonly label: string };

const SAMPLE_SIZE = 8192;

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const UTF16LE_BOM = [0xff, 0xfe];
const UTF16BE_BOM = [0xfe, 0xff];

/**
 * Classify bytes as text or binary. Byte-order marks are text by definition
 * (UTF-16 text legitimately contains NUL bytes). Then known container/image
 * signatures are matched, and finally the NUL-byte rule is applied to a prefix
 * sample.
 */
export function classifyBytes(bytes: Uint8Array): ByteKind {
  if (
    startsWith(bytes, UTF8_BOM) ||
    startsWith(bytes, UTF16LE_BOM) ||
    startsWith(bytes, UTF16BE_BOM)
  ) {
    return { type: 'text' };
  }
  for (const [hex, label] of SIGNATURES) {
    if (startsWithHex(bytes, hex)) return { type: 'binary', label };
  }
  const limit = Math.min(bytes.length, SAMPLE_SIZE);
  for (let index = 0; index < limit; index++) {
    if (bytes[index] === 0) return { type: 'binary', label: '包含 NUL 字节的二进制内容' };
  }
  return { type: 'text' };
}

function decoderFor(encoding: TextEncoding): NodeTextDecoder | null {
  try {
    return new TextDecoder(encoding);
  } catch {
    // Builds without full ICU only support UTF-8 and UTF-16.
    return null;
  }
}

/**
 * Decide the encoding of text bytes (BOM already handled by the caller).
 *
 * - Valid UTF-8 wins: ASCII and UTF-8 files are never misdetected.
 * - Otherwise the high bytes must pair up as GBK/GB18030 (the encoding of most
 *   files exported by Chinese business systems); anything else is treated as a
 *   Windows-1252 family file (Western European text).
 */
export function detectEncoding(bytes: Uint8Array): TextEncoding {
  if (startsWith(bytes, UTF8_BOM)) return 'utf-8';
  if (startsWith(bytes, UTF16LE_BOM)) return 'utf-16le';
  if (startsWith(bytes, UTF16BE_BOM)) return 'utf-16be';
  return detectEncodingWithoutBom(bytes);
}

/**
 * Do the high bytes pair up the way GBK/GB18030 requires? A lead byte
 * (0x81-0xFE) must be followed by a trail byte (0x40-0xFE, not 0x7F), or by a
 * four-byte sequence. Single-byte encodings such as Windows-1252 break that
 * rule whenever an accented letter sits next to ASCII. A small number of
 * violations is tolerated so one damaged byte does not flip the whole file.
 */
function looksLikeGbk(bytes: Uint8Array): boolean {
  const limit = Math.min(bytes.length, SAMPLE_SIZE);
  let pairs = 0;
  let violations = 0;
  let index = 0;
  while (index < limit) {
    const lead = bytes[index] ?? 0;
    if (lead < 0x81 || lead === 0xff) {
      if (lead >= 0x80) violations++;
      index++;
      continue;
    }
    const second = index + 1 < limit ? (bytes[index + 1] ?? 0) : -1;
    const isGbkTrail = second >= 0x40 && second <= 0xfe && second !== 0x7f;
    const isGb18030Quad =
      second >= 0x30 &&
      second <= 0x39 &&
      index + 3 < limit &&
      (bytes[index + 2] ?? 0) >= 0x81 &&
      (bytes[index + 2] ?? 0) <= 0xfe &&
      (bytes[index + 3] ?? 0) >= 0x30 &&
      (bytes[index + 3] ?? 0) <= 0x39;
    if (isGb18030Quad) {
      pairs += 2;
      index += 4;
    } else if (isGbkTrail) {
      pairs++;
      index += 2;
    } else {
      violations++;
      index++;
    }
  }
  return pairs > 0 && violations <= Math.max(1, Math.floor(pairs / 10));
}

function detectEncodingWithoutBom(bytes: Uint8Array): TextEncoding {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return 'utf-8';
  } catch {
    // Not valid UTF-8; fall through to the legacy encodings.
  }
  return looksLikeGbk(bytes) ? 'gb18030' : 'windows-1252';
}

function decodeWith(encoding: TextEncoding, bytes: Uint8Array): string {
  const decoder = decoderFor(encoding);
  if (!decoder) return new TextDecoder().decode(bytes);
  // Node implements the WHATWG `fatal` flag; the util typings only list `stream`.
  const strict = { fatal: true } as unknown as { stream?: boolean };
  try {
    return decoder.decode(bytes, strict);
  } catch {
    // Truncated multi-byte sequence at the end of the file: decode leniently.
    return decoder.decode(bytes);
  }
}

/**
 * Decode text bytes using the detected encoding. The byte-order mark is
 * removed so it never leaks into the first line of a comparison.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  if (startsWith(bytes, UTF8_BOM)) return decodeWith('utf-8', bytes.subarray(3));
  if (startsWith(bytes, UTF16LE_BOM)) return decodeWith('utf-16le', bytes.subarray(2));
  if (startsWith(bytes, UTF16BE_BOM)) return decodeWith('utf-16be', bytes.subarray(2));
  return decodeWith(detectEncodingWithoutBom(bytes), bytes);
}

function baseName(path: string): string {
  const segments = path.split(/[\\/]/);
  return segments[segments.length - 1] || path;
}

/**
 * Read a file as text for the text viewers. Binary content is rejected with an
 * actionable message instead of being decoded into mojibake.
 */
export function decodeTextFile(path: string, bytes: Uint8Array): Result<string, AppError> {
  const kind = classifyBytes(bytes);
  if (kind.type === 'binary') {
    return err(
      parseError(
        `「${baseName(path)}」不是文本文件（${kind.label}），无法按文本对比。` +
          '请改用对应的查看器：表格、图片、压缩包或十六进制。',
      ),
    );
  }
  return ok(decodeText(bytes));
}

/**
 * Describe the form of a text input: encoding, byte-order mark, line endings,
 * size. Two files can differ in form alone (CRLF against LF, GBK against UTF-8)
 * while every character is the same, and a reader deserves to be told so
 * instead of hunting for a difference that is not in the text.
 */
export function inspectText(bytes: Uint8Array): TextProfile {
  const text = decodeText(bytes);
  const bom =
    startsWith(bytes, UTF8_BOM) || startsWith(bytes, UTF16LE_BOM) || startsWith(bytes, UTF16BE_BOM);
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 13) {
      if (text.charCodeAt(index + 1) === 10) {
        crlf++;
        index++;
      } else {
        cr++;
      }
    } else if (code === 10) {
      lf++;
    }
  }
  let lineEnding: LineEndingStyle = 'mixed';
  if (crlf + lf + cr === 0) lineEnding = 'none';
  else if (lf === 0 && cr === 0) lineEnding = 'CRLF';
  else if (crlf === 0 && cr === 0) lineEnding = 'LF';
  else if (crlf === 0 && lf === 0) lineEnding = 'CR';
  const trailingNewline = text.endsWith('\n') || text.endsWith('\r');
  const lineCount = text.length === 0 ? 0 : crlf + lf + cr + (trailingNewline ? 0 : 1);
  return {
    encoding: detectEncoding(bytes),
    bom,
    lineEnding,
    lineCount,
    trailingNewline,
    bytes: bytes.length,
  };
}
