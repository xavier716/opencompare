import { useCallback, useRef, useState } from 'react';

/**
 * Runs one piece of work for the screen and reports how it went.
 *
 * Only the newest request may report: when a slower comparison is overtaken
 * by a newer one, its result is dropped instead of replacing what the user is
 * looking at now. The same rule keeps its error from flashing up afterwards.
 */

export interface Task {
  readonly busy: boolean;
  readonly error: string;
  readonly run: <T>(work: () => Promise<T>, onDone: (value: T) => void) => Promise<void>;
  /** Report a problem found before any request was made. */
  readonly fail: (message: string) => void;
  readonly dismiss: () => void;
}

export function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function useTask(): Task {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const sequence = useRef(0);

  const run = useCallback(
    async <T>(work: () => Promise<T>, onDone: (value: T) => void): Promise<void> => {
      const id = ++sequence.current;
      setBusy(true);
      setError('');
      try {
        const value = await work();
        if (id !== sequence.current) return;
        onDone(value);
      } catch (cause) {
        if (id === sequence.current) setError(describe(cause));
      } finally {
        if (id === sequence.current) setBusy(false);
      }
    },
    [],
  );

  const fail = useCallback((message: string): void => {
    sequence.current++;
    setBusy(false);
    setError(message);
  }, []);

  const dismiss = useCallback((): void => setError(''), []);

  return { busy, error, run, fail, dismiss };
}

/** Offer a text as a file to save. */
export function downloadFile(name: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
