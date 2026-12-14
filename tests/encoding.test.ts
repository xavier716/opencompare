import { describe, expect, it } from 'vitest';
import {
  classifyBytes,
  decodeText,
  decodeTextFile,
  detectEncoding,
} from '../src/core/text/encoding.js';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

describe('encoding detection', () => {
  it('recognises byte-order marks and plain UTF-8', () => {
    expect(detectEncoding(bytes(0xef, 0xbb, 0xbf, 0x61))).toBe('utf-8');
    expect(detectEncoding(bytes(0xff, 0xfe, 0x61, 0x00))).toBe('utf-16le');
    expect(detectEncoding(bytes(0xfe, 0xff, 0x00, 0x61))).toBe('utf-16be');
    expect(detectEncoding(bytes(0x61, 0x62, 0x0a))).toBe('utf-8');
    // 估 = E4 BC B0 in UTF-8.
    expect(detectEncoding(bytes(0xe4, 0xbc, 0xb0))).toBe('utf-8');
  });

  it('falls back to GB18030 for GBK text and Windows-1252 for Western text', () => {
    expect(detectEncoding(bytes(0xd6, 0xd0, 0xce, 0xc4))).toBe('gb18030');
    expect(detectEncoding(bytes(0xd6, 0xd0, 0xce, 0xc4, 0x31, 0x32, 0x33))).toBe('gb18030');
    // "café" in Windows-1252: a lone 0xE9 cannot pair up as a GBK trail byte.
    expect(detectEncoding(bytes(0x63, 0x61, 0x66, 0xe9))).toBe('windows-1252');
  });

  it('decodes every supported encoding and strips the byte-order mark', () => {
    expect(decodeText(bytes(0xef, 0xbb, 0xbf, 0x61, 0x62))).toBe('ab');
    expect(decodeText(bytes(0xff, 0xfe, 0x2d, 0x4e))).toBe('中');
    expect(decodeText(bytes(0xfe, 0xff, 0x4e, 0x2d))).toBe('中');
    expect(decodeText(bytes(0xd6, 0xd0, 0xce, 0xc4, 0xd0, 0xd0, 0xb1, 0xed))).toBe('中文行表');
    expect(decodeText(bytes(0x63, 0x61, 0x66, 0xe9))).toBe('café');
    expect(decodeText(new Uint8Array())).toBe('');
  });
});

describe('binary classification', () => {
  it('flags containers, images and NUL-prefixed content as binary', () => {
    const ole = bytes(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1);
    expect(classifyBytes(ole)).toEqual({
      type: 'binary',
      label: 'OLE 复合文档（旧版 Office .xls/.doc/.ppt）',
    });
    expect(classifyBytes(bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)).type).toBe('binary');
    expect(classifyBytes(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)).type).toBe(
      'binary',
    );
    expect(classifyBytes(bytes(0x25, 0x50, 0x44, 0x46, 0x2d))).toMatchObject({ type: 'binary' });
    expect(classifyBytes(bytes(0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x00)).type).toBe('binary');
  });

  it('treats UTF-16 text with a byte-order mark as text despite its NUL bytes', () => {
    const utf16 = bytes(0xff, 0xfe, 0x61, 0x00, 0x62, 0x00);
    expect(classifyBytes(utf16)).toEqual({ type: 'text' });
    expect(classifyBytes(bytes(0x31, 0x2e, 0x30, 0x0d, 0x0a))).toEqual({ type: 'text' });
    expect(classifyBytes(new Uint8Array())).toEqual({ type: 'text' });
  });
});

describe('decodeTextFile', () => {
  it('refuses binary input with an actionable message instead of mojibake', () => {
    const result = decodeTextFile('D:/data/report.xls', bytes(0xd0, 0xcf, 0x11, 0xe0, 0x00));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.kind).toBe('Parse');
    expect(result.error.message).toContain('report.xls');
    expect(result.error.message).toContain('不是文本文件');
  });

  it('returns decoded text for readable files', () => {
    const result = decodeTextFile('a.txt', bytes(0xd6, 0xd0, 0xce, 0xc4));
    expect(result).toEqual({ ok: true, value: '中文' });
  });
});
