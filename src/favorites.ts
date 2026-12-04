// Per-page, browser-local favorite star (localStorage-backed, no account/sync).
// Mirrors the vietprofs favorites-store.ts pattern for consistency across
// the two sibling static sites.
import { escapeHtml } from './shared.js';
import { parseKeywordQuery } from './search-keywords.js';
import type { KeywordSpec } from './search-keywords.js';

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

interface FavoritesStore {
  isFavorite: (id: string) => boolean;
  toggle: (id: string) => boolean;
  all: () => string[];
}

export function createFavoritesStore(storageKey: string): FavoritesStore {
  let cachedRaw: string | null | undefined;
  let cached = new Set<string>();
  function load(): Set<string> {
    const raw = storage()?.getItem(storageKey) ?? null;
    if (raw === cachedRaw) return cached;
    cachedRaw = raw;
    try {
      const parsed = JSON.parse(raw ?? '[]');
      cached = new Set(Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []);
    } catch {
      cached = new Set();
    }
    return cached;
  }

  // Throws when storage is blocked or full, so the star never claims a save that didn't happen.
  function save(ids: Set<string>) {
    const local = storage();
    if (!local) throw new Error('Browser storage is unavailable');
    const serialized = JSON.stringify([...ids]);
    local.setItem(storageKey, serialized);
    cachedRaw = serialized;
    cached = ids;
  }

  function isFavorite(id: string) {
    return load().has(id);
  }

  function toggle(id: string) {
    const ids = new Set(load());
    const had = ids.has(id);
    if (had) ids.delete(id); else ids.add(id);
    save(ids);
    return !had;
  }

  return { isFavorite, toggle, all: () => [...load()] };
}

const STAR_ICON = '<path d="M12 17.27 18.18 21l-1.64-7.03L22 9.24l-7.19-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/>';

export function favoriteToggleButton(id: string, favorited: boolean) {
  const label = favorited ? 'Remove from favorites' : 'Add to favorites';
  return `<button type="button" class="favorite-toggle${favorited ? ' is-favorite' : ''}" data-favorite-id="${escapeHtml(id)}" aria-pressed="${favorited ? 'true' : 'false'}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><svg viewBox="0 0 24 24" aria-hidden="true">${STAR_ICON}</svg></button>`;
}

function applyFavoriteToggle(button: HTMLElement, favorited: boolean) {
  button.classList.toggle('is-favorite', favorited);
  button.setAttribute('aria-pressed', favorited ? 'true' : 'false');
  const label = favorited ? 'Remove from favorites' : 'Add to favorites';
  button.setAttribute('aria-label', label);
  button.setAttribute('title', label);
}

// Delegated click handling for any `[data-favorite-id]` button inside `container`,
// so favorite state survives full innerHTML re-renders without extra wiring per card.
export function wireFavoriteToggles(container: HTMLElement, store: FavoritesStore) {
  container.addEventListener('click', event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-favorite-id]') : null;
    if (!button) return;
    const id = button.dataset.favoriteId;
    if (!id) return;
    try {
      applyFavoriteToggle(button, store.toggle(id));
    } catch {
      const message = 'Could not save the star: this browser is blocking site storage';
      button.setAttribute('title', message);
      button.setAttribute('aria-label', message);
    }
  });
}

/** Added to a page's keyword specs so `favorites: only` is documented in the search help. */
export const FAVORITES_KEYWORD_SPEC: KeywordSpec = {
  key: 'favorites',
  aliases: ['favorite', 'starred'],
  example: 'favorites: only',
  description: 'Show only the items you starred on this page ("only" or "yes")'
};

/** True when the query requests only starred items. */
export function wantsFavoritesOnly(query: string) {
  const value = parseKeywordQuery(String(query || ''), [FAVORITES_KEYWORD_SPEC]).filters.favorites?.[0];
  return value === 'only' || value === 'yes' || value === 'true';
}

/** Keep order but put starred items first (stable), as vietprofs does. */
export function prioritizeFavorites<T>(items: T[], idOf: (item: T) => string, store: FavoritesStore) {
  const ids = new Set(store.all());
  if (!ids.size) return items;
  return [...items.filter(item => ids.has(idOf(item))), ...items.filter(item => !ids.has(idOf(item)))];
}

export function onlyFavorites<T>(items: T[], idOf: (item: T) => string, store: FavoritesStore) {
  const ids = new Set(store.all());
  return items.filter(item => ids.has(idOf(item)));
}

/**
 * After a star toggles: refresh the count and reorder the list immediately; an unstarred
 * card leaves a favorites-only search. Register after `wireFavoriteToggles` so the store is updated first.
 */
export function onFavoriteChange(container: HTMLElement, render: () => void) {
  container.addEventListener('click', event => {
    if (!(event.target instanceof Element) || !event.target.closest('[data-favorite-id]')) return;
    render();
  });
}
