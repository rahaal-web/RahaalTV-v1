import {
  CastMember,
  DownloadMirror,
  EpisodeItem,
  ImageQualityStatus,
  MediaItem,
  MediaKind,
  ScraperAdapter,
  SeasonItem,
  StreamServer,
} from '../types/media';
import {
  cleanScrapedItemTitle,
  extractBackgroundImageUrl,
  extractCleanEnglishTitleCandidate,
  extractImdbIdFromText,
  extractJsonLdImageUrl,
  extractJsonLdNodes,
  inferEffectiveYear,
  isBrandOnlyTitle,
  isJunkImageCandidate,
  isLowTrustScrapedPosterUrl,
  parseSrcsetBestUrl,
} from './imageMatching';
import {
  hasStrongMovieSignals,
  sanitizeCategoriesForKind,
} from './catalogClassifier';
import { resolveStaticMirrorUrl } from './builtinSiteAdapters';
import {
  decodeFromCharCodeScripts,
  extractAnimeLuxeResolveRequests,
  extractArbsdGatewayTarget,
  extractLodynetPostDataServers,
  extractTopCinemaAjaxServerRequests,
  isParkedOrSeizedPage,
  unwrapWrapperStreamUrl,
} from './siteWatchExtractors';

export function upgradeKnownImageUrlScraper(rawUrl: string | undefined | null): string {
  const clean = String(rawUrl || '').trim();
  if (!clean || !/^https?:\/\//i.test(clean)) return clean;
  if (/image\.tmdb\.org\/t\/p\//i.test(clean)) {
    return clean.replace(/\/t\/p\/(?:w\d+|h\d+|original)\//i, '/t/p/original/');
  }
  if (/bp\.blogspot\.com|blogger\.googleusercontent\.com|googleusercontent\.com/i.test(clean)) {
    let upgraded = clean.replace(/\/(?:s|w|h)\d+(?:-[a-zA-Z0-9]+)*\//i, '/s1600/');
    upgraded = upgraded.replace(/=[sw]\d+(?:-[a-zA-Z0-9-]+)*$/i, '=s1600');
    return upgraded;
  }
  if (/media-amazon\.com\/images\/|ssl-images-amazon\.com\/images\//i.test(clean)) {
    return clean.replace(/\._V1_[^.]*\.(jpg|jpeg|png|webp)$/i, '._V1_.$1');
  }
  if (/\/wp-content\/uploads\//i.test(clean)) {
    return clean.replace(/-\d{2,4}x\d{2,4}(?=\.(jpg|jpeg|png|webp)(?:\?|$))/i, '');
  }
  if (/mzstatic\.com\/image\/thumb\//i.test(clean)) {
    return clean.replace(/\/\d+x\d+bb\.(jpg|webp|png)$/i, '/1200x1800bb.jpg');
  }
  return clean;
}

export interface ScrapedPayload {
  title: string;
  englishTitle: string;
  kind: MediaKind;
  categories: string[];
  genres: string[];
  year: string;
  country: string;
  language: string;
  quality: string;
  duration: string;
  imdb: number;
  votes: string;
  poster: string;
  backdrop: string;
  poster_url?: string;
  backdrop_url?: string;
  poster_width?: number;
  poster_height?: number;
  backdrop_width?: number;
  backdrop_height?: number;
  image_source?: string;
  image_quality_status?: ImageQualityStatus;
  tagline: string;
  story: string;
  sourceUrl?: string;
  imdbId?: string;
  shortUrl: string;
  trailerUrl: string;
  cast: CastMember[];
  servers: StreamServer[];
  downloads: DownloadMirror[];
  seasons: SeasonItem[];
}

const STORAGE_API_BASE_URL = 'rahaltv_api_base_url';

export function normalizeCustomApiBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
}

export function isProxyWorkerUrl(url: string): boolean {
  const clean = (url || '').trim().toLowerCase();
  if (!clean) return false;
  return /\.workers\.dev(?:\/|$)/i.test(clean);
}

export function getCustomApiBaseUrl(): string {
  try {
    const saved = localStorage.getItem(STORAGE_API_BASE_URL) || '';
    if (saved.trim()) return normalizeCustomApiBaseUrl(saved);
  } catch {
    // Ignore storage access issues
  }
  const envBase = (import.meta.env?.VITE_API_BASE_URL as string | undefined) || '';
  const normalizedEnv = normalizeCustomApiBaseUrl(envBase);
  if (normalizedEnv) return normalizedEnv;
  if (typeof window !== 'undefined' && window.location.hostname.endsWith('.workers.dev')) {
    return window.location.origin;
  }
  return '';
}

export function setCustomApiBaseUrl(url: string): string {
  const cleaned = normalizeCustomApiBaseUrl(url);
  try {
    if (cleaned) {
      localStorage.setItem(STORAGE_API_BASE_URL, cleaned);
    } else {
      localStorage.removeItem(STORAGE_API_BASE_URL);
    }
  } catch {
    // Ignore storage access issues
  }
  return cleaned;
}

export function shouldSkipBackendApiCalls(): boolean {
  const customBase = getCustomApiBaseUrl();
  if (customBase && isProxyWorkerUrl(customBase)) {
    return true;
  }
  if (
    !customBase &&
    typeof window !== 'undefined' &&
    (window.location.hostname.endsWith('.github.io') ||
      window.location.hostname.endsWith('.workers.dev'))
  ) {
    return true;
  }
  return false;
}

export function resolveApiEndpoint(endpointPath: string): string {
  const base = getCustomApiBaseUrl();
  const normalized = endpointPath.startsWith('/') ? endpointPath : `/${endpointPath}`;
  return base ? `${base}${normalized}` : normalized;
}

export async function testCloudflareWorkerConnection(rawInput: string): Promise<{
  ok: boolean;
  normalizedUrl: string;
  workerDetected: boolean;
  proxyFetchOk: boolean;
  status?: number;
  message: string;
}> {
  const normalizedUrl = normalizeCustomApiBaseUrl(rawInput);
  if (!normalizedUrl) {
    return {
      ok: false,
      normalizedUrl: '',
      workerDetected: false,
      proxyFetchOk: false,
      message: 'يرجى إدخال رابط Cloudflare Worker أولاً (مثال: https://rahaltv-proxy.yourname.workers.dev).',
    };
  }

  let workerDetected = false;
  let pingStatus = 0;
  try {
    const pingRes = await fetchWithTimeout(`${normalizedUrl}/?ping=1`, 8000);
    pingStatus = pingRes.status;
    const ct = pingRes.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      const json = (await pingRes.json().catch(() => null)) as {
        ok?: boolean;
        service?: string;
      } | null;
      if (json?.service === 'RahaL TV Proxy Worker') {
        workerDetected = true;
      } else {
        return {
          ok: false,
          normalizedUrl,
          workerDetected: false,
          proxyFetchOk: false,
          status: pingStatus,
          message:
            'الرابط يستجيب لكنه لا يعمل بكود RahaL TV Proxy Worker الصحيح (ربما ما زال بالكود الافتراضي Hello World). انسخ كود Cloudflare Worker من الزر أعلاه والصقه في Worker ثم اضغط Deploy.',
        };
      }
    } else {
      const txt = await pingRes.text().catch(() => '');
      return {
        ok: false,
        normalizedUrl,
        workerDetected: false,
        proxyFetchOk: false,
        status: pingStatus,
        message: txt.toLowerCase().includes('hello world')
          ? 'الـ Worker ما زال يعمل بكود Hello World الافتراضي. استبدل الكود بالكود المنسوخ أعلاه ثم اضغط Deploy.'
          : `الرابط استجاب بحالة HTTP ${pingStatus} لكنه لم يُرجع استجابة RahaL TV Proxy Worker. تأكد من لصق كود cloudflare-worker.js بالكامل ونشره.`,
      };
    }
  } catch {
    return {
      ok: false,
      normalizedUrl,
      workerDetected: false,
      proxyFetchOk: false,
      message:
        'تعذر الاتصال برابط Cloudflare Worker من متصفحك (فشل الشبكة أو CORS أو حجب نطاق workers.dev في شبكتك). تأكد من صحة الرابط، وإذا كان نطاق workers.dev محجوباً في منطقتك اربط الـ Worker بـ Custom Domain من لوحة Cloudflare أو امسح الرابط لاستخدام السحب المدمج.',
    };
  }

  try {
    const proxyRes = await fetchWithTimeout(
      `${normalizedUrl}/?url=${encodeURIComponent('https://example.com')}`,
      9000
    );
    const body = await proxyRes.text().catch(() => '');
    const proxyFetchOk = proxyRes.ok && body.toLowerCase().includes('example domain');
    if (proxyFetchOk) {
      return {
        ok: true,
        normalizedUrl,
        workerDetected,
        proxyFetchOk: true,
        status: proxyRes.status,
        message: 'الرابط متصل ويعمل بنجاح 100% لجلب صفحات المواقع وفحص السيرفرات!',
      };
    }
    return {
      ok: true,
      normalizedUrl,
      workerDetected,
      proxyFetchOk: proxyRes.ok,
      status: proxyRes.status,
      message: `الـ Worker متصل (HTTP ${proxyRes.status}) وجاهز للاستخدام.`,
    };
  } catch {
    return {
      ok: false,
      normalizedUrl,
      workerDetected,
      proxyFetchOk: false,
      status: pingStatus,
      message: 'الـ Worker يستجيب للفحص الأولي لكنه تعذر عليه جلب صفحة خارجية الاختبارية.',
    };
  }
}

export const CLOUDFLARE_WORKER_SOURCE = `// RahaL TV — Free Cloudflare Worker CORS Proxy & Client Error Logger (v3)
// Deploy for free at https://dash.cloudflare.com (Workers & Pages -> Create Worker)
// Free tier: 100,000 requests/day, zero sleep/cold-start, works permanently with GitHub Pages & Workers Hosting.

function isBlockedHost(hostname) {
  const h = (hostname || '').toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.')
  ) {
    return true;
  }
  const m172 = h.match(/^172\\.(\\d+)\\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
  'Access-Control-Expose-Headers':
    'X-Final-Url, X-Upstream-Status, X-Upstream-X-Frame-Options, X-Upstream-CSP, X-Proxy-Worker',
  'X-Proxy-Worker': 'rahaltv-v3',
};

function sanitizeLogString(val, maxLen = 400) {
  if (typeof val !== 'string') return '';
  return val
    .replace(/Bearer\\s+[A-Za-z0-9\\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .slice(0, maxLen);
}

async function handleClientErrorLog(request) {
  try {
    const rawText = await request.text();
    if (!rawText || rawText.length > 16384) {
      return new Response(JSON.stringify({ ok: false, error: 'Payload too large or empty' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const payload = JSON.parse(rawText);
    const level = ['warn', 'error', 'fatal'].includes(payload.level) ? payload.level : 'error';
    const logRecord = {
      tag: 'RAHALTV_CLIENT_LOG',
      level,
      timestamp: new Date().toISOString(),
      source: sanitizeLogString(payload.source || 'window', 80),
      message: sanitizeLogString(payload.message || 'Unknown frontend error', 600),
      stack: sanitizeLogString(payload.stack || '', 1500),
      route: sanitizeLogString(payload.route || '/', 250),
      host: sanitizeLogString(payload.host || '', 120),
      release: sanitizeLogString(payload.release || 'web', 60),
      online: typeof payload.online === 'boolean' ? payload.online : undefined,
      cfRay: request.headers.get('cf-ray') || undefined,
      colo: request.cf && request.cf.colo ? request.cf.colo : undefined,
      country: request.cf && request.cf.country ? request.cf.country : undefined,
    };
    const serialized = JSON.stringify(logRecord);
    if (level === 'warn') console.warn(serialized);
    else console.error(serialized);
    return new Response(JSON.stringify({ ok: true, logged: true }), {
      status: 202,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('RAHALTV_LOGGER_FAILURE:', String(err));
    return new Response(JSON.stringify({ ok: false, error: 'Log processing failed' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
    });
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);
    if (reqUrl.pathname === '/api/client-logs' && request.method === 'POST') {
      return handleClientErrorLog(request);
    }

    if (reqUrl.pathname.startsWith('/api/')) {
      return new Response(
        JSON.stringify({
          ok: false,
          code: 'STATIC_WORKER_NO_NODE_API',
          error:
            'هذه الواجهة البرمجية تتطلب خادم Node.js — سيتم استخدام محرك المتصفح و Cloudflare Worker المدمج تلقائياً.',
        }),
        {
          status: 404,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    let target = (reqUrl.searchParams.get('url') || '').trim();
    const isPing = reqUrl.searchParams.has('ping');

    if (!target && request.method === 'POST') {
      try {
        const ct = request.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          const body = await request.json();
          if (body && typeof body.url === 'string') {
            target = body.url.trim();
          }
        }
      } catch {
        // Ignore invalid POST body
      }
    }

    if (!target && !isPing && env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    if (!target) {
      return new Response(
        JSON.stringify({
          ok: true,
          service: 'RahaL TV Proxy Worker',
          version: 3,
          usage: '?url=https://...',
          logsEndpoint: '/api/client-logs',
          note: 'هذا رابط بروكسي السحب وتسجيل الأخطاء الخاص بـ RahaL TV. الصقه في لوحة الإدارة -> الإعدادات -> رابط بروكسي السحب.',
        }),
        {
          status: 200,
          headers: {
            ...CORS_HEADERS,
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    let parsedTarget;
    try {
      parsedTarget = new URL(target);
    } catch {
      return new Response(JSON.stringify({ ok: false, error: 'Invalid target url' }), {
        status: 400,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    if (!['http:', 'https:'].includes(parsedTarget.protocol) || isBlockedHost(parsedTarget.hostname)) {
      return new Response(JSON.stringify({ ok: false, error: 'Blocked host or protocol' }), {
        status: 403,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }

    try {
      const incomingMethod = (request.method || 'GET').toUpperCase();
      const forwardMethod = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(incomingMethod)
        ? incomingMethod
        : 'GET';
      const upstreamHeaders = new Headers({
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        Accept:
          request.headers.get('Accept') ||
          'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
        'Accept-Language': 'ar,en-US;q=0.9,en;q=0.8',
        'Upgrade-Insecure-Requests': '1',
        Referer: \`\${parsedTarget.origin}/\`,
        Origin: parsedTarget.origin,
      });
      const incomingContentType = request.headers.get('content-type');
      if (incomingContentType && forwardMethod !== 'GET' && forwardMethod !== 'HEAD') {
        upstreamHeaders.set('Content-Type', incomingContentType);
      }
      const xRequestedWith = request.headers.get('X-Requested-With');
      if (xRequestedWith) {
        upstreamHeaders.set('X-Requested-With', xRequestedWith);
      }

      const requestBody =
        forwardMethod === 'GET' || forwardMethod === 'HEAD'
          ? undefined
          : await request.arrayBuffer();

      const upstream = await fetch(parsedTarget.toString(), {
        method: forwardMethod,
        redirect: 'follow',
        headers: upstreamHeaders,
        ...(requestBody && requestBody.byteLength > 0 ? { body: requestBody } : {}),
      });

      const body = forwardMethod === 'HEAD' ? null : await upstream.arrayBuffer();
      const contentType = upstream.headers.get('content-type') || 'text/html; charset=utf-8';
      const upstreamXFrame = upstream.headers.get('x-frame-options') || '';
      const upstreamCsp = upstream.headers.get('content-security-policy') || '';
      return new Response(body, {
        status: upstream.status,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': contentType,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control':
            forwardMethod !== 'GET'
              ? 'no-store'
              : 'public, max-age=120, stale-while-revalidate=300',
          'X-Final-Url': upstream.url || parsedTarget.toString(),
          'X-Upstream-Status': String(upstream.status),
          ...(upstreamXFrame ? { 'X-Upstream-X-Frame-Options': upstreamXFrame } : {}),
          ...(upstreamCsp ? { 'X-Upstream-CSP': upstreamCsp } : {}),
        },
      });
    } catch (err) {
      return new Response(JSON.stringify({ ok: false, error: String(err) }), {
        status: 502,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
  },
};`;

export function isBlockedHostBrowser(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (
    h === 'localhost' ||
    h === '127.0.0.1' ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h.endsWith('.local') ||
    h.startsWith('10.') ||
    h.startsWith('192.168.') ||
    h.startsWith('169.254.')
  ) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

const isBlockedHost = isBlockedHostBrowser;

export function cleanTextBrowser(val: string | undefined | null): string {
  return (val || '').replace(/\s+/g, ' ').trim();
}

const cleanText = cleanTextBrowser;

export function normalizeArabicDigitsBrowser(val: string): string {
  return val
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

const normalizeArabicDigits = normalizeArabicDigitsBrowser;

export function resolveUrlBrowser(baseUrl: string, maybeRelative: string | undefined | null): string {
  if (!maybeRelative) return '';
  const trimmed = maybeRelative.trim();
  if (
    !trimmed ||
    trimmed.startsWith('#') ||
    trimmed.startsWith('javascript:') ||
    trimmed.startsWith('data:')
  ) {
    return '';
  }
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed;
  if (!baseUrl) return '';
  try {
    const resolved = new URL(trimmed, baseUrl).toString();
    if (new URL(resolved).hostname === 'example.com') return '';
    return resolved;
  } catch {
    return '';
  }
}

const resolveUrl = resolveUrlBrowser;

export function decodeBase64SafeBrowser(val: string): string {
  let current = val.trim();
  if (/^(https?:)?\/\//i.test(current) || /<(?:iframe|video|source|embed)\b/i.test(current)) return current;
  const orig = current;
  for (let layer = 0; layer < 2; layer++) {
    const normalized = current.replace(/-/g, '+').replace(/_/g, '/');
    if (!/^[A-Za-z0-9+/=]{16,}$/.test(normalized)) break;
    try {
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const binary = atob(padded);
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
      const decoded = new TextDecoder('utf-8').decode(bytes).trim();
      if (!decoded || decoded === current) break;
      current = decoded;
      if (/https?:\/\/|<(?:iframe|video|source|embed)\b|https?%3A%2F%2F|%3Ciframe|\\x3c/i.test(current)) {
        return current;
      }
    } catch {
      break;
    }
  }
  return orig;
}

const decodeBase64Safe = decodeBase64SafeBrowser;

function isYoutubeUrlBrowser(rawUrl: string): boolean {
  return /(?:youtube\.com\/(?:watch|embed|shorts|v\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)/i.test(
    rawUrl
  );
}

function normalizeTrailerUrlBrowser(rawUrl: string | undefined | null): string {
  if (!rawUrl) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const resolved = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  if (!/^https?:\/\//i.test(resolved)) return '';
  const ytMatch = resolved.match(
    /(?:youtube\.com\/(?:watch\?(?:[^#]*&)?v=|embed\/|v\/|shorts\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)([A-Za-z0-9_-]{11})/i
  );
  if (ytMatch?.[1]) {
    return `https://www.youtube.com/watch?v=${ytMatch[1]}`;
  }
  if (/\.(mp4|webm|ogg)(\?|$)/i.test(resolved) || /vimeo\.com|dailymotion\.com/i.test(resolved)) {
    return resolved;
  }
  return '';
}

const IGNORED_EMBED_HOSTS_BROWSER_REGEX =
  /googlesyndication|doubleclick|googletagmanager|plus\.google\.com|facebook\.com\/(?:plugins|sharer|share\.php)|twitter\.com\/(?:widgets|intent|share)|x\.com\/(?:intent|share)|instagram\.com\/(?:embed|p\/)|t\.me\/share|telegram\.me\/share|whatsapp\.com|pinterest\.com|linkedin\.com\/share|reddit\.com\/submit|vk\.com\/share\.php|recaptcha|cloudflare|ads|histats|yandex|analytics|disqus\.com|gravatar\.com|addtoany|addthis|sharethis/i;

export function isLikelyNonVideoWebsiteUrl(rawUrl: string, sourceOrigin?: string): boolean {
  if (!rawUrl) return true;
  if (IGNORED_EMBED_HOSTS_BROWSER_REGEX.test(rawUrl)) return true;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return true;
  }
  if (!['http:', 'https:'].includes(u.protocol) || isBlockedHost(u.hostname)) return true;

  const p = u.pathname.toLowerCase();
  const search = u.search.toLowerCase();
  const hasVideoQueryParam = /[?&](?:v|vid|id|embed|file|stream|play|hash|key|token)=/i.test(search);

  if ((p === '' || p === '/') && !hasVideoQueryParam) {
    return true;
  }

  // PHP Melody / streaming portal full pages (play.php?vid=..., watch.php?vid=...) are web pages, NOT iframe video sources
  if (hasVideoQueryParam && /\/(?:play|watch|download)\.php$/i.test(p)) {
    return true;
  }

  if (
    !hasVideoQueryParam &&
    (/^\/(?:home(?:\.[a-z0-9]+)?|index(?:\.[a-z0-9]+)?|main|start)\/?$/i.test(p) ||
      /^\/(?:movies|series|shows|episodes|seasons|recent|trends|latest|popular|ramadan|wrestling|tv-channels|actors|collections|requests|news)\/?$/i.test(
        p
      ) ||
      /^\/(?:category|categories|genre|genres|tag|tags|actor|search|login|register|signup|account|profile|contact|about|privacy|terms|dmca|faq)(?:\/|$)/i.test(
        p
      ))
  ) {
    return true;
  }

  if (
    sourceOrigin &&
    u.origin === sourceOrigin &&
    !/(?:embed|player|jwplayer|videojs)/i.test(p + search) &&
    !/\.(mp4|m3u8|webm|ogg)(\?|$)/i.test(p)
  ) {
    return true;
  }

  return false;
}

function hasRealVideoPlayerMarkupBrowser(snippet: string): boolean {
  if (!snippet) return false;
  if (
    /<video\b|<source\b[^>]+src=|jwplayer\s*\(|videojs\s*\(|new\s+Plyr\b|Hls\.isSupported|Clappr\.Player|Artplayer|DPlayer|sources\s*:\s*\[|eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k/i.test(
      snippet
    )
  ) {
    return true;
  }
  const hasStreamFileInMediaAttr = /(?:src|file|source)\s*[:=]\s*["'][^"']+\.(?:mp4|m3u8|mpd)(?:\?[^"']*)?["']/i.test(
    snippet
  );
  if (hasStreamFileInMediaAttr) return true;

  const nestedIframeSrc = snippet.match(/<iframe[^>]+src=["'](https?:\/\/[^"']+)["']/i)?.[1];
  if (
    nestedIframeSrc &&
    !isLikelyNonVideoWebsiteUrl(nestedIframeSrc) &&
    /(?:embed|player|vid|stream|dood|uqload|filemoon|streamtape|vidmoly|ok\.ru|vk\.com|mail\.ru)/i.test(
      nestedIframeSrc
    )
  ) {
    return true;
  }
  return false;
}

export function isWebsiteHomepageHtmlBrowser(finalUrl: string, snippet: string): boolean {
  if (finalUrl && isLikelyNonVideoWebsiteUrl(finalUrl)) return true;
  if (!snippet || hasRealVideoPlayerMarkupBrowser(snippet)) return false;

  if (
    /<title>[^<]*(?:الصفحة\s*الرئيسية|الرئيسية\s*[-|–]|لاروزا|Larooza|موقع\s*فيديو|ماي\s*سيما|MYCIMA|توب\s*سيما|TopCinema|اكوام|أكوام|أفلام\s*و?مسلسلات|مشاهدة\s+افلام\s+و\s*مسلسلات)[^<]*<\/title>/i.test(
      snippet
    ) ||
    /الصفحة\s*الرئيسية|دخول\s*نادي\s*السيما|شائع\s*في\s*ماي\s*سيما/i.test(snippet) ||
    (/(?:<nav\b|<aside\b|<header\b)/i.test(snippet) &&
      /(?:أضيف\s*حديث[اًا]|اضيف\s*حديث[اًا]|مسلسلات\s*رمضان|برامج\s*تلفزيونية|افلام\s*ماي\s*سيما|مسلسلات\s*ماي\s*سيما|MYCIMA|TopCinema|عروض\s*مصارعة)/i.test(
        snippet
      )) ||
    (/placeholder=["'][^"']*(?:ابحث|بحث|search)[^"']*["']/i.test(snippet) &&
      /(?:مسلسلات|أفلام|افلام)/i.test(snippet))
  ) {
    return true;
  }

  // Full web pages with nav/header/footer + multiple navigation links and zero video markup
  const hasFullChrome = /<header\b/i.test(snippet) && /<(?:footer|nav|aside)\b/i.test(snippet);
  const navLinksCount = (snippet.match(/<a\b[^>]+href=/gi) || []).length;
  if (hasFullChrome && navLinksCount >= 8) {
    return true;
  }

  return false;
}

interface WatchFormHintBrowser {
  action: string;
  method: 'GET' | 'POST';
  params: Record<string, string>;
}

interface WpAjaxPostHintBrowser {
  endpoint: string;
  action: string;
  postId: string;
  nume?: string;
  type?: string;
  label?: string;
}

interface SubpageHints {
  watchSubpageUrl?: string;
  watchSubpageCandidates?: string[];
  downloadSubpageUrl?: string;
  ajaxEmbedIds?: { id: string; label: string }[];
  candidateOrigins?: string[];
  watchForms?: WatchFormHintBrowser[];
  wpAjaxPosts?: WpAjaxPostHintBrowser[];
  seasonPageUrls?: { seasonNumber: number; label: string; url: string }[];
  hasExplicitImdbRating?: boolean;
}

function getRegistrableRootDomainBrowser(hostname: string): string {
  const clean = String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
  const parts = clean.split('.').filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = parts.slice(-2).join('.');
  if (/^(co\.uk|com\.eg|com\.sa|net\.sa|org\.uk|com\.au|co\.jp)$/i.test(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function sameRootDomainBrowser(hostA: string, hostB: string): boolean {
  const a = String(hostA || '').trim().toLowerCase();
  const b = String(hostB || '').trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  return getRegistrableRootDomainBrowser(a) === getRegistrableRootDomainBrowser(b);
}

function unescapeScriptAndHtmlBrowser(raw: string): string {
  return String(raw || '')
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\'/g, "'")
    .replace(/\\n|\\r|\\t/g, ' ')
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

function parseBrowserSeasonNumber(label: string, fallbackIdx: number): number {
  const norm = normalizeArabicDigits(String(label || '').replace(/\s+/g, ' ').trim());
  const m = norm.match(/(?:الموسم|موسم|Season|S)\s*#?(\d{1,2})/i);
  if (m?.[1]) {
    const n = Number(m[1]);
    if (n > 0 && n <= 50) return n;
  }
  if (/الأول|الاول|First/i.test(norm)) return 1;
  if (/الثاني|Second/i.test(norm)) return 2;
  if (/الثالث|Third/i.test(norm)) return 3;
  if (/الرابع|Fourth/i.test(norm)) return 4;
  if (/الخامس|Fifth/i.test(norm)) return 5;
  if (/السادس|Sixth/i.test(norm)) return 6;
  if (/السابع|Seventh/i.test(norm)) return 7;
  if (/الثامن|Eighth/i.test(norm)) return 8;
  if (/التاسع|Ninth/i.test(norm)) return 9;
  if (/العاشر|Tenth/i.test(norm)) return 10;
  return fallbackIdx;
}

function extractBrowserEpisodeId(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl.trim());
    for (const p of ['vid', 'ep', 'episode', 'id', 'e']) {
      const val = u.searchParams.get(p);
      if (val && val.trim()) return val.trim();
    }
    const pathMatch = u.pathname.match(
      /(?:\/watch|\/play|\/player|\/episode|\/ep)[\/\-_](\d+|[A-Za-z0-9]{4,24})(?:[./]|$)/i
    );
    if (pathMatch?.[1]) return pathMatch[1];
  } catch {
    const m = rawUrl.match(/[?&](?:vid|ep|episode|id|e)=([^&#]+)/i);
    if (m?.[1]) return m[1].trim();
  }
  return '';
}

function extractBrowserServerQuality(label: string, fallbackQuality: string): string {
  const norm = normalizeArabicDigits(String(label || '').replace(/\s+/g, ' ').trim());
  const qMatch = norm.match(/\b(4K\s*UHD|4K|2160p|1080p|720p|480p|360p|FHD|HD)\b/i);
  return qMatch ? qMatch[1].toUpperCase().replace(/\s+/g, ' ') : fallbackQuality;
}

function cleanBrowserServerName(rawName: string | undefined, fallbackUrl: string | undefined, idx: number): string {
  const trimmed = String(rawName || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (
    !trimmed ||
    trimmed.length > 45 ||
    /^(?:سيرفر\s*\d*|server\s*\d*|embed|مستورد|مشاهدة|watch|play)$/i.test(trimmed)
  ) {
    if (fallbackUrl) {
      try {
        const host = new URL(fallbackUrl).hostname.replace(/^www\./, '').split('.')[0];
        if (host && host.length >= 2) {
          return host.charAt(0).toUpperCase() + host.slice(1);
        }
      } catch {
        // Ignore invalid URL
      }
    }
    return `سيرفر ${idx + 1}`;
  }
  return trimmed;
}

function extractCleanElementLabelBrowser(el: Element): string {
  const named = cleanText(el.querySelector('.name, span')?.textContent);
  if (named) return named;
  let rawText = '';
  if (el.querySelector('noscript, script, style')) {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('noscript, script, style').forEach((n) => n.remove());
    rawText = cleanText(clone.textContent);
  } else {
    rawText = cleanText(el.textContent);
  }
  return rawText || cleanText(el.getAttribute('title'));
}

function extractBrowserEpisodeNumber(label: string, href: string): number | null {
  const normLabel = normalizeArabicDigits(String(label || '').replace(/\s+/g, ' ').trim());
  if (!normLabel && !href) return null;
  if (/أحدث\s*الحلقات|جميع\s*الحلقات|كل\s*الحلقات|اختر\s*الحلقة|الموسم\s*\d+$/i.test(normLabel)) {
    return null;
  }
  const epMatch =
    normLabel.match(/(?:الحلقة|حلقة|Episode|Ep\.?)\s*#?(\d{1,3})/i) ||
    normLabel.match(/^(\d{1,3})\s*(?:حلقة|الحلقة)\b/i) ||
    normLabel.match(/\bE(\d{1,3})\b/i) ||
    (/(?:vid=|ep=|episode|watch|play|حلقة)/i.test(href) ? normLabel.match(/^(\d{1,3})$/) : null);
  if (epMatch?.[1]) {
    const num = Number(epMatch[1]);
    if (num > 0 && num <= 999) return num;
  }
  return null;
}

function extractBestImageFromElementBrowser(el: Element | null, baseUrl: string): string {
  if (!el) return '';
  const hintText = [
    el.getAttribute('alt') || '',
    el.getAttribute('class') || '',
    el.getAttribute('id') || '',
  ].join(' ');

  const attrWidth = Number(el.getAttribute('width') || 0);
  const attrHeight = Number(el.getAttribute('height') || 0);
  if ((attrWidth > 0 && attrWidth < 80) || (attrHeight > 0 && attrHeight < 80)) {
    return '';
  }

  const pictureSrcsets: string[] = [];
  if (el.parentElement && el.parentElement.tagName === 'PICTURE') {
    el.parentElement.querySelectorAll('source').forEach((srcEl) => {
      const s = srcEl.getAttribute('data-srcset') || srcEl.getAttribute('srcset') || '';
      if (s) pictureSrcsets.push(s);
    });
  }

  const rawCandidates = [
    el.getAttribute('data-original'),
    el.getAttribute('data-full-src'),
    el.getAttribute('data-lazy-src'),
    el.getAttribute('data-src'),
    el.getAttribute('data-lazy'),
    el.getAttribute('data-echo'),
    el.getAttribute('data-bg'),
    el.getAttribute('data-background'),
    el.getAttribute('data-background-image'),
    el.getAttribute('data-poster'),
    el.getAttribute('data-image'),
    el.getAttribute('data-thumb'),
    el.getAttribute('data-url'),
    parseSrcsetBestUrl(el.getAttribute('data-srcset') || el.getAttribute('srcset')),
    ...pictureSrcsets.map((s) => parseSrcsetBestUrl(s)),
    extractBackgroundImageUrl(el.getAttribute('style')),
    el.getAttribute('src'),
    el.getAttribute('content'),
  ];

  for (const raw of rawCandidates) {
    if (!raw) continue;
    const resolved = resolveUrl(baseUrl, raw);
    if (!resolved || isJunkImageCandidate(resolved, hintText)) continue;
    return upgradeKnownImageUrlScraper(resolved);
  }
  return '';
}

const EXCLUDED_POSTER_CONTAINERS_SELECTOR =
  'header, nav, footer, aside, .navbar, .related, .related-videos, .similar, .recommended, .suggest, .comments, .sidebar, .widget, .carousel, .owl-carousel, .swiper, .pm-ul-carousel-videos, [class*="related"], [class*="similar"], [class*="widget"], [id*="related"], [id*="sidebar"]';

function pickFirstValidImageFromSelectorsBrowser(
  doc: Document,
  selectors: string,
  baseUrl: string,
  skipChromeAndRelated = true
): string {
  const els = doc.querySelectorAll(selectors);
  let lowTrustFallback = '';
  for (const el of Array.from(els)) {
    if (skipChromeAndRelated && el.closest(EXCLUDED_POSTER_CONTAINERS_SELECTOR)) {
      continue;
    }
    const found = extractBestImageFromElementBrowser(el, baseUrl);
    if (!found) continue;
    if (isLowTrustScrapedPosterUrl(found)) {
      if (!lowTrustFallback) lowTrustFallback = found;
      continue;
    }
    return found;
  }
  return lowTrustFallback;
}

export function parseHtmlToMediaWithHintsBrowser(
  html: string,
  sourceUrl: string,
  options?: { isDownloadPage?: boolean; forcedSeasonNumber?: number }
): { media: ScrapedPayload; hints: SubpageHints } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // 1. JSON-LD extraction
  let jsonLdTitle = '';
  let jsonLdDesc = '';
  let jsonLdImage = '';
  let jsonLdTrailer = '';
  let jsonLdImdb = 0;
  let jsonLdType = '';
  let jsonLdImdbId = '';
  const jsonLdCast: CastMember[] = [];

  const jsonLdVideoUrls: string[] = [];

  doc.querySelectorAll('script[type="application/ld+json"]').forEach((el) => {
    const nodes = extractJsonLdNodes(el.textContent || '');
    for (const obj of nodes) {
      const rawType = obj['@type'];
      const typeVal = Array.isArray(rawType) ? rawType.map(String).join(' ') : String(rawType || '');
      if (/\bVideoObject\b/i.test(typeVal)) {
        for (const key of ['embedUrl', 'contentUrl']) {
          const val = obj[key];
          if (typeof val === 'string' && val.trim()) {
            jsonLdVideoUrls.push(val.trim());
          }
        }
      }
      if (typeVal === 'Movie' || typeVal === 'TVSeries') {
        jsonLdType = typeVal;
        if (obj.sameAs && !jsonLdImdbId) {
          const sameAsStr = Array.isArray(obj.sameAs) ? obj.sameAs.join(' ') : String(obj.sameAs);
          const foundId = extractImdbIdFromText(sameAsStr);
          if (foundId) jsonLdImdbId = foundId;
        }
        if (obj.name && !jsonLdTitle) jsonLdTitle = cleanText(String(obj.name));
        if (obj.description && !jsonLdDesc) jsonLdDesc = cleanText(String(obj.description));
        if (obj.image && !jsonLdImage) {
          const imgUrl = extractJsonLdImageUrl(obj.image);
          if (imgUrl) jsonLdImage = resolveUrl(sourceUrl, imgUrl);
        }
        if (obj.trailer && !jsonLdTrailer) {
          const trObj = obj.trailer as Record<string, unknown>;
          const rawTr =
            typeof obj.trailer === 'string'
              ? obj.trailer
              : String(trObj?.embedUrl || trObj?.url || trObj?.contentUrl || '');
          const normTr = normalizeTrailerUrlBrowser(rawTr);
          if (normTr) jsonLdTrailer = normTr;
        }
        const aggRating = obj.aggregateRating as Record<string, unknown> | undefined;
        if (aggRating?.ratingValue) {
          const val = parseFloat(String(aggRating.ratingValue));
          if (!Number.isNaN(val) && val > 0 && val <= 10) jsonLdImdb = val;
        }
        if (Array.isArray(obj.actor)) {
          for (const act of obj.actor.slice(0, 16)) {
            const actObj = act as Record<string, unknown> | null;
            const nm = cleanText(
              typeof act === 'string' ? act : String(actObj?.name || '')
            );
            const rawImg = actObj?.image ? extractJsonLdImageUrl(actObj.image) : '';
            const resolvedAvatar = rawImg
              ? upgradeKnownImageUrlScraper(resolveUrl(sourceUrl, rawImg))
              : '';
            if (nm) {
              jsonLdCast.push({
                name: nm,
                role: 'ممثل',
                initials: nm.slice(0, 2).toUpperCase(),
                ...(resolvedAvatar ? { avatarUrl: resolvedAvatar } : {}),
              });
            }
          }
        }
      }
    }
  });

  // 2. Title (exclude site header/logo chrome h1 tags like "توب سينما TopCinema", allow <article><header><h1>)
  const TITLE_CHROME_EXCLUSION_SEL =
    'body > header, nav, footer, aside, .navbar, .topbar, .site-header, .main-header, .top-header, .brand, .logo, .Logo--Area, .logo-area, .site-logo, .site-title, [class*="logo"], [class*="Logo"], [id*="logo"], [id*="Logo"]';
  const CONTENT_CONTAINER_SEL =
    'main, article, .single-post, .single-content, .post, .movie-info, .MasterSingleMeta, .SingleDetails';
  const pickNonChromeTitle = (selector: string): string => {
    const els = Array.from(doc.querySelectorAll(selector));
    for (const el of els) {
      if (el.closest(TITLE_CHROME_EXCLUSION_SEL)) continue;
      const hdr = el.closest('header, .header');
      if (hdr && !hdr.closest(CONTENT_CONTAINER_SEL)) continue;
      const rawCandidate =
        cleanText(el.textContent) ||
        cleanText(el.getAttribute('content')) ||
        cleanText(el.getAttribute('title')) ||
        cleanText(el.getAttribute('data-title'));
      const cleaned = cleanScrapedItemTitle(rawCandidate, sourceUrl);
      if (cleaned) return cleaned;
    }
    return '';
  };

  const ogTitle = cleanText(doc.querySelector('meta[property="og:title"]')?.getAttribute('content'));
  const contentH1Title =
    pickNonChromeTitle(
      '.single-title, main h1, article h1, .entry-title, [itemprop="name"], .movie-title h1, .title-box h1, .post-title, h1.post__name, .post__name, .MasterSingleMeta h1, h1[itemprop="name"], h1.Title, .InfoBox h1, .Title--Single'
    ) || pickNonChromeTitle('h1');
  const docTitle = cleanText(doc.querySelector('title')?.textContent);

  const deriveSlugFallbackTitle = (rawUrl: string): string => {
    try {
      const segs = decodeURIComponent(new URL(rawUrl).pathname)
        .split('/')
        .map((s) => s.trim())
        .filter(Boolean);
      const last = segs[segs.length - 1] || '';
      if (!last || /^(?:index|home|watch|play|movie|series)$/i.test(last)) return '';
      const humanized = last.replace(/[-_]+/g, ' ').replace(/\.(?:html?|php)$/i, '').trim();
      const cleaned = cleanScrapedItemTitle(humanized, rawUrl);
      return cleaned;
    } catch {
      return '';
    }
  };

  const candidateTitles = [
    jsonLdTitle,
    contentH1Title,
    ogTitle,
    docTitle,
  ]
    .map((cand) => cleanScrapedItemTitle(cand, sourceUrl))
    .filter(Boolean);

  const rawTitle = candidateTitles[0] || deriveSlugFallbackTitle(sourceUrl) || 'عمل مستورد جديد';
  const title = rawTitle.slice(0, 200);

  const cleanEnglish = extractCleanEnglishTitleCandidate(
    [jsonLdTitle, contentH1Title, ogTitle, docTitle, title].find((c) => !isBrandOnlyTitle(c, sourceUrl)) ||
      title
  );
  const englishTitle =
    cleanEnglish && !isBrandOnlyTitle(cleanEnglish, sourceUrl)
      ? cleanEnglish
      : !isBrandOnlyTitle(title, sourceUrl)
        ? title
        : '';

  // 3. Separate Poster (2:3) & Landscape Backdrop (16:9)
  const rawOgImage = upgradeKnownImageUrlScraper(
    resolveUrl(
      sourceUrl,
      doc.querySelector('meta[property="og:image:secure_url"]')?.getAttribute('content') ||
        doc.querySelector('meta[property="og:image"]')?.getAttribute('content') ||
        doc.querySelector('meta[property="og:image:url"]')?.getAttribute('content') ||
        doc.querySelector('link[rel="image_src"]')?.getAttribute('href')
    )
  );
  const ogImage = isJunkImageCandidate(rawOgImage) ? '' : rawOgImage;

  const rawTwitterImage = upgradeKnownImageUrlScraper(
    resolveUrl(
      sourceUrl,
      doc.querySelector('meta[name="twitter:image:src"]')?.getAttribute('content') ||
        doc.querySelector('meta[name="twitter:image"]')?.getAttribute('content')
    )
  );
  const twitterImage = isJunkImageCandidate(rawTwitterImage) ? '' : rawTwitterImage;

  const safeJsonLdImage = isJunkImageCandidate(jsonLdImage)
    ? ''
    : upgradeKnownImageUrlScraper(jsonLdImage);

  const strictSinglePoster =
    pickFirstValidImageFromSelectorsBrowser(
      doc,
      '.single-poster img, .single-right img, .movie-poster img, .film-poster img, .entry-poster img, img[itemprop="image"], meta[itemprop="image"], link[rel="image_src"]',
      sourceUrl,
      true
    ) ||
    pickFirstValidImageFromSelectorsBrowser(
      doc,
      '.single-poster, .single-right, .movie-poster, .film-poster, .entry-poster, [data-poster]',
      sourceUrl,
      true
    );

  const genericPoster =
    strictSinglePoster ||
    pickFirstValidImageFromSelectorsBrowser(
      doc,
      '.poster img, .pm-video-thumb img, .video-thumb img, .Thumb--GridItem img, .Poster--Block img',
      sourceUrl,
      true
    ) ||
    pickFirstValidImageFromSelectorsBrowser(
      doc,
      '.poster, .Thumb--GridItem, .Poster--Block, [data-bg]',
      sourceUrl,
      true
    );

  const singlePoster = strictSinglePoster || genericPoster;

  const fallbackBodyPoster =
    singlePoster || ogImage || safeJsonLdImage || twitterImage
      ? ''
      : pickFirstValidImageFromSelectorsBrowser(
          doc,
          '.post-body img, .entry-content img, main img, article img',
          sourceUrl,
          true
        );

  const explicitBackdrop =
    pickFirstValidImageFromSelectorsBrowser(
      doc,
      '.backdrop img, .hero img, .hero-bg img, .cover img, .single-cover img, .movie-backdrop img, .single-cover, .movie-backdrop',
      sourceUrl,
      true
    ) ||
    upgradeKnownImageUrlScraper(
      resolveUrl(sourceUrl, doc.querySelector('video')?.getAttribute('poster') || undefined)
    );

  const cleanCandidates = [
    strictSinglePoster,
    safeJsonLdImage,
    ogImage,
    genericPoster,
    twitterImage,
    fallbackBodyPoster,
  ].filter(Boolean);
  const preferredCleanPoster = cleanCandidates.find((u) => !isLowTrustScrapedPosterUrl(u));
  const poster = preferredCleanPoster || cleanCandidates[0] || '';

  const cleanExplicitBackdrop = isJunkImageCandidate(explicitBackdrop) ? '' : explicitBackdrop;
  const backdrop =
    cleanExplicitBackdrop && cleanExplicitBackdrop !== poster
      ? cleanExplicitBackdrop
      : twitterImage && twitterImage !== poster
        ? twitterImage
        : ogImage && ogImage !== poster
          ? ogImage
          : '';

  const extractedImdbId = jsonLdImdbId || extractImdbIdFromText(html);

  // 4. Story
  const storySelector = cleanText(
    doc.querySelector('.single-story, .story, .post-story, .description, [itemprop="description"]')
      ?.textContent
  );
  const ogDesc = cleanText(
    doc.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
      doc.querySelector('meta[name="description"]')?.getAttribute('content')
  );
  const story = (storySelector || jsonLdDesc || ogDesc || title).slice(0, 2500);

  // 5. Taxonomy & Metadata
  const categories: string[] = [];
  const genres: string[] = [];
  let year = '';
  let country = '';
  let language = '';
  let quality = '';
  let duration = '';

  const allTagsText: string[] = [];
  doc
    .querySelectorAll('a[rel="tag"], .labels a, .single-details a, .single-info a, .tags a')
    .forEach((el) => {
      const t = cleanText(el.textContent);
      if (t) allTagsText.push(t);
    });

  for (const tag of allTagsText) {
    if (tag.startsWith('categories:')) {
      categories.push(tag.replace('categories:', '').trim());
    } else if (tag.startsWith('type:')) {
      genres.push(tag.replace('type:', '').trim());
    } else if (tag.startsWith('year:')) {
      year = tag.replace('year:', '').trim();
    } else if (tag.startsWith('country:')) {
      country = tag.replace('country:', '').trim();
    } else if (tag.startsWith('language:')) {
      language = tag.replace('language:', '').trim();
    } else if (tag.startsWith('quality:')) {
      quality = tag.replace('quality:', '').trim();
    } else if (
      /^(افلام|مسلسلات|رمضان|مصارعة|عروض|برامج|المسرحيات)/.test(tag) &&
      !categories.includes(tag)
    ) {
      categories.push(tag);
    } else if (
      /^(اكشن|دراما|كوميديا|رعب|خيال|مغامرة|فانتازيا|جريمة|غموض|إثارة|تشويق|تاريخي|رومانسي)/.test(
        tag
      ) &&
      !genres.includes(tag)
    ) {
      genres.push(tag);
    }
  }

  const allScriptsText = Array.from(doc.querySelectorAll('script'))
    .map((el) => el.textContent || '')
    .join('\n');

  const pmDurationMatch = allScriptsText.match(/duration_str\s*:\s*["']([^"']+)["']/i);
  if (pmDurationMatch) {
    const parts = pmDurationMatch[1].split(':').map((n) => parseInt(n, 10));
    if (parts.length === 3 && !parts.some(Number.isNaN)) {
      const mins = parts[0] * 60 + parts[1];
      if (mins > 0) duration = `${mins} دقيقة`;
    } else if (parts.length === 2 && !parts.some(Number.isNaN) && parts[0] > 0) {
      duration = `${parts[0]} دقيقة`;
    }
  }

  const bodyText = cleanText(doc.body?.textContent || '');
  if (!year) {
    const yMatch = (rawTitle + ' ' + bodyText.slice(0, 2500)).match(/\b(20[1-3]\d|19\d\d)\b/);
    year = yMatch ? yMatch[1] : '2026';
  }
  if (!quality) {
    const qMatch = (rawTitle + ' ' + bodyText.slice(0, 2500)).match(
      /\b(4K UHD|4K|2160p|BluRay|WEB-DL|WEBRip|HDTV|Full HD|1080p|720p|HDCAM|HD)\b/i
    );
    quality = qMatch ? qMatch[1].toUpperCase() : 'WEB-DL';
  }
  if (!duration) {
    const dMatch = bodyText.match(/(\d{2,3})\s*(?:دقيقة|min|m\b)/i);
    duration = dMatch ? `${dMatch[1]} دقيقة` : '120 دقيقة';
  }

  let imdb = jsonLdImdb;
  if (!imdb) {
    const imdbText = cleanText(
      doc.querySelector('.single-imdb, .imdb, [class*="imdb"]')?.textContent
    );
    const m = (imdbText + ' ' + bodyText.slice(0, 3000)).match(
      /(?:IMDb[^\d]{0,15}|تقييم[^\d]{0,15})([1-9](?:\.\d)?)/i
    );
    if (m) imdb = parseFloat(m[1]);
  }
  const hasExplicitImdbRating = Boolean(imdb && imdb > 0 && imdb <= 10);
  if (!hasExplicitImdbRating) imdb = 7.8;

  let kind: MediaKind = 'movie';
  const strongMoviePage = hasStrongMovieSignals({
    title: rawTitle,
    englishTitle,
    url: sourceUrl,
    jsonLdType,
    categories,
  });
  const titleOnlySeriesCue =
    /(?:^|\s)(?:مسلسل|الموسم|موسم\s*\d+|الحلقة\s*\d+|حلقات)(?:\s|$)|\b(?:S\d{1,2}E\d{1,2}|Season\s*\d+)\b/i.test(
      `${rawTitle} ${contentH1Title}`
    );

  if (/مصارعة|wwe|wrestlemania|raw|smackdown/i.test(rawTitle + ' ' + categories.join(' '))) {
    kind = 'wrestling';
  } else if (
    jsonLdType === 'TVSeries' ||
    titleOnlySeriesCue ||
    (!strongMoviePage && /مسلسل|الموسم|الحلقة|حلقات/.test(rawTitle + ' ' + categories.join(' ')))
  ) {
    kind = 'series';
  } else if (!strongMoviePage && /مسرحية|برنامج/.test(rawTitle + ' ' + categories.join(' '))) {
    kind = 'tv';
  }

  const normalizedCategories = sanitizeCategoriesForKind(categories, kind, {
    title: rawTitle,
    englishTitle,
    country,
    language,
    genres,
  });
  categories.length = 0;
  categories.push(...normalizedCategories);
  if (genres.length === 0) {
    genres.push('دراما', 'إثارة');
  }

  let sourceOrigin = '';
  try {
    if (sourceUrl) sourceOrigin = new URL(sourceUrl).origin;
  } catch {
    // ignore
  }

  // 5b. Trailer extraction
  let trailerUrl = jsonLdTrailer || '';
  const trySetTrailer = (rawCandidate: string | undefined | null) => {
    if (trailerUrl || !rawCandidate) return;
    const resolved = resolveUrl(sourceUrl, rawCandidate) || rawCandidate.trim();
    const norm = normalizeTrailerUrlBrowser(resolved);
    if (norm) trailerUrl = norm;
  };

  doc
    .querySelectorAll(
      '[data-trailer], [data-youtube], .trailer iframe, #trailer iframe, .trailer a, #trailer a, a[href*="youtube.com/watch"], a[href*="youtu.be/"], iframe[src*="youtube.com"], iframe[src*="youtube-nocookie.com"], iframe[data-src*="youtube"]'
    )
    .forEach((el) => {
      if (trailerUrl) return;
      trySetTrailer(el.getAttribute('data-trailer'));
      trySetTrailer(el.getAttribute('data-youtube'));
      trySetTrailer(el.getAttribute('href'));
      trySetTrailer(el.getAttribute('src'));
      trySetTrailer(el.getAttribute('data-src'));
    });

  if (!trailerUrl && allScriptsText) {
    const ytScriptMatch = allScriptsText.match(
      /https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|embed\/)|youtube-nocookie\.com\/embed\/|youtu\.be\/)[A-Za-z0-9_-]{11}/i
    );
    if (ytScriptMatch?.[0]) trySetTrailer(ytScriptMatch[0]);
  }

  // 6. Watch Servers
  const serversMap = new Map<string, StreamServer>();

  const pushEmbedServer = (rawCandidate: string, preferredName?: string) => {
    const cleanedCandidate = unwrapWrapperStreamUrl(
      String(rawCandidate || '').replace(/&amp;/gi, '&').trim()
    );
    const resolvedRaw = resolveUrl(sourceUrl, cleanedCandidate);
    const src = unwrapWrapperStreamUrl(resolvedRaw);
    if (!src) return;
    if (/\.(jpg|jpeg|png|webp|gif|svg|ico)(\?|$)/i.test(src)) return;
    if (isYoutubeUrlBrowser(src)) {
      trySetTrailer(src);
      return;
    }
    if (isLikelyNonVideoWebsiteUrl(src, sourceOrigin)) return;

    const existing = serversMap.get(src);
    if (existing) {
      if (preferredName && /^سيرفر\s*\d+$/i.test(existing.name)) {
        existing.name = cleanBrowserServerName(preferredName, src, serversMap.size - 1);
        const srvQuality = extractBrowserServerQuality(preferredName, existing.quality || quality);
        existing.quality = srvQuality;
        if (existing.mode === 'embed') existing.tag = srvQuality;
      }
      return;
    }

    const seqNum = serversMap.size + 1;
    const isDirectStream = /\.(mp4|m3u8|webm|ogg)(\?|$)/i.test(src);
    const srvQuality = extractBrowserServerQuality(preferredName || '', quality);
    serversMap.set(src, {
      id: `srv-ext-${seqNum}`,
      name: cleanBrowserServerName(preferredName, src, seqNum - 1),
      mode: isDirectStream ? 'url' : 'embed',
      url: src,
      embedCode: isDirectStream ? '' : `<iframe src="${src}" frameborder="0" allowfullscreen></iframe>`,
      quality: srvQuality,
      speed: 'سريع',
      tag: isDirectStream ? 'MP4' : srvQuality,
    });
  };

  const ajaxEmbedIds: { id: string; label: string }[] = [];
  const seenAjaxIds = new Set<string>();

  const decodeMultiLayerBrowser = (val: string): string => {
    let current = unescapeScriptAndHtmlBrowser(val.trim());
    if (/^(https?:)?\/\//i.test(current) || /<(?:iframe|video|source|embed)\b/i.test(current)) {
      return current;
    }
    if (/(?:https?%3A%2F%2F|%3Ciframe)/i.test(current)) {
      try {
        current = decodeURIComponent(current);
      } catch {
        // ignore
      }
      if (/^(https?:)?\/\//i.test(current) || /<(?:iframe|video|source|embed)\b/i.test(current)) {
        return current;
      }
    }
    for (let layer = 0; layer < 2; layer++) {
      if (!/^[A-Za-z0-9+/=_-]{16,}$/.test(current)) break;
      const decoded = decodeBase64Safe(current);
      if (!decoded || decoded === current) break;
      current = unescapeScriptAndHtmlBrowser(decoded);
      if (/https?:\/\/|<(?:iframe|video|source|embed)\b/i.test(current)) {
        return current;
      }
    }
    return current;
  };

  // Scan clickable server buttons FIRST so real names, order, and qualities are preserved cleanly
  doc
    .querySelectorAll(
      '[data-stream-url], [data-embed-url], [data-embed], [data-iframe], [data-server], [data-video], [data-url], [data-watch], [data-link], [data-play], [data-href], [data-player], [data-frame], [data-file], [data-stream], [data-qu], [onclick], li[data-src], button[data-src], a[data-src], .WatchList li[href], .WatchList li a[href], .servers li a[href]'
    )
    .forEach((el) => {
      if (el.tagName.toLowerCase() === 'img') return;
      if (el.closest('header, nav, footer, .ads, .banner, .pm-ads-banner, .trailer, #trailer')) return;
      const rawAttrVal =
        el.getAttribute('data-stream-url') ||
        el.getAttribute('data-embed-url') ||
        el.getAttribute('data-embed') ||
        el.getAttribute('data-iframe') ||
        el.getAttribute('data-server') ||
        el.getAttribute('data-video') ||
        el.getAttribute('data-url') ||
        el.getAttribute('data-watch') ||
        el.getAttribute('data-link') ||
        el.getAttribute('data-play') ||
        el.getAttribute('data-href') ||
        el.getAttribute('data-player') ||
        el.getAttribute('data-frame') ||
        el.getAttribute('data-file') ||
        el.getAttribute('data-stream') ||
        el.getAttribute('data-qu') ||
        el.getAttribute('data-src') ||
        el.getAttribute('href');

      const onclickVal = el.getAttribute('onclick') || '';
      let attrVal = rawAttrVal || '';
      if ((!attrVal || attrVal === '#' || attrVal.startsWith('javascript:')) && onclickVal) {
        const atobInOnclick = onclickVal.match(/atob\(\s*["']([A-Za-z0-9+/=_-]{16,})["']\s*\)/i);
        const urlInOnclick = onclickVal.match(/https?:\/\/[^"'\s<>)]+/i);
        const fnArgInOnclick = onclickVal.match(
          /(?:openEmbed|loadServer|changePlayer|goServer|playServer|setPlayer|watchServer|iframeSrc|player|play)\s*\(\s*["']([^"']+)["']/i
        );
        attrVal = atobInOnclick?.[1] || urlInOnclick?.[0] || fnArgInOnclick?.[1] || '';
      }
      if (!attrVal) return;

      let candidateUrl = decodeMultiLayerBrowser(attrVal);
      const iframeMatch = candidateUrl.match(/src=["']([^"']+)["']/i);
      if (iframeMatch) candidateUrl = iframeMatch[1];

      const attrLbl = cleanText(el.getAttribute('data-server-label'));
      const attrQual = cleanText(el.getAttribute('data-server-quality'));
      const btnText = attrLbl
        ? attrQual
          ? `${attrLbl} ${attrQual}`
          : attrLbl
        : extractCleanElementLabelBrowser(el);

      const isTopCinemaAjaxItem =
        el.classList.contains('server--item') &&
        Boolean(el.getAttribute('data-id')) &&
        el.getAttribute('data-server') !== null;
      const isAnimeLuxeAjaxItem = el.getAttribute('data-source-index') !== null;

      if (/^[0-9a-zA-Z_-]{1,24}$/.test(candidateUrl) && !/[./:?]/.test(candidateUrl)) {
        if (isTopCinemaAjaxItem || isAnimeLuxeAjaxItem) return;
        if (!seenAjaxIds.has(candidateUrl)) {
          seenAjaxIds.add(candidateUrl);
          ajaxEmbedIds.push({ id: candidateUrl, label: btnText || `سيرفر ${ajaxEmbedIds.length + 1}` });
        }
        return;
      }
      pushEmbedServer(candidateUrl, btnText || undefined);
    });

  // Check <select> server dropdowns (excluding season/episode selectors)
  doc
    .querySelectorAll(
      '.servers select, .WatchList select, [class*="server"] select, [id*="server"] select, [class*="watch"] select, [id*="watch"] select, select[class*="server"], select[id*="server"], select[class*="watch"], select[id*="watch"], select[name*="server"]'
    )
    .forEach((selEl) => {
      const selCls = `${selEl.getAttribute('class') || ''} ${selEl.getAttribute('id') || ''}`;
      if (/TabS|TabE|season|episode|موسم|حلقة/i.test(selCls)) return;
      selEl.querySelectorAll('option').forEach((optEl) => {
        const optRaw =
          optEl.getAttribute('data-embed') ||
          optEl.getAttribute('data-url') ||
          optEl.getAttribute('data-src') ||
          optEl.getAttribute('value') ||
          '';
        if (!optRaw) return;
        let cand = decodeMultiLayerBrowser(optRaw);
        const m = cand.match(/src=["']([^"']+)["']/i);
        if (m) cand = m[1];
        const label = cleanText(optEl.textContent);
        if (/^[0-9a-zA-Z_-]{1,24}$/.test(cand) && !/[./:?]/.test(cand)) {
          if (!seenAjaxIds.has(cand)) {
            seenAjaxIds.add(cand);
            ajaxEmbedIds.push({ id: cand, label: label || `سيرفر ${ajaxEmbedIds.length + 1}` });
          }
          return;
        }
        pushEmbedServer(cand, label || undefined);
      });
    });

  doc.querySelectorAll('iframe, embed[src], object[data]').forEach((el) => {
    if (el.closest('header, nav, footer, .ads, .banner, .pm-ads-banner, .trailer, #trailer')) return;
    const rawSrc =
      el.getAttribute('src') ||
      el.getAttribute('data-src') ||
      el.getAttribute('data-lazy-src') ||
      el.getAttribute('data') ||
      '';
    const titleAttr = cleanText(el.getAttribute('title'));
    pushEmbedServer(rawSrc, titleAttr || undefined);
  });

  // Check <noscript> for non-empty fallback iframes/video sources
  doc.querySelectorAll('noscript').forEach((el) => {
    if (el.closest('header, nav, footer, .ads, .banner, .pm-ads-banner, .trailer, #trailer')) return;
    const inner = el.innerHTML || el.textContent || '';
    if (!inner || !/<(?:iframe|video|source|embed)\b/i.test(inner)) return;
    try {
      const nDoc = parser.parseFromString(inner, 'text/html');
      nDoc.querySelectorAll('iframe, video, source, embed').forEach((mediaEl) => {
        const s = mediaEl.getAttribute('src') || mediaEl.getAttribute('data-src') || '';
        if (s && s.trim()) {
          pushEmbedServer(s, cleanText(mediaEl.getAttribute('title')) || undefined);
        }
      });
    } catch {
      // ignore
    }
  });

  const serverButtonLabels = Array.from(
    doc.querySelectorAll(
      '.server-btn, .WatchList li, .servers li, .watch-servers button, .servers-list button, .server-item, .btn-service'
    )
  )
    .map((el) => extractCleanElementLabelBrowser(el))
    .filter(Boolean);

  doc.querySelectorAll('script').forEach((el) => {
    const scriptText = el.textContent || '';
    if (!scriptText || scriptText.length < 15) return;

    let unescaped = unescapeScriptAndHtmlBrowser(scriptText);
    if (/(?:https?%3A%2F%2F|%3Ciframe)/i.test(unescaped)) {
      try {
        unescaped = decodeURIComponent(unescaped);
      } catch {
        // ignore
      }
    }

    const iframeSrcRegex = /<(?:iframe|embed|source|video)[^>]+src=["'](https?:\/\/[^"'\s<>]+)["']/gi;
    let match: RegExpExecArray | null;
    let scriptServerIdx = 0;
    while ((match = iframeSrcRegex.exec(unescaped)) !== null) {
      const label = serverButtonLabels[scriptServerIdx] || undefined;
      pushEmbedServer(match[1], label);
      scriptServerIdx++;
    }

    const atobRegex = /atob\(\s*["']([A-Za-z0-9+/=_-]{16,})["']\s*\)/gi;
    let b64Match: RegExpExecArray | null;
    while ((b64Match = atobRegex.exec(scriptText)) !== null) {
      const decoded = decodeMultiLayerBrowser(b64Match[1]);
      if (/<script/i.test(decoded)) continue;
      const srcInDecoded = decoded.match(/src=["'](https?:\/\/[^"'\s<>]+)["']/i)?.[1] || decoded;
      if (/^https?:\/\//i.test(srcInDecoded) && !IGNORED_EMBED_HOSTS_BROWSER_REGEX.test(srcInDecoded)) {
        pushEmbedServer(srcInDecoded);
      }
    }

    const jsArrayVarRegex =
      /(?:var|let|const|window\.)?\s*(?:servers|embeds|players|watchLinks|watch_servers|streamLinks|videoLinks|sources|playlist|serverList)\s*=\s*[\[{]([\s\S]{5,18000}?)[\]}]/gi;
    let arrMatch: RegExpExecArray | null;
    while ((arrMatch = jsArrayVarRegex.exec(unescaped)) !== null) {
      const urlRegex = /https?:\/\/[^\s"'<>\\`]+/gi;
      let uMatch: RegExpExecArray | null;
      let arrIdx = 0;
      while ((uMatch = urlRegex.exec(arrMatch[1])) !== null) {
        if (!IGNORED_EMBED_HOSTS_BROWSER_REGEX.test(uMatch[0])) {
          const label = serverButtonLabels[arrIdx] || undefined;
          pushEmbedServer(uMatch[0], label);
          arrIdx++;
        }
      }
    }

    const jsPropRegex = /(?:src|file|url|embed|embed_url|link|watch|frame)\s*:\s*["'](https?:\/\/[^"'\s<>]+)["']/gi;
    let propMatch: RegExpExecArray | null;
    while ((propMatch = jsPropRegex.exec(unescaped)) !== null) {
      if (!IGNORED_EMBED_HOSTS_BROWSER_REGEX.test(propMatch[1])) {
        pushEmbedServer(propMatch[1]);
      }
    }

    const anyUrlRegex = /https?:\/\/[^\s"'<>\\`)]+/gi;
    let anyMatch: RegExpExecArray | null;
    while ((anyMatch = anyUrlRegex.exec(unescaped)) !== null) {
      const cand = anyMatch[0].replace(/[;,]+$/, '');
      if (isKnownVideoEmbedUrlBrowser(cand) && !IGNORED_EMBED_HOSTS_BROWSER_REGEX.test(cand)) {
        pushEmbedServer(cand);
      }
    }

    // Lodynet PostData.ServersWatch + TokenPlus1/TokenVidlo
    for (const lodySrv of extractLodynetPostDataServers(scriptText)) {
      pushEmbedServer(lodySrv.url, lodySrv.name);
    }

    // MyCima / obfuscated String.fromCharCode HTML chunks
    for (const decodedChunk of decodeFromCharCodeScripts(scriptText)) {
      const subIframeRe = /<(?:iframe|embed|source|video)[^>]+src=["']([^"'\s<>]+)["']/gi;
      let sfm: RegExpExecArray | null;
      let foundIframe = false;
      while ((sfm = subIframeRe.exec(decodedChunk)) !== null) {
        foundIframe = true;
        pushEmbedServer(sfm[1]);
      }
      if (!foundIframe && /^https?:\/\//i.test(decodedChunk.trim())) {
        pushEmbedServer(decodedChunk.trim());
      }
    }
  });

  doc.querySelectorAll('video source, video').forEach((el) => {
    const src = resolveUrl(sourceUrl, el.getAttribute('src') || el.getAttribute('data-src'));
    if (!src || serversMap.has(src) || isLikelyNonVideoWebsiteUrl(src, sourceOrigin)) return;
    const seqNum = serversMap.size + 1;
    const label = cleanText(el.getAttribute('title') || el.getAttribute('data-label'));
    serversMap.set(src, {
      id: `srv-vid-${seqNum}`,
      name: cleanBrowserServerName(label || undefined, src, seqNum - 1),
      mode: 'url',
      url: src,
      embedCode: '',
      quality: extractBrowserServerQuality(label || '', quality),
      speed: 'فائق',
      tag: 'MP4',
    });
  });

  // 7. Downloads & Subpage Hints
  const downloadsMap = new Map<string, DownloadMirror>();

  const candidateOriginsSet = new Set<string>();
  const addOriginCand = (maybeUrl: string | undefined | null) => {
    if (!maybeUrl) return;
    try {
      const u = new URL(maybeUrl.trim());
      if (['http:', 'https:'].includes(u.protocol) && u.hostname !== 'example.com' && !isBlockedHost(u.hostname)) {
        candidateOriginsSet.add(u.origin);
      }
    } catch {
      // ignore
    }
  };
  addOriginCand(doc.querySelector('link[rel="canonical"]')?.getAttribute('href'));
  addOriginCand(doc.querySelector('meta[property="og:url"]')?.getAttribute('content'));
  if (sourceOrigin && !sourceOrigin.includes('example.com')) candidateOriginsSet.add(sourceOrigin);

  const wpAjaxPosts: WpAjaxPostHintBrowser[] = [];
  const seenWpAjax = new Set<string>();
  if (sourceOrigin) {
    doc.querySelectorAll('[data-post]').forEach((el) => {
      const postId = cleanText(el.getAttribute('data-post'));
      if (!postId) return;
      const nume = cleanText(el.getAttribute('data-nume'));
      const type = cleanText(el.getAttribute('data-type'));
      const action = cleanText(el.getAttribute('data-action')) || 'doo_player_ajax';
      if (!nume && !type && !el.getAttribute('data-action') && !el.classList.contains('dooplay_player_option')) return;
      const label = extractCleanElementLabelBrowser(el);
      const key = `${action}:${postId}:${nume}:${type}`;
      if (seenWpAjax.has(key)) return;
      seenWpAjax.add(key);
      wpAjaxPosts.push({
        endpoint: `${sourceOrigin}/wp-admin/admin-ajax.php`,
        action,
        postId,
        nume: nume || undefined,
        type: type || undefined,
        label: label || undefined,
      });
    });

    const ajaxtMatch = allScriptsText.match(/AjaxtURL\s*=\s*["']([^"']+)["']/i);
    const bodyPostMatch = (doc.body?.className || '').match(/\bpostid-(\d+)\b/i);
    const postIdFromPage =
      bodyPostMatch?.[1] ||
      cleanText(
        doc.querySelector('[data-post], [data-id]')?.getAttribute('data-post') ||
          doc.querySelector('[data-id]')?.getAttribute('data-id')
      );
    if (ajaxtMatch?.[1] && postIdFromPage) {
      const baseAjaxt = resolveUrl(sourceUrl, ajaxtMatch[1]).replace(/\/+$/, '');
      if (baseAjaxt) {
        const key = `twatch:${baseAjaxt}:${postIdFromPage}`;
        if (!seenWpAjax.has(key)) {
          seenWpAjax.add(key);
          wpAjaxPosts.push({
            endpoint: `${baseAjaxt}/Single/TWatch.php`,
            action: 'twatch',
            postId: postIdFromPage,
          });
        }
      }
    }
  }

  const watchForms: WatchFormHintBrowser[] = [];
  doc.querySelectorAll('form').forEach((formEl) => {
    const rawAction = formEl.getAttribute('action') || '';
    const actionUrl = resolveUrl(sourceUrl, rawAction || sourceUrl);
    const btnText = Array.from(formEl.querySelectorAll('button, input[type="submit"]'))
      .map((b) => b.textContent || '')
      .join(' ');
    const formClsId = cleanText(`${formEl.getAttribute('id') || ''} ${formEl.getAttribute('class') || ''} ${btnText}`);
    if (!actionUrl || /search|login|register|comment|newsletter|بحث/i.test(formClsId)) return;
    if (!/watch|play|embed|player|مشاهدة|سيرفر|تحميل/i.test(`${actionUrl} ${formClsId}`)) return;
    const method = (formEl.getAttribute('method') || 'GET').trim().toUpperCase() === 'POST' ? 'POST' : 'GET';
    const params: Record<string, string> = {};
    formEl.querySelectorAll('input[name]').forEach((inp) => {
      const name = inp.getAttribute('name');
      if (!name) return;
      const type = (inp.getAttribute('type') || '').toLowerCase();
      if (type === 'submit' || type === 'button') {
        if (!params[name] && inp.getAttribute('value')) params[name] = inp.getAttribute('value') || '';
        return;
      }
      params[name] = inp.getAttribute('value') || '';
    });
    watchForms.push({ action: actionUrl, method, params });
  });

  const hints: SubpageHints = {
    ajaxEmbedIds,
    candidateOrigins: Array.from(candidateOriginsSet),
    watchForms: watchForms.slice(0, 4),
    wpAjaxPosts: wpAjaxPosts.slice(0, 15),
    hasExplicitImdbRating,
  };

  const ignoredDownloadHosts =
    /facebook\.com|twitter\.com|x\.com|t\.me|telegram|whatsapp|instagram|youtube\.com|tiktok\.com|pinterest|linkedin|plus\.google\.com|google\.com\/search|sharer\.php|\/share\?/i;
  const knownMirrorRegex =
    /(mediafire|mega\.nz|drive\.google|gofile|1fichier|pixeldrain|uqload|streamtape|dood|filemoon|liiivideo|vidmoly|vidspeed|anafast|vidoba|abyssplayer|mp4plus|bysetayico|filelions|streamwish|earnvids|voe\.sx|mixdrop|krakenfiles|turbobit|rapidgator|nitroflare)/i;

  const watchCandidates: { url: string; score: number }[] = [];
  const sourceIdVal = extractBrowserEpisodeId(sourceUrl);
  const canonicalSourceUrl = canonicalizeCompareUrlBrowser(sourceUrl);
  let sourceHost = '';
  try {
    if (sourceUrl) sourceHost = new URL(sourceUrl).hostname;
  } catch {
    // ignore
  }

  for (const jvUrl of jsonLdVideoUrls) {
    const resolvedJv = resolveUrl(sourceUrl, jvUrl);
    if (!resolvedJv) continue;
    try {
      const ju = new URL(resolvedJv);
      if (sameRootDomainBrowser(sourceHost, ju.hostname) && !/\.(mp4|m3u8|webm)(\?|$)/i.test(ju.pathname)) {
        watchCandidates.push({ url: resolvedJv, score: 42 });
      } else {
        pushEmbedServer(resolvedJv);
      }
    } catch {
      // ignore
    }
  }

  const metaRefresh = doc.querySelector('meta[http-equiv="refresh"]')?.getAttribute('content') || '';
  const metaRefreshMatch = metaRefresh.match(/url\s*=\s*([^;\s"']+)/i);
  if (metaRefreshMatch?.[1]) {
    const refreshUrl = resolveUrl(sourceUrl, metaRefreshMatch[1]);
    if (refreshUrl && canonicalizeCompareUrlBrowser(refreshUrl) !== canonicalSourceUrl) {
      try {
        const ru = new URL(refreshUrl);
        if (sameRootDomainBrowser(sourceHost, ru.hostname)) {
          watchCandidates.push({ url: refreshUrl, score: 45 });
        }
      } catch {
        // ignore
      }
    }
  }

  doc.querySelectorAll('a[href]').forEach((el, idx) => {
    const rawHref = el.getAttribute('href');
    const href = resolveUrl(sourceUrl, rawHref);
    const text = cleanText(el.textContent);
    const cls = cleanText(el.getAttribute('class'));
    if (!href || canonicalizeCompareUrlBrowser(href) === canonicalSourceUrl) return;

    let hrefHost = '';
    try {
      hrefHost = new URL(href).hostname;
    } catch {
      return;
    }

    const sameDomain = Boolean(sourceHost && sameRootDomainBrowser(sourceHost, hrefHost));

    const inIgnoredWatchParent =
      Boolean(
        el.closest(
          'header, nav, footer, .navbar, .ads, .banner, .pm-ads-banner, .ad-box, .sidebar, .widget, .related, .recommended, .comments, .tabcontent, .SeasonsEpisodes, .SeasonsList, .episodes-list, .episodes, [id^="Season"]'
        )
      ) && !/\b(xtgo|btnplay|watch-btn|watch)\b/i.test(cls);

    if (
      sameDomain &&
      !inIgnoredWatchParent &&
      (/play\.php|embed\.php|\/+watch(?:\/|$|\?)|\/+player(?:\/|$|\?)|\/+embed(?:[-/]|$|\?)/i.test(href) ||
        /\b(xtgo|btnplay|watch-btn)\b/i.test(cls) ||
        (/\bwatch\b/i.test(cls) && /watch|play|embed/i.test(href)) ||
        (/مشاهدة|شاهد/i.test(text) && /\b(play|watch|embed|vid=)\b/i.test(href)))
    ) {
      const candIdVal = extractBrowserEpisodeId(href);
      if (!(sourceIdVal && candIdVal && candIdVal !== sourceIdVal)) {
        let score = 0;
        if (sourceIdVal && candIdVal && candIdVal === sourceIdVal) score += 50;
        if (/\b(xtgo|btnplay|watch-btn)\b/i.test(cls)) score += 35;
        else if (/\bwatch\b/i.test(cls) && /watch|play|embed/i.test(href)) score += 30;
        if (/play\.php/i.test(href)) score += 22;
        if (/embed\.php/i.test(href)) score += 18;
        if (/\/+watch(?:\/|$|\?)|\/+player(?:\/|$|\?)|\/+embed(?:[-/]|$|\?)/i.test(href)) score += 18;
        if (/مشاهدة|شاهد|watch|play/i.test(text)) score += 8;
        if (!sourceIdVal && !candIdVal && /الموسم|الحلقة/i.test(text)) score -= 20;
        if (score > 0) watchCandidates.push({ url: href, score });
      }
    }

    if (
      sameDomain &&
      !hints.downloadSubpageUrl &&
      !el.closest('.pm-ads-banner, .ads, .banner') &&
      (/download\.php|\/downloads?\//i.test(href) ||
        (/تحميل/i.test(text) && /vid=|download/i.test(href)))
    ) {
      const candIdVal = extractBrowserEpisodeId(href);
      if (!(sourceIdVal && candIdVal && candIdVal !== sourceIdVal)) {
        hints.downloadSubpageUrl = href;
      }
    }

    if (downloadsMap.has(href)) return;

    const isFileOrMirrorPath =
      /\.(mp4|mkv|avi|zip)(\?|$)/i.test(href) ||
      /\/(d|dl|download)\/[a-z0-9_-]+/i.test(href) ||
      /op=download/i.test(href);

    const looksLikeExternalMirror =
      !sameDomain &&
      !ignoredDownloadHosts.test(href) &&
      (knownMirrorRegex.test(href) ||
        isFileOrMirrorPath ||
        Boolean(
          options?.isDownloadPage && !el.closest('header, nav, footer, .navbar, .menu')
        ));

    const looksLikeDirectButton =
      !sameDomain && !ignoredDownloadHosts.test(href) && /تحميل|download|سيرفر/i.test(text);

    if (
      !looksLikeExternalMirror &&
      !looksLikeDirectButton &&
      !(sameDomain && /\.(mp4|mkv|avi|zip)(\?|$)/i.test(href))
    ) {
      return;
    }

    let host = 'رابط تحميل';
    try {
      host = new URL(href).hostname.replace(/^www\./, '');
    } catch {
      // ignore
    }

    const qMatch = (text + ' ' + href).match(/\b(4K|2160p|1080p|720p|480p|360p)\b/i);
    downloadsMap.set(href, {
      id: `dl-ext-${idx + 1}`,
      host:
        text && text.length < 40 && !/^(download|تحميل)$/i.test(text)
          ? `${text} (${host})`
          : host,
      quality: qMatch ? qMatch[1] : quality,
      size: 'حسب السيرفر',
      format: /\.mkv/i.test(href) ? 'MKV' : 'MP4',
      url: href,
    });
  });

  if (allScriptsText) {
    const jsWatchMatches = allScriptsText.match(
      /["'](https?:\/\/[^"'\s<>]+\/(?:watch|play|player|play\.php\?[^"'\s<>]+|embed\.php\?[^"'\s<>]+))["']/gi
    );
    for (const rawM of jsWatchMatches || []) {
      const cleanM = rawM.slice(1, -1);
      if (canonicalizeCompareUrlBrowser(cleanM) === canonicalSourceUrl) continue;
      try {
        const u = new URL(cleanM);
        if (sameRootDomainBrowser(sourceHost, u.hostname)) {
          watchCandidates.push({ url: cleanM, score: 16 });
        }
      } catch {
        // ignore
      }
    }
  }

  if (watchCandidates.length > 0) {
    watchCandidates.sort((a, b) => b.score - a.score);
    const dedupWatch: string[] = [];
    const seenWatch = new Set<string>([canonicalSourceUrl]);
    for (const wc of watchCandidates) {
      const c = canonicalizeCompareUrlBrowser(wc.url);
      if (!c || seenWatch.has(c)) continue;
      seenWatch.add(c);
      dedupWatch.push(wc.url);
      if (dedupWatch.length >= 4) break;
    }
    if (dedupWatch.length > 0) {
      hints.watchSubpageCandidates = dedupWatch;
      hints.watchSubpageUrl = dedupWatch[0];
    }
  }

  if (!hints.downloadSubpageUrl && allScriptsText) {
    const jsDlMatch = allScriptsText.match(/["'](https?:\/\/[^"'\s<>]+\/+download\/?)["']/i);
    if (jsDlMatch?.[1]) hints.downloadSubpageUrl = jsDlMatch[1];
  }

  // 8. Multi-Season & Episodes (preserves seasonNumber, episode number, and original sourceUrl)
  const seasonsAccumulator = new Map<
    number,
    { seasonNumber: number; label: string; episodes: Map<number, EpisodeItem> }
  >();
  const seasonPageLinksMap = new Map<string, { seasonNumber: number; label: string; url: string }>();
  const forcedSeasonNum = options?.forcedSeasonNumber;

  const ensureSeasonBucket = (seasonNum: number, label?: string) => {
    const cleanNum = Number.isFinite(seasonNum) && seasonNum > 0 ? seasonNum : 1;
    let bucket = seasonsAccumulator.get(cleanNum);
    if (!bucket) {
      bucket = {
        seasonNumber: cleanNum,
        label: label || `الموسم ${String(cleanNum).padStart(2, '0')}`,
        episodes: new Map(),
      };
      seasonsAccumulator.set(cleanNum, bucket);
    } else if (label && /^الموسم\s+\d+$/.test(bucket.label) && !/^الموسم\s+\d+$/.test(label)) {
      bucket.label = label;
    }
    return bucket;
  };

  const totalExtractedCount = () => {
    let n = 0;
    for (const s of seasonsAccumulator.values()) n += s.episodes.size;
    return n;
  };

  const addEpisodeToSeason = (
    seasonNum: number,
    seasonLabel: string | undefined,
    epNum: number,
    epTitle: string,
    epHref: string
  ) => {
    if (!epNum || epNum <= 0 || !epHref || totalExtractedCount() >= 250) return;
    const targetSeason = forcedSeasonNum || seasonNum || 1;
    const bucket = ensureSeasonBucket(targetSeason, seasonLabel);
    if (!bucket.episodes.has(epNum)) {
      bucket.episodes.set(epNum, {
        number: epNum,
        title: (epTitle || `الحلقة ${epNum}`).slice(0, 80),
        duration: '45 دقيقة',
        quality,
        watchUrl: epHref,
        sourceUrl: epHref,
      });
    }
  };

  const recordSeasonPageLink = (seasonNum: number, label: string, rawHref: string | undefined) => {
    const resolved = resolveUrl(sourceUrl, rawHref);
    if (!resolved) return;
    const canon = canonicalizeCompareUrlBrowser(resolved);
    if (!canon || canon === canonicalSourceUrl) return;
    if (!seasonPageLinksMap.has(canon)) {
      seasonPageLinksMap.set(canon, {
        seasonNumber: seasonNum,
        label: label || `الموسم ${String(seasonNum).padStart(2, '0')}`,
        url: resolved,
      });
    }
  };

  doc
    .querySelectorAll(
      '.SeasonsList a[href], .seasons-sec a[href], .seasons-list a[href], .TabS a[href], a[data-season][href], a[href*="season"]'
    )
    .forEach((el, idx) => {
      if (el.closest('header nav, .navbar, footer, .ads, .pm-ads-banner')) return;
      const href = el.getAttribute('href') || '';
      const txt = cleanText(el.textContent) || cleanText(el.getAttribute('title'));
      const dataS = Number(el.getAttribute('data-season'));
      if (!href || (!/موسم|season/i.test(txt) && !Number.isFinite(dataS) && !/season[-_=]?\d+/i.test(href))) {
        return;
      }
      const sNum =
        Number.isFinite(dataS) && dataS > 0
          ? dataS
          : parseBrowserSeasonNumber(`${txt} ${href}`, idx + 1);
      recordSeasonPageLink(sNum, txt || `الموسم ${sNum}`, href);
    });

  doc.querySelectorAll('select.TabS option, select[name*="season"] option').forEach((el, idx) => {
    const val = el.getAttribute('value') || el.getAttribute('data-url') || '';
    const txt = cleanText(el.textContent);
    const sNum = parseBrowserSeasonNumber(txt || val, idx + 1);
    if (val && (/^https?:\/\//i.test(val) || val.startsWith('/'))) {
      recordSeasonPageLink(sNum, txt || `الموسم ${sNum}`, val);
    }
  });

  doc
    .querySelectorAll('select.TabE option, select.episodeoption option, select[name*="episode"] option')
    .forEach((el) => {
      if (el.closest('header nav, .navbar, footer')) return;
      const rawHref = resolveUrl(
        sourceUrl,
        el.getAttribute('value') || el.getAttribute('data-url')
      );
      if (!rawHref) return;
      const text = cleanText(el.textContent);
      const epNum = extractBrowserEpisodeNumber(text, rawHref);
      if (epNum) {
        const sNum = forcedSeasonNum || parseBrowserSeasonNumber(text, 1);
        addEpisodeToSeason(sNum, undefined, epNum, text, rawHref);
      }
    });

  const tabLabels = Array.from(
    doc.querySelectorAll(
      '.SeasonsList .tablinks, .SeasonsList [data-season], .seasons-tabs .tablinks, [role="tab"][data-season]'
    )
  ).map((el, idx) => ({
    num:
      Number(el.getAttribute('data-season')) ||
      parseBrowserSeasonNumber(cleanText(el.textContent), idx + 1),
    label: cleanText(el.textContent) || `الموسم ${idx + 1}`,
  }));

  let foundMultiSeasonPanels = false;
  const seasonPanels = Array.from(
    doc.querySelectorAll('.tabcontent, .SeasonsEpisodes, .season-episodes, [data-season-panel], [id^="Season"]')
  );
  if (seasonPanels.length > 0) {
    seasonPanels.forEach((panel, idx) => {
      const idAttr = panel.getAttribute('id') || '';
      const dataS = Number(
        panel.getAttribute('data-season') || panel.getAttribute('data-season-panel')
      );
      const matchedTab = tabLabels[idx];
      const headingText = cleanText(panel.querySelector('h2, h3, h4, .season-title')?.textContent);
      const sNum =
        forcedSeasonNum ||
        (Number.isFinite(dataS) && dataS > 0 ? dataS : 0) ||
        parseBrowserSeasonNumber(headingText || matchedTab?.label || idAttr, matchedTab?.num || idx + 1);
      const sLabel = matchedTab?.label || headingText || `الموسم ${String(sNum).padStart(2, '0')}`;

      const beforeCount = seasonsAccumulator.get(sNum)?.episodes.size || 0;
      panel.querySelectorAll('a[href]').forEach((aEl) => {
        if (aEl.closest('header nav, .navbar, footer, .ads, .pm-ads-banner')) return;
        const rawHref = resolveUrl(sourceUrl, aEl.getAttribute('href'));
        if (!rawHref) return;
        const text = cleanText(aEl.textContent);
        const titleAttr = cleanText(aEl.getAttribute('title'));
        const epNum = extractBrowserEpisodeNumber(text || titleAttr, rawHref);
        if (epNum) {
          addEpisodeToSeason(sNum, sLabel, epNum, text || titleAttr || `الحلقة ${epNum}`, rawHref);
        }
      });
      if ((seasonsAccumulator.get(sNum)?.episodes.size || 0) > beforeCount) {
        foundMultiSeasonPanels = true;
      }
    });
  }

  if (!foundMultiSeasonPanels && !(kind === 'movie' && strongMoviePage)) {
    doc.querySelectorAll('a[href]').forEach((el) => {
      if (
        el.closest(
          'header, nav, .navbar, footer, aside, .sidebar, #sidebar, .widget, .related, .related-posts, .similar, .recommended, .comments, #comments, .carousel, .owl-carousel, .swiper, .ads, .banner, .pm-ads-banner, [class*="related"], [class*="similar"], [class*="sidebar"], [class*="widget"]'
        )
      ) {
        return;
      }
      const rawHref = resolveUrl(sourceUrl, el.getAttribute('href'));
      if (!rawHref) return;
      const text = cleanText(el.textContent);
      const titleAttr = cleanText(el.getAttribute('title'));
      const combinedLabel = text || titleAttr;
      const epNum = extractBrowserEpisodeNumber(combinedLabel, rawHref);
      if (epNum) {
        const nearestSeasonAttr = el.closest('[data-season]')?.getAttribute('data-season');
        const nearestHeading = cleanText(
          el.closest('.season, .season-block, section, .tabcontent')?.querySelector('h2, h3, h4, .season-title')
            ?.textContent
        );
        const sNum =
          forcedSeasonNum ||
          (nearestSeasonAttr ? Number(nearestSeasonAttr) || 1 : parseBrowserSeasonNumber(nearestHeading || combinedLabel, 1));
        addEpisodeToSeason(sNum, nearestHeading || undefined, epNum, text || titleAttr || `الحلقة ${epNum}`, rawHref);
      }
    });
  }

  const currentEpMatch = normalizeArabicDigits(`${rawTitle} ${contentH1Title}`).match(
    /(?:الحلقة|حلقة|Episode|Ep\.?)\s*#?(\d{1,3})/i
  );
  if (currentEpMatch && sourceUrl) {
    const currNum = Number(currentEpMatch[1]);
    const currSeasonNum = forcedSeasonNum || parseBrowserSeasonNumber(`${rawTitle} ${contentH1Title}`, 1);
    const bucket = seasonsAccumulator.get(currSeasonNum);
    if (currNum > 0 && bucket && bucket.episodes.size > 0 && !bucket.episodes.has(currNum)) {
      addEpisodeToSeason(
        currSeasonNum,
        bucket.label,
        currNum,
        `الحلقة ${String(currNum).padStart(2, '0')}`,
        sourceUrl
      );
    }
  }

  if (seasonPageLinksMap.size > 0) {
    hints.seasonPageUrls = Array.from(seasonPageLinksMap.values()).sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  const parsedSeasons = Array.from(seasonsAccumulator.values())
    .sort((a, b) => a.seasonNumber - b.seasonNumber)
    .map((s) => ({
      seasonNumber: s.seasonNumber,
      label: s.label,
      year,
      episodes: Array.from(s.episodes.values()).sort((a, b) => a.number - b.number),
    }))
    .filter((s) => s.episodes.length > 0);

  // 9. Cast DOM Extraction & Merge
  const domCast: CastMember[] = [];
  doc
    .querySelectorAll(
      '.single-actor-name, [itemprop="actor"] [itemprop="name"], [itemprop="actor"], .cast-list a, .actors-list a, .actors a, .stars a, .single-cast a, a[href*="/actor"], a[href*="/actors/"], a[href*="/person/"], a[href*="/star/"]'
    )
    .forEach((el) => {
      if (el.closest('header, nav, footer')) return;
      const nm = cleanText(
        el.querySelector('.name, .actor-name, [itemprop="name"]')?.textContent || el.textContent
      );
      if (!nm || nm.length < 2 || nm.length > 70) return;
      if (/^(?:المزيد|عرض الكل|الكل|النجوم|الممثلين|طاقم العمل|actors|cast)$/i.test(nm)) return;
      const imgEl = el.querySelector('img') || el.parentElement?.querySelector('img');
      const avatarRaw = imgEl ? extractBestImageFromElementBrowser(imgEl, sourceUrl) : '';
      domCast.push({
        name: nm,
        role: 'ممثل',
        initials: nm.slice(0, 2).toUpperCase(),
        ...(avatarRaw && !isJunkImageCandidate(avatarRaw) ? { avatarUrl: avatarRaw } : {}),
      });
    });

  if (jsonLdCast.length + domCast.length < 3) {
    doc.querySelectorAll('.single-info li, .single-details li, .movie-info li, .info-list li, tr, p').forEach((el) => {
      const txt = cleanText(el.textContent);
      if (!txt || txt.length > 260) return;
      const m = txt.match(/^(?:بطولة|الممثلين|الممثلون|طاقم العمل|النجوم|تمثيل|Starring|Cast|Actors)\s*[:：]\s*(.+)$/i);
      if (m?.[1]) {
        const parts = m[1]
          .split(/[،,\/|•]+/)
          .map((s) => cleanText(s))
          .filter((s) => s.length >= 2 && s.length <= 60);
        for (const actorName of parts.slice(0, 12)) {
          domCast.push({
            name: actorName,
            role: 'ممثل',
            initials: actorName.slice(0, 2).toUpperCase(),
          });
        }
      }
    });
  }

  const mergedCastMap = new Map<string, CastMember>();
  for (const c of [...jsonLdCast, ...domCast]) {
    const cleanName = cleanText(c.name).slice(0, 80);
    if (!cleanName || /^(?:طاقم العمل|فريق العمل|نجم العمل)$/i.test(cleanName)) continue;
    const key = cleanName.toLowerCase();
    const existing = mergedCastMap.get(key);
    if (existing) {
      if (!existing.avatarUrl && c.avatarUrl) existing.avatarUrl = c.avatarUrl;
      continue;
    }
    if (mergedCastMap.size < 20) {
      mergedCastMap.set(key, {
        name: cleanName,
        role: c.role || 'ممثل',
        initials: c.initials || cleanName.slice(0, 2).toUpperCase(),
        ...(c.avatarUrl ? { avatarUrl: c.avatarUrl } : {}),
      });
    }
  }
  const mergedCast = Array.from(mergedCastMap.values());

  const normalizedServers = Array.from(serversMap.values())
    .slice(0, 30)
    .map((srv, idx) => ({
      ...srv,
      id: srv.id || `srv-ext-${idx + 1}`,
      name: cleanBrowserServerName(srv.name, srv.url, idx),
    }));

  return {
    media: {
      title,
      englishTitle,
      kind,
      categories: categories.slice(0, 8),
      genres: genres.slice(0, 8),
      year,
      country: country || 'الولايات المتحدة',
      language: language || 'مترجم للعربية',
      quality,
      duration,
      imdb,
      votes: '10,500',
      poster,
      backdrop,
      poster_url: poster,
      backdrop_url: backdrop,
      poster_width: 0,
      poster_height: 0,
      backdrop_width: 0,
      backdrop_height: 0,
      image_source: poster ? 'scraped' : 'none',
      image_quality_status: backdrop ? 'unknown' : 'missing_backdrop',
      tagline: story.slice(0, 140),
      story,
      sourceUrl: sourceUrl || '',
      imdbId: extractedImdbId || '',
      shortUrl: '',
      trailerUrl,
      cast: mergedCast,
      servers: normalizedServers,
      downloads: Array.from(downloadsMap.values()).slice(0, 15),
      seasons: parsedSeasons,
    },
    hints,
  };
}

export function isLikelyContentUrl(candidateUrl: string, allowedOrigins: string[]): boolean {
  try {
    const u = new URL(candidateUrl);
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    if (!allowedOrigins.includes(u.origin)) return false;
    const p = u.pathname.toLowerCase();
    if (
      p === '/' ||
      p === '' ||
      /\.(jpg|jpeg|png|gif|webp|svg|css|js|ico|xml|pdf|zip|mp4|mkv)$/i.test(p) ||
      /^\/(movies|series|shows|mix|one|recent|trends|discovery|actors|tv-channels|collections|requests|modal|watch|embed)\/?$/i.test(
        p
      ) ||
      /\/(?:watch|embed)\/?$/i.test(p) ||
      /\/embed\.php$/i.test(p) ||
      /\/(index|rss|feed|tag|tags|label|category|categories|genre|search|author|page|login|register|admin|wp-admin|wp-content|comments|contact|about|privacy|terms|play|download|actor|collection|modal)(\.php)?(\/|$)/i.test(
        p
      ) ||
      p.includes('/cdn-cgi/') ||
      u.search.includes('cat=') ||
      u.search.includes('q=') ||
      u.search.includes('updated-max=')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function extractListingLinksAndPaginationBrowser(html: string, pageUrl: string) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const baseOrigin = new URL(pageUrl).origin;
  const canonicalHref =
    doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ||
    doc.querySelector('meta[property="og:url"]')?.getAttribute('content') ||
    '';
  const allowedOrigins = [baseOrigin];
  try {
    if (canonicalHref) {
      const co = new URL(canonicalHref).origin;
      if (!allowedOrigins.includes(co)) allowedOrigins.push(co);
    }
  } catch {
    // ignore
  }
  const siteTitle = cleanText(doc.querySelector('title')?.textContent) || new URL(pageUrl).hostname;

  const cards = new Map<string, { url: string; title: string; poster: string }>();
  const cardSelectors = [
    '.entry-box a[href]',
    '.cinema-poster-slide a[href]',
    '.cinema-card a[href]',
    '.Small--Box a[href]',
    '.ItemPinnedField a[href]',
    '.sv-trend-item a[href]',
    '.GridItem a[href]',
    '.Thumb--GridItem a[href]',
    '.movie__block a[href]',
    '.BoxItem a[href]',
    '.anime-card a[href]',
    '.episode-card a[href]',
    '.signal-card a[href]',
    'li.movieItem a[href]',
    '.content-box a[href]',
    '.show-card a[href]',
    '.pm-video-thumb a[href]',
    '.pm-li-video a[href]',
    'a[href*="watch.php?vid="]',
    'article a[href]',
    '.post a[href]',
    '.movie a[href]',
    '.card a[href]',
    '.item a[href]',
    '.block a[href]',
    '.grid a[href]',
    'a[href]',
  ];

  for (const selector of cardSelectors) {
    doc.querySelectorAll(selector).forEach((el) => {
      if (el.closest('header, nav, footer, .navbar, .cinema-topbar')) return;
      const href = resolveUrl(pageUrl, el.getAttribute('href'));
      if (!href || !isLikelyContentUrl(href, allowedOrigins)) return;

      const cleanHref = href.split('#')[0];
      if (cards.has(cleanHref)) return;

      const parentCard = el.closest(
        '.entry-box, .cinema-poster-slide, .cinema-card, .Small--Box, .ItemPinnedField, .sv-trend-item, .GridItem, .Thumb--GridItem, .movie__block, .BoxItem, .anime-card, .episode-card, .signal-card, li.movieItem, .content-box, .show-card, .pm-li-video, .pm-video-thumb, article, .post, .movie, .card, .item, .block'
      );
      const imgEls = [
        ...Array.from(el.querySelectorAll('img')),
        ...Array.from(parentCard?.querySelectorAll('img') || []),
      ];
      let poster = '';
      let matchedImgEl: Element | null = null;
      for (const candidateImg of imgEls) {
        const extracted = extractBestImageFromElementBrowser(candidateImg, pageUrl);
        if (extracted) {
          poster = extracted;
          matchedImgEl = candidateImg;
          break;
        }
      }
      if (!poster) {
        const bgCandidates = [
          el,
          ...Array.from(el.querySelectorAll('[style*="background-image"], [data-bg], [data-poster]')),
          ...(parentCard ? [parentCard, ...Array.from(parentCard.querySelectorAll('[style*="background-image"], [data-bg], [data-poster]'))] : []),
        ];
        for (const bgEl of bgCandidates) {
          const extracted = extractBestImageFromElementBrowser(bgEl, pageUrl);
          if (extracted) {
            poster = extracted;
            break;
          }
        }
      }

      const rawCardTitle =
        cleanText(el.getAttribute('title')) ||
        cleanText(
          el.querySelector('h1, h2, h3, h4, .title, .Title, .post__name, .Thumb--Title, [itemprop="name"]')
            ?.textContent
        ) ||
        cleanText(el.querySelector('[itemprop="name"]')?.getAttribute('content')) ||
        cleanText(
          parentCard?.querySelector(
            'h1, h2, h3, h4, .title, .Title, .post__name, .Thumb--Title, .ellipsis, [itemprop="name"]'
          )?.textContent
        ) ||
        cleanText(parentCard?.querySelector('[itemprop="name"]')?.getAttribute('content')) ||
        cleanText(matchedImgEl?.getAttribute('alt')) ||
        cleanText(el.querySelector('img')?.getAttribute('alt')) ||
        cleanText(parentCard?.querySelector('img')?.getAttribute('alt')) ||
        cleanText(el.textContent);
      const cleanedCardTitle = cleanScrapedItemTitle(rawCardTitle, cleanHref);
      const slugFallbackTitle = (() => {
        try {
          const seg = decodeURIComponent(new URL(cleanHref).pathname).split('/').filter(Boolean).pop() || '';
          return cleanScrapedItemTitle(seg.replace(/[-_]+/g, ' '), cleanHref);
        } catch {
          return '';
        }
      })();
      const cardTitle = cleanedCardTitle || rawCardTitle || slugFallbackTitle;

      const looksLikeCard =
        selector !== 'a[href]' || Boolean(poster) || (cardTitle.length >= 4 && cardTitle.length <= 160);
      if (!looksLikeCard) return;

      cards.set(cleanHref, {
        url: cleanHref,
        title: (cardTitle || 'عمل مستورد').slice(0, 180),
        poster,
      });
    });

    if (cards.size >= 40 && selector !== 'a[href]') {
      break;
    }
  }

  const prioritizedNext: string[] = [];
  const otherNext: string[] = [];
  doc
    .querySelectorAll(
      'a[rel="next"], .next a, a.next, .pagination a, a.blog-pager-older-link, .nav-previous a'
    )
    .forEach((el) => {
      const nextHref = resolveUrl(pageUrl, el.getAttribute('href'));
      if (!nextHref || !nextHref.startsWith(baseOrigin) || nextHref === pageUrl) return;
      const label = cleanText(el.textContent);
      const isExplicitNext =
        el.getAttribute('rel') === 'next' || /التالي|next|›|»/i.test(label) || /\/page\/[2-9]\//.test(nextHref);
      const targetList = isExplicitNext ? prioritizedNext : otherNext;
      if (!prioritizedNext.includes(nextHref) && !otherNext.includes(nextHref)) {
        targetList.push(nextHref);
      }
    });

  return { siteTitle, cards: Array.from(cards.values()), nextUrls: [...prioritizedNext, ...otherNext] };
}

async function fetchWithTimeout(url: string, timeoutMs = 10000, init?: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function isChallengeOrErrorHtml(text: string): boolean {
  if (!text || text.length < 40) return true;
  if (
    text.length < 25000 &&
    /<title>\s*(?:Just a moment\.\.\.|Attention Required!\s*\|\s*Cloudflare|Access denied|403 Forbidden|429 Too Many Requests)/i.test(
      text
    )
  ) {
    return true;
  }
  if (
    text.length < 25000 &&
    /cf-browser-verification|challenge-platform|__cf_chl_opt|cf_chl_prog/i.test(text)
  ) {
    return true;
  }
  return false;
}

export async function fetchViaBrowserOrCorsRelay(
  targetUrl: string,
  timeoutMs = 11000,
  allowMirrorFallback = true
): Promise<{ ok: boolean; status: number; text: string; finalUrl?: string }> {
  const customBase = getCustomApiBaseUrl();

  const resolveGatewayOrMirrorBrowser = async (
    text: string,
    status: number,
    finalUrl: string
  ): Promise<{ ok: boolean; status: number; text: string; finalUrl?: string } | null> => {
    const stub = isParkedOrSeizedPage(text, finalUrl);
    if (stub.isStub && stub.reason === 'seized') {
      return { ok: false, status: 451, text, finalUrl };
    }
    if (stub.isStub && stub.reason === 'parked' && allowMirrorFallback) {
      const mirror = resolveStaticMirrorUrl(finalUrl);
      if (mirror && mirror !== finalUrl) {
        return fetchViaBrowserOrCorsRelay(mirror, timeoutMs, false);
      }
    }
    const gwNext = extractArbsdGatewayTarget(text, finalUrl);
    if (gwNext && gwNext !== finalUrl && allowMirrorFallback) {
      return fetchViaBrowserOrCorsRelay(gwNext, timeoutMs, false);
    }
    if (status >= 400 && allowMirrorFallback) {
      const mirror = resolveStaticMirrorUrl(finalUrl);
      if (mirror && mirror !== finalUrl) {
        return fetchViaBrowserOrCorsRelay(mirror, timeoutMs, false);
      }
    }
    return null;
  };

  if (customBase) {
    try {
      const workerUrl = `${customBase}/?url=${encodeURIComponent(targetUrl)}`;
      const res = await fetchWithTimeout(workerUrl, timeoutMs);
      if (res.ok) {
        const text = await res.text();
        const finalUrl = res.headers.get('X-Final-Url') || targetUrl;
        const special = await resolveGatewayOrMirrorBrowser(text, res.status, finalUrl);
        if (special) return special;
        if (!isChallengeOrErrorHtml(text)) {
          return { ok: true, status: res.status, text, finalUrl };
        }
      }
    } catch {
      // Fall back to direct/public relays if custom proxy did not answer
    }
  }

  const isMixedContent =
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    targetUrl.startsWith('http://');

  if (!isMixedContent) {
    try {
      const directRes = await fetchWithTimeout(targetUrl, Math.min(timeoutMs, 6500));
      if (directRes.ok) {
        const text = await directRes.text();
        const finalUrl = directRes.url || targetUrl;
        const special = await resolveGatewayOrMirrorBrowser(text, directRes.status, finalUrl);
        if (special) return special;
        if (!isChallengeOrErrorHtml(text)) {
          return { ok: true, status: directRes.status, text, finalUrl };
        }
      }
    } catch {
      // Expected for cross-origin targets without CORS headers; continue to CORS relays
    }
  }

  const relays: { kind: 'raw' | 'allorigins_json'; build: (u: string) => string }[] = [
    {
      kind: 'allorigins_json',
      build: (u: string) => `https://api.allorigins.win/get?url=${encodeURIComponent(u)}`,
    },
    {
      kind: 'raw',
      build: (u: string) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
    },
    {
      kind: 'raw',
      build: (u: string) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
    },
  ];

  let lastStatus = 0;
  for (const relay of relays) {
    try {
      const relayUrl = relay.build(targetUrl);
      const res = await fetchWithTimeout(relayUrl, timeoutMs);
      lastStatus = res.status;
      if (!res.ok) continue;

      if (relay.kind === 'allorigins_json') {
        const json = (await res.json()) as {
          contents?: string;
          status?: { http_code?: number; url?: string };
        };
        const contents = json?.contents || '';
        const upstreamCode = Number(json?.status?.http_code || 200);
        const resolvedUrl = json?.status?.url || targetUrl;
        const special = await resolveGatewayOrMirrorBrowser(contents, upstreamCode, resolvedUrl);
        if (special) return special;
        if (upstreamCode < 400 && !isChallengeOrErrorHtml(contents)) {
          return { ok: true, status: upstreamCode, text: contents, finalUrl: resolvedUrl };
        }
        continue;
      }

      const text = await res.text();
      const special = await resolveGatewayOrMirrorBrowser(text, res.status, targetUrl);
      if (special) return special;
      if (!isChallengeOrErrorHtml(text)) {
        return { ok: true, status: res.status, text, finalUrl: targetUrl };
      }
    } catch {
      // Try next relay
    }
  }

  if (allowMirrorFallback) {
    const mirror = resolveStaticMirrorUrl(targetUrl);
    if (mirror && mirror !== targetUrl) {
      return fetchViaBrowserOrCorsRelay(mirror, timeoutMs, false);
    }
  }

  return { ok: false, status: lastStatus || 502, text: '' };
}

export async function postViaBrowserOrCorsRelay(
  targetUrl: string,
  options: {
    body?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {}
): Promise<{ ok: boolean; status: number; text: string; finalUrl?: string }> {
  const timeoutMs = options.timeoutMs ?? 8000;
  const customBase = getCustomApiBaseUrl();
  const baseHeaders: Record<string, string> = {
    ...(options.headers || {}),
  };

  if (customBase) {
    try {
      const workerUrl = `${customBase}/?url=${encodeURIComponent(targetUrl)}`;
      const res = await fetchWithTimeout(workerUrl, timeoutMs, {
        method: 'POST',
        headers: baseHeaders,
        ...(options.body !== undefined ? { body: options.body } : {}),
      });
      if (res.ok) {
        const text = await res.text();
        const finalUrl = res.headers.get('X-Final-Url') || targetUrl;
        if (!isChallengeOrErrorHtml(text)) {
          return { ok: true, status: res.status, text, finalUrl };
        }
      }
    } catch {
      // Fall back to direct POST when worker fails or isn't configured
    }
  }

  const isMixedContent =
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    targetUrl.startsWith('http://');

  if (!isMixedContent) {
    try {
      const res = await fetchWithTimeout(targetUrl, timeoutMs, {
        method: 'POST',
        headers: baseHeaders,
        ...(options.body !== undefined ? { body: options.body } : {}),
      });
      if (res.ok) {
        const text = await res.text();
        if (!isChallengeOrErrorHtml(text)) {
          return { ok: true, status: res.status, text, finalUrl: res.url || targetUrl };
        }
      }
    } catch {
      // Expected if target blocks cross-origin POST without CORS
    }
  }

  return { ok: false, status: 502, text: '' };
}

interface BloggerFeedJson {
  feed?: {
    title?: { $t?: string };
    entry?: {
      title?: { $t?: string };
      content?: { $t?: string };
      summary?: { $t?: string };
      category?: { term?: string }[];
      media$thumbnail?: { url?: string };
      link?: { rel?: string; href?: string }[];
    }[];
  };
}

function parseBloggerJsonEntries(json: BloggerFeedJson, origin: string, maxItems: number) {
  const entries = json.feed?.entry;
  if (!Array.isArray(entries) || entries.length === 0) return null;

  const siteTitle = cleanText(json.feed?.title?.$t) || new URL(origin).hostname;
  const items: ScrapedPayload[] = entries.slice(0, maxItems).map((entry) => {
    const altLink = entry.link?.find((l) => l.rel === 'alternate')?.href || origin;
    const contentHtml = entry.content?.$t || entry.summary?.$t || '';
    const parsed = parseHtmlToMediaWithHintsBrowser(contentHtml, altLink).media;

    const rawTitle = cleanText(entry.title?.$t);
    if (rawTitle) {
      parsed.title = rawTitle
        .replace(/\s*[-|–]\s*(مشاهدة|تحميل|أون لاين|اون لاين|بجودة عالية|مترجم).*$/i, '')
        .trim()
        .slice(0, 200);
    }

    if (!parsed.poster && entry.media$thumbnail?.url) {
      parsed.poster = upgradeKnownImageUrlScraper(entry.media$thumbnail.url);
      parsed.poster_url = parsed.poster;
      parsed.backdrop = '';
      parsed.backdrop_url = '';
      parsed.image_quality_status = 'missing_backdrop';
    }

    const categories: string[] = [];
    const genres: string[] = [];
    for (const cat of entry.category || []) {
      const term = cleanText(cat.term);
      if (!term) continue;
      if (term.startsWith('categories:')) categories.push(term.replace('categories:', '').trim());
      else if (term.startsWith('type:')) genres.push(term.replace('type:', '').trim());
      else if (term.startsWith('year:')) parsed.year = term.replace('year:', '').trim();
      else if (term.startsWith('quality:')) parsed.quality = term.replace('quality:', '').trim();
      else if (term.startsWith('country:')) parsed.country = term.replace('country:', '').trim();
      else if (term.startsWith('language:')) parsed.language = term.replace('language:', '').trim();
    }
    if (categories.length) parsed.categories = categories.slice(0, 8);
    if (genres.length) parsed.genres = genres.slice(0, 8);

    return parsed;
  });

  return { siteTitle, items };
}

export async function tryBloggerFeedBrowser(
  origin: string,
  maxItems: number
): Promise<{ siteTitle: string; items: ScrapedPayload[] } | null> {
  // 1. JSONP (zero CORS issues directly in browser)
  const jsonpResult = await new Promise<BloggerFeedJson | null>((resolve) => {
    if (typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const cbName = `__rahaltv_blogger_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      try {
        delete (window as unknown as Record<string, unknown>)[cbName];
      } catch {
        // ignore
      }
      script.remove();
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(null);
      }
    }, 6000);

    (window as unknown as Record<string, unknown>)[cbName] = (data: BloggerFeedJson) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(data);
      }
    };

    script.src = `${origin}/feeds/posts/default?alt=json-in-script&max-results=${maxItems}&callback=${cbName}`;
    script.async = true;
    script.onerror = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        resolve(null);
      }
    };
    document.head.appendChild(script);
  });

  if (jsonpResult) {
    const parsed = parseBloggerJsonEntries(jsonpResult, origin, maxItems);
    if (parsed && parsed.items.length > 0) return parsed;
  }

  // 2. Fallback via CORS relay
  try {
    const res = await fetchViaBrowserOrCorsRelay(
      `${origin}/feeds/posts/default?alt=json&max-results=${maxItems}`,
      9000
    );
    if (res.ok && res.text.trim().startsWith('{')) {
      const json = JSON.parse(res.text) as BloggerFeedJson;
      return parseBloggerJsonEntries(json, origin, maxItems);
    }
  } catch {
    // ignore
  }
  return null;
}

export async function tryWordPressApiBrowser(
  origin: string,
  maxItems: number
): Promise<{ siteTitle: string; items: ScrapedPayload[] } | null> {
  try {
    const wpUrl = `${origin}/wp-json/wp/v2/posts?per_page=${Math.min(maxItems, 50)}&_embed`;
    const res = await fetchViaBrowserOrCorsRelay(wpUrl, 9000);
    if (!res.ok || !res.text.trim().startsWith('[')) return null;

    const posts = JSON.parse(res.text) as {
      link?: string;
      title?: { rendered?: string };
      content?: { rendered?: string };
      excerpt?: { rendered?: string };
      _embedded?: {
        'wp:featuredmedia'?: { source_url?: string }[];
      };
    }[];

    if (!Array.isArray(posts) || posts.length === 0) return null;

    const items: ScrapedPayload[] = posts.slice(0, maxItems).map((post) => {
      const postUrl = post.link || origin;
      const htmlBody = `${post.content?.rendered || ''} ${post.excerpt?.rendered || ''}`;
      const parsed = parseHtmlToMediaWithHintsBrowser(htmlBody, postUrl).media;
      const tmpDoc = new DOMParser().parseFromString(post.title?.rendered || '', 'text/html');
      const rawTitle = cleanText(tmpDoc.body?.textContent);
      if (rawTitle) parsed.title = rawTitle.slice(0, 200);
      const featured = post._embedded?.['wp:featuredmedia']?.[0]?.source_url;
      if (featured && !parsed.poster) {
        parsed.poster = upgradeKnownImageUrlScraper(featured);
        parsed.poster_url = parsed.poster;
        parsed.backdrop = '';
        parsed.backdrop_url = '';
        parsed.image_quality_status = 'missing_backdrop';
      }
      return parsed;
    });

    return { siteTitle: new URL(origin).hostname, items };
  } catch {
    return null;
  }
}

export async function trySitemapDiscoveryBrowser(origin: string, maxItems: number): Promise<string[]> {
  const candidates = [`${origin}/sitemap_index.xml`, `${origin}/sitemap.xml`, `${origin}/post-sitemap.xml`];
  const discovered: string[] = [];

  for (const smUrl of candidates) {
    try {
      const res = await fetchViaBrowserOrCorsRelay(smUrl, 4500);
      if (!res.ok || !res.text.includes('<loc>')) continue;
      const xmlDoc = new DOMParser().parseFromString(res.text, 'text/xml');
      const nestedSitemaps: string[] = [];

      xmlDoc.querySelectorAll('sitemap loc').forEach((el) => {
        const loc = cleanText(el.textContent);
        if (loc && !loc.includes('page-sitemap') && !loc.includes('category-sitemap')) {
          nestedSitemaps.push(loc);
        }
      });

      xmlDoc.querySelectorAll('url loc').forEach((el) => {
        const loc = cleanText(el.textContent);
        if (loc && isLikelyContentUrl(loc, [origin]) && !discovered.includes(loc)) {
          discovered.push(loc);
        }
      });

      for (const childSm of nestedSitemaps.slice(0, 2)) {
        if (discovered.length >= maxItems) break;
        const subRes = await fetchViaBrowserOrCorsRelay(childSm, 8000);
        if (!subRes.ok) continue;
        const subXml = new DOMParser().parseFromString(subRes.text, 'text/xml');
        subXml.querySelectorAll('url loc').forEach((el) => {
          const loc = cleanText(el.textContent);
          if (loc && isLikelyContentUrl(loc, [origin]) && !discovered.includes(loc)) {
            discovered.push(loc);
          }
        });
      }

      if (discovered.length > 0) break;
    } catch {
      // ignore
    }
  }

  return discovered.slice(0, maxItems);
}

export async function findTrailerInBrowser(params: {
  title?: string;
  englishTitle?: string;
  year?: string;
  kind?: MediaKind;
}): Promise<string> {
  const { title = '', englishTitle = '', year = '', kind = 'movie' } = params;

  if (!shouldSkipBackendApiCalls()) {
    try {
      const res = await fetch(resolveApiEndpoint('/api/find-trailer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, englishTitle, year, kind }),
      });
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = (await res.json()) as { ok?: boolean; trailerUrl?: string };
        if (json.ok && json.trailerUrl) return json.trailerUrl;
      }
    } catch {
      // Static hosting fallback below
    }
  }

  const cleanEn = cleanText(englishTitle)
    .replace(/\b(20[1-3]\d|19\d\d)\b/g, '')
    .replace(/\b(HD|FHD|UHD|4K|WEB-?DL|BluRay|HDRip|CAM)\b/gi, '')
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanAr = cleanText(title)
    .replace(/\b(20[1-3]\d|19\d\d)\b/g, '')
    .replace(/\b(HD|FHD|UHD|4K|WEB-?DL|BluRay|HDRip|CAM)\b/gi, '')
    .replace(/^(فيلم|مسلسل|برنامج|عرض)\s+/i, '')
    .replace(/\s+(مترجم|مدبلج|كامل|اون\s*لاين|أون\s*لاين).*$/i, '')
    .replace(/[()[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const useEn = cleanEn.length >= 3 && /[A-Za-z]{3,}/.test(cleanEn);
  const baseQuery = useEn ? cleanEn : cleanAr;
  if (!baseQuery) return '';

  const kindSuffix = kind === 'series' ? 'series official trailer' : 'official trailer';
  const queries = [
    `${baseQuery} ${year || ''} ${kindSuffix}`.replace(/\s+/g, ' ').trim(),
  ];
  if (!useEn && cleanAr) {
    const arKind = kind === 'series' ? 'برومو مسلسل' : 'إعلان فيلم';
    queries.push(`${arKind} ${cleanAr} ${year || ''}`.replace(/\s+/g, ' ').trim());
  }

  for (const query of queries) {
    try {
      const ytRes = await fetchViaBrowserOrCorsRelay(
        `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`,
        6500
      );
      if (ytRes.ok && ytRes.text) {
        const m = ytRes.text.match(/"videoId":"([A-Za-z0-9_-]{11})"/);
        if (m?.[1]) return `https://www.youtube.com/watch?v=${m[1]}`;
      }
    } catch {
      // Try next query
    }
  }

  return '';
}

export type ServerFilterEntryResult = {
  url: string;
  ok: boolean;
  faultType: '403' | 'sandboxed_embed' | '404' | 'frame_blocked' | 'not_video' | 'error' | null;
  httpStatus: number;
  reason: string;
  directStreamUrl?: string | null;
  isChallenge?: boolean;
};

export function isKnownVideoEmbedUrlBrowser(rawUrl: string): boolean {
  const clean = String(rawUrl || '').trim();
  if (!/^https?:\/\//i.test(clean)) return false;
  if (
    /(doodstream|dood\.|myvidplay|ds2play|d000d|playmogo|mixdrop|mxdrop|uqload|vidmoly|streamwish|hlswish|wishembed|filemoon|moonplayer|voe\.sx|streamtape|ok\.ru|vk\.com|vkvideo\.ru|luluvdo|lulustream|lulu\.st|mp4upload|vidbom|vidspeed|vidspeeds|abyss|megamax|govad|yourupload|sibnet|turboviplay|myvi|fembed|upstream|sbembed|liiivideo|videa|anafast|vidoba|filelions|earnvids|mp4plus|vidshare|streamhg|dhcplay|vinovo|goodstream|vidoza|wolfstream|streamlare|dropload|sendvid|rumble|dailymotion|vimeo|rutube|mail\.ru|vidhide|guccihide|minochinos|bysetayico)/i.test(
      clean
    )
  ) {
    return true;
  }
  try {
    const p = new URL(clean).pathname;
    return (
      /^\/(?:e|embed|v|f|d|player|watch)\/[a-z0-9_-]{4,}/i.test(p) ||
      /\/embed-[a-z0-9_-]{4,}/i.test(p) ||
      /\.(?:mp4|m3u8|webm)(?:\?|$)/i.test(p)
    );
  } catch {
    return false;
  }
}

function isChallengeSnippet(snippet: string): boolean {
  return (
    /<title>\s*(?:Just a moment|Attention Required|Cloudflare|Checking your browser|Access\s+Denied|403\s+Forbidden)/i.test(
      snippet
    ) || /challenge-platform|cf-turnstile|cf-chl/i.test(snippet)
  );
}

function evaluateFetchedServerResponse(
  rawUrl: string,
  finalUrl: string,
  status: number,
  xFrame: string,
  csp: string,
  snippet: string
): ServerFilterEntryResult {
  if (isLikelyNonVideoWebsiteUrl(finalUrl)) {
    return {
      url: rawUrl,
      ok: false,
      faultType: 'not_video',
      httpStatus: status,
      reason: 'الرابط يعيد توجيهه لصفحة موقع وليس مشغل فيديو',
    };
  }
  if (status === 404 || status === 410) {
    return {
      url: rawUrl,
      ok: false,
      faultType: '404',
      httpStatus: status,
      reason: 'الملف غير موجود (404)',
    };
  }
  const deletedText =
    /file\s*(?:was|has been)?\s*(?:deleted|removed)|video\s*(?:was|has been|is)?\s*(?:deleted|removed|not found|unavailable|blocked)|file\s*(?:not\s*found|does\s*not\s*exist)|404\s*not\s*found|no\s*longer\s*available|no\s*video\s*found|this\s*video\s*does\s*not\s*exist|embed\s*(?:is\s*)?(?:disabled|unavailable)|account\s*(?:has been\s*)?suspended|تم\s*حذف\s*(?:الملف|الفيديو)|الفيديو\s*غير\s*موجود|الملف\s*غير\s*موجود/i.test(
      snippet
    );

  if (status === 403 || status === 401 || status === 429 || status >= 500) {
    const cfBlocked =
      (status === 403 || status === 503 || status === 429) &&
      !isWebsiteHomepageHtmlBrowser(finalUrl, snippet) &&
      !deletedText;
    return {
      url: rawUrl,
      ok: false,
      faultType: status === 403 ? '403' : 'error',
      httpStatus: status,
      reason: status === 403 ? 'ممنوع الوصول (403)' : `خطأ من الخادم (${status})`,
      isChallenge: cfBlocked || (isChallengeSnippet(snippet) && !deletedText),
    };
  }
  if (isWebsiteHomepageHtmlBrowser(finalUrl, snippet)) {
    return {
      url: rawUrl,
      ok: false,
      faultType: 'not_video',
      httpStatus: status,
      reason: 'الرابط يفتح صفحة موقع وليست مشغل فيديو',
    };
  }
  if (
    /<title>\s*(?:403\s+Forbidden|Access\s+Denied|Just\s+a\s+moment|Attention\s+Required|404\s+Not\s+Found)/i.test(
      snippet
    ) ||
    deletedText
  ) {
    const cfOnly = isChallengeSnippet(snippet) && !/404\s*not\s*found|deleted|removed|غير\s*موجود/i.test(snippet);
    return {
      url: rawUrl,
      ok: false,
      faultType: cfOnly ? '403' : '404',
      httpStatus: status,
      reason: cfOnly ? 'حماية Cloudflare ضد السحب التلقائي' : 'الفيديو محذوف أو غير موجود داخل السيرفر',
      isChallenge: cfOnly,
    };
  }
  if (/sandboxed\s+embed/i.test(snippet)) {
    return {
      url: rawUrl,
      ok: false,
      faultType: 'sandboxed_embed',
      httpStatus: status,
      reason: 'رسالة Sandboxed embed',
    };
  }
  const directMp4 = snippet.match(/https?:\/\/[^\s"'<>]+\.(?:mp4|m3u8)(?:\?[^\s"'<>]*)?/i)?.[0] || null;
  if (!isChallengeSnippet(snippet)) {
    const frameBlocked =
      xFrame.toLowerCase().includes('deny') ||
      xFrame.toLowerCase().includes('sameorigin') ||
      /frame-ancestors\s+[^;]*'none'|frame-ancestors\s+'self'/i.test(csp);
    if (frameBlocked && !directMp4) {
      return {
        url: rawUrl,
        ok: false,
        faultType: 'frame_blocked',
        httpStatus: status,
        reason: 'السيرفر يمنع التضمين داخل إطار (X-Frame-Options)',
      };
    }
  }

  return {
    url: rawUrl,
    ok: true,
    faultType: null,
    httpStatus: status || 200,
    reason: 'السيرفر يعمل بنجاح',
    directStreamUrl: directMp4,
  };
}

export async function filterServersInBrowser(urls: string[]): Promise<ServerFilterEntryResult[]> {
  const customBase = getCustomApiBaseUrl();
  return Promise.all(
    urls.map(async (rawUrl) => {
      if (!rawUrl || isLikelyNonVideoWebsiteUrl(rawUrl)) {
        return {
          url: rawUrl,
          ok: false,
          faultType: 'not_video' as const,
          httpStatus: 200,
          reason: 'الرابط يفتح صفحة موقع وليس مشغل فيديو',
        };
      }

      if (/\.(mp4|webm|ogg|m3u8)(\?|$)/i.test(rawUrl)) {
        return {
          url: rawUrl,
          ok: true,
          faultType: null,
          httpStatus: 200,
          reason: 'ملف فيديو مباشر جاهز للتشغيل',
        };
      }

      if (customBase) {
        try {
          const workerUrl = `${customBase}/?url=${encodeURIComponent(rawUrl)}`;
          const res = await fetchWithTimeout(workerUrl, 5500);
          const finalUrl = res.headers.get('X-Final-Url') || rawUrl;
          const xFrame = res.headers.get('X-Upstream-X-Frame-Options') || '';
          const csp = res.headers.get('X-Upstream-CSP') || '';
          const text = await res.text().catch(() => '');
          const isWorkerTransportError =
            (res.status === 502 || res.status === 403 || res.status === 400) &&
            text.includes('"ok":false');
          if (!isWorkerTransportError) {
            return evaluateFetchedServerResponse(
              rawUrl,
              finalUrl,
              res.status,
              xFrame,
              csp,
              text.slice(0, 28000)
            );
          }
        } catch {
          // Worker unreachable or blocked -> fall through to public CORS relays / no-cors fallback below
        }
      }

      // No Cloudflare Worker configured: probe via AllOrigins JSON or secondary CodeTabs relay
      try {
        const relayRes = await fetchWithTimeout(
          `https://api.allorigins.win/get?url=${encodeURIComponent(rawUrl)}`,
          4000
        );
        if (relayRes.ok) {
          const json = (await relayRes.json()) as {
            contents?: string;
            status?: { http_code?: number; url?: string };
          };
          const upstreamStatus = Number(json?.status?.http_code || 200);
          const finalUrl = json?.status?.url || rawUrl;
          const snippet = String(json?.contents || '').slice(0, 28000);
          return evaluateFetchedServerResponse(rawUrl, finalUrl, upstreamStatus, '', '', snippet);
        }
      } catch {
        // Try secondary CORS relay below
      }

      try {
        const secondaryRes = await fetchWithTimeout(
          `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(rawUrl)}`,
          4000
        );
        if (secondaryRes.ok) {
          const snippet = (await secondaryRes.text().catch(() => '')).slice(0, 28000);
          if (snippet) {
            return evaluateFetchedServerResponse(rawUrl, rawUrl, secondaryRes.status, '', '', snippet);
          }
        }
      } catch {
        // Fall through to network reachability check
      }

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 4000);
        try {
          await fetch(rawUrl, { mode: 'no-cors', signal: controller.signal });
          return {
            url: rawUrl,
            ok: true,
            faultType: null,
            httpStatus: 200,
            reason: 'متاح عبر المتصفح',
          };
        } finally {
          clearTimeout(timer);
        }
      } catch {
        return {
          url: rawUrl,
          ok: false,
          faultType: 'error' as const,
          httpStatus: 0,
          reason: 'الرابط معطل أو لا يستجيب',
        };
      }
    })
  );
}

async function verifyScrapedServersInBrowser(
  servers: StreamServer[],
  sourceOrigin: string,
  options?: { skipRemoteProbe?: boolean }
): Promise<StreamServer[]> {
  const preFiltered = servers.filter((s) => {
    const u = s.url || '';
    return u && !isLikelyNonVideoWebsiteUrl(u, sourceOrigin);
  });

  if (preFiltered.length === 0) return [];

  if (options?.skipRemoteProbe) {
    return preFiltered.slice(0, 30).map((srv, idx) => ({
      ...srv,
      id: srv.id || `srv-ext-${idx + 1}`,
      name: cleanBrowserServerName(srv.name, srv.url, idx),
    }));
  }

  const probeSlice = preFiltered.slice(0, 30);
  const urls = probeSlice.map((s) => s.url || '');
  const results = await filterServersInBrowser(urls);

  return probeSlice
    .filter((srv, idx) => {
      const r = results[idx];
      if (!r || r.ok !== false) return true;
      const isKnown = isKnownVideoEmbedUrlBrowser(srv.url || '');
      if (r.isChallenge && isKnown) return true;
      if (r.httpStatus === 0 && r.faultType === 'error' && isKnown) return true;
      return false;
    })
    .slice(0, 30)
    .map((srv, idx) => ({
      ...srv,
      id: srv.id || `srv-ext-${idx + 1}`,
      name: cleanBrowserServerName(srv.name, srv.url, idx),
    }));
}

function canonicalizeCompareUrlBrowser(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl.trim());
    u.hash = '';
    return u.toString().replace(/\/+$/, '');
  } catch {
    return rawUrl.trim().replace(/\/+$/, '');
  }
}

export async function resolveDynamicSiteServersBrowser(
  html: string,
  pageUrl: string,
  defaultQuality = '1080p'
): Promise<StreamServer[]> {
  const out: StreamServer[] = [];
  const seenUrls = new Set<string>();
  let sourceOrigin = '';
  try {
    sourceOrigin = new URL(pageUrl).origin;
  } catch {
    return out;
  }

  const pushDyn = (rawUrl: string, label: string, qOverride?: string) => {
    const resolved = unwrapWrapperStreamUrl(resolveUrl(pageUrl, rawUrl.replace(/&amp;/gi, '&')));
    if (!resolved || !/^https?:\/\//i.test(resolved)) return;
    if (seenUrls.has(resolved) || isLikelyNonVideoWebsiteUrl(resolved, sourceOrigin) || isYoutubeUrlBrowser(resolved)) {
      return;
    }
    seenUrls.add(resolved);
    const seqNum = out.length + 1;
    const isDirect = /\.(mp4|m3u8|webm|ogg)(\?|$)/i.test(resolved);
    const quality = qOverride || extractBrowserServerQuality(label, defaultQuality);
    out.push({
      id: `srv-dyn-${seqNum}`,
      name: cleanBrowserServerName(label, resolved, seqNum - 1),
      mode: isDirect ? 'url' : 'embed',
      url: resolved,
      embedCode: isDirect ? '' : `<iframe src="${resolved}" frameborder="0" allowfullscreen></iframe>`,
      quality,
      speed: 'سريع',
      tag: isDirect ? 'MP4' : quality,
    });
  };

  // 1. TopCinema Ajaxat/Single/Server.php (routes through Cloudflare Worker POST when configured, or direct fetch)
  const tcBatch = extractTopCinemaAjaxServerRequests(html, pageUrl);
  if (tcBatch && tcBatch.items.length > 0) {
    try {
      const host = new URL(tcBatch.endpoint).hostname;
      if (!isBlockedHost(host)) {
        for (const item of tcBatch.items.slice(0, 14)) {
          try {
            const res = await postViaBrowserOrCorsRelay(tcBatch.endpoint, {
              timeoutMs: 7000,
              headers: {
                'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
                'X-Requested-With': 'XMLHttpRequest',
              },
              body: `id=${encodeURIComponent(item.id)}&i=${encodeURIComponent(item.serverIndex)}`,
            });
            if (!res.ok) continue;
            const body = res.text;
            const srcMatch = body.match(/src\s*=\s*["']([^"']+)["']/i);
            const direct = body.trim().match(/^(https?:\/\/[^\s"'<>]+)$/i)?.[1];
            if (srcMatch?.[1]) pushDyn(srcMatch[1], item.name);
            else if (direct) pushDyn(direct, item.name);
          } catch {
            // ignore CORS/network errors
          }
        }
      }
    } catch {
      // ignore invalid endpoint
    }
  }

  // 2. AnimeLuxe mirai-signal/v1/.../resolve (empty POST via Worker or direct)
  const alBatch = extractAnimeLuxeResolveRequests(html, pageUrl);
  if (alBatch && alBatch.items.length > 0 && out.length === 0) {
    for (const item of alBatch.items.slice(0, 14)) {
      try {
        const host = new URL(item.endpoint).hostname;
        if (isBlockedHost(host)) continue;
        const res = await postViaBrowserOrCorsRelay(item.endpoint, {
          timeoutMs: 7000,
          headers: { Accept: 'application/json' },
        });
        if (!res.ok) continue;
        const json = JSON.parse(res.text) as {
          streams?: Array<{ url?: string }>;
          fallback?: { url?: string };
          url?: string;
          provider?: string;
        };
        const u = json?.streams?.[0]?.url || json?.fallback?.url || json?.url || '';
        if (u) pushDyn(u, json?.provider || item.name, item.quality);
      } catch {
        // ignore CORS/network/JSON errors
      }
    }
  }

  return out;
}

export async function scrapeFullItemInBrowser(
  mainUrl: string,
  mainHtml: string,
  options?: { skipEpisodeCrawl?: boolean; skipExternalEnrichment?: boolean }
): Promise<ScrapedPayload> {
  const { media, hints } = parseHtmlToMediaWithHintsBrowser(mainHtml, mainUrl);

  let downloadUrl = hints.downloadSubpageUrl;
  const collectedWatchForms: WatchFormHintBrowser[] = [...(hints.watchForms || [])];
  const collectedWpAjaxPosts: WpAjaxPostHintBrowser[] = [...(hints.wpAjaxPosts || [])];

  // Step 1: Multi-hop watch/player subpage traversal (up to 3 hops, up to 4 candidates)
  const visitedWatchUrls = new Set<string>([canonicalizeCompareUrlBrowser(mainUrl)]);
  const watchQueue: Array<{ url: string; depth: number }> = [];
  for (const candUrl of hints.watchSubpageCandidates || (hints.watchSubpageUrl ? [hints.watchSubpageUrl] : [])) {
    const canon = canonicalizeCompareUrlBrowser(candUrl);
    if (canon && !visitedWatchUrls.has(canon)) {
      watchQueue.push({ url: candUrl, depth: 1 });
    }
  }
  const primaryWatchUrl = watchQueue[0]?.url || '';

  while (watchQueue.length > 0 && visitedWatchUrls.size < 8) {
    const current = watchQueue.shift()!;
    const canonCurrent = canonicalizeCompareUrlBrowser(current.url);
    if (!canonCurrent || visitedWatchUrls.has(canonCurrent) || current.depth > 3) continue;
    visitedWatchUrls.add(canonCurrent);

    try {
      const u = new URL(current.url);
      if (isBlockedHost(u.hostname)) continue;
      const watchRes = await fetchViaBrowserOrCorsRelay(current.url, 8000);
      if (!watchRes.ok || watchRes.text.length < 40) continue;

      const watchParsed = parseHtmlToMediaWithHintsBrowser(watchRes.text, current.url);
      const watchDynamic =
        watchParsed.media.servers.length === 0
          ? await resolveDynamicSiteServersBrowser(watchRes.text, current.url, media.quality)
          : [];
      if (!media.trailerUrl && watchParsed.media.trailerUrl) {
        media.trailerUrl = watchParsed.media.trailerUrl;
      }
      const watchCombined = [...watchDynamic, ...watchParsed.media.servers];
      if (watchCombined.length > 0) {
        const merged = [...media.servers];
        const seen = new Set(merged.map((s) => s.url));
        for (const srv of watchCombined) {
          if (srv.url && !seen.has(srv.url)) {
            merged.push(srv);
            seen.add(srv.url);
          }
        }
        media.servers = merged;
      }
      if (watchParsed.media.downloads.length > 0) {
        const seenDl = new Set(media.downloads.map((d) => d.url));
        for (const dl of watchParsed.media.downloads) {
          if (dl.url && !seenDl.has(dl.url)) {
            media.downloads.push(dl);
            seenDl.add(dl.url);
          }
        }
      }
      if (!downloadUrl && watchParsed.hints.downloadSubpageUrl) {
        downloadUrl = watchParsed.hints.downloadSubpageUrl;
      }
      if (watchParsed.hints.watchForms?.length) collectedWatchForms.push(...watchParsed.hints.watchForms);
      if (watchParsed.hints.wpAjaxPosts?.length) collectedWpAjaxPosts.push(...watchParsed.hints.wpAjaxPosts);

      if (current.depth < 3 && watchParsed.media.servers.length === 0) {
        for (const nextCand of watchParsed.hints.watchSubpageCandidates || []) {
          const canonNext = canonicalizeCompareUrlBrowser(nextCand);
          if (canonNext && !visitedWatchUrls.has(canonNext)) {
            watchQueue.push({ url: nextCand, depth: current.depth + 1 });
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  if (downloadUrl && downloadUrl !== mainUrl && downloadUrl !== primaryWatchUrl) {
    try {
      const u = new URL(downloadUrl);
      if (!isBlockedHost(u.hostname)) {
        const dlRes = await fetchViaBrowserOrCorsRelay(downloadUrl, 8000);
        if (dlRes.ok && dlRes.text.length > 100) {
          const dlParsed = parseHtmlToMediaWithHintsBrowser(dlRes.text, downloadUrl, {
            isDownloadPage: true,
          });
          if (dlParsed.media.downloads.length > 0) {
            const seenDl = new Set(media.downloads.map((d) => d.url));
            for (const dl of dlParsed.media.downloads) {
              if (dl.url && !seenDl.has(dl.url)) {
                media.downloads.push(dl);
                seenDl.add(dl.url);
              }
            }
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  let mainOrigin = '';
  try {
    if (mainUrl) mainOrigin = new URL(mainUrl).origin;
  } catch {
    // ignore
  }

  // Step 2b: GET watch forms (via browser/CORS relay) or POST watch forms (when direct/CORS allowed)
  if (collectedWatchForms.length > 0 && media.servers.length < 15) {
    for (const wf of collectedWatchForms.slice(0, 3)) {
      try {
        const fu = new URL(wf.action);
        if (isBlockedHost(fu.hostname)) continue;
        const qs = new URLSearchParams(wf.params);
        let formText = '';
        let targetFetchUrl = wf.action;
        if (wf.method === 'GET') {
          qs.forEach((v, k) => fu.searchParams.set(k, v));
          targetFetchUrl = fu.toString();
          const res = await fetchViaBrowserOrCorsRelay(targetFetchUrl, 7500);
          if (res.ok) formText = res.text;
        } else {
          const res = await postViaBrowserOrCorsRelay(wf.action, {
            timeoutMs: 7500,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body: qs.toString(),
          });
          if (res.ok) formText = res.text;
        }
        if (formText.length > 40) {
          const fParsed = parseHtmlToMediaWithHintsBrowser(formText, targetFetchUrl);
          const seen = new Set(media.servers.map((s) => s.url));
          for (const srv of fParsed.media.servers) {
            if (srv.url && !seen.has(srv.url) && !isLikelyNonVideoWebsiteUrl(srv.url, mainOrigin)) {
              media.servers.push(srv);
              seen.add(srv.url);
            }
          }
          if (media.servers.length >= 25) break;
        }
      } catch {
        // non-fatal in browser (CORS may block POST)
      }
    }
  }

  // Step 2c: Attempt WordPress AJAX / TWatch.php via Cloudflare Worker POST or direct CORS
  if (collectedWpAjaxPosts.length > 0 && media.servers.length < 20) {
    const seen = new Set(media.servers.map((s) => s.url));
    for (const item of collectedWpAjaxPosts.slice(0, 12)) {
      try {
        const u = new URL(item.endpoint);
        if (isBlockedHost(u.hostname)) continue;
        const bodyParams = new URLSearchParams();
        if (item.action === 'twatch') {
          bodyParams.set('post_id', item.postId);
          bodyParams.set('id', item.postId);
        } else {
          bodyParams.set('action', item.action);
          bodyParams.set('post', item.postId);
          if (item.nume) bodyParams.set('nume', item.nume);
          if (item.type) bodyParams.set('type', item.type);
        }
        const res = await postViaBrowserOrCorsRelay(item.endpoint, {
          timeoutMs: 6500,
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: bodyParams.toString(),
        });
        if (!res.ok) continue;
        const txt = res.text;
        if (!txt || txt.length < 10) continue;
        let candHtml = txt;
        try {
          const j = JSON.parse(txt) as Record<string, unknown>;
          if (typeof j?.embed_url === 'string') candHtml = `<iframe src="${j.embed_url}"></iframe>`;
          else if (typeof j?.url === 'string') candHtml = `<iframe src="${j.url}"></iframe>`;
          else if (typeof j?.html === 'string') candHtml = j.html;
        } catch {
          // html text
        }
        const parsed = parseHtmlToMediaWithHintsBrowser(candHtml, mainUrl || item.endpoint);
        for (const srv of parsed.media.servers) {
          if (srv.url && !seen.has(srv.url) && !isLikelyNonVideoWebsiteUrl(srv.url, mainOrigin)) {
            media.servers.push(srv);
            seen.add(srv.url);
          }
        }
      } catch {
        // non-fatal
      }
    }
  }

  if (media.servers.length === 0) {
    const dynServers = await resolveDynamicSiteServersBrowser(mainHtml, mainUrl, media.quality);
    for (const ds of dynServers) {
      if (!media.servers.some((s) => s.url === ds.url)) {
        media.servers.push(ds);
      }
    }
  }

  const skipExternal = Boolean(options?.skipExternalEnrichment);

  const [filteredServers, fallbackTrailer, resolvedImages, resolvedRating, resolvedCast] =
    await Promise.all([
      verifyScrapedServersInBrowser(media.servers, mainOrigin, {
        skipRemoteProbe: false,
      }),
      media.trailerUrl || skipExternal
        ? Promise.resolve(media.trailerUrl)
        : findTrailerInBrowser({
            title: media.title,
            englishTitle: media.englishTitle,
            year: media.year,
            kind: media.kind,
          }),
      skipExternal
        ? Promise.resolve(null)
        : import('./mediaImages')
            .then(({ resolveHighResImagesClient }) =>
              resolveHighResImagesClient({
                title: media.title,
                englishTitle: media.englishTitle,
                year: media.year,
                kind: media.kind,
                imdbId: media.imdbId,
                currentPoster: media.poster,
                currentBackdrop: media.backdrop,
                preferOfficial: true,
              })
            )
            .catch(() => null),
      skipExternal || (hints.hasExplicitImdbRating && media.imdb !== 7.8)
        ? Promise.resolve(null)
        : import('./mediaRatings')
            .then(({ resolveSingleMediaRating }) =>
              resolveSingleMediaRating({
                title: media.title,
                englishTitle: media.englishTitle,
                year: media.year,
                kind: media.kind,
                imdbId: media.imdbId,
              })
            )
            .catch(() => null),
      skipExternal || media.cast.length >= 4
        ? Promise.resolve(null)
        : resolveCastInBrowser({
            title: media.title,
            englishTitle: media.englishTitle,
            year: media.year,
            kind: media.kind,
            imdbId: media.imdbId,
          }).catch(() => null),
    ]);

  media.servers = filteredServers;
  media.trailerUrl = fallbackTrailer || '';
  if (resolvedRating && resolvedRating.imdb > 0) {
    media.imdb = resolvedRating.imdb;
    if (!media.imdbId && resolvedRating.imdbId) {
      media.imdbId = resolvedRating.imdbId;
    }
    if (resolvedRating.votes) {
      media.votes = resolvedRating.votes;
    }
    if (
      (!media.year || media.year === '2026') &&
      resolvedRating.year &&
      /^(?:19|20)\d{2}$/.test(resolvedRating.year)
    ) {
      media.year = resolvedRating.year;
    }
  }
  if (resolvedCast?.cast?.length) {
    media.cast = mergeCastMembersClient(media.cast, resolvedCast.cast);
    if (!media.imdbId && resolvedCast.imdbId) {
      media.imdbId = resolvedCast.imdbId;
    }
  } else if (!options?.skipEpisodeCrawl && media.cast.length < 4 && media.imdbId) {
    const retryCast = await resolveCastInBrowser({
      title: media.title,
      englishTitle: media.englishTitle,
      year: media.year,
      kind: media.kind,
      imdbId: media.imdbId,
    }).catch(() => null);
    if (retryCast?.cast?.length) {
      media.cast = mergeCastMembersClient(media.cast, retryCast.cast);
    }
  }
  if (resolvedImages) {
    if (resolvedImages.poster_url) {
      media.poster = resolvedImages.poster_url;
      media.poster_url = resolvedImages.poster_url;
    }
    media.poster_width = resolvedImages.poster_width;
    media.poster_height = resolvedImages.poster_height;
    media.backdrop = resolvedImages.backdrop_url;
    media.backdrop_url = resolvedImages.backdrop_url;
    media.backdrop_width = resolvedImages.backdrop_width;
    media.backdrop_height = resolvedImages.backdrop_height;
    media.image_source = resolvedImages.image_source;
    media.image_quality_status = resolvedImages.image_quality_status;
  }
  media.downloads = media.downloads.slice(0, 15);

  // Follow distributed multi-season page links FIRST (/season-2, /season-3)
  if (!options?.skipEpisodeCrawl && hints.seasonPageUrls && hints.seasonPageUrls.length > 0) {
    const canonicalMain = canonicalizeCompareUrlBrowser(mainUrl);
    const visitedSeasonUrls = new Set<string>([canonicalMain]);
    for (const sLink of hints.seasonPageUrls) {
      const canonSeasonUrl = canonicalizeCompareUrlBrowser(sLink.url);
      if (!canonSeasonUrl || visitedSeasonUrls.has(canonSeasonUrl)) continue;
      visitedSeasonUrls.add(canonSeasonUrl);
      try {
        const parsedS = new URL(sLink.url);
        if (isBlockedHost(parsedS.hostname)) continue;
        const sRes = await fetchViaBrowserOrCorsRelay(sLink.url, 8500);
        if (!sRes.ok || sRes.text.length < 100) continue;
        const sParsed = parseHtmlToMediaWithHintsBrowser(sRes.text, sLink.url, {
          forcedSeasonNumber: sLink.seasonNumber,
        });
        for (const nextSeason of sParsed.media.seasons) {
          const existing = media.seasons.find((s) => s.seasonNumber === nextSeason.seasonNumber);
          if (!existing) {
            media.seasons.push(nextSeason);
          } else {
            for (const ep of nextSeason.episodes) {
              if (!existing.episodes.some((e) => e.number === ep.number)) {
                existing.episodes.push(ep);
              }
            }
            existing.episodes.sort((a, b) => a.number - b.number);
          }
        }
      } catch {
        // Non-fatal
      }
    }
    media.seasons.sort((a, b) => a.seasonNumber - b.seasonNumber);
  }

  // Per-Episode Independent Server Extraction across ALL Seasons (never clone from root or other episodes)
  if (!options?.skipEpisodeCrawl && media.seasons.length > 0) {
    const canonicalMain = canonicalizeCompareUrlBrowser(mainUrl);
    const allTargets = media.seasons.flatMap((s) =>
      s.episodes.map((ep) => ({ seasonNumber: s.seasonNumber, ep }))
    );

    const isStrongMovie = hasStrongMovieSignals({
      title: media.title,
      englishTitle: media.englishTitle,
      url: mainUrl,
      categories: media.categories,
    });
    if (allTargets.length > 0 && isStrongMovie && allTargets.length <= 1) {
      media.seasons = [];
      media.kind = 'movie';
      media.categories = sanitizeCategoriesForKind(media.categories, 'movie', media);
    } else if (allTargets.length > 0) {
      if (media.kind !== 'wrestling' && !isStrongMovie) {
        media.kind = 'series';
        media.categories = sanitizeCategoriesForKind(media.categories, 'series', media);
      } else if (media.kind === 'series') {
        media.categories = sanitizeCategoriesForKind(media.categories, 'series', media);
      }

      const matchingMainCount = allTargets.filter(
        ({ ep }) => canonicalizeCompareUrlBrowser(ep.sourceUrl || ep.watchUrl || '') === canonicalMain
      ).length;

      const epFetchCache = new Map<string, { ok: boolean; text: string }>();
      const fetchEpisodeCached = async (targetUrl: string) => {
        const canon = canonicalizeCompareUrlBrowser(targetUrl);
        const cached = epFetchCache.get(canon);
        if (cached) return cached;
        const res = await fetchViaBrowserOrCorsRelay(targetUrl, 8500);
        const entry = { ok: res.ok, text: res.text };
        epFetchCache.set(canon, entry);
        return entry;
      };

      const EP_CONCURRENCY = getCustomApiBaseUrl() ? 4 : 3;
      for (let i = 0; i < allTargets.length; i += EP_CONCURRENCY) {
        const chunk = allTargets.slice(i, i + EP_CONCURRENCY);
        await Promise.all(
          chunk.map(async ({ seasonNumber, ep }) => {
            const epPageUrl = (ep.sourceUrl || ep.watchUrl || '').trim();
            ep.sourceUrl = epPageUrl;
            const canonicalEp = canonicalizeCompareUrlBrowser(epPageUrl);

            if (!canonicalEp) {
              ep.servers = [];
              ep.watchUrl = '';
              return;
            }

            if (canonicalEp === canonicalMain) {
              if (matchingMainCount > 1) {
                ep.servers = [];
                ep.watchUrl = '';
                return;
              }
              ep.servers = filteredServers
                .filter((s) => s.url && !isLikelyNonVideoWebsiteUrl(s.url, mainOrigin))
                .map((s, sIdx) => ({
                  ...s,
                  id: `ep-s${seasonNumber}-e${ep.number}-srv-${sIdx + 1}`,
                  name: cleanBrowserServerName(s.name, s.url, sIdx),
                }));
              if (primaryWatchUrl) ep.watchSubpageUrl = primaryWatchUrl;
              ep.watchUrl = ep.servers[0]?.url || '';
              return;
            }

            try {
              const parsedEpUrl = new URL(epPageUrl);
              if (isBlockedHost(parsedEpUrl.hostname)) {
                ep.servers = [];
                ep.watchUrl = '';
                return;
              }
              const epRes = await fetchEpisodeCached(epPageUrl);
              if (epRes.ok && epRes.text.length > 100) {
                const epHintsCheck = parseHtmlToMediaWithHintsBrowser(epRes.text, epPageUrl).hints;
                const epData = await scrapeFullItemInBrowser(epPageUrl, epRes.text, {
                  skipEpisodeCrawl: true,
                });
                ep.servers = epData.servers
                  .filter((s) => s.url && !isLikelyNonVideoWebsiteUrl(s.url, mainOrigin))
                  .map((s, sIdx) => ({
                    ...s,
                    id: `ep-s${seasonNumber}-e${ep.number}-srv-${sIdx + 1}`,
                    name: cleanBrowserServerName(s.name, s.url, sIdx),
                  }));
                if (epHintsCheck.watchSubpageUrl) {
                  ep.watchSubpageUrl = epHintsCheck.watchSubpageUrl;
                }
                ep.watchUrl = ep.servers[0]?.url || '';
                return;
              }
            } catch {
              // Fall through cleanly
            }
            ep.servers = [];
            ep.watchUrl = '';
          })
        );
      }

      if (media.servers.length === 0) {
        const firstPopulatedEp = allTargets.find((t) => t.ep.servers && t.ep.servers.length > 0)?.ep;
        if (firstPopulatedEp?.servers) {
          media.servers = firstPopulatedEp.servers.map((s, sIdx) => ({
            ...s,
            id: `srv-ext-${sIdx + 1}`,
            name: cleanBrowserServerName(s.name, s.url, sIdx),
          }));
        }
      }
    }
  }

  return media;
}

async function tryWordPressSinglePostBrowser(
  parsedUrl: URL
): Promise<ScrapedPayload | null> {
  try {
    const rawSeg = parsedUrl.pathname.replace(/^\/+|\/+$/g, '').split('/').pop() || '';
    if (!rawSeg) return null;
    const decodedSlug = decodeURIComponent(rawSeg);
    const wpEndpoint = `${parsedUrl.origin}/wp-json/wp/v2/posts?slug=${encodeURIComponent(decodedSlug)}&_embed`;

    const res = await fetchWithTimeout(wpEndpoint, 8000);
    if (!res.ok) return null;
    const posts = (await res.json()) as {
      link?: string;
      title?: { rendered?: string };
      content?: { rendered?: string };
      excerpt?: { rendered?: string };
      _embedded?: {
        'wp:featuredmedia'?: { source_url?: string }[];
        'wp:term'?: { name?: string; taxonomy?: string }[][];
      };
    }[];

    if (!Array.isArray(posts) || posts.length === 0) return null;
    const post = posts[0];
    const postUrl = post.link || parsedUrl.toString();
    const htmlBody = `${post.content?.rendered || ''} ${post.excerpt?.rendered || ''}`;
    const parsed = parseHtmlToMediaWithHintsBrowser(htmlBody, postUrl).media;
    const tmpDoc = new DOMParser().parseFromString(post.title?.rendered || '', 'text/html');
    const rawTitle = cleanText(tmpDoc.body?.textContent);
    if (rawTitle) {
      parsed.title = rawTitle
        .replace(/\s*[-|–]\s*(مشاهدة|تحميل|أون لاين|اون لاين|بجودة عالية|مترجم).*$/i, '')
        .trim()
        .slice(0, 200);
      const enMatch = rawTitle.match(/[A-Za-z][A-Za-z0-9\s:'\-&]{2,}/);
      if (enMatch) parsed.englishTitle = cleanText(enMatch[0]);
    }
    const featured = post._embedded?.['wp:featuredmedia']?.[0]?.source_url;
    if (featured) {
      parsed.poster = upgradeKnownImageUrlScraper(featured);
      parsed.poster_url = parsed.poster;
      parsed.backdrop = '';
      parsed.backdrop_url = '';
      parsed.image_quality_status = 'missing_backdrop';
    }
    const termGroups = post._embedded?.['wp:term'] || [];
    for (const group of termGroups) {
      if (!Array.isArray(group)) continue;
      for (const term of group) {
        const nm = cleanText(term?.name);
        if (!nm) continue;
        if (term.taxonomy === 'category' && !parsed.categories.includes(nm) && parsed.categories.length < 8) {
          parsed.categories.push(nm);
        } else if (
          term.taxonomy === 'post_tag' &&
          !parsed.genres.includes(nm) &&
          parsed.genres.length < 8
        ) {
          parsed.genres.push(nm);
        }
      }
    }
    try {
      const { resolveHighResImagesClient } = await import('./mediaImages');
      const resolved = await resolveHighResImagesClient({
        title: parsed.title,
        englishTitle: parsed.englishTitle,
        year: parsed.year,
        kind: parsed.kind,
        imdbId: parsed.imdbId,
        currentPoster: parsed.poster,
        currentBackdrop: parsed.backdrop,
        preferOfficial: true,
      });
      if (resolved.poster_url) {
        parsed.poster = resolved.poster_url;
        parsed.poster_url = resolved.poster_url;
      }
      parsed.poster_width = resolved.poster_width;
      parsed.poster_height = resolved.poster_height;
      parsed.backdrop = resolved.backdrop_url;
      parsed.backdrop_url = resolved.backdrop_url;
      parsed.backdrop_width = resolved.backdrop_width;
      parsed.backdrop_height = resolved.backdrop_height;
      parsed.image_source = resolved.image_source;
      parsed.image_quality_status = resolved.image_quality_status;
    } catch {
      // non-fatal
    }
    return parsed;
  } catch {
    return null;
  }
}

function mergeCastMembersClient(
  existing: CastMember[],
  incoming: CastMember[],
  maxCount = 20
): CastMember[] {
  const map = new Map<string, CastMember>();
  for (const item of [...(existing || []), ...(incoming || [])]) {
    const nm = cleanText(item?.name).slice(0, 80);
    if (!nm || /^(?:طاقم العمل|فريق العمل|نجم العمل)$/i.test(nm)) continue;
    const key = nm.toLowerCase();
    const prev = map.get(key);
    if (prev) {
      if (!prev.avatarUrl && item.avatarUrl) prev.avatarUrl = item.avatarUrl;
      continue;
    }
    if (map.size < maxCount) {
      map.set(key, {
        name: nm,
        role: cleanText(item.role || 'ممثل').slice(0, 60) || 'ممثل',
        initials: cleanText(item.initials) || nm.slice(0, 2).toUpperCase(),
        ...(item.avatarUrl ? { avatarUrl: item.avatarUrl } : {}),
      });
    }
  }
  return Array.from(map.values());
}

export async function resolveCastInBrowser(params: {
  title: string;
  englishTitle?: string;
  year?: string;
  kind?: MediaKind | string;
  imdbId?: string;
}): Promise<{ cast: CastMember[]; imdbId?: string }> {
  const { title, englishTitle = '', year = '', kind = 'movie', imdbId = '' } = params;
  if (!shouldSkipBackendApiCalls()) {
    try {
      const endpoint = resolveApiEndpoint('/api/cast/resolve');
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, englishTitle, year, kind, imdbId }),
        signal: AbortSignal.timeout(7000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          ok?: boolean;
          cast?: CastMember[];
          imdbId?: string;
        };
        if (data.ok && Array.isArray(data.cast) && data.cast.length > 0) {
          return { cast: data.cast, ...(data.imdbId ? { imdbId: data.imdbId } : {}) };
        }
      }
    } catch {
      // Fall through to Cinemeta browser lookup
    }
  }

  let resolvedTt = /^tt\d{6,10}$/i.test(imdbId.trim()) ? imdbId.trim() : '';
  const cmType = kind === 'series' ? 'series' : 'movie';
  if (!resolvedTt) {
    const q = (englishTitle || title || '').trim();
    if (q && /[A-Za-z]/.test(q)) {
      try {
        const sRes = await fetch(
          `https://v3-cinemeta.strem.io/catalog/${cmType}/top/search=${encodeURIComponent(q)}.json`,
          { signal: AbortSignal.timeout(5000) }
        );
        if (sRes.ok) {
          const sJson = (await sRes.json()) as { metas?: Array<{ id?: string }> };
          const cand = sJson.metas?.[0]?.id;
          if (cand && /^tt\d+$/i.test(cand)) resolvedTt = cand;
        }
      } catch {
        // ignore
      }
    }
  }

  if (resolvedTt) {
    try {
      const mRes = await fetch(
        `https://v3-cinemeta.strem.io/meta/${cmType}/${encodeURIComponent(resolvedTt)}.json`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (mRes.ok) {
        const mJson = (await mRes.json()) as {
          meta?: { cast?: Array<string | { name?: string; character?: string }> };
        };
        const rawCast = mJson.meta?.cast || [];
        const mapped = rawCast
          .slice(0, 16)
          .map((c) => {
            const nm = cleanText(typeof c === 'string' ? c : String(c?.name || ''));
            const rl =
              typeof c === 'string'
                ? 'ممثل'
                : cleanText(String(c?.character || 'ممثل')) || 'ممثل';
            return {
              name: nm,
              role: rl.slice(0, 60),
              initials: nm.slice(0, 2).toUpperCase(),
            };
          })
          .filter((c) => c.name.length >= 2);
        if (mapped.length > 0) {
          return { cast: mapped, imdbId: resolvedTt };
        }
      }
    } catch {
      // ignore
    }
  }
  return { cast: [] };
}

export async function scrapeSingleInBrowser(params: {
  url?: string;
  rawHtml?: string;
  adapter?: ScraperAdapter;
}): Promise<{
  ok: boolean;
  error?: string;
  extracted?: ScrapedPayload;
  adapterUsed?: { id: string; name: string; version: number };
}> {
  const { url, rawHtml, adapter } = params;

  if (adapter && adapter.enabled) {
    try {
      const { scrapeSingleWithAdapterInBrowser } = await import('./clientAdapterEngine');
      return await scrapeSingleWithAdapterInBrowser({ url, rawHtml, adapter });
    } catch {
      // Fall back to generic browser extraction if dynamic import fails
    }
  }

  if (rawHtml && rawHtml.trim().length > 20) {
    const canonicalInHtml =
      rawHtml.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
      rawHtml.match(/<meta[^>]+property=["']og:url["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
      '';
    const effectiveUrl = (url && url.trim()) || canonicalInHtml || '';
    const parsedHtml = parseHtmlToMediaWithHintsBrowser(rawHtml, effectiveUrl);
    const extracted = parsedHtml.media;
    let rawOrigin = '';
    try {
      if (effectiveUrl) rawOrigin = new URL(effectiveUrl).origin;
    } catch {
      rawOrigin = '';
    }
    extracted.servers = await verifyScrapedServersInBrowser(extracted.servers, rawOrigin, {
      skipRemoteProbe: false,
    });
    const [trailer, resolvedImgs, resolvedRating, resolvedCast] = await Promise.all([
      extracted.trailerUrl
        ? Promise.resolve(extracted.trailerUrl)
        : findTrailerInBrowser({
            title: extracted.title,
            englishTitle: extracted.englishTitle,
            year: extracted.year,
            kind: extracted.kind,
          }),
      import('./mediaImages')
        .then(({ resolveHighResImagesClient }) =>
          resolveHighResImagesClient({
            title: extracted.title,
            englishTitle: extracted.englishTitle,
            year: extracted.year,
            kind: extracted.kind,
            imdbId: extracted.imdbId,
            currentPoster: extracted.poster,
            currentBackdrop: extracted.backdrop,
            preferOfficial: true,
          })
        )
        .catch(() => null),
      parsedHtml.hints.hasExplicitImdbRating && extracted.imdb !== 7.8
        ? Promise.resolve(null)
        : import('./mediaRatings')
            .then(({ resolveSingleMediaRating }) =>
              resolveSingleMediaRating({
                title: extracted.title,
                englishTitle: extracted.englishTitle,
                year: extracted.year,
                kind: extracted.kind,
                imdbId: extracted.imdbId,
              })
            )
            .catch(() => null),
      extracted.cast.length >= 4
        ? Promise.resolve(null)
        : resolveCastInBrowser({
            title: extracted.title,
            englishTitle: extracted.englishTitle,
            year: extracted.year,
            kind: extracted.kind,
            imdbId: extracted.imdbId,
          }),
    ]);
    extracted.trailerUrl = trailer || '';
    if (resolvedRating && resolvedRating.imdb > 0) {
      extracted.imdb = resolvedRating.imdb;
      if (!extracted.imdbId && resolvedRating.imdbId) {
        extracted.imdbId = resolvedRating.imdbId;
      }
      if (resolvedRating.votes) {
        extracted.votes = resolvedRating.votes;
      }
      if (
        (!extracted.year || extracted.year === '2026') &&
        resolvedRating.year &&
        /^(?:19|20)\d{2}$/.test(resolvedRating.year)
      ) {
        extracted.year = resolvedRating.year;
      }
    }
    if (resolvedCast?.cast && resolvedCast.cast.length > 0) {
      extracted.cast = mergeCastMembersClient(extracted.cast, resolvedCast.cast);
    } else if (extracted.cast.length < 2 && extracted.imdbId) {
      const retryCast = await resolveCastInBrowser({
        title: extracted.title,
        englishTitle: extracted.englishTitle,
        year: extracted.year,
        kind: extracted.kind,
        imdbId: extracted.imdbId,
      }).catch(() => null);
      if (retryCast?.cast?.length) {
        extracted.cast = mergeCastMembersClient(extracted.cast, retryCast.cast);
      }
    }
    if (resolvedImgs) {
      if (resolvedImgs.poster_url) {
        extracted.poster = resolvedImgs.poster_url;
        extracted.poster_url = resolvedImgs.poster_url;
      }
      extracted.poster_width = resolvedImgs.poster_width;
      extracted.poster_height = resolvedImgs.poster_height;
      extracted.backdrop = resolvedImgs.backdrop_url;
      extracted.backdrop_url = resolvedImgs.backdrop_url;
      extracted.backdrop_width = resolvedImgs.backdrop_width;
      extracted.backdrop_height = resolvedImgs.backdrop_height;
      extracted.image_source = resolvedImgs.image_source;
      extracted.image_quality_status = resolvedImgs.image_quality_status;
    }
    return { ok: true, extracted };
  }

  if (!url || !url.trim()) {
    return { ok: false, error: 'يرجى إدخال رابط صفحة صالح أو لصق كود HTML.' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(url.trim());
  } catch {
    return { ok: false, error: 'صيغة الرابط غير صحيحة. يجب أن يبدأ بـ https://' };
  }

  if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
    return { ok: false, error: 'البروتوكول المسموح هو HTTP أو HTTPS فقط.' };
  }
  if (isBlockedHost(parsedUrl.hostname)) {
    return { ok: false, error: 'لا يُسمح بجلب الروابط الداخلية أو المحلية.' };
  }

  const fetched = await fetchViaBrowserOrCorsRelay(parsedUrl.toString(), 12000);
  if (fetched.ok && fetched.text.length >= 100) {
    const extracted = await scrapeFullItemInBrowser(parsedUrl.toString(), fetched.text);
    return { ok: true, extracted };
  }

  const wpSingle = await tryWordPressSinglePostBrowser(parsedUrl);
  if (wpSingle) {
    return { ok: true, extracted: wpSingle };
  }

  return {
    ok: false,
    error:
      'منع هذا الموقع الجلب المباشر من المتصفح (CORS/Cloudflare) وتعذرت مرحّلات البروكسي العامة. الحل الأسرع: افتح تبويب "لصق كود HTML" (Ctrl+U)، أو أنشئ Cloudflare Worker مجاني في الإعدادات ليصبح الجلب بنفس كفاءة المعاينة على GitHub Pages.',
  };
}

export async function scrapeSiteInBrowser(params: {
  siteUrl?: string;
  rawHtml?: string;
  maxItems?: number;
  maxPages?: number;
  deepScrape?: boolean;
  adapter?: ScraperAdapter;
}): Promise<{
  ok: boolean;
  error?: string;
  strategy?: string;
  siteTitle?: string;
  totalDiscovered?: number;
  items?: ScrapedPayload[];
  adapterUsed?: { id: string; name: string; version: number };
}> {
  const { siteUrl, rawHtml, maxItems = 30, maxPages = 3, deepScrape = true, adapter } = params;
  const itemLimit = Math.min(80, Math.max(1, Number(maxItems) || 30));
  const pageLimit = Math.min(8, Math.max(1, Number(maxPages) || 3));

  let parsedSiteUrl: URL | null = null;
  if (siteUrl && siteUrl.trim()) {
    try {
      parsedSiteUrl = new URL(siteUrl.trim());
    } catch {
      return { ok: false, error: 'رابط الموقع غير صالح. يجب أن يبدأ بـ https://' };
    }
    if (!['http:', 'https:'].includes(parsedSiteUrl.protocol)) {
      return { ok: false, error: 'البروتوكول المسموح هو HTTP أو HTTPS فقط.' };
    }
    if (isBlockedHost(parsedSiteUrl.hostname)) {
      return { ok: false, error: 'لا يُسمح بجلب الروابط الداخلية أو المحلية.' };
    }
  }

  if (!parsedSiteUrl && (!rawHtml || rawHtml.trim().length < 50)) {
    return { ok: false, error: 'يرجى إدخال رابط الموقع المستهدف أو لصق سورس الصفحة الرئيسية.' };
  }

  if (parsedSiteUrl && (!rawHtml || rawHtml.trim().length < 50)) {
    const origin = parsedSiteUrl.origin;

    const bloggerRes = await tryBloggerFeedBrowser(origin, itemLimit);
    if (bloggerRes && bloggerRes.items.length > 0) {
      return {
        ok: true,
        strategy: 'Blogger JSONP Feed (بدون خادم)',
        siteTitle: bloggerRes.siteTitle,
        totalDiscovered: bloggerRes.items.length,
        items: bloggerRes.items,
      };
    }
  }

  const discoveredMap = new Map<string, { url: string; title: string; poster: string }>();
  let siteTitle = parsedSiteUrl ? parsedSiteUrl.hostname : 'موقع مستورد';
  let strategy = rawHtml ? 'HTML Source Crawler (بدون خادم)' : 'Browser Crawler + Subpages';

  if (rawHtml && rawHtml.trim().length >= 50) {
    const baseForHtml = parsedSiteUrl ? parsedSiteUrl.toString() : 'https://example.com';
    const resHtml = extractListingLinksAndPaginationBrowser(rawHtml, baseForHtml);
    siteTitle = resHtml.siteTitle;
    for (const c of resHtml.cards) {
      if (discoveredMap.size < itemLimit) discoveredMap.set(c.url, c);
    }
  } else if (parsedSiteUrl) {
    const visitedPages = new Set<string>();
    const queue: string[] = [parsedSiteUrl.toString()];

    while (queue.length > 0 && visitedPages.size < pageLimit && discoveredMap.size < itemLimit) {
      const currentUrl = queue.shift()!;
      if (visitedPages.has(currentUrl)) continue;
      visitedPages.add(currentUrl);

      const pageRes = await fetchViaBrowserOrCorsRelay(currentUrl, 12000).catch(() => null);
      if (!pageRes || !pageRes.ok || pageRes.text.length < 100) {
        if (visitedPages.size === 1) {
          const wpFallback = await tryWordPressApiBrowser(parsedSiteUrl.origin, itemLimit);
          if (wpFallback && wpFallback.items.length > 0) {
            return {
              ok: true,
              strategy: getCustomApiBaseUrl()
                ? 'WordPress REST API'
                : 'WordPress REST API (فعّل Cloudflare Worker لجلب السيرفرات)',
              siteTitle: wpFallback.siteTitle,
              totalDiscovered: wpFallback.items.length,
              items: wpFallback.items,
            };
          }

          const smUrls = await trySitemapDiscoveryBrowser(parsedSiteUrl.origin, itemLimit);
          if (smUrls.length > 0) {
            strategy = 'XML Sitemap Crawler (بدون خادم)';
            for (const u of smUrls) {
              discoveredMap.set(u, {
                url: u,
                title: decodeURIComponent(u.split('/').pop() || u),
                poster: '',
              });
            }
            break;
          }
          return {
            ok: false,
            error:
              'رفض الموقع الوصول التلقائي عبر المتصفح (حماية Cloudflare أو CORS). افتح تبويب الإعدادات لإضافة Cloudflare Worker المجاني، أو استخدم وضع "لصق HTML الموقع".',
          };
        }
        continue;
      }

      const extractedPage = extractListingLinksAndPaginationBrowser(pageRes.text, currentUrl);
      if (visitedPages.size === 1) siteTitle = extractedPage.siteTitle;

      for (const card of extractedPage.cards) {
        if (discoveredMap.size < itemLimit && !discoveredMap.has(card.url)) {
          discoveredMap.set(card.url, card);
        }
      }

      for (const nextUrl of extractedPage.nextUrls) {
        if (!visitedPages.has(nextUrl) && !queue.includes(nextUrl)) {
          queue.push(nextUrl);
        }
      }
    }

    if (discoveredMap.size === 0) {
      const wpFallback = await tryWordPressApiBrowser(parsedSiteUrl.origin, itemLimit);
      if (wpFallback && wpFallback.items.length > 0) {
        return {
          ok: true,
          strategy: 'WordPress REST API',
          siteTitle: wpFallback.siteTitle,
          totalDiscovered: wpFallback.items.length,
          items: wpFallback.items,
        };
      }

      const smUrls = await trySitemapDiscoveryBrowser(parsedSiteUrl.origin, itemLimit);
      if (smUrls.length > 0) {
        strategy = 'XML Sitemap Crawler (بدون خادم)';
        for (const u of smUrls) {
          discoveredMap.set(u, {
            url: u,
            title: decodeURIComponent(u.split('/').pop() || u),
            poster: '',
          });
        }
      }
    }
  }

  const candidates = Array.from(discoveredMap.values()).slice(0, itemLimit);
  if (candidates.length === 0) {
    return {
      ok: false,
      error:
        'لم يتم العثور على بطاقات أفلام أو مسلسلات في الرابط المحدد. جرّب لصق كود HTML للصفحة في وضع "لصق HTML الموقع".',
    };
  }

  const finalItems: ScrapedPayload[] = [];
  if (deepScrape) {
    const CONCURRENCY = getCustomApiBaseUrl() ? 4 : 3;
    for (let i = 0; i < candidates.length; i += CONCURRENCY) {
      const chunk = candidates.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        chunk.map(async (card) => {
          try {
            if (adapter && adapter.enabled) {
              const { scrapeSingleWithAdapterInBrowser } = await import('./clientAdapterEngine');
              const adpRes = await scrapeSingleWithAdapterInBrowser({ url: card.url, adapter });
              if (adpRes.ok && adpRes.extracted) {
                const parsed = adpRes.extracted;
                if (!parsed.poster && card.poster) {
                  parsed.poster = upgradeKnownImageUrlScraper(card.poster);
                  parsed.poster_url = parsed.poster;
                }
                if ((!parsed.title || parsed.title === 'عمل مستورد جديد') && card.title) {
                  parsed.title = card.title;
                }
                return parsed;
              }
            }
            const detailRes = await fetchViaBrowserOrCorsRelay(card.url, 9000);
            if (detailRes.ok && detailRes.text.length > 150) {
              const parsed = await scrapeFullItemInBrowser(card.url, detailRes.text);
              if (!parsed.poster && card.poster) {
                parsed.poster = upgradeKnownImageUrlScraper(card.poster);
                parsed.poster_url = parsed.poster;
                parsed.backdrop = '';
                parsed.backdrop_url = '';
                parsed.image_quality_status = 'missing_backdrop';
              }
              if ((!parsed.title || parsed.title === 'عمل مستورد جديد') && card.title) {
                parsed.title = card.title;
              }
              return parsed;
            }
          } catch {
            // Fall back to card summary
          }
          return buildFallbackCardItem(card);
        })
      );
      finalItems.push(...results);
    }
  } else {
    for (const card of candidates) {
      finalItems.push(buildFallbackCardItem(card));
    }
  }

  const needsRating = finalItems
    .map((it, idx) => ({ it, idx }))
    .filter(({ it }) => !it.imdb || it.imdb === 7.8);
  if (needsRating.length > 0) {
    try {
      const { resolveMediaRatingsBatch } = await import('./mediaRatings');
      const resolvedMap = await resolveMediaRatingsBatch(
        needsRating.map(({ it, idx }) => ({
          id: String(idx),
          title: it.title,
          englishTitle: it.englishTitle,
          year: it.year,
          kind: it.kind,
          imdbId: it.imdbId,
        }))
      );
      for (const { it, idx } of needsRating) {
        const found = resolvedMap[String(idx)];
        if (found && found.imdb > 0) {
          it.imdb = found.imdb;
          if (!it.imdbId && found.imdbId) it.imdbId = found.imdbId;
          if (found.votes) it.votes = found.votes;
          if ((!it.year || it.year === '2026') && found.year && /^(?:19|20)\d{2}$/.test(found.year)) {
            it.year = found.year;
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  return {
    ok: true,
    strategy,
    siteTitle,
    totalDiscovered: finalItems.length,
    items: finalItems,
    ...(adapter && adapter.enabled
      ? { adapterUsed: { id: adapter.id, name: adapter.name, version: adapter.version } }
      : {}),
  };
}

function buildFallbackCardItem(card: { url: string; title: string; poster: string }): ScrapedPayload {
  const isSeries = /مسلسل|حلقات/.test(card.title);
  const inferredYear = inferEffectiveYear(card.title).year;
  return {
    title: card.title || 'عمل مستورد',
    englishTitle: extractCleanEnglishTitleCandidate(card.title) || card.title || 'Imported Title',
    kind: isSeries ? 'series' : 'movie',
    categories: isSeries
      ? ['مسلسلات', /عربي|مصري/.test(card.title) ? 'مسلسلات عربية' : 'مسلسلات اجنبية']
      : ['افلام', /عربي|مصري/.test(card.title) ? 'افلام عربية' : 'افلام اجنبية'],
    genres: ['دراما'],
    year: inferredYear || '2026',
    country: 'الولايات المتحدة',
    language: 'مترجم للعربية',
    quality: 'WEB-DL',
    duration: '120 دقيقة',
    imdb: 7.8,
    votes: '10,000',
    poster: upgradeKnownImageUrlScraper(card.poster),
    backdrop: '',
    poster_url: upgradeKnownImageUrlScraper(card.poster),
    backdrop_url: '',
    poster_width: 0,
    poster_height: 0,
    backdrop_width: 0,
    backdrop_height: 0,
    image_source: card.poster ? 'scraped' : 'none',
    image_quality_status: 'missing_backdrop',
    tagline: card.title,
    story: card.title,
    sourceUrl: card.url,
    shortUrl: '',
    trailerUrl: '',
    cast: [],
    servers: [],
    downloads: [],
    seasons: [],
  };
}

export async function checkServerUrlsInBrowser(
  urls: string[]
): Promise<Record<string, { status: 'working' | 'warning' | 'broken'; label: string; detail: string }>> {
  const results: Record<
    string,
    { status: 'working' | 'warning' | 'broken'; label: string; detail: string }
  > = {};

  const filtered = await filterServersInBrowser(urls);
  filtered.forEach((entry) => {
    if (entry.ok) {
      results[entry.url] = {
        status: 'working',
        label: 'يعمل بشكل سليم',
        detail: entry.reason || 'السيرفر صالح للتشغيل',
      };
    } else if (entry.faultType === 'frame_blocked') {
      results[entry.url] = {
        status: 'warning',
        label: 'تحذير تضمين',
        detail: entry.reason,
      };
    } else {
      results[entry.url] = {
        status: 'broken',
        label: entry.faultType === 'not_video' ? 'صفحة موقع وليست فيديو' : 'سيرفر معطل',
        detail: entry.reason,
      };
    }
  });

  return results;
}

function extractUrlFromServerCandidate(srv?: { url?: string; embedCode?: string; watchUrl?: string }): string {
  if (!srv) return '';
  if (srv.embedCode) {
    const match = srv.embedCode.match(/src\s*=\s*["']([^"']+)["']/i);
    if (match?.[1] && /^https?:\/\//i.test(match[1].trim())) return match[1].trim();
    if (/^https?:\/\//i.test(srv.embedCode.trim())) return srv.embedCode.trim();
  }
  if (srv.url && /^https?:\/\//i.test(srv.url.trim())) return srv.url.trim();
  if (srv.watchUrl && /^https?:\/\//i.test(srv.watchUrl.trim())) return srv.watchUrl.trim();
  return '';
}

async function runFilterServersUnified(urls: string[]): Promise<Record<string, ServerFilterEntryResult>> {
  const uniqueUrls = Array.from(new Set(urls.map((u) => u.trim()).filter((u) => /^https?:\/\//i.test(u))));
  const resultMap: Record<string, ServerFilterEntryResult> = {};
  if (uniqueUrls.length === 0) return resultMap;

  for (let i = 0; i < uniqueUrls.length; i += 45) {
    const chunk = uniqueUrls.slice(i, i + 45);
    let backendResults: ServerFilterEntryResult[] | null = null;
    if (!shouldSkipBackendApiCalls()) {
      try {
        const response = await fetch(resolveApiEndpoint('/api/filter-servers'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: chunk }),
        });
        const ct = response.headers.get('content-type') || '';
        if (response.ok && ct.includes('application/json')) {
          const json = (await response.json()) as {
            ok?: boolean;
            results?: ServerFilterEntryResult[];
          };
          if (json.ok && Array.isArray(json.results)) {
            backendResults = json.results;
          }
        }
      } catch {
        // Static hosting -> fall back to browser/Worker filter
      }
    }

    const entries = backendResults || (await filterServersInBrowser(chunk));
    entries.forEach((entry) => {
      if (entry && entry.url) {
        resultMap[entry.url] = entry;
      }
    });
  }

  return resultMap;
}

export async function verifyAndFilterItemServers(item: MediaItem): Promise<{
  cleanedItem: MediaItem;
  removedCount: number;
  removedReasons: string[];
  totalValidServers: number;
}> {
  const allUrls: string[] = [];

  (item.servers || []).forEach((s) => {
    const u = extractUrlFromServerCandidate(s);
    if (u) allUrls.push(u);
  });

  (item.seasons || []).forEach((season) => {
    (season.episodes || []).forEach((ep) => {
      (ep.servers || []).forEach((s) => {
        const u = extractUrlFromServerCandidate(s);
        if (u) allUrls.push(u);
      });
      const epU = extractUrlFromServerCandidate(ep);
      if (epU) allUrls.push(epU);
    });
  });

  const filterMap = await runFilterServersUnified(allUrls);
  let removedCount = 0;
  const removedReasons: string[] = [];

  const isHealthyServer = (srv: { url?: string; embedCode?: string; watchUrl?: string }): boolean => {
    const u = extractUrlFromServerCandidate(srv);
    if (!u || isLikelyNonVideoWebsiteUrl(u)) {
      if (u || srv.url || srv.embedCode || srv.watchUrl) {
        removedCount++;
        removedReasons.push('رابط موقع أو فارغ');
      }
      return false;
    }
    const status = filterMap[u];
    if (status && !status.ok) {
      removedCount++;
      if (status.reason && !removedReasons.includes(status.reason)) {
        removedReasons.push(status.reason);
      }
      return false;
    }
    return true;
  };

  const resolveCleanedServerName = (rawName: string | undefined, idx: number): string => {
    const trimmed = String(rawName || '').trim();
    if (!trimmed || /^سيرفر\s*\d*$/i.test(trimmed) || /^(?:مستورد|embed|server\s*\d*)$/i.test(trimmed)) {
      return `سيرفر ${idx + 1}`;
    }
    return trimmed;
  };

  let cleanedRootServers = (item.servers || [])
    .filter((s) => isHealthyServer(s))
    .map((s, idx) => ({
      ...s,
      id: s.id || `srv-${Date.now()}-${idx + 1}`,
      name: resolveCleanedServerName(s.name, idx),
    }));

  const cleanedSeasons = (item.seasons || []).map((season) => ({
    ...season,
    episodes: (season.episodes || []).map((ep) => {
      const validEpServers = (ep.servers || [])
        .filter((s) => isHealthyServer(s))
        .map((s, idx) => ({
          ...s,
          id: s.id || `ep-s${season.seasonNumber}-e${ep.number}-srv-${idx + 1}`,
          name: resolveCleanedServerName(s.name, idx),
        }));

      let validWatchUrl = ep.watchUrl || '';
      let validEmbedCode = ep.embedCode || '';
      const epSingleUrl = extractUrlFromServerCandidate({ watchUrl: validWatchUrl, embedCode: validEmbedCode });
      if (epSingleUrl && (isLikelyNonVideoWebsiteUrl(epSingleUrl) || (filterMap[epSingleUrl] && !filterMap[epSingleUrl].ok))) {
        if (validEpServers.length === 0) {
          removedCount++;
        }
        validWatchUrl = '';
        validEmbedCode = '';
      }

      if (!validWatchUrl && validEpServers[0]?.url) {
        validWatchUrl = validEpServers[0].url;
      }

      return {
        ...ep,
        watchUrl: validWatchUrl,
        embedCode: validEmbedCode,
        servers: validEpServers,
      };
    }),
  }));

  if (cleanedRootServers.length === 0 && cleanedSeasons.length > 0) {
    const firstValidEp = cleanedSeasons
      .flatMap((s) => s.episodes)
      .find((ep) => ep.servers && ep.servers.length > 0);
    if (firstValidEp?.servers) {
      cleanedRootServers = firstValidEp.servers.map((s, idx) => ({
        ...s,
        id: `srv-${Date.now()}-${idx + 1}`,
        name: resolveCleanedServerName(s.name, idx),
      }));
    }
  }

  const totalEpServers = cleanedSeasons.reduce(
    (sum, season) =>
      sum +
      season.episodes.reduce(
        (eSum, ep) =>
          eSum +
          (ep.servers?.length || (extractUrlFromServerCandidate({ watchUrl: ep.watchUrl, embedCode: ep.embedCode }) ? 1 : 0)),
        0
      ),
    0
  );

  return {
    cleanedItem: {
      ...item,
      servers: cleanedRootServers,
      seasons: cleanedSeasons,
    },
    removedCount,
    removedReasons,
    totalValidServers: cleanedRootServers.length + totalEpServers,
  };
}
