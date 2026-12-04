import { collection, doc, increment, onSnapshot, serverTimestamp, setDoc } from 'firebase/firestore';
import { MediaItem } from '../types/media';
import { resolveApiEndpoint, shouldSkipBackendApiCalls } from './clientScraper';
import { getActiveDb } from './dbConnectionManager';

const LOCAL_MEDIA_VIEWS_KEY = 'rahaltv_real_media_views_v1';
const VIEW_COOLDOWN_MS = 10_000;
const recentRecordedTimestamps = new Map<string, number>();

export function sanitizeViewMediaId(mediaId: string): string {
  return (
    String(mediaId || '')
      .trim()
      .replace(/[^a-zA-Z0-9_\-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 128) || 'media-item'
  );
}

export function loadLocalMediaViewsMap(): Record<string, number> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(LOCAL_MEDIA_VIEWS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const clean: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const id = sanitizeViewMediaId(k);
      const count = Math.max(0, Math.round(Number(v) || 0));
      if (id && count > 0) clean[id] = count;
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveLocalMediaViewsMap(map: Record<string, number>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCAL_MEDIA_VIEWS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors
  }
}

export function mergeMediaViewsMaps(
  ...maps: Array<Record<string, number> | undefined | null>
): Record<string, number> {
  const merged: Record<string, number> = {};
  for (const m of maps) {
    if (!m || typeof m !== 'object') continue;
    for (const [rawKey, rawVal] of Object.entries(m)) {
      const id = sanitizeViewMediaId(rawKey);
      const count = Math.max(0, Math.round(Number(rawVal) || 0));
      if (!id || count <= 0) continue;
      merged[id] = Math.max(merged[id] || 0, count);
    }
  }
  return merged;
}

export function compareMediaByRealViews(a: MediaItem, b: MediaItem): number {
  const aReal = Math.max(0, Math.round(Number(a.realViews) || 0));
  const bReal = Math.max(0, Math.round(Number(b.realViews) || 0));
  if (bReal !== aReal) return bReal - aReal;

  const viewsDiff = (Number(b.views) || 0) - (Number(a.views) || 0);
  if (viewsDiff !== 0) return viewsDiff;

  return (b.updatedAtMs || b.createdAtMs || 0) - (a.updatedAtMs || a.createdAtMs || 0);
}

export function resetMediaViewCooldownForTests(): void {
  recentRecordedTimestamps.clear();
}

export async function fetchBackendMediaViews(): Promise<Record<string, number>> {
  if (shouldSkipBackendApiCalls()) return {};
  try {
    const res = await fetch(resolveApiEndpoint('/api/media/views'));
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) return {};
    const data = (await res.json()) as {
      ok?: boolean;
      viewsByMediaId?: Record<string, number>;
    };
    if (!data.ok || !data.viewsByMediaId) return {};
    return mergeMediaViewsMaps(data.viewsByMediaId);
  } catch {
    return {};
  }
}

export function subscribeFirestoreMediaViews(
  onUpdate: (viewsMap: Record<string, number>) => void
): () => void {
  try {
    const activeDb = getActiveDb();
    return onSnapshot(
      collection(activeDb, 'media_views'),
      (snapshot) => {
        const next: Record<string, number> = {};
        snapshot.docs.forEach((d) => {
          const data = d.data() as { mediaId?: unknown; views?: unknown };
          const id = sanitizeViewMediaId(String(data.mediaId || d.id));
          const count = Math.max(0, Math.round(Number(data.views) || 0));
          if (id && count > 0) next[id] = count;
        });
        onUpdate(next);
      },
      () => {
        // Non-fatal if rules not yet deployed or offline
      }
    );
  } catch {
    return () => {};
  }
}

export async function recordRealMediaView(params: {
  mediaId: string;
  source?: 'open' | 'play';
  isSignedIn?: boolean;
  onOptimisticIncrement?: (cleanId: string, nextCount: number) => void;
}): Promise<{ counted: boolean; mediaId: string; views: number }> {
  const cleanId = sanitizeViewMediaId(params.mediaId);
  if (!cleanId) return { counted: false, mediaId: '', views: 0 };

  const now = Date.now();
  const prevTs = recentRecordedTimestamps.get(cleanId) || 0;
  if (now - prevTs < VIEW_COOLDOWN_MS) {
    return { counted: false, mediaId: cleanId, views: loadLocalMediaViewsMap()[cleanId] || 0 };
  }
  recentRecordedTimestamps.set(cleanId, now);

  const localMap = loadLocalMediaViewsMap();
  const optimisticNext = (localMap[cleanId] || 0) + 1;
  localMap[cleanId] = optimisticNext;
  saveLocalMediaViewsMap(localMap);
  params.onOptimisticIncrement?.(cleanId, optimisticNext);

  let authoritativeViews = optimisticNext;

  // Persist to backend Express server (works for both guests & signed-in users)
  if (!shouldSkipBackendApiCalls()) {
    try {
      const res = await fetch(
        resolveApiEndpoint(`/api/media/${encodeURIComponent(cleanId)}/view`),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ source: params.source || 'open' }),
        }
      );
      const ct = res.headers.get('content-type') || '';
      if (res.ok && ct.includes('application/json')) {
        const json = (await res.json()) as { ok?: boolean; views?: number };
        if (json.ok && typeof json.views === 'number' && json.views > 0) {
          authoritativeViews = Math.max(authoritativeViews, Math.round(json.views));
          const refreshed = loadLocalMediaViewsMap();
          refreshed[cleanId] = authoritativeViews;
          saveLocalMediaViewsMap(refreshed);
          params.onOptimisticIncrement?.(cleanId, authoritativeViews);
        }
      }
    } catch {
      // Offline / static hosting fallback already updated localMap
    }
  }

  // Persist to Firestore aggregate counter when signed in
  if (params.isSignedIn) {
    try {
      const activeDb = getActiveDb();
      const ref = doc(activeDb, 'media_views', cleanId);
      await setDoc(
        ref,
        {
          id: cleanId,
          mediaId: cleanId,
          views: increment(1),
          lastViewedAtMs: now,
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
    } catch {
      // Non-fatal if rules not yet deployed or offline
    }
  }

  return { counted: true, mediaId: cleanId, views: authoritativeViews };
}
