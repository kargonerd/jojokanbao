const MEDIA_SESSION_ACTIONS: readonly MediaSessionAction[] = [
  "play",
  "pause",
  "stop",
  "previoustrack",
  "nexttrack",
  "seekbackward",
  "seekforward",
  "seekto",
];

function getBrowserMediaSession(): MediaSession | null {
  if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !navigator.mediaSession) {
    return null;
  }
  return navigator.mediaSession;
}

function resolveArtworkUrl(url: string): string | null {
  try {
    const base = typeof window !== "undefined" ? window.location.href : "https://reader.jojokanbao.cn/";
    return new URL(url, base).href;
  } catch {
    return null;
  }
}

export function buildSpeechMediaArtwork(coverUrl?: string): MediaImage[] {
  if (coverUrl) {
    const resolved = resolveArtworkUrl(coverUrl);
    if (resolved) return [{ src: resolved }];
  }
  const brandBase = import.meta.env.BASE_URL || "/";
  const icon192 = resolveArtworkUrl(`${brandBase}brand/app-icon-192.png`);
  const icon512 = resolveArtworkUrl(`${brandBase}brand/app-icon-512.png`);
  return [
    ...(icon192 ? [{ src: icon192, sizes: "192x192", type: "image/png" }] : []),
    ...(icon512 ? [{ src: icon512, sizes: "512x512", type: "image/png" }] : []),
  ];
}

export function safeSetMediaActionHandler(
  session: MediaSession,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null,
): void {
  try {
    session.setActionHandler(action, handler);
  } catch {
    // Older WebKit / Chromium builds throw on unsupported action types.
  }
}

export function clearSpeechMediaSession(): void {
  const session = getBrowserMediaSession();
  if (!session) return;
  try {
    session.playbackState = "none";
    session.metadata = null;
  } catch {
    // Ignore read-only or partial implementations.
  }
  for (const action of MEDIA_SESSION_ACTIONS) {
    safeSetMediaActionHandler(session, action, null);
  }
}

export function syncSpeechMediaMetadata({
  title,
  artist,
  album,
  coverUrl,
  playbackState,
}: {
  title: string;
  artist: string;
  album: string;
  coverUrl?: string;
  playbackState: MediaSessionPlaybackState;
}): void {
  const session = getBrowserMediaSession();
  if (!session) return;
  try {
    session.playbackState = playbackState;
    if (typeof MediaMetadata !== "undefined") {
      session.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork: buildSpeechMediaArtwork(coverUrl),
      });
    }
  } catch {
    // Metadata enhancements must never interrupt audio playback.
  }
}

export function syncSpeechMediaPosition({
  duration,
  position,
  playbackRate,
}: {
  duration: number;
  position: number;
  playbackRate: number;
}): void {
  const session = getBrowserMediaSession();
  if (!session || typeof session.setPositionState !== "function") return;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const safeDuration = Math.max(0.1, duration);
  const safePosition = Math.max(0, Math.min(safeDuration, Number.isFinite(position) ? position : 0));
  const safeRate = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
  try {
    session.setPositionState({
      duration: safeDuration,
      playbackRate: safeRate,
      position: safePosition,
    });
  } catch {
    // Ignore transient duration/position races while switching segments.
  }
}

export function bindSpeechMediaActions({
  canPrevious,
  canNext,
  onPlay,
  onPause,
  onStop,
  onPrevious,
  onNext,
  onSeekOffset,
  onSeekTo,
}: {
  canPrevious: boolean;
  canNext: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeekOffset: (deltaSeconds: number) => void;
  onSeekTo: (seconds: number) => void;
}): void {
  const session = getBrowserMediaSession();
  if (!session) return;
  safeSetMediaActionHandler(session, "play", () => onPlay());
  safeSetMediaActionHandler(session, "pause", () => onPause());
  safeSetMediaActionHandler(session, "stop", () => onStop());
  safeSetMediaActionHandler(session, "previoustrack", canPrevious ? () => onPrevious() : null);
  safeSetMediaActionHandler(session, "nexttrack", canNext ? () => onNext() : null);
  safeSetMediaActionHandler(session, "seekbackward", (details) => onSeekOffset(-(details.seekOffset ?? 15)));
  safeSetMediaActionHandler(session, "seekforward", (details) => onSeekOffset(details.seekOffset ?? 15));
  safeSetMediaActionHandler(session, "seekto", (details) => {
    if (typeof details.seekTime === "number" && Number.isFinite(details.seekTime)) {
      onSeekTo(details.seekTime);
    }
  });
}
