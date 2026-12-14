/** Shared domain contracts. These types have no dependency on Node, HTTP, or the UI. */

export type DiffRowKind = 'equal' | 'delete' | 'insert' | 'replace';

export interface IntraSegment {
  readonly kind: 'equal' | 'delete' | 'insert';
  readonly text: string;
}

export interface DiffRow {
  readonly kind: DiffRowKind;
  /** 1-based line numbers in the original inputs; null when absent. */
  readonly leftLine: number | null;
  readonly rightLine: number | null;
  readonly leftText: string | null;
  readonly rightText: string | null;
  /** Character/word level detail, present only for `replace` rows. */
  readonly intra?: readonly IntraSegment[];
  /** True when this row was ignored by a rule (shown dimmed in the UI). */
  readonly ignored?: boolean;
  /**
   * For a removed or added line: the line number on the other side where the
   * same text now sits. The line moved; it was neither lost nor newly written.
   */
  readonly moved?: number;
}

export interface DiffStats {
  readonly equal: number;
  readonly inserted: number;
  readonly deleted: number;
  readonly replaced: number;
  /** Removed lines found again elsewhere on the other side. */
  readonly moved: number;
}

export type LineEndingStyle = 'CRLF' | 'LF' | 'CR' | 'mixed' | 'none';

/** What is known about a text input beyond its characters. */
export interface TextProfile {
  readonly encoding: string;
  readonly bom: boolean;
  readonly lineEnding: LineEndingStyle;
  readonly lineCount: number;
  /** True when the last line ends with a line break. */
  readonly trailingNewline: boolean;
  readonly bytes: number;
}

export type TextViewMode = 'text' | 'structured';

/**
 * `patience` anchors on lines that occur once on both sides and minimises the
 * gaps between them; `myers` runs the plain shortest-edit-script search.
 */
export type DiffAlgorithm = 'myers' | 'patience';

/** How two texts are read: as lines, or as one JSON document by its structure. */
export interface TextViewOptions {
  /** `structured` reads JSON by its paths; `text` reads lines. Unset picks the structured view when both sides parse. */
  readonly view?: TextViewMode;
  /**
   * `patience` anchors on lines that occur once on both sides and minimises
   * the gaps between them; `myers` runs the plain shortest-edit-script search.
   */
  readonly algorithm?: DiffAlgorithm;
  /** Report a line removed here and inserted elsewhere as moved. */
  readonly detectMoves?: boolean;
  /** `semantic` ignores object key order; `ordered` keeps it. */
  readonly structureMode?: 'semantic' | 'ordered';
  /** Array elements are aligned by this key instead of by position. */
  readonly arrayKey?: string;
}

export interface TextDiff {
  readonly rows: readonly DiffRow[];
  readonly stats: DiffStats;
  /**
   * True when the minimal search ran out of time and some ranges were aligned
   * by unique lines instead of a shortest edit script. Never a blanket result.
   */
  readonly approximate: boolean;
  /** Encoding, line endings and size of both inputs, when the caller looked. */
  readonly profile?: { readonly left: TextProfile; readonly right: TextProfile };
  /** `structured` when the rows show the paths of a parsed document, not its text. */
  readonly mode?: TextViewMode;
  /** True when both inputs parse as one JSON document, so the structured view is available. */
  readonly canStructure?: boolean;
}

export type WhitespaceMode = 'none' | 'trim' | 'collapse' | 'all';

export interface ComparisonRules {
  readonly ignoreCase: boolean;
  readonly whitespace: WhitespaceMode;
  readonly ignoreBlankLines: boolean;
  /** Regex source strings applied to each line before comparison. */
  readonly ignoreLines: readonly string[];
  /** Comment prefixes, e.g. `//` or `#`. */
  readonly ignoreComments: readonly string[];
  /** 1-based inclusive line ranges ignored on both sides. */
  readonly ignoredRanges: readonly { readonly start: number; readonly end: number }[];
}

export interface CompiledRules extends ComparisonRules {
  readonly compiledIgnoreLines: readonly RegExp[];
}

export type ContentCriterion = 'sha256' | 'size' | 'mtime' | 'sizeAndMtime';

export interface FilterOptions {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
  readonly caseSensitive: boolean;
  readonly maxDepth: number;
  readonly followSymlinks: boolean;
}

export interface CompareOptions {
  readonly filters: FilterOptions;
  readonly criterion: ContentCriterion;
  /** Number of comparisons allowed to run at once. */
  readonly concurrency: number;
  /** Modification times closer than this many milliseconds count as the same time. */
  readonly timeToleranceMs?: number;
  /** Recognise one clock offset shared by most files and treat it as no difference. */
  readonly ignoreTimeShift?: boolean;
  /** Find files that exist on one side only under another path on the other side. */
  readonly detectRenames?: boolean;
}

export type EntryStatus = 'equal' | 'leftOnly' | 'rightOnly' | 'modified' | 'typeChanged';

export interface FileMeta {
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256?: string;
  readonly mode: number;
  readonly isSymbolicLink: boolean;
}

/** What can be seen to differ between the two sides of an entry. */
export interface EntryDifference {
  /** `content` means the sizes match but the bytes do not. */
  readonly kind: 'size' | 'mtime' | 'sizeAndMtime' | 'content' | 'type';
  /** Right minus left in bytes, when the size takes part. */
  readonly sizeDelta?: number;
  /** Right minus left in milliseconds, when the time takes part. */
  readonly timeDelta?: number;
}

export interface TreeNode {
  readonly path: string;
  readonly name: string;
  readonly kind: 'file' | 'dir' | 'symlink';
  readonly status: EntryStatus;
  readonly left?: FileMeta;
  readonly right?: FileMeta;
  readonly children?: readonly TreeNode[];
  /** Why the two sides differ; absent for entries that are the same or on one side only. */
  readonly difference?: EntryDifference;
  /**
   * For a file present on one side only: the path on the other side where the
   * same content lives. The file was moved or renamed, not lost or newly added.
   */
  readonly counterpart?: string;
  /** For a folder: how many files below it differ between the two sides. */
  readonly differences?: number;
}

export interface TreeSummary {
  readonly equal: number;
  readonly leftOnly: number;
  readonly rightOnly: number;
  readonly modified: number;
  readonly typeChanged: number;
  /** Folders by status; absent in comparisons made before folders were counted. */
  readonly folders?: {
    readonly equal: number;
    readonly modified: number;
    readonly leftOnly: number;
    readonly rightOnly: number;
  };
}

export interface TreeComparison {
  readonly leftRoot: string;
  readonly rightRoot: string;
  readonly entries: readonly TreeNode[];
  readonly summary: TreeSummary;
  /** The clock offset that was recognised and left out of the judgement, if any. */
  readonly timeShiftMs?: number;
  /** Files found on the other side under a different path. */
  readonly renamed?: number;
}

export type SyncDirection = 'leftToRight' | 'rightToLeft' | 'twoWay';

export interface SyncOptions {
  readonly direction: SyncDirection;
  /** Mirror mode also deletes destinations that have no source counterpart. */
  readonly mirror: boolean;
  readonly overwriteModified: boolean;
}

export type SyncActionKind = 'copy' | 'update' | 'delete' | 'conflict' | 'skip';

export interface SyncAction {
  readonly kind: SyncActionKind;
  readonly relativePath: string;
  readonly source: string | null;
  readonly destination: string;
  readonly from: 'left' | 'right' | null;
  readonly to: 'left' | 'right';
  readonly reason: string;
  readonly size?: number;
}

export interface SyncPlan {
  readonly leftRoot: string;
  readonly rightRoot: string;
  readonly options: SyncOptions;
  readonly actions: readonly SyncAction[];
  readonly summary: Record<SyncActionKind, number>;
}

export interface SyncOutcome {
  readonly action: SyncAction;
  readonly ok: boolean;
  readonly message: string;
}

export interface BinaryRegion {
  readonly status: 'equal' | 'modified';
  readonly leftOffset: number;
  readonly rightOffset: number;
  readonly length: number;
}

/** One sixteen-byte row of two files shown as hex, side by side. */
export interface HexRow {
  readonly offset: number;
  readonly left: string;
  readonly right: string;
  readonly status: 'equal' | 'modified';
}

export interface BinaryDiff {
  readonly leftSize: number;
  readonly rightSize: number;
  readonly regions: readonly BinaryRegion[];
  readonly approximate: boolean;
}

export interface MergeChunk {
  readonly kind: 'stable' | 'left' | 'right' | 'conflict';
  readonly baseLines: readonly string[];
  readonly leftLines: readonly string[];
  readonly rightLines: readonly string[];
}

export interface MergeResult {
  readonly chunks: readonly MergeChunk[];
  readonly output: readonly string[];
  readonly conflicts: number;
}

export type CellStatus = 'equal' | 'modified' | 'leftOnly' | 'rightOnly';

export interface TableCell {
  readonly status: CellStatus;
  readonly left: string | null;
  readonly right: string | null;
}

export interface TableRow {
  readonly key: string;
  readonly status: 'equal' | 'modified' | 'leftOnly' | 'rightOnly';
  readonly cells: readonly TableCell[];
}

export interface TableComparison {
  readonly leftPath: string;
  readonly rightPath: string;
  readonly headers: readonly string[];
  readonly hiddenColumns: readonly number[];
  readonly rows: readonly TableRow[];
  readonly summary: {
    readonly equal: number;
    readonly modified: number;
    readonly leftOnly: number;
    readonly rightOnly: number;
  };
}

export interface ImageComparison {
  readonly leftPath: string;
  readonly rightPath: string;
  readonly width: number;
  readonly height: number;
  readonly leftWidth: number;
  readonly leftHeight: number;
  readonly rightWidth: number;
  readonly rightHeight: number;
  readonly changedPixels: number;
  readonly totalPixels: number;
  readonly tolerance: number;
  readonly left: string;
  readonly right: string;
  readonly overlay: string;
}

export interface ArchiveEntry {
  readonly name: string;
  readonly size: number;
  readonly crc32: number;
  readonly directory: boolean;
}

export interface ArchiveComparison {
  readonly leftPath: string;
  readonly rightPath: string;
  readonly entries: readonly {
    readonly name: string;
    readonly status: 'equal' | 'modified' | 'leftOnly' | 'rightOnly' | 'typeChanged';
    readonly left: ArchiveEntry | null;
    readonly right: ArchiveEntry | null;
  }[];
  readonly summary: Record<ArchiveComparison['entries'][number]['status'], number>;
}

export interface Session {
  readonly id: string;
  readonly name: string;
  readonly left: string;
  readonly right: string;
  readonly base?: string;
  readonly kind: 'files' | 'folders' | 'merge';
  readonly rules: ComparisonRules;
  readonly filters: FilterOptions;
  readonly createdAt: string;
}
