/**
 * Query helpers over the enriched catalogs.
 * Filtering, search, and area-code lookups used by the map and carousel.
 */
import { getVideoAreaLabel } from './geo/area-labels';
import {
  getEnrichedAllVideos,
  getEnrichedCatalog,
  getEnrichedPreferredCatalog,
  type VideoWithCategory
} from './catalog';
import { getCategory, getCategoryColor, WILDERNESS_CATEGORIES } from './categories';

export type { VideoWithCategory };

export interface FilteredVideoSets {
  preferred: VideoWithCategory[];
  curated: VideoWithCategory[];
}

type FilterOptions = {
  query?: string;
  categoryId?: string | null;
  stateCode?: string | null;
  difficulty?: string;
  favoritesOnly?: boolean;
  favoriteIds?: string[];
  /** Keep hikes at or under this many miles. "Varies" is excluded. */
  maxMiles?: number | null;
  nearby?: { lat: number; lng: number; radiusMiles: number } | null;
};

/** Reads a catalog distance such as "6.5 miles". "Varies" returns null. */
export function hikeMiles(distance: string): number | null {
  const match = distance.trim().match(/^([\d.]+)\s*miles?$/i);
  if (!match) return null;
  const miles = Number(match[1]);
  return Number.isFinite(miles) ? miles : null;
}

/** Straight-line distance in miles between two coordinates. */
export function milesBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Lowercases text and strips accents and punctuation so "haleakala" finds "Haleakalā". */
function normalizeSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’ʻ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const searchIndex = new Map<string, string>();

/** Searchable text for a video, padded so terms can match at word starts. */
function getSearchText(v: VideoWithCategory): string {
  let text = searchIndex.get(v.id);
  if (text === undefined) {
    const parts = [
      v.title, v.placeName ?? '', v.creator, v.difficulty, v.stateCode,
      getVideoAreaLabel(v.regionId, v.stateCode),
      ...v.categoryIds.map(id => getCategory(id)?.name ?? ''),
      ...v.tags
    ];
    text = ` ${normalizeSearch(parts.join(' '))}`;
    searchIndex.set(v.id, text);
  }
  return text;
}

function matchesTerm(text: string, term: string): boolean {
  if (text.includes(` ${term}`)) return true;
  // Let plurals such as "waterfalls" find "waterfall".
  return term.length > 3 && term.endsWith('s') && text.includes(` ${term.slice(0, -1)}`);
}

/** Ranks videos whose place or title contains the whole query ahead of other matches. */
export function rankSearchResults(videos: VideoWithCategory[], query: string): VideoWithCategory[] {
  const q = normalizeSearch(query);
  const score = (v: VideoWithCategory): number => {
    const place = normalizeSearch(v.placeName ?? '');
    if (place.startsWith(q)) return 0;
    if (place.includes(q)) return 1;
    if (normalizeSearch(v.title).includes(q)) return 2;
    return 3;
  };
  return videos.map(v => ({ v, s: score(v) })).sort((a, b) => a.s - b.s).map(r => r.v);
}

/** Applies shared filter options to one catalog list. */
function applyFilters(videos: VideoWithCategory[], options: FilterOptions): VideoWithCategory[] {
  const terms = normalizeSearch(options.query ?? '').split(' ').filter(Boolean);
  let results = videos;

  if (options.categoryId) {
    results = results.filter(v => v.category === options.categoryId);
  }

  if (options.favoritesOnly && options.favoriteIds) {
    results = results.filter(v => options.favoriteIds!.includes(v.id));
  }

  if (options.difficulty && options.difficulty !== 'all') {
    results = results.filter(v => v.difficulty.toLowerCase() === options.difficulty);
  }

  if (options.stateCode) {
    results = results.filter(v => v.stateCode === options.stateCode);
  }

  if (options.maxMiles) {
    results = results.filter(v => {
      const miles = hikeMiles(v.distance);
      return miles !== null && miles <= options.maxMiles!;
    });
  }

  if (options.nearby) {
    const { lat, lng, radiusMiles } = options.nearby;
    results = results.filter(v => milesBetween(lat, lng, v.lat, v.lng) <= radiusMiles);
  }

  if (options.query?.trim()) {
    results = terms.length === 0
      ? []
      : results.filter(v => terms.every(term => matchesTerm(getSearchText(v), term)));
  }

  return results;
}

/** Filters preferred and curated catalogs separately; curated excludes preferred ids. */
export function filterVideoSets(options: FilterOptions): FilteredVideoSets {
  const preferred = applyFilters(getEnrichedPreferredCatalog(), options);
  const preferredIds = new Set(preferred.map(v => v.id));
  const curated = applyFilters(getEnrichedCatalog(), options).filter(v => !preferredIds.has(v.id));
  return { preferred, curated };
}

/** Preferred videos first, then curated (for map markers and combined lists). */
export function filterVideos(options: FilterOptions): VideoWithCategory[] {
  const { preferred, curated } = filterVideoSets(options);
  return [...preferred, ...curated];
}

/** Looks up one enriched video by id (preferred catalog first). */
export function findVideoById(videoId: string): VideoWithCategory | undefined {
  return getEnrichedAllVideos().find(v => v.id === videoId);
}

/** Returns the full combined catalog with no filters applied. */
export function getAllVideos(): VideoWithCategory[] {
  return filterVideos({});
}

export { WILDERNESS_CATEGORIES, getCategoryColor };

/** State/area codes present in a video list (respects active filters). */
export function getStateCodesFromVideos(videos: VideoWithCategory[]): Set<string> {
  const codes = new Set<string>();
  videos.forEach(v => codes.add(v.stateCode));
  return codes;
}
