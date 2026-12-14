/**
 * The last component of a path is what tells two folders apart, so it must
 * survive when the breadcrumb has to be shortened. The view renders the prefix
 * and the leaf separately: CSS ellipsizes only the prefix, while the leaf is
 * given all the room it needs. Everything here is pure so the split can be
 * tested without a DOM.
 */

export interface PathLabel {
  /** Everything up to and including the separator before the leaf. */
  readonly prefix: string;
  /** The final path component, without trailing separators. */
  readonly leaf: string;
}

/** Both Windows and POSIX separators, plus UNC paths and bare drive roots. */
export function splitPathLeaf(path: string): PathLabel {
  if (path === '') return { prefix: '', leaf: '' };
  // A root such as `C:\` or `/` is the leaf itself; stripping its separator
  // would turn a path into a bare drive letter.
  if (/^(?:[A-Za-z]:)?[\\/]+$/.test(path)) return { prefix: '', leaf: path };
  const trimmed = path.replace(/[\\/]+$/, '');
  if (trimmed === '') return { prefix: '', leaf: path };
  let separator = -1;
  for (let index = trimmed.length - 1; index >= 0; index -= 1) {
    const character = trimmed[index];
    if (character === '/' || character === '\\') {
      separator = index;
      break;
    }
  }
  if (separator < 0) return { prefix: '', leaf: trimmed };
  return { prefix: path.slice(0, separator + 1), leaf: trimmed.slice(separator + 1) };
}
