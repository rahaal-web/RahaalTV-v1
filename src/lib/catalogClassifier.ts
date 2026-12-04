import { MediaItem, MediaKind } from '../types/media';
import { normalizeArabicText } from './categoryMatcher';

export type SectionMismatchType =
  | 'movie_in_series'
  | 'series_in_movie'
  | 'tv_mismatch'
  | 'wrestling_mismatch'
  | 'mixed_categories';

export interface SectionClassificationResult {
  mediaId: string;
  currentKind: MediaKind;
  suggestedKind: MediaKind;
  mismatchType: SectionMismatchType | null;
  confidence: 'high' | 'medium';
  reason: string;
  currentCategories: string[];
  cleanedCategories: string[];
  willClearBogusSeasons: boolean;
}

export function isMovieCategoryLabel(cat: string): boolean {
  const norm = normalizeArabicText(cat);
  if (!norm) return false;
  return (
    norm === 'فيلم' ||
    norm === 'افلام' ||
    norm.startsWith('افلام ') ||
    norm.includes('سلاسل الافلام')
  );
}

export function isSeriesCategoryLabel(cat: string): boolean {
  const norm = normalizeArabicText(cat);
  if (!norm) return false;
  return (
    norm === 'مسلسل' ||
    norm === 'مسلسلات' ||
    norm.startsWith('مسلسلات ') ||
    norm === 'احدث الحلقات' ||
    norm.includes('رمضان')
  );
}

export function isTvCategoryLabel(cat: string): boolean {
  const norm = normalizeArabicText(cat);
  if (!norm) return false;
  return (
    norm === 'عروض تلفزيونيه' ||
    norm === 'برامج تلفزيونيه' ||
    norm === 'المسرحيات' ||
    norm === 'مسرحيات' ||
    norm.includes('تلفزيون') ||
    norm.includes('مسرح') ||
    norm.includes('برامج')
  );
}

export function isWrestlingCategoryLabel(cat: string): boolean {
  const norm = normalizeArabicText(cat);
  if (!norm) return false;
  return norm.includes('مصارع');
}

function inferRegionalSubcategory(
  kind: 'movie' | 'series',
  hintsText: string
): string {
  const norm = normalizeArabicText(hintsText);
  if (
    kind === 'series' &&
    (norm.includes('رمضان') || norm.includes('ramadan'))
  ) {
    return 'رمضان 2026';
  }
  if (/كرتون|انيميشن|انمي|animation|anime/i.test(norm)) {
    return kind === 'movie' ? 'افلام كرتون' : 'مسلسلات كرتون';
  }
  if (/عربي|عربيه|مصري|سعودي|خليجي|امارات|كويتي|لبناني|سوري|مغربي/i.test(norm)) {
    return kind === 'movie' ? 'افلام عربية' : 'مسلسلات عربية';
  }
  if (/هندي|هنديه|الهند|بوليوود|hindi|bollywood/i.test(norm)) {
    return kind === 'movie' ? 'افلام هندية' : 'مسلسلات هندية';
  }
  if (/تركي|تركيه|تركيا|turk/i.test(norm)) {
    return kind === 'movie' ? 'افلام تركية' : 'مسلسلات تركية';
  }
  if (/اسيوي|اسيويه|كوري|كوريه|كوريا|ياباني|يابانيه|اليابان|صيني|صينيه|الصين|asian|korean|japanese/i.test(norm)) {
    return kind === 'movie' ? 'افلام اسيوية' : 'مسلسلات اسيوية';
  }
  return kind === 'movie' ? 'افلام اجنبية' : 'مسلسلات اجنبية';
}

export function sanitizeCategoriesForKind(
  categories: string[] | undefined | null,
  kind: MediaKind,
  hints?: {
    title?: string;
    englishTitle?: string;
    country?: string;
    language?: string;
    genres?: string[];
    targetCategory?: string;
  }
): string[] {
  const rawList = [
    ...(hints?.targetCategory ? [hints.targetCategory] : []),
    ...(Array.isArray(categories) ? categories : []),
  ]
    .map((c) => String(c || '').trim())
    .filter(Boolean);

  const kept: string[] = [];
  const seenNorm = new Set<string>();

  const pushUnique = (label: string, atFront = false) => {
    const clean = String(label || '').trim().slice(0, 60);
    if (!clean) return;
    const norm = normalizeArabicText(clean);
    if (!norm || seenNorm.has(norm)) return;
    seenNorm.add(norm);
    if (atFront) kept.unshift(clean);
    else kept.push(clean);
  };

  for (const cat of rawList) {
    if (kind === 'movie') {
      if (isSeriesCategoryLabel(cat) || isTvCategoryLabel(cat) || isWrestlingCategoryLabel(cat)) {
        continue;
      }
      pushUnique(cat);
    } else if (kind === 'series') {
      if (isMovieCategoryLabel(cat) || isTvCategoryLabel(cat) || isWrestlingCategoryLabel(cat)) {
        continue;
      }
      pushUnique(cat);
    } else if (kind === 'tv') {
      if (isMovieCategoryLabel(cat) || isSeriesCategoryLabel(cat) || isWrestlingCategoryLabel(cat)) {
        continue;
      }
      pushUnique(cat);
    } else if (kind === 'wrestling') {
      if (isMovieCategoryLabel(cat) || isSeriesCategoryLabel(cat) || isTvCategoryLabel(cat)) {
        continue;
      }
      pushUnique(cat);
    }
  }

  const combinedHints = [
    hints?.targetCategory || '',
    ...rawList,
    hints?.title || '',
    hints?.englishTitle || '',
    hints?.country || '',
    hints?.language || '',
    ...(hints?.genres || []),
  ].join(' ');

  if (kind === 'movie') {
    if (!kept.some((c) => normalizeArabicText(c) === 'افلام')) {
      pushUnique('افلام', true);
    }
    const hasMovieSub = kept.some((c) => {
      const n = normalizeArabicText(c);
      return (
        n !== 'افلام' &&
        (n.startsWith('افلام ') || n.includes('سلاسل الافلام'))
      );
    });
    if (!hasMovieSub) {
      pushUnique(inferRegionalSubcategory('movie', combinedHints));
    }
  } else if (kind === 'series') {
    if (!kept.some((c) => normalizeArabicText(c) === 'مسلسلات')) {
      pushUnique('مسلسلات', true);
    }
    const hasSeriesSub = kept.some((c) => {
      const n = normalizeArabicText(c);
      return (
        n !== 'مسلسلات' &&
        (n.startsWith('مسلسلات ') || n.includes('رمضان'))
      );
    });
    if (!hasSeriesSub) {
      pushUnique(inferRegionalSubcategory('series', combinedHints));
    }
  } else if (kind === 'tv') {
    if (!kept.some((c) => normalizeArabicText(c) === 'عروض تلفزيونيه')) {
      pushUnique('عروض تلفزيونية', true);
    }
    const titleNorm = normalizeArabicText(combinedHints);
    if (titleNorm.includes('مسرح') && !kept.some((c) => normalizeArabicText(c).includes('مسرح'))) {
      pushUnique('المسرحيات');
    } else if (
      titleNorm.includes('برنامج') &&
      !kept.some((c) => normalizeArabicText(c).includes('برامج'))
    ) {
      pushUnique('برامج تلفزيونية');
    }
  } else if (kind === 'wrestling') {
    if (!kept.some((c) => normalizeArabicText(c).includes('مصارع'))) {
      pushUnique('مصارعة حرة', true);
    }
  }

  return kept.slice(0, 10);
}

export function hasStrongMovieSignals(params: {
  title?: string;
  englishTitle?: string;
  url?: string;
  jsonLdType?: string;
  categories?: string[];
}): boolean {
  const title = String(params.title || '').trim();
  const titleNorm = normalizeArabicText(title);
  const urlStr = String(params.url || '').toLowerCase();
  const cats = Array.isArray(params.categories) ? params.categories : [];

  const hasExplicitSeriesWordInTitle =
    /(?:^|\s)(?:مسلسل|الحلقه|حلقه|حلقات|الموسم)(?:\s|$)|\bs\d{1,2}e\d{1,2}\b|\bseason\s*\d+\b/i.test(
      `${titleNorm} ${params.englishTitle || ''}`
    );

  if (hasExplicitSeriesWordInTitle) return false;
  if (params.jsonLdType === 'Movie') return true;

  if (
    /\/(?:movie|movies|film|films)(?:\/|-|$)/i.test(urlStr) ||
    /%d9%81%d9%8a%d9%84%d9%85|\/فيلم/i.test(urlStr)
  ) {
    if (!/\/(?:series|tvshows?|episode|مسلسل|حلقة)/i.test(urlStr)) {
      return true;
    }
  }

  if (/^(?:مشاهده\s+|تحميل\s+)?فيلم\b/.test(titleNorm)) {
    return true;
  }

  const hasMovieCat = cats.some(isMovieCategoryLabel);
  const hasSeriesCat = cats.some(isSeriesCategoryLabel);
  if (hasMovieCat && !hasSeriesCat) return true;

  return false;
}

export function resolveEffectiveTargetKindAndCategories(params: {
  kind: MediaKind;
  categories?: string[];
  targetCategory?: string;
  title?: string;
  englishTitle?: string;
  country?: string;
  language?: string;
  genres?: string[];
  seasonsCount?: number;
  episodesCount?: number;
}): { kind: MediaKind; categories: string[] } {
  const targetCat = String(params.targetCategory || '').trim();
  let kind: MediaKind = params.kind || 'movie';
  const epCount = params.episodesCount ?? 0;

  if (targetCat) {
    if (isWrestlingCategoryLabel(targetCat)) {
      kind = 'wrestling';
    } else if (isTvCategoryLabel(targetCat)) {
      kind = 'tv';
    } else if (isMovieCategoryLabel(targetCat)) {
      const explicitSeriesTitle = /(?:مسلسل|الحلقة|حلقات|الموسم|\bs\d{1,2}e\d{1,2}\b)/i.test(
        `${params.title || ''} ${params.englishTitle || ''}`
      );
      if (!explicitSeriesTitle || epCount <= 1) {
        kind = 'movie';
      }
    } else if (isSeriesCategoryLabel(targetCat)) {
      const explicitMovieTitle = /^(?:مشاهدة\s+|تحميل\s+)?فيلم\b/.test(
        String(params.title || '').trim()
      );
      if (!explicitMovieTitle || epCount >= 2) {
        kind = 'series';
      }
    }
  }

  const categories = sanitizeCategoriesForKind(params.categories, kind, {
    title: params.title,
    englishTitle: params.englishTitle,
    country: params.country,
    language: params.language,
    genres: params.genres,
    targetCategory: targetCat,
  });

  return { kind, categories };
}

function categoriesDiffer(a: string[], b: string[]): boolean {
  const normA = a.map(normalizeArabicText).filter(Boolean);
  const normB = b.map(normalizeArabicText).filter(Boolean);
  if (normA.length !== normB.length) return true;
  return normA.some((val, idx) => val !== normB[idx]);
}

function hasOppositeSectionCategories(categories: string[], kind: MediaKind): boolean {
  for (const cat of categories) {
    if (kind === 'movie' && (isSeriesCategoryLabel(cat) || isTvCategoryLabel(cat) || isWrestlingCategoryLabel(cat))) {
      return true;
    }
    if (kind === 'series' && (isMovieCategoryLabel(cat) || isTvCategoryLabel(cat) || isWrestlingCategoryLabel(cat))) {
      return true;
    }
    if (kind === 'tv' && (isMovieCategoryLabel(cat) || isSeriesCategoryLabel(cat) || isWrestlingCategoryLabel(cat))) {
      return true;
    }
    if (kind === 'wrestling' && (isMovieCategoryLabel(cat) || isSeriesCategoryLabel(cat) || isTvCategoryLabel(cat))) {
      return true;
    }
  }
  return false;
}

export function classifyMediaItemSection(item: MediaItem): SectionClassificationResult {
  const currentKind: MediaKind = item.kind || 'movie';
  const currentCategories = Array.isArray(item.categories) ? item.categories.filter(Boolean) : [];
  const seasons = Array.isArray(item.seasons) ? item.seasons : [];
  const totalEpisodes = seasons.reduce(
    (sum, s) => sum + (Array.isArray(s.episodes) ? s.episodes.length : 0),
    0
  );

  const title = String(item.title || '').trim();
  const englishTitle = String(item.englishTitle || '').trim();
  const titleNorm = normalizeArabicText(title);
  const engLower = englishTitle.toLowerCase();
  const slugLower = String(item.slug || '').toLowerCase();
  const urlLower = String(item.shortUrl || '').toLowerCase();
  const catsJoined = currentCategories.join(' ');
  const combinedAll = `${titleNorm} ${engLower} ${normalizeArabicText(catsJoined)}`;

  const hasWrestlingCue =
    /مصارع|\bwwe\b|wrestlemania|smackdown|summerslam|royal\s*rumble|\baew\b|\braw\b/i.test(
      `${title} ${englishTitle} ${catsJoined}`
    );
  const hasTvCue =
    /(?:^|\s)(?:مسرحيه|برنامج|ستاند اب)(?:\s|$)/i.test(titleNorm) ||
    currentCategories.some(isTvCategoryLabel);

  const titleStartsWithFilm = /^(?:مشاهده\s+|تحميل\s+)?فيلم\b/.test(titleNorm);
  const titleHasFilm = /(?:^|\s)فيلم(?:\s|$)/.test(titleNorm);
  const titleHasSeriesWord =
    /(?:^|\s)(?:مسلسل|الحلقه|حلقه|حلقات|الموسم|موسم\s*\d+)(?:\s|$)/.test(titleNorm) ||
    /\b(?:season\s*\d+|s\d{1,2}e\d{1,2}|tv\s*series|episodes?)\b/i.test(`${title} ${englishTitle}`);

  const urlHasMovie =
    /(?:^|\/|-)(?:movie|movies|film|films)(?:\/|-|$)/i.test(`${slugLower} ${urlLower}`) ||
    slugLower.startsWith('film-');
  const urlHasSeries = /(?:^|\/|-)(?:series|tvshow|episodes?)(?:\/|-|$)/i.test(
    `${slugLower} ${urlLower}`
  );

  const hasMovieCat = currentCategories.some(isMovieCategoryLabel);
  const hasSeriesCat = currentCategories.some(isSeriesCategoryLabel);

  const durationNum = Number((String(item.duration || '').match(/(\d{2,3})/) || [])[1] || 0);
  const looksLikeSingleMovieDuration = durationNum >= 65 && durationNum <= 260;

  let movieScore = 0;
  let seriesScore = 0;

  if (titleStartsWithFilm && !titleHasSeriesWord) movieScore += 5;
  else if (titleHasFilm && !titleHasSeriesWord) movieScore += 4;

  if (urlHasMovie && !urlHasSeries) movieScore += 2;
  if (hasMovieCat) movieScore += 2;
  if (totalEpisodes === 0) movieScore += 2;
  else if (totalEpisodes === 1 && !titleHasSeriesWord) movieScore += 1;
  if (looksLikeSingleMovieDuration && totalEpisodes <= 1) movieScore += 1;

  if (titleHasSeriesWord) seriesScore += 5;
  if (totalEpisodes >= 2) seriesScore += 4;
  if (totalEpisodes >= 5) seriesScore += 2;
  if (seasons.length >= 2) seriesScore += 2;
  if (urlHasSeries) seriesScore += 2;
  if (hasSeriesCat) seriesScore += 2;

  let suggestedKind: MediaKind = currentKind;
  let mismatchType: SectionMismatchType | null = null;
  let confidence: 'high' | 'medium' = 'medium';
  let reason = '';

  if (currentKind === 'series') {
    if (hasWrestlingCue && !titleHasSeriesWord && totalEpisodes <= 1) {
      suggestedKind = 'wrestling';
      mismatchType = 'wrestling_mismatch';
      confidence = 'high';
      reason = 'عنوان أو تصنيف مصارعة حرة موضوع داخل قسم المسلسلات.';
    } else if (
      (titleStartsWithFilm && !titleHasSeriesWord) ||
      (movieScore >= seriesScore + 2 && !titleHasSeriesWord && totalEpisodes <= 1) ||
      (totalEpisodes === 0 && hasMovieCat && !hasSeriesCat && !titleHasSeriesWord) ||
      (totalEpisodes === 0 && !titleHasSeriesWord && urlHasMovie)
    ) {
      suggestedKind = 'movie';
      mismatchType = 'movie_in_series';
      confidence = titleStartsWithFilm || (totalEpisodes === 0 && hasMovieCat) ? 'high' : 'medium';
      reason =
        titleStartsWithFilm
          ? 'العنوان يبدأ بكلمة "فيلم" ولا يحمل دلالات مسلسل، لكنه مصنف كمسلسل.'
          : totalEpisodes === 0 && hasMovieCat
            ? 'العمل لا يحتوي على أي حلقات ويحمل تصنيف أفلام داخل قسم المسلسلات.'
            : 'معطيات العمل تطابق فيلماً منفرداً تم تصنيفه خطأً في قسم المسلسلات.';
    }
  } else if (currentKind === 'movie') {
    if (hasWrestlingCue && !titleHasFilm) {
      suggestedKind = 'wrestling';
      mismatchType = 'wrestling_mismatch';
      confidence = 'high';
      reason = 'عرض مصارعة حرة موضوع داخل قسم الأفلام.';
    } else if (
      (titleHasSeriesWord && !titleStartsWithFilm) ||
      (totalEpisodes >= 2 && !titleStartsWithFilm && !titleHasFilm) ||
      (hasSeriesCat && !hasMovieCat && !titleHasFilm && totalEpisodes >= 1)
    ) {
      suggestedKind = 'series';
      mismatchType = 'series_in_movie';
      confidence = titleHasSeriesWord || totalEpisodes >= 3 ? 'high' : 'medium';
      reason =
        totalEpisodes >= 2
          ? `العمل يحتوي على ${totalEpisodes} حلقة لكنه موضوع في قسم الأفلام.`
          : 'العنوان أو التصنيف يشير بوضوح إلى مسلسل لكنه موضوع في قسم الأفلام.';
    } else if (hasTvCue && !titleHasFilm && !hasMovieCat) {
      suggestedKind = 'tv';
      mismatchType = 'tv_mismatch';
      confidence = 'medium';
      reason = 'برنامج أو مسرحية موضوعة داخل قسم الأفلام.';
    }
  } else if (currentKind === 'tv') {
    if (hasWrestlingCue) {
      suggestedKind = 'wrestling';
      mismatchType = 'wrestling_mismatch';
      confidence = 'high';
      reason = 'عرض مصارعة حرة موضوع داخل قسم البرامج.';
    } else if (titleStartsWithFilm && totalEpisodes <= 1) {
      suggestedKind = 'movie';
      mismatchType = 'mixed_categories';
      confidence = 'medium';
      reason = 'العنوان يشير إلى فيلم موضوع في قسم العروض التلفزيونية.';
    } else if (titleHasSeriesWord && totalEpisodes >= 2) {
      suggestedKind = 'series';
      mismatchType = 'mixed_categories';
      confidence = 'medium';
      reason = 'العمل يحتوي على حلقات مسلسل وموضوع في قسم العروض التلفزيونية.';
    }
  } else if (currentKind === 'wrestling') {
    if (!hasWrestlingCue && !combinedAll.includes('wwe')) {
      if (titleHasSeriesWord && totalEpisodes >= 2) {
        suggestedKind = 'series';
        mismatchType = 'wrestling_mismatch';
        confidence = 'medium';
        reason = 'مسلسل موضوع خطأً داخل قسم المصارعة الحرة.';
      } else if (titleStartsWithFilm && !titleHasSeriesWord) {
        suggestedKind = 'movie';
        mismatchType = 'wrestling_mismatch';
        confidence = 'medium';
        reason = 'فيلم موضوع خطأً داخل قسم المصارعة الحرة.';
      }
    }
  }

  const cleanedCategories = sanitizeCategoriesForKind(currentCategories, suggestedKind, {
    title: item.title,
    englishTitle: item.englishTitle,
    country: item.country,
    language: item.language,
    genres: item.genres,
  });

  if (!mismatchType && (hasOppositeSectionCategories(currentCategories, currentKind) || categoriesDiffer(currentCategories, cleanedCategories))) {
    if (hasOppositeSectionCategories(currentCategories, currentKind)) {
      mismatchType = 'mixed_categories';
      confidence = 'high';
      reason =
        currentKind === 'movie'
          ? 'الفيلم يحمل تصنيفات خاصة بالمسلسلات أو أقسام أخرى، مما يظهره في غير مكانه.'
          : currentKind === 'series'
            ? 'المسلسل يحمل تصنيفات خاصة بالأفلام أو أقسام أخرى، مما يظهره في غير مكانه.'
            : 'توجد تصنيفات متداخلة من أقسام أخرى على هذا العمل.';
    }
  }

  const willClearBogusSeasons =
    suggestedKind === 'movie' &&
    seasons.length > 0 &&
    (totalEpisodes <= 1 || titleStartsWithFilm);

  return {
    mediaId: item.id,
    currentKind,
    suggestedKind,
    mismatchType,
    confidence,
    reason,
    currentCategories,
    cleanedCategories,
    willClearBogusSeasons,
  };
}

export function applyMediaSectionFix(
  item: MediaItem,
  targetKindOverride?: MediaKind
): MediaItem {
  const classification = classifyMediaItemSection(item);
  const targetKind: MediaKind = targetKindOverride || classification.suggestedKind;

  const cleanedCategories = sanitizeCategoriesForKind(item.categories, targetKind, {
    title: item.title,
    englishTitle: item.englishTitle,
    country: item.country,
    language: item.language,
    genres: item.genres,
  });

  let nextSeasons = Array.isArray(item.seasons) ? item.seasons : [];
  let nextServers = Array.isArray(item.servers) ? [...item.servers] : [];

  if (targetKind === 'movie') {
    // If converting a misclassified movie out of series, promote any stranded episode servers before clearing bogus seasons
    if (nextSeasons.length > 0) {
      if (nextServers.length === 0) {
        const epServers = nextSeasons[0]?.episodes?.[0]?.servers;
        if (Array.isArray(epServers) && epServers.length > 0) {
          nextServers = epServers.map((s, idx) => ({
            ...s,
            id: s.id || `srv-${Date.now()}-${idx + 1}`,
          }));
        } else if (nextSeasons[0]?.episodes?.[0]?.watchUrl) {
          nextServers = [
            {
              id: `srv-${Date.now()}-1`,
              name: 'سيرفر المشاهدة',
              mode: 'url',
              url: nextSeasons[0].episodes[0].watchUrl,
              quality: item.quality || 'HD',
              speed: 'سريع',
              tag: 'HD',
            },
          ];
        }
      }
      nextSeasons = [];
    }
  }

  return {
    ...item,
    kind: targetKind,
    categories: cleanedCategories,
    seasons: nextSeasons,
    servers: nextServers,
    updatedAtMs: Date.now(),
  };
}
