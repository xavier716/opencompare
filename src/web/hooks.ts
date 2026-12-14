import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { type FolderColumnKey } from './folderColumns.js';
import { SETTINGS_KEY, loadSettings, type UiSettings } from './settings.js';
import { virtualWindow, type VirtualWindow } from './selection.js';

export interface PairedScroll {
  readonly leftRef: RefObject<HTMLDivElement | null>;
  readonly rightRef: RefObject<HTMLDivElement | null>;
  /** Third lane between the panes (the folder status column); used when `triple` is set. */
  readonly statusRef: RefObject<HTMLDivElement | null>;
  readonly onLeftScroll: () => void;
  readonly onRightScroll: () => void;
  readonly onStatusScroll: () => void;
}

/**
 * Keeps independently scrolling panes at the same offset, so a row is always
 * facing its counterpart, horizontally as well for wide grids. With `triple`
 * a third, narrow lane joins the vertical synchronisation — the status column
 * that belongs to the pair rather than to either side.
 *
 * No lock is needed: the mirror's own scroll event finds the source already at
 * the offset it would copy, so the echo stops by itself. The status lane has no
 * wide table, so it neither follows nor drives horizontal scrolling.
 */
export function usePairedScroll(
  options: { readonly horizontal?: boolean; readonly triple?: boolean } = {},
): PairedScroll {
  const leftRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const refs: Record<string, RefObject<HTMLDivElement | null>> = options.triple
    ? { left: leftRef, right: rightRef, status: statusRef }
    : { left: leftRef, right: rightRef };

  const align = (source: string) => (): void => {
    const from = refs[source]?.current;
    if (!from) return;
    for (const [name, ref] of Object.entries(refs)) {
      const to = ref.current;
      if (name === source || !to) continue;
      if (to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop;
      if (
        options.horizontal &&
        source !== 'status' &&
        name !== 'status' &&
        to.scrollLeft !== from.scrollLeft
      ) {
        to.scrollLeft = from.scrollLeft;
      }
    }
  };

  return {
    leftRef,
    rightRef,
    statusRef,
    onLeftScroll: align('left'),
    onRightScroll: align('right'),
    onStatusScroll: align('status'),
  };
}

export type SettingsChange = Partial<UiSettings> | ((current: UiSettings) => Partial<UiSettings>);

/** Interface preferences, persisted in local storage and repaired on load. */
export function useSettings(): [UiSettings, (change: SettingsChange) => void] {
  const [settings, setSettings] = useState<UiSettings>(() => {
    try {
      return loadSettings(localStorage.getItem(SETTINGS_KEY));
    } catch {
      return loadSettings(null);
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Storage can be disabled; the settings then last for this session only.
    }
  }, [settings]);
  const update = useCallback(
    (change: SettingsChange): void =>
      setSettings((current) => ({
        ...current,
        ...(typeof change === 'function' ? change(current) : change),
      })),
    [],
  );
  return [settings, update];
}

/**
 * Only the rows that can be on screen are rendered, so a list of any length
 * costs the same to draw. Reads the scroll position and size of `ref`.
 *
 * A disabled window covers every row and listens to nothing, which is what a
 * list with varying row heights needs: it is drawn in full, without being
 * re-rendered on each scroll event.
 */
export function useVirtualWindow(
  count: number,
  rowHeight: number,
  ref: RefObject<HTMLElement | null>,
  overscan = 8,
  enabled = true,
): VirtualWindow {
  const [position, setPosition] = useState({ top: 0, height: 0 });
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const update = (): void =>
      setPosition({ top: element.scrollTop, height: element.clientHeight });
    update();
    element.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => {
      element.removeEventListener('scroll', update);
      observer.disconnect();
    };
  }, [ref, enabled]);
  if (!enabled) return { start: 0, end: count };
  return virtualWindow(count, rowHeight, position.top, position.height, overscan);
}

/** Content width of `ref`, kept up to date while the panel is resized. */
export function useElementWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = (): void => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export interface DragResize {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly dragging: boolean;
}

/**
 * Turns pointer drags into width deltas. `direction` is 1 when dragging to the
 * right should widen the panel (a panel on the left edge) and -1 for the right.
 */
export function useDragResize(direction: 1 | -1, onResize: (delta: number) => void): DragResize {
  const [dragging, setDragging] = useState(false);
  const lastX = useRef(0);
  const resize = useRef(onResize);
  useEffect(() => {
    resize.current = onResize;
  }, [onResize]);

  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    lastX.current = event.clientX;
    setDragging(true);
  }, []);

  // While dragging, no transition may fight the pointer and no text may get selected.
  useEffect(() => {
    document.body.classList.toggle('is-resizing', dragging);
    return () => document.body.classList.remove('is-resizing');
  }, [dragging]);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent): void => {
      const delta = event.clientX - lastX.current;
      lastX.current = event.clientX;
      if (delta !== 0) resize.current(delta * direction);
    };
    const stop = (): void => setDragging(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [dragging, direction]);

  return { onPointerDown, dragging };
}

export interface ColumnResize {
  /** Begin a resize at the pointer's current x position. */
  readonly onGripDown: (key: FolderColumnKey, event: ReactPointerEvent<HTMLElement>) => void;
  readonly dragging: FolderColumnKey | null;
}

/**
 * Turns a drag on a column grip into per-column width deltas. One hook drives
 * both panes, so a wide name column stays identical on either side. Pointer
 * capture keeps the drag alive when the pointer leaves the thin grip.
 */
export function useColumnResize(
  onResize: (key: FolderColumnKey, delta: number) => void,
): ColumnResize {
  const [dragging, setDragging] = useState<FolderColumnKey | null>(null);
  const lastX = useRef(0);
  const resize = useRef(onResize);
  useEffect(() => {
    resize.current = onResize;
  }, [onResize]);

  const onGripDown = useCallback(
    (key: FolderColumnKey, event: ReactPointerEvent<HTMLElement>): void => {
      event.preventDefault();
      event.stopPropagation();
      lastX.current = event.clientX;
      setDragging(key);
    },
    [],
  );

  useEffect(() => {
    document.body.classList.toggle('is-resizing', dragging !== null);
    return () => document.body.classList.remove('is-resizing');
  }, [dragging]);

  useEffect(() => {
    if (dragging === null) return;
    const move = (event: PointerEvent): void => {
      const delta = event.clientX - lastX.current;
      lastX.current = event.clientX;
      if (delta !== 0) resize.current(dragging, delta);
    };
    const stop = (): void => setDragging(null);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
  }, [dragging]);

  return { onGripDown, dragging };
}

/**
 * A cursor that belongs to one result. When a new result arrives the cursor is
 * back at the start without an extra render, and the views never need to reset
 * it by hand.
 */
export function useScopedIndex(
  owner: unknown,
): readonly [number, (next: number | ((current: number) => number)) => void] {
  const [state, setState] = useState<{ owner: unknown; index: number }>({ owner, index: 0 });
  const index = state.owner === owner ? state.index : 0;
  const setIndex = useCallback(
    (next: number | ((current: number) => number)): void =>
      setState((current) => ({
        owner,
        index:
          typeof next === 'function' ? next(current.owner === owner ? current.index : 0) : next,
      })),
    [owner],
  );
  return [index, setIndex];
}
