import { isTab, navItemOf, type NavItem } from './nav.js';

/**
 * `?tab=table&left=...&right=...` opens a comparison straight from a bookmark,
 * a shortcut or another program. Kept free of the browser so it can be tested.
 */

export interface DeepLink {
  readonly item: NavItem;
  readonly left: string;
  readonly right: string;
  /** Both paths were given, so the comparison can start by itself. */
  readonly complete: boolean;
}

/** An unknown screen falls back to text comparison rather than failing. */
export function parseDeepLink(search: string): DeepLink {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const tab = params.get('tab') ?? '';
  const left = (params.get('left') ?? '').trim();
  const right = (params.get('right') ?? '').trim();
  return {
    item: navItemOf(isTab(tab) ? tab : 'text'),
    left,
    right,
    complete: left.length > 0 && right.length > 0,
  };
}
