import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { APP_VERSION } from '../src/domain/version.js';
import { textSummaryLine, treeSummaryLine } from '../src/domain/wording.js';
import { attributeText, formatHash, formatMode, KIND_LABELS } from '../src/web/attributes.js';
import { parseDeepLink } from '../src/web/deepLink.js';
import {
  clampFolderColumn,
  contentFolderColumns,
  DEFAULT_FOLDER_COLUMNS,
  DEFAULT_FOLDER_COLUMN_VISIBILITY,
  fittedColumnWidth,
  FOLDER_COLUMN_BOUNDS,
  FOLDER_COLUMN_KEYS,
  grownColumnWidths,
  loadFolderColumnVisibility,
  loadFolderColumns,
  resizeFolderColumn,
  toggleFolderColumn,
  totalColumnWidth,
  visibleFolderColumns,
} from '../src/web/folderColumns.js';
import { carriesFiles, droppedPaths } from '../src/web/drop.js';
import { STATUS_LABELS } from '../src/web/labels.js';
import { NAV_ITEMS, navItemOf } from '../src/web/nav.js';
import {
  allDefaultOptions,
  defaultOptions,
  folderRulesOf,
  imageRulesOf,
  indexes,
  OPTION_FIELDS,
  syncOptionsOf,
  tableRulesOf,
  textRulesOf,
} from '../src/web/optionSpec.js';
import { splitPathLeaf } from '../src/web/pathLabel.js';
import { compileFilter, matchesFilter, visibleEntries } from '../src/web/pickerLogic.js';
import { baseName, breadcrumbs, joinPath, sameEntryPath } from '../src/web/paths.js';
import {
  canCopy,
  countDifferingFiles,
  equalFolderPaths,
  flattenTree,
  keepStatus,
  rowsWithStatus,
  selectTextRows,
  statusCounts,
  subtreeDiffers,
  virtualWindow,
} from '../src/web/selection.js';
import {
  intersectTokens,
  pathDepth,
  splitStructured,
  syntaxForFileName,
  tokenizeLine,
  type Syntax,
} from '../src/web/syntax.js';
import { asciiOf, parseOffset } from '../src/web/views.js';
import {
  FONT,
  OPTIONS,
  loadSettings,
  SETTINGS_KEY,
  zoomedFont,
  DEFAULT_SETTINGS,
  lineHeightFor,
  tableRowHeightFor,
} from '../src/web/settings.js';
import type { DiffRow, TreeNode } from '../src/domain/types.js';
import type { BrowseEntry } from '../src/web/api.js';
import { isNotTextRefusal, viewerForFileName } from '../src/web/viewer.js';

/**
 * The interface's decisions that do not need a browser: what a stored setting
 * repairs to, which rows are worth showing, how a path is taken apart, which
 * options make which request. Each one is used by every screen.
 */

const row = (kind: DiffRow['kind'], extra: Partial<DiffRow> = {}): DiffRow => ({
  kind,
  leftLine: 1,
  rightLine: 1,
  leftText: '',
  rightText: '',
  ...extra,
});

const node = (path: string, status: TreeNode['status'], children?: TreeNode[]): TreeNode => ({
  path,
  name: baseName(path),
  kind: children === undefined ? 'file' : 'dir',
  status,
  ...(children === undefined ? {} : { children }),
});

describe('stored settings are repaired, never trusted', () => {
  it('starts from the defaults when nothing is stored', () => {
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings('42')).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings('[]')).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps every value inside its allowed range', () => {
    const stored = JSON.stringify({
      theme: 'dark',
      contentFont: 999,
      navWidth: -5,
      optionsWidth: 'wide',
      resultFilter: 'all',
      wrap: true,
      optionsCollapsed: true,
    });
    const settings = loadSettings(stored);
    expect(settings.theme).toBe('dark');
    expect(settings.contentFont).toBe(FONT.max);
    expect(settings.navWidth).toBeGreaterThanOrEqual(132);
    expect(settings.optionsWidth).toBe(DEFAULT_SETTINGS.optionsWidth);
    expect(settings.resultFilter).toBe('all');
    expect(settings.wrap).toBe(true);
    expect(settings.optionsCollapsed).toBe(true);
  });

  it('steps the font one pixel at a time and stops at both ends', () => {
    expect(zoomedFont(12, 1)).toBe(13);
    expect(zoomedFont(12, -1)).toBe(11);
    expect(zoomedFont(FONT.max, 1)).toBeNull();
    expect(zoomedFont(FONT.min, -1)).toBeNull();
  });

  it('derives line and row heights from the font', () => {
    expect(lineHeightFor(12)).toBe(18);
    expect(tableRowHeightFor(12)).toBeGreaterThan(lineHeightFor(12));
    expect(lineHeightFor(18)).toBeGreaterThan(lineHeightFor(12));
    expect(SETTINGS_KEY).toBe('opencompare-ui-v1');
  });

  it('repairs folder column widths stored in the settings', () => {
    const stored = JSON.stringify({
      folderColumns: { name: 5000, date: -3, reason: 'wide', status: 72, unknown: 999 },
    });
    const settings = loadSettings(stored);
    expect(settings.folderColumns.name).toBe(FOLDER_COLUMN_BOUNDS.name.max);
    expect(settings.folderColumns.date).toBe(FOLDER_COLUMN_BOUNDS.date.min);
    expect(settings.folderColumns.reason).toBe(DEFAULT_FOLDER_COLUMNS.reason);
    expect(settings.folderColumns.status).toBe(72);
    expect(Object.keys(settings.folderColumns)).toEqual([...FOLDER_COLUMN_KEYS]);
  });
});

describe('folder columns can be widened without breaking the header', () => {
  it('starts from widths that fit a pane and clamps every key', () => {
    expect(loadFolderColumns(null)).toEqual(DEFAULT_FOLDER_COLUMNS);
    expect(loadFolderColumns('bad')).toEqual(DEFAULT_FOLDER_COLUMNS);
    expect(loadFolderColumns([])).toEqual(DEFAULT_FOLDER_COLUMNS);
    for (const key of FOLDER_COLUMN_KEYS) {
      expect(clampFolderColumn(key, Number.NaN)).toBe(FOLDER_COLUMN_BOUNDS[key].default);
      expect(clampFolderColumn(key, -100)).toBe(FOLDER_COLUMN_BOUNDS[key].min);
      expect(clampFolderColumn(key, 99999)).toBe(FOLDER_COLUMN_BOUNDS[key].max);
    }
  });

  it('applies a drag delta to one column only, and never below the minimum', () => {
    const start = loadFolderColumns(null);
    const wider = resizeFolderColumn(start, 'name', 240);
    expect(wider.name).toBe(start.name + 240);
    expect(wider.status).toBe(start.status);
    expect(wider.reason).toBe(start.reason);
    expect(resizeFolderColumn(start, 'name', 0)).toBe(start);
    const narrow = resizeFolderColumn(start, 'name', -99999);
    expect(narrow.name).toBe(FOLDER_COLUMN_BOUNDS.name.min);
    expect(narrow.date).toBe(start.date);
  });

  it('fits a column to its widest sample and keeps it inside the bounds', () => {
    const measure = (text: string): number => text.length * 8;
    expect(fittedColumnWidth('name', ['short', 'x'.repeat(20)], measure, 30)).toBe(20 * 8 + 30);
    expect(fittedColumnWidth('name', [], measure, 30)).toBe(FOLDER_COLUMN_BOUNDS.name.min);
    expect(fittedColumnWidth('name', ['x'.repeat(1000)], measure, 30)).toBe(
      FOLDER_COLUMN_BOUNDS.name.max,
    );
  });

  it('sums the visible columns into one stable minimum width', () => {
    const widths = loadFolderColumns(null);
    expect(totalColumnWidth(widths, FOLDER_COLUMN_KEYS)).toBe(
      FOLDER_COLUMN_KEYS.reduce((sum, key) => sum + widths[key], 0),
    );
    expect(totalColumnWidth(widths, ['name'])).toBe(widths.name);
  });
});

describe('status is one lane, not two repeated columns', () => {
  it('strips status from the columns a content pane renders', () => {
    const shown = visibleFolderColumns(loadFolderColumnVisibility(null));
    expect(shown).toContain('status');
    const content = contentFolderColumns(shown);
    expect(content).not.toContain('status');
    expect(content).toEqual(['name', 'date', 'size']);
  });

  it('keeps every other column and their order when all are on', () => {
    const all = visibleFolderColumns(
      loadFolderColumnVisibility(Object.fromEntries(FOLDER_COLUMN_KEYS.map((key) => [key, true]))),
    );
    expect(contentFolderColumns(all)).toEqual(FOLDER_COLUMN_KEYS.filter((key) => key !== 'status'));
  });

  it('is stable for a list with no status, and empties for status only', () => {
    expect(contentFolderColumns(['name', 'date'])).toEqual(['name', 'date']);
    expect(contentFolderColumns(['status'])).toEqual([]);
    expect(contentFolderColumns([])).toEqual([]);
  });

  it('the content panes never spend width on a repeated status column', () => {
    const widths = loadFolderColumns(null);
    const shown = visibleFolderColumns(loadFolderColumnVisibility(null));
    expect(totalColumnWidth(widths, contentFolderColumns(shown))).toBe(
      totalColumnWidth(widths, shown) - widths.status,
    );
  });
});

describe('folding the settings gives the whole column back', () => {
  it('uses a zero folded width, so the comparison fills the frame', () => {
    expect(OPTIONS.collapsed).toBe(0);
    expect(OPTIONS.default).toBeGreaterThan(OPTIONS.collapsed);
    expect(OPTIONS.min).toBeGreaterThan(OPTIONS.collapsed);
  });

  it('keeps the folded state and the remembered width across a round trip', () => {
    const stored = JSON.stringify({ optionsCollapsed: true, optionsWidth: 420 });
    const settings = loadSettings(stored);
    expect(settings.optionsCollapsed).toBe(true);
    expect(settings.optionsWidth).toBe(420);
    expect(loadSettings(null).optionsCollapsed).toBe(false);
  });
});

describe('folder attribute columns can be chosen', () => {
  it('shows status, name, time and size by default, and keeps widths for hidden ones', () => {
    const shown = loadFolderColumnVisibility(null);
    expect(shown).toEqual(DEFAULT_FOLDER_COLUMN_VISIBILITY);
    expect(shown.date).toBe(true);
    expect(shown.size).toBe(true);
    expect(shown.mode).toBe(false);
    expect(shown.hash).toBe(false);
    expect(Object.keys(loadFolderColumns(null))).toEqual([...FOLDER_COLUMN_KEYS]);
  });

  it('repairs stored visibility: unknown keys ignored, pinned columns forced on', () => {
    const shown = loadFolderColumnVisibility({
      status: false,
      name: false,
      date: 'yes',
      size: true,
      kind: true,
      unknown: true,
    });
    expect(shown.status).toBe(true);
    expect(shown.name).toBe(true);
    expect(shown.date).toBe(false);
    expect(shown.size).toBe(true);
    expect(shown.kind).toBe(true);
    expect(loadFolderColumnVisibility('bad')).toEqual(DEFAULT_FOLDER_COLUMN_VISIBILITY);
    expect(loadFolderColumnVisibility([])).toEqual(DEFAULT_FOLDER_COLUMN_VISIBILITY);
  });

  it('toggles optional columns but never hides the pinned frame', () => {
    const start = loadFolderColumnVisibility(null);
    expect(toggleFolderColumn(start, 'mode').mode).toBe(true);
    expect(toggleFolderColumn(start, 'status')).toBe(start);
    expect(toggleFolderColumn(start, 'name')).toBe(start);
    expect(start.mode).toBe(false);
  });

  it('lists only the visible columns, in display order', () => {
    const all = loadFolderColumnVisibility({
      status: true,
      name: true,
      kind: true,
      date: true,
      size: true,
      mode: true,
      hash: true,
      reason: true,
    });
    expect(visibleFolderColumns(all)).toEqual([...FOLDER_COLUMN_KEYS]);
    const defaults = visibleFolderColumns(loadFolderColumnVisibility(null));
    // The four compact columns fit a half-width pane; reason is opt-in.
    expect(defaults).toEqual(['status', 'name', 'date', 'size']);
    expect(visibleFolderColumns(toggleFolderColumn(all, 'kind'))).not.toContain('kind');
  });

  it('sets the visibility through the settings loader', () => {
    const settings = loadSettings(
      JSON.stringify({ folderColumnVisibility: { status: false, size: false, hash: true } }),
    );
    expect(settings.folderColumnVisibility.status).toBe(true);
    expect(settings.folderColumnVisibility.size).toBe(false);
    expect(settings.folderColumnVisibility.hash).toBe(true);
  });
});

describe('folder attributes are formatted for a human', () => {
  const meta = (over: Record<string, unknown> = {}) => ({
    size: 1024,
    mtimeMs: Date.UTC(2026, 0, 2, 3, 4),
    mode: 0o100644,
    isSymbolicLink: false,
    ...over,
  });
  const node = (over: Record<string, unknown> = {}) => ({
    path: 'a.txt',
    name: 'a.txt',
    kind: 'file' as const,
    status: 'equal' as const,
    left: meta(),
    ...over,
  });

  it('renders POSIX permission glyphs including the type bit', () => {
    expect(formatMode(meta())).toBe('-rw-r--r--');
    expect(formatMode(meta({ mode: 0o120777, isSymbolicLink: true }))).toBe('lrwxrwxrwx');
    expect(formatMode(undefined)).toBe('—');
  });

  it('shortens a hash and shows a dash when it was not computed', () => {
    expect(formatHash(meta({ sha256: 'abcdef0123456789' }))).toBe('abcdef012345…');
    expect(formatHash(meta())).toBe('—');
    expect(formatHash(undefined)).toBe('—');
  });

  it('labels the kind and formats every attribute column as text', () => {
    expect(KIND_LABELS.file).toBe('文件');
    expect(KIND_LABELS.dir).toBe('文件夹');
    expect(KIND_LABELS.symlink).toBe('符号链接');
    expect(attributeText('kind', node(), meta())).toBe('文件');
    expect(attributeText('date', node(), meta())).toMatch(/^2026-01-02/);
    expect(attributeText('size', node(), meta())).toBe('1.0 KB');
    expect(attributeText('mode', node(), meta())).toBe('-rw-r--r--');
    expect(attributeText('size', node({ kind: 'dir', children: [{}, {}] }), meta())).toBe('2 项');
    expect(attributeText('size', node({ kind: 'dir' }), meta())).toBe('文件夹');
    expect(attributeText('size', node(), undefined)).toBe('—');
  });
});

describe('what a comparison shows', () => {
  it('shows only differences by default, everything on request', () => {
    expect(keepStatus('equal', 'diff')).toBe(false);
    expect(keepStatus('modified', 'diff')).toBe(true);
    expect(keepStatus('equal', 'all')).toBe(true);
  });

  it('keeps a few unchanged lines around each difference, like a patch', () => {
    const rows: DiffRow[] = [
      row('equal'),
      row('equal'),
      row('equal'),
      row('equal'),
      row('replace'),
      row('equal'),
      row('equal'),
      row('equal'),
      row('equal'),
      row('equal'),
    ];
    // Rows 1..7: three before, the difference, three after.
    expect(selectTextRows(rows, 'diff')).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(selectTextRows(rows, 'all')).toHaveLength(rows.length);
    expect(selectTextRows(rows, 'diff', 0)).toEqual([4]);
  });

  it('does not count a line ruled out by an ignore rule as a difference', () => {
    const rows = [row('equal'), row('replace', { ignored: true }), row('insert')];
    expect(selectTextRows(rows, 'diff', 0)).toEqual([2]);
  });

  it('keeps a folder that holds a differing file', () => {
    const clean = node('a', 'equal', [node('a/x', 'equal')]);
    const dirty = node('b', 'equal', [node('b/y', 'modified')]);
    expect(subtreeDiffers(clean)).toBe(false);
    expect(subtreeDiffers(dirty)).toBe(true);
  });

  it('counts files, not the folders above them', () => {
    const tree = [
      node('same', 'equal', [node('same/1', 'equal')]),
      node('diff', 'equal', [node('diff/a', 'modified'), node('diff/b', 'leftOnly')]),
      node('c', 'rightOnly'),
    ];
    expect(countDifferingFiles(tree)).toBe(3);
    expect(flattenTree(tree).map((entry) => entry.node.path)).toEqual([
      'same',
      'same/1',
      'diff',
      'diff/a',
      'diff/b',
      'c',
    ]);
    expect(flattenTree(tree)[1]?.depth).toBe(1);
  });

  it('counts a file that only moved once, not as one lost and one new', () => {
    // The same content under another name is a pair: one file, one difference.
    const tree = [
      node('old/logo.txt', 'leftOnly'),
      node('new/logo.txt', 'rightOnly'),
      node('changed.txt', 'modified'),
    ];
    const withCounterparts = tree.map((entry, index) =>
      index === 0
        ? { ...entry, counterpart: 'new/logo.txt' }
        : index === 1
          ? { ...entry, counterpart: 'old/logo.txt' }
          : entry,
    );
    expect(countDifferingFiles(withCounterparts)).toBe(2);
    // Without the pairing they really are two: a file lost and a file new.
    expect(countDifferingFiles(tree)).toBe(3);
  });

  it('renders only the rows that can be seen, plus a margin', () => {
    expect(virtualWindow(0, 20, 0, 400)).toEqual({ start: 0, end: 0 });
    expect(virtualWindow(10_000, 20, 2000, 400)).toEqual({ start: 92, end: 129 });
    expect(virtualWindow(10, 20, 1e9, 400).end).toBe(10);
    expect(virtualWindow(10, 20, -50, 400).start).toBe(0);
  });
});

describe('paths', () => {
  it('joins with the separator the base already uses', () => {
    expect(joinPath('C:\\work', 'a\\b.txt')).toBe('C:\\work\\a\\b.txt');
    expect(joinPath('C:/work/', 'a')).toBe('C:/work/a');
    expect(joinPath('C:\\work', 'D:\\elsewhere')).toBe('D:\\elsewhere');
    expect(joinPath('C:\\work', '')).toBe('C:\\work');
  });

  it('breaks a path into clickable steps from the drive down', () => {
    expect(breadcrumbs('C:\\Users\\me\\docs').map((crumb) => crumb.path)).toEqual([
      'C:\\',
      'C:\\Users',
      'C:\\Users\\me',
      'C:\\Users\\me\\docs',
    ]);
    expect(breadcrumbs('::drives')).toEqual([{ label: '此电脑', path: '::drives' }]);
  });

  it('treats the same entry written either way as one', () => {
    expect(sameEntryPath('C:\\A\\b', 'c:/a/B')).toBe(true);
    expect(sameEntryPath('C:\\A\\b', 'C:\\A\\c')).toBe(false);
  });
});

describe('the path picker filter', () => {
  const entries: BrowseEntry[] = [
    { name: 'a.xls', path: 'a.xls', kind: 'file' },
    { name: 'b.txt', path: 'b.txt', kind: 'file' },
    { name: 'src', path: 'src', kind: 'dir' },
  ];

  it('matches extensions and name fragments, case-insensitively', () => {
    expect(matchesFilter('A.XLS', '.xls')).toBe(true);
    expect(matchesFilter('b.txt', '.xls')).toBe(false);
    expect(matchesFilter('b.txt', '*')).toBe(true);
    expect(matchesFilter('report-2026.xlsx', 'report')).toBe(true);
    // The Windows spelling of an extension works as well as the bare one.
    expect(matchesFilter('a.xls', '*.xls;*.dbf')).toBe(true);
    expect(matchesFilter('a.xlsx', '*.xls')).toBe(false);
    expect(compileFilter('*').every).toBe(true);
  });

  it('never offers a file when only a folder can be chosen', () => {
    const dirs = visibleEntries(entries, { dirsOnly: true, filter: '*', search: '' });
    expect(dirs.map((entry) => entry.name)).toEqual(['src']);
    const searched = visibleEntries(entries, { dirsOnly: false, filter: '*.xls', search: 'XLS' });
    expect(searched.map((entry) => entry.name)).toEqual(['a.xls']);
  });
});

describe('which screen shows a file', () => {
  it('sends each kind of file to the screen that can show it', () => {
    expect(viewerForFileName('a.xlsx')).toBe('table');
    expect(viewerForFileName('a.DBF')).toBe('table');
    expect(viewerForFileName('a.csv')).toBe('table');
    expect(viewerForFileName('a.png')).toBe('image');
    expect(viewerForFileName('a.zip')).toBe('archive');
    expect(viewerForFileName('a.cpp')).toBe('text');
    expect(viewerForFileName('noextension')).toBe('text');
  });

  it('recognises the server saying a file is not text', () => {
    expect(isNotTextRefusal('「x.bin」不是文本文件（可执行文件），无法按文本对比。')).toBe(true);
    expect(isNotTextRefusal('ENOENT: no such file')).toBe(false);
  });
});

describe('links that open a comparison directly', () => {
  it('reads the screen and both paths', () => {
    const link = parseDeepLink('?tab=table&left=C%3A%5Ca.csv&right=D%3A%5Cb.csv');
    expect(link.item.id).toBe('table');
    expect(link.left).toBe('C:\\a.csv');
    expect(link.right).toBe('D:\\b.csv');
    expect(link.complete).toBe(true);
  });

  it('falls back to text comparison for an unknown screen and waits for both paths', () => {
    const unknown = parseDeepLink('?tab=nonsense&left=a&right=b');
    expect(unknown.item.id).toBe('text');
    const half = parseDeepLink('?tab=folders&left=a');
    expect(half.complete).toBe(false);
    expect(parseDeepLink('').item.id).toBe('text');
  });
});

describe('the options of each screen', () => {
  it('gives every screen its own starting values', () => {
    const all = allDefaultOptions();
    expect(Object.keys(all).sort()).toEqual([...Object.keys(OPTION_FIELDS)].sort());
    expect(defaultOptions('folders').criterion).toBe('sha256');
    expect(defaultOptions('folders').maxDepth).toBe('64');
    expect(defaultOptions('table').sortRows).toBe(false);
    expect(defaultOptions('binary')).toEqual({});
  });

  it('describes every screen the frame can show', () => {
    const withPaths = NAV_ITEMS.filter((item) => item.pick !== undefined).map((item) => item.id);
    expect(withPaths.every((tab) => tab in OPTION_FIELDS)).toBe(true);
  });

  it('builds the text rules from the fields', () => {
    const rules = textRulesOf({
      ignoreCase: true,
      whitespace: 'trim',
      ignoreBlankLines: true,
      ignoreComments: ' //, # ',
      ignoreLines: '',
    });
    expect(rules).toEqual({
      ignoreCase: true,
      whitespace: 'trim',
      ignoreBlankLines: true,
      ignoreComments: ['//', '#'],
      ignoreLines: [],
      algorithm: 'patience',
      detectMoves: false,
      structureMode: 'semantic',
    });
  });

  it('passes the engine choices through, and ignores values it does not know', () => {
    expect(textRulesOf({ algorithm: 'myers', detectMoves: true }, 'structured')).toMatchObject({
      algorithm: 'myers',
      detectMoves: true,
      view: 'structured',
    });
    expect(textRulesOf({ algorithm: 'nonsense', structureMode: 'nonsense' })).toMatchObject({
      algorithm: 'patience',
      structureMode: 'semantic',
    });
    // The reading mode is the app's choice, not a form field: absent until asked for.
    expect(textRulesOf({ view: 'structured' })).not.toHaveProperty('view');
    expect(textRulesOf({ arrayKey: ' id ' }, 'structured').arrayKey).toBe('id');
  });

  it('carries the folder fields as seconds on the wire, and drops a blank tolerance', () => {
    // The server turns seconds into milliseconds; the form speaks seconds.
    expect(
      folderRulesOf({ timeTolerance: '2', ignoreTimeShift: true, detectRenames: true }),
    ).toMatchObject({
      timeTolerance: 2,
      ignoreTimeShift: true,
      detectRenames: true,
    });
    expect(folderRulesOf({}).timeTolerance).toBe(0);
    expect(folderRulesOf({ timeTolerance: '-5' }).timeTolerance).toBe(0);
  });

  it('drops anything that is not a whole number, and falls back when blank', () => {
    expect(indexes('0, 2,x,-1,3.5')).toEqual([0, 2]);
    expect(folderRulesOf({}).maxDepth).toBe(64);
    expect(folderRulesOf({ maxDepth: '7', include: '*.txt' }).maxDepth).toBe(7);
    expect(folderRulesOf({ maxDepth: 'abc' }).criterion).toBe('sha256');
  });

  it('asks for a worksheet only when the workbook has it', () => {
    expect(tableRulesOf({ sheet: 'Q2' }, ['Q1', 'Q2']).sheet).toBe('Q2');
    expect(tableRulesOf({ sheet: 'Q9' }, ['Q1', 'Q2'])).not.toHaveProperty('sheet');
    expect(tableRulesOf({}, []).header).toBe('auto');
    expect(tableRulesOf({ headerChoice: 'none' }, []).header).toBe(false);
    expect(tableRulesOf({ numericTolerance: '-3' }, []).numericTolerance).toBe(0);
  });

  it('sends only rotations and flips the server understands', () => {
    expect(imageRulesOf({ rotate: '45', flip: 'diagonal' })).toEqual({ tolerance: 0 });
    expect(imageRulesOf({ rotate: '90', flip: 'horizontal', tolerance: '8' })).toEqual({
      tolerance: 8,
      rotate: 90,
      flip: 'horizontal',
    });
  });

  it('defaults the sync direction', () => {
    expect(syncOptionsOf({})).toEqual({ direction: 'leftToRight', mirror: false });
    expect(syncOptionsOf({ direction: 'twoWay', mirror: true })).toEqual({
      direction: 'twoWay',
      mirror: true,
    });
  });
});

describe('navigation', () => {
  it('has one entry per screen with unique ids', () => {
    const ids = NAV_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(navItemOf('folders').pick).toBe('dir');
  });
});

describe('the version the program reports', () => {
  it('is the same everywhere and matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(APP_VERSION).toBe(pkg.version);
  });
});

describe('wording', () => {
  it('never describes a difference as a change the tool made', () => {
    const words = [
      ...Object.values(STATUS_LABELS),
      textSummaryLine({ equal: 1, inserted: 2, deleted: 3, replaced: 4 }),
      treeSummaryLine({ equal: 1, leftOnly: 2, rightOnly: 3, modified: 4, typeChanged: 5 }),
    ].join(' ');
    expect(words).not.toContain('修改');
    expect(words).toContain('内容不同');
    expect(words).toContain('仅左侧有 3');
  });
});

describe('a folder tree that folds', () => {
  const tree = [
    node('same', 'equal', [node('same/1', 'equal', [node('same/1/deep.txt', 'equal')])]),
    node('work', 'equal', [node('work/a.txt', 'modified'), node('work/b.txt', 'leftOnly')]),
    node('gone', 'rightOnly'),
  ];

  it('leaves out the children of a closed folder, and keeps the folder itself', () => {
    const closed = new Set(['same']);
    const rows = flattenTree(tree, 0, (entry) => closed.has(entry.path));
    expect(rows.map((entry) => entry.node.path)).toEqual([
      'same',
      'work',
      'work/a.txt',
      'work/b.txt',
      'gone',
    ]);
    // A closed folder's descendants are not flattened at all, whatever their depth.
    expect(rows.some((entry) => entry.node.path === 'same/1/deep.txt')).toBe(false);
  });

  it('names the folders that hold nothing but equal entries, at any depth', () => {
    expect(equalFolderPaths(tree)).toEqual(['same/1', 'same']);
    // A folder with a difference anywhere below it is not one of them.
    expect(equalFolderPaths([tree[1]!])).toEqual([]);
  });

  it('counts each status, folders included, from zero', () => {
    expect(statusCounts(flattenTree(tree))).toEqual({
      equal: 4,
      leftOnly: 1,
      rightOnly: 1,
      modified: 1,
      typeChanged: 0,
    });
  });

  it('keeps the path to a file and drops folders left empty by the filter', () => {
    const rows = flattenTree(tree);
    const onlyModified = rowsWithStatus(rows, new Set(['modified']));
    expect(onlyModified.map((index) => rows[index]?.node.path)).toEqual(['work', 'work/a.txt']);
    const onlyLeft = rowsWithStatus(rows, new Set(['leftOnly']));
    expect(onlyLeft.map((index) => rows[index]?.node.path)).toEqual(['work', 'work/b.txt']);
    // A folder that differs itself stays even when nothing below it is kept.
    const onlyRight = rowsWithStatus(rows, new Set(['rightOnly']));
    expect(onlyRight.map((index) => rows[index]?.node.path)).toEqual(['gone']);
  });

  it('keeps everything when no status is chosen', () => {
    const rows = flattenTree(tree);
    expect(rowsWithStatus(rows, new Set())).toEqual(rows.map((_, index) => index));
  });

  it('offers to copy a file that has somewhere to go, and nothing else', () => {
    const pick = (path: string): TreeNode | undefined =>
      flattenTree(tree)
        .map((entry) => entry.node)
        .find((entry) => entry.path === path);
    expect(pick('work/a.txt')).toBeDefined();
    expect(canCopy(pick('work/a.txt') ?? node('x', 'equal'))).toBe(true);
    expect(canCopy(node('new.txt', 'leftOnly'))).toBe(true);
    // Nothing to copy for an equal file, a folder, or where the other side is a folder.
    expect(canCopy(node('same.txt', 'equal'))).toBe(false);
    expect(canCopy(node('dir', 'leftOnly', []))).toBe(false);
    expect(canCopy(node('clash', 'typeChanged'))).toBe(false);
  });
});

describe('syntax ink', () => {
  const lines = [
    'const answer = 42; // the answer',
    'def total(items): return sum(items)  # nested # marks',
    '<a class="x" href="/y">text</a>',
    '{"name": "open", "count": 3, "ok": true}',
    '',
    'just words and 12 numbers',
  ];
  const families: readonly Syntax[] = ['slash', 'hash', 'markup', 'json', 'plain'];

  it('never alters a character of the line it colours', () => {
    for (const line of lines) {
      for (const family of families) {
        const tokens = tokenizeLine(line, family);
        if (tokens) expect(tokens.map((token) => token.text).join('')).toBe(line);
      }
    }
  });

  it('knows which family a file speaks, and says plain for the rest', () => {
    expect(syntaxForFileName('main.ts')).toBe('slash');
    expect(syntaxForFileName('APP.PY')).toBe('hash');
    expect(syntaxForFileName('page.html')).toBe('markup');
    expect(syntaxForFileName('data.json')).toBe('json');
    expect(syntaxForFileName('notes.txt')).toBe('plain');
    expect(syntaxForFileName('Makefile')).toBe('plain');
    expect(syntaxForFileName('.gitignore')).toBe('hash');
  });

  it('colours a comment, a string and a number, and leaves the rest plain', () => {
    const kinds = (line: string, family: Syntax) =>
      new Set((tokenizeLine(line, family) ?? []).map((token) => token.kind));
    expect(kinds(lines[0]!, 'slash')).toEqual(new Set(['keyword', 'plain', 'number', 'comment']));
    expect(kinds(lines[2]!, 'markup')).toEqual(new Set(['tag', 'attr', 'string', 'plain']));
    expect(kinds(lines[3]!, 'json')).toEqual(
      new Set(['key', 'string', 'number', 'literal', 'plain']),
    );
    expect(tokenizeLine('', 'json')).toBeNull();
    expect(tokenizeLine(lines[5]!, 'plain')).toBeNull();
  });

  it('lays the colour over the change marks, so every character keeps both', () => {
    // "reply" became "answer"; everything around it stayed.
    const segments = [
      { kind: 'equal', text: 'const ' },
      { kind: 'delete', text: 'reply' },
      { kind: 'insert', text: 'answer' },
      { kind: 'equal', text: ' = 42;' },
    ] as const;
    const lines = { left: 'const reply = 42;', right: 'const answer = 42;' } as const;
    for (const side of ['left', 'right'] as const) {
      const line = lines[side];
      const spans = intersectTokens(line, tokenizeLine(line, 'slash'), segments, side);
      // Exactly this side's line, character for character, and never a
      // character of the other side's.
      expect(spans.map((span) => span.text).join('')).toBe(line);
      // Exactly the word that differs is marked, and it keeps its token.
      expect(spans.filter((span) => span.changed)).toEqual([
        { kind: 'plain', text: side === 'left' ? 'reply' : 'answer', changed: true },
      ]);
      expect(spans[0]).toEqual({ kind: 'keyword', text: 'const', changed: false });
      expect(spans.at(-2)).toEqual({ kind: 'number', text: '42', changed: false });
    }
  });

  it('keeps the token where a change cuts through it', () => {
    const line = '"hello there"';
    const spans = intersectTokens(
      line,
      tokenizeLine(line, 'json'),
      [
        { kind: 'delete', text: '"hi"' },
        { kind: 'equal', text: '"hello' },
        { kind: 'insert', text: ' there"' },
      ],
      'right',
    );
    expect(spans).toEqual([
      { kind: 'string', text: '"hello', changed: false },
      { kind: 'string', text: ' there"', changed: true },
    ]);
  });

  it('falls back to plain spans when a line has no tokens', () => {
    expect(intersectTokens('x', null, [{ kind: 'insert', text: 'x' }], 'right')).toEqual([
      { kind: 'plain', text: 'x', changed: true },
    ]);
  });

  it('shows the line itself, unmarked, when the segments do not add up to it', () => {
    // An engine fault would otherwise put invented text on the screen.
    const line = 'one two three';
    const spans = intersectTokens(
      line,
      tokenizeLine(line, 'slash'),
      [
        { kind: 'equal', text: 'one ' },
        { kind: 'delete', text: 'four' },
      ],
      'left',
    );
    expect(spans).toEqual([{ kind: 'plain', text: line, changed: false }]);
  });

  it('splits a structured row into its path and value, and measures the depth', () => {
    expect(splitStructured('$.users[0].name = "Ann"')).toEqual({
      path: '$.users[0].name',
      value: '"Ann"',
    });
    expect(splitStructured('$ = {}')).toEqual({ path: '$', value: '{}' });
    expect(splitStructured('$.a.b')).toEqual({ path: '$.a.b', value: '' });
    expect(pathDepth('$.users[0].name')).toBe(3);
    expect(pathDepth('$')).toBe(0);
  });
});

describe('the hex view', () => {
  it('shows the printable characters of a row and dots for the rest', () => {
    expect(asciiOf('41 42 43')).toBe('ABC');
    // 0x00, 0x09, 0x1f and 0x7f are control characters; 0x7e is a tilde.
    expect(asciiOf('00 09 1f 7f 7e 20')).toBe('····~ ');
    expect(asciiOf('')).toBe('');
  });

  it('accepts an offset in the ways people write them, and refuses the rest', () => {
    expect(parseOffset('1F40')).toBe(0x1f40);
    expect(parseOffset('0x1f40')).toBe(0x1f40);
    expect(parseOffset(' 8000 ')).toBe(0x8000);
    expect(parseOffset('')).toBeNull();
    expect(parseOffset('1G4')).toBeNull();
    expect(parseOffset('-10')).toBeNull();
    expect(parseOffset('1'.repeat(20))).toBeNull();
  });
});

describe('dropping files onto the window', () => {
  type FakeFile = File & { readonly pathValue: string };
  const file = (pathValue: string): FakeFile => ({ pathValue }) as FakeFile;
  const bridge: Window['opencompare'] = {
    pathForFile: (value) => (value as FakeFile).pathValue,
    openPaths: () => undefined,
  };

  it('takes paths from the desktop bridge, once each', () => {
    const left = file('C:/left.txt');
    const right = file('C:/right.txt');
    expect(droppedPaths([left, right, left], bridge)).toEqual(['C:/left.txt', 'C:/right.txt']);
  });

  it('does not guess paths in a plain browser', () => {
    expect(droppedPaths([file('C:/left.txt')])).toEqual([]);
  });

  it('only treats a file drag as a comparison request', () => {
    expect(carriesFiles({ types: ['Files'] } as unknown as DataTransfer)).toBe(true);
    expect(carriesFiles({ types: ['text/plain'] } as unknown as DataTransfer)).toBe(false);
    expect(carriesFiles(null)).toBe(false);
  });
});

describe('every entry and every name visible by default', () => {
  it('starts a comparison showing all entries, not only differences', () => {
    expect(DEFAULT_SETTINGS.resultFilter).toBe('all');
  });

  it('grows only the columns that are too narrow', () => {
    const widths = { ...DEFAULT_FOLDER_COLUMNS, name: 900 };
    const next = grownColumnWidths(widths, { name: 140, date: 260, status: 10 });
    expect(next.name).toBe(900);
    expect(next.date).toBe(260);
    expect(next.status).toBe(DEFAULT_FOLDER_COLUMNS.status);
    expect(next.reason).toBe(DEFAULT_FOLDER_COLUMNS.reason);
    expect(widths.name).toBe(900);
  });

  it('returns the same object when nothing needs to grow', () => {
    expect(grownColumnWidths(DEFAULT_FOLDER_COLUMNS, { name: 110 })).toBe(DEFAULT_FOLDER_COLUMNS);
  });

  it('clamps a fitted width to the bounds of its column', () => {
    const fitted = fittedColumnWidth('name', ['x'.repeat(500)], (text) => text.length * 20, 42);
    expect(fitted).toBe(FOLDER_COLUMN_BOUNDS.name.max);
  });
});

describe('a breadcrumb that keeps its last directory name', () => {
  it('splits Windows, POSIX and UNC paths at the final separator', () => {
    expect(splitPathLeaf('C:\\Users\\XYH\\Release-2026')).toEqual({
      prefix: 'C:\\Users\\XYH\\',
      leaf: 'Release-2026',
    });
    expect(splitPathLeaf('/home/xyh/release-2026')).toEqual({
      prefix: '/home/xyh/',
      leaf: 'release-2026',
    });
    expect(splitPathLeaf('\\\\server\\share\\build')).toEqual({
      prefix: '\\\\server\\share\\',
      leaf: 'build',
    });
  });

  it('ignores trailing separators and handles roots and bare names', () => {
    expect(splitPathLeaf('C:\\Users\\XYH\\Release-2026\\')).toEqual({
      prefix: 'C:\\Users\\XYH\\',
      leaf: 'Release-2026',
    });
    expect(splitPathLeaf('C:\\')).toEqual({ prefix: '', leaf: 'C:\\' });
    expect(splitPathLeaf('/')).toEqual({ prefix: '', leaf: '/' });
    expect(splitPathLeaf('Release-2026')).toEqual({ prefix: '', leaf: 'Release-2026' });
    expect(splitPathLeaf('')).toEqual({ prefix: '', leaf: '' });
  });

  it('reassembles the original path and never yields an empty leaf', () => {
    for (const path of ['C:\\a\\b', 'a/b/c', '\\\\srv\\share\\x', 'C:\\', '/', 'name']) {
      const { prefix, leaf } = splitPathLeaf(path);
      expect(leaf).not.toBe('');
      expect(`${prefix}${leaf}`).toBe(path);
    }
  });
});
