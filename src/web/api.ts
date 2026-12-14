import type {
  ArchiveComparison,
  BinaryDiff,
  DiffAlgorithm,
  HexRow,
  ImageComparison,
  MergeResult,
  SyncAction,
  SyncPlan,
  TableComparison,
  TextDiff,
  TextViewMode,
  TreeComparison,
} from '../domain/types.js';

export interface SessionSummary {
  id: string;
  name: string;
  left: string;
  right: string;
  kind: string;
  createdAt: string;
}

export interface BrowseEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: 'file' | 'dir' | 'symlink';
}

export interface BrowseResult {
  readonly current: string;
  readonly parent: string | null;
  readonly entries: readonly BrowseEntry[];
  readonly drives?: readonly string[];
}

export interface DiffRules {
  readonly ignoreCase?: boolean;
  readonly whitespace?: string;
  readonly ignoreBlankLines?: boolean;
  readonly ignoreComments?: readonly string[];
  readonly ignoreLines?: readonly string[];
  /**
   * `patience` anchors on lines that occur once on both sides and minimises
   * the gaps between them; `myers` runs the plain shortest-edit-script search.
   */
  readonly algorithm?: DiffAlgorithm;
  /** Report a line removed here and inserted elsewhere as moved. Default on. */
  readonly detectMoves?: boolean;
  /** `structured` compares JSON by parsed paths; `text` compares lines. */
  readonly view?: TextViewMode;
  /** `semantic` ignores object key order; `ordered` keeps it. */
  readonly structureMode?: 'semantic' | 'ordered';
  /** Array elements are aligned by this key instead of by position. */
  readonly arrayKey?: string;
}

export interface FolderRules {
  readonly criterion?: string;
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  readonly maxDepth?: number;
  readonly caseSensitive?: boolean;
  /** Modification times closer than this many seconds count as the same time. */
  readonly timeTolerance?: number;
  /** Recognise one clock offset shared by most files as no difference. */
  readonly ignoreTimeShift?: boolean;
  /** Find files that exist on one side only under another path on the other side. */
  readonly detectRenames?: boolean;
}

export interface TableRules {
  readonly keyColumns?: readonly number[];
  readonly hiddenColumns?: readonly number[];
  readonly numericTolerance?: number;
  readonly dateToleranceMs?: number;
  readonly sort?: boolean;
  readonly header?: boolean | 'auto';
  readonly sheet?: string;
}

/**
 * One window of the two files as hex. The whole file is the view: ask for
 * another window with `offset`, or jump with `nav` and `from`.
 */
export interface HexView {
  readonly leftPath: string;
  readonly rightPath: string;
  readonly leftSize: number;
  readonly rightSize: number;
  /** Rows needed to show the longer of the two files. */
  readonly totalRows: number;
  readonly rowBytes: number;
  /** Offset of the first row in `rows`. */
  readonly offset: number;
  /**
   * Size of the window in rows; `rows` holds that many, or fewer only where
   * the file runs out. The window covers `offset` to `offset + length * rowBytes`.
   */
  readonly length: number;
  readonly rows: readonly HexRow[];
  /** Byte offset at which the files first differ; -1 when they are identical. */
  readonly firstDifference: number;
  /**
   * Row offset of the difference a navigation landed on; -1 when there is no
   * further difference in that direction; absent for plain windows.
   */
  readonly target?: number;
  /** Row offset of the next differing row after this window; -1 when there is none. */
  readonly nextDifference: number;
  /** Row offset of the previous differing row before this window; -1 when there is none. */
  readonly previousDifference: number;
}

export interface HexWindow {
  /** Offset to show; rounded down to a row boundary. */
  readonly offset?: number;
  /** Window size in rows; 512 by default, 4,096 at most. */
  readonly length?: number;
  /** `first` starts at the first difference, the others at the difference next to `from`. */
  readonly nav?: 'first' | 'next' | 'previous';
  /** Row offset the navigation starts from. */
  readonly from?: number;
}

/** What copying one file to the other side did. */
export interface CopyResult {
  readonly source: string;
  readonly destination: string;
  readonly size: number;
  /** `sha256` when the copy was verified by digest; `size` for very large files. */
  readonly verified: 'sha256' | 'size';
}

export interface ImageRules {
  readonly tolerance?: number;
  readonly rotate?: number;
  readonly flip?: string;
}

interface Envelope<T> {
  ok: boolean;
  value: T;
  error?: string;
}

/** A request that can be cancelled, so a superseded navigation cannot overwrite a newer one. */
export interface RequestOptions {
  readonly signal?: AbortSignal;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const payload = (await response.json()) as Envelope<T>;
  if (!payload.ok || !response.ok) throw new Error(payload.error ?? '请求失败');
  return payload.value;
}

/** True when an error only means the request was cancelled on purpose. */
export function isCancelled(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === 'AbortError';
}

function query(
  params: Record<string, string | number | boolean | readonly (string | number)[] | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === '') continue;
    search.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  return search.toString();
}

function post<T>(url: string, body: unknown): Promise<T> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function diffFiles(left: string, right: string, rules: DiffRules = {}): Promise<TextDiff> {
  return request<TextDiff>(
    `/api/diff?${query({
      left,
      right,
      ignoreCase: rules.ignoreCase,
      whitespace: rules.whitespace,
      ignoreBlankLines: rules.ignoreBlankLines,
      ignoreComments: rules.ignoreComments,
      ignoreLines: rules.ignoreLines,
      algorithm: rules.algorithm,
      detectMoves: rules.detectMoves,
      view: rules.view,
      structureMode: rules.structureMode,
      arrayKey: rules.arrayKey,
    })}`,
  );
}

export function compareFolders(
  left: string,
  right: string,
  rules: FolderRules = {},
): Promise<TreeComparison> {
  return request<TreeComparison>(
    `/api/folders?${query({
      left,
      right,
      criterion: rules.criterion,
      include: rules.include,
      exclude: rules.exclude,
      maxDepth: rules.maxDepth,
      caseSensitive: rules.caseSensitive,
      timeTolerance: rules.timeTolerance,
      ignoreTimeShift: rules.ignoreTimeShift,
      detectRenames: rules.detectRenames,
    })}`,
  );
}

export function planSync(
  left: string,
  right: string,
  direction: string,
  mirror: boolean,
  rules: FolderRules = {},
): Promise<SyncPlan> {
  return post<SyncPlan>('/api/sync/plan', { left, right, direction, mirror, ...rules });
}

export function applySync(
  left: string,
  right: string,
  direction: string,
  mirror: boolean,
  rules: FolderRules = {},
) {
  return post<{ ok: boolean; message: string }[]>('/api/sync/apply', {
    left,
    right,
    direction,
    mirror,
    ...rules,
    confirm: true,
  });
}

export function mergeFiles(left: string, right: string, base?: string): Promise<MergeResult> {
  return post<MergeResult>('/api/merge', { left, right, ...(base ? { base } : {}) });
}

export function listSessions(directory: string): Promise<SessionSummary[]> {
  return request<SessionSummary[]>(
    `/api/sessions?${new URLSearchParams({ directory }).toString()}`,
  );
}

export function saveSessionFile(
  path: string,
  payload: { name: string; left: string; right: string; base?: string; kind: string },
): Promise<string> {
  return post<string>('/api/sessions/save', { path, ...payload });
}

export function browsePath(path: string, options: RequestOptions = {}): Promise<BrowseResult> {
  return request<BrowseResult>(`/api/browse?${new URLSearchParams({ path }).toString()}`, {
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

export function compareTables(
  left: string,
  right: string,
  rules: TableRules = {},
): Promise<TableComparison> {
  return request<TableComparison>(
    `/api/table?${query({
      left,
      right,
      keyColumns: rules.keyColumns,
      hiddenColumns: rules.hiddenColumns,
      numericTolerance: rules.numericTolerance,
      dateToleranceMs: rules.dateToleranceMs,
      sort: rules.sort,
      header: rules.header,
      sheet: rules.sheet,
    })}`,
  );
}

export function listSheets(path: string): Promise<readonly string[]> {
  return request<readonly string[]>(
    `/api/table/sheets?${new URLSearchParams({ path }).toString()}`,
  );
}

export function compareImages(
  left: string,
  right: string,
  rules: ImageRules = {},
): Promise<ImageComparison> {
  return request<ImageComparison>(
    `/api/image?${query({
      left,
      right,
      tolerance: rules.tolerance,
      rotate: rules.rotate,
      flip: rules.flip,
    })}`,
  );
}

export function compareArchives(left: string, right: string): Promise<ArchiveComparison> {
  return request<ArchiveComparison>(
    `/api/archive?${new URLSearchParams({ left, right }).toString()}`,
  );
}

export function diffBinaryFiles(left: string, right: string): Promise<BinaryDiff> {
  return request<BinaryDiff>(`/api/binary?${new URLSearchParams({ left, right }).toString()}`);
}

export function hexFiles(
  left: string,
  right: string,
  window: HexWindow = {},
  options: RequestOptions = {},
): Promise<HexView> {
  const search = query({ left, right, ...window });
  return request<HexView>(`/api/hex?${search}`, {
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/**
 * Copy one file to the other side. The server refuses without `confirm`, and
 * refuses to replace an existing file unless `overwrite` says so. A failed
 * request throws with the reason.
 */
export function copyFileToOtherSide(
  source: string,
  destination: string,
  options: { readonly overwrite?: boolean } = {},
): Promise<CopyResult> {
  return post<CopyResult>('/api/files/copy', {
    source,
    destination,
    confirm: true,
    ...(options.overwrite ? { overwrite: true } : {}),
  });
}

export function renderReport(
  type: 'text' | 'tree',
  value: TextDiff | TreeComparison,
  title: string,
): Promise<string> {
  return post<string>('/api/report', { type, title, value });
}

export type { SyncAction };
