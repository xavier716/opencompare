import { parseError, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';

/**
 * Structural comparison of JSON.
 *
 * A JSON document is a tree, not a list of lines. Comparing two of them as
 * text reports every reordered key and every re-indented block as a change,
 * which buries the one value that really changed. This module parses both
 * documents into trees and writes each leaf as one line, `path = value`, in a
 * canonical order. The ordinary line comparison then sees only the leaves
 * that really differ.
 */

export type JsonNode =
  | { readonly type: 'object'; readonly entries: readonly (readonly [string, JsonNode])[] }
  | { readonly type: 'array'; readonly items: readonly JsonNode[] }
  | { readonly type: 'scalar'; readonly raw: string };

/** Deepest nesting accepted, so a hostile input cannot exhaust the stack. */
const MAX_DEPTH = 400;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

class Cursor {
  readonly text: string;
  index = 0;

  constructor(text: string) {
    this.text = text;
  }

  skipSpace(): void {
    while (this.index < this.text.length) {
      const code = this.text.charCodeAt(this.index);
      if (code === 32 || code === 9 || code === 10 || code === 13) this.index++;
      else break;
    }
  }

  peek(): string {
    return this.text[this.index] ?? '';
  }

  take(expected: string): boolean {
    if (this.text.startsWith(expected, this.index)) {
      this.index += expected.length;
      return true;
    }
    return false;
  }

  fail(message: string): AppError {
    const line = this.text.slice(0, this.index).split('\n').length;
    return parseError(`JSON 第 ${line} 行第 ${this.index + 1} 列：${message}`);
  }
}

function parseString(cursor: Cursor): Result<string, AppError> {
  // The opening quote has been checked by the caller.
  cursor.index++;
  let value = '';
  while (cursor.index < cursor.text.length) {
    const char = cursor.text[cursor.index] as string;
    if (char === '"') {
      cursor.index++;
      return ok(value);
    }
    if (char === '\\') {
      const next = cursor.text[cursor.index + 1] ?? '';
      cursor.index += 2;
      switch (next) {
        case 'n':
          value += '\n';
          break;
        case 't':
          value += '\t';
          break;
        case 'r':
          value += '\r';
          break;
        case 'b':
          value += '\b';
          break;
        case 'f':
          value += '\f';
          break;
        case 'u': {
          const hex = cursor.text.slice(cursor.index, cursor.index + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return err(cursor.fail('unicode 转义不完整'));
          value += String.fromCharCode(Number.parseInt(hex, 16));
          cursor.index += 4;
          break;
        }
        case '':
          return err(cursor.fail('字符串没有结束'));
        default:
          value += next;
      }
      continue;
    }
    value += char;
    cursor.index++;
  }
  return err(cursor.fail('字符串没有结束'));
}

function parseValue(cursor: Cursor, depth: number): Result<JsonNode, AppError> {
  if (depth > MAX_DEPTH) return err(parseError(`JSON 嵌套超过 ${MAX_DEPTH} 层，无法按结构比较`));
  cursor.skipSpace();
  const char = cursor.peek();
  if (char === '"') {
    const string = parseString(cursor);
    return string.ok ? ok({ type: 'scalar', raw: JSON.stringify(string.value) }) : string;
  }
  if (char === '{') {
    cursor.index++;
    const entries: (readonly [string, JsonNode])[] = [];
    cursor.skipSpace();
    if (cursor.take('}')) return ok({ type: 'object', entries });
    for (;;) {
      cursor.skipSpace();
      if (cursor.peek() !== '"') return err(cursor.fail('对象的键必须是字符串'));
      const key = parseString(cursor);
      if (!key.ok) return key;
      cursor.skipSpace();
      if (!cursor.take(':')) return err(cursor.fail('对象的键后面缺少冒号'));
      const value = parseValue(cursor, depth + 1);
      if (!value.ok) return value;
      entries.push([key.value, value.value]);
      cursor.skipSpace();
      if (cursor.take(',')) continue;
      if (cursor.take('}')) break;
      return err(cursor.fail('对象缺少逗号或右花括号'));
    }
    return ok({ type: 'object', entries });
  }
  if (char === '[') {
    cursor.index++;
    const items: JsonNode[] = [];
    cursor.skipSpace();
    if (cursor.take(']')) return ok({ type: 'array', items });
    for (;;) {
      const value = parseValue(cursor, depth + 1);
      if (!value.ok) return value;
      items.push(value.value);
      cursor.skipSpace();
      if (cursor.take(',')) continue;
      if (cursor.take(']')) break;
      return err(cursor.fail('数组缺少逗号或右方括号'));
    }
    return ok({ type: 'array', items });
  }
  for (const literal of ['true', 'false', 'null']) {
    if (cursor.take(literal)) return ok({ type: 'scalar', raw: literal });
  }
  const start = cursor.index;
  while (/[0-9.eE+-]/.test(cursor.peek())) cursor.index++;
  if (cursor.index === start) return err(cursor.fail('无法识别的字符'));
  const raw = cursor.text.slice(start, cursor.index);
  if (!/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?$/.test(raw)) {
    return err(cursor.fail(`不是合法的数字：${raw}`));
  }
  return ok({ type: 'scalar', raw });
}

/** Parse a JSON document into a tree that keeps the order of every key. */
export function parseJson(text: string): Result<JsonNode, AppError> {
  const cursor = new Cursor(text);
  const value = parseValue(cursor, 0);
  if (!value.ok) return value;
  cursor.skipSpace();
  if (cursor.index !== cursor.text.length) return err(cursor.fail('文档结尾之后还有内容'));
  return value;
}

/** Cheap check for choosing a viewer before anything is parsed. */
export function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  return (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  );
}

export interface StructureOptions {
  /** `semantic` ignores the order of keys inside an object; `ordered` does not. */
  readonly mode: 'semantic' | 'ordered';
  /** Align the objects of an array by this field instead of by position. */
  readonly arrayKey?: string;
}

function childPath(path: string, key: string): string {
  return IDENTIFIER.test(key) ? `${path}.${key}` : `${path}["${key}"]`;
}

function arrayItemPath(
  path: string,
  node: JsonNode,
  index: number,
  options: StructureOptions,
): string {
  const arrayKey = options.arrayKey;
  if (arrayKey !== undefined && node.type === 'object') {
    const entry = node.entries.find(([key]) => key === arrayKey);
    // `$[id=42]` rather than `$[3]`: the row keeps its identity when rows
    // are inserted or removed above it.
    if (entry && entry[1].type === 'scalar')
      return `${path}[${arrayKey}=${(entry[1] as { raw: string }).raw}]`;
  }
  return `${path}[${index}]`;
}

/** Write every leaf of the tree as one `path = value` line, in canonical order. */
export function flattenJson(root: JsonNode, options: StructureOptions): string[] {
  const lines: string[] = [];
  const walk = (node: JsonNode, path: string): void => {
    switch (node.type) {
      case 'scalar':
        lines.push(`${path} = ${node.raw}`);
        return;
      case 'array': {
        if (node.items.length === 0) {
          lines.push(`${path} = []`);
          return;
        }
        node.items.forEach((item, index) => {
          walk(item, arrayItemPath(path, item, index, options));
        });
        return;
      }
      case 'object': {
        if (node.entries.length === 0) {
          lines.push(`${path} = {}`);
          return;
        }
        const entries =
          options.mode === 'semantic'
            ? [...node.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            : node.entries;
        for (const [key, value] of entries) {
          const child = childPath(path, key);
          if (value.type === 'scalar') lines.push(`${child} = ${value.raw}`);
          else walk(value, child);
        }
      }
    }
  };
  walk(root, '$');
  return lines;
}

/** Parse a document and write it out as comparable lines. */
export function structuredJson(
  text: string,
  options: StructureOptions,
): Result<readonly string[], AppError> {
  const parsed = parseJson(text);
  if (!parsed.ok) return parsed;
  return ok(flattenJson(parsed.value, options));
}
