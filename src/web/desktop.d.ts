/** The small bridge the Electron preload exposes; absent in a plain browser. */
interface DesktopBridge {
  /** Absolute path of a dropped file, or null for a file that has no path. */
  pathForFile(file: File): string | null;
  /** Open one path on the left or two paths as a comparison. */
  openPaths(paths: readonly string[]): void;
}

declare global {
  interface Window {
    opencompare?: DesktopBridge;
  }
}

export {};
