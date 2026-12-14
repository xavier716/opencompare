import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  describeDifference,
  describeProfile,
  describeTimeShift,
  formsDiffer,
} from '../domain/wording.js';
import type {
  ArchiveComparison,
  CellStatus,
  DiffRow,
  EntryStatus,
  ImageComparison,
  IntraSegment,
  MergeResult,
  SyncPlan,
  TableComparison,
  TextDiff,
  TreeNode,
  TreeComparison,
} from '../domain/types.js';
import type { HexView, HexWindow } from './api.js';
import { useColumnResize, usePairedScroll, useScopedIndex, useVirtualWindow } from './hooks.js';
import {
  LEGEND_HINTS,
  LEGEND_LABELS,
  READ_ONLY_NOTE,
  STATUS_LABELS,
  headline,
  textHeadline,
  type LegendKey,
  type Side,
} from './labels.js';
import { attributeText } from './attributes.js';
import {
  contentFolderColumns,
  DEFAULT_FOLDER_COLUMN_VISIBILITY,
  fittedColumnWidth,
  FOLDER_COLUMN_KEYS,
  grownColumnWidths,
  type FolderColumnKey,
  type FolderColumnVisibility,
  type FolderColumnWidths,
  resizeFolderColumn,
  toggleFolderColumn,
  totalColumnWidth,
  visibleFolderColumns,
} from './folderColumns.js';
import { splitPathLeaf } from './pathLabel.js';
import { joinPath } from './paths.js';
import {
  type TextLayout,
  lineHeightFor,
  tableRowHeightFor,
  type ResultFilter,
} from './settings.js';
import {
  canCopy,
  countDifferingFiles,
  equalFolderPaths,
  flattenTree,
  formatSize,
  keepStatus,
  rowsWithStatus,
  differencePositions,
  scrollOffsetForRow,
  selectTextRows,
  statusCounts,
  subtreeDiffers,
  textDifferencePositions,
  type FlatEntry,
  type VirtualWindow,
} from './selection.js';
import {
  intersectTokens,
  pathDepth,
  splitStructured,
  syntaxForFileName,
  tokenizeLine,
  type Syntax,
  type Token,
} from './syntax.js';

/**
 * The comparison views. Each one is memoised on its result, so typing in a
 * path field or resizing a panel never redraws a table of thousands of rows,
 * and each one draws only the rows that can be seen.
 */

const WRAP_ROW_LIMIT = 3000;
const ARCHIVE_ROW_LIMIT = 2000;

export interface ViewProps {
  readonly filter: ResultFilter;
  readonly onFilter: (filter: ResultFilter) => void;
  /** Font size of the content, in pixels. */
  readonly font: number;
}

export interface ResultNav {
  readonly position: number;
  readonly count: number;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
}

export interface ResultBarProps {
  readonly verdict: string;
  readonly tone: 'same' | 'different';
  readonly legend: readonly LegendKey[];
  /** Present only for views that can switch between differences and everything. */
  readonly filter?: ResultFilter;
  readonly onFilter?: (filter: ResultFilter) => void;
  readonly differenceCount?: number;
  readonly totalCount?: number;
  readonly nav?: ResultNav | undefined;
  readonly extra?: ReactNode;
}

/**
 * F3 / Shift+F3 step through the differences, the way they do in other
 * comparison tools. Only one view is on screen at a time, so one listener is
 * never fighting another.
 */
function useDifferenceKeys(nav: ResultNav | undefined): void {
  useEffect(() => {
    if (!nav) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'F3' || event.ctrlKey || event.altKey) return;
      event.preventDefault();
      if (event.shiftKey) nav.onPrevious();
      else nav.onNext();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [nav]);
}

/**
 * The strip above every result: the verdict in words, what every colour means,
 * the differences/everything switch and the previous/next buttons.
 */
export function ResultBar({
  verdict,
  tone,
  legend,
  filter,
  onFilter,
  differenceCount = 0,
  totalCount = 0,
  nav,
  extra,
}: ResultBarProps): ReactNode {
  useDifferenceKeys(nav);
  return (
    <div className="result-bar">
      <span className={`verdict ${tone}`} role="status">
        {verdict}
      </span>
      <span className="legend">
        {legend.map((key) => (
          <span key={key} className={`legend-item legend-${key}`} title={LEGEND_HINTS[key]}>
            <i aria-hidden="true" />
            {LEGEND_LABELS[key]}
          </span>
        ))}
      </span>
      {extra}
      <span className="result-bar-spacer" />
      {filter !== undefined && onFilter !== undefined && (
        <span className="segmented" role="group" aria-label="显示范围">
          <button
            type="button"
            className={filter === 'diff' ? 'active' : ''}
            aria-pressed={filter === 'diff'}
            onClick={() => onFilter('diff')}
            title="只显示两边不一样的项目"
          >
            仅不同项 <b>{differenceCount}</b>
          </button>
          <button
            type="button"
            className={filter === 'all' ? 'active' : ''}
            aria-pressed={filter === 'all'}
            onClick={() => onFilter('all')}
            title="显示全部项目，不同的用颜色标出"
          >
            全部 <b>{totalCount}</b>
          </button>
        </span>
      )}
      {nav && (
        <span className="diff-nav">
          <button
            type="button"
            onClick={nav.onPrevious}
            aria-label="上一处不同"
            title="上一处不同（Shift+F3）"
          >
            ‹
          </button>
          <span>
            {nav.position} / {nav.count}
          </span>
          <button
            type="button"
            onClick={nav.onNext}
            aria-label="下一处不同"
            title="下一处不同（F3）"
          >
            ›
          </button>
        </span>
      )}
      <span className="read-only" title={READ_ONLY_NOTE}>
        只读对比
      </span>
    </div>
  );
}

interface DifferenceNav {
  readonly nav: ResultNav;
  /** Index into the displayed rows of the difference the cursor is on. */
  readonly currentRow: number;
  /** Move the cursor to a displayed row and bring it into view. */
  readonly goTo: (displayedIndex: number) => void;
}

/** Step through a view's differences; `positions` are indexes into the rows on screen. */
function useDifferenceNav(
  positions: readonly number[],
  owner: unknown,
  reveal: (displayedIndex: number) => void,
): DifferenceNav | null {
  const [cursor, setCursor] = useScopedIndex(owner);
  const count = positions.length;
  const position = count === 0 ? 0 : Math.min(cursor, count - 1);
  const goTo = useCallback(
    (next: number): void => {
      const target = positions[next];
      if (target === undefined) return;
      setCursor(next);
      reveal(target);
    },
    [positions, reveal, setCursor],
  );
  const goToRow = useCallback(
    (displayedIndex: number): void => {
      const found = positions.indexOf(displayedIndex);
      if (found >= 0) setCursor(found);
      reveal(displayedIndex);
    },
    [positions, reveal, setCursor],
  );
  if (count === 0) return null;
  return {
    currentRow: positions[position] ?? 0,
    goTo: goToRow,
    nav: {
      position: position + 1,
      count,
      onPrevious: () => goTo((position - 1 + count) % count),
      onNext: () => goTo((position + 1) % count),
    },
  };
}

function Pane({
  path,
  side,
  meta,
  bodyRef,
  onScroll,
  children,
}: {
  path: string;
  side: Side | 'both';
  meta: readonly string[];
  bodyRef?: RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  children: ReactNode;
}): ReactNode {
  const { prefix, leaf } = splitPathLeaf(path);
  return (
    <section className="pane">
      <header className="pane-header">
        <span className={`pane-side ${side}`}>
          {side === 'left' ? '左' : side === 'right' ? '右' : '合'}
        </span>
        <div className="pane-path" title={path}>
          {path ? (
            <>
              <span className="pane-path-prefix">{prefix}</span>
              <span className="pane-path-leaf">{leaf}</span>
            </>
          ) : (
            `尚未选择${side === 'left' ? '左' : side === 'right' ? '右' : ''}侧`
          )}
        </div>
        <div className="pane-meta">
          {meta.map((item) => (
            <span key={item}>{item}</span>
          ))}
        </div>
      </header>
      <div className="pane-body" ref={bodyRef} onScroll={onScroll}>
        {children}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ text -- */

/** The last segment of a path, on either separator. */
function fileNameOf(path: string): string {
  const posix = path.replace(/\\/g, '/');
  return posix.slice(posix.lastIndexOf('/') + 1);
}

/** Tokens of a line, remembered while the same file is on screen. */
const tokenCache = new Map<string, Token[] | null>();
const TOKEN_CACHE_LIMIT = 6000;

function tokensFor(line: string, syntax: Syntax): Token[] | null {
  const key = `${syntax}\u0000${line}`;
  const cached = tokenCache.get(key);
  if (cached !== undefined) return cached;
  const tokens = tokenizeLine(line, syntax);
  tokenCache.set(key, tokens);
  if (tokenCache.size > TOKEN_CACHE_LIMIT) {
    const oldest = tokenCache.keys().next().value;
    if (oldest !== undefined) tokenCache.delete(oldest);
  }
  return tokens;
}

function Highlighted({ line, syntax }: { line: string; syntax: Syntax }): ReactNode {
  const tokens = tokensFor(line, syntax);
  if (!tokens) return <>{line}</>;
  return (
    <>
      {tokens.map((token, index) =>
        token.kind === 'plain' ? (
          <span key={index}>{token.text}</span>
        ) : (
          <span key={index} className={`tok-${token.kind}`}>
            {token.text}
          </span>
        ),
      )}
    </>
  );
}

function TextLineContent({
  text,
  segments,
  side,
  syntax,
}: {
  text: string;
  segments: readonly IntraSegment[];
  side: Side;
  syntax: Syntax;
}): ReactNode {
  // Colouring and the change marks are laid over the same characters, so a
  // changed line reads with the same colours as the lines around it.
  const spans = intersectTokens(text, tokensFor(text, syntax), segments, side);
  return (
    <>
      {spans.map((span, index) =>
        span.changed ? (
          <mark
            key={index}
            className={span.kind === 'plain' ? 'intra-change' : `intra-change tok-${span.kind}`}
          >
            {span.text}
          </mark>
        ) : (
          <span key={index} className={span.kind === 'plain' ? undefined : `tok-${span.kind}`}>
            {span.text}
          </span>
        ),
      )}
    </>
  );
}

/**
 * A `path = value` row of the structured view: the path is indented by its
 * depth so the document's shape is visible, and the value is coloured as JSON.
 */
function StructuredText({ line }: { line: string }): ReactNode {
  const { path, value } = splitStructured(line);
  return (
    <>
      <span
        className="struct-path"
        style={{ paddingLeft: `${Math.min(pathDepth(path), 12) * 12}px` }}
      >
        {path}
      </span>
      {value === '' ? null : (
        <>
          <span className="struct-eq"> = </span>
          <Highlighted line={value} syntax="json" />
        </>
      )}
    </>
  );
}

interface TextPaneProps {
  readonly diff: TextDiff;
  readonly path: string;
  readonly side: Side;
  /** Indexes into `diff.rows` of the lines to display. */
  readonly displayed: readonly number[];
  readonly lineH: number;
  readonly gutter: number;
  readonly wrap: boolean;
  readonly range: VirtualWindow;
  readonly current: ReadonlySet<number>;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
  readonly meta: readonly string[];
  readonly render: (row: DiffRow, side: Side) => ReactNode;
  readonly onJump: (row: DiffRow) => void;
}

function TextPane({
  diff,
  path,
  side,
  displayed,
  lineH,
  gutter,
  wrap,
  range,
  current,
  bodyRef,
  onScroll,
  meta,
  render,
  onJump,
}: TextPaneProps): ReactNode {
  const shown = wrap ? displayed.slice(0, WRAP_ROW_LIMIT) : displayed.slice(range.start, range.end);
  return (
    <Pane path={path} side={side} meta={meta} bodyRef={bodyRef} onScroll={onScroll}>
      {!wrap && <div className="v-spacer" style={{ height: range.start * lineH }} />}
      {shown.map((index) => {
        const row = diff.rows[index];
        if (row === undefined) return null;
        const mine = side === 'left' ? row.leftLine : row.rightLine;
        return (
          <div
            key={index}
            data-line={index}
            className={`text-line${wrap ? ' wrapping' : ''} row-${row.kind}${row.moved !== undefined ? ' row-moved' : ''}${
              row.ignored ? ' row-ignored' : ''
            }${current.has(index) ? ' current-diff' : ''}`}
            style={wrap ? undefined : { height: lineH }}
          >
            <span className="line-number" style={{ width: gutter }}>
              {mine ?? ''}
            </span>
            <span className="line-text">
              {mine === null ? null : render(row, side)}
              {row.moved !== undefined && mine !== null && (
                <button
                  type="button"
                  className="move-jump"
                  title={
                    side === 'left'
                      ? `这一行在右侧第 ${row.moved} 行；点击跳转`
                      : `这一行来自左侧第 ${row.moved} 行；点击跳转`
                  }
                  onClick={() => onJump(row)}
                >
                  {side === 'left' ? `→ 右 ${row.moved}` : `← 左 ${row.moved}`}
                </button>
              )}
            </span>
          </div>
        );
      })}
      {!wrap && (
        <div
          className="v-spacer"
          style={{ height: Math.max(0, displayed.length - range.end) * lineH }}
        />
      )}
      {displayed.length === 0 && <p className="pane-empty">没有可显示的行</p>}
      {wrap && displayed.length > WRAP_ROW_LIMIT && (
        <p className="pane-note">
          自动换行时最多显示前 {WRAP_ROW_LIMIT} 行；关闭换行即可查看全部 {displayed.length} 行。
        </p>
      )}
    </Pane>
  );
}

/**
 * The whole comparison as one narrow strip: a mark for every row that
 * differs, and a window showing which part is on screen. Clicking moves there.
 */
function DiffOverview({
  rows,
  displayed,
  start,
  end,
  onJump,
}: {
  rows: readonly DiffRow[];
  displayed: readonly number[];
  start: number;
  end: number;
  onJump: (displayedIndex: number) => void;
}): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null);
  const height = Math.min(displayed.length, 1200);
  useEffect(() => {
    const canvas = ref.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, height);
    const styles = getComputedStyle(canvas);
    const inks = {
      delete: styles.getPropertyValue('--only-left-ink'),
      insert: styles.getPropertyValue('--only-right-ink'),
      replace: styles.getPropertyValue('--changed-ink'),
      moved: styles.getPropertyValue('--type-ink'),
    };
    for (const [position, index] of displayed.entries()) {
      const row = rows[index];
      if (row === undefined || row.kind === 'equal' || row.ignored) continue;
      context.fillStyle = inks[row.moved !== undefined ? 'moved' : row.kind];
      context.fillRect(0, Math.floor((position / displayed.length) * height), canvas.width, 1);
    }
  }, [rows, displayed, height]);
  const total = displayed.length;
  const top = total === 0 ? 0 : (start / total) * 100;
  const bottom = total === 0 ? 0 : (end / total) * 100;
  return (
    <div
      className="diff-overview"
      title="差异总览：每一道颜色是一处不同；点击可跳到对应位置"
      onClick={(event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.height === 0 || total === 0) return;
        onJump(
          Math.min(
            total - 1,
            Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * total)),
          ),
        );
      }}
    >
      <canvas ref={ref} width={12} height={Math.max(1, height)} />
      <span
        className="overview-window"
        style={{ top: `${top}%`, height: `${Math.max(1.5, bottom - top)}%` }}
      />
    </div>
  );
}

/**
 * Both sides in one column, in reading order: removed lines, then added ones,
 * like a patch. Each row keeps both line numbers, so a reader still sees where
 * a line came from and where it went.
 */
function SingleTextPane({
  diff,
  displayed,
  lineH,
  gutter,
  wrap,
  current,
  meta,
  path,
  bodyRef,
  onScroll,
  render,
  onJump,
}: Omit<TextPaneProps, 'side' | 'range'>): ReactNode {
  // Both layouts bound what they draw at once; the rows are already only the
  // differences plus context unless the reader asked for everything.
  const shown = displayed.slice(0, WRAP_ROW_LIMIT);
  return (
    <Pane path={path} side="both" meta={meta} bodyRef={bodyRef} onScroll={onScroll}>
      {shown.map((index) => {
        const row = diff.rows[index];
        if (row === undefined) return null;
        const line = (side: Side): ReactNode => {
          const mine = side === 'left' ? row.leftLine : row.rightLine;
          if (mine === null) return null;
          return (
            <div
              key={side}
              data-line={index}
              className={`text-line${wrap ? ' wrapping' : ''} row-${row.kind}${row.moved !== undefined ? ' row-moved' : ''}${
                row.ignored ? ' row-ignored' : ''
              }${current.has(index) ? ' current-diff' : ''}`}
              style={wrap ? undefined : { height: lineH }}
            >
              <span className="line-number pair" style={{ width: gutter * 2 + 10 }}>
                <span className={side === 'left' ? 'is-left' : ''}>{row.leftLine ?? ''}</span>
                <span className={side === 'right' ? 'is-right' : ''}>{row.rightLine ?? ''}</span>
              </span>
              <span className="line-marker" aria-label={side === 'left' ? '仅左侧有' : '仅右侧有'}>
                {row.kind === 'replace' ? '~' : side === 'left' ? '-' : '+'}
              </span>
              <span className="line-text">
                {render(row, side)}
                {row.moved !== undefined && (
                  <button
                    type="button"
                    className="move-jump"
                    title={
                      side === 'left'
                        ? `这一行在右侧第 ${row.moved} 行；点击跳转`
                        : `这一行来自左侧第 ${row.moved} 行；点击跳转`
                    }
                    onClick={() => onJump(row)}
                  >
                    {side === 'left' ? `→ 右 ${row.moved}` : `← 左 ${row.moved}`}
                  </button>
                )}
              </span>
            </div>
          );
        };
        return (
          <div key={index} className="single-row">
            {line('left')}
            {line('right')}
          </div>
        );
      })}
      {displayed.length === 0 && <p className="pane-empty">没有可显示的行</p>}
      {displayed.length > WRAP_ROW_LIMIT && (
        <p className="pane-note">
          单栏视图最多显示前 {WRAP_ROW_LIMIT} 行；切换回并排视图即可查看全部 {displayed.length} 行。
        </p>
      )}
    </Pane>
  );
}

export interface TextExtras {
  readonly diff: TextDiff;
  readonly leftPath: string;
  readonly rightPath: string;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  readonly wrap: boolean;
  readonly onWrap: (value: boolean) => void;
  readonly layout: TextLayout;
  readonly onLayout: (value: TextLayout) => void;
  /** True when syntax colouring is on. */
  readonly syntax: boolean;
  readonly onSyntax: (value: boolean) => void;
  /** Switches between reading as text and reading as JSON by structure. */
  readonly onSwitchView: () => void;
}

export const DualTextDiff = memo(function DualTextDiff({
  diff,
  leftPath,
  rightPath,
  search,
  onSearch,
  wrap,
  onWrap,
  layout,
  onLayout,
  syntax,
  onSyntax,
  onSwitchView,
  filter,
  onFilter,
  font,
}: ViewProps & TextExtras): ReactNode {
  const { leftRef, rightRef, onLeftScroll, onRightScroll } = usePairedScroll();
  const lineH = lineHeightFor(font);
  const indexes = useMemo(() => selectTextRows(diff.rows, filter), [diff.rows, filter]);
  const query = search.trim().toLowerCase();
  const displayed = useMemo(
    () =>
      indexes.filter((index) => {
        if (query.length === 0) return true;
        const row = diff.rows[index];
        return (
          row !== undefined &&
          `${row.leftText ?? ''} ${row.rightText ?? ''}`.toLowerCase().includes(query)
        );
      }),
    [indexes, query, diff.rows],
  );
  const positions = useMemo(
    () => textDifferencePositions(diff.rows, displayed),
    [diff.rows, displayed],
  );
  const virtual = !wrap && layout === 'side';
  const range = useVirtualWindow(displayed.length, lineH, leftRef, 10, virtual);

  const reveal = useCallback(
    (displayedIndex: number): void => {
      const index = displayed[displayedIndex];
      if (index === undefined) return;
      for (const ref of [leftRef, rightRef]) {
        const element = ref.current;
        if (!element) continue;
        if (wrap) {
          element.querySelector(`[data-line="${index}"]`)?.scrollIntoView({ block: 'center' });
        } else {
          element.scrollTop = scrollOffsetForRow(displayedIndex, lineH, element.clientHeight);
        }
      }
    },
    [displayed, leftRef, rightRef, wrap, lineH],
  );
  const navigator = useDifferenceNav(positions, diff, reveal);
  const current = useMemo(
    () =>
      new Set<number>(
        navigator ? [displayed[navigator.currentRow] ?? -1].filter((v) => v >= 0) : [],
      ),
    [navigator, displayed],
  );

  // A new result, filter or search starts at the first difference.
  useEffect(() => {
    reveal(positions[0] ?? 0);
  }, [diff, filter, query, positions, reveal]);

  const gutter = useMemo(() => {
    let largest = 0;
    for (const row of diff.rows) largest = Math.max(largest, row.leftLine ?? 0, row.rightLine ?? 0);
    return Math.max(3, String(largest).length) * Math.round(font * 0.64) + 18;
  }, [diff.rows, font]);

  const structured = diff.mode === 'structured';
  const syntaxName = useMemo(() => syntaxForFileName(fileNameOf(rightPath)), [rightPath]);
  const render = useCallback(
    (row: DiffRow, side: Side): ReactNode => {
      const text = side === 'left' ? row.leftText : row.rightText;
      if (text === null) return null;
      if (structured) return <StructuredText line={text} />;
      if (row.intra && row.intra.length > 0) {
        return (
          <TextLineContent
            text={text}
            segments={row.intra}
            side={side}
            syntax={syntax ? syntaxName : 'plain'}
          />
        );
      }
      if (syntax && syntaxName !== 'plain') return <Highlighted line={text} syntax={syntaxName} />;
      return <>{text}</>;
    },
    [structured, syntax, syntaxName],
  );

  // A moved line is a difference like any other: the cursor steps onto it and
  // the row is highlighted, wherever its counterpart ended up.
  const lineMap = useMemo(() => {
    const left = new Map<number, number>();
    const right = new Map<number, number>();
    for (const [position, index] of displayed.entries()) {
      const row = diff.rows[index];
      if (row === undefined) continue;
      if (row.leftLine !== null) left.set(row.leftLine, position);
      if (row.rightLine !== null) right.set(row.rightLine, position);
    }
    return { left, right };
  }, [diff.rows, displayed]);
  const jumpToLine = useCallback(
    (side: Side, line: number): void => {
      const position = side === 'left' ? lineMap.left.get(line) : lineMap.right.get(line);
      if (position === undefined) return;
      navigator?.goTo(position);
    },
    [lineMap, navigator, positions],
  );
  const onJump = useCallback(
    (row: DiffRow): void => {
      if (row.moved === undefined) return;
      jumpToLine(row.kind === 'delete' ? 'right' : 'left', row.moved);
    },
    [jumpToLine],
  );

  const metaFor = useCallback(
    (side: Side): readonly string[] => {
      if (structured) return ['按结构', `${displayed.length} 项`];
      const profile = diff.profile?.[side];
      return [...(profile ? [describeProfile(profile)] : []), `${displayed.length} 行`];
    },
    [structured, diff.profile, displayed.length],
  );

  const stats = diff.stats;
  const differenceCount = stats.deleted + stats.inserted + stats.replaced;
  const searching = query.length > 0;
  const profiles = diff.profile;
  const formNote =
    profiles && formsDiffer(profiles.left, profiles.right)
      ? `两侧格式不同：左侧 ${describeProfile(profiles.left)}；右侧 ${describeProfile(profiles.right)}`
      : '';

  return (
    <>
      <ResultBar
        verdict={`${textHeadline(stats)}${diff.approximate ? ' · 文件改动量很大，部分区域为近似对齐' : ''}`}
        tone={differenceCount === 0 && stats.moved === 0 ? 'same' : 'different'}
        legend={
          stats.moved > 0
            ? ['leftOnly', 'rightOnly', 'modified', 'moved']
            : ['leftOnly', 'rightOnly', 'modified']
        }
        filter={filter}
        onFilter={onFilter}
        differenceCount={differenceCount}
        totalCount={diff.rows.length}
        nav={navigator?.nav}
        extra={
          <>
            {diff.canStructure && (
              <span className="segmented" role="group" aria-label="读取方式">
                <button
                  type="button"
                  className={structured ? 'active' : ''}
                  aria-pressed={structured}
                  onClick={() => !structured && onSwitchView()}
                  title="按 JSON 的路径比较：键的顺序和缩进不同不算差异"
                >
                  按结构
                </button>
                <button
                  type="button"
                  className={structured ? '' : 'active'}
                  aria-pressed={!structured}
                  onClick={() => structured && onSwitchView()}
                  title="逐行比较原始文本"
                >
                  按文本
                </button>
              </span>
            )}
            <span className="segmented" role="group" aria-label="布局">
              <button
                type="button"
                className={layout === 'side' ? 'active' : ''}
                aria-pressed={layout === 'side'}
                onClick={() => onLayout('side')}
                title="左右两栏对照"
              >
                并排
              </button>
              <button
                type="button"
                className={layout === 'single' ? 'active' : ''}
                aria-pressed={layout === 'single'}
                onClick={() => onLayout('single')}
                title="两栏合一，像补丁一样按顺序阅读"
              >
                单栏
              </button>
            </span>
            <input
              className="result-search"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder={searching ? `匹配 ${displayed.length} 行` : '查找内容'}
              aria-label="查找内容"
            />
            <label className="checkbox compact">
              <input
                type="checkbox"
                checked={wrap}
                onChange={(event) => onWrap(event.target.checked)}
              />
              自动换行
            </label>
            <label className="checkbox compact">
              <input
                type="checkbox"
                checked={syntax}
                onChange={(event) => onSyntax(event.target.checked)}
              />
              语法着色
            </label>
          </>
        }
      />
      {formNote && <p className="form-note">{formNote}。文字相同而格式不同，也是一处差异。</p>}
      {layout === 'single' ? (
        <div className="dual-pane single-column">
          <SingleTextPane
            diff={diff}
            displayed={displayed}
            lineH={lineH}
            gutter={gutter}
            wrap={wrap}
            current={current}
            meta={[`左侧 ${metaFor('left').join(' · ')}　右侧 ${metaFor('right').join(' · ')}`]}
            path={`${leftPath}  ↔  ${rightPath}`}
            bodyRef={leftRef}
            onScroll={onLeftScroll}
            render={render}
            onJump={onJump}
          />
        </div>
      ) : (
        <div className="dual-pane with-overview">
          <TextPane
            diff={diff}
            path={leftPath}
            side="left"
            displayed={displayed}
            lineH={lineH}
            gutter={gutter}
            wrap={wrap}
            range={range}
            current={current}
            bodyRef={leftRef}
            onScroll={onLeftScroll}
            meta={metaFor('left')}
            render={render}
            onJump={onJump}
          />
          <DiffOverview
            rows={diff.rows}
            displayed={displayed}
            start={range.start}
            end={range.end}
            onJump={reveal}
          />
          <TextPane
            diff={diff}
            path={rightPath}
            side="right"
            displayed={displayed}
            lineH={lineH}
            gutter={gutter}
            wrap={wrap}
            range={range}
            current={current}
            bodyRef={rightRef}
            onScroll={onRightScroll}
            meta={metaFor('right')}
            render={render}
            onJump={onJump}
          />
        </div>
      )}
    </>
  );
});

/* ---------------------------------------------------------------- folder -- */

function KindIcon({ kind }: { kind: TreeNode['kind'] }): ReactNode {
  if (kind === 'dir') {
    return (
      <svg className="kind-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path
          d="M1.5 3.5h4.6l1.4 1.8h6.9v7.7h-13z"
          fill="#f7c948"
          stroke="#d99b1c"
          strokeWidth="0.8"
        />
      </svg>
    );
  }
  return (
    <svg className="kind-icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 1.5h6l3 3v10h-9z" fill="#fff" stroke="#9aa8b8" strokeWidth="0.9" />
      <path d="M9.5 1.5v3h3" fill="none" stroke="#9aa8b8" strokeWidth="0.9" />
    </svg>
  );
}

/**
 * The entry's own verdict. A folder whose contents differ must not read as
 * "相同", and a file that lives under another name on the other side is
 * "moved", not "lost" or "new".
 */
/** Two-word badges keep their meaning when a pane is too narrow for a sentence. */
const SHORT_STATUS_LABELS: Record<EntryStatus, string> = {
  leftOnly: '仅左',
  rightOnly: '仅右',
  modified: '内容异',
  typeChanged: '类型异',
  equal: '相同',
};

function entryLabel(node: TreeNode): {
  readonly label: string;
  readonly short: string;
  readonly tone: string;
} {
  if (node.kind === 'dir') {
    if (node.differences !== undefined)
      return {
        label: `${node.differences} 处不同`,
        short: `${node.differences} 不同`,
        tone: 'contains',
      };
    return subtreeDiffers(node)
      ? { label: '内有不同', short: '内有异', tone: 'contains' }
      : { label: '相同', short: '相同', tone: 'equal' };
  }
  if (node.counterpart !== undefined) {
    return node.status === 'leftOnly'
      ? { label: '移动到右侧', short: '移至右', tone: 'moved' }
      : { label: '来自左侧', short: '来自左', tone: 'moved' };
  }
  return {
    label: STATUS_LABELS[node.status],
    short: SHORT_STATUS_LABELS[node.status],
    tone: node.status,
  };
}

/** Why the two sides differ, in the words a person can check. */
export function entryReason(node: TreeNode): string {
  if (node.counterpart !== undefined) {
    const side = node.status === 'leftOnly' ? '右侧' : '左侧';
    return `同一内容在${side}：${node.counterpart}`;
  }
  if (node.difference) return describeDifference(node);
  if (node.kind === 'dir' && node.differences !== undefined) {
    return `内含 ${node.differences} 个不同的文件`;
  }
  return '';
}

/**
 * One hidden span, styled like the table, measures text in the font the user
 * actually sees. Canvas measurement with a guessed family understates CJK and
 * can make auto-fit narrow the column it was meant to widen.
 */
let measureSpan: HTMLSpanElement | undefined;

function measureText(text: string, font: number): number {
  if (typeof document === 'undefined') return text.length * font * 0.9;
  let span = measureSpan;
  if (span === undefined) {
    span = document.createElement('span');
    span.style.cssText =
      'position:absolute;left:-99999px;top:0;white-space:pre;visibility:hidden;pointer-events:none;';
    document.body.appendChild(span);
    measureSpan = span;
  }
  const table = document.querySelector('.explorer-table');
  const style = table ? getComputedStyle(table) : null;
  span.style.font = style ? style.font : `${font}px ui-sans-serif, system-ui, sans-serif`;
  span.textContent = text;
  return span.getBoundingClientRect().width;
}

/** Samples for one column, taken from every row so auto-fit never guesses. */
function columnSamples(key: FolderColumnKey, rows: readonly FlatEntry[]): readonly string[] {
  switch (key) {
    case 'status':
      return rows.map(({ node }) => entryLabel(node).label);
    case 'name':
      return rows.map(({ node, depth }) => `${'　'.repeat(depth)}${node.name}`);
    case 'kind':
      return rows.map(({ node }) => attributeText('kind', node, undefined));
    case 'reason':
      return rows.map(({ node }) => entryReason(node));
    default:
      return rows.flatMap(({ node }) =>
        [node.left, node.right].flatMap((meta) => attributeText(key, node, meta)),
      );
  }
}

/** Human-facing name of every folder column, shared by the header and the chooser. */
export const FOLDER_COLUMN_LABELS: Record<FolderColumnKey, string> = {
  status: '状态',
  name: '名称',
  kind: '类型',
  date: '修改时间',
  size: '大小',
  mode: '权限',
  hash: 'SHA-256',
  reason: '差异原因',
};

/** Extra room a cell needs beyond its text: padding, icon, indent. */
const COLUMN_PADDING: Record<FolderColumnKey, number> = {
  status: 22,
  name: 42,
  kind: 20,
  date: 18,
  size: 18,
  mode: 20,
  hash: 20,
  reason: 20,
};

/**
 * A set of paths that belongs to one result: switching to another comparison
 * starts from `initial` again, without the view resetting it by hand.
 */
function useScopedSet(owner: unknown, initial: readonly string[]) {
  const [state, setState] = useState<{ owner: unknown; paths: ReadonlySet<string> }>({
    owner: undefined,
    paths: new Set(),
  });
  const paths = state.owner === owner ? state.paths : new Set(initial);
  const update = useCallback(
    (change: (current: ReadonlySet<string>) => ReadonlySet<string>): void =>
      setState((current) => ({
        owner,
        paths: change(current.owner === owner ? current.paths : new Set(initial)),
      })),
    // `initial` describes the owner's starting state; the owner scopes the result.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [owner],
  );
  return [paths, update] as const;
}

interface TreePaneProps {
  readonly rows: readonly FlatEntry[];
  readonly root: string;
  readonly side: Side;
  readonly rowH: number;
  readonly selectedPath: string | null;
  readonly collapsed: ReadonlySet<string>;
  readonly current: ReadonlySet<number>;
  readonly onSelect: (node: TreeNode) => void;
  readonly onToggle: (node: TreeNode) => void;
  readonly onOpen: (node: TreeNode) => void;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
  readonly columns: FolderColumnWidths;
  /** Content columns only: the status lives in its own lane between the panes. */
  readonly visible: readonly FolderColumnKey[];
  /** One window shared by all three lanes, so every row stays aligned. */
  readonly range: VirtualWindow;
  readonly onGripDown: (key: FolderColumnKey, event: ReactPointerEvent<HTMLElement>) => void;
  readonly dragging: FolderColumnKey | null;
}

function TreePane({
  rows,
  root,
  side,
  rowH,
  selectedPath,
  collapsed,
  current,
  onSelect,
  onToggle,
  onOpen,
  bodyRef,
  onScroll,
  columns,
  visible,
  range,
  onGripDown,
  dragging,
}: TreePaneProps): ReactNode {
  const headers = FOLDER_COLUMN_LABELS;
  return (
    <Pane
      path={root}
      side={side}
      meta={[`${rows.length} 项`]}
      bodyRef={bodyRef}
      onScroll={onScroll}
    >
      <table className="explorer-table" style={{ minWidth: totalColumnWidth(columns, visible) }}>
        <colgroup>
          {visible.map((key) => (
            <col key={key} className={`col-${key}`} style={{ width: columns[key] }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {visible.map((key) => (
              <th key={key} className={`col-${key}`} title={headers[key]}>
                <span>{headers[key]}</span>
                <span
                  className={`col-grip${dragging === key ? ' active' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`调整「${headers[key]}」列宽，可左右拖动`}
                  title="左右拖动调整列宽"
                  onPointerDown={(event) => onGripDown(key, event)}
                />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="v-spacer" style={{ height: range.start * rowH }}>
            <td colSpan={visible.length} />
          </tr>
          {rows.slice(range.start, range.end).map(({ node, depth }, offset) => {
            const meta = side === 'left' ? node.left : node.right;
            const label = entryLabel(node);
            const reason = entryReason(node);
            const position = range.start + offset;
            const isCollapsed = collapsed.has(node.path);
            const cell = (key: FolderColumnKey): ReactNode => {
              switch (key) {
                case 'status':
                  return (
                    <td className="col-status">
                      <span className={`status-chip chip-${label.tone}`}>
                        <span className="status-long">{label.label}</span>
                        <span className="status-short">{label.short}</span>
                      </span>
                    </td>
                  );
                case 'name':
                  return (
                    <td className="col-name" style={{ paddingLeft: 8 + depth * 14 }}>
                      {node.kind === 'dir' ? (
                        <button
                          type="button"
                          className={`tree-caret${isCollapsed ? ' collapsed' : ''}`}
                          aria-label={isCollapsed ? `展开 ${node.name}` : `折叠 ${node.name}`}
                          aria-expanded={!isCollapsed}
                          onClick={(event) => {
                            event.stopPropagation();
                            onToggle(node);
                          }}
                        >
                          <KindIcon kind="dir" />
                        </button>
                      ) : (
                        <KindIcon kind={node.kind} />
                      )}
                      <span className="tree-name">{node.name}</span>
                      {node.counterpart !== undefined && (
                        <span className="rename-hint" title={node.counterpart}>
                          {node.status === 'leftOnly' ? '→' : '←'} {node.counterpart}
                        </span>
                      )}
                    </td>
                  );
                case 'reason':
                  return (
                    <td className={reason ? 'col-reason' : 'col-reason missing'}>
                      {reason || '—'}
                    </td>
                  );
                default: {
                  const text = attributeText(key, node, meta);
                  const full = key === 'hash' ? meta?.sha256 : undefined;
                  return (
                    <td
                      className={`col-${key}${meta ? '' : ' missing'}${key === 'hash' ? ' mono' : ''}`}
                      title={full ?? text}
                    >
                      {text}
                    </td>
                  );
                }
              }
            };
            return (
              <tr
                key={node.path}
                data-path={node.path}
                className={`tree-row row-${label.tone}${node.path === selectedPath ? ' selected' : ''}${
                  current.has(position) ? ' current-diff' : ''
                }`}
                style={{ height: rowH }}
                title={`${joinPath(root, node.path)} · ${label.label}${reason ? ` · ${reason}` : ''}`}
                onClick={() => (node.kind === 'dir' ? onToggle(node) : onSelect(node))}
                onDoubleClick={() => (node.kind === 'dir' ? onToggle(node) : onOpen(node))}
              >
                {visible.map(cell)}
              </tr>
            );
          })}
          <tr className="v-spacer" style={{ height: Math.max(0, rows.length - range.end) * rowH }}>
            <td colSpan={visible.length} />
          </tr>
        </tbody>
      </table>
      {rows.length === 0 && <p className="pane-empty">没有可显示的项目</p>}
    </Pane>
  );
}

interface StatusPaneProps {
  readonly rows: readonly FlatEntry[];
  readonly rowH: number;
  readonly range: VirtualWindow;
  readonly current: ReadonlySet<number>;
  readonly selectedPath: string | null;
  readonly width: number;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
  readonly onGripDown: (key: FolderColumnKey, event: ReactPointerEvent<HTMLElement>) => void;
  readonly dragging: boolean;
}

/**
 * One verdict per row, in a lane of its own between the two panes. Status
 * describes the pair, not one file, so it is shown once rather than twice;
 * both content panes then begin with the name and stay aligned. The lane uses
 * the same row height, virtual window and sticky header as the panes, so a
 * chip always sits beside the files it refers to.
 */
function StatusPane({
  rows,
  rowH,
  range,
  current,
  selectedPath,
  width,
  bodyRef,
  onScroll,
  onGripDown,
  dragging,
}: StatusPaneProps): ReactNode {
  return (
    <section className="status-pane" aria-label="对比状态">
      <header className="status-pane-header">
        <span className="status-lane-title">状态</span>
      </header>
      <div className="status-pane-body" ref={bodyRef} onScroll={onScroll}>
        <table className="explorer-table status-table" style={{ minWidth: width }}>
          <colgroup>
            <col className="col-status" style={{ width }} />
          </colgroup>
          <thead>
            <tr>
              <th className="col-status" title="这一行左右两侧的比较结果">
                <span>状态</span>
                <span
                  className={`col-grip${dragging ? ' active' : ''}`}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="调整状态栏宽度，可左右拖动"
                  title="左右拖动调整状态栏宽度"
                  onPointerDown={(event) => onGripDown('status', event)}
                />
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="v-spacer" style={{ height: range.start * rowH }}>
              <td />
            </tr>
            {rows.slice(range.start, range.end).map(({ node }, offset) => {
              const label = entryLabel(node);
              const position = range.start + offset;
              return (
                <tr
                  key={node.path}
                  data-path={node.path}
                  className={`status-row row-${label.tone}${
                    node.path === selectedPath ? ' selected' : ''
                  }${current.has(position) ? ' current-diff' : ''}`}
                  style={{ height: rowH }}
                  title={label.label}
                >
                  <td className="col-status">
                    <span className={`status-chip chip-${label.tone}`}>
                      <span className="status-long">{label.label}</span>
                      <span className="status-short">{label.short}</span>
                    </span>
                  </td>
                </tr>
              );
            })}
            <tr
              className="v-spacer"
              style={{ height: Math.max(0, rows.length - range.end) * rowH }}
            >
              <td />
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

export interface TreeExtras {
  readonly tree: TreeComparison;
  readonly selectedPath: string | null;
  readonly onSelect: (node: TreeNode) => void;
  readonly onOpen: (node: TreeNode) => void;
  /** Copy the selected file to the other side, after the app's confirmation. */
  readonly onCopy: (node: TreeNode, direction: 'leftToRight' | 'rightToLeft') => void;
  readonly columns: FolderColumnWidths;
  readonly onColumns: (next: FolderColumnWidths) => void;
  readonly onResetColumns: () => void;
  readonly columnVisibility: FolderColumnVisibility;
  readonly onColumnVisibility: (next: FolderColumnVisibility) => void;
}

export const DualTreeView = memo(function DualTreeView({
  tree,
  filter,
  onFilter,
  font,
  selectedPath,
  onSelect,
  onOpen,
  onCopy,
  columns,
  onColumns,
  onResetColumns,
  columnVisibility,
  onColumnVisibility,
}: ViewProps & TreeExtras): ReactNode {
  const { leftRef, rightRef, statusRef, onLeftScroll, onRightScroll, onStatusScroll } =
    usePairedScroll({ horizontal: true, triple: true });
  const visible = useMemo(() => visibleFolderColumns(columnVisibility), [columnVisibility]);
  const contentVisible = useMemo(() => contentFolderColumns(visible), [visible]);
  const resize = useColumnResize(
    useCallback(
      (key: FolderColumnKey, delta: number): void =>
        onColumns(resizeFolderColumn(columns, key, delta)),
      [columns, onColumns],
    ),
  );
  const rowH = tableRowHeightFor(font);
  // Every file and folder is listed from the start. Folding identical folders
  // is still one click away, but hiding them by default would mean a reader
  // cannot see everything that took part in the comparison.
  const equalFolders = useMemo(() => equalFolderPaths(tree.entries), [tree.entries]);
  const [collapsed, setCollapsed] = useScopedSet(tree, []);
  const [activeStatuses, setActiveStatuses] = useState<ReadonlySet<EntryStatus>>(new Set());
  const rows = useMemo(
    () => flattenTree(tree.entries, 0, (node) => collapsed.has(node.path)),
    [tree.entries, collapsed],
  );
  // Auto-fit runs over every row, not just the visible window, so dragging
  // sideways never reveals a name that was missed by the measurement.
  const autoFit = useCallback((): void => {
    const next: FolderColumnWidths = { ...columns };
    for (const key of visible) {
      next[key] = fittedColumnWidth(
        key,
        columnSamples(key, rows),
        (text) => measureText(text, font),
        COLUMN_PADDING[key],
      );
    }
    onColumns(next);
  }, [columns, rows, font, onColumns, visible]);
  // Show every name in full by default. Measure all rows once when the view
  // opens and only grow columns that are too narrow: a width the reader
  // dragged wider is never shrunk, and fitting once means a deliberate
  // narrowing is not undone by the next render.
  const fittedOnce = useRef(false);
  useEffect(() => {
    if (fittedOnce.current || rows.length === 0) return;
    fittedOnce.current = true;
    const fitted: Partial<Record<FolderColumnKey, number>> = {};
    for (const key of visible) {
      fitted[key] = fittedColumnWidth(
        key,
        columnSamples(key, rows),
        (text) => measureText(text, font),
        COLUMN_PADDING[key],
      );
    }
    const grown = grownColumnWidths(columns, fitted);
    if (grown !== columns) onColumns(grown);
  }, [rows, visible, columns, font, onColumns]);
  // A folder that holds a differing file stays, or the file would appear
  // without the path that leads to it.
  const filtered = useMemo(
    () => (filter === 'diff' ? rows.filter((row) => subtreeDiffers(row.node)) : rows),
    [rows, filter],
  );
  const statusIndexes = useMemo(
    () => rowsWithStatus(filtered, activeStatuses),
    [filtered, activeStatuses],
  );
  const displayed = useMemo(
    () =>
      activeStatuses.size === 0
        ? filtered
        : statusIndexes.flatMap((index) => {
            const row = filtered[index];
            return row ? [row] : [];
          }),
    [filtered, statusIndexes, activeStatuses.size],
  );
  // One virtual window drives all three lanes, so a status chip never drifts
  // away from the two rows it describes.
  const range = useVirtualWindow(displayed.length, rowH, leftRef, 10);
  const counts = useMemo(() => statusCounts(filtered), [filtered]);
  // The cursor steps from file to file; a folder is a place, not a difference.
  const positions = useMemo(
    () =>
      displayed.flatMap((row, index) =>
        row.node.kind === 'dir' || row.node.status === 'equal' ? [] : [index],
      ),
    [displayed],
  );

  const reveal = useCallback(
    (displayedIndex: number): void => {
      for (const ref of [leftRef, rightRef, statusRef]) {
        const element = ref.current;
        if (element)
          element.scrollTop = scrollOffsetForRow(displayedIndex, rowH, element.clientHeight);
      }
    },
    [leftRef, rightRef, statusRef, rowH],
  );
  const navigator = useDifferenceNav(positions, tree, reveal);
  const current = useMemo(
    () => new Set<number>(navigator ? [navigator.currentRow] : []),
    [navigator],
  );

  useEffect(() => {
    reveal(positions[0] ?? 0);
  }, [tree, filter, positions, reveal]);

  const toggle = useCallback(
    (node: TreeNode): void =>
      setCollapsed((current) => {
        const next = new Set(current);
        if (next.has(node.path)) next.delete(node.path);
        else next.add(node.path);
        return next;
      }),
    [setCollapsed],
  );

  const differing = countDifferingFiles(tree.entries);
  const selectedNode =
    selectedPath === null ? undefined : rows.find((row) => row.node.path === selectedPath)?.node;
  const canOpen = selectedNode?.kind === 'file' && selectedNode.left && selectedNode.right;
  const copyable = selectedNode !== undefined && canCopy(selectedNode) ? selectedNode : undefined;
  const summary = tree.summary;
  // One number for "how many files differ", used by the verdict and the
  // differences-only counter alike, so the two can never disagree.
  const differenceCount = differing;
  const notes: string[] = [];
  if (tree.timeShiftMs !== undefined) notes.push(describeTimeShift(tree.timeShiftMs));
  if (tree.renamed !== undefined)
    notes.push(`识别出 ${tree.renamed} 个重命名或移动的文件；它们不是新增或丢失。`);
  // A file that only moved is named in the verdict rather than silently counted.
  const movedNote = tree.renamed ? `，其中 ${tree.renamed} 个只是位置不同` : '';

  const statusFilters = (['leftOnly', 'rightOnly', 'modified', 'typeChanged'] as const).filter(
    (status) => counts[status] > 0,
  );

  return (
    <>
      <ResultBar
        verdict={
          differing === 0
            ? `两侧完全相同（${summary.equal} 个文件逐项一致）`
            : `两侧有 ${differing} 个文件不同${movedNote}`
        }
        tone={differing === 0 ? 'same' : 'different'}
        legend={[...statusFilters, ...(tree.renamed ? (['moved'] as const) : [])]}
        filter={filter}
        onFilter={onFilter}
        differenceCount={differenceCount}
        totalCount={rows.length}
        nav={navigator?.nav}
        extra={
          <>
            {statusFilters.length > 1 && (
              <span className="status-filters" role="group" aria-label="按状态筛选">
                {statusFilters.map((status) => {
                  const active = activeStatuses.has(status);
                  return (
                    <button
                      key={status}
                      type="button"
                      className={`status-filter chip-${status}${active ? ' active' : ''}`}
                      aria-pressed={active}
                      title={active ? '点击恢复显示全部状态' : '只显示这种状态的文件'}
                      onClick={() =>
                        setActiveStatuses((current) => {
                          const next = new Set(current);
                          if (next.has(status)) next.delete(status);
                          else next.add(status);
                          return next;
                        })
                      }
                    >
                      {STATUS_LABELS[status]} <b>{counts[status]}</b>
                    </button>
                  );
                })}
              </span>
            )}
            <button
              type="button"
              className="ghost compact"
              title="展开全部文件夹"
              onClick={() => setCollapsed(() => new Set())}
            >
              全部展开
            </button>
            <button
              type="button"
              className="ghost compact"
              title="折叠内容完全相同的文件夹"
              onClick={() => setCollapsed(() => new Set(equalFolders))}
            >
              收起相同文件夹
            </button>
            <details className="column-chooser">
              <summary className="ghost compact" title="选择要显示的文件属性列">
                列设置 ▾
              </summary>
              <div className="column-chooser-menu" role="group" aria-label="选择显示的属性列">
                {FOLDER_COLUMN_KEYS.filter((key) => key !== 'status').map((key) => {
                  const pinned = key === 'name';
                  return (
                    <label key={key} className={pinned ? 'pinned' : ''}>
                      <input
                        type="checkbox"
                        checked={columnVisibility[key]}
                        disabled={pinned}
                        onChange={() =>
                          onColumnVisibility(toggleFolderColumn(columnVisibility, key))
                        }
                      />
                      <span>{FOLDER_COLUMN_LABELS[key]}</span>
                      {pinned && <em title="名称始终显示">固定</em>}
                    </label>
                  );
                })}
                <p className="column-chooser-note">状态在两栏之间单独显示，不占用任一栏的宽度。</p>
                <div className="column-chooser-actions">
                  <button
                    type="button"
                    className="ghost compact"
                    onClick={() => onColumnVisibility({ ...DEFAULT_FOLDER_COLUMN_VISIBILITY })}
                  >
                    恢复默认
                  </button>
                </div>
              </div>
            </details>
            <button
              type="button"
              className="ghost compact"
              title="按最长的内容自动调整每一列的宽度"
              onClick={autoFit}
            >
              自适应列宽
            </button>
            <button
              type="button"
              className="ghost compact"
              title="恢复各列的默认宽度"
              onClick={onResetColumns}
            >
              重置列宽
            </button>
            {copyable && (
              <>
                {copyable.left !== undefined && (
                  <button
                    type="button"
                    className="copy-button to-right"
                    title={
                      copyable.status === 'modified'
                        ? '用左侧的版本覆盖右侧的文件（会写入文件，执行前会确认）'
                        : '把左侧的这个文件复制到右侧（会写入文件，执行前会确认）'
                    }
                    onClick={() => onCopy(copyable, 'leftToRight')}
                  >
                    {copyable.status === 'modified' ? '用左侧覆盖右侧 ▶' : '复制到右侧 ▶'}
                  </button>
                )}
                {copyable.right !== undefined && (
                  <button
                    type="button"
                    className="copy-button to-left"
                    title={
                      copyable.status === 'modified'
                        ? '用右侧的版本覆盖左侧的文件（会写入文件，执行前会确认）'
                        : '把右侧的这个文件复制到左侧（会写入文件，执行前会确认）'
                    }
                    onClick={() => onCopy(copyable, 'rightToLeft')}
                  >
                    {copyable.status === 'modified' ? '◀ 用右侧覆盖左侧' : '◀ 复制到左侧'}
                  </button>
                )}
              </>
            )}
            {canOpen ? (
              <button type="button" className="ghost compact" onClick={() => onOpen(selectedNode)}>
                查看「{selectedNode.name}」的内容差异
              </button>
            ) : (
              <span className="result-hint">
                单击选中文件；双击文件查看内容差异，双击文件夹折叠或展开
              </span>
            )}
          </>
        }
      />
      {notes.map((note) => (
        <p key={note} className="form-note">
          {note}
        </p>
      ))}
      <div
        className="dual-pane with-status"
        style={{ '--status-w': `${columns.status}px` } as CSSProperties}
      >
        <TreePane
          rows={displayed}
          root={tree.leftRoot}
          side="left"
          rowH={rowH}
          selectedPath={selectedPath}
          collapsed={collapsed}
          current={current}
          onSelect={onSelect}
          onToggle={toggle}
          onOpen={onOpen}
          bodyRef={leftRef}
          onScroll={onLeftScroll}
          columns={columns}
          visible={contentVisible}
          range={range}
          onGripDown={resize.onGripDown}
          dragging={resize.dragging}
        />
        <StatusPane
          rows={displayed}
          rowH={rowH}
          range={range}
          current={current}
          selectedPath={selectedPath}
          width={columns.status}
          bodyRef={statusRef}
          onScroll={onStatusScroll}
          onGripDown={resize.onGripDown}
          dragging={resize.dragging === 'status'}
        />
        <TreePane
          rows={displayed}
          root={tree.rightRoot}
          side="right"
          rowH={rowH}
          selectedPath={selectedPath}
          collapsed={collapsed}
          current={current}
          onSelect={onSelect}
          onToggle={toggle}
          onOpen={onOpen}
          bodyRef={rightRef}
          onScroll={onRightScroll}
          columns={columns}
          visible={contentVisible}
          range={range}
          onGripDown={resize.onGripDown}
          dragging={resize.dragging}
        />
      </div>
    </>
  );
});

/* ----------------------------------------------------------------- table -- */

const NUMERIC_CELL = /^[-+]?[\d,]+(\.\d+)?%?$/;
const NUMERIC_SAMPLE = 50;

/** A column is numeric when every non-empty value in a sample looks like a number. */
function isNumericColumn(table: TableComparison, index: number): boolean {
  let seen = 0;
  for (const row of table.rows) {
    const cell = row.cells[index];
    for (const value of [cell?.left, cell?.right]) {
      if (!value || value.trim().length === 0) continue;
      if (!NUMERIC_CELL.test(value.trim())) return false;
      seen++;
      if (seen >= NUMERIC_SAMPLE) return true;
    }
  }
  return seen > 0;
}

interface GridColumn {
  readonly header: string;
  readonly index: number;
  readonly numeric: boolean;
}

/** Colour of a cell: what differs is red on the left and green on the right, like removed and added. */
function cellTone(status: CellStatus, side: Side): string {
  switch (status) {
    case 'equal':
      return '';
    case 'modified':
      return side === 'left' ? 'cell-changed-left' : 'cell-changed-right';
    case 'leftOnly':
      return side === 'left' ? 'cell-only-left' : 'cell-missing';
    default:
      return side === 'right' ? 'cell-only-right' : 'cell-missing';
  }
}

interface GridPaneProps {
  readonly table: TableComparison;
  readonly rows: readonly TableComparison['rows'][number][];
  readonly columns: readonly GridColumn[];
  readonly side: Side;
  readonly rowH: number;
  readonly current: ReadonlySet<number>;
  readonly bodyRef: RefObject<HTMLDivElement | null>;
  readonly onScroll: () => void;
}

function GridPane({
  table,
  rows,
  columns,
  side,
  rowH,
  current,
  bodyRef,
  onScroll,
}: GridPaneProps): ReactNode {
  const range = useVirtualWindow(rows.length, rowH, bodyRef, 8);
  const span = columns.length + 1;
  return (
    <Pane
      path={side === 'left' ? table.leftPath : table.rightPath}
      side={side}
      meta={[`${table.rows.length} 行`, `${columns.length} 列`]}
      bodyRef={bodyRef}
      onScroll={onScroll}
    >
      <table className="grid-table">
        <thead>
          <tr>
            <th className="grid-key">行</th>
            {columns.map((column) => (
              <th key={column.index} className={column.numeric ? 'cell-numeric' : undefined}>
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="v-spacer" style={{ height: range.start * rowH }}>
            <td colSpan={span} />
          </tr>
          {rows.slice(range.start, range.end).map((row, offset) => (
            <tr
              key={range.start + offset}
              className={`grid-row row-${row.status}${
                current.has(range.start + offset) ? ' current-diff' : ''
              }`}
              style={{ height: rowH }}
            >
              <td className="grid-key" title={row.key}>
                {row.key}
              </td>
              {columns.map((column) => {
                const cell = row.cells[column.index];
                const value = side === 'left' ? cell?.left : cell?.right;
                return (
                  <td
                    key={column.index}
                    className={`${cellTone(cell?.status ?? 'equal', side)}${column.numeric ? ' cell-numeric' : ''}`}
                    title={value ?? undefined}
                  >
                    {value ?? '—'}
                  </td>
                );
              })}
            </tr>
          ))}
          <tr className="v-spacer" style={{ height: Math.max(0, rows.length - range.end) * rowH }}>
            <td colSpan={span} />
          </tr>
        </tbody>
      </table>
      {rows.length === 0 && <p className="pane-empty">没有可显示的行</p>}
    </Pane>
  );
}

export const TableView = memo(function TableView({
  table,
  filter,
  onFilter,
  font,
}: ViewProps & { table: TableComparison }): ReactNode {
  const { leftRef, rightRef, onLeftScroll, onRightScroll } = usePairedScroll({ horizontal: true });
  const rowH = tableRowHeightFor(font);
  const columns = useMemo<readonly GridColumn[]>(
    () =>
      table.headers
        .map((header, index) => ({ header, index, numeric: isNumericColumn(table, index) }))
        .filter((column) => !table.hiddenColumns.includes(column.index)),
    [table],
  );
  const displayed = useMemo(
    () => table.rows.filter((row) => keepStatus(row.status, filter)),
    [table.rows, filter],
  );
  const positions = useMemo(
    () => differencePositions((index) => displayed[index]?.status ?? 'equal', displayed.length),
    [displayed],
  );

  const reveal = useCallback(
    (displayedIndex: number): void => {
      for (const ref of [leftRef, rightRef]) {
        const element = ref.current;
        if (element)
          element.scrollTop = scrollOffsetForRow(displayedIndex, rowH, element.clientHeight);
      }
    },
    [leftRef, rightRef, rowH],
  );
  const navigator = useDifferenceNav(positions, table, reveal);
  const current = useMemo(
    () => new Set<number>(navigator ? [navigator.currentRow] : []),
    [navigator],
  );

  useEffect(() => {
    reveal(positions[0] ?? 0);
  }, [table, filter, positions, reveal]);

  return (
    <>
      <ResultBar
        verdict={headline(table.summary)}
        tone={positions.length === 0 ? 'same' : 'different'}
        legend={['leftOnly', 'rightOnly', 'modified']}
        filter={filter}
        onFilter={onFilter}
        differenceCount={table.summary.modified + table.summary.leftOnly + table.summary.rightOnly}
        totalCount={table.rows.length}
        nav={navigator?.nav}
      />
      <div className="dual-pane">
        <GridPane
          table={table}
          rows={displayed}
          columns={columns}
          side="left"
          rowH={rowH}
          current={current}
          bodyRef={leftRef}
          onScroll={onLeftScroll}
        />
        <GridPane
          table={table}
          rows={displayed}
          columns={columns}
          side="right"
          rowH={rowH}
          current={current}
          bodyRef={rightRef}
          onScroll={onRightScroll}
        />
      </div>
    </>
  );
});

/* ------------------------------------------------------ image / archive -- */

export const ImageView = memo(function ImageView({ image }: { image: ImageComparison }): ReactNode {
  const percent = image.totalPixels === 0 ? 0 : (image.changedPixels / image.totalPixels) * 100;
  const same = image.changedPixels === 0;
  return (
    <>
      <ResultBar
        verdict={
          same
            ? '两张图片完全相同'
            : `${image.changedPixels.toLocaleString('zh-CN')} 个像素不同（${percent.toFixed(2)}%）· RGB 容差 ${image.tolerance}`
        }
        tone={same ? 'same' : 'different'}
        legend={[]}
        differenceCount={0}
        totalCount={0}
      />
      <div className="dual-pane image-panes">
        <Pane path={image.leftPath} side="left" meta={[`${image.leftWidth}×${image.leftHeight}`]}>
          <div className="image-stage">
            <img src={image.left} alt="左侧图片" />
          </div>
        </Pane>
        <Pane
          path={image.rightPath}
          side="right"
          meta={[`${image.rightWidth}×${image.rightHeight}`]}
        >
          <div className="image-stage">
            <img src={image.right} alt="右侧图片" />
          </div>
        </Pane>
      </div>
      <section className="pane overlay-pane">
        <header className="pane-header">
          <span className="pane-side diff">差异</span>
          <div className="pane-path">差异叠加图</div>
          <div className="pane-meta">
            <span>红色为不同的像素</span>
          </div>
        </header>
        <div className="pane-body">
          <div className="image-stage">
            <img src={image.overlay} alt="差异叠加" />
          </div>
        </div>
      </section>
    </>
  );
});

const ARCHIVE_LABELS: Record<ArchiveComparison['entries'][number]['status'], string> =
  STATUS_LABELS;

export const ArchiveView = memo(function ArchiveView({
  archive,
  filter,
  onFilter,
}: ViewProps & { archive: ArchiveComparison }): ReactNode {
  const entries = archive.entries;
  const displayed = useMemo(
    () => entries.filter((entry) => keepStatus(entry.status, filter)),
    [entries, filter],
  );
  const shown = displayed.slice(0, ARCHIVE_ROW_LIMIT);
  const summary = archive.summary;
  const differenceCount =
    summary.modified + summary.leftOnly + summary.rightOnly + summary.typeChanged;
  return (
    <>
      <ResultBar
        verdict={headline(summary)}
        tone={differenceCount === 0 ? 'same' : 'different'}
        legend={['leftOnly', 'rightOnly', 'modified', 'typeChanged']}
        filter={filter}
        onFilter={onFilter}
        differenceCount={differenceCount}
        totalCount={entries.length}
      />
      <div className="table-scroll fill">
        <table className="diff-table archive-table">
          <thead>
            <tr>
              <th className="col-status">状态</th>
              <th>条目</th>
              <th>左侧 / 大小</th>
              <th>右侧 / 大小</th>
              <th>CRC32</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((entry) => (
              <tr key={entry.name} className={`archive-row row-${entry.status}`}>
                <td className="col-status">
                  <span className={`status-chip chip-${entry.status}`}>
                    {ARCHIVE_LABELS[entry.status]}
                  </span>
                </td>
                <td>{entry.name || '/'}</td>
                <td>
                  {entry.left ? (entry.left.directory ? '目录' : formatSize(entry.left.size)) : '—'}
                </td>
                <td>
                  {entry.right
                    ? entry.right.directory
                      ? '目录'
                      : formatSize(entry.right.size)
                    : '—'}
                </td>
                <td className="mono">
                  {entry.left?.crc32.toString(16) ?? '—'} / {entry.right?.crc32.toString(16) ?? '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {displayed.length > ARCHIVE_ROW_LIMIT && (
        <p className="pane-note">
          仅显示前 {ARCHIVE_ROW_LIMIT} 条，共 {displayed.length} 条。
        </p>
      )}
    </>
  );
});

/* --------------------------------------------------------------- binary -- */

/** Rows asked for at a time while scrolling: enough that a screenful of fast scrolling costs one request. */
const HEX_FETCH_ROWS = 2048;

const DOT = '·';

/** Printable characters of sixteen bytes, given as `00 1a ff`; unprintable ones are dots. */
export function asciiOf(hex: string): string {
  let text = '';
  for (const pair of hex.split(' ')) {
    if (pair.length !== 2) continue;
    const code = Number.parseInt(pair, 16);
    text += code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : DOT;
  }
  return text;
}

/** Hex pairs of a row, split so the ones that differ from the other side can be marked. */
function hexMarks(hex: string, other: string): ReactNode {
  const pairs = hex.length === 0 ? [] : hex.split(' ');
  const others = other.length === 0 ? [] : other.split(' ');
  return (
    <>
      {pairs.map((pair, index) => (
        <span key={index} className={pair === others[index] ? undefined : 'hex-diff'}>
          {pair}
          {index < pairs.length - 1 ? ' ' : ''}
        </span>
      ))}
    </>
  );
}

/** `0x1f`, `1F` or `31` all name the same byte offset; null when the text is not an offset. */
export function parseOffset(text: string): number | null {
  const trimmed = text.trim().replace(/^0x/i, '');
  if (!/^[0-9a-f]+$/i.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 16);
  return Number.isSafeInteger(value) ? value : null;
}

export const HexViewPane = memo(function HexViewPane({
  hex,
  font,
  onLoad,
}: {
  hex: HexView;
  font: number;
  /** Ask for the window around a byte offset; the answer replaces this view's rows. */
  onLoad: (window: HexWindow) => void;
}): ReactNode {
  const { leftRef, rightRef, onLeftScroll, onRightScroll } = usePairedScroll();
  const lineH = lineHeightFor(font) + 2;
  const total = hex.totalRows;
  const range = useVirtualWindow(total, lineH, leftRef, 10);
  const [offsetText, setOffsetText] = useState('');
  const pendingNav = useRef<'first' | 'next' | 'previous' | null>(null);

  const first = hex.firstDifference;
  const windowStart = hex.offset;
  const windowEnd = hex.offset + hex.length * hex.rowBytes;

  // The cursor sits on one difference at a time, and belongs to this pair of
  // files: a new pair starts on its first difference, or on nothing at all
  // when the files match.
  const owner = `${hex.leftPath}\u0000${hex.rightPath}\u0000${hex.leftSize}\u0000${hex.rightSize}`;
  const [nav, setNav] = useState({ owner: '', row: -1 });
  const navRow = nav.owner === owner ? nav.row : first >= 0 ? Math.floor(first / hex.rowBytes) : -1;

  // Rows are fetched for the part of the file on screen. A request is made
  // when the visible rows run off the loaded window, never while an earlier
  // one is still on its way, and never twice for the same rows: an answer
  // that somehow fails to cover them must not start an endless exchange.
  const requesting = useRef(false);
  const lastRequest = useRef('');
  useEffect(() => {
    requesting.current = false;
  }, [hex]);
  useEffect(() => {
    if (total === 0) return;
    const from = range.start * hex.rowBytes;
    const until = range.end * hex.rowBytes;
    const key = `${from}:${until}`;
    const covered = from >= windowStart && until <= windowEnd;
    if (
      covered ||
      requesting.current ||
      lastRequest.current === key ||
      pendingNav.current !== null
    ) {
      return;
    }
    lastRequest.current = key;
    requesting.current = true;
    const half = Math.floor(HEX_FETCH_ROWS / 2) * hex.rowBytes;
    onLoad({ offset: Math.max(0, from - half), length: HEX_FETCH_ROWS });
  }, [range.start, range.end, total, hex.rowBytes, windowStart, windowEnd, onLoad]);

  const scrollToRow = useCallback(
    (row: number): void => {
      const target = Math.max(0, Math.min(total - 1, row));
      for (const ref of [leftRef, rightRef]) {
        const element = ref.current;
        if (element) element.scrollTop = target * lineH - (element.clientHeight ?? 0) / 3;
      }
    },
    [total, lineH, leftRef, rightRef],
  );

  // Opening a pair of files puts its first difference in sight when it is
  // not on screen already.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (opened.current === owner) return;
    opened.current = owner;
    // The range here is the one before the new file is scrolled, which is
    // exactly what "not on screen yet" means.
    if (navRow >= 0 && (navRow < range.start || navRow >= range.end)) scrollToRow(navRow);
    // Only a new pair opens the view; the cursor moves through navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [owner]);

  // The answer to a navigation names the row it landed on: the cursor takes
  // it and the view scrolls there, which fetches the rows around it. A target
  // of -1 means no difference is left in that direction, and the cursor stays.
  useEffect(() => {
    if (pendingNav.current === null) return;
    pendingNav.current = null;
    if (hex.target === undefined || hex.target < 0) return;
    const landed = hex.target / hex.rowBytes;
    setNav({ owner, row: landed });
    scrollToRow(landed);
  }, [hex, hex.target, hex.rowBytes, owner, scrollToRow]);

  const navigate = (direction: 'first' | 'next' | 'previous'): void => {
    // "Next" starts in the row after the cursor's and "previous" in the row
    // before it. With no cursor yet, "next" starts at the top, so the very
    // first difference is never skipped.
    const from =
      direction === 'next' ? (navRow + 1) * hex.rowBytes : Math.max(0, navRow) * hex.rowBytes;
    pendingNav.current = direction;
    // The window's present place goes along, so an answer of "nothing that
    // way" comes back for the rows already on screen instead of the top.
    onLoad({ nav: direction, from, offset: hex.offset, length: hex.length });
  };

  const rowAt = new Map<number, (typeof hex.rows)[number]>();
  for (const row of hex.rows) rowAt.set(row.offset / hex.rowBytes, row);
  const currentRow = Math.min(Math.max(0, total - 1), range.start);
  const jump = (): void => {
    const parsed = parseOffset(offsetText);
    if (parsed === null) return;
    setOffsetText('');
    // Lands on the first difference at or after the offset, as a search would.
    pendingNav.current = 'next';
    onLoad({ nav: 'next', from: parsed, offset: hex.offset, length: hex.length });
  };
  const jumpError = offsetText.trim().length > 0 && parseOffset(offsetText) === null;

  const lines = (side: Side): ReactNode => (
    <div className="hex-lines">
      <div className="v-spacer" style={{ height: range.start * lineH }} />
      {Array.from({ length: range.end - range.start }, (_, offset) => {
        const index = range.start + offset;
        const row = rowAt.get(index);
        const position = index * hex.rowBytes;
        if (!row) {
          return (
            <div key={index} className="hex-line row-loading" style={{ height: lineH }}>
              <span className="hex-offset">{position.toString(16).padStart(8, '0')}</span>
              <span className="hex-bytes">{'·· '.repeat(hex.rowBytes).trimEnd()}</span>
              <span className="hex-ascii" />
            </div>
          );
        }
        const bytes = side === 'left' ? row.left : row.right;
        const other = side === 'left' ? row.right : row.left;
        return (
          <div
            key={index}
            data-row={index}
            className={`hex-line row-${row.status}${index === navRow ? ' current-diff' : ''}`}
            style={{ height: lineH }}
          >
            <span className="hex-offset">{position.toString(16).padStart(8, '0')}</span>
            <span className="hex-bytes">{hexMarks(bytes, other)}</span>
            <span className="hex-ascii">{asciiOf(bytes)}</span>
          </div>
        );
      })}
      <div className="v-spacer" style={{ height: Math.max(0, total - range.end) * lineH }} />
    </div>
  );

  const different = first >= 0;
  return (
    <>
      <ResultBar
        verdict={
          different
            ? `两个文件不同，第一处不同在第 ${Math.floor(first / hex.rowBytes) + 1} 行（偏移 0x${first.toString(16)}）`
            : '两个文件逐字节完全相同'
        }
        tone={different ? 'different' : 'same'}
        legend={['modified']}
        extra={
          <>
            <span className="diff-nav">
              <button
                type="button"
                onClick={() => navigate('first')}
                disabled={!different}
                aria-label="第一处不同"
                title="跳到第一处不同"
              >
                ⏮
              </button>
              <button
                type="button"
                onClick={() => navigate('previous')}
                disabled={!different}
                aria-label="上一处不同"
                title="上一处不同"
              >
                ‹
              </button>
              <button
                type="button"
                onClick={() => navigate('next')}
                disabled={!different}
                aria-label="下一处不同"
                title="下一处不同"
              >
                ›
              </button>
            </span>
            <span className="hex-position">
              第 {total === 0 ? 0 : currentRow + 1} / {total} 行
            </span>
            <input
              className="hex-slider"
              type="range"
              min={0}
              max={Math.max(0, total - 1)}
              value={Math.min(Math.max(0, range.start), Math.max(0, total - 1))}
              onChange={(event) => scrollToRow(Number(event.target.value))}
              aria-label="位置"
            />
            <input
              className="hex-jump"
              value={offsetText}
              onChange={(event) => setOffsetText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') jump();
              }}
              placeholder="跳到偏移 0x…"
              aria-label="跳到偏移"
              aria-invalid={jumpError}
              title="输入十六进制或十进制的字节偏移，回车跳转"
            />
            {jumpError && (
              <span className="hex-jump-error">请输入十六进制偏移，如 1F40 或 0x1f40</span>
            )}
          </>
        }
      />
      <div className="dual-pane">
        <Pane
          path={hex.leftPath}
          side="left"
          meta={[formatSize(hex.leftSize), `${hex.leftSize} 字节`]}
          bodyRef={leftRef}
          onScroll={onLeftScroll}
        >
          {lines('left')}
        </Pane>
        <Pane
          path={hex.rightPath}
          side="right"
          meta={[formatSize(hex.rightSize), `${hex.rightSize} 字节`]}
          bodyRef={rightRef}
          onScroll={onRightScroll}
        >
          {lines('right')}
        </Pane>
      </div>
    </>
  );
});

/* ------------------------------------------------------- merge and sync -- */

const MERGE_LABELS = {
  stable: '两边一致',
  left: '仅左侧改动',
  right: '仅右侧改动',
  conflict: '冲突：两边都改了',
};

export function MergeView({ output }: { output: MergeResult }): ReactNode {
  const chunks = output.chunks;
  return (
    <>
      <ResultBar
        verdict={
          output.conflicts === 0
            ? `合并完成，没有冲突（${chunks.length} 个区块）`
            : `有 ${output.conflicts} 处冲突需要决定`
        }
        tone={output.conflicts === 0 ? 'same' : 'different'}
        legend={['leftOnly', 'rightOnly', 'modified']}
        differenceCount={output.conflicts}
        totalCount={chunks.length}
      />
      <div className="table-scroll fill">
        <table className="diff-table merge-table">
          <thead>
            <tr>
              <th className="col-status">情况</th>
              <th>左侧内容</th>
              <th>右侧内容</th>
            </tr>
          </thead>
          <tbody>
            {chunks.map((chunk, index) => (
              <tr key={index} className={`merge-row row-${chunk.kind}`}>
                <td className="col-status">
                  <span
                    className={`status-chip chip-${chunk.kind === 'conflict' ? 'typeChanged' : chunk.kind}`}
                  >
                    {MERGE_LABELS[chunk.kind]}
                  </span>
                </td>
                <td className="pre">{chunk.leftLines.join('\n') || '—'}</td>
                <td className="pre">{chunk.rightLines.join('\n') || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const ACTION_LABELS = {
  copy: '复制',
  update: '覆盖',
  delete: '删除',
  conflict: '冲突',
  skip: '跳过',
} as const;

export function SyncPlanView({ plan }: { plan: SyncPlan }): ReactNode {
  const summary = plan.summary;
  const total = plan.actions.length;
  const parts = (Object.keys(ACTION_LABELS) as (keyof typeof ACTION_LABELS)[])
    .filter((kind) => summary[kind] > 0)
    .map((kind) => `${ACTION_LABELS[kind]} ${summary[kind]}`);
  return (
    <>
      <ResultBar
        verdict={
          total === 0
            ? '两侧已经一致，不需要任何操作'
            : `计划共 ${total} 个动作：${parts.join(' · ')}`
        }
        tone={total === 0 ? 'same' : 'different'}
        legend={[]}
        differenceCount={total}
        totalCount={total}
        extra={<span className="result-hint">执行同步会真实写入或删除文件，请先核对方向</span>}
      />
      <div className="table-scroll fill">
        <table className="diff-table sync-table">
          <thead>
            <tr>
              <th className="col-status">动作</th>
              <th>路径</th>
              <th>原因</th>
              <th>大小</th>
            </tr>
          </thead>
          <tbody>
            {plan.actions.map((action, index) => (
              <tr key={index} className={`sync-row action-${action.kind}`}>
                <td className="col-status">
                  <span className={`status-chip action-chip-${action.kind}`}>
                    {ACTION_LABELS[action.kind]}
                  </span>
                </td>
                <td>{action.relativePath}</td>
                <td>{action.reason}</td>
                <td className="mono">
                  {action.size === undefined ? '—' : formatSize(action.size)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
