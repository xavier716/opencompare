import { z } from 'zod';
import { parseError, type AppError } from '../domain/errors.js';
import { err, ok, type Result } from '../domain/result.js';
import type { Session } from '../domain/types.js';
import type { FileSystemPort } from '../ports/fileSystem.js';
import { decodeText } from './text/encoding.js';

const rulesSchema = z.object({
  ignoreCase: z.boolean(),
  whitespace: z.enum(['none', 'trim', 'collapse', 'all']),
  ignoreBlankLines: z.boolean(),
  ignoreLines: z.array(z.string()),
  ignoreComments: z.array(z.string()),
  ignoredRanges: z.array(z.object({ start: z.number().int(), end: z.number().int() })),
});

const filtersSchema = z.object({
  include: z.array(z.string()),
  exclude: z.array(z.string()),
  caseSensitive: z.boolean(),
  maxDepth: z.number().int(),
  followSymlinks: z.boolean(),
});

export const sessionSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  left: z.string().min(1),
  right: z.string().min(1),
  base: z.string().optional(),
  kind: z.enum(['files', 'folders', 'merge']),
  rules: rulesSchema,
  filters: filtersSchema,
  createdAt: z.string().min(1),
});

/** Validate untrusted session JSON at the boundary. */
export function parseSession(text: string): Result<Session, AppError> {
  try {
    const parsed = sessionSchema.safeParse(JSON.parse(text));
    if (!parsed.success) {
      return err(parseError(parsed.error.issues.map((issue) => issue.message).join('; ')));
    }
    return ok(parsed.data as Session);
  } catch (cause) {
    return err(parseError(cause instanceof Error ? cause.message : String(cause)));
  }
}

export async function saveSession(
  fileSystem: FileSystemPort,
  path: string,
  session: Session,
): Promise<Result<void, AppError>> {
  const validated = sessionSchema.safeParse(session);
  if (!validated.success) {
    return err(parseError(validated.error.issues.map((issue) => issue.message).join('; ')));
  }
  return fileSystem.writeFile(path, new TextEncoder().encode(JSON.stringify(session, null, 2)));
}

export async function loadSession(
  fileSystem: FileSystemPort,
  path: string,
): Promise<Result<Session, AppError>> {
  const content = await fileSystem.readFile(path);
  if (!content.ok) return content;
  return parseSession(decodeText(content.value));
}

export async function listSessions(
  fileSystem: FileSystemPort,
  directory: string,
): Promise<Result<readonly Session[], AppError>> {
  const listed = await fileSystem.readDir(directory);
  if (!listed.ok) return listed;
  const sessions: Session[] = [];
  for (const entry of listed.value) {
    if (!entry.name.endsWith('.json')) continue;
    const loaded = await loadSession(fileSystem, entry.path);
    if (loaded.ok) sessions.push(loaded.value);
  }
  return ok(sessions.sort((a, b) => a.name.localeCompare(b.name)));
}
