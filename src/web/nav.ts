import type { Tab } from './labels.js';

/**
 * One entry per screen. Everything the shell needs to lay a screen out lives
 * here, so adding a screen is one entry and one view.
 */
export interface NavItem {
  readonly id: Tab;
  readonly label: string;
  readonly icon: string;
  readonly description: string;
  /** The kind of path the screen compares; absent for screens without paths. */
  readonly pick?: 'file' | 'dir';
  /** Label of the main button. */
  readonly action?: string;
  /** Labels of the two path fields, left and right. */
  readonly sides?: readonly [string, string];
  /** What to say before the first comparison. */
  readonly empty: string;
}

export const NAV_GROUPS: { readonly title: string; readonly items: readonly NavItem[] }[] = [
  {
    title: '对比',
    items: [
      {
        id: 'text',
        label: '文本对比',
        icon: '≡',
        description: '逐行比较两个文本文件',
        pick: 'file',
        action: '开始对比',
        empty: '选择两侧的文本文件，点「开始对比」。',
      },
      {
        id: 'folders',
        label: '文件夹对比',
        icon: '▤',
        description: '找出两个文件夹里哪些文件不同',
        pick: 'dir',
        action: '对比文件夹',
        sides: ['左侧文件夹', '右侧文件夹'],
        empty: '选择两侧的文件夹，点「对比文件夹」。',
      },
      {
        id: 'table',
        label: '表格对比',
        icon: '⊞',
        description: '比较 CSV、Excel、DBF 的每一个单元格',
        pick: 'file',
        action: '开始对比',
        empty: '选择两侧的表格文件（xls、xlsx、csv、dbf），点「开始对比」。',
      },
      {
        id: 'image',
        label: '图片对比',
        icon: '▧',
        description: '逐像素比较 PNG、JPEG 图片',
        pick: 'file',
        action: '开始对比',
        empty: '选择两侧的图片文件，点「开始对比」。',
      },
      {
        id: 'binary',
        label: '二进制对比',
        icon: '◈',
        description: '逐字节比较，以十六进制显示',
        pick: 'file',
        action: '开始对比',
        empty: '选择两侧的文件，点「开始对比」。',
      },
      {
        id: 'archive',
        label: '压缩包对比',
        icon: '▣',
        description: '不解压，比较 ZIP 压缩包的内容',
        pick: 'file',
        action: '开始对比',
        empty: '选择两侧的 ZIP 文件或文件夹，点「开始对比」。',
      },
    ],
  },
  {
    title: '操作',
    items: [
      {
        id: 'sync',
        label: '同步',
        icon: '⇄',
        description: '按对比结果复制文件（唯一会写入文件的功能）',
        pick: 'dir',
        action: '生成计划',
        sides: ['来源', '目标'],
        empty: '选择来源和目标文件夹，点「生成计划」。计划只预览，不会改动文件。',
      },
      {
        id: 'merge',
        label: '合并',
        icon: '⑃',
        description: '把两侧的改动合成一份',
        pick: 'file',
        action: '合并',
        sides: ['左侧改动', '右侧改动'],
        empty: '选择两侧改过的文件，点「合并」。',
      },
    ],
  },
  {
    title: '管理',
    items: [
      {
        id: 'sessions',
        label: '会话',
        icon: '◷',
        description: '保存并重新打开常用的对比',
        empty: '',
      },
      { id: 'about', label: '关于', icon: 'ⓘ', description: '版本、功能与显示设置', empty: '' },
    ],
  },
];

export const NAV_ITEMS: readonly NavItem[] = NAV_GROUPS.flatMap((group) => group.items);

export function isTab(value: string): value is Tab {
  return NAV_ITEMS.some((item) => item.id === value);
}

export function navItemOf(tab: Tab): NavItem {
  return NAV_ITEMS.find((item) => item.id === tab) ?? NAV_ITEMS[0]!;
}
