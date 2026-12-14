/**
 * Light syntax highlighting, one line at a time.
 *
 * The purpose is orientation, not correctness: a reader should tell a comment
 * from a string from a number at a glance, so a change in a configuration file
 * stands out from the structure around it. Lines are tokenised on their own, so
 * a block comment or a multi-line string is only recognised from its second row
 * as plain text. Nothing here is allowed to alter the text, only to wrap parts
 * of it in spans, and a line that is cut off by the token limit keeps its
 * remaining characters verbatim as plain text.
 */

import type { IntraSegment } from '../domain/types';

export type TokenKind =
  | 'comment'
  | 'string'
  | 'number'
  | 'keyword'
  | 'literal'
  | 'key'
  | 'tag'
  | 'attr'
  | 'path'
  | 'plain';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
}

/** Families of languages whose lines are tokenised the same way. */
export type Syntax = 'slash' | 'hash' | 'markup' | 'json' | 'plain';

const SLASH_EXTENSIONS = new Set([
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'mts',
  'cts',
  'tsx',
  'c',
  'h',
  'cc',
  'cpp',
  'hpp',
  'cs',
  'java',
  'go',
  'rs',
  'css',
  'scss',
  'less',
  'swift',
  'kt',
  'kts',
  'scala',
  'dart',
  'php',
  'php3',
  'php4',
  'php5',
  'phtml',
  'groovy',
  'sql',
  'gradle',
]);
const HASH_EXTENSIONS = new Set([
  'py',
  'pyw',
  'sh',
  'bash',
  'zsh',
  'fish',
  'yaml',
  'yml',
  'toml',
  'ini',
  'cfg',
  'conf',
  'config',
  'env',
  'r',
  'rb',
  'pl',
  'pm',
  'lua',
  'mak',
  'mk',
  'cmake',
  'tf',
  'tfvars',
  'properties',
  'gitignore',
  'editorconfig',
]);
const MARKUP_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'xml', 'svg', 'vue', 'shtml']);
const JSON_EXTENSIONS = new Set(['json', 'jsonc', 'json5', 'geojson', 'jsonl', 'webmanifest']);

const SLASH_KEYWORDS = words(
  'const let var function return if else for while do class extends new import export from default async await ' +
    'try catch finally throw switch case break continue typeof instanceof in of void this super yield ' +
    'delete static get set interface type enum implements namespace using struct fn mut pub use mod match ' +
    'impl trait def package public private protected final int float double char bool boolean string ' +
    'long short unsigned signed void',
);
const HASH_KEYWORDS = words(
  'def class if elif else for while return import from as with try except finally raise lambda pass ' +
    'break continue yield async await let fn match case end elif include load require module print ' +
    'true false null none',
);
const LITERALS = new Set([
  'true',
  'false',
  'null',
  'undefined',
  'None',
  'True',
  'False',
  'NaN',
  'Infinity',
]);

function words(text: string): Set<string> {
  return new Set(text.split(/\s+/).filter((word) => word.length > 0));
}

/** The tokeniser family for a file name, from its extension. */
export function syntaxForFileName(name: string): Syntax {
  const lower = name.toLowerCase();
  const dot = lower.lastIndexOf('.');
  const extension = dot < 0 ? lower : lower.slice(dot + 1);
  if (SLASH_EXTENSIONS.has(extension)) return 'slash';
  if (HASH_EXTENSIONS.has(extension)) return 'hash';
  if (MARKUP_EXTENSIONS.has(extension)) return 'markup';
  if (JSON_EXTENSIONS.has(extension)) return 'json';
  return 'plain';
}

const IDENTIFIER = /[A-Za-z_$][\w$]*/y;
const NUMBER = /\b(?:0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)\b/y;
const STRING = /"(?:[^"\\]|\\[\s\S])*"?|'(?:[^'\\]|\\[\s\S])*'?|`(?:[^`\\]|\\[\s\S])*`?/y;
const LINE_COMMENT_SLASH = /\/\/.*/y;
const LINE_COMMENT_HASH = /#.*/y;
const MARKUP_COMMENT = /<!--.*?(?:-->|$)/y;
const TAG_OPEN = /<\/?[A-Za-z][\w:.-]*/y;
const TAG_CLOSE = /\/?>|<\/[A-Za-z][\w:.-]*/y;
const ATTRIBUTE = /[A-Za-z_:@#][\w:.-]*(?=\s*=)/y;
const JSON_LITERAL = /true\b|false\b|null\b/y;

/** Tokens per line above which the rest of the line stays plain text. */
const TOKEN_LIMIT = 600;

/**
 * What `pattern` matches at the very start of `text`, or undefined.
 *
 * The patterns are sticky, and a sticky pattern remembers where its last
 * match ended. It is rewound here every time: started from that remembered
 * place instead, a later call would match in the middle of the text, and the
 * characters before it would never be emitted. The text shown must always be
 * the text that was read.
 */
function atStart(pattern: RegExp, text: string): string | undefined {
  pattern.lastIndex = 0;
  return pattern.exec(text)?.[0];
}

function word(kind: Set<string>, text: string): TokenKind {
  if (LITERALS.has(text)) return 'literal';
  return kind.has(text) ? 'keyword' : 'plain';
}

function tokenizeCode(line: string, keywords: Set<string>, comment: RegExp): Token[] | null {
  const tokens: Token[] = [];
  let plain = '';
  let index = 0;
  const flush = (): void => {
    if (plain.length > 0) {
      tokens.push({ kind: 'plain', text: plain });
      plain = '';
    }
  };
  const push = (kind: TokenKind, text: string): void => {
    flush();
    tokens.push({ kind, text });
  };
  while (index < line.length) {
    if (tokens.length >= TOKEN_LIMIT) break;
    const rest = line.slice(index);
    const matched =
      matchAt(comment, rest, keywords) ??
      matchAt(STRING, rest, keywords) ??
      matchAt(NUMBER, rest, keywords) ??
      matchAt(IDENTIFIER, rest, keywords);
    if (matched === null) {
      plain += line[index];
      index += 1;
      continue;
    }
    const { kind, text } = matched;
    if (kind === 'plain') plain += text;
    else push(kind, text);
    index += text.length;
  }
  flush();
  if (index < line.length) tokens.push({ kind: 'plain', text: line.slice(index) });
  return tokens.some((token) => token.kind !== 'plain') ? tokens : null;
}

function matchAt(
  pattern: RegExp,
  rest: string,
  keywords: Set<string>,
): { readonly kind: TokenKind; readonly text: string } | null {
  const found = atStart(pattern, rest);
  if (found === undefined) return null;
  if (pattern === NUMBER) return { kind: 'number', text: found };
  if (pattern === STRING) return { kind: 'string', text: found };
  if (pattern === IDENTIFIER) return { kind: word(keywords, found), text: found };
  return { kind: 'comment', text: found };
}

function tokenizeMarkup(line: string): Token[] | null {
  const tokens: Token[] = [];
  let plain = '';
  let index = 0;
  let inTag = false;
  const flush = (): void => {
    if (plain.length > 0) {
      tokens.push({ kind: 'plain', text: plain });
      plain = '';
    }
  };
  while (index < line.length && tokens.length < TOKEN_LIMIT) {
    const rest = line.slice(index);
    if (!inTag) {
      const comment = atStart(MARKUP_COMMENT, rest);
      if (comment !== undefined) {
        flush();
        tokens.push({ kind: 'comment', text: comment });
        index += comment.length;
        continue;
      }
      const open = atStart(TAG_OPEN, rest);
      if (open !== undefined) {
        flush();
        tokens.push({ kind: 'tag', text: open });
        index += open.length;
        inTag = !open.startsWith('</') && !open.endsWith('>');
        continue;
      }
      plain += line[index];
      index += 1;
      continue;
    }
    const attribute = atStart(ATTRIBUTE, rest);
    if (attribute !== undefined) {
      flush();
      tokens.push({ kind: 'attr', text: attribute });
      index += attribute.length;
      continue;
    }
    const string = atStart(STRING, rest);
    if (string !== undefined) {
      flush();
      tokens.push({ kind: 'string', text: string });
      index += string.length;
      continue;
    }
    const close = atStart(TAG_CLOSE, rest);
    if (close !== undefined) {
      flush();
      tokens.push({ kind: 'tag', text: close });
      index += close.length;
      inTag = false;
      continue;
    }
    plain += line[index];
    index += 1;
  }
  flush();
  if (index < line.length) tokens.push({ kind: 'plain', text: line.slice(index) });
  return tokens.some((token) => token.kind !== 'plain') ? tokens : null;
}

function tokenizeJson(line: string): Token[] | null {
  const tokens: Token[] = [];
  let plain = '';
  let index = 0;
  const flush = (): void => {
    if (plain.length > 0) {
      tokens.push({ kind: 'plain', text: plain });
      plain = '';
    }
  };
  while (index < line.length && tokens.length < TOKEN_LIMIT) {
    const rest = line.slice(index);
    const string = atStart(STRING, rest);
    if (string !== undefined) {
      flush();
      // A string followed by a colon is a key.
      tokens.push({
        kind: /^\s*:/.test(line.slice(index + string.length)) ? 'key' : 'string',
        text: string,
      });
      index += string.length;
      continue;
    }
    const number = atStart(NUMBER, rest);
    if (number !== undefined) {
      flush();
      tokens.push({ kind: 'number', text: number });
      index += number.length;
      continue;
    }
    const literal = atStart(JSON_LITERAL, rest);
    if (literal !== undefined) {
      flush();
      tokens.push({ kind: 'literal', text: literal });
      index += literal.length;
      continue;
    }
    plain += line[index];
    index += 1;
  }
  flush();
  if (index < line.length) tokens.push({ kind: 'plain', text: line.slice(index) });
  return tokens.some((token) => token.kind !== 'plain') ? tokens : null;
}

/**
 * Split a line into coloured parts, or return null when nothing in it would
 * be coloured. The concatenation of the tokens is always the original line.
 */
export function tokenizeLine(line: string, syntax: Syntax): Token[] | null {
  if (syntax === 'plain' || line.length > 4000) return null;
  if (line.length === 0) return null;
  switch (syntax) {
    case 'slash':
      return tokenizeCode(line, SLASH_KEYWORDS, LINE_COMMENT_SLASH);
    case 'hash':
      return tokenizeCode(line, HASH_KEYWORDS, LINE_COMMENT_HASH);
    case 'markup':
      return tokenizeMarkup(line);
    case 'json':
      return tokenizeJson(line);
    default:
      return null;
  }
}

export interface PaintedSpan {
  readonly kind: TokenKind;
  readonly text: string;
  /** True for characters that differ from the other side. */
  readonly changed: boolean;
}

/**
 * Colour tokens and intra-line changes at once, so a changed line reads with
 * the same colours as the lines around it.
 *
 * `segments` is the alignment of both sides: text they share, text only the
 * left line has, text only the right one has. Each side shows the shared text
 * and its own, never the other side's. Every character of this side's line
 * keeps its token and its "differs / same" verdict.
 *
 * The text shown is always the text that was read: should the segments fail
 * to add up to `line`, the line is shown whole and unmarked instead of a
 * reconstruction that cannot be trusted.
 */
export function intersectTokens(
  line: string,
  tokens: readonly Token[] | null,
  segments: readonly IntraSegment[],
  side: 'left' | 'right',
): PaintedSpan[] {
  const own = side === 'left' ? 'delete' : 'insert';
  const spans: PaintedSpan[] = [];
  const push = (kind: TokenKind, text: string, changed: boolean): void => {
    if (text.length === 0) return;
    const last = spans[spans.length - 1];
    if (last && last.kind === kind && last.changed === changed) {
      spans[spans.length - 1] = { kind, text: last.text + text, changed };
      return;
    }
    spans.push({ kind, text, changed });
  };
  // Tokens cover this side's line; walk them alongside the segments of this
  // side, taking from whichever runs out first.
  let tokenIndex = 0;
  let tokenOffset = 0;
  for (const segment of segments) {
    // The other side's text has no characters on this line and takes no tokens.
    if (segment.kind !== 'equal' && segment.kind !== own) continue;
    const changed = segment.kind === own;
    let used = 0;
    while (used < segment.text.length) {
      const token = tokens?.[tokenIndex];
      if (token === undefined) {
        push('plain', segment.text.slice(used), changed);
        break;
      }
      const take = Math.min(token.text.length - tokenOffset, segment.text.length - used);
      push(token.kind, token.text.slice(tokenOffset, tokenOffset + take), changed);
      tokenOffset += take;
      used += take;
      if (tokenOffset >= token.text.length) {
        tokenIndex += 1;
        tokenOffset = 0;
      }
    }
  }
  if (spans.reduce((length, span) => length + span.text.length, 0) !== line.length) {
    // Not a reconstruction of the line: show the line itself, unmarked.
    return [{ kind: 'plain', text: line, changed: false }];
  }
  return spans;
}

/** `path` and `value` of a `path = value` row of the structured view. */
export function splitStructured(line: string): { readonly path: string; readonly value: string } {
  const separator = line.indexOf(' = ');
  if (separator < 0) return { path: line, value: '' };
  return { path: line.slice(0, separator), value: line.slice(separator + 3) };
}

/** Nesting depth of a path such as `$.users[0].name`, for indenting the structured view. */
export function pathDepth(path: string): number {
  let depth = 0;
  for (const character of path) {
    if (character === '.' || character === '[') depth += 1;
  }
  return depth;
}
