/**
 * Shared pure-TypeScript helpers for extracting watch servers from complex streaming site patterns
 * (Anime4Up player.php wrappers, MyCima String.fromCharCode arrays, Lodynet PostData.ServersWatch,
 * TopCinema Ajaxat/Single/Server.php, AnimeLuxe mirai-signal REST resolve, ArabSeed gateway unwrapping,
 * parked/Cloudflare/seized page diagnostics).
 *
 * Works identically in Node.js server and browser environments without external deps or eval().
 */

export function decodeBase64CrossEnv(input: string): string {
  const clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  if (!clean) return '';
  try {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(clean, 'base64').toString('utf-8').trim();
    }
  } catch {
    // fallback to atob
  }
  try {
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      return new TextDecoder().decode(bytes).trim();
    }
  } catch {
    // ignore invalid base64
  }
  return '';
}

/**
 * Unwraps query-parameter video wrappers such as:
 *   https://anime4up.quest/player.php?url=https%3A%2F%2Fmorencius.com%2Fv%2Fxsv8ly0pr2jr
 */
export function unwrapWrapperStreamUrl(rawUrl: string): string {
  const input = String(rawUrl || '').trim();
  if (!input) return input;
  try {
    let current = input;
    for (let depth = 0; depth < 2; depth++) {
      const u = new URL(current);
      const pathLower = u.pathname.toLowerCase();
      const isWrapperPath =
        /\/(?:player|embed|play|stream|watch|redirect|go|out|frame)(?:\.php|\.html?)?$/i.test(pathLower) ||
        u.searchParams.has('url') ||
        u.searchParams.has('embed') ||
        u.searchParams.has('stream') ||
        u.searchParams.has('link');
      if (!isWrapperPath) break;

      let inner = '';
      for (const param of ['url', 'embed', 'stream', 'link', 'src', 'file', 'v']) {
        const val = u.searchParams.get(param);
        if (val && /^(?:https?:)?\/\//i.test(val.trim())) {
          inner = val.trim();
          break;
        }
      }
      if (!inner) break;
      if (inner.startsWith('//')) inner = `https:${inner}`;
      try {
        const parsedInner = new URL(inner);
        if (!['http:', 'https:'].includes(parsedInner.protocol)) break;
        current = parsedInner.toString();
      } catch {
        break;
      }
    }
    return current;
  } catch {
    return input;
  }
}

/**
 * Safely decodes MyCima-style inline script obfuscations such as:
 *   var _rid="120935";
 *   var _h=_s([60,100,105,118,...])+encodeURIComponent(_rid)+_s([47,34,...]);
 * Also handles direct String.fromCharCode(60, 105, 102, ...) sequences.
 * Strictly string/charCode arithmetic — zero eval().
 */
export function decodeFromCharCodeScripts(scriptText: string): string[] {
  const results: string[] = [];
  if (!scriptText || scriptText.length < 20) return results;

  // Capture simple local string variables (e.g., var _rid = "120935";)
  const strVars = new Map<string, string>();
  const varAssignRe = /(?:var|let|const)\s+([A-Za-z_$][A-Za-z0-9_$]{0,24})\s*=\s*["']([^"'\r\n]{1,120})["']/g;
  let vm: RegExpExecArray | null;
  while ((vm = varAssignRe.exec(scriptText)) !== null) {
    strVars.set(vm[1], vm[2]);
  }

  const decodeIntList = (numsStr: string): string => {
    const parts = numsStr.split(',').map((s) => Number(s.trim()));
    if (parts.length < 8 || parts.some((n) => !Number.isFinite(n) || n < 9 || n > 65535)) {
      return '';
    }
    return String.fromCharCode(...parts);
  };

  // Replace _fn([60, 105, ...]) and String.fromCharCode(60, 105, ...) and encodeURIComponent(varName)
  if (/fromCharCode|encodeURIComponent|_s\s*\(\s*\[/i.test(scriptText)) {
    let transformed = scriptText;
    transformed = transformed.replace(
      /(?:[A-Za-z_$][A-Za-z0-9_$]*)\s*\(\s*\[\s*((?:\d{1,5}\s*,\s*){7,}\d{1,5})\s*\]\s*\)/g,
      (_, list) => {
        const dec = decodeIntList(list);
        return dec ? JSON.stringify(dec) : _;
      }
    );
    transformed = transformed.replace(
      /(?:String\.)?fromCharCode\s*\(\s*((?:\d{1,5}\s*,\s*){7,}\d{1,5})\s*\)/g,
      (_, list) => {
        const dec = decodeIntList(list);
        return dec ? JSON.stringify(dec) : _;
      }
    );
    transformed = transformed.replace(
      /encodeURIComponent\s*\(\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\)/g,
      (full, varName) => {
        const val = strVars.get(varName);
        return val !== undefined ? JSON.stringify(encodeURIComponent(val)) : full;
      }
    );
    // Collapse concatenated string literals: "abc" + "def" -> "abcdef"
    for (let pass = 0; pass < 6; pass++) {
      const next = transformed.replace(/"([^"\\]*(?:\\.[^"\\]*)*)"\s*\+\s*"([^"\\]*(?:\\.[^"\\]*)*)"/g, (_, a, b) => {
        return `"${a}${b}"`;
      });
      if (next === transformed) break;
      transformed = next;
    }

    // Extract decoded HTML strings or URLs inside quotes
    const strLitRe = /"([^"\\]*(?:\\.[^"\\]*)*)"/g;
    let sm: RegExpExecArray | null;
    while ((sm = strLitRe.exec(transformed)) !== null) {
      let val = sm[1];
      try {
        val = JSON.parse(`"${sm[1]}"`) as string;
      } catch {
        // keep raw
      }
      if (/<(?:iframe|embed|video|source)\b/i.test(val) || /https?:\/\/[^\s"'<>]+/i.test(val)) {
        results.push(val);
      }
    }
  }

  return results;
}

export interface LodynetExtractedServer {
  url: string;
  name: string;
}

/**
 * Extracts servers from Lodynet's inline `PostData.ServersWatch` array + `window.PageData` tokens
 * (`TokenPlus1` for Id 73, `TokenVidlo` for Id 116413).
 */
export function extractLodynetPostDataServers(scriptText: string): LodynetExtractedServer[] {
  const out: LodynetExtractedServer[] = [];
  if (!scriptText || !/ServersWatch/i.test(scriptText)) return out;

  const tokenPlus1 =
    scriptText.match(/["']?TokenPlus1["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] || '';
  const tokenVidlo =
    scriptText.match(/["']?TokenVidlo["']?\s*[:=]\s*["']([^"']+)["']/i)?.[1] || '';

  const arrMatch = scriptText.match(/(?:"?ServersWatch"?)\s*[:=]\s*(\[[\s\S]*?\])(?=\s*[,;}\n])/);
  if (!arrMatch?.[1]) return out;

  let items: Array<{ Id?: number | string; Name?: string; Embed?: string; Encrypted?: boolean }> = [];
  try {
    items = JSON.parse(arrMatch[1]) as typeof items;
  } catch {
    return out;
  }
  if (!Array.isArray(items)) return out;

  const seenUrls = new Set<string>();
  for (const item of items) {
    if (!item || typeof item.Embed !== 'string' || !item.Embed.trim()) continue;
    let decoded = decodeBase64CrossEnv(item.Embed);
    if (!decoded) continue;

    const idNum = Number(item.Id);
    if (idNum === 73 && tokenPlus1 && !decoded.includes(tokenPlus1)) {
      decoded = `${decoded}${tokenPlus1}`;
    } else if (idNum === 116413 && tokenVidlo && !decoded.includes(tokenVidlo)) {
      decoded = `${decoded}${tokenVidlo}`;
    }

    if (decoded.startsWith('//')) decoded = `https:${decoded}`;
    if (!/^https?:\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(decoded)) continue;
    if (seenUrls.has(decoded)) continue;
    seenUrls.add(decoded);

    out.push({
      url: decoded,
      name: String(item.Name || '').trim() || `سيرفر ${out.length + 1}`,
    });
  }

  return out;
}

export interface TopCinemaAjaxBatch {
  endpoint: string;
  items: Array<{ id: string; serverIndex: string; name: string }>;
}

export function extractTopCinemaAjaxServerRequests(
  html: string,
  pageUrl: string
): TopCinemaAjaxBatch | null {
  if (!html || !/server--item|Ajaxat/i.test(html)) return null;

  let origin = '';
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return null;
  }

  const ajaxBaseMatch = html.match(/MyAjaxURL\s*=\s*["']([^"']+)["']/i);
  const baseUrl = ajaxBaseMatch?.[1]
    ? new URL(ajaxBaseMatch[1], origin).toString().replace(/\/+$/, '')
    : `${origin}/wp-content/themes/movies2023/Ajaxat`;
  const endpoint = baseUrl.endsWith('.php') ? baseUrl : `${baseUrl}/Single/Server.php`;

  const items: Array<{ id: string; serverIndex: string; name: string }> = [];
  const seen = new Set<string>();
  const liRe = /<li\b([^>]*\bserver--item\b[^>]*)>([\s\S]*?)<\/li>/gi;
  let m: RegExpExecArray | null;
  while ((m = liRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const inner = m[2] || '';
    const id = attrs.match(/data-id\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '';
    const idx = attrs.match(/data-server\s*=\s*["']([^"']+)["']/i)?.[1]?.trim() || '';
    if (!id || idx === '') continue;
    const key = `${id}:${idx}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const textName = inner
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    items.push({
      id,
      serverIndex: idx,
      name: textName || `سيرفر ${items.length + 1}`,
    });
  }

  return items.length > 0 ? { endpoint, items: items.slice(0, 20) } : null;
}

export interface AnimeLuxeResolveBatch {
  episodeId: string;
  items: Array<{ endpoint: string; name: string; quality: string }>;
}

export function extractAnimeLuxeResolveRequests(
  html: string,
  pageUrl: string
): AnimeLuxeResolveBatch | null {
  if (!html || !/data-episode-id|data-source-index/i.test(html)) return null;

  let origin = '';
  try {
    origin = new URL(pageUrl).origin;
  } catch {
    return null;
  }

  const epId = html.match(/data-episode-id\s*=\s*["'](\d{1,12})["']/i)?.[1] || '';
  if (!epId) return null;

  const items: Array<{ endpoint: string; name: string; quality: string }> = [];
  const seen = new Set<string>();
  const btnRe = /<(?:button|li|a)\b([^>]*\bdata-source-index\b[^>]*)>([\s\S]*?)<\/(?:button|li|a)>/gi;
  let m: RegExpExecArray | null;
  while ((m = btnRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const inner = m[2] || '';
    const idx = attrs.match(/data-source-index\s*=\s*["'](\d{1,4})["']/i)?.[1] || '';
    if (!idx || seen.has(idx)) continue;
    seen.add(idx);

    const plainText = inner
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const qMatch = plainText.match(/\b(4K|2160p|1080p|720p|480p|360p|FHD|HD)\b/i);
    const quality = qMatch
      ? /^fhd$/i.test(qMatch[1])
        ? '1080p'
        : qMatch[1].toUpperCase()
      : '1080p';
    const cleanedName = plainText
      .replace(/^\d{1,2}\s+/, '')
      .replace(/\b(4K|2160p|1080p|720p|480p|360p|FHD|HD)\b/gi, '')
      .trim();

    items.push({
      endpoint: `${origin}/wp-json/mirai-signal/v1/episodes/${epId}/player/${idx}/resolve`,
      name: cleanedName || `سيرفر ${items.length + 1}`,
      quality,
    });
  }

  return items.length > 0 ? { episodeId: epId, items: items.slice(0, 20) } : null;
}

/**
 * Extracts target URL from ArabSeed safe-access gateway pages (arbsd.com -> arbsd.net -> arabseeds.watch).
 */
export function extractArbsdGatewayTarget(html: string, currentUrl: string): string | null {
  if (!html || !/arbsd\.|arabseed/i.test(`${currentUrl} ${html.slice(0, 4000)}`)) {
    return null;
  }
  const hasRealContent = /server-item|watch__btn|<iframe|li\.movie__block/i.test(html);
  if (hasRealContent) return null;

  const links = Array.from(html.matchAll(/href\s*=\s*["'](https?:\/\/[^"'\s<>]+)["']/gi)).map((m) => m[1]);
  const preferred =
    links.find((l) => /arabseeds\.watch|arabseed\./i.test(l) && !/arbsd\.com/i.test(l)) ||
    links.find((l) => /arbsd\.net/i.test(l));
  return preferred || null;
}

export function isCloudflareChallengePage(status: number, html: string): boolean {
  const head = (html || '').slice(0, 15000);
  if (
    /<title>\s*(?:Just a moment|Attention Required|Cloudflare|Access Denied|Checking your browser)/i.test(head) ||
    /challenge-platform|cf-turnstile|cdn-cgi\/challenge-platform/i.test(head)
  ) {
    return true;
  }
  if (status === 403 && /cloudflare|cf-ray|just a moment|access denied/i.test(head)) {
    return true;
  }
  return false;
}

export function isParkedOrSeizedPage(html: string, finalUrl: string): {
  isStub: boolean;
  reason: 'seized' | 'parked' | 'guide_only' | null;
} {
  if (/alliance4creativity\.com/i.test(finalUrl) || /alliance4creativity\.com|ACE\s*Global/i.test(html.slice(0, 8000))) {
    return { isStub: true, reason: 'seized' };
  }
  if (
    html.length < 30000 &&
    !/<iframe|data-stream-url|data-embed|data-src|WatchList|ServersWatch|server--item/i.test(html) &&
    /parked|domain\s*(?:is\s*)?(?:for\s*sale|expired)|sedoparking|godaddy|hugedomains|bodis|afternic/i.test(html)
  ) {
    return { isStub: true, reason: 'parked' };
  }
  if (
    /cimawbas-official\.cyou/i.test(finalUrl) &&
    /justwatch|tm-watch|مصادر المشاهدة المتوفرة/i.test(html) &&
    !/<iframe|data-embed|data-link/i.test(html)
  ) {
    return { isStub: true, reason: 'guide_only' };
  }
  return { isStub: false, reason: null };
}
