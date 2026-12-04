import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  findSourceIndexDuplicate,
  isArchiveOrListingRootUrl,
  loadSourceIndex,
  reconcileJobDuplicatesWithActiveCatalog,
  removeSourceIndexEntriesByMediaIds,
  saveSourceIndexEntries,
  syncSourceIndexWithActiveCatalog,
  getPaginatedJobItems,
  deleteImporterJob,
} from '../server/advancedImporterEngine.ts';
import { buildServerImporterDeps } from '../server.ts';
import {
  buildCatalogLookupMaps,
  detectMovieDuplicate,
} from '../src/lib/importerDedup.ts';
import {
  fetchSourceIndexBrowser,
  registerSourceIndexEntriesBrowser,
  removeSourceIndexEntriesByMediaIdsBrowser,
  syncSourceIndexWithActiveCatalogBrowser,
} from '../src/lib/browserAdvancedImporter.ts';
import {
  cleanScrapedItemTitle,
  extractCleanEnglishTitleCandidate,
  isBrandOnlyTitle,
} from '../src/lib/imageMatching.ts';
import { BUILTIN_SITE_ADAPTERS, BUILTIN_SITE_PRESETS } from '../src/lib/builtinSiteAdapters.ts';
import type { AdvancedImportedMovie } from '../src/types/advancedImporter.ts';

const IMPORTER_DIR = path.resolve(process.cwd(), 'data', 'advanced-importer');
const SOURCE_INDEX_PATH = path.join(IMPORTER_DIR, 'source-index.json');

test('deleted catalog items are removed from source-index and stop triggering duplicate detection', () => {
  const hadBackup = fs.existsSync(SOURCE_INDEX_PATH);
  const backupRaw = hadBackup ? fs.readFileSync(SOURCE_INDEX_PATH, 'utf8') : null;

  try {
    const testUrl = 'https://arabseeds.watch/movie-test-reimport-2026/';
    const testId = 'imp-test-reimport-2026-deadbeef';
    saveSourceIndexEntries([
      {
        mediaId: testId,
        sourceUrl: testUrl,
        canonicalUrl: testUrl,
        externalId: '998877',
        imdbId: 'tt9988771',
        title: 'فيلم تجريبي',
        englishTitle: 'Test Reimport Movie',
        year: '2026',
        updatedAt: Date.now(),
      },
    ]);

    assert.equal(findSourceIndexDuplicate(testUrl)?.mediaId, testId);

    // Active catalog set filtering catches deleted items immediately
    const activeSetMissing = new Set<string>(['other-movie-id']);
    assert.equal(findSourceIndexDuplicate(testUrl, '998877', 'tt9988771', activeSetMissing), null);

    // Explicit delete by mediaIds clears the entry
    const removed = removeSourceIndexEntriesByMediaIds([testId]);
    assert.equal(removed >= 1, true);
    assert.equal(findSourceIndexDuplicate(testUrl), null);

    // Full catalog sync when catalog has 0 movies (all ~2,000 deleted) clears stale entries
    saveSourceIndexEntries([
      {
        mediaId: 'imp-bulk-deleted-1',
        sourceUrl: 'https://topcinemaa.here/film-one/',
        canonicalUrl: 'https://topcinemaa.here/film-one/',
        title: 'فيلم محذوف 1',
        year: '2025',
        updatedAt: Date.now(),
      },
    ]);
    const syncRes = syncSourceIndexWithActiveCatalog([]);
    assert.equal(syncRes.removed >= 1, true);
    assert.equal(syncRes.remaining, 0);
    assert.equal(findSourceIndexDuplicate('https://topcinemaa.here/film-one/'), null);
  } finally {
    fs.mkdirSync(IMPORTER_DIR, { recursive: true });
    if (hadBackup && backupRaw !== null) {
      fs.writeFileSync(SOURCE_INDEX_PATH, backupRaw, 'utf8');
    } else if (fs.existsSync(SOURCE_INDEX_PATH)) {
      fs.unlinkSync(SOURCE_INDEX_PATH);
    }
    // Reload cache to match restored disk state
    loadSourceIndex();
  }
});

test('reconcileJobDuplicatesWithActiveCatalog flips deleted catalog items from duplicate back to ready', () => {
  const hadBackup = fs.existsSync(SOURCE_INDEX_PATH);
  const backupRaw = hadBackup ? fs.readFileSync(SOURCE_INDEX_PATH, 'utf8') : null;
  const jobId = `imp_reconcile_${Date.now()}`;
  const jobDir = path.join(IMPORTER_DIR, jobId);

  try {
    fs.mkdirSync(jobDir, { recursive: true });
    const summary = {
      id: jobId,
      siteTitle: 'arabseeds.watch',
      sourceUrl: 'https://arabseeds.watch/recently/',
      discoveryStrategy: 'AUTO',
      status: 'completed',
      discoveryPhase: 'done',
      config: {
        sourceUrl: 'https://arabseeds.watch/recently/',
        sectionUrls: [],
        discoveryMode: 'auto',
        maxItems: 50,
        concurrency: 2,
        delayMs: 50,
        batchSize: 25,
        duplicateMode: 'skip',
        targetCategory: '',
        useAdapters: true,
        enrichExternalMetadata: false,
      },
      stats: {
        discovered: 2,
        queued: 0,
        processed: 2,
        fetched: 2,
        saved: 0,
        failed: 0,
        duplicates: 2,
        excluded: 0,
        removedNoServers: 0,
        activeElapsedMs: 1000,
        itemsPerMinute: 120,
        etaSeconds: 0,
        progressPercent: 100,
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      logs: [],
    };

    const rec1 = {
      seq: 1,
      itemKey: 'movie-deleted-1',
      sourceUrl: 'https://arabseeds.watch/film-deleted-1/',
      status: 'duplicate',
      duplicateMatchId: 'catalog-deleted-1',
      duplicateReason: 'تطابق مع عنصر محفوظ مسبقاً',
      fetchedAt: Date.now(),
      movie: {
        id: 'movie-deleted-1',
        externalId: '101',
        slug: 'film-deleted-1',
        imdbId: '',
        sourceUrl: 'https://arabseeds.watch/film-deleted-1/',
        sourceDomain: 'arabseeds.watch',
        title: 'فيلم محذوف 1',
        englishTitle: 'Deleted Movie One',
        story: '',
        tagline: '',
        year: '2026',
        releaseDate: '2026',
        kind: 'movie',
        categories: ['افلام اجنبية'],
        genres: ['اكشن'],
        tags: [],
        duration: '120 دقيقة',
        imdb: 7.2,
        votes: '1,000',
        country: 'أمريكا',
        language: 'مترجم',
        quality: 'WEB-DL',
        poster: '',
        backdrop: '',
        trailerUrl: '',
        directors: [],
        cast: [],
        servers: [{ id: 's1', name: 'سيرفر 1', mode: 'url', url: 'https://cdn.example.com/1', quality: 'HD', speed: 'سريع', tag: 'HD' }],
        downloads: [],
      },
    };

    const rec2 = {
      ...rec1,
      seq: 2,
      itemKey: 'movie-still-present-2',
      sourceUrl: 'https://arabseeds.watch/film-present-2/',
      duplicateMatchId: 'catalog-present-2',
      movie: {
        ...rec1.movie,
        id: 'movie-still-present-2',
        slug: 'film-present-2',
        sourceUrl: 'https://arabseeds.watch/film-present-2/',
        title: 'فيلم موجود 2',
        englishTitle: 'Present Movie Two',
      },
    };

    fs.writeFileSync(path.join(jobDir, 'job.json'), JSON.stringify(summary, null, 2), 'utf8');
    fs.writeFileSync(path.join(jobDir, 'urls.ndjson'), '', 'utf8');
    fs.writeFileSync(
      path.join(jobDir, 'results.ndjson'),
      `${JSON.stringify(rec1)}\n${JSON.stringify(rec2)}\n`,
      'utf8'
    );
    fs.writeFileSync(path.join(jobDir, 'status-map.json'), '{}', 'utf8');

    const res = reconcileJobDuplicatesWithActiveCatalog(jobId, ['catalog-present-2']);
    assert.equal(res.ok, true);
    assert.equal(res.updatedCount, 1);
    assert.equal(res.job?.stats.duplicates, 1);

    const paginated = getPaginatedJobItems({ jobId, page: 1, pageSize: 25, status: 'all' });
    assert.ok(paginated);
    assert.equal(paginated.counts.ready, 1);
    assert.equal(paginated.counts.duplicate, 1);
    const updatedRec1 = paginated.items.find((x) => x.seq === 1);
    assert.equal(updatedRec1?.status, 'ready');
    assert.equal(updatedRec1?.duplicateMatchId, undefined);
  } finally {
    deleteImporterJob(jobId);
    if (fs.existsSync(jobDir)) {
      fs.rmSync(jobDir, { recursive: true, force: true });
    }
    if (hadBackup && backupRaw !== null) {
      fs.writeFileSync(SOURCE_INDEX_PATH, backupRaw, 'utf8');
    } else if (fs.existsSync(SOURCE_INDEX_PATH)) {
      fs.unlinkSync(SOURCE_INDEX_PATH);
    }
    loadSourceIndex();
  }
});

test('client detectMovieDuplicate ignores stale sourceIndex entries absent from active catalog', () => {
  const movie: AdvancedImportedMovie = {
    id: 'imp-sample-2026-1234abcd',
    externalId: '555',
    slug: 'sample-2026',
    imdbId: 'tt1234567',
    sourceUrl: 'https://topcinemaa.here/sample-2026/',
    sourceDomain: 'topcinemaa.here',
    title: 'فيلم تجريبي',
    englishTitle: 'Sample Movie',
    story: 'قصة',
    tagline: 'قصة',
    year: '2026',
    releaseDate: '2026',
    kind: 'movie',
    categories: ['افلام اجنبية'],
    genres: ['دراما'],
    tags: [],
    duration: '110 دقيقة',
    imdb: 7.4,
    votes: '2,000',
    country: 'أمريكا',
    language: 'مترجم',
    quality: 'HD',
    poster: '',
    backdrop: '',
    trailerUrl: '',
    directors: [],
    cast: [],
    servers: [],
    downloads: [],
  };

  const staleIndex = {
    'https://topcinemaa.here/sample-2026': {
      mediaId: 'imp-sample-2026-1234abcd',
      sourceUrl: 'https://topcinemaa.here/sample-2026/',
      canonicalUrl: 'https://topcinemaa.here/sample-2026',
      imdbId: 'tt1234567',
      title: 'فيلم تجريبي',
      year: '2026',
      updatedAt: Date.now(),
    },
  };

  const mapsWhenDeleted = buildCatalogLookupMaps([], staleIndex);
  assert.equal(detectMovieDuplicate(movie, mapsWhenDeleted), null);
});

test('TopCinema and ArabSeed HTML title extraction ignores site logo H1, handles content attributes, and never leaks URL tokens into englishTitle', () => {
  const deps = buildServerImporterDeps();

  // TopCinema case: .Logo--Area has h1 brand name, itemprop="name" has whitespace text + content attr
  const topCinemaHtml = `
    <!doctype html>
    <html>
      <head>
        <title>توب سينما TopCinema</title>
      </head>
      <body>
        <header>
          <a class="Logo--Area" href="/"><h1>TopCinema توب سينما</h1></a>
        </header>
        <main class="MasterSingleMeta">
          <h1 itemprop="name" content="فيلم The Beekeeper 2024 مترجم اون لاين"> </h1>
          <div class="watch--servers--list">
            <li class="server--item" data-embed-url="https://vid.example.com/embed/1"><span>سيرفر 1</span></li>
          </div>
        </main>
      </body>
    </html>
  `;
  const { media: tcMedia } = deps.parseHtmlToMediaWithHints(
    topCinemaHtml,
    'https://topcinemaa.here/%d9%81%d9%8a%d9%84%d9%85-the-beekeeper-2024-%d9%85%d8%aa%d8%b1%d8%ac%d9%85/'
  );
  assert.equal(isBrandOnlyTitle(tcMedia.title, 'https://topcinemaa.here/'), false);
  assert.match(tcMedia.title, /The Beekeeper/i);
  assert.equal(tcMedia.englishTitle, 'The Beekeeper');

  // ArabSeed case: dotted acronym C.O.G. and no https: arabseeds leak
  const arabSeedHtml = `
    <!doctype html>
    <html>
      <head>
        <title>فيلم C.O.G. 2026 مترجم اون لاين - عرب سيد</title>
      </head>
      <body>
        <header class="site-header"><div class="logo">عرب سيد ArabSeed</div></header>
        <main>
          <h1 class="post__name">فيلم C.O.G. 2026 مترجم اون لاين</h1>
        </main>
      </body>
    </html>
  `;
  const { media: asMedia } = deps.parseHtmlToMediaWithHints(
    arabSeedHtml,
    'https://arabseeds.watch/film-c-o-g-2026/'
  );
  assert.match(asMedia.title, /C\.O\.G\./i);
  assert.match(asMedia.englishTitle || '', /^C\.O\.G\.?$/i);

  // Arabic-only title must not turn source URL domain into englishTitle
  assert.equal(
    extractCleanEnglishTitleCandidate('https://arabseeds.watch/film-test فيلم البحث عن منفذ'),
    ''
  );
  assert.equal(
    cleanScrapedItemTitle('فيلم البحث عن منفذ 2025 - عرب سيد ArabSeeds', 'https://arabseeds.watch/'),
    'فيلم البحث عن منفذ 2025'
  );

  // <article><header><h1 class="entry-title"> must be preserved while outer site header is ignored
  const articleHeaderHtml = `
    <!doctype html>
    <html>
      <head><title>موقع السينما</title></head>
      <body>
        <header class="top-header"><h1>MySite Brand</h1></header>
        <article>
          <header><h1 class="entry-title">فيلم Gladiator II 2024 مترجم</h1></header>
        </article>
      </body>
    </html>
  `;
  const { media: artMedia } = deps.parseHtmlToMediaWithHints(
    articleHeaderHtml,
    'https://example.org/gladiator-ii-2024/'
  );
  assert.match(artMedia.title, /Gladiator II/i);
  assert.equal(artMedia.englishTitle, 'Gladiator II');
});

test('listing extraction picks titles from .Title, .post__name, and img[alt] across presets', () => {
  const deps = buildServerImporterDeps();
  const topCinemaAdapter = BUILTIN_SITE_ADAPTERS.find((a) => a.id === 'builtin-topcinema') || null;
  const listingHtml = `
    <html>
      <body>
        <div class="Small--Box">
          <a href="https://topcinemaa.here/film-inside-out-2-2024/">
            <img src="https://cdn.example.com/poster1.jpg" alt="فيلم Inside Out 2 2024 مدبلج" />
            <h3 class="Title">فيلم Inside Out 2 2024 مدبلج</h3>
          </a>
        </div>
        <div class="Small--Box">
          <a href="https://topcinemaa.here/film-dune-part-two-2024/">
            <img src="https://cdn.example.com/poster2.jpg" alt="فيلم Dune Part Two 2024 مترجم" />
          </a>
        </div>
      </body>
    </html>
  `;

  const listing = deps.extractListingWithOptionalAdapter(
    listingHtml,
    'https://topcinemaa.here/movies/',
    topCinemaAdapter
  );
  assert.equal(listing.cards.length, 2);
  assert.match(listing.cards[0].title, /Inside Out 2/i);
  assert.match(listing.cards[1].title, /Dune Part Two/i);

  assert.equal(isArchiveOrListingRootUrl('https://topcinemaa.here/movies/'), true);
  assert.equal(isArchiveOrListingRootUrl('https://arabseeds.watch/recently/'), true);
  assert.equal(isArchiveOrListingRootUrl('https://topcinemaa.here/film-dune-2024/'), false);

  const anime4upPreset = BUILTIN_SITE_PRESETS.find((p) => p.id === 'anime4up');
  assert.equal(anime4upPreset?.bulkSampleUrl, 'https://anime4up.quest/');
});

test('browser source-index removal and active catalog sync clear deleted entries cleanly', () => {
  const prevStorage = (globalThis as Record<string, unknown>).localStorage;
  const memStore = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
    setItem: (k: string, v: string) => {
      memStore.set(k, String(v));
    },
    removeItem: (k: string) => {
      memStore.delete(k);
    },
    clear: () => memStore.clear(),
  };

  try {
    registerSourceIndexEntriesBrowser([
      {
        mediaId: 'm1',
        sourceUrl: 'https://topcinemaa.here/film-1/',
        canonicalUrl: 'https://topcinemaa.here/film-1',
        title: 'فيلم 1',
        year: '2026',
        updatedAt: Date.now(),
      },
      {
        mediaId: 'm2',
        sourceUrl: 'https://arabseeds.watch/film-2/',
        canonicalUrl: 'https://arabseeds.watch/film-2',
        title: 'فيلم 2',
        year: '2026',
        updatedAt: Date.now(),
      },
    ]);
    assert.equal(Object.keys(fetchSourceIndexBrowser()).length, 2);

    const removed = removeSourceIndexEntriesByMediaIdsBrowser(['m1']);
    assert.equal(removed, 1);
    assert.equal(Object.keys(fetchSourceIndexBrowser()).length, 1);

    const synced = syncSourceIndexWithActiveCatalogBrowser([]);
    assert.equal(synced.removed, 1);
    assert.equal(synced.remaining, 0);
    assert.equal(Object.keys(fetchSourceIndexBrowser()).length, 0);
  } finally {
    if (prevStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      (globalThis as Record<string, unknown>).localStorage = prevStorage;
    }
  }
});
