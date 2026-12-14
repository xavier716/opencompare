const { app, BrowserWindow, Menu, ipcMain, screen, shell } = require('electron');
const fs = require('node:fs');
const nodePath = require('node:path');
const { clampBounds, comparisonQuery, pathsFromArgv } = require('./launch.cjs');

const iconPath = nodePath.join(__dirname, '..', '..', 'build', 'icon.ico');
const preloadPath = nodePath.join(__dirname, 'preload.cjs');

let server;
let window;
let port = 0;
let pendingPaths = [];

/* ------------------------------------------------------------ window state -- */

function stateFile() {
  return nodePath.join(app.getPath('userData'), 'window-state.json');
}

function savedState() {
  try {
    const value = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function initialGeometry() {
  const state = savedState();
  const area = screen.getPrimaryDisplay().workArea;
  const fallback = {
    x: area.x + Math.max(0, Math.round((area.width - 1440) / 2)),
    y: area.y + Math.max(0, Math.round((area.height - 920) / 2)),
    width: Math.min(1440, area.width),
    height: Math.min(920, area.height),
  };
  return {
    bounds: clampBounds(state, area) ?? fallback,
    maximized: state?.maximized === true,
  };
}

function saveState() {
  if (!window || window.isDestroyed()) return;
  const state = { ...window.getBounds(), maximized: window.isMaximized() };
  try {
    fs.mkdirSync(nodePath.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify(state), 'utf8');
  } catch (cause) {
    // Losing the remembered size is not a reason to interrupt a comparison.
    console.warn('OpenCompare 无法保存窗口状态', cause);
  }
}

/* ------------------------------------------------------------- navigation -- */

/** Paths given on the command line, by a second instance or by a drop. */
function openPaths(paths) {
  const query = comparisonQuery(paths);
  if (!query) return;
  if (!window || window.isDestroyed()) {
    pendingPaths = paths;
    return;
  }
  if (window.isMinimized()) window.restore();
  void window.loadURL(`http://127.0.0.1:${port}/?${query}`);
}

function launcherPaths(argv) {
  return pathsFromArgv(argv, [process.execPath, app.getAppPath(), __dirname]);
}

/* ------------------------------------------------------------------- boot -- */

async function boot() {
  const root = process.env.OPENCOMPARE_ROOT || process.cwd();
  const { startServer } = await import('../../dist/server/app.js');
  server = await startServer({
    port: Number(process.env.OPENCOMPARE_PORT) || 0,
    root,
    allowAnyPath: true,
  });
  const address = server.address();
  port = typeof address === 'object' && address !== null ? address.port : 4173;

  const geometry = initialGeometry();
  window = new BrowserWindow({
    ...geometry.bounds,
    minWidth: 1024,
    minHeight: 640,
    title: 'OpenCompare',
    icon: iconPath,
    backgroundColor: '#f4f7fb',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: preloadPath,
    },
  });
  Menu.setApplicationMenu(null);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(`http://127.0.0.1:${port}/`)) return { action: 'allow' };
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  window.on('close', saveState);
  window.on('maximize', saveState);
  window.on('unmaximize', saveState);
  window.on('closed', () => {
    window = undefined;
  });

  if (geometry.maximized) window.maximize();

  ipcMain.on('opencompare:open-paths', (_event, paths) => {
    if (Array.isArray(paths)) openPaths(paths.filter((item) => typeof item === 'string'));
  });

  const first = pendingPaths.length ? pendingPaths : launcherPaths(process.argv);
  pendingPaths = [];
  const query = comparisonQuery(first);
  await window.loadURL(`http://127.0.0.1:${port}/${query ? `?${query}` : ''}`);
}

/* ------------------------------------------------------------ app lifetime - */

// The first instance owns the server and the window. Later launches only hand
// their paths over, so two windows never fight over a port or a comparison.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const paths = launcherPaths(argv);
    if (paths.length > 0) openPaths(paths);
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });

  // macOS asks through this event instead of passing paths in argv.
  app.on('open-file', (event, path) => {
    event.preventDefault();
    openPaths([path]);
  });

  app.whenReady().then(boot).catch((cause) => {
    console.error('OpenCompare 启动失败', cause);
    app.quit();
  });

  app.on('window-all-closed', () => {
    server?.close();
    app.quit();
  });
}

process.on('uncaughtException', (cause) => {
  console.error('OpenCompare 未捕获异常', cause);
});
