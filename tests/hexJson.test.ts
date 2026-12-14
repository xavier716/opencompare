import { describe, expect, it } from 'vitest';
import { diffBinary } from '../src/core/diff/binaryDiff.js';
import {
  firstDifference,
  HEX_ROW_BYTES,
  hexWindow,
  nextDifference,
  previousDifference,
  rowCountOf,
} from '../src/core/diff/hexView.js';
import { diffText } from '../src/core/diff/textDiff.js';
import { compileRules, defaultComparisonRules } from '../src/domain/rules.js';
import {
  flattenJson,
  looksLikeJson,
  parseJson,
  structuredJson,
} from '../src/core/structured/jsonStructure.js';

function bytes(...values: number[]): Uint8Array {
  return new Uint8Array(values);
}

function filled(length: number, value: number, patch: [number, number][] = []): Uint8Array {
  const array = new Uint8Array(length).fill(value);
  for (const [index, replacement] of patch) array[index] = replacement;
  return array;
}

describe('hex window over the whole file', () => {
  it('serves any window of a large file, not only its first kilobytes', () => {
    const left = filled(300_000, 1);
    const right = filled(300_000, 1, [[290_000, 9]]);
    const rows = hexWindow(left, right, 289_984, 32);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.offset).toBe(289_984);
    expect(rows[0]?.status).toBe('equal');
    expect(rows[1]?.status).toBe('modified');
  });

  it('aligns a window that starts in the middle of a row', () => {
    const rows = hexWindow(bytes(1, 2, 3), bytes(1, 2, 4), 5, 16);
    expect(rows[0]?.offset).toBe(0);
  });

  it('stops at the end of the longer file', () => {
    expect(hexWindow(bytes(1), bytes(1, 2, 3), 0, 1_000)).toHaveLength(1);
    expect(rowCountOf(17, 40)).toBe(3);
  });

  it('pads the shorter side with an empty row rather than shifting', () => {
    const rows = hexWindow(bytes(1), new Uint8Array(HEX_ROW_BYTES * 2).fill(7), 16, 16);
    expect(rows[0]?.left).toBe('');
    expect(rows[0]?.right.split(' ')).toHaveLength(16);
  });

  it('finds the first differing byte', () => {
    expect(firstDifference(bytes(1, 2, 3), bytes(1, 2, 3))).toBe(-1);
    expect(firstDifference(bytes(1, 2, 3), bytes(1, 9, 3))).toBe(1);
    expect(firstDifference(bytes(1, 2), bytes(1, 2, 3))).toBe(2);
    expect(firstDifference(filled(200_000, 0), filled(200_000, 0, [[150_003, 1]]))).toBe(150_003);
  });

  it('walks from one differing row to the next in either direction', () => {
    const left = filled(100, 0);
    const right = filled(100, 0, [
      [20, 1],
      [61, 1],
      [95, 1],
    ]);
    expect(nextDifference(left, right, 0)).toBe(16);
    expect(nextDifference(left, right, 16)).toBe(16);
    expect(nextDifference(left, right, 17)).toBe(48);
    expect(nextDifference(left, right, 49)).toBe(80);
    expect(nextDifference(left, right, 96)).toBe(-1);
    expect(previousDifference(left, right, 100)).toBe(80);
    expect(previousDifference(left, right, 80)).toBe(48);
    expect(previousDifference(left, right, 16)).toBe(-1);
  });
});

describe('binary alignment', () => {
  it('finds a repeated block however far away it moved', () => {
    const block = Array.from({ length: 64 }, (_, index) => index);
    const left = new Uint8Array([...block, ...new Array(64 * 500).fill(0)]);
    const right = new Uint8Array([
      ...new Array(64 * 300).fill(0),
      ...block,
      ...new Array(64).fill(0),
    ]);
    const result = diffBinary(left, right);
    expect(result.regions.some((region) => region.status === 'equal' && region.length >= 64)).toBe(
      true,
    );
  });

  it('stays quick on a large file with many distinct blocks', () => {
    const size = 64 * 40_000;
    const left = new Uint8Array(size);
    const right = new Uint8Array(size);
    // A scrambling fill, so no two blocks share a fingerprint by accident.
    const byteAt = (index: number): number =>
      ((Math.imul(index, 2654435761) >>> 13) ^ Math.imul(index, 40503)) & 0xff;
    for (let index = 0; index < size; index++) {
      const value = byteAt(index);
      left[index] = value;
      right[index] = index >= 64 * 20_000 ? value ^ 0x5a : value;
    }
    const started = Date.now();
    const result = diffBinary(left, right);
    expect(result.approximate).toBe(false);
    expect(result.regions).toEqual([
      {
        status: 'equal',
        leftOffset: 0,
        rightOffset: 0,
        length: 64 * 20_000,
      },
      {
        status: 'modified',
        leftOffset: 64 * 20_000,
        rightOffset: 64 * 20_000,
        length: 64 * 20_000,
      },
    ]);
    expect(Date.now() - started).toBeLessThan(4_000);
  });
});

describe('JSON structure', () => {
  const rules = () => {
    const compiled = compileRules(defaultComparisonRules);
    if (!compiled.ok) throw new Error('bad rules');
    return compiled.value;
  };

  it('parses nested documents and keeps every key', () => {
    const parsed = parseJson('{"a": [1, {"b": null}], "a": "duplicate", "c": true}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.type).toBe('object');
    const lines = flattenJson(parsed.value, { mode: 'ordered' });
    // Only leaves become lines; a key that appears twice stays twice, in order.
    expect(lines).toEqual(['$.a[0] = 1', '$.a[1].b = null', '$.a = "duplicate"', '$.c = true']);
  });

  it('rejects broken input with a position instead of guessing', () => {
    const parsed = parseJson('{"a": 1, "b": }');
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.error.message).toContain('JSON');
  });

  it('reads escapes and keeps the raw spelling of numbers', () => {
    const parsed = parseJson('{"s": "line\\n\\"q\\"\\u4e2d", "n": 1.50, "k with space": 0}');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(flattenJson(parsed.value, { mode: 'semantic' })).toEqual([
      '$["k with space"] = 0',
      '$.n = 1.50',
      '$.s = "line\\n\\"q\\"中"',
    ]);
  });

  it('shows a reordered object as identical in semantic mode', () => {
    const left = '{\n  "name": "report",\n  "year": 2026,\n  "tags": ["a", "b"]\n}';
    const right = '{\n  "year": 2026,\n  "tags": ["a", "b"],\n  "name": "report"\n}';
    const a = structuredJson(left, { mode: 'semantic' });
    const b = structuredJson(right, { mode: 'semantic' });
    if (!a.ok || !b.ok) throw new Error('parse failed');
    expect(a.value).toEqual(b.value);
    // As text the same pair reports the reordered lines as a difference, which
    // is exactly the noise the structural view removes: one line is anchored,
    // the other shows up as moved, and nothing else agrees with itself.
    const textual = diffText(left, right, rules());
    expect(textual.ok && textual.value.stats.moved + textual.value.stats.replaced).toBe(1);
  });

  it('shows a reordered object as movement, never as changed content, in ordered mode', () => {
    const left = structuredJson('{"a": 1, "b": 2}', { mode: 'ordered' });
    const right = structuredJson('{"b": 2, "a": 1}', { mode: 'ordered' });
    if (!left.ok || !right.ok) throw new Error('parse failed');
    const diff = diffText(left.value.join('\n'), right.value.join('\n'), rules());
    if (!diff.ok) throw new Error(diff.error.message);
    // One line stays put as the anchor; the other is reported as moved.
    expect(diff.value.stats).toEqual({ equal: 1, inserted: 0, deleted: 0, replaced: 0, moved: 1 });
  });

  it('reduces a re-indented document with one changed value to one difference', () => {
    const left = structuredJson('{"server": {"host": "a.example", "port": 80}, "debug": false}', {
      mode: 'semantic',
    });
    const right = structuredJson(
      '{\n  "debug": false,\n  "server": {\n    "port": 81,\n    "host": "a.example"\n  }\n}',
      { mode: 'semantic' },
    );
    if (!left.ok || !right.ok) throw new Error('parse failed');
    const diff = diffText(left.value.join('\n'), right.value.join('\n'), rules());
    expect(diff.ok).toBe(true);
    if (!diff.ok) return;
    expect(diff.value.rows.filter((row) => row.kind !== 'equal')).toEqual([
      expect.objectContaining({
        kind: 'replace',
        leftText: '$.server.port = 80',
        rightText: '$.server.port = 81',
      }),
    ]);
  });

  it('aligns array objects by a key when rows were inserted', () => {
    const left = structuredJson('[{"id": 1, "n": "a"}, {"id": 2, "n": "b"}]', {
      mode: 'semantic',
      arrayKey: 'id',
    });
    const right = structuredJson(
      '[{"id": 0, "n": "new"}, {"id": 1, "n": "a"}, {"id": 2, "n": "c"}]',
      {
        mode: 'semantic',
        arrayKey: 'id',
      },
    );
    if (!left.ok || !right.ok) throw new Error('parse failed');
    const diff = diffText(left.value.join('\n'), right.value.join('\n'), rules());
    if (!diff.ok) throw new Error(diff.error.message);
    const texts = diff.value.rows
      .filter((row) => row.kind !== 'equal')
      .map((row) => [row.kind, row.leftText, row.rightText]);
    expect(texts).toEqual([
      ['insert', null, '$[id=0].id = 0'],
      ['insert', null, '$[id=0].n = "new"'],
      ['replace', '$[id=2].n = "b"', '$[id=2].n = "c"'],
    ]);
  });

  it('falls back to plain text for input that is not JSON', () => {
    expect(looksLikeJson('{"a": 1}')).toBe(true);
    expect(looksLikeJson('not json')).toBe(false);
    expect(structuredJson('<root/>', { mode: 'semantic' }).ok).toBe(false);
    expect(structuredJson('{"a": 1} trailing', { mode: 'semantic' }).ok).toBe(false);
  });

  it('writes empty containers as leaves of their own', () => {
    const parsed = parseJson('{"a": [], "b": {}, "c": [[]]}');
    if (!parsed.ok) throw new Error(parsed.error.message);
    expect(flattenJson(parsed.value, { mode: 'semantic' })).toEqual([
      '$.a = []',
      '$.b = {}',
      '$.c[0] = []',
    ]);
  });

  it('refuses nesting it cannot walk safely', () => {
    const depth = 500;
    const text = `${'['.repeat(depth)}0${']'.repeat(depth)}`;
    expect(parseJson(text).ok).toBe(false);
  });
});
