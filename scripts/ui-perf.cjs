/*
 * UI performance harness. Renders the app in the bundled Electron runtime
 * (the same engine the desktop build uses) and reports, per step, the time
 * from the interaction to the next painted frame.
 *
 *   OC_BASE_URL=http://127.0.0.1:4173 OC_LABEL=after \
 *     node node_modules/electron/cli.js scripts/ui-perf.cjs
 *
 * Settings travel by environment variable: Electron exits at once when given
 * a URL on its command line. Each number is the median of several runs so a
 * single slow frame does not distort the comparison.
 */
const { app, BrowserWindow } = require('electron');
const nodePath = require('node:path');

const baseUrl = process.env.OC_BASE_URL ?? 'http://127.0.0.1:4173';
const label = process.env.OC_LABEL ?? 'run';
const PROJECT = nodePath.resolve(__dirname, '..');
const BIG_DIR = 'C:\\Windows\\System32';
const TREE_LEFT = nodePath.join(PROJECT, 'node_modules');

// Keep the harness out of the real app's profile: interface preferences are
// stored per profile and would otherwise leak between runs and into the app.
app.setPath('userData', nodePath.join(require('node:os').tmpdir(), 'opencompare-harness'));
app.commandLine.appendSwitch('disable-lcd-text');
app.disableHardwareAcceleration();

/** Helpers evaluated inside the page, before each step. */
const IN_PAGE = `
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
const waitFor = async (predicate, timeout = 30000) => {
  const started = performance.now();
  while (performance.now() - started < timeout) {
    if (predicate()) return performance.now() - started;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('timeout: ' + predicate.toString().slice(0, 80));
};
const byText = (selector, text) => [...document.querySelectorAll(selector)].find((node) => node.textContent.trim().startsWith(text));
const setValue = (input, value) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
};
// \`sync\` is main-thread time blocked by the handler (React commits inside
// it for discrete events); \`frame\` adds the wait for the following paint.
const timed = async (action) => {
  await nextFrame();
  const started = performance.now();
  await action();
  const sync = performance.now() - started;
  await nextFrame();
  return { sync, frame: performance.now() - started };
};
`;

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    width: 1500,
    height: 900,
    show: false,
    webPreferences: { offscreen: true },
  });
  const run = (code) => win.webContents.executeJavaScript(`(async () => { ${IN_PAGE} ${code} })()`);

  /** Run one scenario several times and report the median. */
  const measure = async (name, runs, prepare, action) => {
    const samples = [];
    try {
      for (let index = 0; index < runs; index++) {
        samples.push(await run(`await (async () => { ${prepare} })(); return await timed(async () => { ${action} });`));
      }
    } catch (cause) {
      console.log(`${label}\t${name}\tHARNESS ERROR\t${cause.message.slice(0, 120)}`);
      return;
    }
    const pick = (key) => median(samples.map((sample) => sample[key]));
    console.log(`${label}\t${name}\tmedian sync ${Math.round(pick('sync'))} ms / frame ${Math.round(pick('frame'))} ms`);
  };

  const errors = [];
  win.webContents.on('console-message', (event) => {
    if (event && event.level === 'error') errors.push(event.message);
  });
  try {
    // Every run starts from the default interface, whatever an earlier run left behind.
    await win.loadURL(`${baseUrl}/`);
    await win.webContents.executeJavaScript(`localStorage.clear()`);

    // --- Scenario 1: the path picker on a directory with thousands of entries.
    // A link with both paths starts a comparison; a folder cannot be compared
    // as text, so the screen just reports that, and the picker opens on the folder.
    const t0 = Date.now();
    await win.loadURL(`${baseUrl}/?tab=text&left=${encodeURIComponent(BIG_DIR)}&right=${encodeURIComponent(BIG_DIR)}`);
    await run(`await waitFor(() => document.querySelector('.notice'));`);
    const opened = await run(`const t = performance.now();
      byText('button.browse-button', '浏览').click();
      await waitFor(() => document.querySelector('.dialog') && document.querySelectorAll('.explorer-item').length > 0);
      return Math.round(performance.now() - t);`);
    console.log(`${label}\tpicker opens on a folder with 4731 entries\t${opened} ms (page load ${Date.now() - t0 - opened} ms)`);

    // Entering a folder is what feels slow when browsing; time the whole round trip.
    const enter = await run(`const address = () => document.querySelector('.address-bar')?.textContent;
      const before = address();
      const t = performance.now();
      const tile = [...document.querySelectorAll('.explorer-item')].find((node) => node.title === 'drivers') || [...document.querySelectorAll('.explorer-item')].find((node) => node.querySelector('.folder'));
      tile.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await waitFor(() => address() !== before && !document.querySelector('.dialog-commandbar').textContent.includes('正在读取'));
      return Math.round(performance.now() - t);`);
    console.log(`${label}\tenter a folder in the picker\t${enter} ms`);
    const back = await run(`const address = () => document.querySelector('.address-bar')?.textContent;
      const before = address();
      const t = performance.now();
      document.querySelector('.dialog-navbar button.nav-arrow').click();
      await waitFor(() => address() !== before && !document.querySelector('.dialog-commandbar').textContent.includes('正在读取'));
      return Math.round(performance.now() - t);`);
    console.log(`${label}\tgo back to the previous folder\t${back} ms`);

    const big = await run(`const t = performance.now();
      const select = document.querySelector('.dialog-footer select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, 'all');
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await waitFor(() => document.querySelector('.dialog-commandbar').textContent.includes('4731'), 60000);
      return Math.round(performance.now() - t);`);
    console.log(`${label}\tshow all file types\t${big} ms`);
    const count = await win.webContents.executeJavaScript(`document.querySelectorAll('.explorer-item').length`);
    console.log(`${label}\ttiles rendered in DOM (of 4731 shown)\t${count}`);

    // Re-rendering the list is what happens on click and on each search keystroke.
    await measure('click an item (select)', 5, '', `document.querySelectorAll('.explorer-item')[10].click()`);
    await measure('scroll the tile grid', 5, '', `document.querySelector('.explorer-grid').scrollTop += 2000`);
    await measure('type in the search box', 5, `setValue(document.querySelector('.dialog-search'), '')`, `setValue(document.querySelector('.dialog-search'), 'a')`);
    await measure('type in the file-name box', 5, `setValue(document.querySelector('.dialog-fields input'), '')`, `setValue(document.querySelector('.dialog-fields input'), 'x')`);
    await win.webContents.executeJavaScript(`document.querySelector('.dialog-title button.icon-button').click()`);

    // --- Scenario 2: a large folder comparison, then the interactions around it.
    const t1 = Date.now();
    await win.loadURL(`${baseUrl}/?tab=folders&left=${encodeURIComponent(TREE_LEFT)}&right=${encodeURIComponent(TREE_LEFT)}`);
    await run(`await waitFor(() => document.querySelector('.verdict'), 180000); await waitFor(() => !document.querySelector('.busy'), 180000);`);
    console.log(`${label}\tfolder comparison until the verdict (incl. server)\t${Date.now() - t1} ms`);
    const all = await run(`const t = performance.now(); byText('.segmented button', '全部').click(); await waitFor(() => document.querySelectorAll('.tree-row').length > 10); await nextFrame(); return Math.round(performance.now() - t);`);
    const total = await win.webContents.executeJavaScript(`document.querySelector('.verdict').textContent`);
    console.log(`${label}\tswitch a large folder result to "all"\t${all} ms\t(${total.trim()})`);
    await measure('scroll the folder list', 5, '', `document.querySelector('.pane-body').scrollTop += 3000`);
    await measure('type in the left path field (folder list shown)', 5, '', `{ const input = document.querySelector('input[aria-label="左侧文件夹"]'); setValue(input, input.value); }`);
    await measure('fold the options panel away and back', 3, '', `document.querySelector('.options-header button.icon-button').click(); await nextFrame(); document.querySelector('.options.collapsed button.expand').click();`);

    // --- Scenario 3: a long text comparison, then re-render.
    const t2 = Date.now();
    await win.loadURL(`${baseUrl}/?tab=text&left=${encodeURIComponent(nodePath.join(PROJECT, 'package-lock.json'))}&right=${encodeURIComponent(nodePath.join(PROJECT, 'package-lock.json'))}`);
    await run(`await waitFor(() => document.querySelector('.verdict'), 120000);`);
    console.log(`${label}\ttext comparison until the verdict (incl. server)\t${Date.now() - t2} ms`);
    await run(`byText('.segmented button', '全部').click(); await waitFor(() => document.querySelectorAll('.text-line').length > 20);`);
    const lines = await win.webContents.executeJavaScript(`document.querySelector('.pane-meta').textContent`);
    console.log(`${label}\ttext result shown\t${lines.trim()}`);
    await measure('scroll the text by 5000 lines', 5, '', `document.querySelector('.pane-body').scrollTop += 5000 * 18`);
    await measure('type in the left path field (text shown)', 5, '', `{ const input = document.querySelector('input[aria-label="左侧文件"]'); setValue(input, input.value); }`);
    await measure('zoom the content font one step', 5, '', `byText('.zoom-control button', 'A+').click(); byText('.zoom-control button', 'A−').click()`);
  } catch (cause) {
    console.log(`${label}\tHARNESS ERROR\t${cause.message.slice(0, 160)}`);
  }
  console.log(errors.length ? `${label}\tconsole errors\t${errors.slice(0, 3).join(' | ').slice(0, 200)}` : `${label}\tconsole errors\tnone`);
  app.quit();
});
