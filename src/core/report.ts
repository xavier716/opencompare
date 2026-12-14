import type { TextDiff, TreeNode, TreeComparison } from '../domain/types.js';
import { STATUS_LABELS, textSummaryLine, treeSummaryLine } from '../domain/wording.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STYLE = `
:root { color-scheme: light; font-family: ui-sans-serif, system-ui, sans-serif; }
body { margin: 2rem; color: #1b1f24; background: #fff; }
h1 { font-size: 1.4rem; }
table { border-collapse: collapse; width: 100%; font-family: ui-monospace, monospace; font-size: 13px; }
th, td { border: 1px solid #d8dee4; padding: 4px 8px; text-align: left; vertical-align: top; white-space: pre-wrap; }
th { background: #f6f8fa; }
.equal { color: #57606a; }
.insert { background: #dafbe1; }
.delete { background: #ffebe9; }
.replace { background: #fff8c5; }
.summary { color: #57606a; margin-bottom: 1rem; }
`;

export function renderTextReport(diff: TextDiff, title: string): string {
  const rows = diff.rows
    .map((row) => {
      const leftNumber = row.leftLine ?? '';
      const rightNumber = row.rightLine ?? '';
      const leftText = escapeHtml(row.leftText ?? '');
      const rightText = escapeHtml(row.rightText ?? '');
      return `<tr class="${row.kind}"><td>${leftNumber}</td><td>${leftText}</td><td>${rightNumber}</td><td>${rightText}</td></tr>`;
    })
    .join('\n');
  const stats = escapeHtml(textSummaryLine(diff.stats));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>
<h1>${escapeHtml(title)}</h1>
<p class="summary">${stats}${diff.approximate ? ' · 已使用近似对比' : ''}</p>
<table><thead><tr><th>#</th><th>左侧</th><th>#</th><th>右侧</th></tr></thead><tbody>${rows}</tbody></table>
</body></html>`;
}

export function renderTreeReport(comparison: TreeComparison, title: string): string {
  const walk = (nodes: readonly TreeNode[]): string =>
    nodes
      .map((node) => {
        const row = `<tr class="${node.status}"><td>${escapeHtml(node.path)}</td><td>${STATUS_LABELS[node.status]}</td><td>${node.left?.size ?? ''}</td><td>${node.right?.size ?? ''}</td></tr>`;
        return row + (node.children ? walk(node.children) : '');
      })
      .join('\n');
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head><body>
<h1>${escapeHtml(title)}</h1>
<p class="summary">${escapeHtml(treeSummaryLine(comparison.summary))}</p>
<p class="summary">${escapeHtml(comparison.leftRoot)} → ${escapeHtml(comparison.rightRoot)}</p>
<table><thead><tr><th>路径</th><th>状态</th><th>左侧大小</th><th>右侧大小</th></tr></thead><tbody>${walk(comparison.entries)}</tbody></table>
</body></html>`;
}
