import { useCallback, useState } from 'react';

/**
 * Remembered tab selection for a page.
 *
 * Several pages had grown into a long column of independent sections, which
 * meant scrolling past everything to reach the one tool you wanted. Splitting
 * them into tabs only helps if the choice survives: a tab that resets on every
 * visit is worse than a scroll, because you lose your place without even
 * knowing where it went.
 *
 * So the selection comes from, in order:
 *   1. `?tab=` in the URL, so a tab can be linked and shared
 *   2. what this page was last on, per page key
 *   3. the first tab
 *
 * An unknown value from either source falls through rather than leaving the
 * page on a tab that renders nothing.
 *
 * Changing tabs rewrites the query string with replaceState, not pushState, so
 * the browser Back button leaves the page instead of walking back through
 * every tab the person clicked.
 */
/**
 * Which tab to open, given what the URL and storage offer.
 *
 * Separated from the hook so the precedence and the validity checks can be
 * tested without a DOM: an unknown or stale key from either source must fall
 * through rather than leave the page on a tab that renders nothing.
 */
export function pickInitialTab<K extends string>(
  keys: readonly K[],
  fromUrl: string | null,
  saved: string | null,
  fallback?: K
): K {
  const valid = (v: string | null): v is K => !!v && (keys as readonly string[]).includes(v);
  if (valid(fromUrl)) return fromUrl;
  if (valid(saved)) return saved;
  return fallback && valid(fallback) ? fallback : keys[0];
}

export function usePageTab<K extends string>(
  pageKey: string,
  keys: readonly K[],
  fallback?: K
): [K, (next: K) => void] {
  const storeKey = `mtb.tab.${pageKey}`;

  const [tab, setTab] = useState<K>(() => {
    let fromUrl: string | null = null;
    let saved: string | null = null;
    try {
      fromUrl = new URLSearchParams(window.location.search).get('tab');
    } catch {
      /* no URL to read (SSR, or a sandboxed frame) */
    }
    try {
      saved = window.localStorage.getItem(storeKey);
    } catch {
      /* storage blocked or cleared — fall through */
    }
    return pickInitialTab(keys, fromUrl, saved, fallback);
  });

  const choose = useCallback(
    (next: K) => {
      setTab(next);
      try {
        window.localStorage.setItem(storeKey, next);
      } catch {
        /* a private window still gets a working tab, just not a remembered one */
      }
      try {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', next);
        window.history.replaceState(null, '', url);
      } catch {
        /* the tab still changes even if the address bar cannot be updated */
      }
    },
    [storeKey]
  );

  return [tab, choose];
}
