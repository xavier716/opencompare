const { contextBridge, ipcRenderer, webUtils } = require('electron');

/**
 * The renderer never needs Node access. It only needs to know where a dropped
 * file lives and to ask the main process to open a pair of paths.
 */
contextBridge.exposeInMainWorld('opencompare', {
  pathForFile(file) {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      // Older Electron versions attach the path to the File itself.
      return typeof file?.path === 'string' ? file.path : null;
    }
  },
  openPaths(paths) {
    ipcRenderer.send('opencompare:open-paths', paths);
  },
});
