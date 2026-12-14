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
import { browsePath, isCancelled, type BrowseEntry, type BrowseResult } from './api.js';
import { useElementWidth, useVirtualWindow } from './hooks.js';
import {
  DRIVES_TOKEN,
  breadcrumbs,
  isAbsoluteLike,
  joinPath,
  quickAccess,
  sameEntryPath,
} from './paths.js';
import {
  FILE_FILTER_PRESETS,
  TABLE_EXTENSIONS,
  fileExtension,
  preselectedEntry,
  visibleEntries,
} from './pickerLogic.js';

export type PickerTarget = 'left' | 'right' | 'base';

export interface PickerState {
  readonly target: PickerTarget;
  readonly kind: 'file' | 'dir';
  readonly initial: string;
}

/** Tile geometry, shared with the style sheet through inline sizes. */
const TILE = { minWidth: 104, height: 92, gap: 6 } as const;
const TILE_ROW = TILE.height + TILE.gap;

interface Navigation {
  readonly history: readonly string[];
  readonly index: number;
}

interface LoadOptions {
  /** Add the folder to the back/forward history. */
  readonly push?: boolean;
  /** Path of the entry to preselect once the listing arrives. */
  readonly select?: string;
}

const FileIcon = memo(function FileIcon({
  name,
  kind,
}: {
  name: string;
  kind: BrowseEntry['kind'];
}): ReactNode {
  if (kind === 'dir') {
    return (
      <span className="dialog-file-icon folder" aria-hidden="true">
        <svg viewBox="0 0 48 44">
          <path d="M3 7h15l4 5h23v27H3z" fill="#f7c948" />
          <path d="M3 7h15l4 5H3z" fill="#e8aa28" />
          <path d="M3 15h42v24H3z" fill="#ffd76b" />
        </svg>
      </span>
    );
  }
  const sheet = TABLE_EXTENSIONS.has(fileExtension(name));
  return (
    <span className={`dialog-file-icon ${sheet ? 'sheet' : 'document'}`} aria-hidden="true">
      <svg viewBox="0 0 40 48">
        <path d="M5 2h21l9 9v35H5z" fill="#fff" stroke="#b9c3cd" strokeWidth="1.5" />
        <path d="M26 2v9h9" fill="#e4eaf0" stroke="#b9c3cd" strokeWidth="1.5" />
        {sheet ? (
          <>
            <rect x="10" y="20" width="20" height="17" rx="2" fill="#e2f0d9" />
            <path d="M10 26h20M10 32h20M17 20v17M24 20v17" stroke="#5b9b4a" strokeWidth="1.5" />
          </>
        ) : (
          <path d="M11 22h18M11 28h18M11 34h13" stroke="#90a4b7" strokeWidth="2" />
        )}
      </svg>
    </span>
  );
});

interface TileProps {
  readonly entry: BrowseEntry;
  readonly index: number;
  readonly selected: boolean;
  readonly onChoose: (entry: BrowseEntry) => void;
  readonly onOpen: (entry: BrowseEntry) => void;
}

const ExplorerTile = memo(function ExplorerTile({
  entry,
  index,
  selected,
  onChoose,
  onOpen,
}: TileProps): ReactNode {
  return (
    <button
      type="button"
      data-index={index}
      className={`explorer-item${selected ? ' selected' : ''}`}
      style={{ height: TILE.height, minWidth: TILE.minWidth }}
      title={entry.name}
      onClick={() => onChoose(entry)}
      onDoubleClick={() => onOpen(entry)}
    >
      <FileIcon name={entry.name} kind={entry.kind} />
      <span className="explorer-name">{entry.name}</span>
    </button>
  );
});

export function PathPicker({
  state,
  onPick,
  onClose,
}: {
  state: PickerState;
  onPick: (path: string) => void;
  onClose: () => void;
}): ReactNode {
  const [navigation, setNavigation] = useState<Navigation>({
    history: [state.initial || '.'],
    index: 0,
  });
  const [current, setCurrent] = useState('');
  const [parent, setParent] = useState<string | null>(null);
  const [entries, setEntries] = useState<readonly BrowseEntry[]>([]);
  const [drives, setDrives] = useState<readonly string[]>([]);
  const [selected, setSelected] = useState('');
  const [fileName, setFileName] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [preset, setPreset] = useState('all');
  const [filter, setFilter] = useState('');

  // The newest request wins: a slow answer for a folder the user already left
  // is dropped, and its connection is cancelled.
  const requestId = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  useEffect(() => () => inFlight.current?.abort(), []);

  const applyListing = useCallback((result: BrowseResult, options: LoadOptions): void => {
    setCurrent(result.current);
    setParent(result.parent);
    setEntries(result.entries);
    if (result.drives && result.drives.length > 0) setDrives(result.drives);
    const preselected = options.select ? preselectedEntry(result.entries, options.select) : null;
    setSelected(preselected?.path ?? '');
    setFileName(preselected?.name ?? '');
    setSearch('');
    if (options.push !== false) {
      setNavigation((previous) => {
        if (previous.history[previous.index] === result.current) return previous;
        const kept = previous.history.slice(0, previous.index + 1);
        return { history: [...kept, result.current], index: kept.length };
      });
    }
  }, []);

  const load = useCallback(
    async (path: string, options: LoadOptions = {}): Promise<void> => {
      const id = ++requestId.current;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      setBusy(true);
      setError('');
      try {
        const result = await browsePath(path, { signal: controller.signal });
        if (id !== requestId.current) return;
        applyListing(result, options);
      } catch (cause) {
        if (id !== requestId.current || isCancelled(cause)) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (id === requestId.current) setBusy(false);
      }
    },
    [applyListing],
  );

  useEffect(() => {
    void load(state.initial || '.', { select: state.initial });
  }, [state.initial, load]);

  // Drives are asked for separately: a slow network drive must not hold up the
  // listing of a local folder.
  useEffect(() => {
    const controller = new AbortController();
    browsePath(DRIVES_TOKEN, { signal: controller.signal })
      .then((result) => setDrives(result.drives ?? result.entries.map((entry) => entry.path)))
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const goHistory = (delta: number): void => {
    const index = navigation.index + delta;
    const target = navigation.history[index];
    if (target === undefined) return;
    setNavigation((previous) => ({ ...previous, index }));
    void load(target, { push: false });
  };

  const visible = useMemo(
    () => visibleEntries(entries, { dirsOnly: state.kind === 'dir', filter, search }),
    [entries, state.kind, filter, search],
  );

  const gridRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const width = useElementWidth(innerRef);
  const columns = Math.max(1, Math.floor((width + TILE.gap) / (TILE.minWidth + TILE.gap)));
  const rowCount = Math.ceil(visible.length / columns);
  const windowRange = useVirtualWindow(rowCount, TILE_ROW, gridRef, 3);

  /** Bring a tile into view after keyboard navigation, even outside the rendered slice. */
  const reveal = (index: number): void => {
    const grid = gridRef.current;
    if (!grid) return;
    const top = Math.floor(index / columns) * TILE_ROW;
    const bottom = top + TILE_ROW;
    if (top < grid.scrollTop) grid.scrollTop = top;
    else if (bottom > grid.scrollTop + grid.clientHeight) {
      grid.scrollTop = bottom - grid.clientHeight;
    }
  };

  const choose = (entry: BrowseEntry): void => {
    setSelected(entry.path);
    setFileName(entry.name);
  };

  const open = (entry: BrowseEntry): void => {
    if (entry.kind === 'dir' || entry.kind === 'symlink') void load(entry.path);
    else if (state.kind === 'file') onPick(entry.path);
  };

  const selectedIndex = visible.findIndex((entry) => sameEntryPath(entry.path, selected));
  const moveSelection = (delta: number): void => {
    if (visible.length === 0) return;
    const base = selectedIndex < 0 ? 0 : selectedIndex;
    const next = Math.min(visible.length - 1, Math.max(0, base + delta));
    const entry = visible[next];
    if (entry) choose(entry);
    reveal(next);
  };

  const onGridKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Enter on a focused tile is its own activation; only handle the grid itself.
    switch (event.key) {
      case 'ArrowLeft':
        moveSelection(-1);
        break;
      case 'ArrowRight':
        moveSelection(1);
        break;
      case 'ArrowUp':
        moveSelection(-columns);
        break;
      case 'ArrowDown':
        moveSelection(columns);
        break;
      case 'Home':
        moveSelection(-visible.length);
        break;
      case 'End':
        moveSelection(visible.length);
        break;
      case 'Enter': {
        const entry = visible[selectedIndex];
        if (entry) open(entry);
        break;
      }
      case 'Backspace':
        if (parent) void load(parent);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const confirm = (): void => {
    const chosen = visible.find((entry) => sameEntryPath(entry.path, selected));
    const isFolder = chosen?.kind === 'dir' || chosen?.kind === 'symlink';
    if (state.kind === 'file') {
      // A selected folder is entered, never "opened" as a file.
      if (chosen && isFolder) {
        void load(chosen.path);
        return;
      }
      if (chosen && !isFolder) {
        onPick(chosen.path);
        return;
      }
      const raw = fileName.trim();
      if (!raw) {
        setError('请选择一个文件，或输入文件名');
        return;
      }
      onPick(isAbsoluteLike(raw) || current === DRIVES_TOKEN ? raw : joinPath(current, raw));
      return;
    }
    if (chosen && !isFolder) {
      setError('请选择一个文件夹');
      return;
    }
    if (chosen) {
      onPick(chosen.path);
      return;
    }
    const raw = fileName.trim();
    if (raw) onPick(isAbsoluteLike(raw) || current === DRIVES_TOKEN ? raw : joinPath(current, raw));
    else if (current && current !== DRIVES_TOKEN) onPick(current);
    else setError('请选择一个文件夹');
  };

  const shortcuts = quickAccess(current, drives);
  const crumbs = breadcrumbs(current || '.');
  const rows: ReactNode[] = [];
  for (let index = windowRange.start; index < windowRange.end; index++) {
    rows.push(
      <div className="explorer-row" style={{ height: TILE_ROW, gap: TILE.gap }} key={index}>
        {visible.slice(index * columns, (index + 1) * columns).map((entry, offset) => {
          const position = index * columns + offset;
          return (
            <ExplorerTile
              key={entry.path}
              entry={entry}
              index={position}
              selected={sameEntryPath(entry.path, selected)}
              onChoose={choose}
              onOpen={open}
            />
          );
        })}
      </div>,
    );
  }

  return (
    <div className="modal-backdrop">
      <div className="dialog" role="dialog" aria-modal="true" aria-label="选择路径">
        <header className="dialog-title">
          <span className="dialog-app-icon" aria-hidden="true">
            📂
          </span>
          <h3>{state.kind === 'dir' ? '选择文件夹' : '打开文件'}</h3>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </header>

        <div className="dialog-navbar">
          <button
            type="button"
            className="nav-arrow"
            disabled={navigation.index <= 0}
            onClick={() => goHistory(-1)}
            aria-label="后退"
            title="后退"
          >
            ←
          </button>
          <button
            type="button"
            className="nav-arrow"
            disabled={navigation.index >= navigation.history.length - 1}
            onClick={() => goHistory(1)}
            aria-label="前进"
            title="前进"
          >
            →
          </button>
          <button
            type="button"
            className="nav-arrow"
            disabled={!parent}
            onClick={() => parent && void load(parent)}
            aria-label="上一级"
            title="上一级（Backspace）"
          >
            ↑
          </button>
          <div className="address-bar">
            {crumbs.map((crumb, index) => (
              <span className="crumb" key={`${crumb.path}-${index}`}>
                {index > 0 && <span className="crumb-separator">›</span>}
                <button type="button" onClick={() => void load(crumb.path)}>
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>
          <button
            type="button"
            className="nav-refresh"
            onClick={() => void load(current, { push: false })}
            aria-label="刷新"
            title="刷新（F5）"
          >
            ⟳
          </button>
          <input
            className="dialog-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="搜索当前文件夹"
            aria-label="搜索"
          />
        </div>

        <div className="dialog-commandbar">
          <span>{busy ? '正在读取…' : `${visible.length} 个项目`}</span>
          {search && <span>（已按“{search}”筛选）</span>}
          <span className="dialog-command-divider" />
          <span className="dialog-command-hint">
            双击进入文件夹 · Enter 打开 · Backspace 上一级
          </span>
        </div>

        <div className="dialog-body">
          <aside className="dialog-sidebar">
            <div className="sidebar-title">快速访问</div>
            {shortcuts.map((item) => (
              <button
                key={`${item.label}-${item.path}`}
                type="button"
                className={`sidebar-item${item.path === current ? ' active' : ''}`}
                onClick={() => void load(item.path)}
              >
                <span aria-hidden="true">{item.icon}</span>
                <span>{item.label}</span>
              </button>
            ))}
          </aside>

          <div
            className="explorer-grid"
            ref={gridRef}
            tabIndex={0}
            onKeyDown={onGridKeyDown}
            onDoubleClick={(event) => {
              // A double-click on empty space must not fall through to the dialog.
              if (event.target === event.currentTarget) event.currentTarget.focus();
            }}
          >
            <div
              className="explorer-grid-inner"
              ref={innerRef}
              style={
                {
                  // How many tiles fit across is decided here, from the width,
                  // and handed to the style sheet, which lays out each row.
                  '--tile-columns': columns,
                  paddingTop: windowRange.start * TILE_ROW,
                  paddingBottom: Math.max(0, rowCount - windowRange.end) * TILE_ROW,
                } as CSSProperties
              }
            >
              {rows}
            </div>
            {visible.length === 0 && !busy && (
              <p className="dialog-empty">
                {entries.length === 0 && !error ? '此文件夹是空的' : '此文件夹中没有匹配的项目'}
              </p>
            )}
          </div>
        </div>

        <footer className="dialog-footer">
          <div className="dialog-fields">
            <label>
              <span>{state.kind === 'dir' ? '文件夹(N):' : '文件名(N):'}</span>
              <input
                value={fileName}
                onChange={(event) => setFileName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') confirm();
                }}
                placeholder={
                  state.kind === 'dir' ? '当前文件夹，或输入路径' : '选择文件，或输入文件名、路径'
                }
                aria-label={state.kind === 'dir' ? '文件夹' : '文件名'}
              />
            </label>
            {state.kind === 'file' && (
              <label>
                <span>文件类型(T):</span>
                <span className="type-field">
                  <select
                    value={preset}
                    onChange={(event) => {
                      setPreset(event.target.value);
                      setFilter(FILE_FILTER_PRESETS[event.target.value] ?? '');
                    }}
                    aria-label="文件类型"
                  >
                    <option value="all">所有文件 (*.*)</option>
                    <option value="text">文本文件 (*.txt;*.csv;...)</option>
                    <option value="table">表格文件 (*.xlsx;*.xls;*.dbf)</option>
                    <option value="custom">自定义</option>
                  </select>
                  <input
                    value={filter}
                    onChange={(event) => {
                      setPreset('custom');
                      setFilter(event.target.value);
                    }}
                    placeholder="*.xls;*.dbf"
                    aria-label="自定义文件类型"
                  />
                </span>
              </label>
            )}
          </div>
          <div className="dialog-buttons">
            <button type="button" className="primary" onClick={confirm}>
              {state.kind === 'dir' ? '选择文件夹' : '打开(O)'}
            </button>
            <button type="button" onClick={onClose}>
              取消
            </button>
          </div>
        </footer>
        {error && (
          <div className="dialog-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
