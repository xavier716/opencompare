/**
 * Paths from a drop are resolved in the preload, where Electron knows where a
 * File came from. This keeps the DOM part testable without a desktop bridge.
 */
export function droppedPaths(files: readonly File[], bridge?: Window['opencompare']): string[] {
  const paths: string[] = [];
  for (const file of files) {
    let path: string | null = null;
    try {
      path = bridge?.pathForFile(file) ?? null;
    } catch {
      path = null;
    }
    if (path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/** True while a drag is carrying files rather than selected text. */
export function carriesFiles(transfer: DataTransfer | null): boolean {
  return transfer !== null && [...transfer.types].includes('Files');
}
