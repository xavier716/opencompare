/*
 * Screenshot harness. Renders the app in the bundled Electron runtime and
 * saves one picture per state of the interface, so a change can be checked
 * by eye in both themes and in the folded layouts.
 *
 *   OC_BASE_URL=http://127.0.0.1:4173 OC_SHOT_DIR=<folder> \
 *     node node_modules/electron/cli.js scripts/ui-shots.cjs
 *
 * Settings travel by environment variable: Electron exits at once when given
 * a URL on its command line. Interface preferences are written to local
 * storage the way the app itself stores them, then the page is loaded.
 */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const nodePath = require('node:path');

const baseUrl = process.env.OC_BASE_URL ?? 'http://127.0.0.1:4173';
const out = process.env.OC_SHOT_DIR ?? nodePath.resolve(__dirname, '../.shots');
const DEMO = nodePath.resolve(__dirname, '../demo');
fs.mkdirSync(out, { recursive: true });

// Keep the harness out of the real app's profile: interface preferences are
// stored per profile and would otherwise leak between runs and into the app.
app.setPath('userData', nodePath.join(require('node:os').tmpdir(), 'opencompare-harness'));
app.commandLine.appendSwitch('disable-lcd-text');
app.disableHardwareAcceleration();

/** Helpers evaluated inside the page, before each step. */
const IN_PAGE = `
const waitFor = async (predicate, timeout = 30000) => {
  const started = performance.now();
  while (performance.now() - started < timeout) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('timeout: ' + predicate.toString().slice(0, 80));
};
const byText = (selector, text) => [...document.querySelectorAll(selector)].find((node) => node.textContent.trim().startsWith(text));
const idle = () => waitFor(() => !document.querySelector('.busy'));
`;

const demo = (name) => encodeURIComponent(nodePath.join(DEMO, name));
const link = (tab, left, right) => `${baseUrl}/?tab=${tab}&left=${demo(left)}&right=${demo(right)}`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1500,
    height: 900,
    show: false,
    webPreferences: { offscreen: true },
  });
  /** Run a step in the page and report what it returns. */
  const run = (code) => {
    if (typeof code !== 'string') throw new Error(`step is not a string: ${typeof code}`);
    return win.webContents.executeJavaScript(`(async () => { ${IN_PAGE} ${code} })()`);
  };

  /** Load with the given interface preferences, or the defaults. */
  const open = async (url, settings) => {
    await win.loadURL(`${baseUrl}/`);
    // The app saves its defaults shortly after it starts; writing before that
    // would be undone. Wait for its save, then replace it.
    await run(`await waitFor(() => localStorage.getItem('opencompare-ui-v1') !== null);`);
    await win.webContents.executeJavaScript(
      settings
        ? `localStorage.setItem('opencompare-ui-v1', ${JSON.stringify(JSON.stringify(settings))})`
        : `localStorage.removeItem('opencompare-ui-v1')`,
    );
    await win.loadURL(url);
  };

  /** Let the resized window settle, then record where the frame ended up. */
  const shot = async (name) => {
    await run(
      `await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));`,
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    const geometry = await run(`{
        const box = (selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r ? [r.x, r.y, r.width, r.height].map(Math.round).join(',') : 'none'; };
        return innerWidth + 'x' + innerHeight + ' topbar-actions ' + box('.topbar-actions') + ' theme ' + document.documentElement.dataset.theme + ' font ' + getComputedStyle(document.documentElement).getPropertyValue('--content-fs');
      }`);
    console.log(`${name}: ${geometry}`);
    fs.writeFileSync(nodePath.join(out, name), (await win.webContents.capturePage()).toPNG());
  };

  /** Wait until the comparison on screen has finished and drawn its rows. */
  const settled = (rows) =>
    run(`await idle(); await waitFor(() => document.querySelectorAll('${rows}').length > 0);`);

  const errors = [];
  win.webContents.on('console-message', (event) => {
    if (event && event.level === 'error') errors.push(event.message);
  });
  try {
    // 1. Text, light theme, defaults.
    await open(link('text', 'left.txt', 'right.txt'));
    await settled('.text-line');
    await shot('01-text-light.png');

    // 2. Text, dark theme, both side panels folded away.
    await open(link('text', 'left.txt', 'right.txt'), {
      theme: 'dark',
      navCollapsed: true,
      optionsCollapsed: true,
    });
    await settled('.text-line');
    await shot('02-text-dark-folded.png');

    // 3. Folder comparison with differences, narrow window.
    win.setContentSize(1180, 760);
    await open(link('folders', 'left', 'right'), {
      theme: 'light',
      optionsWidth: 280,
      navWidth: 140,
    });
    await settled('.tree-row');
    await shot('03-folders-narrow.png');

    // 4. A differing file opened from the folder comparison.
    console.log(
      `drill: ${await run(`const row = document.querySelector('.tree-row.row-modified');
        if (!row) return 'no differing file';
        row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        await waitFor(() => document.querySelector('.back-button'));
        await waitFor(() => document.querySelector('.result-view .pane-body'), 10000);
        return 'ok';`)}`,
    );
    await shot('04-folders-drill.png');

    // 5. Spreadsheet comparison at the default size.
    win.setContentSize(1500, 900);
    await open(link('table', 'left.xlsx', 'right.xlsx'));
    await settled('.grid-row');
    await shot('05-table.png');

    // 6. The same spreadsheet with a large content font: nothing may be cut off.
    await open(link('table', 'left.xlsx', 'right.xlsx'), { contentFont: 18, optionsWidth: 520 });
    await settled('.grid-row');
    await shot('06-table-font18-wide.png');

    // 7. The path picker, as opened from the options panel.
    await run(
      `byText('button.browse-button', '浏览').click(); await waitFor(() => document.querySelectorAll('.explorer-item').length > 0);`,
    );
    await shot('07-picker.png');

    // 8. The About screen in the dark theme.
    await open(`${baseUrl}/?tab=about`, { theme: 'dark' });
    await run(`await waitFor(() => document.querySelector('.page'));`);
    await shot('08-about-dark.png');
  } catch (cause) {
    console.log(`HARNESS ERROR ${cause.stack ?? cause.message}`);
  }
  console.log(
    errors.length ? `console errors: ${errors.slice(0, 5).join(' | ')}` : 'console errors: none',
  );
  app.quit();
});
