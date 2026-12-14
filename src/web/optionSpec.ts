import type { DiffRules, FolderRules, ImageRules, TableRules } from './api.js';
import type { TextViewMode } from '../domain/types.js';

/**
 * The options of every screen, described once.
 *
 * A field is data, so the form that collects the options and the code that
 * turns them into a request share one definition: adding an option is one
 * entry here, and nothing else can go out of step with it.
 */

export interface OptionChoice {
  readonly value: string;
  readonly label: string;
}

export type Field =
  | {
      readonly kind: 'text';
      readonly key: string;
      readonly label: string;
      readonly default: string;
      readonly placeholder?: string;
      readonly hint?: string;
    }
  | {
      readonly kind: 'checkbox';
      readonly key: string;
      readonly label: string;
      readonly hint?: string;
      /** Checked before the user decides; off when absent. */
      readonly default?: boolean;
    }
  | {
      readonly kind: 'select';
      readonly key: string;
      readonly label: string;
      readonly options: readonly OptionChoice[];
      /** The choices are not known until a workbook is read. */
      readonly dynamic?: boolean;
      /** Wording of the "no particular choice" entry, when there is one. */
      readonly emptyLabel?: string;
      /** The choice made before the user picks one; the first when absent. */
      readonly default?: string;
      readonly hint?: string;
    };

export type OptionValue = string | boolean;
export type Options = Readonly<Record<string, OptionValue>>;

/** A comma-separated list with blank items removed. */
export function list(value: string): string[] {
  return value
    .split(/[,，]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** Whole numbers (zero or more) from a comma-separated list; anything else is dropped. */
export function indexes(value: string): number[] {
  return list(value)
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item) && item >= 0);
}

/** A number from a field, or `fallback` when it is blank or not a number. */
export function numberOf(value: OptionValue | undefined, fallback: number): number {
  const parsed = typeof value === 'string' ? Number(value.trim()) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function textOf(options: Options, key: string): string {
  const value = options[key];
  return typeof value === 'string' ? value : '';
}

function flagOf(options: Options, key: string): boolean {
  return options[key] === true;
}

/* ------------------------------------------------------------ the screens -- */

export const OPTION_FIELDS = {
  text: [
    { kind: 'checkbox', key: 'ignoreCase', label: '忽略大小写' },
    { kind: 'checkbox', key: 'ignoreBlankLines', label: '忽略空行' },
    {
      kind: 'select',
      key: 'whitespace',
      label: '空白处理',
      options: [
        { value: 'none', label: '不忽略' },
        { value: 'trim', label: '忽略首尾空白' },
        { value: 'collapse', label: '折叠连续空白' },
        { value: 'all', label: '忽略全部空白' },
      ],
    },
    {
      kind: 'text',
      key: 'ignoreComments',
      label: '注释前缀',
      default: '',
      placeholder: '//,#（这些开头的行不计差异）',
    },
    {
      kind: 'text',
      key: 'ignoreLines',
      label: '忽略行（正则）',
      default: '',
      placeholder: '^\\s*version',
    },
    {
      kind: 'checkbox',
      key: 'detectMoves',
      label: '识别移动的行',
      default: true,
      hint: '同一行在两边位置不同时标为「移动」，而不是一删一增。',
    },
    {
      kind: 'select',
      key: 'algorithm',
      label: '对齐算法',
      hint: '「锚点对齐」先对齐两边只出现一次的行，大文件和大幅改动也保持清楚；「最短编辑」求逐行最短脚本，改动很小的结果更紧凑。',
      options: [
        { value: 'patience', label: '锚点对齐（推荐）' },
        { value: 'myers', label: '最短编辑脚本' },
      ],
    },
    {
      kind: 'select',
      key: 'structureMode',
      label: 'JSON 结构比较',
      hint: '只对「按结构」视图生效。',
      options: [
        { value: 'semantic', label: '忽略键的顺序' },
        { value: 'ordered', label: '保留键的顺序' },
      ],
    },
    {
      kind: 'text',
      key: 'arrayKey',
      label: '数组对齐键',
      default: '',
      placeholder: '留空按位置对齐，如 id',
      hint: '只对「按结构」视图生效：数组元素按该键的值对齐，而不是按位置。',
    },
  ],

  folders: [
    {
      kind: 'select',
      key: 'criterion',
      label: '怎样判断相同',
      hint: '「修改时间」指文件自己的时间戳，只用来说明两个文件是否一样。',
      options: [
        { value: 'sha256', label: '内容（SHA-256）' },
        { value: 'size', label: '大小' },
        { value: 'mtime', label: '修改时间' },
        { value: 'sizeAndMtime', label: '大小 + 修改时间' },
      ],
    },
    {
      kind: 'text',
      key: 'timeTolerance',
      label: '修改时间容差（秒）',
      default: '0',
      hint: '时间相差不超过这个数的文件视为时间相同。复制、解压常让时间差一两秒。',
    },
    {
      kind: 'checkbox',
      key: 'ignoreTimeShift',
      label: '忽略整体时间偏移',
      hint: '多数文件的时间都相差同一个值（如解压到另一个时区）时，按这个偏移比较。',
    },
    {
      kind: 'checkbox',
      key: 'detectRenames',
      label: '识别重命名和移动',
      default: true,
      hint: '一侧独有的文件与另一侧别处内容相同的文件配对，显示为重命名或移动。',
    },
    {
      kind: 'text',
      key: 'include',
      label: '只包含',
      default: '',
      placeholder: '*.txt,src/**',
    },
    {
      kind: 'text',
      key: 'exclude',
      label: '排除',
      default: '',
      placeholder: 'node_modules/**,*.log',
    },
    { kind: 'text', key: 'maxDepth', label: '最多几层', default: '64' },
  ],

  table: [
    {
      kind: 'text',
      key: 'keyColumns',
      label: '关键列序号',
      default: '',
      placeholder: '留空按行号对齐，如 0 或 0,1',
    },
    { kind: 'text', key: 'hiddenColumns', label: '不比较的列', default: '', placeholder: '2,3' },
    { kind: 'text', key: 'numericTolerance', label: '数值容差', default: '0' },
    { kind: 'text', key: 'dateTolerance', label: '日期容差（毫秒）', default: '0' },
    {
      kind: 'select',
      key: 'headerChoice',
      label: '表头行',
      options: [
        { value: 'auto', label: '自动识别' },
        { value: 'first', label: '第一行' },
        { value: 'none', label: '没有表头' },
      ],
    },
    {
      kind: 'select',
      key: 'sheet',
      label: '工作表',
      default: '',
      options: [],
      dynamic: true,
      emptyLabel: '默认工作表',
      hint: '多工作表的工作簿可以在这里选择。',
    },
    { kind: 'checkbox', key: 'sortRows', label: '按关键列排序' },
  ],

  image: [
    { kind: 'text', key: 'tolerance', label: 'RGB 容差', default: '0' },
    {
      kind: 'select',
      key: 'rotate',
      label: '旋转右侧图片',
      options: [
        { value: '0', label: '不旋转' },
        { value: '90', label: '90°' },
        { value: '180', label: '180°' },
        { value: '270', label: '270°' },
      ],
    },
    {
      kind: 'select',
      key: 'flip',
      label: '翻转右侧图片',
      options: [
        { value: 'none', label: '不翻转' },
        { value: 'horizontal', label: '左右翻转' },
        { value: 'vertical', label: '上下翻转' },
      ],
    },
  ],

  sync: [
    {
      kind: 'select',
      key: 'direction',
      label: '方向',
      options: [
        { value: 'leftToRight', label: '左 → 右' },
        { value: 'rightToLeft', label: '右 → 左' },
        { value: 'twoWay', label: '双向（冲突会标出）' },
      ],
    },
    {
      kind: 'checkbox',
      key: 'mirror',
      label: '镜像',
      hint: '目标一侧多出来的文件会被删除。',
    },
  ],

  binary: [],
  archive: [],
  merge: [],
  sessions: [],
  about: [],
} as const satisfies Record<string, readonly Field[]>;

export type OptionTab = keyof typeof OPTION_FIELDS;

/** The value a text or select field starts from: its own, else the first choice. */
function startingValue(field: Exclude<Field, { kind: 'checkbox' }>): string {
  return field.kind === 'select' ? (field.default ?? field.options[0]?.value ?? '') : field.default;
}

/** The starting values of a screen: every text and select field at its default. */
export function defaultOptions(tab: OptionTab): Options {
  const options: Record<string, OptionValue> = {};
  for (const field of OPTION_FIELDS[tab]) {
    options[field.key] =
      field.kind === 'checkbox'
        ? (field as { readonly default?: boolean }).default === true
        : startingValue(field);
  }
  return options;
}

/** The starting values of every screen, so each keeps its own options while the user moves around. */
export function allDefaultOptions(): Record<OptionTab, Options> {
  const all = {} as Record<OptionTab, Options>;
  for (const tab of Object.keys(OPTION_FIELDS) as OptionTab[]) all[tab] = defaultOptions(tab);
  return all;
}

/* ------------------------------------------------------- request builders -- */

export function textRulesOf(options: Options, view?: TextViewMode): DiffRules {
  const structureMode = textOf(options, 'structureMode');
  const arrayKey = textOf(options, 'arrayKey').trim();
  return {
    ignoreCase: flagOf(options, 'ignoreCase'),
    whitespace: textOf(options, 'whitespace') || 'none',
    ignoreBlankLines: flagOf(options, 'ignoreBlankLines'),
    ignoreComments: list(textOf(options, 'ignoreComments')),
    ignoreLines: list(textOf(options, 'ignoreLines')),
    detectMoves: flagOf(options, 'detectMoves'),
    algorithm: textOf(options, 'algorithm') === 'myers' ? 'myers' : 'patience',
    ...(view ? { view } : {}),
    structureMode: structureMode === 'ordered' ? 'ordered' : 'semantic',
    ...(arrayKey ? { arrayKey } : {}),
  };
}

export function folderRulesOf(options: Options): FolderRules {
  return {
    criterion: textOf(options, 'criterion') || 'sha256',
    include: list(textOf(options, 'include')),
    exclude: list(textOf(options, 'exclude')),
    maxDepth: Math.round(numberOf(options.maxDepth, 64)),
    timeTolerance: Math.max(0, numberOf(options.timeTolerance, 0)),
    ignoreTimeShift: flagOf(options, 'ignoreTimeShift'),
    detectRenames: flagOf(options, 'detectRenames'),
  };
}

/** Exclusion presets people reach for most, offered next to the exclude field. */
export const EXCLUDE_PRESETS: readonly (readonly [label: string, patterns: string])[] = [
  ['版本控制与依赖', 'node_modules/**,.git/**,.svn/**,.hg/**,__pycache__/**,.venv/**,venv/**'],
  [
    '构建产物与临时文件',
    'dist/**,build/**,out/**,target/**,.cache/**,tmp/**,temp/**,*.log,*.tmp,.DS_Store,Thumbs.db',
  ],
  ['IDE 与系统文件', '.idea/**,.vscode/**,*.swp,desktop.ini,.DS_Store,Thumbs.db'],
];

export function tableRulesOf(options: Options, workbookSheets: readonly string[]): TableRules {
  const sheet = textOf(options, 'sheet');
  const header = textOf(options, 'headerChoice');
  return {
    keyColumns: indexes(textOf(options, 'keyColumns')),
    hiddenColumns: indexes(textOf(options, 'hiddenColumns')),
    numericTolerance: Math.max(0, numberOf(options.numericTolerance, 0)),
    dateToleranceMs: Math.max(0, numberOf(options.dateTolerance, 0)),
    sort: flagOf(options, 'sortRows'),
    header: header === 'first' ? true : header === 'none' ? false : 'auto',
    ...(sheet && workbookSheets.includes(sheet) ? { sheet } : {}),
  };
}

export function imageRulesOf(options: Options): ImageRules {
  const rotate = numberOf(options.rotate, 0);
  const flip = textOf(options, 'flip');
  return {
    tolerance: Math.max(0, numberOf(options.tolerance, 0)),
    ...(rotate === 90 || rotate === 180 || rotate === 270 ? { rotate } : {}),
    ...(flip === 'horizontal' || flip === 'vertical' ? { flip } : {}),
  };
}

export function syncOptionsOf(options: Options): { direction: string; mirror: boolean } {
  return {
    direction: textOf(options, 'direction') || 'leftToRight',
    mirror: flagOf(options, 'mirror'),
  };
}
