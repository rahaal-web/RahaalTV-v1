import type { MediaItem } from '../types/media';
import type {
  AdvancedImportedMovie,
  DuplicateMatchInfo,
  SourceIndexEntry,
} from '../types/advancedImporter';

export function normalizeDedupUrl(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  try {
    const u = new URL(clean);
    u.hash = '';
    return u.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return clean.replace(/\/+$/, '').toLowerCase();
  }
}

export function normalizeTitleForDedup(rawTitle: string): string {
  return String(rawTitle || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '') // Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/\b(فيلم|مسلسل|مشاهدة|تحميل|مترجم|مدبلج|كامل|اون\s*لاين|أون\s*لاين|watch|download)\b/gi, ' ')
    .replace(/\b(19\d\d|20[0-3]\d)\b/g, ' ')
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface CatalogLookupMaps {
  byId: Map<string, MediaItem>;
  bySlug: Map<string, MediaItem>;
  byTitleYear: Map<string, MediaItem>;
  bySourceUrl: Map<string, SourceIndexEntry>;
  byImdbId: Map<string, string>;
}

export function buildCatalogLookupMaps(
  catalog: MediaItem[],
  sourceIndex: Record<string, SourceIndexEntry>
): CatalogLookupMaps {
  const byId = new Map<string, MediaItem>();
  const bySlug = new Map<string, MediaItem>();
  const byTitleYear = new Map<string, MediaItem>();
  const bySourceUrl = new Map<string, SourceIndexEntry>();
  const byImdbId = new Map<string, string>();

  for (const item of catalog) {
    byId.set(item.id.toLowerCase(), item);
    if (item.slug) bySlug.set(item.slug.toLowerCase(), item);
    const yr = String(item.year || '').trim();
    const arKey = `${normalizeTitleForDedup(item.title)}::${yr}`;
    if (arKey.length > 4 && !byTitleYear.has(arKey)) {
      byTitleYear.set(arKey, item);
    }
    const enKey = `${normalizeTitleForDedup(item.englishTitle)}::${yr}`;
    if (enKey.length > 4 && !byTitleYear.has(enKey)) {
      byTitleYear.set(enKey, item);
    }
  }

  for (const entry of Object.values(sourceIndex)) {
    const canon = normalizeDedupUrl(entry.canonicalUrl || entry.sourceUrl);
    if (canon) bySourceUrl.set(canon, entry);
    if (entry.imdbId && entry.mediaId) {
      byImdbId.set(entry.imdbId.toLowerCase(), entry.mediaId);
    }
  }

  return { byId, bySlug, byTitleYear, bySourceUrl, byImdbId };
}

export function detectMovieDuplicate(
  movie: AdvancedImportedMovie,
  maps: CatalogLookupMaps
): DuplicateMatchInfo | null {
  const normUrl = normalizeDedupUrl(movie.sourceUrl);
  if (normUrl) {
    const srcMatch = maps.bySourceUrl.get(normUrl);
    if (srcMatch && maps.byId.has(srcMatch.mediaId.toLowerCase())) {
      const cat = maps.byId.get(srcMatch.mediaId.toLowerCase())!;
      return {
        matchedCatalogId: cat.id,
        matchedTitle: cat.title,
        matchedYear: cat.year,
        reason: 'source_url',
        reasonLabel: 'تطابق عبر الرابط الأصلي (Source URL)',
      };
    }
  }

  const byIdMatch =
    maps.byId.get(movie.id.toLowerCase()) ||
    maps.bySlug.get(movie.slug.toLowerCase()) ||
    (movie.externalId ? maps.byId.get(movie.externalId.toLowerCase()) : undefined);
  if (byIdMatch) {
    return {
      matchedCatalogId: byIdMatch.id,
      matchedTitle: byIdMatch.title,
      matchedYear: byIdMatch.year,
      reason: 'movie_id',
      reasonLabel: 'تطابق عبر معرّف الفيلم / Slug',
    };
  }

  if (movie.imdbId) {
    const mappedMediaId = maps.byImdbId.get(movie.imdbId.toLowerCase());
    if (mappedMediaId && maps.byId.has(mappedMediaId.toLowerCase())) {
      const cat = maps.byId.get(mappedMediaId.toLowerCase())!;
      return {
        matchedCatalogId: cat.id,
        matchedTitle: cat.title,
        matchedYear: cat.year,
        reason: 'imdb_id',
        reasonLabel: `تطابق عبر معرّف IMDb (${movie.imdbId})`,
      };
    }
  }

  const yr = String(movie.year || '').trim();
  const arKey = `${normalizeTitleForDedup(movie.title)}::${yr}`;
  const enKey = `${normalizeTitleForDedup(movie.englishTitle)}::${yr}`;
  const titleMatch =
    (arKey.length > 4 ? maps.byTitleYear.get(arKey) : undefined) ||
    (enKey.length > 4 ? maps.byTitleYear.get(enKey) : undefined);

  if (titleMatch) {
    return {
      matchedCatalogId: titleMatch.id,
      matchedTitle: titleMatch.title,
      matchedYear: titleMatch.year,
      reason: 'title_year',
      reasonLabel: `تطابق الاسم وسنة الإنتاج (${titleMatch.year})`,
    };
  }

  return null;
}
