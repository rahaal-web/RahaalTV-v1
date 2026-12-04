import assert from 'node:assert/strict';
import test from 'node:test';
import * as cheerio from 'cheerio';
import {
  BUILTIN_SITE_ADAPTERS,
  BUILTIN_SITE_PRESETS,
  resolveStaticMirrorUrl,
} from '../src/lib/builtinSiteAdapters.ts';
import { loadLocalScraperAdapters, matchAdapterForUrl } from '../src/lib/scraperAdapterUtils.ts';
import {
  decodeFromCharCodeScripts,
  extractArbsdGatewayTarget,
  extractLodynetPostDataServers,
  isCloudflareChallengePage,
  isParkedOrSeizedPage,
  unwrapWrapperStreamUrl,
} from '../src/lib/siteWatchExtractors.ts';
import {
  executeAdapterScrape,
  extractServersWithAdapter,
  loadCachedAdaptersFromDisk,
  resolveActiveAdapterForUrl,
} from '../server/scraperAdapterEngine.ts';
import {
  extractSingleMovieAdvanced,
  validateSafeExternalUrl,
} from '../server/advancedImporterEngine.ts';
import { buildServerImporterDeps, isWebsiteHomepageHtml } from '../server.ts';
import { cleanScrapedItemTitle, isBrandOnlyTitle } from '../src/lib/imageMatching.ts';

test('All 11 streaming sites are registered in built-in presets and server/client adapters', () => {
  assert.equal(BUILTIN_SITE_PRESETS.length, 11);
  assert.equal(BUILTIN_SITE_ADAPTERS.length, 11);

  const serverAdapters = loadCachedAdaptersFromDisk();
  const clientAdapters = loadLocalScraperAdapters();

  const expectedSites: Array<{ userUrl: string; mirrorUrl: string; id: string }> = [
    { userUrl: 'https://wecima.video/watch/sample', mirrorUrl: 'https://wecima.show/watch/sample', id: 'builtin-wecima' },
    { userUrl: 'https://shaiid4u.net/film/sample', mirrorUrl: 'https://shahid4u.cam/film/sample', id: 'builtin-shahid4u' },
    { userUrl: 'https://topcinema.to/movies/sample', mirrorUrl: 'https://topcinemaa.here/movies/sample', id: 'builtin-topcinema' },
    { userUrl: 'https://egydead.life/movie/sample', mirrorUrl: 'https://tv11.egydead.live/movie/sample', id: 'builtin-egydead' },
    { userUrl: 'https://www.arbsd.com/sample', mirrorUrl: 'https://arabseeds.watch/sample', id: 'builtin-arabseed' },
    { userUrl: 'https://anime4up.moe/episode/sample', mirrorUrl: 'https://anime4up.quest/episode/sample', id: 'builtin-anime4up' },
    { userUrl: 'https://my-cima.net/watch/sample', mirrorUrl: 'https://mycima.design/watch/sample', id: 'builtin-mycima' },
    { userUrl: 'https://cimawbas-official.cyou/title/sample', mirrorUrl: 'https://cimawbas.com/title/sample', id: 'builtin-cimawbas' },
    { userUrl: 'https://ddramacafe-tv.sbs/watch.php?vid=1', mirrorUrl: 'https://dramacafe-tv.com/watch.php?vid=1', id: 'builtin-dramacafe' },
    { userUrl: 'https://lodynet.li/sample', mirrorUrl: 'https://lodynet.top/sample', id: 'builtin-lodynet' },
    { userUrl: 'https://www.animeluxe.net/episodes/sample', mirrorUrl: 'https://ww1.animeluxe.com/episodes/sample', id: 'builtin-animeluxe' },
  ];

  for (const item of expectedSites) {
    assert.ok(serverAdapters.some((a) => a.id === item.id), `Missing server adapter ${item.id}`);
    assert.ok(clientAdapters.some((a) => a.id === item.id), `Missing client adapter ${item.id}`);

    const mUser = resolveActiveAdapterForUrl(item.userUrl);
    const mMirror = resolveActiveAdapterForUrl(item.mirrorUrl);
    const cUser = matchAdapterForUrl(item.userUrl, clientAdapters);
    assert.equal(mUser?.id, item.id, `Server adapter mismatch for ${item.userUrl}`);
    assert.equal(mMirror?.id, item.id, `Server mirror mismatch for ${item.mirrorUrl}`);
    assert.equal(cUser?.id, item.id, `Client adapter mismatch for ${item.userUrl}`);
  }
});

test('unwrapWrapperStreamUrl unwraps player.php?url= and rejects dangerous protocols', () => {
  const unwrapped = unwrapWrapperStreamUrl(
    'https://anime4up.quest/player.php?url=https%3A%2F%2Fmorencius.com%2Fv%2Fxsv8ly0pr2jr'
  );
  assert.equal(unwrapped, 'https://morencius.com/v/xsv8ly0pr2jr');

  const unsafe = unwrapWrapperStreamUrl('https://anime4up.quest/player.php?url=javascript%3Aalert(1)');
  assert.equal(unsafe, 'https://anime4up.quest/player.php?url=javascript%3Aalert(1)');
});

test('decodeFromCharCodeScripts decodes MyCima String.fromCharCode obfuscation without eval', () => {
  const snippet = `<iframe src="https://govid.live/embed/`;
  const suffix = `/"></iframe>`;
  const codes1 = Array.from(snippet).map((c) => c.charCodeAt(0)).join(',');
  const codes2 = Array.from(suffix).map((c) => c.charCodeAt(0)).join(',');
  const script = `
    function _s(a){return String.fromCharCode.apply(null,a);}
    var _rid = "120935";
    var _h = _s([${codes1}]) + encodeURIComponent(_rid) + _s([${codes2}]);
  `;
  const decoded = decodeFromCharCodeScripts(script);
  assert.ok(decoded.some((s) => s.includes('https://govid.live/embed/120935/')));
});

test('extractLodynetPostDataServers decodes PostData.ServersWatch base64 and appends PageData tokens', () => {
  const b64Vidlo = Buffer.from('https://vidlo.us/embed-abc.html?t=', 'utf-8').toString('base64');
  const b64Plus1 = Buffer.from('https://plus1.us/e/xyz/', 'utf-8').toString('base64');
  const b64Ok = Buffer.from('https://ok.ru/videoembed/999888', 'utf-8').toString('base64');

  const script = `
    window.PageData = {
      "TokenPlus1": "?token=p1secret",
      "TokenVidlo": "tok999"
    };
    window.PostData = {
      "ServersWatch": [
        {"Id": 73, "Name": "Plus1", "Embed": "${b64Plus1}", "Encrypted": true},
        {"Id": 116413, "Name": "Vidlo", "Embed": "${b64Vidlo}", "Encrypted": true},
        {"Id": 12, "Name": "Ok.ru", "Embed": "${b64Ok}", "Encrypted": true}
      ]
    };
  `;

  const servers = extractLodynetPostDataServers(script);
  assert.equal(servers.length, 3);
  assert.equal(servers[0].url, 'https://plus1.us/e/xyz/?token=p1secret');
  assert.equal(servers[0].name, 'Plus1');
  assert.equal(servers[1].url, 'https://vidlo.us/embed-abc.html?t=tok999');
  assert.equal(servers[2].url, 'https://ok.ru/videoembed/999888');
});

test('extractArbsdGatewayTarget and resolveStaticMirrorUrl handle gateway & rotating mirrors cleanly', () => {
  const gatewayHtml = `
    <html><body>
      <a href="https://www.arbsd.com/">Home</a>
      <a href="https://arabseeds.watch/recently/">Enter Site</a>
    </body></html>
  `;
  assert.equal(
    extractArbsdGatewayTarget(gatewayHtml, 'https://www.arbsd.com/'),
    'https://arabseeds.watch/recently/'
  );
  assert.equal(resolveStaticMirrorUrl('https://lodynet.li/movie-1'), 'https://lodynet.top/movie-1');
  assert.equal(resolveStaticMirrorUrl('https://anime4up.moe/episode/ep-1/'), 'https://anime4up.quest/episode/ep-1/');
  assert.equal(resolveStaticMirrorUrl('https://topcinema.to/series/s1/'), 'https://topcinemaa.here/series/s1/');
  assert.equal(resolveStaticMirrorUrl('https://www.animeluxe.net/episodes/ep-1/'), 'https://ww1.animeluxe.com/episodes/ep-1/');
});

test('SSRF protection rejects loopback and private IP targets cleanly', async () => {
  const deps = buildServerImporterDeps();
  const r1 = await validateSafeExternalUrl('http://127.0.0.1:8080/watch', deps);
  const r2 = await validateSafeExternalUrl('http://192.168.1.50/admin', deps);
  assert.equal(r1.ok, false);
  assert.equal(r2.ok, false);
});

test('Offline E2E extraction works across Shahid4u, EgyDead, WeCima, Anime4Up, MyCima, Lodynet, TopCinema, AnimeLuxe, DramaCafe, and CimaWbas', async () => {
  const deps = buildServerImporterDeps();
  const originalFetch = globalThis.fetch;
  let animeLuxeReceivedBody: unknown = 'INITIAL';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const reqUrl = String(input);
    if (reqUrl.includes('Ajaxat/Single/Server.php')) {
      return new Response('<iframe src="https://okstream.online/embed-tc123.html"></iframe>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      });
    }
    if (reqUrl.includes('/wp-json/mirai-signal/v1/episodes/36014/player/1/resolve')) {
      animeLuxeReceivedBody = init?.body;
      return new Response(
        JSON.stringify({
          mode: 'iframe',
          provider: 'dood.to',
          fallback: { type: 'iframe', url: 'https://dood.to/e/x77mphxyfph3' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return new Response('<html><body><video src="stream.mp4"></video></body></html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
  }) as typeof fetch;

  try {
    // 1. Anime4Up raw HTML with data-stream-url wrapper + quality + label
    const anime4upHtml = `
      <html><head><title>مسلسل Solo Leveling الحلقة 1 - Anime4Up</title></head><body>
        <h1>Solo Leveling الحلقة 1</h1>
        <button class="server-btn" data-stream-url="https://anime4up.quest/player.php?url=https%3A%2F%2Flulustream.com%2Fe%2Fabc123" data-server-label="LuluStream" data-server-quality="1080p">Lulu</button>
        <button class="server-btn" data-stream-url="https://anime4up.quest/player.php?url=https%3A%2F%2Fdood.to%2Fe%2Fdef456" data-server-label="DoodStream" data-server-quality="720p">Dood</button>
      </body></html>
    `;
    const a4Res = await extractSingleMovieAdvanced(
      { url: 'https://anime4up.quest/episode/solo-leveling-1/', rawHtml: anime4upHtml, enrichExternalMetadata: false },
      deps
    );
    assert.equal(a4Res.ok, true);
    if (a4Res.ok) {
      assert.equal(a4Res.movie.servers.length, 2);
      assert.equal(a4Res.movie.servers[0].url, 'https://lulustream.com/e/abc123');
      assert.equal(a4Res.movie.servers[0].quality.toUpperCase(), '1080P');
      assert.ok(a4Res.movie.servers[0].name.includes('LuluStream'));
    }

    // 2. Shahid4u HTML (data-watch)
    const shahidHtml = `
      <html><head><title>فيلم The Batman 2022 مترجم</title></head><body>
        <h1>فيلم The Batman 2022 مترجم</h1>
        <ul class="serversList">
          <li data-watch="https://vidbom.com/embed-sh1.html"><span>Vidbom FHD</span></li>
          <li data-watch="https://uqload.to/embed-sh2.html"><span>Uqload HD</span></li>
        </ul>
      </body></html>
    `;
    const shRes = await extractSingleMovieAdvanced(
      { url: 'https://shaiid4u.net/film/the-batman-2022', rawHtml: shahidHtml, enrichExternalMetadata: false },
      deps
    );
    assert.equal(shRes.ok, true);
    if (shRes.ok) {
      assert.equal(shRes.movie.servers.length, 2);
      assert.equal(shRes.movie.servers[0].url, 'https://vidbom.com/embed-sh1.html');
    }

    // 3. EgyDead HTML (.serversList li[data-link])
    const egydeadHtml = `
      <html><head><title>فيلم Inception 2010</title></head><body>
        <h1>فيلم Inception 2010</h1>
        <div class="serversList">
          <ul>
            <li data-link="https://mixdrop.co/e/ed1"><p>Mixdrop</p></li>
            <li data-link="https://streamtape.com/e/ed2"><p>Streamtape</p></li>
          </ul>
        </div>
      </body></html>
    `;
    const edRes = await extractSingleMovieAdvanced(
      { url: 'https://tv11.egydead.live/movie/inception/', rawHtml: egydeadHtml, enrichExternalMetadata: false },
      deps
    );
    assert.equal(edRes.ok, true);
    if (edRes.ok) {
      assert.equal(edRes.movie.servers.length, 2);
      assert.equal(edRes.movie.servers[1].url, 'https://streamtape.com/e/ed2');
    }

    // 4. WeCima HTML (.WatchServersList li[data-url])
    const wecimaHtml = `
      <html><head><title>فيلم Dune 2024</title></head><body>
        <h1>فيلم Dune 2024</h1>
        <ul class="WatchServersList">
          <li data-url="https://govid.live/embed-wc1/"><strong class="name">GoVid</strong></li>
        </ul>
      </body></html>
    `;
    const wcRes = await extractSingleMovieAdvanced(
      { url: 'https://wecima.video/watch/dune-2024/', rawHtml: wecimaHtml, enrichExternalMetadata: false },
      deps
    );
    assert.equal(wcRes.ok, true);
    if (wcRes.ok) {
      assert.equal(wcRes.movie.servers[0].url, 'https://govid.live/embed-wc1/');
    }

    // 5. TopCinema dynamic POST Ajaxat/Single/Server.php + AnimeLuxe mirai-signal empty POST
    const topCinemaAdapter = resolveActiveAdapterForUrl('https://topcinemaa.here/movies/test-film/')!;
    const tcHtml = `
      <html><head><title>فيلم TopCinema Test</title></head><body>
        <h1>فيلم TopCinema Test</h1>
        <script>var MyAjaxURL = "https://topcinemaa.here/wp-content/themes/movies2023/Ajaxat/";</script>
        <ul class="watch--servers--list">
          <li class="server--item" data-id="98765" data-server="0"><span>OKStream FHD</span></li>
        </ul>
      </body></html>
    `;
    const tcScrape = await executeAdapterScrape({
      url: 'https://topcinemaa.here/movies/test-film/',
      rawHtml: tcHtml,
      adapter: topCinemaAdapter,
      baselineParseFn: deps.parseHtmlToMediaWithHints,
      deepEpisodeCrawl: false,
    });
    assert.equal(tcScrape.ok, true);
    assert.equal(tcScrape.media.servers.length, 1);
    assert.equal(tcScrape.media.servers[0].url, 'https://okstream.online/embed-tc123.html');

    const animeLuxeAdapter = resolveActiveAdapterForUrl('https://ww1.animeluxe.com/episodes/ep-1/')!;
    const alHtml = `
      <html><head><title>الحلقة 1 - AnimeLuxe</title></head><body>
        <h1>الحلقة 1</h1>
        <div data-episode-id="36014">
          <button data-source-index="1">1 dood.to 1080p</button>
        </div>
      </body></html>
    `;
    const alScrape = await executeAdapterScrape({
      url: 'https://ww1.animeluxe.com/episodes/ep-1/',
      rawHtml: alHtml,
      adapter: animeLuxeAdapter,
      baselineParseFn: deps.parseHtmlToMediaWithHints,
      deepEpisodeCrawl: false,
    });
    assert.equal(alScrape.ok, true);
    assert.equal(animeLuxeReceivedBody, undefined);
    assert.equal(alScrape.media.servers.length, 1);
    assert.equal(alScrape.media.servers[0].url, 'https://dood.to/e/x77mphxyfph3');

    // 6. CimaWbas TMDB-only guide detection
    const cimawbasHtml = `
      <html><head><title>CimaWbas - Test Movie</title></head><body>
        <h1>Test Movie 2025</h1>
        <div class="tm-watch">مصادر المشاهدة المتوفرة على JustWatch</div>
      </body></html>
    `;
    const cwRes = await extractSingleMovieAdvanced(
      { url: 'https://cimawbas-official.cyou/title/movie/123', rawHtml: cimawbasHtml, enrichExternalMetadata: false },
      deps
    );
    assert.equal(cwRes.ok, false);
    if (!cwRes.ok) {
      assert.ok(cwRes.error.includes('دليل منصات'));
    }

    // Verify helper diagnostics directly
    assert.equal(isCloudflareChallengePage(403, '<title>Just a moment...</title>'), true);
    assert.equal(
      isParkedOrSeizedPage('<html>ACE alliance4creativity.com</html>', 'https://alliance4creativity.com/').reason,
      'seized'
    );
    // Ensure extractServersWithAdapter extracts without putting TopCinema data-server="0" in ajaxIds
    const $tc = cheerio.load('<li class="server--item" data-id="55" data-server="0"><span>S1</span></li>');
    const tcExt = extractServersWithAdapter($tc, 'https://topcinemaa.here/x', resolveActiveAdapterForUrl('https://topcinemaa.here/x')!);
    assert.equal(tcExt.ajaxIds.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('TopCinema brand header h1 ("توب سينما TopCinema") is ignored in favor of real movie h1 and MYCIMA portal pages are rejected', () => {
  const deps = buildServerImporterDeps();
  const topCinemaBrandHtml = `
    <html>
      <head>
        <title>فيلم The Conjuring Last Rites 2025 مترجم | توب سينما TopCinema</title>
        <meta property="og:title" content="توب سينما TopCinema" />
      </head>
      <body>
        <header class="site-header">
          <div class="logo"><h1>توب سينما TopCinema</h1></div>
        </header>
        <main>
          <article>
            <h1 class="single-title">فيلم The Conjuring Last Rites 2025 مترجم</h1>
          </article>
        </main>
      </body>
    </html>
  `;

  const parsed = deps.parseHtmlToMediaWithHints(
    topCinemaBrandHtml,
    'https://topcinemaa.here/movies/the-conjuring-last-rites/'
  );
  assert.equal(isBrandOnlyTitle('توب سينما TopCinema', 'https://topcinemaa.here/x'), true);
  assert.equal(cleanScrapedItemTitle('توب سينما TopCinema', 'https://topcinemaa.here/x'), '');
  assert.ok(parsed.media.title.includes('Conjuring'), `Expected real title, got: ${parsed.media.title}`);
  assert.equal(parsed.media.englishTitle, 'The Conjuring Last Rites');

  const mycimaPortalHtml = `
    <html>
      <head><title>أفلام أجنبية | ماي سيما MYCIMA</title></head>
      <body>
        <header><nav><a href="/movies">افلام ماي سيما</a><a href="/series">مسلسلات ماي سيما</a></nav></header>
        <aside><a href="/club">دخول نادي السيما</a><div>شائع في ماي سيما</div></aside>
        <a href="/1">1</a><a href="/2">2</a><a href="/3">3</a><a href="/4">4</a>
        <a href="/5">5</a><a href="/6">6</a><a href="/7">7</a><a href="/8">8</a>
      </body>
    </html>
  `;
  assert.equal(isWebsiteHomepageHtml('https://govid.xyz/embed-fake.html', mycimaPortalHtml), true);
});
