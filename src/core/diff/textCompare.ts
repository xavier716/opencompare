import type { TextProfile } from '../../domain/types.js';
import { parseError, type AppError } from '../../domain/errors.js';
import { err, ok, type Result } from '../../domain/result.js';
import type { CompiledRules, TextDiff, TextViewMode, TextViewOptions } from '../../domain/types.js';
import { flattenJson, looksLikeJson, parseJson } from '../structured/jsonStructure.js';
import { diffText, withProfiles } from './textDiff.js';

export type { TextViewOptions };

/**
 * One entry point for "show how these two texts differ", used by the local
 * API, the command line and the window. It decides between reading the inputs
 * as text and reading them as one JSON document, and returns the answer
 * together with what it knows about the inputs' form.
 */
export interface TextViewResult {
  readonly diff: TextDiff;
  readonly mode: TextViewMode;
  /** True when both inputs parse as one JSON document, so the other view is one click away. */
  readonly canStructure: boolean;
}

function structureOptionsOf(options: TextViewOptions) {
  return {
    mode: options.structureMode === 'ordered' ? ('ordered' as const) : ('semantic' as const),
    ...(options.arrayKey && options.arrayKey.length > 0 ? { arrayKey: options.arrayKey } : {}),
  };
}

export function compareTextViews(
  leftText: string,
  rightText: string,
  rules: CompiledRules,
  options: TextViewOptions = {},
): Result<TextViewResult, AppError> {
  const engine = {
    algorithm: options.algorithm ?? 'patience',
    detectMoves: options.detectMoves !== false,
  };
  const parsedLeft = looksLikeJson(leftText) ? parseJson(leftText) : null;
  const parsedRight = looksLikeJson(rightText) ? parseJson(rightText) : null;
  const canStructure =
    parsedLeft !== null && parsedLeft.ok && parsedRight !== null && parsedRight.ok;
  const view = options.view;
  const structuredWanted = view === 'structured' || (view !== 'text' && canStructure);

  if (structuredWanted && parsedLeft?.ok && parsedRight?.ok) {
    const structure = structureOptionsOf(options);
    const diff = diffText(
      flattenJson(parsedLeft.value, structure).join('\n'),
      flattenJson(parsedRight.value, structure).join('\n'),
      rules,
      engine,
    );
    return diff.ok ? ok({ diff: diff.value, mode: 'structured', canStructure }) : diff;
  }
  if (view === 'structured' && !canStructure) {
    return err(parseError('无法按结构比较：至少一侧不是合法的 JSON 文档，请改用按文本比较。'));
  }
  const diff = diffText(leftText, rightText, rules, engine);
  return diff.ok ? ok({ diff: diff.value, mode: 'text', canStructure }) : diff;
}

/** The same comparison with the profiles of the inputs attached for display. */
export function profiled(result: TextViewResult, left: TextProfile, right: TextProfile): TextDiff {
  return withProfiles(result.diff, left, right, result.mode, result.canStructure);
}
