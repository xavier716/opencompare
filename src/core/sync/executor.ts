import { createHash } from 'node:crypto';
import * as nodePath from 'node:path';
import { conflictError, type AppError } from '../../domain/errors.js';
import { ok, type Result } from '../../domain/result.js';
import type { SyncOutcome, SyncPlan } from '../../domain/types.js';
import type { FileSystemPort } from '../../ports/fileSystem.js';
import { resolveWithinRoot } from '../../ports/nodeFileSystem.js';
import { validatePlan } from './planner.js';

export interface ExecuteOptions {
  readonly dryRun: boolean;
}

async function digest(fileSystem: FileSystemPort, path: string): Promise<Result<string, AppError>> {
  const bytes = await fileSystem.readFile(path);
  if (!bytes.ok) return bytes;
  return ok(createHash('sha256').update(bytes.value).digest('hex'));
}

function outcome(
  action: SyncPlan['actions'][number],
  success: boolean,
  message: string,
): SyncOutcome {
  return { action, ok: success, message };
}

/**
 * Apply a sync plan. Dry-run is the default at the CLI boundary; here it is
 * explicit so callers cannot accidentally mutate files by omitting an option.
 */
export async function executePlan(
  fileSystem: FileSystemPort,
  plan: SyncPlan,
  options: ExecuteOptions,
): Promise<Result<readonly SyncOutcome[], AppError>> {
  const validation = validatePlan(plan);
  if (!validation.ok) return validation;
  const outcomes: SyncOutcome[] = [];

  for (const action of plan.actions) {
    if (action.kind === 'conflict') {
      outcomes.push(outcome(action, false, 'manual resolution required'));
      continue;
    }
    if (options.dryRun) {
      outcomes.push(outcome(action, true, 'planned (dry run)'));
      continue;
    }

    const root = action.to === 'left' ? plan.leftRoot : plan.rightRoot;
    const destination = resolveWithinRoot(root, action.relativePath);
    if (!destination.ok) {
      outcomes.push(outcome(action, false, destination.error.message));
      continue;
    }

    if (action.kind === 'delete') {
      const exists = await fileSystem.exists(destination.value);
      if (!exists.ok) {
        outcomes.push(outcome(action, false, exists.error.message));
        continue;
      }
      if (exists.value) {
        const info = await fileSystem.stat(destination.value);
        if (!info.ok || info.value.isSymbolicLink) {
          outcomes.push(outcome(action, false, 'refusing to delete a symbolic link'));
          continue;
        }
        const removed = await fileSystem.remove(destination.value);
        if (!removed.ok) {
          outcomes.push(outcome(action, false, removed.error.message));
          continue;
        }
      }
      outcomes.push(outcome(action, true, exists.value ? 'deleted' : 'already absent'));
      continue;
    }

    if (action.kind === 'skip') {
      outcomes.push(outcome(action, true, 'skipped'));
      continue;
    }

    if (!action.source) {
      outcomes.push(outcome(action, false, 'missing source'));
      continue;
    }
    const sourceRoot = action.from === 'left' ? plan.leftRoot : plan.rightRoot;
    const source = resolveWithinRoot(sourceRoot, action.relativePath);
    if (!source.ok) {
      outcomes.push(outcome(action, false, source.error.message));
      continue;
    }

    const sourceInfo = await fileSystem.stat(source.value);
    if (!sourceInfo.ok) {
      outcomes.push(outcome(action, false, sourceInfo.error.message));
      continue;
    }
    if (sourceInfo.value.isSymbolicLink) {
      outcomes.push(outcome(action, false, 'refusing to copy from a symbolic link'));
      continue;
    }

    const destinationExists = await fileSystem.exists(destination.value);
    if (destinationExists.ok && destinationExists.value) {
      const info = await fileSystem.stat(destination.value);
      if (!info.ok || info.value.isSymbolicLink) {
        outcomes.push(outcome(action, false, 'refusing to write through a symbolic link'));
        continue;
      }
    }

    const parent = nodePath.dirname(destination.value);
    const madeDirectory = await fileSystem.mkdir(parent);
    if (!madeDirectory.ok) {
      outcomes.push(outcome(action, false, madeDirectory.error.message));
      continue;
    }
    const copied = await fileSystem.copyFile(source.value, destination.value);
    if (!copied.ok) {
      outcomes.push(outcome(action, false, copied.error.message));
      continue;
    }

    const sourceDigest = await digest(fileSystem, source.value);
    const destinationDigest = await digest(fileSystem, destination.value);
    if (!sourceDigest.ok || !destinationDigest.ok) {
      outcomes.push(
        outcome(action, false, 'copy completed but verification could not read both files'),
      );
      continue;
    }
    if (sourceDigest.value !== destinationDigest.value) {
      outcomes.push(
        outcome(
          action,
          false,
          conflictError(action.relativePath, 'copy verification failed').message,
        ),
      );
      continue;
    }
    outcomes.push(outcome(action, true, 'copied and verified'));
  }

  return ok(outcomes);
}
