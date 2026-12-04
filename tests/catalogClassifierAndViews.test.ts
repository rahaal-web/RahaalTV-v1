import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMediaSectionFix,
  classifyMediaItemSection,
  hasStrongMovieSignals,
  resolveEffectiveTargetKindAndCategories,
  sanitizeCategoriesForKind,
} from '../src/lib/catalogClassifier';
import { runCatalogContentAudit } from '../src/lib/contentAudit';
import { resolveSectionMediaItems } from '../src/lib/homeConfig';
import { filterAndSortCatalog } from '../src/lib/catalogSorting';
import {
  compareMediaByRealViews,
  mergeMediaViewsMaps,
  recordRealMediaView,
  resetMediaViewCooldownForTests,
} from '../src/lib/mediaViews';
import { parseHtmlToMediaWithHints } from '../server';
import { MediaItem } from '../src/types/media';

function makeMedia(overrides: Partial<MediaItem>): MediaItem {
  return {
    id: 'm-1',
    slug: 'm-1',
    title: 'فيلم تجريبي',
    englishTitle: 'Test Movie',
    kind: 'movie',
    categories: ['افلام', 'افلام اجنبية'],
    genres: ['دراما'],
    year: '2026',
    country: 'الولايات المتحدة',
    language: 'مترجم',
    quality: '1080p',
    duration: '115 دقيقة',
    imdb: 7.5,
    votes: '100',
    views: 0,
    likes: 0,
    pinned: false,
    isNew: true,
    comingSoon: false,
    poster: 'https://example.com/poster.jpg',
    backdrop: 'https://example.com/backdrop.jpg',
    tagline: '',
    story: 'قصة طويلة بما يكفي لتجاوز عشرين حرفاً في الاختبار.',
    shortUrl: '',
    trailerUrl: '',
    trailerLabel: '',
    trailerDuration: '',
    cast: [],
    seasons: [],
    franchiseIds: [],
    servers: [
      {
        id: 'srv-1',
        name: 'سيرفر 1',
        mode: 'url',
        url: 'https://cdn.example.com/video.mp4',
        quality: '1080p',
        speed: 'سريع',
        tag: 'HD',
      },
    ],
    downloads: [],
    ...overrides,
  };
}

test('classifyMediaItemSection detects movies placed inside series and cleans categories cleanly', () => {
  const wrongMovie = makeMedia({
    id: 'wrong-movie-1',
    title: 'فيلم الأكشن الكبير 2026',
    englishTitle: 'Big Action Film',
    kind: 'series',
    categories: ['مسلسلات', 'مسلسلات اجنبية', 'افلام اجنبية'],
    duration: '124 دقيقة',
    servers: [],
    seasons: [
      {
        seasonNumber: 1,
        label: 'الموسم 01',
        year: '2026',
        episodes: [
          {
            number: 1,
            title: 'الحلقة 1',
            duration: '124 دقيقة',
            quality: '1080p',
            watchUrl: 'https://cdn.example.com/movie-stream.mp4',
            servers: [
              {
                id: 'ep-srv-1',
                name: 'سيرفر الفيلم',
                mode: 'url',
                url: 'https://cdn.example.com/movie-stream.mp4',
                quality: '1080p',
                speed: 'سريع',
                tag: 'HD',
              },
            ],
          },
        ],
      },
    ],
  });

  const cls = classifyMediaItemSection(wrongMovie);
  assert.equal(cls.mismatchType, 'movie_in_series');
  assert.equal(cls.suggestedKind, 'movie');

  const fixed = applyMediaSectionFix(wrongMovie);
  assert.equal(fixed.kind, 'movie');
  assert.ok(fixed.categories.includes('افلام'));
  assert.ok(fixed.categories.includes('افلام اجنبية'));
  assert.ok(!fixed.categories.some((c) => c.includes('مسلسلات')));
  assert.equal(fixed.seasons?.length, 0);
  // Promoted episode server so watch link is preserved
  assert.equal(fixed.servers.length, 1);
  assert.equal(fixed.servers[0].url, 'https://cdn.example.com/movie-stream.mp4');
});

test('classifyMediaItemSection detects series placed inside movies and mixed categories', () => {
  const wrongSeries = makeMedia({
    id: 'wrong-series-1',
    title: 'مسلسل الحلم العربي',
    englishTitle: 'Arab Dream Series',
    kind: 'movie',
    categories: ['افلام', 'افلام عربية', 'مسلسلات عربية'],
    seasons: [
      {
        seasonNumber: 1,
        label: 'الموسم 01',
        year: '2026',
        episodes: [
          { number: 1, title: 'الحلقة 1', duration: '45 دقيقة', quality: 'HD' },
          { number: 2, title: 'الحلقة 2', duration: '45 دقيقة', quality: 'HD' },
          { number: 3, title: 'الحلقة 3', duration: '45 دقيقة', quality: 'HD' },
        ],
      },
    ],
  });

  const cls = classifyMediaItemSection(wrongSeries);
  assert.equal(cls.mismatchType, 'series_in_movie');
  assert.equal(cls.suggestedKind, 'series');

  const fixed = applyMediaSectionFix(wrongSeries);
  assert.equal(fixed.kind, 'series');
  assert.ok(fixed.categories.includes('مسلسلات'));
  assert.ok(!fixed.categories.some((c) => c.includes('افلام')));

  const mixedOnly = makeMedia({
    id: 'mixed-1',
    title: 'فيلم ليلة هادئة',
    kind: 'movie',
    categories: ['افلام', 'مسلسلات', 'مسلسلات اجنبية'],
  });
  const mixedCls = classifyMediaItemSection(mixedOnly);
  assert.equal(mixedCls.mismatchType, 'mixed_categories');
  assert.deepEqual(
    sanitizeCategoriesForKind(mixedOnly.categories, 'movie', mixedOnly),
    ['افلام', 'افلام اجنبية']
  );

  const audit = runCatalogContentAudit([wrongSeries, mixedOnly]);
  assert.equal(audit.countsByCategory.wrong_section, 2);
});

test('resolveEffectiveTargetKindAndCategories strips opposite section tags on import', () => {
  const resolved = resolveEffectiveTargetKindAndCategories({
    kind: 'series',
    categories: ['مسلسلات', 'مسلسلات اجنبية'],
    targetCategory: 'افلام اجنبية',
    title: 'فيلم الهروب الصامت',
    englishTitle: 'Silent Escape',
    episodesCount: 1,
  });

  assert.equal(resolved.kind, 'movie');
  assert.ok(resolved.categories.includes('افلام اجنبية'));
  assert.ok(resolved.categories.includes('افلام'));
  assert.ok(!resolved.categories.some((c) => c.includes('مسلسلات')));
});

test('server HTML parser keeps movie pages as movie despite sidebar episode widgets', () => {
  const html = `
    <!doctype html>
    <html lang="ar">
      <head>
        <title>مشاهدة فيلم الكنز المخفي 2026 مترجم</title>
        <script type="application/ld+json">
          {"@context":"https://schema.org","@type":"Movie","name":"فيلم الكنز المخفي"}
        </script>
      </head>
      <body>
        <h1>فيلم الكنز المخفي 2026</h1>
        <div class="breadcrumb"><a href="/category/movies">افلام اجنبية</a></div>
        <iframe src="https://vidstream.example.com/embed-abc123.html"></iframe>
        <aside class="sidebar">
          <h3>أحدث الحلقات</h3>
          <a href="https://site.example.com/series-x-ep-1">مسلسل آخر الحلقة 1</a>
          <a href="https://site.example.com/series-x-ep-2">مسلسل آخر الحلقة 2</a>
        </aside>
      </body>
    </html>
  `;
  const parsed = parseHtmlToMediaWithHints(html, 'https://site.example.com/movie/hidden-treasure');
  assert.equal(parsed.media.kind, 'movie');
  assert.equal(parsed.media.seasons.length, 0);
  assert.ok(parsed.media.categories.includes('افلام'));
  assert.ok(!parsed.media.categories.some((c) => c.includes('مسلسلات')));
  assert.equal(
    hasStrongMovieSignals({
      title: parsed.media.title,
      url: 'https://site.example.com/movie/hidden-treasure',
      categories: parsed.media.categories,
    }),
    true
  );
});

test('real view tracking and Trending/Most-Watched sorting puts most opened items first', async () => {
  resetMediaViewCooldownForTests();

  const starterHighFakeViews = makeMedia({
    id: 'starter-high',
    title: 'عمل قديم بمشاهدات افتراضية',
    views: 312000,
    realViews: 0,
  });
  const importedMovieA = makeMedia({
    id: 'imp-movie-a',
    title: 'فيلم تم فتحه 3 مرات',
    views: 3,
    realViews: 3,
  });
  const importedSeriesB = makeMedia({
    id: 'imp-series-b',
    title: 'مسلسل تم فتحه مرة واحدة',
    kind: 'series',
    categories: ['مسلسلات'],
    views: 1,
    realViews: 1,
  });

  const trending = resolveSectionMediaItems(
    [starterHighFakeViews, importedSeriesB, importedMovieA],
    {
      id: 'sec-trending',
      title: 'الأكثر مشاهدة الآن',
      subtitle: '',
      enabled: true,
      source: 'trending',
      limit: 10,
      layout: 'row',
    }
  );
  assert.equal(trending[0].id, 'imp-movie-a');
  assert.equal(trending[1].id, 'imp-series-b');
  assert.equal(trending[2].id, 'starter-high');

  const archiveSorted = filterAndSortCatalog(
    [starterHighFakeViews, importedSeriesB, importedMovieA],
    {
      query: '',
      category: '',
      genre: '',
      year: '',
      country: '',
      language: '',
      quality: '',
      minImdb: 0,
      preset: 'views',
    },
    'views'
  );
  assert.equal(archiveSorted[0].id, 'imp-movie-a');
  assert.equal(compareMediaByRealViews(importedMovieA, importedSeriesB) < 0, true);

  // Cooldown prevents accidental StrictMode double-count within 10s, while distinct items increment cleanly
  const r1 = await recordRealMediaView({ mediaId: 'test-film-99', source: 'open' });
  const r2 = await recordRealMediaView({ mediaId: 'test-film-99', source: 'play' });
  assert.equal(r1.counted, true);
  assert.equal(r2.counted, false);

  const merged = mergeMediaViewsMaps({ 'a': 2, 'b': 5 }, { 'a': 7, 'c': 1 });
  assert.deepEqual(merged, { a: 7, b: 5, c: 1 });
});
