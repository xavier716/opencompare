import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type {
  ArchiveComparison,
  ImageComparison,
  MergeResult,
  SyncPlan,
  TableComparison,
  TextDiff,
  TextViewMode,
  TreeComparison,
  TreeNode,
} from '../domain/types.js';
import {
  applySync,
  compareArchives,
  compareFolders,
  compareImages,
  compareTables,
  copyFileToOtherSide,
  diffFiles,
  hexFiles,
  listSheets,
  mergeFiles,
  planSync,
  renderReport,
  type HexView,
  type HexWindow,
  type SessionSummary,
} from './api.js';
import { parseDeepLink } from './deepLink.js';
import { carriesFiles, droppedPaths } from './drop.js';
import { useSettings } from './hooks.js';
import { READ_ONLY_NOTE, type Tab } from './labels.js';
import { navItemOf, type NavItem } from './nav.js';
import {
  EXCLUDE_PRESETS,
  allDefaultOptions,
  folderRulesOf,
  imageRulesOf,
  list,
  OPTION_FIELDS,
  syncOptionsOf,
  tableRulesOf,
  textOf,
  textRulesOf,
  type OptionTab,
  type OptionValue,
  type Options,
} from './optionSpec.js';
import { OptionsForm, OptionsNote, OptionsSection, PathFields } from './OptionsForm.js';
import { PathPicker, type PickerState, type PickerTarget } from './PathPicker.js';
import { joinPath } from './paths.js';
import type { FolderColumnVisibility, FolderColumnWidths } from './folderColumns.js';
import {
  DEFAULT_FOLDER_COLUMNS,
  FONT,
  NAV,
  OPTIONS,
  type TextLayout,
  lineHeightFor,
  tableRowHeightFor,
  zoomedFont,
} from './settings.js';
import {
  BusyBar,
  NavSidebar,
  Notice,
  OptionsPanel,
  ThemeToggle,
  TopBar,
  ZoomControl,
} from './shell.js';
import { AboutView, SessionsView, type SessionKind } from './staticViews.js';
import { downloadFile, useTask } from './tasks.js';
import { isNotTextRefusal, viewerForFileName, type FileViewer } from './viewer.js';
import {
  ArchiveView,
  DualTextDiff,
  DualTreeView,
  HexViewPane,
  ImageView,
  MergeView,
  SyncPlanView,
  TableView,
  type ViewProps,
} from './views.js';

import { APP_VERSION } from '../domain/version.js';

/**
 * The application: what is on every screen, and what starts a comparison.
 *
 * A result remembers the paths it was computed from, so editing a path field
 * afterwards can never put a new path above an old result. A file opened from
 * a folder comparison is shown in the same frame, with a way back.
 */

type Result =
  | {
      readonly kind: 'text';
      readonly left: string;
      readonly right: string;
      readonly value: TextDiff;
    }
  | { readonly kind: 'tree'; readonly value: TreeComparison }
  | { readonly kind: 'table'; readonly value: TableComparison }
  | { readonly kind: 'image'; readonly value: ImageComparison }
  | { readonly kind: 'archive'; readonly value: ArchiveComparison }
  | { readonly kind: 'hex'; readonly value: HexView }
  | { readonly kind: 'plan'; readonly value: SyncPlan }
  | { readonly kind: 'merge'; readonly value: MergeResult };

type ResultKind = Result['kind'];
/** Every result slot, typed so that `results.tree` is known to hold a tree. */
type Results = { [K in ResultKind]?: Extract<Result, { kind: K }> };

/** What each screen shows when it has a result. */
const TAB_RESULT: Partial<Record<Tab, ResultKind>> = {
  text: 'text',
  folders: 'tree',
  table: 'table',
  image: 'image',
  binary: 'hex',
  archive: 'archive',
  sync: 'plan',
  merge: 'merge',
};

/** The paths a result was computed from; empty for results that have no paths of their own. */
function resultPaths(result: Result): readonly [string, string] {
  switch (result.kind) {
    case 'text':
      return [result.left, result.right];
    case 'tree':
      return [result.value.leftRoot, result.value.rightRoot];
    case 'table':
    case 'image':
    case 'archive':
    case 'hex':
      return [result.value.leftPath, result.value.rightPath];
    default:
      return ['', ''];
  }
}

function isResultFor(result: Result | undefined, left: string, right: string): boolean {
  if (!result) return false;
  const paths = resultPaths(result);
  return paths[0] === left && paths[1] === right;
}

/** A file opened from the folder comparison, shown in place of the folder list. */
interface Drill {
  readonly name: string;
  readonly left: string;
  readonly right: string;
  /** The screen that can show it best; `binary` when it turned out not to be text. */
  readonly viewer: FileViewer | 'binary';
}

const DRILL_RESULT: Record<Drill['viewer'], ResultKind> = {
  text: 'text',
  table: 'table',
  image: 'image',
  archive: 'archive',
  binary: 'hex',
};

const NOTES: Partial<Record<Tab, { readonly text: string; readonly warning?: true }>> = {
  folders: { text: '双击两侧都有的文件，可以直接查看它的内容差异。' },
  table: { text: '支持 xls、xlsx、xlsm、csv、dbf；自动识别文件编码。' },
  image: { text: '红色叠加的区域就是两边不一样的像素。' },
  binary: {
    text: '每行 16 字节，右侧是这些字节的可见字符。整个文件都可以查看，滚动到哪里就加载到哪里。',
  },
  archive: { text: '比较 ZIP 与 ZIP，或 ZIP 与文件夹，无需解压。' },
  sync: {
    text: '「生成计划」只是预览。「执行同步」会真实复制、覆盖或删除文件，执行前会再次确认。',
    warning: true,
  },
  merge: { text: '填写基准文件是三向合并；留空是二向合并。' },
};

function EmptyState({ item }: { item: NavItem }): ReactNode {
  return (
    <div className="empty-state">
      <span className="empty-icon" aria-hidden="true">
        {item.icon}
      </span>
      <h2>{item.empty}</h2>
      <p>{READ_ONLY_NOTE}</p>
    </div>
  );
}

interface ResultViewProps {
  readonly result: Result;
  readonly view: ViewProps;
  readonly search: string;
  readonly onSearch: (value: string) => void;
  readonly wrap: boolean;
  readonly onWrap: (value: boolean) => void;
  readonly layout: TextLayout;
  readonly onLayout: (value: TextLayout) => void;
  readonly syntax: boolean;
  readonly onSyntax: (value: boolean) => void;
  /** Read the same two files the other way: as text, or as one JSON document. */
  readonly onSwitchTextView: () => void;
  readonly selectedPath: string | null;
  readonly onSelect: (node: TreeNode) => void;
  readonly onOpen: (node: TreeNode) => void;
  readonly onCopy: (node: TreeNode, direction: 'leftToRight' | 'rightToLeft') => void;
  /** Load another window of the hex view without a progress bar. */
  readonly onHexLoad: (window: HexWindow) => void;
  readonly folderColumns: FolderColumnWidths;
  readonly onFolderColumns: (next: FolderColumnWidths) => void;
  readonly onResetFolderColumns: () => void;
  readonly folderColumnVisibility: FolderColumnVisibility;
  readonly onFolderColumnVisibility: (next: FolderColumnVisibility) => void;
}

const ResultView = memo(function ResultView({
  result,
  view,
  search,
  onSearch,
  wrap,
  onWrap,
  layout,
  onLayout,
  syntax,
  onSyntax,
  onSwitchTextView,
  selectedPath,
  onSelect,
  onOpen,
  onCopy,
  onHexLoad,
  folderColumns,
  onFolderColumns,
  onResetFolderColumns,
  folderColumnVisibility,
  onFolderColumnVisibility,
}: ResultViewProps): ReactNode {
  // Memoised on its result: typing in a path field or dragging a panel never
  // redraws a grid of thousands of rows.
  switch (result.kind) {
    case 'text':
      return (
        <div className="result-view">
          <DualTextDiff
            {...view}
            diff={result.value}
            leftPath={result.left}
            rightPath={result.right}
            search={search}
            onSearch={onSearch}
            wrap={wrap}
            onWrap={onWrap}
            layout={layout}
            onLayout={onLayout}
            syntax={syntax}
            onSyntax={onSyntax}
            onSwitchView={onSwitchTextView}
          />
        </div>
      );
    case 'tree':
      return (
        <div className="result-view">
          <DualTreeView
            {...view}
            tree={result.value}
            selectedPath={selectedPath}
            onSelect={onSelect}
            onOpen={onOpen}
            onCopy={onCopy}
            columns={folderColumns}
            onColumns={onFolderColumns}
            onResetColumns={onResetFolderColumns}
            columnVisibility={folderColumnVisibility}
            onColumnVisibility={onFolderColumnVisibility}
          />
        </div>
      );
    case 'table':
      return (
        <div className="result-view">
          <TableView {...view} table={result.value} />
        </div>
      );
    case 'image':
      return (
        <div className="result-view">
          <ImageView image={result.value} />
        </div>
      );
    case 'hex':
      return (
        <div className="result-view">
          <HexViewPane hex={result.value} font={view.font} onLoad={onHexLoad} />
        </div>
      );
    case 'archive':
      return (
        <div className="result-view">
          <ArchiveView {...view} archive={result.value} />
        </div>
      );
    case 'plan':
      return (
        <div className="result-view">
          <SyncPlanView plan={result.value} />
        </div>
      );
    case 'merge':
      return (
        <div className="result-view">
          <MergeView output={result.value} />
        </div>
      );
    default:
      return null;
  }
});

export default function App(): ReactNode {
  const [settings, updateSettings] = useSettings();
  const [deepLink] = useState(() => parseDeepLink(window.location.search));
  const [tab, setTab] = useState<Tab>(deepLink.item.id);
  const [left, setLeft] = useState(deepLink.left || 'left.txt');
  const [right, setRight] = useState(deepLink.right || 'right.txt');
  const [base, setBase] = useState('');
  const [optionValues, setOptionValues] = useState<Record<OptionTab, Options>>(allDefaultOptions);
  const [results, setResults] = useState<Results>({});
  const [drill, setDrill] = useState<Drill | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [sheets, setSheets] = useState<readonly string[]>([]);
  const [picker, setPicker] = useState<PickerState | null>(null);
  const [sessionKind, setSessionKind] = useState<SessionKind>('files');
  /** How the text view reads its files: `auto` picks the structured view for two JSON documents. */
  const [textView, setTextView] = useState<TextViewMode | 'auto'>('auto');
  /** The last thing that wrote a file, in words, so a reader knows what happened. */
  const [notice, setNotice] = useState<string | null>(null);
  const areaRef = useRef<HTMLElement>(null);
  const task = useTask();

  /* ------------------------------------------------------- look and feel -- */

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = settings.theme;
    const font = settings.contentFont;
    root.style.setProperty('--content-fs', `${font}px`);
    root.style.setProperty('--line-h', `${lineHeightFor(font)}px`);
    root.style.setProperty('--row-h', `${tableRowHeightFor(font)}px`);
  }, [settings.theme, settings.contentFont]);

  const zoom = useCallback(
    (direction: 1 | -1): void =>
      updateSettings((current) => ({
        contentFont: zoomedFont(current.contentFont, direction) ?? current.contentFont,
      })),
    [updateSettings],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.ctrlKey || event.altKey) return;
      if (event.key === '+' || event.key === '=') zoom(1);
      else if (event.key === '-') zoom(-1);
      else if (event.key === '0') updateSettings({ contentFont: FONT.default });
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoom, updateSettings]);

  // Ctrl + wheel zooms, as in every document viewer. Registered directly:
  // the browser treats React's wheel listeners as passive, so they cannot block page zoom.
  useEffect(() => {
    const element = areaRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      zoom(event.deltaY < 0 ? 1 : -1);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [zoom]);

  /* ------------------------------------------------------------- options -- */

  const setOption = useCallback(
    (key: string, value: OptionValue): void =>
      setOptionValues((current) => ({ ...current, [tab]: { ...current[tab], [key]: value } })),
    [tab],
  );

  /* ---------------------------------------------------------- comparing -- */

  const store = (result: Result): void =>
    setResults((current) => ({ ...current, [result.kind]: result }));

  const compareText = (
    l: string,
    r: string,
    openedFromFolder: boolean,
    view = textView,
  ): Promise<void> =>
    task.run(
      async (): Promise<Result> => {
        try {
          return {
            kind: 'text',
            left: l,
            right: r,
            value: await diffFiles(
              l,
              r,
              textRulesOf(optionValues.text, view === 'auto' ? undefined : view),
            ),
          };
        } catch (cause) {
          // Not text after all: the honest way to show it is byte for byte.
          if (cause instanceof Error && isNotTextRefusal(cause.message)) {
            return { kind: 'hex', value: await hexFiles(l, r) };
          }
          throw cause;
        }
      },
      (result) => {
        store(result);
        if (result.kind === 'hex') {
          if (openedFromFolder)
            setDrill((current) => (current ? { ...current, viewer: 'binary' } : current));
          else setTab('binary');
        }
      },
    );

  /** Read the two files the other way: the same request with the other view. */
  const switchTextView = (): void => {
    const source = showingDrill
      ? drillResult?.kind === 'text'
        ? drillResult
        : undefined
      : results.text;
    if (!source) return;
    const next: TextViewMode = source.value.mode === 'structured' ? 'text' : 'structured';
    setTextView(next);
    void compareText(source.left, source.right, showingDrill, next);
  };

  const compareTable = (l: string, r: string): Promise<void> =>
    task.run(
      async () => {
        const names = await listSheets(l);
        return { names, value: await compareTables(l, r, tableRulesOf(optionValues.table, names)) };
      },
      ({ names, value }) => {
        setSheets(names);
        store({ kind: 'table', value });
      },
    );

  /** Start the comparison of a screen for a pair of paths. */
  const startTab = (target: Tab, l: string, r: string): void => {
    const trimmedBase = base.trim();
    switch (target) {
      case 'text':
        void compareText(l, r, drill !== null);
        break;
      case 'table':
        void compareTable(l, r);
        break;
      case 'image':
        void task.run(
          () => compareImages(l, r, imageRulesOf(optionValues.image)),
          (value) => store({ kind: 'image', value }),
        );
        break;
      case 'archive':
        void task.run(
          () => compareArchives(l, r),
          (value) => store({ kind: 'archive', value }),
        );
        break;
      case 'binary':
        void task.run(
          () => hexFiles(l, r),
          (value) => store({ kind: 'hex', value }),
        );
        break;
      case 'folders':
        void task.run(
          () => compareFolders(l, r, folderRulesOf(optionValues.folders)),
          (value) => {
            setSelectedPath(null);
            store({ kind: 'tree', value });
          },
        );
        break;
      case 'sync': {
        const sync = syncOptionsOf(optionValues.sync);
        const rules = folderRulesOf(optionValues.folders);
        void task.run(
          () => planSync(l, r, sync.direction, sync.mirror, rules),
          (value) => store({ kind: 'plan', value }),
        );
        break;
      }
      case 'merge':
        void task.run(
          () => mergeFiles(l, r, trimmedBase || undefined),
          (value) => store({ kind: 'merge', value }),
        );
        break;
      default:
        break;
    }
  };

  const runPrimary = (): void => {
    const l = left.trim();
    const r = right.trim();
    if (!l || !r) {
      task.fail('请先选择左侧和右侧的路径');
      return;
    }
    setDrill(null);
    setSessionKind(
      tab === 'folders' || tab === 'sync' ? 'folders' : tab === 'merge' ? 'merge' : 'files',
    );
    startTab(tab, l, r);
  };

  /** A file in the folder comparison was asked for: show what differs inside it. */
  const openEntry = (node: TreeNode): void => {
    const tree = results.tree?.value;
    if (!tree || node.kind !== 'file' || !node.left || !node.right) return;
    const l = joinPath(tree.leftRoot, node.path);
    const r = joinPath(tree.rightRoot, node.path);
    const viewer = viewerForFileName(node.name);
    setDrill({ viewer, name: node.name, left: l, right: r });
    startTab(viewer, l, r);
  };

  /**
   * Copy one file from one side of the folder comparison to the other. This
   * writes a file, so it is spelled out and confirmed before anything happens,
   * and the folder comparison is run again afterwards to show the new state.
   */
  const copyEntry = (node: TreeNode, direction: 'leftToRight' | 'rightToLeft'): void => {
    const tree = results.tree?.value;
    if (!tree || node.kind !== 'file' || node.status === 'typeChanged') return;
    const [fromRoot, toRoot] =
      direction === 'leftToRight'
        ? [tree.leftRoot, tree.rightRoot]
        : [tree.rightRoot, tree.leftRoot];
    const [fromSide, toSide] = direction === 'leftToRight' ? ['左侧', '右侧'] : ['右侧', '左侧'];
    const source = joinPath(fromRoot, node.path);
    // A renamed or moved file is copied to where its counterpart lives.
    const destination = joinPath(toRoot, node.counterpart ?? node.path);
    const overwrite = node.status === 'modified';
    const lines = [
      `把${fromSide}的文件复制到${toSide}：`,
      `来源：${source}`,
      `目标：${destination}`,
      ...(overwrite
        ? ['', `目标位置已有同名文件，它会被覆盖。${toSide}现有的这个版本将无法找回。`]
        : []),
      ...(node.counterpart !== undefined
        ? ['', '这是一个重命名或移动的文件，复制后两侧各有一份。']
        : []),
      '',
      '这会真实写入文件。确定执行吗？',
    ];
    if (!window.confirm(lines.join('\n'))) return;
    void task.run(
      () => copyFileToOtherSide(source, destination, { overwrite }),
      (copied) => {
        setNotice(
          `已复制到${toSide}：${copied.destination}（${copied.verified === 'sha256' ? '已校验内容一致' : '已校验大小一致'}）`,
        );
        setSelectedPath(node.counterpart ?? node.path);
        void task.run(
          () => compareFolders(tree.leftRoot, tree.rightRoot, folderRulesOf(optionValues.folders)),
          (value) => store({ kind: 'tree', value }),
        );
      },
    );
  };

  // Scrolling the hex view fetches the rows that come into sight. Each answer
  // is kept only if nothing newer was asked for meanwhile, and no progress bar
  // interrupts the scrolling.
  const resultsRef = useRef(results);
  resultsRef.current = results;
  const hexRequest = useRef(0);
  const loadHexWindow = useCallback((window: HexWindow): void => {
    const hex = resultsRef.current.hex?.value;
    if (!hex) return;
    const sequence = ++hexRequest.current;
    void hexFiles(hex.leftPath, hex.rightPath, window).then(
      (value) => {
        if (sequence !== hexRequest.current) return;
        setResults((latest) => (latest.hex ? { ...latest, hex: { kind: 'hex', value } } : latest));
      },
      (cause: unknown) => {
        if (sequence === hexRequest.current) {
          setNotice(
            `未能读取这一段内容：${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      },
    );
  }, []);

  const selectTab = (next: Tab): void => {
    setTab(next);
    setDrill(null);
    setPicker(null);
    task.dismiss();
  };

  const openPicker = (target: PickerTarget, kind: 'file' | 'dir'): void =>
    setPicker({
      target,
      kind,
      initial: target === 'left' ? left : target === 'right' ? right : base,
    });

  const pickPath = (path: string): void => {
    if (picker?.target === 'left') setLeft(path);
    else if (picker?.target === 'right') setRight(path);
    else if (picker) setBase(path);
    setPicker(null);
  };

  /* -------------------------------------------------------------- exports -- */

  const has = (kind: ResultKind): boolean => results[kind] !== undefined;

  const exportJson = (name: string, value: unknown): void =>
    downloadFile(name, JSON.stringify(value, null, 2), 'application/json');

  const exportReport = (type: 'text' | 'tree'): void => {
    const source = type === 'text' ? results.text?.value : results.tree?.value;
    if (!source) return;
    void task.run(
      () => renderReport(type, source, `OpenCompare · ${navItemOf(tab).label}`),
      (html) => downloadFile(`opencompare-${type}-report.html`, html, 'text/html;charset=utf-8'),
    );
  };

  /** The one action that writes files, behind a confirmation that says exactly what will happen. */
  const applyPlan = (): void => {
    const plan = results.plan?.value;
    if (!plan) return;
    const { direction, mirror } = syncOptionsOf(optionValues.sync);
    const [source, target] =
      direction === 'rightToLeft' ? [right.trim(), left.trim()] : [left.trim(), right.trim()];
    const deletions = plan.actions.filter((action) => action.kind === 'delete').length;
    const lines = [
      `即将执行 ${plan.actions.length} 个动作${deletions > 0 ? `，其中 ${deletions} 个会删除文件` : ''}。`,
      `来源：${source}`,
      `目标：${target}`,
      ...(direction === 'twoWay' ? ['方向：双向'] : []),
      ...(mirror ? ['镜像：目标一侧多出来的文件会被删除'] : []),
      '',
      '这会真实写入或删除文件。确定执行吗？',
    ];
    if (!window.confirm(lines.join('\n'))) return;
    const syncRules = folderRulesOf(optionValues.folders);
    void task.run(
      async () => {
        await applySync(left.trim(), right.trim(), direction, mirror, syncRules);
        return planSync(left.trim(), right.trim(), direction, mirror, syncRules);
      },
      (value) => store({ kind: 'plan', value }),
    );
  };

  const loadSession = (session: SessionSummary): void => {
    setLeft(session.left);
    setRight(session.right);
    setDrill(null);
    if (session.kind === 'folders' || session.kind === 'merge') {
      setTab(session.kind);
      setSessionKind(session.kind);
      startTab(session.kind, session.left, session.right);
      return;
    }
    const viewer = viewerForFileName(session.left);
    setTab(viewer);
    setSessionKind('files');
    startTab(viewer, session.left, session.right);
  };

  // A link that names both paths opens the comparison by itself, exactly once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (deepLink.complete) startTab(deepLink.item.id, deepLink.left, deepLink.right);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Dropping one path fills the left side; dropping two starts a comparison.
  // The desktop bridge is absent in a browser, where files have no paths.
  const [dropping, setDropping] = useState(false);
  useEffect(() => {
    const desktop = window.opencompare;
    if (!desktop) return;
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      depth++;
      setDropping(true);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDropping(false);
    };
    const over = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
    };
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event.dataTransfer)) return;
      event.preventDefault();
      depth = 0;
      setDropping(false);
      const paths = droppedPaths([...(event.dataTransfer?.files ?? [])], desktop);
      if (paths.length > 0) desktop.openPaths(paths);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);

  /* ----------------------------------------------------------------- view -- */

  const item = navItemOf(tab);
  const isCompare = item.pick !== undefined;
  const showingDrill = drill !== null;
  const drillResult = drill
    ? (() => {
        const candidate = results[DRILL_RESULT[drill.viewer]];
        return isResultFor(candidate, drill.left, drill.right) ? candidate : undefined;
      })()
    : undefined;
  const result = showingDrill
    ? drillResult
    : TAB_RESULT[tab]
      ? results[TAB_RESULT[tab] ?? 'text']
      : undefined;

  const view = useMemo<ViewProps>(
    () => ({
      filter: settings.resultFilter,
      onFilter: (resultFilter) => updateSettings({ resultFilter }),
      font: settings.contentFont,
    }),
    [settings.resultFilter, settings.contentFont, updateSettings],
  );
  const onSearch = useCallback((value: string): void => setSearch(value), []);
  const onWrap = useCallback(
    (value: boolean): void => updateSettings({ wrap: value }),
    [updateSettings],
  );
  const onSelectEntry = useCallback((node: TreeNode): void => setSelectedPath(node.path), []);
  const onLayout = useCallback(
    (value: TextLayout): void => updateSettings({ textLayout: value }),
    [updateSettings],
  );
  const onSyntax = useCallback(
    (value: boolean): void => updateSettings({ syntax: value }),
    [updateSettings],
  );

  const note = NOTES[tab];
  const fields = OPTION_FIELDS[tab];
  const secondary: ReactNode[] = [];
  if (tab === 'text' || tab === 'folders') {
    secondary.push(
      <button
        key="html"
        type="button"
        className="ghost"
        disabled={!has(tab === 'text' ? 'text' : 'tree')}
        onClick={() => exportReport(tab === 'text' ? 'text' : 'tree')}
      >
        导出 HTML 报告
      </button>,
      <button
        key="json"
        type="button"
        className="ghost"
        disabled={!has(tab === 'text' ? 'text' : 'tree')}
        onClick={() =>
          exportJson(`opencompare-${tab}.json`, results[tab === 'text' ? 'text' : 'tree']?.value)
        }
      >
        导出 JSON
      </button>,
    );
  }
  if (tab === 'table')
    secondary.push(
      <button
        key="json"
        type="button"
        className="ghost"
        disabled={!has('table')}
        onClick={() => exportJson('opencompare-table.json', results.table?.value)}
      >
        导出 JSON
      </button>,
    );
  if (tab === 'image') {
    const image = results.image?.value;
    secondary.push(
      <button
        key="stats"
        type="button"
        className="ghost"
        disabled={!image}
        onClick={() =>
          image &&
          exportJson('opencompare-image.json', {
            ...image,
            left: undefined,
            right: undefined,
            overlay: undefined,
          })
        }
      >
        导出统计
      </button>,
    );
  }
  if (tab === 'binary' || tab === 'archive') {
    secondary.push(
      <button
        key="json"
        type="button"
        className="ghost"
        disabled={!has(TAB_RESULT[tab] ?? 'hex')}
        onClick={() =>
          exportJson(`opencompare-${tab}.json`, results[TAB_RESULT[tab] ?? 'hex']?.value)
        }
      >
        导出 JSON
      </button>,
    );
  }
  if (tab === 'sync') {
    secondary.push(
      <button
        key="apply"
        type="button"
        className="danger"
        disabled={!has('plan')}
        onClick={applyPlan}
      >
        执行同步
      </button>,
      <button
        key="json"
        type="button"
        className="ghost"
        disabled={!has('plan')}
        onClick={() => exportJson('opencompare-sync.json', results.plan?.value)}
      >
        导出计划
      </button>,
    );
  }
  if (tab === 'merge')
    secondary.push(
      <button
        key="json"
        type="button"
        className="ghost"
        disabled={!has('merge')}
        onClick={() => exportJson('opencompare-merge.json', results.merge?.value)}
      >
        导出结果
      </button>,
    );

  const zoomControl = isCompare && (
    <ZoomControl
      font={settings.contentFont}
      onZoom={zoom}
      onReset={() => updateSettings({ contentFont: FONT.default })}
    />
  );

  let content: ReactNode;
  if (tab === 'sessions') {
    content = (
      <div className="page-scroll">
        <SessionsView left={left} right={right} kind={sessionKind} onLoad={loadSession} />
      </div>
    );
  } else if (tab === 'about') {
    content = (
      <div className="page-scroll">
        <AboutView version={APP_VERSION} settings={settings} update={updateSettings} />
      </div>
    );
  } else if (!result) {
    content = showingDrill ? (
      <div className="empty-state">
        <span className="empty-icon" aria-hidden="true">
          ◈
        </span>
        <h2>正在读取「{drill.name}」…</h2>
      </div>
    ) : (
      <EmptyState item={item} />
    );
  } else {
    content = (
      <ResultView
        result={result}
        view={view}
        search={search}
        onSearch={onSearch}
        wrap={settings.wrap}
        onWrap={onWrap}
        layout={settings.textLayout}
        onLayout={onLayout}
        syntax={settings.syntax}
        onSyntax={onSyntax}
        onSwitchTextView={switchTextView}
        selectedPath={selectedPath}
        onSelect={onSelectEntry}
        onOpen={openEntry}
        onCopy={copyEntry}
        onHexLoad={loadHexWindow}
        folderColumns={settings.folderColumns}
        onFolderColumns={(folderColumns) => updateSettings({ folderColumns })}
        onResetFolderColumns={() => updateSettings({ folderColumns: DEFAULT_FOLDER_COLUMNS })}
        folderColumnVisibility={settings.folderColumnVisibility}
        onFolderColumnVisibility={(folderColumnVisibility) =>
          updateSettings({ folderColumnVisibility })
        }
      />
    );
  }

  const title = showingDrill ? `「${drill.name}」` : item.label;
  const description = showingDrill ? `${drill.left}  ↔  ${drill.right}` : item.description;

  return (
    <div
      className="app-shell"
      style={
        {
          '--nav-w': settings.navCollapsed ? `${NAV.collapsed}px` : `${settings.navWidth}px`,
          '--options-w': isCompare
            ? settings.optionsCollapsed
              ? `${OPTIONS.collapsed}px`
              : `${settings.optionsWidth}px`
            : '0px',
        } as CSSProperties
      }
    >
      <NavSidebar tab={tab} onSelect={selectTab} settings={settings} update={updateSettings} />
      <div className="app-main">
        <TopBar
          title={title}
          description={description}
          onBack={showingDrill ? () => setDrill(null) : undefined}
        >
          {zoomControl}
          {isCompare && (
            <button
              type="button"
              className="ghost options-toggle"
              title={
                settings.optionsCollapsed
                  ? '展开右侧对比设置'
                  : '收起右侧对比设置，把整列宽度让给对比内容'
              }
              aria-label={settings.optionsCollapsed ? '展开对比设置' : '收起对比设置'}
              aria-expanded={!settings.optionsCollapsed}
              aria-pressed={!settings.optionsCollapsed}
              onClick={() =>
                updateSettings((current) => ({
                  optionsCollapsed: !current.optionsCollapsed,
                }))
              }
            >
              <span aria-hidden="true">⚙</span> 设置
            </button>
          )}
          <ThemeToggle
            theme={settings.theme}
            onToggle={() =>
              updateSettings((current) => ({ theme: current.theme === 'light' ? 'dark' : 'light' }))
            }
          />
          <span className="pill subtle">v{APP_VERSION}</span>
        </TopBar>
        {task.error && <Notice message={task.error} onDismiss={task.dismiss} />}
        {!task.error && notice && (
          <Notice message={notice} onDismiss={() => setNotice(null)} tone="ok" />
        )}
        <main className="result-area" ref={areaRef}>
          {task.busy && <BusyBar label={tab === 'sync' ? '正在生成计划…' : '正在对比…'} />}
          {content}
        </main>
      </div>
      {isCompare && !settings.optionsCollapsed && (
        <OptionsPanel
          title={`${item.label}设置`}
          update={updateSettings}
          actions={
            <>
              <button type="button" className="primary" disabled={task.busy} onClick={runPrimary}>
                {item.action ?? '开始对比'}
              </button>
              {secondary}
            </>
          }
        >
          <OptionsSection title="对比对象">
            <PathFields
              tab={tab}
              sides={item.sides ?? ['左侧文件', '右侧文件']}
              left={left}
              right={right}
              base={tab === 'merge' ? base : undefined}
              onLeft={setLeft}
              onRight={setRight}
              onBase={tab === 'merge' ? setBase : undefined}
              onBrowse={openPicker}
              onSubmit={runPrimary}
            />
          </OptionsSection>
          {fields.length > 0 && (
            <OptionsSection title="选项">
              <OptionsForm
                fields={fields}
                options={optionValues[tab]}
                onChange={setOption}
                dynamicOptions={sheets.map((name) => ({ value: name, label: name }))}
              />
              {tab === 'folders' && (
                <div className="preset-row">
                  <span className="preset-label">排除预设</span>
                  {EXCLUDE_PRESETS.map(([label, patterns]) => (
                    <button
                      key={label}
                      type="button"
                      className="ghost compact"
                      title={`把 ${patterns} 加入「排除」`}
                      onClick={() => {
                        const merged = [
                          ...new Set([
                            ...list(textOf(optionValues.folders, 'exclude')),
                            ...list(patterns),
                          ]),
                        ];
                        setOption('exclude', merged.join(', '));
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </OptionsSection>
          )}
          {note && <OptionsNote warning={note.warning}>{note.text}</OptionsNote>}
        </OptionsPanel>
      )}
      {picker && <PathPicker state={picker} onPick={pickPath} onClose={() => setPicker(null)} />}
      {dropping && (
        <div className="drop-overlay">
          <div className="drop-card">
            <span className="drop-icon">⇄</span>
            <strong>松开以比较</strong>
            <span>放入两个文件直接对比，放入一个文件夹作为左侧</span>
          </div>
        </div>
      )}
    </div>
  );
}
