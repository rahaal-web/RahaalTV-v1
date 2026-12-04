import { CatalogFilterState, MediaItem } from '../types/media';
import { matchesCategoryFilter, normalizeArabicText } from './categoryMatcher';
import { compareMediaByRealViews } from './mediaViews';

export function filterAndSortCatalog(
  catalog: MediaItem[],
  filters: CatalogFilterState,
  sortMode: 'latest' | 'year' | 'rating' | 'views' | 'likes' | 'pinned' = 'latest'
): MediaItem[] {
  const qNorm = normalizeArabicText(filters.query);
  const genreNorm = normalizeArabicText(filters.genre);
  const countryNorm = normalizeArabicText(filters.country);
  const langNorm = normalizeArabicText(filters.language);
  const qualityNorm = normalizeArabicText(filters.quality);

  const filtered = catalog.filter((item) => {
    if (qNorm) {
      const hit =
        normalizeArabicText(item.title).includes(qNorm) ||
        normalizeArabicText(item.englishTitle).includes(qNorm) ||
        normalizeArabicText(item.story).includes(qNorm) ||
        (item.genres || []).some((g) => normalizeArabicText(g).includes(qNorm)) ||
        normalizeArabicText(item.country).includes(qNorm) ||
        String(item.year || '').includes(qNorm);
      if (!hit) return false;
    }

    if (filters.category && !matchesCategoryFilter(item, filters.category)) return false;

    if (genreNorm) {
      const hasGenre = (item.genres || []).some((g) => {
        const gn = normalizeArabicText(g);
        return gn === genreNorm || gn.includes(genreNorm) || genreNorm.includes(gn);
      });
      if (!hasGenre) return false;
    }

    if (filters.year && String(item.year || '').trim() !== filters.year.trim()) return false;

    if (countryNorm) {
      const cn = normalizeArabicText(item.country);
      if (cn !== countryNorm && !cn.includes(countryNorm) && !countryNorm.includes(cn)) {
        return false;
      }
    }

    if (langNorm) {
      const ln = normalizeArabicText(item.language);
      if (ln !== langNorm && !ln.includes(langNorm) && !langNorm.includes(ln)) {
        return false;
      }
    }

    if (qualityNorm) {
      const qn = normalizeArabicText(item.quality);
      if (qn !== qualityNorm && !qn.includes(qualityNorm) && !qualityNorm.includes(qn)) {
        return false;
      }
    }

    if (filters.minImdb > 0 && Number(item.communityRating?.average || 0) < filters.minImdb) return false;
    if (filters.preset === 'pinned' && !item.pinned) return false;
    return true;
  });

  const effectiveSort =
    filters.preset === 'views'
      ? 'views'
      : filters.preset === 'rating'
        ? 'rating'
        : filters.preset === 'likes'
          ? 'likes'
          : sortMode;

  return [...filtered].sort((a, b) => {
    if (effectiveSort === 'views') return compareMediaByRealViews(a, b);
    if (effectiveSort === 'rating') {
      const avgDiff = (b.communityRating?.average || 0) - (a.communityRating?.average || 0);
      if (avgDiff !== 0) return avgDiff;
      return (b.communityRating?.count || 0) - (a.communityRating?.count || 0);
    }
    if (effectiveSort === 'likes') return (b.likes || 0) - (a.likes || 0);
    if (effectiveSort === 'year') {
      const yDiff = (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
      if (yDiff !== 0) return yDiff;
      return (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
    }
    const timeDiff = (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
    if (timeDiff !== 0) return timeDiff;
    return (parseInt(b.year, 10) || 0) - (parseInt(a.year, 10) || 0);
  });
}
