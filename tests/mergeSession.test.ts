import { describe, expect, it } from 'vitest';
import { mergeThreeWay, mergeTwoWay } from '../src/core/merge/merge.js';
import { parseSession } from '../src/core/sessions.js';
import { renderTextReport, renderTreeReport } from '../src/core/report.js';
import { compileRules, defaultComparisonRules, defaultFilterOptions } from '../src/domain/rules.js';
import { diffText } from '../src/core/diff/textDiff.js';

describe('three-way merge', () => {
  it('takes a change from only one side', () => {
    const result = mergeThreeWay('a\nb\nc\n', 'a\nL\nc\n', 'a\nb\nc\n');
    expect(result.conflicts).toBe(0);
    expect(result.output).toEqual(['a', 'L', 'c']);
  });

  it('combines non-overlapping changes', () => {
    const result = mergeThreeWay('a\nb\nc\n', 'a\nL\nc\n', 'a\nb\nR\n');
    expect(result.conflicts).toBe(0);
    expect(result.output).toEqual(['a', 'L', 'R']);
  });

  it('marks conflicting changes on the same line', () => {
    const result = mergeThreeWay('a\nb\nc\n', 'a\nLEFT\nc\n', 'a\nRIGHT\nc\n');
    expect(result.conflicts).toBe(1);
    expect(result.output).toContain('<<<<<<< left');
    expect(result.output).toContain('RIGHT');
    expect(result.output).toContain('>>>>>>> right');
  });

  it('accepts identical changes on both sides', () => {
    const result = mergeThreeWay('a\nb\n', 'a\nX\n', 'a\nX\n');
    expect(result.conflicts).toBe(0);
    expect(result.output).toEqual(['a', 'X']);
  });

  it('preserves insertions at the end', () => {
    const result = mergeThreeWay('a\n', 'a\nleft-only\n', 'a\n');
    expect(result.output).toEqual(['a', 'left-only']);
  });
});

describe('two-way merge', () => {
  it('honors an explicit preference', () => {
    expect(mergeTwoWay('a\nb\n', 'a\nc\n', 'right').output).toEqual(['a', 'c']);
    expect(mergeTwoWay('a\nb\n', 'a\nc\n', 'left').output).toEqual(['a', 'b']);
  });

  it('emits conflict markers by default', () => {
    const result = mergeTwoWay('a\nb\n', 'a\nc\n');
    expect(result.conflicts).toBe(1);
    expect(result.output).toContain('=======');
    expect(result.output).toContain('a');
  });
});

describe('sessions', () => {
  const session = {
    id: 'test-1',
    name: '示例',
    left: 'a.txt',
    right: 'b.txt',
    kind: 'files' as const,
    rules: defaultComparisonRules,
    filters: defaultFilterOptions,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  it('parses a valid session', () => {
    const result = parseSession(JSON.stringify(session));
    expect(result.ok).toBe(true);
  });

  it('rejects malformed JSON and wrong schemas', () => {
    expect(parseSession('not json').ok).toBe(false);
    expect(parseSession(JSON.stringify({ ...session, kind: 'unknown' })).ok).toBe(false);
  });
});

describe('HTML reports', () => {
  const compiled = compileRules(defaultComparisonRules);
  if (!compiled.ok) throw new Error('bad rules');
  const diff = diffText('<script>alert(1)</script>\n', 'safe\n', compiled.value);
  if (!diff.ok) throw new Error('diff failed');

  it('escapes HTML in text reports', () => {
    const html = renderTextReport(diff.value, '<test>');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('renders a tree report with status labels', () => {
    const html = renderTreeReport(
      {
        leftRoot: '/l',
        rightRoot: '/r',
        entries: [{ path: 'a.txt', name: 'a.txt', kind: 'file', status: 'modified' }],
        summary: { equal: 0, leftOnly: 0, rightOnly: 0, modified: 1, typeChanged: 0 },
      },
      '报告',
    );
    expect(html).toContain('内容不同');
    expect(html).not.toContain('已修改');
    expect(html).toContain('a.txt');
  });
});
