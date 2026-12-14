import { useEffect, useState, type ReactNode } from 'react';
import { useDragResize, type SettingsChange } from './hooks.js';
import { NAV_GROUPS, type NavItem } from './nav.js';
import { FONT, NAV, OPTIONS, resizePanel, type UiSettings } from './settings.js';

/**
 * The frame around every screen: navigation on the left, the title strip on
 * top, and the settings panel on the right. Both side panels can be dragged to
 * any width and folded away, so the result can have the whole window.
 */

export type SettingsUpdater = (change: SettingsChange) => void;

/* ------------------------------------------------------------------- nav -- */

export function NavSidebar({
  tab,
  onSelect,
  settings,
  update,
}: {
  tab: NavItem['id'];
  onSelect: (tab: NavItem['id']) => void;
  settings: UiSettings;
  update: SettingsUpdater;
}): ReactNode {
  const collapsed = settings.navCollapsed;
  const drag = useDragResize(1, (change) =>
    update((current) => ({ navWidth: resizePanel(current.navWidth, change, NAV.min, NAV.max) })),
  );
  // The widths themselves are CSS variables on the frame, so one rule lays out all three columns.
  return (
    <aside className={`nav${collapsed ? ' collapsed' : ''}`}>
      <div className="brand" title={collapsed ? 'OpenCompare' : undefined}>
        <span className="brand-mark" aria-hidden="true">
          ◫
        </span>
        {!collapsed && (
          <div className="brand-text">
            <strong>OpenCompare</strong>
            <small>只读对比</small>
          </div>
        )}
      </div>
      <nav className="nav-groups" aria-label="功能">
        {NAV_GROUPS.map((group) => (
          <div className="nav-group" key={group.title}>
            {!collapsed && <div className="nav-group-title">{group.title}</div>}
            {group.items.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`nav-item${item.id === tab ? ' active' : ''}`}
                title={collapsed ? item.label : item.description}
                aria-label={item.label}
                aria-current={item.id === tab ? 'page' : undefined}
                onClick={() => onSelect(item.id)}
              >
                <span className="nav-icon" aria-hidden="true">
                  {item.icon}
                </span>
                {!collapsed && <span className="nav-label">{item.label}</span>}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="nav-footer">
        <button
          type="button"
          className="nav-item"
          title={collapsed ? '展开导航' : '收起导航，给对比结果腾出空间'}
          aria-label={collapsed ? '展开导航' : '收起导航'}
          aria-expanded={!collapsed}
          onClick={() => update({ navCollapsed: !collapsed })}
        >
          <span className="nav-icon" aria-hidden="true">
            {collapsed ? '»' : '«'}
          </span>
          {!collapsed && <span className="nav-label">收起导航</span>}
        </button>
      </div>
      {!collapsed && (
        <div
          className="resize-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整导航宽度"
          onPointerDown={drag.onPointerDown}
        />
      )}
    </aside>
  );
}

/* ----------------------------------------------------------------- topbar -- */

export function TopBar({
  title,
  description,
  onBack,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  /** Shown as a "back" button when the screen was opened from another one. */
  onBack?: (() => void) | undefined;
  children?: ReactNode;
}): ReactNode {
  return (
    <header className="topbar">
      {onBack && (
        <button type="button" className="ghost back-button" onClick={onBack}>
          <span aria-hidden="true">‹</span> 返回文件夹对比
        </button>
      )}
      <div className="topbar-heading">
        <h1>{title}</h1>
        {description && <p>{description}</p>}
      </div>
      <div className="topbar-actions">{children}</div>
    </header>
  );
}

/** The content font size, in view and one click away; the number itself resets it. */
export function ZoomControl({
  font,
  onZoom,
  onReset,
}: {
  font: number;
  onZoom: (direction: 1 | -1) => void;
  onReset: () => void;
}): ReactNode {
  return (
    <div className="zoom-control" role="group" aria-label="内容字号">
      <button
        type="button"
        onClick={() => onZoom(-1)}
        disabled={font <= FONT.min}
        aria-label="减小字号"
        title="减小字号（Ctrl 和 -）"
      >
        A−
      </button>
      <button
        type="button"
        className="zoom-value"
        onClick={onReset}
        title="恢复默认字号（Ctrl 和 0）"
      >
        {font}px
      </button>
      <button
        type="button"
        onClick={() => onZoom(1)}
        disabled={font >= FONT.max}
        aria-label="增大字号"
        title="增大字号（Ctrl 和 +，或按住 Ctrl 滚动滚轮）"
      >
        A+
      </button>
    </div>
  );
}

export function ThemeToggle({
  theme,
  onToggle,
}: {
  theme: UiSettings['theme'];
  onToggle: () => void;
}): ReactNode {
  return (
    <button type="button" className="ghost" onClick={onToggle} title="切换浅色 / 深色外观">
      {theme === 'light' ? '☾ 深色' : '☀ 浅色'}
    </button>
  );
}

/* --------------------------------------------------------------- notices -- */

export function BusyBar({ label }: { label: string }): ReactNode {
  const [seconds, setSeconds] = useState(0);
  // A long folder comparison is far less worrying when the time spent is visible.
  useEffect(() => {
    const started = Date.now();
    const timer = window.setInterval(
      () => setSeconds(Math.floor((Date.now() - started) / 1000)),
      250,
    );
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="busy" role="status">
      <span className="busy-track" aria-hidden="true" />
      <span>
        {label}
        {seconds >= 2 && ` · 已用时 ${seconds} 秒`}
      </span>
    </div>
  );
}

export function Notice({
  message,
  onDismiss,
  tone = 'error',
}: {
  message: string;
  onDismiss: () => void;
  /** `ok` for good news such as a finished copy; `error` for a problem. */
  tone?: 'error' | 'ok';
}): ReactNode {
  return (
    <div className={`notice ${tone}`} role={tone === 'ok' ? 'status' : 'alert'}>
      <span className="notice-text">
        {tone === 'ok' ? '✓ ' : ''}
        {message}
      </span>
      <button type="button" className="icon-button" aria-label="关闭提示" onClick={onDismiss}>
        ×
      </button>
    </div>
  );
}

/* --------------------------------------------------------------- options -- */

export function OptionsPanel({
  title,
  update,
  children,
  actions,
}: {
  title: string;
  update: SettingsUpdater;
  children: ReactNode;
  /** The buttons that start and export the comparison; pinned below the fields. */
  actions?: ReactNode;
}): ReactNode {
  const drag = useDragResize(-1, (change) =>
    update((current) => ({
      optionsWidth: resizePanel(current.optionsWidth, change, OPTIONS.min, OPTIONS.max),
    })),
  );
  return (
    <aside className="options">
      <div
        className="resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整设置栏宽度"
        onPointerDown={drag.onPointerDown}
      />
      <header className="options-header">
        <h2>{title}</h2>
        <button
          type="button"
          className="ghost compact options-collapse"
          title="收起设置栏，把整列宽度让给对比内容（顶栏「设置」可再次展开）"
          aria-label="收起设置栏"
          aria-expanded="true"
          onClick={() => update({ optionsCollapsed: true })}
        >
          收起 »
        </button>
      </header>
      <div className="options-body">{children}</div>
      {actions && <footer className="options-actions">{actions}</footer>}
    </aside>
  );
}
