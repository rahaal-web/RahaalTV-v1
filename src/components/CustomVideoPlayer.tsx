import {
  CSSProperties,
  MutableRefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import Plyr from 'plyr';
import 'plyr/dist/plyr.css';
import {
  AlertTriangle,
  Captions,
  CheckCircle2,
  FastForward,
  Flag,
  Play,
  RefreshCw,
  Rewind,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { MediaItem } from '../types/media';
import { extractYouTubeVideoId } from '../lib/trailerUtils';
import {
  buildWatchProgressId,
  computeWatchProgressPayload,
  formatPlaybackSeconds,
  loadLocalWatchProgressMap,
  saveWatchProgressEntry,
} from '../lib/watchProgress';
import { loadLocalRecentlyWatchedMap } from '../lib/recentlyWatched';

export interface CustomVideoPlayerProps {
  src: string;
  poster?: string;
  title?: string;
  media?: MediaItem;
  userId?: string;
  profileId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  autoPlay?: boolean;
  subtitleUrl?: string;
  allowCustomSubtitle?: boolean;
  accentColor?: string;
  iframeSandbox?: string;
  iframeReferrerPolicy?: React.HTMLAttributeReferrerPolicy;
  onTryNextServer?: () => void;
  onRetry?: () => void;
  onReportBroken?: () => void;
  isReportSubmitted?: boolean;
  reportSubmitting?: boolean;
  onReady?: () => void;
  onPlaying?: (videoEl: HTMLVideoElement | null) => void;
  onPause?: (videoEl: HTMLVideoElement | null) => void;
  onTimeUpdate?: (currentTime: number, duration: number, videoEl: HTMLVideoElement | null) => void;
  onEnded?: () => void;
  onError?: (reason: string) => void;
  onAutoplayBlocked?: () => void;
  className?: string;
  videoRef?: MutableRefObject<HTMLVideoElement | null>;
}

type HlsInstanceLike = {
  currentLevel: number;
  levels: Array<{ height?: number; width?: number; bitrate?: number }>;
  subtitleTracks?: Array<{ id?: number; name?: string; lang?: string }>;
  subtitleTrack: number;
  loadSource: (url: string) => void;
  attachMedia: (media: HTMLMediaElement) => void;
  startLoad: (startPosition?: number) => void;
  recoverMediaError: () => void;
  destroy: () => void;
};

type HudBadgeState =
  | { kind: 'seek-forward'; text: string }
  | { kind: 'seek-backward'; text: string }
  | { kind: 'volume'; text: string; muted?: boolean }
  | { kind: 'captions'; text: string };

const PLYR_ARABIC_I18N: Plyr.Options['i18n'] = {
  restart: 'إعادة التشغيل',
  rewind: 'ترجيع {seektime} ث',
  play: 'تشغيل',
  pause: 'إيقاف مؤقت',
  fastForward: 'تقديم {seektime} ث',
  seek: 'تقديم / ترجيع',
  seekLabel: '{currentTime} من {duration}',
  played: 'تم تشغيله',
  buffered: 'تم تحميله',
  currentTime: 'الوقت الحالي',
  duration: 'المدة',
  volume: 'الصوت',
  mute: 'كتم الصوت',
  unmute: 'إلغاء الكتم',
  enableCaptions: 'تفعيل الترجمة',
  disableCaptions: 'إيقاف الترجمة',
  download: 'تحميل',
  enterFullscreen: 'ملء الشاشة',
  exitFullscreen: 'إنهاء ملء الشاشة',
  frameTitle: 'مشغل {title}',
  captions: 'الترجمة',
  settings: 'الإعدادات',
  pip: 'نافذة عائمة (PiP)',
  menuBack: 'رجوع',
  speed: 'السرعة',
  normal: 'عادية',
  quality: 'الجودة',
  loop: 'تكرار',
  start: 'بداية',
  end: 'نهاية',
  all: 'الكل',
  reset: 'إعادة ضبط',
  disabled: 'إيقاف',
  enabled: 'تفعيل',
  advertisement: 'إعلان',
  qualityBadge: {
    2160: '4K',
    1440: '2K',
    1080: 'FHD',
    720: 'HD',
    576: 'SD',
    480: 'SD',
  },
  qualityLabel: {
    0: 'تلقائي (Auto)',
  },
};

const DIRECT_VIDEO_RX = /\.(mp4|webm|ogg|m4v|mov)(\?|$|#)/i;
const HLS_VIDEO_RX = /\.m3u8(\?|$|#)/i;
const HLS_MANIFEST_TIMEOUT_MS = 16000;
const FALLBACK_PROGRESS_KEY = 'rahaltv_player_url_resume_v1';

function readUrlResumePosition(src: string): number {
  if (typeof window === 'undefined' || !src) return 0;
  try {
    const raw = window.localStorage.getItem(FALLBACK_PROGRESS_KEY);
    if (!raw) return 0;
    const map = JSON.parse(raw) as Record<string, { pos: number; dur: number; ts: number }>;
    const hit = map?.[src];
    if (!hit || !Number.isFinite(hit.pos) || hit.pos < 10) return 0;
    if (hit.dur > 0 && hit.pos >= hit.dur * 0.92) return 0;
    return hit.pos;
  } catch {
    return 0;
  }
}

function saveUrlResumePosition(src: string, pos: number, dur: number): void {
  if (typeof window === 'undefined' || !src) return;
  try {
    const raw = window.localStorage.getItem(FALLBACK_PROGRESS_KEY);
    const map: Record<string, { pos: number; dur: number; ts: number }> = raw
      ? (JSON.parse(raw) as Record<string, { pos: number; dur: number; ts: number }>)
      : {};
    const completed = dur > 0 && pos >= dur * 0.92;
    if (completed || pos < 5) {
      delete map[src];
    } else {
      map[src] = { pos: Math.round(pos), dur: Math.round(dur || 0), ts: Date.now() };
    }
    const entries = Object.entries(map);
    const pruned =
      entries.length > 80
        ? Object.fromEntries(entries.sort((a, b) => b[1].ts - a[1].ts).slice(0, 80))
        : map;
    window.localStorage.setItem(FALLBACK_PROGRESS_KEY, JSON.stringify(pruned));
  } catch {
    // Ignore storage quota errors
  }
}

function resolveSavedResumeSeconds(params: {
  src: string;
  media?: MediaItem;
  userId: string;
  profileId: string;
  seasonNumber?: number;
  episodeNumber?: number;
}): number {
  const { src, media, userId, profileId, seasonNumber, episodeNumber } = params;
  if (!media?.id) {
    return readUrlResumePosition(src);
  }

  try {
    const map = loadLocalWatchProgressMap();
    const candidateIds = [
      buildWatchProgressId({ userId, profileId, mediaId: media.id, seasonNumber, episodeNumber }),
      buildWatchProgressId({ userId: 'guest', profileId: 'main', mediaId: media.id, seasonNumber, episodeNumber }),
    ];

    let bestPos = 0;
    let bestTs = 0;

    for (const id of candidateIds) {
      const rec = map[id];
      if (!rec || rec.completed) continue;
      if (rec.positionSec >= 10 && (!rec.durationSec || rec.positionSec < rec.durationSec * 0.92)) {
        if ((rec.updatedAtMs || 0) >= bestTs) {
          bestTs = rec.updatedAtMs || 0;
          bestPos = rec.positionSec;
        }
      }
    }

    // Also check Recently Watched store if no newer watchProgress entry exists
    const rwMap = loadLocalRecentlyWatchedMap();
    for (const rec of Object.values(rwMap)) {
      if (rec.mediaId !== media.id || rec.completed) continue;
      if (typeof seasonNumber === 'number' && rec.seasonNumber !== seasonNumber) continue;
      if (typeof episodeNumber === 'number' && rec.episodeNumber !== episodeNumber) continue;
      if (rec.positionSec >= 10 && (!rec.durationSec || rec.positionSec < rec.durationSec * 0.92)) {
        if ((rec.lastWatchedAtMs || 0) > bestTs) {
          bestTs = rec.lastWatchedAtMs || 0;
          bestPos = rec.positionSec;
        }
      }
    }

    return bestPos;
  } catch {
    return readUrlResumePosition(src);
  }
}

function getFriendlyMediaError(code?: number | null): string {
  switch (code) {
    case 1:
      return 'تم إيقاف تحميل الفيديو.';
    case 2:
      return 'حدث خطأ في الشبكة أثناء تحميل الفيديو. تحقق من اتصالك أو أعد المحاولة.';
    case 3:
      return 'تعذر فك تشفير ملف الفيديو في المتصفح.';
    case 4:
      return 'صيغة الفيديو غير مدعومة أو الرابط غير صالح حالياً.';
    default:
      return 'تعذر تشغيل هذا الرابط حالياً. قد يكون الرابط متوقفاً أو محجوباً مؤقتاً.';
  }
}

function tryLockLandscape(): void {
  try {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (mode: string) => Promise<void>;
    };
    const isMobileViewport =
      typeof window !== 'undefined' &&
      (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 1024);
    if (isMobileViewport && orientation && typeof orientation.lock === 'function') {
      void orientation.lock('landscape').catch(() => {
        // Orientation lock unsupported on iOS Safari / desktop browsers
      });
    }
  } catch {
    // Silent safeguard
  }
}

function tryUnlockOrientation(): void {
  try {
    const orientation = screen.orientation as ScreenOrientation & {
      unlock?: () => void;
    };
    if (orientation && typeof orientation.unlock === 'function') {
      orientation.unlock();
    }
  } catch {
    // Silent safeguard
  }
}

function buildYouTubeEmbedUrl(videoId: string, autoPlay: boolean): string {
  const params = new URLSearchParams({
    rel: '0',
    modestbranding: '1',
    playsinline: '1',
    enablejsapi: '0',
    iv_load_policy: '3',
  });
  if (autoPlay) params.set('autoplay', '1');
  return `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?${params.toString()}`;
}

export default function CustomVideoPlayer({
  src,
  poster,
  title = 'مشغل الفيديو',
  media,
  userId = 'guest',
  profileId = 'main',
  seasonNumber,
  episodeNumber,
  autoPlay = false,
  subtitleUrl = '',
  allowCustomSubtitle = false,
  accentColor,
  iframeSandbox,
  iframeReferrerPolicy = 'strict-origin-when-cross-origin',
  onTryNextServer,
  onRetry,
  onReportBroken,
  isReportSubmitted = false,
  reportSubmitting = false,
  onReady,
  onPlaying,
  onPause,
  onTimeUpdate,
  onEnded,
  onError,
  onAutoplayBlocked,
  className = '',
  videoRef,
}: CustomVideoPlayerProps) {
  const shellRef = useRef<HTMLDivElement | null>(null);
  const plyrHostRef = useRef<HTMLDivElement | null>(null);
  const plyrInstanceRef = useRef<Plyr | null>(null);
  const internalVideoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<HlsInstanceLike | null>(null);
  const lastProgressSaveRef = useRef<number>(0);
  const resumeAppliedRef = useRef<boolean>(false);
  const doubleTapRef = useRef<{ lastTime: number; side: 'left' | 'right' | null }>({
    lastTime: 0,
    side: null,
  });
  const hudTimerRef = useRef<number | null>(null);
  const resumeBannerTimerRef = useRef<number | null>(null);

  const [retryTick, setRetryTick] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [autoplayNeedsTap, setAutoplayNeedsTap] = useState(false);
  const [hudBadge, setHudBadge] = useState<HudBadgeState | null>(null);
  const [resumeBannerSec, setResumeBannerSec] = useState<number | null>(null);
  const [hlsSubtitles, setHlsSubtitles] = useState<Array<{ index: number; label: string }>>([]);
  const [selectedHlsSub, setSelectedHlsSub] = useState<number>(-1);
  const [customVttUrl, setCustomVttUrl] = useState<string>(subtitleUrl);
  const [showSubPanel, setShowSubPanel] = useState(false);

  // Keep latest callbacks in refs so Plyr/HLS effects don't re-init on parent re-renders
  const callbacksRef = useRef({
    onReady,
    onPlaying,
    onPause,
    onTimeUpdate,
    onEnded,
    onError,
    onAutoplayBlocked,
  });
  callbacksRef.current = {
    onReady,
    onPlaying,
    onPause,
    onTimeUpdate,
    onEnded,
    onError,
    onAutoplayBlocked,
  };

  const progressCtxRef = useRef({
    src,
    media,
    userId,
    profileId,
    seasonNumber,
    episodeNumber,
  });
  progressCtxRef.current = {
    src,
    media,
    userId,
    profileId,
    seasonNumber,
    episodeNumber,
  };

  useEffect(() => {
    setCustomVttUrl(subtitleUrl);
  }, [subtitleUrl]);

  const cleanSrc = useMemo(() => String(src || '').trim(), [src]);
  const youtubeId = useMemo(() => extractYouTubeVideoId(cleanSrc), [cleanSrc]);
  const isHls = useMemo(() => HLS_VIDEO_RX.test(cleanSrc), [cleanSrc]);
  const isDirectVideo = useMemo(
    () => isHls || DIRECT_VIDEO_RX.test(cleanSrc),
    [isHls, cleanSrc]
  );

  const showHud = useCallback((badge: HudBadgeState) => {
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current);
    }
    setHudBadge(badge);
    hudTimerRef.current = window.setTimeout(() => {
      setHudBadge(null);
      hudTimerRef.current = null;
    }, 700);
  }, []);

  const persistProgress = useCallback((pos: number, dur: number, force = false) => {
    if (!Number.isFinite(pos) || pos < 3) return;
    const now = Date.now();
    if (!force && now - lastProgressSaveRef.current < 4500) return;
    lastProgressSaveRef.current = now;

    const ctx = progressCtxRef.current;
    if (ctx.media?.id) {
      const payload = computeWatchProgressPayload({
        userId: ctx.userId,
        profileId: ctx.profileId,
        media: ctx.media,
        seasonNumber: ctx.seasonNumber,
        episodeNumber: ctx.episodeNumber,
        positionSec: pos,
        durationSec: Number.isFinite(dur) ? dur : 0,
        lastServerUrl: ctx.src,
      });
      // Save locally only — PlayerModal continues to handle existing cloud sync without DB schema changes
      void saveWatchProgressEntry(payload, { isSignedIn: false }).catch(() => {
        // Ignore storage errors
      });
    } else {
      saveUrlResumePosition(ctx.src, pos, Number.isFinite(dur) ? dur : 0);
    }
  }, []);

  const handleTriggerRetry = useCallback(() => {
    setErrorMessage(null);
    setAutoplayNeedsTap(false);
    setRetryTick((t) => t + 1);
    onRetry?.();
  }, [onRetry]);

  const handleRestartFromBeginning = useCallback(() => {
    const vid = internalVideoRef.current;
    if (vid) {
      vid.currentTime = 0;
      void vid.play().catch(() => {
        // Ignore
      });
    }
    setResumeBannerSec(null);
    persistProgress(0, vid?.duration || 0, true);
  }, [persistProgress]);

  const handleToggleFullscreen = useCallback(() => {
    const player = plyrInstanceRef.current;
    if (!player) return;
    if (player.fullscreen.active) {
      player.fullscreen.exit();
    } else {
      player.fullscreen.enter();
    }
  }, []);

  const handleSeekBy = useCallback(
    (deltaSec: number) => {
      const vid = internalVideoRef.current;
      if (!vid) return;
      const dur = Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : vid.currentTime + Math.abs(deltaSec);
      vid.currentTime = Math.max(0, Math.min(dur, vid.currentTime + deltaSec));
      showHud({
        kind: deltaSec > 0 ? 'seek-forward' : 'seek-backward',
        text: deltaSec > 0 ? `+${deltaSec} ث` : `${deltaSec} ث`,
      });
    },
    [showHud]
  );

  // Clean up timers on unmount
  useEffect(() => {
    return () => {
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current);
      if (resumeBannerTimerRef.current !== null) window.clearTimeout(resumeBannerTimerRef.current);
      tryUnlockOrientation();
    };
  }, []);

  // Main Plyr + HLS.js lifecycle for direct MP4/WebM/OGG and HLS (.m3u8) streams
  useEffect(() => {
    if (!isDirectVideo || !cleanSrc) return;
    const host = plyrHostRef.current;
    if (!host) return;

    let cancelled = false;
    let hlsManifestTimer: number | null = null;
    let networkRecoveries = 0;
    let mediaRecoveries = 0;
    let plyrDestroyed = false;

    setErrorMessage(null);
    setAutoplayNeedsTap(false);
    setIsLoading(true);
    setHlsSubtitles([]);
    setSelectedHlsSub(-1);
    setResumeBannerSec(null);
    resumeAppliedRef.current = false;

    // Reset container cleanly before mounting imperative <video> for Plyr
    host.innerHTML = '';
    const videoEl = document.createElement('video');
    videoEl.preload = 'metadata';
    videoEl.playsInline = true;
    videoEl.setAttribute('playsinline', '');
    videoEl.setAttribute('webkit-playsinline', '');
    videoEl.className = 'w-full h-full bg-black';
    if (poster) {
      videoEl.poster = poster;
    }
    const trimmedVtt = customVttUrl.trim();
    if (trimmedVtt && /^https?:\/\//i.test(trimmedVtt)) {
      videoEl.crossOrigin = 'anonymous';
      const track = document.createElement('track');
      track.kind = 'captions';
      track.label = 'ترجمة مخصصة';
      track.srclang = 'ar';
      track.src = trimmedVtt;
      track.default = true;
      videoEl.appendChild(track);
    }

    host.appendChild(videoEl);
    internalVideoRef.current = videoEl;
    if (videoRef) videoRef.current = videoEl;

    const savedResumeSec = resolveSavedResumeSeconds({
      src: cleanSrc,
      media: progressCtxRef.current.media,
      userId: progressCtxRef.current.userId,
      profileId: progressCtxRef.current.profileId,
      seasonNumber: progressCtxRef.current.seasonNumber,
      episodeNumber: progressCtxRef.current.episodeNumber,
    });

    const applyResumeIfNeeded = () => {
      if (resumeAppliedRef.current || savedResumeSec < 10) return;
      resumeAppliedRef.current = true;
      const dur = videoEl.duration;
      if (Number.isFinite(dur) && dur > 0 && savedResumeSec >= dur * 0.92) {
        return;
      }
      try {
        videoEl.currentTime = savedResumeSec;
        setResumeBannerSec(savedResumeSec);
        if (resumeBannerTimerRef.current !== null) {
          window.clearTimeout(resumeBannerTimerRef.current);
        }
        resumeBannerTimerRef.current = window.setTimeout(() => {
          setResumeBannerSec(null);
          resumeBannerTimerRef.current = null;
        }, 7000);
      } catch {
        // Ignore seek error before ready
      }
    };

    const failWithMessage = (msg: string) => {
      if (cancelled) return;
      setIsLoading(false);
      setErrorMessage(msg);
      callbacksRef.current.onError?.(msg);
    };

    const attachPlyrInstance = (qualityOptions?: Plyr.Options['quality']) => {
      if (cancelled || plyrDestroyed) return;
      if (plyrInstanceRef.current) {
        try {
          plyrInstanceRef.current.destroy();
        } catch {
          // Ignore destroy error
        }
        plyrInstanceRef.current = null;
      }

      const baseUrl = import.meta.env.BASE_URL || '/';
      const iconUrl = `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}plyr.svg`;

      const player = new Plyr(videoEl, {
        controls: [
          'play-large',
          'rewind',
          'play',
          'fast-forward',
          'progress',
          'current-time',
          'duration',
          'mute',
          'volume',
          'captions',
          'settings',
          'pip',
          'fullscreen',
        ],
        settings: qualityOptions ? ['captions', 'quality', 'speed'] : ['captions', 'speed'],
        seekTime: 10,
        speed: { selected: 1, options: [0.5, 0.75, 1, 1.25, 1.5, 2] },
        ...(qualityOptions ? { quality: qualityOptions } : {}),
        captions: { active: Boolean(trimmedVtt), update: true, language: 'auto' },
        fullscreen: { enabled: true, fallback: true, iosNative: true },
        keyboard: { focused: false, global: false }, // Handled by unified keyboard/TV remote listener
        clickToPlay: true,
        hideControls: true,
        tooltips: { controls: true, seek: true },
        storage: { enabled: true, key: 'rahaltv_plyr_prefs' },
        iconUrl,
        loadSprite: true,
        i18n: PLYR_ARABIC_I18N,
      });

      plyrInstanceRef.current = player;

      player.on('ready', () => {
        if (cancelled) return;
        setIsLoading(false);
        callbacksRef.current.onReady?.();
      });

      player.on('enterfullscreen', () => {
        tryLockLandscape();
      });

      player.on('exitfullscreen', () => {
        tryUnlockOrientation();
      });

      // Attach video element lifecycle listeners
      const onLoadedMetadata = () => {
        if (cancelled) return;
        setIsLoading(false);
        applyResumeIfNeeded();
        callbacksRef.current.onReady?.();
      };

      const onCanPlay = () => {
        if (cancelled) return;
        setIsLoading(false);
        applyResumeIfNeeded();
        if (autoPlay && videoEl.paused) {
          const playPromise = videoEl.play();
          if (playPromise && typeof playPromise.then === 'function') {
            playPromise
              .then(() => {
                if (!cancelled) setAutoplayNeedsTap(false);
              })
              .catch((err) => {
                if (cancelled) return;
                const name = err instanceof Error ? err.name : '';
                if (name === 'NotAllowedError') {
                  setAutoplayNeedsTap(true);
                  callbacksRef.current.onAutoplayBlocked?.();
                }
              });
          }
        }
      };

      const onPlayingEvt = () => {
        if (cancelled) return;
        setIsLoading(false);
        setAutoplayNeedsTap(false);
        setErrorMessage(null);
        callbacksRef.current.onPlaying?.(videoEl);
      };

      const onPauseEvt = () => {
        if (cancelled) return;
        persistProgress(videoEl.currentTime, videoEl.duration, true);
        callbacksRef.current.onPause?.(videoEl);
      };

      const onTimeUpdateEvt = () => {
        if (cancelled) return;
        persistProgress(videoEl.currentTime, videoEl.duration, false);
        callbacksRef.current.onTimeUpdate?.(videoEl.currentTime, videoEl.duration, videoEl);
      };

      const onSeekedEvt = () => {
        if (cancelled) return;
        persistProgress(videoEl.currentTime, videoEl.duration, true);
      };

      const onEndedEvt = () => {
        if (cancelled) return;
        persistProgress(videoEl.duration || 0, videoEl.duration || 0, true);
        callbacksRef.current.onEnded?.();
      };

      const onWaitingEvt = () => {
        if (!cancelled) setIsLoading(true);
      };

      const onErrorEvt = () => {
        if (cancelled) return;
        // Let hls.js handle fatal errors when active
        if (hlsRef.current) return;
        failWithMessage(getFriendlyMediaError(videoEl.error?.code));
      };

      videoEl.addEventListener('loadedmetadata', onLoadedMetadata);
      videoEl.addEventListener('canplay', onCanPlay);
      videoEl.addEventListener('playing', onPlayingEvt);
      videoEl.addEventListener('pause', onPauseEvt);
      videoEl.addEventListener('timeupdate', onTimeUpdateEvt);
      videoEl.addEventListener('seeked', onSeekedEvt);
      videoEl.addEventListener('ended', onEndedEvt);
      videoEl.addEventListener('waiting', onWaitingEvt);
      videoEl.addEventListener('error', onErrorEvt);

      // Handle case where metadata/frame became ready before Plyr attached (e.g. after HLS MANIFEST_PARSED)
      if (videoEl.readyState >= 1) {
        applyResumeIfNeeded();
      }
      if (videoEl.readyState >= 2 && autoPlay && videoEl.paused) {
        const playPromise = videoEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              if (!cancelled) setAutoplayNeedsTap(false);
            })
            .catch((err) => {
              if (cancelled) return;
              const name = err instanceof Error ? err.name : '';
              if (name === 'NotAllowedError') {
                setAutoplayNeedsTap(true);
                callbacksRef.current.onAutoplayBlocked?.();
              }
            });
        }
      }
    };

    const saveOnExit = () => {
      if (internalVideoRef.current && internalVideoRef.current.currentTime > 3) {
        persistProgress(
          internalVideoRef.current.currentTime,
          internalVideoRef.current.duration,
          true
        );
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        saveOnExit();
      }
    };

    window.addEventListener('beforeunload', saveOnExit);
    document.addEventListener('visibilitychange', onVisibilityChange);

    if (isHls) {
      const canPlayNativeHls =
        videoEl.canPlayType('application/vnd.apple.mpegurl') !== '' ||
        videoEl.canPlayType('application/x-mpegURL') !== '';

      hlsManifestTimer = window.setTimeout(() => {
        failWithMessage('انتهت مهلة تحميل بث الفيديو (HLS). أعد المحاولة أو جرّب سيرفراً آخر.');
      }, HLS_MANIFEST_TIMEOUT_MS);

      void (async () => {
        try {
          const { default: Hls } = await import('hls.js');
          if (cancelled) return;

          // Prefer hls.js whenever MSE is supported (quality levels, subtitles, recovery),
          // and fall back to native HLS src for iPhone / Safari where Hls.isSupported() is false.
          if (!Hls.isSupported()) {
            if (hlsManifestTimer !== null) {
              window.clearTimeout(hlsManifestTimer);
              hlsManifestTimer = null;
            }
            if (canPlayNativeHls) {
              videoEl.src = cleanSrc;
              attachPlyrInstance();
            } else {
              failWithMessage('المتصفح الحالي لا يدعم تشغيل بث HLS (.m3u8).');
            }
            return;
          }

          if (hlsRef.current) {
            try {
              hlsRef.current.destroy();
            } catch {
              // Ignore destroy error before re-creating instance
            }
            hlsRef.current = null;
          }

          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
          });
          hlsRef.current = hls as unknown as HlsInstanceLike;
          hls.loadSource(cleanSrc);
          hls.attachMedia(videoEl);

          hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
            if (cancelled) return;
            if (hlsManifestTimer !== null) {
              window.clearTimeout(hlsManifestTimer);
              hlsManifestTimer = null;
            }

            const uniqueHeights = Array.from(
              new Set(
                (data.levels || [])
                  .map((l) => l.height || 0)
                  .filter((h) => h > 0)
              )
            ).sort((a, b) => b - a);

            const qualityConfig: Plyr.Options['quality'] | undefined =
              uniqueHeights.length > 0
                ? {
                    default: 0,
                    options: [0, ...uniqueHeights],
                    forced: true,
                    onChange: (newQuality: number) => {
                      if (!hlsRef.current) return;
                      if (newQuality === 0) {
                        hlsRef.current.currentLevel = -1;
                      } else {
                        const matchIdx = hlsRef.current.levels.findIndex(
                          (l) => l.height === newQuality
                        );
                        if (matchIdx >= 0) {
                          hlsRef.current.currentLevel = matchIdx;
                        }
                      }
                    },
                  }
                : undefined;

            const subs = (hls.subtitleTracks || []).map((tr, idx) => ({
              index: idx,
              label: tr.name || tr.lang || `ترجمة ${idx + 1}`,
            }));
            setHlsSubtitles(subs);

            attachPlyrInstance(qualityConfig);
          });

          hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, (_evt, data) => {
            if (cancelled) return;
            const subs = (data.subtitleTracks || []).map((tr, idx) => ({
              index: idx,
              label: tr.name || tr.lang || `ترجمة ${idx + 1}`,
            }));
            setHlsSubtitles(subs);
          });

          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (cancelled || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRecoveries < 1) {
              networkRecoveries += 1;
              hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 1) {
              mediaRecoveries += 1;
              hls.recoverMediaError();
            } else {
              if (hlsManifestTimer !== null) {
                window.clearTimeout(hlsManifestTimer);
                hlsManifestTimer = null;
              }
              hls.destroy();
              hlsRef.current = null;
              failWithMessage('تعذر تشغيل بث HLS (.m3u8). قد يكون الرابط منتهياً أو غير متاح.');
            }
          });
        } catch {
          if (cancelled) return;
          if (hlsManifestTimer !== null) {
            window.clearTimeout(hlsManifestTimer);
            hlsManifestTimer = null;
          }
          if (canPlayNativeHls) {
            videoEl.src = cleanSrc;
            attachPlyrInstance();
          } else {
            failWithMessage('تعذر تهيئة محرك بث HLS في المتصفح.');
          }
        }
      })();
    } else {
      videoEl.src = cleanSrc;
      attachPlyrInstance();
    }

    return () => {
      cancelled = true;
      plyrDestroyed = true;
      saveOnExit();
      if (hlsManifestTimer !== null) window.clearTimeout(hlsManifestTimer);
      window.removeEventListener('beforeunload', saveOnExit);
      document.removeEventListener('visibilitychange', onVisibilityChange);

      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // Ignore
        }
        hlsRef.current = null;
      }
      if (plyrInstanceRef.current) {
        try {
          plyrInstanceRef.current.destroy();
        } catch {
          // Ignore
        }
        plyrInstanceRef.current = null;
      }
      internalVideoRef.current = null;
      if (videoRef) videoRef.current = null;
      if (host) host.innerHTML = '';
    };
  }, [
    cleanSrc,
    isDirectVideo,
    isHls,
    poster,
    autoPlay,
    customVttUrl,
    retryTick,
    persistProgress,
    videoRef,
  ]);

  // Unified Keyboard & Smart TV Remote Controls (direct MP4 / HLS mode)
  useEffect(() => {
    if (!isDirectVideo) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      const vid = internalVideoRef.current;
      const player = plyrInstanceRef.current;
      if (!vid || !player) return;

      const key = e.key;
      if (key === ' ' || key === 'k' || key === 'K') {
        e.preventDefault();
        if (vid.paused) void vid.play().catch(() => {});
        else vid.pause();
        return;
      }
      if (key === 'ArrowRight') {
        e.preventDefault();
        handleSeekBy(10);
        return;
      }
      if (key === 'ArrowLeft') {
        e.preventDefault();
        handleSeekBy(-10);
        return;
      }
      if (key === 'ArrowUp') {
        e.preventDefault();
        const nextVol = Math.min(1, Math.round((vid.volume + 0.1) * 100) / 100);
        vid.muted = false;
        vid.volume = nextVol;
        showHud({ kind: 'volume', text: `${Math.round(nextVol * 100)}%`, muted: false });
        return;
      }
      if (key === 'ArrowDown') {
        e.preventDefault();
        const nextVol = Math.max(0, Math.round((vid.volume - 0.1) * 100) / 100);
        vid.volume = nextVol;
        showHud({ kind: 'volume', text: `${Math.round(nextVol * 100)}%`, muted: nextVol === 0 });
        return;
      }
      if (key === 'm' || key === 'M') {
        e.preventDefault();
        vid.muted = !vid.muted;
        showHud({
          kind: 'volume',
          text: vid.muted ? 'تم كتم الصوت' : `${Math.round(vid.volume * 100)}%`,
          muted: vid.muted,
        });
        return;
      }
      if (key === 'f' || key === 'F') {
        e.preventDefault();
        handleToggleFullscreen();
        return;
      }
      if (key === 'c' || key === 'C') {
        e.preventDefault();
        player.toggleCaptions();
        showHud({
          kind: 'captions',
          text: player.currentTrack >= 0 ? 'الترجمة مفعلة' : 'الترجمة متوقفة',
        });
        return;
      }
      if (key === 'p' || key === 'P') {
        e.preventDefault();
        player.pip = !player.pip;
        return;
      }
      if (/^[0-9]$/.test(key) && Number.isFinite(vid.duration) && vid.duration > 0) {
        e.preventDefault();
        const pct = Number(key) / 10;
        vid.currentTime = vid.duration * pct;
        showHud({
          kind: pct >= 0.5 ? 'seek-forward' : 'seek-backward',
          text: `${Math.round(pct * 100)}%`,
        });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDirectVideo, handleSeekBy, handleToggleFullscreen, showHud]);

  const handleTouchHotzoneClick = (side: 'left' | 'right') => {
    const now = Date.now();
    if (doubleTapRef.current.side === side && now - doubleTapRef.current.lastTime < 340) {
      handleSeekBy(side === 'left' ? -10 : 10);
      doubleTapRef.current = { lastTime: 0, side: null };
    } else {
      doubleTapRef.current = { lastTime: now, side };
    }
  };

  const accentStyle = accentColor
    ? ({ '--rtv-plyr-accent': accentColor } as CSSProperties)
    : undefined;

  // --- Mode 1: YouTube Embed ---
  if (youtubeId) {
    return (
      <div
        data-rtv-player-stage="true"
        data-rtv-player-controls="true"
        className={`relative h-full w-full bg-black overflow-hidden ${className}`}
        style={accentStyle}
      >
        {errorMessage ? (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 p-5 text-center bg-[#090d14]">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--pt-accent-35,rgba(217,35,33,0.35))] bg-[var(--pt-accent-12,rgba(217,35,33,0.12))] text-[var(--pt-accent,#D92321)]">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <p className="font-display text-sm sm:text-base font-extrabold text-white">
              تعذر تحميل فيديو يوتيوب
            </p>
            <p className="max-w-md text-xs text-[#b7c9ef]">{errorMessage}</p>
            <button
              type="button"
              onClick={handleTriggerRetry}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 min-h-[40px] text-xs font-extrabold text-white cursor-pointer"
              style={{ backgroundColor: accentColor || 'var(--pt-accent, #D92321)' }}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : (
          <iframe
            key={`${youtubeId}-${retryTick}`}
            src={buildYouTubeEmbedUrl(youtubeId, autoPlay)}
            title={title}
            sandbox={iframeSandbox}
            referrerPolicy={iframeReferrerPolicy}
            allowFullScreen
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope"
            onLoad={() => callbacksRef.current.onReady?.()}
            onError={() => {
              const msg = 'تعذر تحميل فيديو يوتيوب حالياً. أعد المحاولة لاحقاً.';
              setErrorMessage(msg);
              callbacksRef.current.onError?.(msg);
            }}
            className="h-full w-full border-0 bg-black"
          />
        )}
      </div>
    );
  }

  // --- Mode 2: Generic External Iframe ---
  if (!isDirectVideo) {
    return (
      <div
        data-rtv-player-stage="true"
        className={`relative h-full w-full bg-black overflow-hidden ${className}`}
        style={accentStyle}
      >
        {!cleanSrc || errorMessage ? (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 p-5 text-center bg-[#090d14]">
            <div className="inline-flex h-12 w-12 items-center justify-center rounded-2xl border border-[var(--pt-accent-35,rgba(217,35,33,0.35))] bg-[var(--pt-accent-12,rgba(217,35,33,0.12))] text-[var(--pt-accent,#D92321)]">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <p className="font-display text-sm sm:text-base font-extrabold text-white">
              تعذر تشغيل هذا الرابط
            </p>
            <p className="max-w-md text-xs text-[#b7c9ef]">
              {errorMessage || 'الرابط غير صالح أو لا يستجيب حالياً.'}
            </p>
            <button
              type="button"
              onClick={handleTriggerRetry}
              className="inline-flex items-center gap-1.5 rounded-xl px-4 min-h-[40px] text-xs font-extrabold text-white cursor-pointer"
              style={{ backgroundColor: accentColor || 'var(--pt-accent, #D92321)' }}
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        ) : (
          <iframe
            key={`${cleanSrc}-${retryTick}`}
            src={cleanSrc}
            title={title}
            sandbox={iframeSandbox}
            referrerPolicy={iframeReferrerPolicy}
            allowFullScreen
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture; accelerometer; gyroscope"
            onLoad={() => callbacksRef.current.onReady?.()}
            onError={() => {
              const msg = 'تعذر تحميل المشغل المدمج.';
              setErrorMessage(msg);
              callbacksRef.current.onError?.(msg);
            }}
            className="h-full w-full border-0 bg-black"
          />
        )}
      </div>
    );
  }

  // --- Mode 3: Custom Dark Cinema Plyr Player (MP4 / WebM / OGG / HLS .m3u8) ---
  return (
    <div
      ref={shellRef}
      dir="ltr"
      data-rtv-player-stage="true"
      data-rtv-player-controls="true"
      className={`rtv-plyr-shell relative h-full w-full bg-black overflow-hidden select-none ${className}`}
      style={accentStyle}
    >
      {/* Imperative Plyr Mount Target */}
      <div ref={plyrHostRef} className="w-full h-full" />

      {/* Cover Poster + Loading Indicator while HLS manifest/stream initializes */}
      {isLoading && !errorMessage && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/45">
          {poster && (
            <img
              src={poster}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 h-full w-full object-cover opacity-35"
            />
          )}
          <div className="relative z-10 flex flex-col items-center gap-2">
            <span
              className="h-11 w-11 rounded-full border-[3px] border-white/20 animate-spin"
              style={{ borderTopColor: accentColor || 'var(--pt-accent, #D92321)' }}
            />
          </div>
        </div>
      )}

      {/* Autoplay Blocked Tap-to-Play Overlay */}
      {autoplayNeedsTap && !errorMessage && (
        <button
          type="button"
          onClick={() => {
            const vid = internalVideoRef.current;
            if (!vid) return;
            setAutoplayNeedsTap(false);
            void vid.play().catch(() => setAutoplayNeedsTap(true));
          }}
          aria-label="تشغيل الفيديو"
          className="absolute inset-0 z-20 m-auto flex h-16 w-16 items-center justify-center rounded-full shadow-2xl hover:scale-105 transition-transform cursor-pointer"
          style={{
            backgroundColor: accentColor || 'var(--pt-accent, #D92321)',
            color: 'var(--pt-accent-contrast, #ffffff)',
          }}
        >
          <Play className="w-7 h-7 fill-current translate-x-0.5" />
        </button>
      )}

      {/* Mobile Double-Tap Seek Hotzones (-10s Left / +10s Right) */}
      {!errorMessage && (
        <>
          <div
            aria-hidden="true"
            onClick={() => handleTouchHotzoneClick('left')}
            className="lg:hidden absolute inset-y-14 left-0 w-1/4 z-[15]"
          />
          <div
            aria-hidden="true"
            onClick={() => handleTouchHotzoneClick('right')}
            className="lg:hidden absolute inset-y-14 right-0 w-1/4 z-[15]"
          />
        </>
      )}

      {/* Visual Feedback Badge (Seek / Volume / Captions) */}
      {hudBadge && (
        <div
          dir="rtl"
          className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
        >
          <div className="flex items-center gap-2 rounded-2xl bg-black/80 border border-white/15 px-4 py-2.5 text-sm font-black text-white shadow-2xl backdrop-blur-md">
            {hudBadge.kind === 'seek-forward' && (
              <FastForward className="w-4 h-4 text-[var(--pt-accent,#D92321)]" />
            )}
            {hudBadge.kind === 'seek-backward' && (
              <Rewind className="w-4 h-4 text-[var(--pt-accent,#D92321)]" />
            )}
            {hudBadge.kind === 'volume' &&
              (hudBadge.muted ? (
                <VolumeX className="w-4 h-4 text-[#ff8a88]" />
              ) : (
                <Volume2 className="w-4 h-4 text-[var(--pt-accent,#D92321)]" />
              ))}
            {hudBadge.kind === 'captions' && (
              <Captions className="w-4 h-4 text-[var(--pt-accent,#D92321)]" />
            )}
            <span className="font-latin tabular-nums">{hudBadge.text}</span>
          </div>
        </div>
      )}

      {/* Resume Playback Toast */}
      {resumeBannerSec !== null && !errorMessage && (
        <div
          dir="rtl"
          className="absolute top-3 left-3 right-3 sm:right-auto z-30 flex items-center gap-2.5 rounded-xl bg-black/85 border border-white/15 px-3 py-2 text-xs text-white shadow-xl backdrop-blur-md"
        >
          <span className="font-bold">
            تم الاستكمال من{' '}
            <span className="font-latin text-[#f9c400] tabular-nums">
              {formatPlaybackSeconds(resumeBannerSec)}
            </span>
          </span>
          <button
            type="button"
            onClick={handleRestartFromBeginning}
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2 py-1 text-[11px] font-extrabold text-white transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            <span>من البداية</span>
          </button>
          <button
            type="button"
            onClick={() => setResumeBannerSec(null)}
            aria-label="إغلاق التنبيه"
            className="text-white/60 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Compact Optional Top-Right Subtitles Loader (HLS tracks or external .vtt) */}
      {(allowCustomSubtitle || hlsSubtitles.length > 0) && !errorMessage && (
        <div dir="rtl" className="absolute top-2.5 right-2.5 z-20 flex items-center gap-1.5">
          {hlsSubtitles.length > 0 && (
            <div className="flex items-center gap-1 rounded-lg bg-black/75 border border-white/15 px-2 py-1 text-[10px] font-bold text-white backdrop-blur-sm">
              <Captions className="w-3 h-3 text-[var(--pt-accent,#D92321)]" />
              <select
                value={selectedHlsSub}
                onChange={(e) => {
                  const idx = Number(e.target.value);
                  setSelectedHlsSub(idx);
                  if (hlsRef.current) {
                    hlsRef.current.subtitleTrack = idx;
                  }
                }}
                aria-label="ترجمة HLS"
                className="bg-transparent text-white font-bold focus:outline-none cursor-pointer"
              >
                <option value={-1} className="bg-[#0c1821] text-white">
                  بدون ترجمة
                </option>
                {hlsSubtitles.map((s) => (
                  <option key={s.index} value={s.index} className="bg-[#0c1821] text-white">
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {allowCustomSubtitle && (
            <button
              type="button"
              onClick={() => setShowSubPanel((v) => !v)}
              title="إضافة ملف ترجمة WebVTT"
              aria-label="إضافة ملف ترجمة WebVTT"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-lg border text-white backdrop-blur-sm transition-colors cursor-pointer ${
                showSubPanel || customVttUrl
                  ? 'border-transparent'
                  : 'bg-black/75 border-white/15 hover:bg-white/20'
              }`}
              style={
                showSubPanel || customVttUrl
                  ? {
                      backgroundColor: accentColor || 'var(--pt-accent, #D92321)',
                      color: 'var(--pt-accent-contrast, #ffffff)',
                    }
                  : undefined
              }
            >
              <Captions className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {showSubPanel && allowCustomSubtitle && !errorMessage && (
        <div
          dir="rtl"
          className="absolute top-12 right-2.5 z-30 w-72 max-w-[calc(100%-20px)] rounded-xl bg-[#0c141d]/95 border border-white/15 p-2.5 shadow-2xl space-y-1.5 backdrop-blur-md"
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-white">
            <span>رابط ترجمة WebVTT (.vtt)</span>
            <button
              type="button"
              onClick={() => setShowSubPanel(false)}
              className="text-white/60 hover:text-white cursor-pointer"
              aria-label="إغلاق نافذة الترجمة"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <input
            type="url"
            dir="ltr"
            value={customVttUrl}
            onChange={(e) => setCustomVttUrl(e.target.value)}
            placeholder="https://example.com/subtitles.vtt"
            className="w-full rounded-lg bg-[#060b10] border border-white/15 px-2.5 py-1.5 font-latin text-[11px] text-white focus:border-[var(--pt-accent,#D92321)] focus:outline-none"
          />
        </div>
      )}

      {/* Clear Arabic Error Overlay with Retry */}
      {errorMessage && (
        <div
          dir="rtl"
          className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-2.5 sm:gap-3 p-4 sm:p-6 text-center bg-[#090d14]/95 backdrop-blur-sm"
        >
          {poster && (
            <img
              src={poster}
              alt=""
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-15"
            />
          )}
          <div className="relative z-10 flex flex-col items-center gap-2.5 max-w-md">
            <div
              className="inline-flex h-12 w-12 sm:h-14 sm:w-14 items-center justify-center rounded-2xl border shrink-0"
              style={{
                backgroundColor: 'var(--pt-accent-12, rgba(217,35,33,0.14))',
                borderColor: 'var(--pt-accent-35, rgba(217,35,33,0.4))',
                color: accentColor || 'var(--pt-accent, #D92321)',
              }}
            >
              <AlertTriangle className="w-6 h-6 sm:w-7 sm:h-7" />
            </div>
            <h4 className="font-display text-sm sm:text-base font-extrabold text-white">
              تعذر تشغيل الفيديو
            </h4>
            <p className="text-xs text-[#b7c9ef] leading-relaxed">{errorMessage}</p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleTriggerRetry}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 min-h-[40px] py-2 text-xs font-extrabold transition-opacity hover:opacity-90 cursor-pointer"
                style={{
                  backgroundColor: accentColor || 'var(--pt-accent, #D92321)',
                  color: 'var(--pt-accent-contrast, #ffffff)',
                }}
              >
                <RotateCw className="w-3.5 h-3.5" />
                <span>إعادة المحاولة</span>
              </button>

              {onTryNextServer && (
                <button
                  type="button"
                  onClick={onTryNextServer}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-white/[0.08] border border-white/15 px-3.5 min-h-[40px] py-2 text-xs font-bold text-white hover:bg-white/15 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>تجربة سيرفر آخر</span>
                </button>
              )}

              {onReportBroken && (
                <button
                  type="button"
                  onClick={onReportBroken}
                  disabled={reportSubmitting}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 min-h-[40px] py-2 text-xs font-extrabold transition-colors cursor-pointer ${
                    isReportSubmitted
                      ? 'bg-[#4CAF50]/20 border-[#4CAF50]/50 text-[#4CAF50]'
                      : 'bg-[#D92321]/15 border-[#D92321]/45 text-[#ff9d9b] hover:bg-[#D92321] hover:text-white'
                  }`}
                >
                  {isReportSubmitted ? (
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  ) : (
                    <Flag className="w-3.5 h-3.5 shrink-0" />
                  )}
                  <span>{isReportSubmitted ? 'تم الإبلاغ' : 'إبلاغ عن السيرفر'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
