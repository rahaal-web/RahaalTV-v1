import type { ScraperAdapter } from '../types/scraperAdapter.ts';

function extractNormalizedHost(rawUrlOrDomain: string): string {
  const input = String(rawUrlOrDomain || '').trim();
  if (!input) return '';
  let host = '';
  if (/^https?:\/\//i.test(input)) {
    try {
      host = new URL(input).hostname;
    } catch {
      host = input;
    }
  } else if (input.includes('/')) {
    try {
      host = new URL(`https://${input}`).hostname;
    } catch {
      host = input.split('/')[0];
    }
  } else {
    host = input;
  }
  return host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/:\d+$/, '')
    .replace(/[^a-z0-9.\-]/g, '')
    .slice(0, 160);
}

export type BuiltinSiteSupportStatus =
  | 'ready'
  | 'ready_mirror'
  | 'ready_gateway'
  | 'cloudflare'
  | 'guide_only'
  | 'seized';

export interface BuiltinSitePreset {
  id: string;
  name: string;
  userUrl: string;
  activeOrigin: string;
  fallbackMirrors: string[];
  singleSampleUrl: string;
  bulkSampleUrl: string;
  status: BuiltinSiteSupportStatus;
  statusLabel: string;
  notes: string;
  adapterId: string;
}

export const BUILTIN_SITE_PRESETS: BuiltinSitePreset[] = [
  {
    id: 'topcinema',
    name: 'TopCinema',
    userUrl: 'https://topcinema.to/',
    activeOrigin: 'https://topcinemaa.here',
    fallbackMirrors: ['https://topcinemaa.here/', 'https://topcinema.to/'],
    singleSampleUrl: 'https://topcinemaa.here/movies/',
    bulkSampleUrl: 'https://topcinemaa.here/',
    status: 'ready_mirror',
    statusLabel: 'يعمل مباشر (تحويل للمرآة النشطة)',
    notes: 'يدعم استخراج كافة سيرفرات Ajaxat/Single/Server.php والمواسم والحلقات.',
    adapterId: 'builtin-topcinema',
  },
  {
    id: 'ddramacafe',
    name: 'DramaCafe',
    userUrl: 'https://ddramacafe-tv.sbs/',
    activeOrigin: 'https://ddramacafe-tv.sbs',
    fallbackMirrors: ['https://ddramacafe-tv.sbs/'],
    singleSampleUrl: 'https://ddramacafe-tv.sbs/',
    bulkSampleUrl: 'https://ddramacafe-tv.sbs/',
    status: 'ready',
    statusLabel: 'يعمل مباشر (كامل)',
    notes: 'يدعم تتبع watch.php -> play.php واستخراج كافة سيرفرات WatchList.',
    adapterId: 'builtin-dramacafe',
  },
  {
    id: 'arabseed',
    name: 'ArabSeed',
    userUrl: 'https://www.arbsd.com/',
    activeOrigin: 'https://arabseeds.watch',
    fallbackMirrors: ['https://arabseeds.watch/', 'https://www.arbsd.com/'],
    singleSampleUrl: 'https://arabseeds.watch/recently/',
    bulkSampleUrl: 'https://arabseeds.watch/recently/',
    status: 'ready_gateway',
    statusLabel: 'يعمل عبر بوابة التحويل',
    notes: 'يتجاوز بوابة arbsd.com -> arbsd.net -> arabseeds.watch ويجلب صفحة /watch/ والسيرفرات.',
    adapterId: 'builtin-arabseed',
  },
  {
    id: 'anime4up',
    name: 'Anime4Up',
    userUrl: 'https://anime4up.moe/',
    activeOrigin: 'https://anime4up.quest',
    fallbackMirrors: ['https://anime4up.quest/', 'https://anime4up.xyz/', 'https://anime4up.bond/'],
    singleSampleUrl: 'https://anime4up.quest/',
    bulkSampleUrl: 'https://anime4up.quest/episode/',
    status: 'ready_mirror',
    statusLabel: 'يعمل مباشر (مرآة نشطة)',
    notes: 'يحول anime4up.moe المتوقف إلى anime4up.quest ويفك تغليف player.php?url= لكل الجودات.',
    adapterId: 'builtin-anime4up',
  },
  {
    id: 'lodynet',
    name: 'Lodynet',
    userUrl: 'https://lodynet.li/',
    activeOrigin: 'https://lodynet.top',
    fallbackMirrors: ['https://lodynet.top/', 'https://www.lodynet.life/', 'https://lody.ink/'],
    singleSampleUrl: 'https://lodynet.top/',
    bulkSampleUrl: 'https://lodynet.top/',
    status: 'ready_mirror',
    statusLabel: 'يعمل مباشر (مرآة نشطة)',
    notes: 'يفك تشفير مصفوفة PostData.ServersWatch ورموز TokenPlus1/TokenVidlo تلقائياً.',
    adapterId: 'builtin-lodynet',
  },
  {
    id: 'animeluxe',
    name: 'AnimeLuxe',
    userUrl: 'https://www.animeluxe.net/',
    activeOrigin: 'https://ww1.animeluxe.com',
    fallbackMirrors: ['https://ww1.animeluxe.com/', 'https://www.animeluxe.net/'],
    singleSampleUrl: 'https://ww1.animeluxe.com/episodes/',
    bulkSampleUrl: 'https://ww1.animeluxe.com/episodes/',
    status: 'ready_mirror',
    statusLabel: 'يعمل مباشر (مرآة نشطة)',
    notes: 'يستخرج السيرفرات عبر واجهة mirai-signal/v1/.../resolve لكل السيرفرات والجودات.',
    adapterId: 'builtin-animeluxe',
  },
  {
    id: 'mycima',
    name: 'My-Cima',
    userUrl: 'https://my-cima.net/',
    activeOrigin: 'https://mycima.design',
    fallbackMirrors: ['https://mycima.design/', 'https://my-cima.net/'],
    singleSampleUrl: 'https://mycima.design/',
    bulkSampleUrl: 'https://mycima.design/',
    status: 'ready_mirror',
    statusLabel: 'يعمل عبر مرآة mycima.design',
    notes: 'يفك تشفير مشغلات String.fromCharCode المضمنة مع تمرير Referer الصحيح.',
    adapterId: 'builtin-mycima',
  },
  {
    id: 'shahid4u',
    name: 'Shahid4u',
    userUrl: 'https://shaiid4u.net/',
    activeOrigin: 'https://shaiid4u.net',
    fallbackMirrors: ['https://shaiid4u.net/'],
    singleSampleUrl: 'https://shaiid4u.net/',
    bulkSampleUrl: 'https://shaiid4u.net/',
    status: 'cloudflare',
    statusLabel: 'محمي بـ Cloudflare (HTML / Worker)',
    notes: 'النطاق محجوب بـ Cloudflare WAF — يدعم محدداته بالكامل عند لصق HTML أو عبر Cloudflare Worker.',
    adapterId: 'builtin-shahid4u',
  },
  {
    id: 'egydead',
    name: 'EgyDead',
    userUrl: 'https://egydead.life/',
    activeOrigin: 'https://tv11.egydead.live',
    fallbackMirrors: ['https://tv11.egydead.live/', 'https://egydead.life/'],
    singleSampleUrl: 'https://tv11.egydead.live/',
    bulkSampleUrl: 'https://tv11.egydead.live/',
    status: 'cloudflare',
    statusLabel: 'محمي بـ Cloudflare (HTML / Worker)',
    notes: 'الموقع محمي بتحدي Cloudflare — يدعم محدداته وسيرفراته عند لصق HTML أو عبر Worker.',
    adapterId: 'builtin-egydead',
  },
  {
    id: 'wecima',
    name: 'WeCima',
    userUrl: 'https://wecima.video/',
    activeOrigin: 'https://wecima.video',
    fallbackMirrors: ['https://wecima.video/'],
    singleSampleUrl: 'https://wecima.video/',
    bulkSampleUrl: 'https://wecima.video/',
    status: 'seized',
    statusLabel: 'النطاق مصادَر (يدعم HTML لمرايا WeCima)',
    notes: 'نطاق wecima.video يُعيد التوجيه لإشعار مصادرة رسمي؛ محول WeCima جاهز لأي مرآة فعالة أو كود HTML.',
    adapterId: 'builtin-wecima',
  },
  {
    id: 'cimawbas',
    name: 'CimaWbas',
    userUrl: 'https://cimawbas-official.cyou/',
    activeOrigin: 'https://cimawbas-official.cyou',
    fallbackMirrors: ['https://cimawbas-official.cyou/'],
    singleSampleUrl: 'https://cimawbas-official.cyou/',
    bulkSampleUrl: 'https://cimawbas-official.cyou/',
    status: 'guide_only',
    statusLabel: 'دليل عرض بدون مشغلات مدمجة',
    notes: 'الموقع الرسمي يعرض بيانات TMDB وروابط دليل منصات فقط بدون سيرفرات فيديو؛ المحول يدعم قوالب CimaWbas التقليدية عند توفرها.',
    adapterId: 'builtin-cimawbas',
  },
];

const RAW_BUILTIN_ADAPTERS: ScraperAdapter[] = [
  {
    id: 'builtin-topcinema',
    name: 'TopCinema',
    domain: 'topcinema.to',
    domainAliases: ['topcinemaa.here', 'topcinema.cam', 'topcinema.tube', 'web.topcinema.top'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://topcinemaa.here/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/series/|/مسلسل-',
      movieUrlPattern: '/movies/|/فيلم-',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a.watch[href], a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a.download[href], a[href*="/download/"]',
    },
    episodeRules: {
      containerSelector: '.row, .episodes-list, .Small--Box',
      linkSelector: 'a[href]',
      seasonTabSelector: '.Small--Box.Season a, .SeasonsList a',
      seasonPanelSelector: '.row, .SeasonsEpisodes',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.watch--servers--list li.server--item, .watch--servers--list li, iframe[src]',
      urlAttributes: ['data-embed-url', 'data-embed', 'data-src', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '/wp-content/themes/movies2023/Ajaxat/Single/Server.php',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-server',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.page-numbers a, .pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.Small--Box, .Box--Item, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 180,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-topcinema',
      notes: 'يدعم جلب سيرفرات Ajaxat/Single/Server.php وصفحة /watch/.',
    },
  },
  {
    id: 'builtin-dramacafe',
    name: 'DramaCafe',
    domain: 'ddramacafe-tv.sbs',
    domainAliases: ['dramacafe-tv.com', 'dramacafe.sbs'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://ddramacafe-tv.sbs/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: 'category\\.php|playlist',
      movieUrlPattern: 'watch\\.php\\?vid=',
      episodeUrlPattern: 'watch\\.php\\?vid=|play\\.php\\?vid=',
      watchSubpageSelector: 'a.xtgo[href*="play.php"], a[href*="play.php?vid="]',
      watchSubpageUrlPattern: 'play\\.php\\?vid=',
      downloadSubpageSelector: 'a[href*="download.php"]',
    },
    episodeRules: {
      containerSelector: '.pm-ul-playlist, .tabcontent, .episodes-list, .pm-video-playlist',
      linkSelector: 'a[href*="watch.php?vid="]',
      seasonTabSelector: '.tablinks, .seasons-sec > li',
      seasonPanelSelector: '.tabcontent',
      selectSeasonSelector: 'select#mobileselect',
      selectEpisodeOptionSelector: 'select.episodeoption option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'vid',
      preserveMultiSeason: true,
      maxEpisodes: 150,
    },
    serverRules: {
      itemSelector: '.WatchList li[data-embed-url], .WatchList li, iframe[src]',
      urlAttributes: ['data-embed-url', 'data-embed', 'data-url', 'data-src', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-embed-id',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a[rel="next"]',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.pm-li-video, .pm-video-thumb, article',
      listingLinkSelector: 'a[href*="watch.php?vid="], a[href]',
    },
    siteSettings: {
      requestDelayMs: 150,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'phpmelody-dramacafe',
      notes: 'PHP Melody CMS مع قوائم WatchList في play.php.',
    },
  },
  {
    id: 'builtin-arabseed',
    name: 'ArabSeed',
    domain: 'arabseeds.watch',
    domainAliases: ['arbsd.com', 'arbsd.net', 'arabseed.ink', 'arabseed.show', 'asd.homes'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://arabseeds.watch/recently/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/series/|/selary/',
      movieUrlPattern: '/movies/|/فيلم-',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a.watch__btn[href], a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a.download__btn[href], a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.episodes__list, ul.episodes-list, .SeasonsList, .TabE',
      linkSelector: 'a[href]',
      seasonTabSelector: '.seasons__list li, .TabS li, [data-season]',
      seasonPanelSelector: '.episodes__list, .tabcontent',
      selectSeasonSelector: 'select.TabS',
      selectEpisodeOptionSelector: 'select.TabE option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'post',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: 'li.server-item[data-src], .watch__servers li[data-src], .servers__list li, iframe[src]',
      urlAttributes: ['data-src', 'data-embed-url', 'data-embed', 'data-url', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-server',
      maxServersPerEpisode: 30,
    },
    navigationRules: {
      paginationSelector: '.pagination a, .page-numbers a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.movie__block, .BoxItem, ul.blocks-list li, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 200,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-arabseed',
      notes: 'تجاوز بوابة arbsd.com التلقائي واستخراج li.server-item[data-src] من صفحة /watch/.',
    },
  },
  {
    id: 'builtin-anime4up',
    name: 'Anime4Up',
    domain: 'anime4up.quest',
    domainAliases: ['anime4up.moe', 'anime4up.xyz', 'anime4up.bond', 'anime4up.cam'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://anime4up.quest/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/anime/',
      movieUrlPattern: '/anime-movie/|فيلم',
      episodeUrlPattern: '/episode/',
      watchSubpageSelector: 'a.watch[href], a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.episodes-list, .all-episodes-list, #DivEpisodesList',
      linkSelector: 'a[href*="/episode/"]',
      seasonTabSelector: '.seasons-list a',
      seasonPanelSelector: '.episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'episode',
      preserveMultiSeason: true,
      maxEpisodes: 200,
    },
    serverRules: {
      itemSelector: 'button.server-btn[data-stream-url], .server-btn[data-stream-url], .watch-servers button, ul#episode-servers li a, iframe#player-iframe',
      urlAttributes: ['data-stream-url', 'data-embed-url', 'data-embed', 'data-url', 'data-src', 'src', 'href'],
      nameSelector: '[data-server-label], .server-name, span',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-server-id',
      maxServersPerEpisode: 30,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.anime-card, .episode-card, .episodes-card, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 180,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-anime4up',
      notes: 'فك تغليف player.php?url= وإظهار كافة جودات data-stream-url.',
    },
  },
  {
    id: 'builtin-lodynet',
    name: 'Lodynet',
    domain: 'lodynet.top',
    domainAliases: ['lodynet.li', 'lodynet.life', 'lody.ink', 'lodynet.com'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://lodynet.top/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/مسلسل-|/category/',
      movieUrlPattern: '/فيلم-',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.AreaEpisodes, .EpisodesList, .ItemPinnedField, .episodes-list',
      linkSelector: 'a[href]',
      seasonTabSelector: '.SeasonsList a',
      seasonPanelSelector: '.AreaEpisodes, .episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.ServersList li, ul.servers li, iframe[src]',
      urlAttributes: ['data-embed-url', 'data-embed', 'data-url', 'data-src', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-id',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, .nav-links a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.AreaNewlyField .ItemPinnedField, .ItemPinnedField, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 180,
      verifyMode: 'relaxed_headers',
      refererMode: 'origin',
      cmsFingerprint: 'lodynet-custom',
      notes: 'يدعم استخراج PostData.ServersWatch وفك base64 + PageData tokens.',
    },
  },
  {
    id: 'builtin-animeluxe',
    name: 'AnimeLuxe',
    domain: 'ww1.animeluxe.com',
    domainAliases: ['animeluxe.net', 'animeluxe.com', 'animeluxe.org'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://ww1.animeluxe.com/episodes/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/anime/',
      movieUrlPattern: '/movie/',
      episodeUrlPattern: '/episodes/',
      watchSubpageSelector: 'a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.signal-episode-list, .episodes-list, [data-episode-list]',
      linkSelector: 'a[href*="/episodes/"]',
      seasonTabSelector: '.seasons-list a',
      seasonPanelSelector: '.episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'episode',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.signal-server-list button[data-player-source], button[data-source-index], iframe[src]',
      urlAttributes: ['data-embed-url', 'data-url', 'data-src', 'src'],
      nameSelector: '.signal-server-name, span',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '/wp-json/mirai-signal/v1/episodes/{episodeId}/player/{index}/resolve',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-source-index',
      maxServersPerEpisode: 20,
    },
    navigationRules: {
      paginationSelector: '.pagination a, .nav-links a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.signal-card, article, .episode-card',
      listingLinkSelector: 'a[href*="/episodes/"], a[href*="/anime/"], a[href]',
    },
    siteSettings: {
      requestDelayMs: 200,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-mirai-signal',
      notes: 'يستدعي REST API mirai-signal/v1/.../resolve لجلب السيرفرات ديناميكياً.',
    },
  },
  {
    id: 'builtin-mycima',
    name: 'My-Cima',
    domain: 'mycima.design',
    domainAliases: ['my-cima.net', 'mycima.tv', 'mycima.cc', 'my-cima.com'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://mycima.design/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/series/|/مسلسل-',
      movieUrlPattern: '/فيلم-',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.Episodes--Seasons--Episodes, .List--Seasons--Episodes, .sv-episodes',
      linkSelector: 'a[href]',
      seasonTabSelector: '.List--Seasons--Episodes a, .Seasons a',
      seasonPanelSelector: '.Episodes--Seasons--Episodes, .sv-episodes',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.WatchServersList li, .WatchServersList button, #inlinePlayerBlock iframe, iframe[src]',
      urlAttributes: ['data-url', 'data-embed-url', 'data-embed', 'data-src', 'src'],
      nameSelector: 'strong, span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-url',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, .page-numbers a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.sv-trend-item, .GridItem, .Thumb--GridItem, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 200,
      verifyMode: 'relaxed_headers',
      refererMode: 'origin',
      cmsFingerprint: 'mycima-custom',
      notes: 'يفك تشفير String.fromCharCode في #inlinePlayerBlock مع ترويسة Referer.',
    },
  },
  {
    id: 'builtin-shahid4u',
    name: 'Shahid4u',
    domain: 'shaiid4u.net',
    domainAliases: ['shahid4u.cam', 'shahid4u.dev', 'shahid4u.me', 'shaiid4u.com'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://shaiid4u.net/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/series/|/مسلسل-',
      movieUrlPattern: '/film/|/فيلم-',
      episodeUrlPattern: '/episode/|الحلقة',
      watchSubpageSelector: 'a.watch-btn[href], a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a.download-btn[href], a[href*="/download/"]',
    },
    episodeRules: {
      containerSelector: '.episodes-list, .all-episodes, .singleSeries .list-episodes',
      linkSelector: 'a[href]',
      seasonTabSelector: '.seasons a, .SeasonsList a',
      seasonPanelSelector: '.episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'post',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: 'ul.serversList li[data-watch], ul.serversList li, .watch-servers li[data-embed], iframe[src]',
      urlAttributes: ['data-watch', 'data-embed-url', 'data-embed', 'data-link', 'data-url', 'data-src', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-server',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.content-box, .show-card, .GridItem, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 250,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-shahid4u',
      notes: 'محمي بـ Cloudflare — استخدم لصق HTML أو Cloudflare Worker.',
    },
  },
  {
    id: 'builtin-egydead',
    name: 'EgyDead',
    domain: 'tv11.egydead.live',
    domainAliases: ['egydead.life', 'egydead.live', 'egydead.vin', 'egydead.fyi'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://tv11.egydead.live/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/serie/|/season/',
      movieUrlPattern: '/movie/|/فيلم-',
      episodeUrlPattern: '/episode/|الحلقة',
      watchSubpageSelector: 'form button[type="submit"], a[href*="view=1"]',
      watchSubpageUrlPattern: 'view=1|/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.EpsList, .seasons-list, .episodes-list',
      linkSelector: 'a[href]',
      seasonTabSelector: '.seasons-list a, .SeasonsList a',
      seasonPanelSelector: '.EpsList, .episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.serversList li[data-link], ul.serversList li, .watchServers li, iframe[src]',
      urlAttributes: ['data-link', 'data-embed-url', 'data-embed', 'data-url', 'data-src', 'src'],
      nameSelector: 'p, span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-link',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: 'li.movieItem, .movieItem, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 250,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'wordpress-egydead',
      notes: 'محمي بـ Cloudflare — يدعم .serversList li[data-link] عند لصق HTML أو Worker.',
    },
  },
  {
    id: 'builtin-wecima',
    name: 'WeCima',
    domain: 'wecima.video',
    domainAliases: ['wecima.show', 'wecima.tube', 'weciimaa.com', 'mycima.wecima.show'],
    enabled: true,
    status: 'supported',
    contentTypeHint: 'auto',
    sampleUrl: 'https://wecima.video/',
    version: 3,
    pageDetection: {
      seriesUrlPattern: '/series/',
      movieUrlPattern: '/watch/',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: '.List--Download--Wecima--Single a',
    },
    episodeRules: {
      containerSelector: '.Episodes--Seasons--Episodes, .List--Seasons--Episodes',
      linkSelector: 'a[href]',
      seasonTabSelector: '.List--Seasons--Episodes a',
      seasonPanelSelector: '.Episodes--Seasons--Episodes',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 180,
    },
    serverRules: {
      itemSelector: '.WatchServersList li[data-url], .WatchServersList btn[data-url], iframe[src]',
      urlAttributes: ['data-url', 'data-embed-url', 'data-embed', 'data-src', 'src'],
      nameSelector: 'strong, span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-url',
      maxServersPerEpisode: 25,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 6,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: '.GridItem, .Thumb--GridItem, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 220,
      verifyMode: 'relaxed_headers',
      refererMode: 'origin',
      cmsFingerprint: 'wecima-custom',
      notes: 'النطاق الأصلي wecima.video مصادَر؛ محددات WeCima الكلاسيكية جاهزة للمرايا أو HTML.',
    },
  },
  {
    id: 'builtin-cimawbas',
    name: 'CimaWbas',
    domain: 'cimawbas-official.cyou',
    domainAliases: ['cimawbas.com', 'cimawbas.tv', 'cimawbas.org'],
    enabled: true,
    status: 'needs_fix',
    contentTypeHint: 'auto',
    sampleUrl: 'https://cimawbas-official.cyou/',
    version: 2,
    pageDetection: {
      seriesUrlPattern: '/series/|/title/',
      movieUrlPattern: '/movie/|/title/',
      episodeUrlPattern: 'الحلقة|episode',
      watchSubpageSelector: 'a[href*="/watch/"]',
      watchSubpageUrlPattern: '/+watch(?:/|$|\\?)',
      downloadSubpageSelector: 'a[href*="/download"]',
    },
    episodeRules: {
      containerSelector: '.episodes-list, .seasons-list',
      linkSelector: 'a[href]',
      seasonTabSelector: '.seasons a',
      seasonPanelSelector: '.episodes-list',
      selectSeasonSelector: 'select[name*="season"]',
      selectEpisodeOptionSelector: 'select[name*="episode"] option',
      episodeNumberRegex: '(?:الحلقة|حلقة|Episode|Ep\\.?)\\s*#?(\\d{1,3})',
      episodeIdParam: 'id',
      preserveMultiSeason: true,
      maxEpisodes: 150,
    },
    serverRules: {
      itemSelector: '.serversList li[data-link], .WatchServers li[data-url], .WatchList li, iframe[src]',
      urlAttributes: ['data-link', 'data-url', 'data-embed-url', 'data-embed', 'data-src', 'src'],
      nameSelector: 'span, .name',
      preserveServerNames: true,
      onclickUrlRegex: '',
      scriptUrlRegex: '',
      ajaxEndpointPattern: '',
      ajaxMethod: 'POST',
      ajaxIdAttribute: 'data-link',
      maxServersPerEpisode: 20,
    },
    navigationRules: {
      paginationSelector: '.pagination a, a.next',
      loadMoreSelector: '.load-more',
      followPagination: true,
      maxPaginationPages: 5,
      followWatchSubpage: true,
      followDownloadSubpage: true,
      listingCardSelector: 'a[href*="/title/"], .card, article',
      listingLinkSelector: 'a[href]',
    },
    siteSettings: {
      requestDelayMs: 220,
      verifyMode: 'relaxed_headers',
      refererMode: 'source_url',
      cmsFingerprint: 'cimawbas-tmdb-guide',
      notes: 'النطاق الرسمي cimawbas-official.cyou دليل عرض TMDB بدون مشغلات فيديو مدمجة.',
    },
  },
];

export const BUILTIN_SITE_ADAPTERS: ScraperAdapter[] = RAW_BUILTIN_ADAPTERS;

const BRAND_FALLBACK_PATTERNS: Array<{ pattern: RegExp; adapterId: string }> = [
  { pattern: /(?:^|\.)topcinema+\./i, adapterId: 'builtin-topcinema' },
  { pattern: /(?:^|\.)d*ramacafe/i, adapterId: 'builtin-dramacafe' },
  { pattern: /(?:^|\.)(?:arabseeds?|arbsd)\./i, adapterId: 'builtin-arabseed' },
  { pattern: /(?:^|\.)anime4up\./i, adapterId: 'builtin-anime4up' },
  { pattern: /(?:^|\.)lody(?:net)?\./i, adapterId: 'builtin-lodynet' },
  { pattern: /(?:^|\.)animeluxe\./i, adapterId: 'builtin-animeluxe' },
  { pattern: /(?:^|\.)(?:shahid4u|shaiid4u)\./i, adapterId: 'builtin-shahid4u' },
  { pattern: /(?:^|\.)egydead\./i, adapterId: 'builtin-egydead' },
  { pattern: /(?:^|\.)my-?cima\./i, adapterId: 'builtin-mycima' },
  { pattern: /(?:^|\.)weci+ma/i, adapterId: 'builtin-wecima' },
  { pattern: /(?:^|\.)cimawbas/i, adapterId: 'builtin-cimawbas' },
];

export function mergeWithBuiltinAdapters(customAdapters: ScraperAdapter[]): ScraperAdapter[] {
  const byId = new Map<string, ScraperAdapter>();
  for (const builtin of BUILTIN_SITE_ADAPTERS) {
    byId.set(builtin.id, builtin);
  }
  for (const custom of customAdapters || []) {
    if (!custom || !custom.id) continue;
    byId.set(custom.id, custom);
  }
  return Array.from(byId.values());
}

export function matchBrandFallbackAdapter(
  targetUrl: string,
  adapters: ScraperAdapter[]
): ScraperAdapter | null {
  const host = extractNormalizedHost(targetUrl);
  if (!host) return null;
  for (const rule of BRAND_FALLBACK_PATTERNS) {
    if (rule.pattern.test(host)) {
      const found = adapters.find((a) => a.enabled && a.id === rule.adapterId);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Resolves known rotating mirrors / dead parked roots (preserving path+search where applicable)
 * before network fetch fails or hits a parked stub. SSRF check MUST still be run by the caller.
 */
export function resolveStaticMirrorUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    const suffix = `${u.pathname}${u.search}${u.hash}`;

    if (host === 'lodynet.li') {
      return `https://lodynet.top${suffix}`;
    }
    if (host === 'anime4up.moe') {
      return `https://anime4up.quest${suffix}`;
    }
    if (host === 'animeluxe.net') {
      return `https://ww1.animeluxe.com${suffix}`;
    }
    if (host === 'topcinema.to') {
      return `https://topcinemaa.here${suffix}`;
    }
    if (host === 'egydead.life') {
      return `https://tv11.egydead.live${suffix}`;
    }
    if (host === 'my-cima.net') {
      return `https://mycima.design${suffix}`;
    }
    if (host === 'arbsd.com') {
      // Gateway root usually links to arabseeds.watch/recently/ or individual target via arbsd.net
      if (u.pathname === '/' || u.pathname === '') {
        return 'https://arabseeds.watch/';
      }
      return `https://arabseeds.watch${suffix}`;
    }
    return null;
  } catch {
    return null;
  }
}
