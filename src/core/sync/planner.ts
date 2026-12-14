import { invalidPath, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import type {
  SyncAction,
  SyncActionKind,
  SyncOptions,
  SyncPlan,
  TreeComparison,
  TreeNode,
} from '../../domain/types.js';
import { normalizeRelativePath } from '../../ports/nodeFileSystem.js';

function flatten(nodes: readonly TreeNode[]): TreeNode[] {
  const result: TreeNode[] = [];
  for (const node of nodes) {
    result.push(node);
    if (node.children) result.push(...flatten(node.children));
  }
  return result;
}

/**
 * Turn a comparison into a deterministic, side-effect-free list of actions.
 * The planner never touches the filesystem; it only reasons about results.
 */
export function planSync(
  comparison: TreeComparison,
  options: SyncOptions,
): Result<SyncPlan, AppError> {
  const actions: SyncAction[] = [];

  for (const node of flatten(comparison.entries)) {
    // A folder is a container: its status summarises its files, and it is
    // created on demand when a file inside it is copied. Never act on it.
    if (node.kind === 'dir') continue;
    const normalized = normalizeRelativePath(node.path);
    if (!normalized.ok) return normalized;
    const relative = normalized.value;
    const leftPath = `${comparison.leftRoot}/${relative}`;
    const rightPath = `${comparison.rightRoot}/${relative}`;
    const size = node.right?.size ?? node.left?.size;

    const add = (
      kind: SyncActionKind,
      source: string | null,
      destination: string,
      from: SyncAction['from'],
      to: SyncAction['to'],
      reason: string,
    ): void => {
      actions.push({
        kind,
        relativePath: relative,
        source,
        destination,
        from,
        to,
        reason,
        ...(size !== undefined && (kind === 'copy' || kind === 'update') ? { size } : {}),
      });
    };

    switch (node.status) {
      case 'equal':
        break;
      case 'leftOnly':
        if (options.direction === 'rightToLeft') {
          if (options.mirror) {
            add('delete', null, leftPath, null, 'left', 'mirror: absent on right');
          }
        } else {
          add('copy', leftPath, rightPath, 'left', 'right', 'only present on left');
        }
        break;
      case 'rightOnly':
        if (options.direction === 'leftToRight') {
          if (options.mirror) {
            add('delete', null, rightPath, null, 'right', 'mirror: absent on left');
          }
        } else {
          add('copy', rightPath, leftPath, 'right', 'left', 'only present on right');
        }
        break;
      case 'modified':
        if (options.direction === 'twoWay') {
          add('conflict', null, rightPath, null, 'right', 'modified on both sides');
        } else if (options.direction === 'leftToRight') {
          if (options.overwriteModified) {
            add('update', leftPath, rightPath, 'left', 'right', 'left is authoritative');
          } else {
            add('skip', null, rightPath, null, 'right', 'overwrite disabled');
          }
        } else if (options.overwriteModified) {
          add('update', rightPath, leftPath, 'right', 'left', 'right is authoritative');
        } else {
          add('skip', null, leftPath, null, 'left', 'overwrite disabled');
        }
        break;
      case 'typeChanged':
        add('conflict', null, rightPath, null, 'right', 'entry type differs between sides');
        break;
    }
  }

  actions.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  const summary = actions.reduce<Record<SyncActionKind, number>>(
    (acc, action) => {
      acc[action.kind] += 1;
      return acc;
    },
    { copy: 0, update: 0, delete: 0, conflict: 0, skip: 0 },
  );

  return ok({
    leftRoot: comparison.leftRoot,
    rightRoot: comparison.rightRoot,
    options,
    actions,
    summary,
  });
}

/** Reject a plan whose actions contain unsafe relative paths. */
export function validatePlan(plan: SyncPlan): Result<void, AppError> {
  for (const action of plan.actions) {
    if (
      action.source === null &&
      action.kind !== 'delete' &&
      action.kind !== 'conflict' &&
      action.kind !== 'skip'
    ) {
      return err(invalidPath(action.relativePath, 'action has no source'));
    }
    const normalized = normalizeRelativePath(action.relativePath);
    if (!normalized.ok) return normalized;
  }
  return ok(undefined);
}
