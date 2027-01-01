import { SyntheticEvent } from 'react';
import fallbackBackdropImg from '../assets/images/hero_scifi_backdrop_1794813333496.jpg';
import fallbackPosterImg from '../assets/images/poster_running_man_1794813333683.jpg';
import { FILTER_OPTIONS } from '../data/catalog';
import { CatalogFilterState, MediaItem } from '../types/media';
import { matchesCategoryFilter, normalizeArabicText } from './categoryMatcher';
import { filterAndSortCatalog } from './catalogSorting';

export { filterAndSortCatalog, matchesCategoryFilter, normalizeArabicText };

export const FALLBACK_POSTER = fallbackPosterImg;
export const FALLBACK_BACKDROP = fallbackBackdropImg;

export function resolveMediaAssetUrl(url: string | undefined | null, fallback = ''): string {
  const clean = String(url || '').trim();
  if (!clean) return fallback;
  if (/hero_scifi_backdrop_1794813333496/i.test(clean)) {
    return FALLBACK_BACKDROP;
  }
  if (/poster_running_man_1794813333683/i.test(clean)) {
    return FALLBACK_POSTER;
  }
  if (clean.startsWith('/src/assets/')) {
    const base = import.meta.env.BASE_URL || '/';
    const normalizedBase = base.endsWith('/') ? base : `${base}/`;
    return `${normalizedBase}${clean.slice(1)}`;
  }
  return clean;
}

export function handlePosterError(e: SyntheticEvent<HTMLImageElement>) {
  const img = e.currentTarget;
  if (img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = FALLBACK_POSTER;
}

export function handleBackdropError(e: SyntheticEvent<HTMLImageElement>) {
  const img = e.currentTarget;
  if (img.dataset.fallbackApplied === '1') return;
  img.dataset.fallbackApplied = '1';
  img.src = FALLBACK_BACKDROP;
}



function mergeUniqueOptions(defaults: string[], dynamicValues: string[]): string[] {
  const seen = new Map<string, string>();
  for (const val of [...defaults, ...dynamicValues]) {
    const clean = String(val || '').trim();
    if (!clean) continue;
    const key = normalizeArabicText(clean);
    if (!seen.has(key)) {
      seen.set(key, clean);
    }
  }
  return Array.from(seen.values());
}

export function buildDynamicFilterOptions(catalog: MediaItem[]) {
  const dynamicCategories: string[] = [];
  const dynamicGenres: string[] = [];
  const dynamicYears = new Set<string>(FILTER_OPTIONS.years);
  const dynamicCountries: string[] = [];
  const dynamicLanguages: string[] = [];
  const dynamicQualities: string[] = [];

  for (const item of catalog) {
    (item.categories || []).forEach((c) => dynamicCategories.push(c));
    (item.genres || []).forEach((g) => dynamicGenres.push(g));
    if (item.year && /^\d{4}$/.test(item.year.trim())) dynamicYears.add(item.year.trim());
    if (item.country) dynamicCountries.push(item.country);
    if (item.language) dynamicLanguages.push(item.language);
    if (item.quality) dynamicQualities.push(item.quality);
  }

  return {
    categories: mergeUniqueOptions(FILTER_OPTIONS.categories, dynamicCategories),
    genres: mergeUniqueOptions(FILTER_OPTIONS.genres, dynamicGenres),
    years: Array.from(dynamicYears).sort((a, b) => Number(b) - Number(a)),
    countries: mergeUniqueOptions(FILTER_OPTIONS.countries, dynamicCountries),
    languages: mergeUniqueOptions(FILTER_OPTIONS.languages, dynamicLanguages),
    qualities: mergeUniqueOptions(FILTER_OPTIONS.qualities, dynamicQualities),
  };
}
