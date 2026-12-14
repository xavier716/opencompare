const fs = require('node:fs');
const nodePath = require('node:path');

/**
 * The pieces of desktop startup that are worth testing without Electron:
 * turning command-line arguments into paths, choosing the right screen, and
 * keeping a restored window on a screen that still exists.
 */

/** Extensions that have no useful line-by-line text view. */
const BINARY_EXTENSIONS = new Set([
  'bin', 'exe', 'dll', 'so', 'dylib', 'o', 'a', 'class', 'jar', 'wasm',
  'png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'ico', 'tif', 'tiff',
  'pdf', 'zip', 'gz', 'bz2', '7z', 'rar', 'db', 'sqlite', 'sqlite3',
  'mp3', 'mp4', 'avi', 'mov', 'woff', 'woff2', 'ttf',
]);

function extensionOf(path) {
  const base = nodePath.basename(path);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
}

/**
 * Paths a launcher handed us. Flags, the Electron entry point and the current
 * directory are not paths to compare; arguments that do not exist are not
 * either. Both paths are made absolute before they reach the address bar.
 */
function pathsFromArgv(argv, ignore = []) {
  const ignored = new Set(ignore.filter((item) => typeof item === 'string' && item.length > 0));
  const found = [];
  for (const argument of argv.slice(1)) {
    if (typeof argument !== 'string' || argument.startsWith('-')) continue;
    if (argument === '.' || argument === '..' || ignored.has(argument)) continue;
    const full = nodePath.resolve(argument);
    if (ignored.has(full) || !fs.existsSync(full) || found.includes(full)) continue;
    found.push(full);
  }
  return found;
}

function kindOf(path, stat) {
  try {
    return stat(path).isDirectory() ? 'dir' : 'file';
  } catch {
    // A path somebody typed that has gone away still opens as a text target;
    // the comparison view will show the read error in place.
    return 'file';
  }
}

/** The query a deep link needs to open the given paths, or null if there are none. */
function comparisonQuery(paths, stat = fs.statSync) {
  if (!paths || paths.length === 0) return null;
  const [left, right] = paths;
  let tab = 'text';
  if (right && kindOf(left, stat) === 'dir' && kindOf(right, stat) === 'dir') {
    tab = 'folders';
  } else if (
    right &&
    BINARY_EXTENSIONS.has(extensionOf(left)) &&
    BINARY_EXTENSIONS.has(extensionOf(right))
  ) {
    tab = 'binary';
  }
  const query = new URLSearchParams({ tab, left });
  if (right) query.set('right', right);
  return query.toString();
}

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

/** A saved size that no longer fits any screen is discarded or moved back. */
function clampBounds(bounds, workArea) {
  if (
    !bounds ||
    !Number.isFinite(bounds.x) ||
    !Number.isFinite(bounds.y) ||
    !Number.isFinite(bounds.width) ||
    !Number.isFinite(bounds.height) ||
    bounds.width < 400 ||
    bounds.height < 300
  ) {
    return null;
  }
  const width = clamp(bounds.width, 640, workArea.width);
  const height = clamp(bounds.height, 480, workArea.height);
  return {
    x: clamp(bounds.x, workArea.x, workArea.x + workArea.width - width),
    y: clamp(bounds.y, workArea.y, workArea.y + workArea.height - height),
    width,
    height,
  };
}

module.exports = { BINARY_EXTENSIONS, clampBounds, comparisonQuery, extensionOf, pathsFromArgv };
