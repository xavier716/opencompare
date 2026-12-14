import { useEffect, useState, type ReactNode } from 'react';
import { listSessions, saveSessionFile, type SessionSummary } from './api.js';
import type { SettingsChange } from './hooks.js';
import { FONT, DEFAULT_SETTINGS, zoomedFont, type UiSettings } from './settings.js';
import { ThemeToggle, ZoomControl } from './shell.js';
import { READ_ONLY_NOTE } from './labels.js';
import { useTask } from './tasks.js';

/**
 * The two screens that are not comparisons. Sessions keep their own state
 * because nothing outside them depends on it; display settings are passed in,
 * so this screen and the frame around it always show the same values.
 */

/* -------------------------------------------------------------- sessions -- */

export type SessionKind = 'files' | 'folders' | 'merge';

const KIND_LABELS: Record<string, string> = {
  files: '文件',
  folders: '文件夹',
  merge: '合并',
};

function stamp(): string {
  const date = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** Where a session file goes for a name, under a directory the user typed. */
export function sessionPath(directory: string, name: string): string {
  const folder = directory.trim().replace(/[\\/]+$/, '');
  return folder === '' || folder === '.' ? `${name}.json` : `${folder}/${name}.json`;
}

export function SessionsView({
  left,
  right,
  kind,
  onLoad,
}: {
  /** The two paths on the comparison screens, which are what gets saved. */
  left: string;
  right: string;
  kind: SessionKind;
  onLoad: (session: SessionSummary) => void;
}): ReactNode {
  const [directory, setDirectory] = useState('.');
  const [name, setName] = useState('');
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([]);
  const task = useTask();

  useEffect(() => {
    void task.run(() => listSessions('.'), setSessions);
    // Read once when the screen opens; "刷新列表" reads it again on demand.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refresh = (): void => void task.run(() => listSessions(directory), setSessions);

  const save = (): void => {
    const finalName = name.trim() || `会话-${stamp()}`;
    void task.run(async () => {
      await saveSessionFile(sessionPath(directory, finalName), {
        name: finalName,
        left,
        right,
        kind,
      });
      return listSessions(directory);
    }, setSessions);
  };

  return (
    <div className="page">
      <section className="page-section">
        <h2>保存当前的对比</h2>
        <p className="hint">
          把两侧的路径存成一个会话文件，下次一键重新对比。会话文件只是一个
          JSON，可以放进版本库或发给同事。
        </p>
        <div className="inline-form">
          <label className="option-field">
            <span>会话目录</span>
            <input
              value={directory}
              onChange={(event) => setDirectory(event.target.value)}
              spellCheck={false}
              placeholder="."
            />
          </label>
          <label className="option-field">
            <span>名称（留空自动编号）</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') save();
              }}
              placeholder="例如：每日对账"
            />
          </label>
        </div>
        <div className="button-row">
          <button type="button" className="primary" disabled={task.busy} onClick={save}>
            保存当前对比
          </button>
          <button type="button" className="ghost" disabled={task.busy} onClick={refresh}>
            刷新列表
          </button>
        </div>
        {task.busy && <p className="hint">正在读取…</p>}
      </section>

      <section className="page-section">
        <h2>已保存的会话</h2>
        <div className="table-scroll">
          <table className="diff-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>类型</th>
                <th>左侧</th>
                <th>右侧</th>
                <th>保存时间</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {sessions.map((session) => (
                <tr key={session.id}>
                  <td>{session.name}</td>
                  <td className="nowrap">{KIND_LABELS[session.kind] ?? session.kind}</td>
                  <td className="mono path-cell" title={session.left}>
                    {session.left}
                  </td>
                  <td className="mono path-cell" title={session.right}>
                    {session.right}
                  </td>
                  <td className="nowrap">{session.createdAt}</td>
                  <td>
                    <button type="button" className="ghost" onClick={() => onLoad(session)}>
                      载入并对比
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {sessions.length === 0 && <p className="pane-empty">这个目录里还没有会话。</p>}
        </div>
      </section>
    </div>
  );
}

/* ----------------------------------------------------------------- about -- */

const SHORTCUTS: readonly (readonly [string, string])[] = [
  ['Ctrl 和 + / -', '增大 / 减小内容字号'],
  ['Ctrl 和 0', '恢复默认字号'],
  ['按住 Ctrl 滚动滚轮', '在对比结果上直接缩放字号'],
  ['F3 / Shift + F3', '下一处 / 上一处不同'],
  ['路径框里按 Enter', '直接开始对比'],
  ['双击文件夹对比里的文件', '查看该文件的内容差异'],
];

export function AboutView({
  version,
  settings,
  update,
}: {
  version: string;
  settings: UiSettings;
  update: (change: SettingsChange) => void;
}): ReactNode {
  return (
    <div className="page">
      <section className="page-section">
        <h2>关于 OpenCompare</h2>
        <div className="about-grid">
          <div className="card">
            <h3>本地优先</h3>
            <p className="hint">
              所有比较都在本机完成，服务只监听 127.0.0.1，文件内容不会离开这台电脑。
            </p>
          </div>
          <div className="card">
            <h3>只读对比</h3>
            <p className="hint">
              {READ_ONLY_NOTE}唯一会写入文件的是「同步」里的执行按钮，而且要先确认。
            </p>
          </div>
          <div className="card">
            <h3>能比较什么</h3>
            <p className="hint">
              文本、文件夹、表格（xls、xlsx、csv、dbf）、图片、二进制、压缩包；另有同步计划与三方合并。
            </p>
          </div>
          <div className="card">
            <h3>开源许可</h3>
            <p className="hint">MIT License · 可自由分发与二次开发。</p>
          </div>
        </div>
      </section>

      <section className="page-section">
        <h2>显示</h2>
        <div className="inline-form">
          <label className="option-field">
            <span>外观</span>
            <ThemeToggle
              theme={settings.theme}
              onToggle={() =>
                update((current) => ({ theme: current.theme === 'light' ? 'dark' : 'light' }))
              }
            />
          </label>
          <label className="option-field">
            <span>内容字号</span>
            <ZoomControl
              font={settings.contentFont}
              onZoom={(direction) =>
                update((current) => ({
                  contentFont: zoomedFont(current.contentFont, direction) ?? current.contentFont,
                }))
              }
              onReset={() => update({ contentFont: FONT.default })}
            />
          </label>
          <label className="option-field">
            <span>布局</span>
            <button
              type="button"
              className="ghost"
              onClick={() =>
                update({
                  navCollapsed: DEFAULT_SETTINGS.navCollapsed,
                  navWidth: DEFAULT_SETTINGS.navWidth,
                  optionsCollapsed: DEFAULT_SETTINGS.optionsCollapsed,
                  optionsWidth: DEFAULT_SETTINGS.optionsWidth,
                })
              }
            >
              恢复默认宽度
            </button>
          </label>
        </div>
        <p className="hint">字号、外观和各栏宽度都会记住，下次打开时保持原样。</p>
      </section>

      <section className="page-section">
        <h2>快捷键</h2>
        <table className="diff-table shortcut-table">
          <tbody>
            {SHORTCUTS.map(([keys, action]) => (
              <tr key={keys}>
                <td className="keys">{keys}</td>
                <td>{action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <p className="hint version-line">版本 {version}</p>
    </div>
  );
}
