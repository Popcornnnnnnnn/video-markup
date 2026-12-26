import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ExpandIcon,
  Maximize2Icon,
  Minimize2Icon,
  PauseIcon,
  PlayIcon,
  Trash2Icon,
  Undo2Icon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { MediaVideoPlayer } from "../../components/media/MediaVideoPlayer";
import type { MediaActionSource } from "../../components/media/MediaActions";
import { cn } from "../../lib/utils";
import {
  captureMediaFrame,
  captureMediaFrameAsync,
  type CapturedMediaFrame,
} from "./frameCapture";
import {
  addVideoMarkupStroke,
  buildVideoMarkupKey,
  drawMarkupStrokes,
  findMarkNearTime,
  nudgeVideoMarkupFrame,
  removeVideoMarkupMark,
  setVideoMarkupNote,
  undoVideoMarkupStroke,
  useVideoMarks,
  type FreehandStroke,
  type MarkupPoint,
  type VideoMarkupMark,
} from "./videoMarkupStore";

const DRAG_THRESHOLD_PX = 6;
const FRAME_STEP_SEC = 1 / 30;
const SHIFT_FRAME_STEP_SEC = 0.25;
const NUDGE_DEBOUNCE_MS = 120;
const FREEHAND_MIN_DIST = 0.0025;
const SPEED_STEPS = [1, 1.25, 1.5, 2] as const;
const ENABLED_STORAGE_KEY = "t3-video-markup-enabled";
const HINT_STORAGE_KEY = "t3-video-markup-hint-seen-v1";

interface ContentRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

function formatCompactTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function isVideoMarkupEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function getVideoContentRect(video: HTMLVideoElement): ContentRect {
  const boxW = video.clientWidth;
  const boxH = video.clientHeight;
  if (boxW <= 0 || boxH <= 0) return { left: 0, top: 0, width: 0, height: 0 };
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (vw <= 0 || vh <= 0) return { left: 0, top: 0, width: boxW, height: boxH };
  const videoRatio = vw / vh;
  const boxRatio = boxW / boxH;
  if (videoRatio > boxRatio) {
    const drawW = boxW;
    const drawH = boxW / videoRatio;
    return { left: 0, top: (boxH - drawH) / 2, width: drawW, height: drawH };
  }
  const drawH = boxH;
  const drawW = boxH * videoRatio;
  return { left: (boxW - drawW) / 2, top: 0, width: drawW, height: drawH };
}

async function waitForSeekSettled(video: HTMLVideoElement, timeoutMs = 180): Promise<void> {
  if (!video.seeking) return;
  await new Promise<void>((resolve) => {
    const timer = window.setTimeout(() => {
      video.removeEventListener("seeked", onSeeked);
      resolve();
    }, timeoutMs);
    const onSeeked = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", onSeeked);
      resolve();
    };
    video.addEventListener("seeked", onSeeked, { once: true });
  });
}

function hasSeenHint(): boolean {
  try {
    return localStorage.getItem(HINT_STORAGE_KEY) === "1";
  } catch {
    return true;
  }
}

function markHintSeen(): void {
  try {
    localStorage.setItem(HINT_STORAGE_KEY, "1");
  } catch {
    /* Storage unavailable */
  }
}

export interface VideoMarkupPlayerProps {
  readonly mode: "inline" | "expanded";
  readonly threadKey?: string | undefined;
  readonly draftFileId?: string | undefined;
  readonly src: string | null;
  readonly label: string;
  readonly sourceFailed?: boolean | undefined;
  readonly unavailableDetail?: string | undefined;
  readonly originalUrl?: string | undefined;
  readonly preload?: "visible" | "metadata" | undefined;
  readonly autoPlay?: boolean | undefined;
  readonly initialTime?: number | null | undefined;
  readonly className?: string | undefined;
  readonly videoClassName?: string | undefined;
  readonly stateClassName?: string | undefined;
  readonly style?: CSSProperties | undefined;
  readonly copyMarkdown?: string | undefined;
  readonly onRetry?: (() => Promise<unknown>) | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly onExpand?: ((video: HTMLVideoElement | null) => void) | undefined;
  readonly onAttachFallback?: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
  readonly readMediaFile?: (() => Promise<File>) | undefined;
}

export function VideoMarkupPlayer(props: VideoMarkupPlayerProps) {
  const enabled = isVideoMarkupEnabled();
  const mediaName = props.label.trim() || props.actionsSource?.name || "video";
  const videoKey = buildVideoMarkupKey({
    draftFileId: props.draftFileId,
    threadKey: props.threadKey,
    actionsSource: props.actionsSource,
    originalUrl: props.originalUrl,
    src: props.src,
    name: mediaName,
  });
  const marks = useVideoMarks(props.threadKey, videoKey);

  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const scrubRef = useRef<HTMLDivElement>(null);

  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [contentRect, setContentRect] = useState<ContentRect>({ left: 0, top: 0, width: 0, height: 0 });
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isDrawing, setIsDrawing] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showHint, setShowHint] = useState(() => !hasSeenHint());
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const liveStrokeRef = useRef<FreehandStroke | null>(null);
  const gestureRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startPt: MarkupPoint;
    pressTime: number;
    wasPlaying: boolean;
    freehand: boolean;
    drawing: boolean;
  } | null>(null);
  const scrubbingPointerIdRef = useRef<number | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);
  const nudgingMarkIdRef = useRef<string | null>(null);

  const isExpanded = props.mode === "expanded" || isFullscreen;

  const flashNotice = useCallback((text: string) => {
    setStatusNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 1800);
  }, []);

  const clearPendingNudge = useCallback(() => {
    if (nudgeTimerRef.current !== null) {
      window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = null;
    }
    nudgingMarkIdRef.current = null;
  }, []);

  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const syncVideoRef = () => {
      const found = root.querySelector<HTMLVideoElement>("video");
      setVideoEl((prev) => (prev === found ? prev : found));
    };
    syncVideoRef();
    const observer = new MutationObserver(syncVideoRef);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.src]);

  // Hide native `<video controls>` in expanded/fullscreen so bottom subtitles have zero blind zone.
  useEffect(() => {
    if (!videoEl || !enabled) return;
    videoEl.controls = !isExpanded;
    return () => {
      videoEl.controls = true;
    };
  }, [enabled, isExpanded, videoEl]);

  useEffect(() => {
    if (!videoEl) return;
    const updateMetrics = () => {
      setContentRect(getVideoContentRect(videoEl));
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) setDuration(videoEl.duration);
      setIsMuted(videoEl.muted);
      setPlaybackRate(videoEl.playbackRate || 1);
    };
    const onTime = () => setCurrentTime(videoEl.currentTime);
    const onPlay = () => {
      clearPendingNudge();
      setIsPlaying(true);
    };
    const onPause = () => {
      setIsPlaying(false);
      setCurrentTime(videoEl.currentTime);
    };
    const onVolume = () => setIsMuted(videoEl.muted);
    const onRate = () => setPlaybackRate(videoEl.playbackRate || 1);

    updateMetrics();
    setCurrentTime(videoEl.currentTime);
    setIsPlaying(!videoEl.paused && !videoEl.ended);

    videoEl.addEventListener("loadedmetadata", updateMetrics);
    videoEl.addEventListener("loadeddata", updateMetrics);
    videoEl.addEventListener("resize", updateMetrics);
    videoEl.addEventListener("timeupdate", onTime);
    videoEl.addEventListener("seeked", onTime);
    videoEl.addEventListener("play", onPlay);
    videoEl.addEventListener("pause", onPause);
    videoEl.addEventListener("ended", onPause);
    videoEl.addEventListener("volumechange", onVolume);
    videoEl.addEventListener("ratechange", onRate);

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateMetrics) : null;
    ro?.observe(videoEl);
    return () => {
      videoEl.removeEventListener("loadedmetadata", updateMetrics);
      videoEl.removeEventListener("loadeddata", updateMetrics);
      videoEl.removeEventListener("resize", updateMetrics);
      videoEl.removeEventListener("timeupdate", onTime);
      videoEl.removeEventListener("seeked", onTime);
      videoEl.removeEventListener("play", onPlay);
      videoEl.removeEventListener("pause", onPause);
      videoEl.removeEventListener("ended", onPause);
      videoEl.removeEventListener("volumechange", onVolume);
      videoEl.removeEventListener("ratechange", onRate);
      ro?.disconnect();
    };
  }, [clearPendingNudge, videoEl]);

  const nudgingMark =
    !isPlaying && nudgingMarkIdRef.current
      ? marks.find((m) => m.id === nudgingMarkIdRef.current) ?? null
      : null;

  const activeMark: VideoMarkupMark | null = !isPlaying
    ? (nudgingMark ?? findMarkNearTime(marks, currentTime, 0.25))
    : null;

  const paintCanvas = useCallback(
    (extraStroke: FreehandStroke | null) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const w = Math.max(1, Math.round(contentRect.width));
      const h = Math.max(1, Math.round(contentRect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const strokes: FreehandStroke[] = [];
      if (activeMark) strokes.push(...activeMark.strokes);
      if (extraStroke) strokes.push(extraStroke);
      if (strokes.length > 0) drawMarkupStrokes(ctx, strokes, w, h);
    },
    [activeMark, contentRect.height, contentRect.width],
  );

  useEffect(() => {
    paintCanvas(liveStrokeRef.current);
  }, [paintCanvas, marks, currentTime, isPlaying, isDrawing]);

  const toNormalized = useCallback(
    (clientX: number, clientY: number, video: HTMLVideoElement): MarkupPoint => {
      const box = video.getBoundingClientRect();
      const rect = getVideoContentRect(video);
      const cw = rect.width || box.width || 1;
      const ch = rect.height || box.height || 1;
      return {
        x: Math.max(0, Math.min(1, (clientX - (box.left + rect.left)) / cw)),
        y: Math.max(0, Math.min(1, (clientY - (box.top + rect.top)) / ch)),
      };
    },
    [],
  );

  const captureCurrentBaseFrame = useCallback(async (): Promise<CapturedMediaFrame | null> => {
    const playerContainer = rootRef.current?.querySelector<HTMLElement>("[data-media-video-player]");
    if (!playerContainer) return null;
    const sync = captureMediaFrame(playerContainer);
    if (sync) return sync;
    return captureMediaFrameAsync(playerContainer, { readFile: props.readMediaFile });
  }, [props.readMediaFile]);

  const handleUndo = useCallback(() => {
    if (liveStrokeRef.current) {
      liveStrokeRef.current = null;
      gestureRef.current = null;
      setIsDrawing(false);
      paintCanvas(null);
      return true;
    }
    const result = undoVideoMarkupStroke({
      threadKey: props.threadKey,
      videoKey,
      preferredMarkId: activeMark?.id,
    });
    if (!result) return false;
    if (result.removedMark) clearPendingNudge();
    if (isPlaying) flashNotice(`Undid mark at ${result.undoneTimecode}`);
    return true;
  }, [activeMark?.id, clearPendingNudge, flashNotice, isPlaying, paintCanvas, props.threadKey, videoKey]);

  const handleNudgeFrame = useCallback(
    (deltaSec: number) => {
      if (!videoEl || !activeMark || isPlaying) return;
      const targetMarkId = nudgingMarkIdRef.current ?? activeMark.id;
      const maxTime = Number.isFinite(videoEl.duration) && videoEl.duration > 0 ? videoEl.duration : Infinity;
      const nextTime = Math.max(0, Math.min(maxTime, videoEl.currentTime + deltaSec));
      videoEl.currentTime = nextTime;
      setCurrentTime(nextTime);
      nudgingMarkIdRef.current = targetMarkId;

      if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
      nudgeTimerRef.current = window.setTimeout(() => {
        nudgeTimerRef.current = null;
        void (async () => {
          await waitForSeekSettled(videoEl);
          const settledTime = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : nextTime;
          setCurrentTime(settledTime);
          const frame = await captureCurrentBaseFrame();
          nudgingMarkIdRef.current = null;
          if (!frame) return;
          nudgeVideoMarkupFrame({
            threadKey: props.threadKey,
            videoKey,
            markId: targetMarkId,
            time: settledTime,
            baseFrame: frame,
          });
        })();
      }, NUDGE_DEBOUNCE_MS);
    },
    [activeMark, captureCurrentBaseFrame, isPlaying, props.threadKey, videoEl, videoKey],
  );

  const toggleFullscreen = useCallback(() => {
    const root = rootRef.current;
    if (!root) return;
    if (document.fullscreenElement === root) {
      void document.exitFullscreen?.().catch(() => {});
      return;
    }
    if (typeof root.requestFullscreen === "function") {
      void root.requestFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFs = () => {
      const active = rootRef.current !== null && document.fullscreenElement === rootRef.current;
      setIsFullscreen(active);
      if (videoEl) requestAnimationFrame(() => setContentRect(getVideoContentRect(videoEl)));
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [videoEl]);

  useEffect(() => {
    if (!enabled) return;
    const isActiveScope = () => isExpanded || isHovered || isDrawing;
    const isThumb = (e: MouseEvent | PointerEvent) => e.button === 3 || e.button === 4;

    const swallowThumb = (e: MouseEvent | PointerEvent) => {
      if (!isThumb(e) || !isActiveScope()) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const onThumbUp = (e: MouseEvent) => {
      if (!isThumb(e) || !isActiveScope()) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.button === 3) handleUndo();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.defaultPrevented) return;
      const target = e.target;
      const owner = target instanceof Element ? target.closest("[data-markup-player]") : null;
      if (owner ? owner !== rootRef.current : !isActiveScope()) return;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      if (isEditable) return;

      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === "z") {
        if (handleUndo()) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
        return;
      }
      if (isExpanded && e.key === " " && videoEl && target !== videoEl) {
        e.preventDefault();
        e.stopPropagation();
        if (videoEl.paused) void videoEl.play().catch(() => {});
        else videoEl.pause();
        return;
      }
      if (!isPlaying && activeMark && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? SHIFT_FRAME_STEP_SEC : FRAME_STEP_SEC;
        handleNudgeFrame(e.key === "ArrowLeft" ? -step : step);
        return;
      }
      if (!isPlaying && activeMark && e.key === "Enter" && noteInputRef.current) {
        e.preventDefault();
        e.stopPropagation();
        noteInputRef.current.focus({ preventScroll: true });
      }
    };

    window.addEventListener("mousedown", swallowThumb, true);
    window.addEventListener("mouseup", onThumbUp, true);
    window.addEventListener("auxclick", swallowThumb, true);
    window.addEventListener("pointerdown", swallowThumb, true);
    window.addEventListener("pointerup", swallowThumb, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", swallowThumb, true);
      window.removeEventListener("mouseup", onThumbUp, true);
      window.removeEventListener("auxclick", swallowThumb, true);
      window.removeEventListener("pointerdown", swallowThumb, true);
      window.removeEventListener("pointerup", swallowThumb, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [activeMark, enabled, handleNudgeFrame, handleUndo, isDrawing, isExpanded, isHovered, isPlaying, toggleFullscreen, videoEl]);

  const onGesturePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0 || !videoEl) return;
    event.preventDefault();
    gestureRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPt: toNormalized(event.clientX, event.clientY, videoEl),
      pressTime: Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : 0,
      wasPlaying: !videoEl.paused && !videoEl.ended,
      freehand: event.shiftKey,
      drawing: false,
    };
  };

  const onGesturePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== event.pointerId || !videoEl) return;
    const pt = toNormalized(event.clientX, event.clientY, videoEl);
    if (!g.drawing) {
      if (Math.hypot(event.clientX - g.startClientX, event.clientY - g.startClientY) < DRAG_THRESHOLD_PX) return;
      g.drawing = true;
      event.currentTarget.focus({ preventScroll: true });
      setIsDrawing(true);
      if (showHint) {
        setShowHint(false);
        markHintSeen();
      }
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic pointer */
      }
      videoEl.pause();
      if (g.wasPlaying && Math.abs(videoEl.currentTime - g.pressTime) > 0.03) {
        try {
          videoEl.currentTime = g.pressTime;
        } catch {
          /* Ignore */
        }
      }
      setCurrentTime(g.pressTime);
      const kind = g.freehand || event.shiftKey ? "freehand" : "box";
      liveStrokeRef.current = {
        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind,
        points: [g.startPt, pt],
      };
      paintCanvas(liveStrokeRef.current);
      return;
    }
    const stroke = liveStrokeRef.current;
    if (!stroke) return;
    if (stroke.kind === "freehand") {
      const last = stroke.points[stroke.points.length - 1]!;
      if (Math.hypot(pt.x - last.x, pt.y - last.y) < FREEHAND_MIN_DIST) return;
      liveStrokeRef.current = { ...stroke, points: [...stroke.points, pt] };
    } else {
      liveStrokeRef.current = { ...stroke, points: [stroke.points[0]!, pt] };
    }
    paintCanvas(liveStrokeRef.current);
  };

  const finishGesture = async (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const g = gestureRef.current;
    if (!g || g.pointerId !== event.pointerId) return;
    gestureRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* Ignore */
      }
    }
    if (!g.drawing) {
      if (!cancelled && videoEl) {
        if (videoEl.paused || videoEl.ended) void videoEl.play().catch(() => {});
        else videoEl.pause();
      }
      return;
    }
    const completed = liveStrokeRef.current;
    liveStrokeRef.current = null;
    setIsDrawing(false);
    if (cancelled || !completed || completed.points.length < 2 || !videoEl) {
      paintCanvas(null);
      return;
    }
    await waitForSeekSettled(videoEl);
    const frameTime = Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : g.pressTime;
    setCurrentTime(frameTime);
    const baseFrame = await captureCurrentBaseFrame();
    if (!baseFrame) {
      paintCanvas(null);
      flashNotice("Video frame not ready yet");
      return;
    }
    addVideoMarkupStroke({
      threadKey: props.threadKey,
      videoKey,
      mediaName,
      time: frameTime,
      stroke: completed,
      baseFrame,
      onAttachFallback: props.onAttachFallback,
    });
  };

  const jumpToMark = (mark: VideoMarkupMark) => {
    if (!videoEl) return;
    clearPendingNudge();
    videoEl.pause();
    try {
      videoEl.currentTime = mark.time;
    } catch {
      /* Ignore */
    }
    setCurrentTime(mark.time);
    setIsPlaying(false);
  };

  const activeMarkIndex = activeMark ? marks.findIndex((m) => m.id === activeMark.id) : -1;

  const stepMark = (dir: -1 | 1) => {
    if (marks.length === 0) return;
    if (activeMarkIndex >= 0) {
      jumpToMark(marks[(activeMarkIndex + dir + marks.length) % marks.length]!);
      return;
    }
    if (dir > 0) {
      jumpToMark(marks.find((m) => m.time > currentTime + 0.05) ?? marks[0]!);
    } else {
      jumpToMark([...marks].reverse().find((m) => m.time < currentTime - 0.05) ?? marks[marks.length - 1]!);
    }
  };

  const togglePlayPause = () => {
    if (!videoEl) return;
    if (videoEl.paused || videoEl.ended) void videoEl.play().catch(() => {});
    else videoEl.pause();
  };

  const toggleMute = () => {
    if (!videoEl) return;
    videoEl.muted = !videoEl.muted;
    setIsMuted(videoEl.muted);
  };

  const cycleSpeed = () => {
    if (!videoEl) return;
    const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - playbackRate) < 0.01);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length]!;
    videoEl.playbackRate = next;
    setPlaybackRate(next);
  };

  const seekByClientX = (clientX: number) => {
    const track = scrubRef.current;
    if (!videoEl || !track || duration <= 0) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;
    clearPendingNudge();
    try {
      videoEl.currentTime = targetTime;
    } catch {
      /* Ignore */
    }
    setCurrentTime(targetTime);
  };

  const onScrubPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    scrubbingPointerIdRef.current = event.pointerId;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Synthetic pointer */
    }
    seekByClientX(event.clientX);
  };

  const onScrubPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current !== event.pointerId) return;
    seekByClientX(event.clientX);
  };

  const onScrubPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current !== event.pointerId) return;
    scrubbingPointerIdRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      try {
        event.currentTarget.releasePointerCapture(event.pointerId);
      } catch {
        /* Ignore */
      }
    }
  };

  const overlayNodes: ReactNode = enabled ? (
    <>
      <canvas
        ref={canvasRef}
        style={{
          left: contentRect.left,
          top: contentRect.top,
          width: contentRect.width,
          height: contentRect.height,
        }}
        className={cn(
          "pointer-events-none absolute z-10 transition-opacity duration-200",
          isPlaying && !isDrawing ? "opacity-0" : "opacity-100",
        )}
      />
      <div
        onPointerDown={onGesturePointerDown}
        tabIndex={-1}
        onPointerMove={onGesturePointerMove}
        onPointerUp={(e) => void finishGesture(e, false)}
        onPointerCancel={(e) => void finishGesture(e, true)}
        className={cn(
          "absolute inset-x-0 top-0 z-10 touch-none select-none",
          isExpanded ? "bottom-0" : "bottom-[40px]",
          isDrawing ? "cursor-crosshair" : "cursor-default",
        )}
      />
      {showHint && isHovered && marks.length === 0 && !isDrawing ? (
        <span className="pointer-events-none absolute top-2.5 left-2.5 z-20 rounded-full bg-black/55 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur-md">
          Drag box · Shift+drag pen · Click play · F fullscreen
        </span>
      ) : null}
      <div className="pointer-events-auto absolute top-2 right-2 z-20 flex items-center gap-1 opacity-0 transition group-hover/markup-video:opacity-100 focus-within:opacity-100">
        {props.mode === "inline" && props.onExpand && !isFullscreen ? (
          <button
            type="button"
            aria-label="Expand video preview"
            title="Expand preview"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              props.onExpand?.(videoEl);
            }}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/55 text-white/90 backdrop-blur-md transition hover:bg-black/80"
          >
            <Maximize2Icon className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={isFullscreen ? "Exit fullscreen annotation" : "Fullscreen with annotation"}
          title={isFullscreen ? "Exit fullscreen (F)" : "Fullscreen markup (F)"}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleFullscreen();
          }}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/55 text-white/90 backdrop-blur-md transition hover:bg-black/80"
        >
          {isFullscreen ? (
            <Minimize2Icon className="size-3.5" aria-hidden="true" />
          ) : (
            <ExpandIcon className="size-3.5" aria-hidden="true" />
          )}
        </button>
      </div>
    </>
  ) : null;

  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const showMicroRail = enabled && (marks.length > 0 || statusNotice !== null);

  return (
    <div
      ref={rootRef}
      data-markup-player=""
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={cn(
        "group/markup-video max-w-full flex-col",
        isFullscreen
          ? "flex h-screen w-screen items-center justify-center bg-black p-4"
          : isExpanded
            ? "flex max-h-full w-full items-center"
            : "inline-flex w-full max-w-[min(100%,30rem)] align-middle",
      )}
    >
      <MediaVideoPlayer
        src={props.src}
        label={props.label}
        sourceFailed={props.sourceFailed}
        unavailableDetail={props.unavailableDetail}
        originalUrl={props.originalUrl}
        preload={props.preload}
        autoPlay={props.autoPlay}
        initialTime={props.initialTime}
        disableNativeFullscreen={enabled}
        className={isFullscreen ? "flex min-h-0 w-full flex-1 items-center justify-center" : props.className}
        videoClassName={isFullscreen ? "h-full max-h-full w-full max-w-full bg-black object-contain" : props.videoClassName}
        stateClassName={props.stateClassName}
        style={isFullscreen ? undefined : props.style}
        copyMarkdown={props.copyMarkdown}
        onRetry={props.onRetry}
        actionsSource={props.actionsSource}
        overlayActions={overlayNodes}
      />

      {enabled && isExpanded ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className="mt-2 flex w-full max-w-[min(var(--media-width,48rem),48rem)] items-center gap-2 rounded-xl border border-white/12 bg-zinc-950/90 px-2.5 py-1.5 text-xs text-zinc-100 shadow-lg backdrop-blur-md"
        >
          <button
            type="button"
            aria-label={isPlaying ? "Pause" : "Play"}
            title={isPlaying ? "Pause (Space)" : "Play (Space)"}
            onClick={togglePlayPause}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-100 hover:bg-white/10"
          >
            {isPlaying ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
          </button>

          <div
            ref={scrubRef}
            role="slider"
            aria-label="Seek timeline"
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            onPointerDown={onScrubPointerDown}
            onPointerMove={onScrubPointerMove}
            onPointerUp={onScrubPointerUp}
            onPointerCancel={onScrubPointerUp}
            className="relative flex h-5 min-w-16 flex-1 cursor-pointer touch-none items-center select-none"
          >
            <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/20">
              <div className="h-full rounded-full bg-white/90" style={{ width: `${progressPct}%` }} />
            </div>
            {duration > 0
              ? marks.map((mark) => {
                  const pct = Math.max(1.5, Math.min(98.5, (mark.time / duration) * 100));
                  const isActive = activeMark?.id === mark.id;
                  return (
                    <button
                      key={mark.id}
                      type="button"
                      title={`${mark.timecode}${mark.note ? ` · ${mark.note}` : ""}`}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => {
                        e.stopPropagation();
                        jumpToMark(mark);
                      }}
                      style={{ left: `${pct}%` }}
                      className={cn(
                        "absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-[#ff3b30] transition",
                        isActive ? "size-3 ring-2 ring-white shadow-sm" : "size-2.5 opacity-90 hover:scale-125 hover:opacity-100",
                      )}
                    />
                  );
                })
              : null}
          </div>

          <span className="shrink-0 font-mono text-[11px] text-zinc-300">
            {formatCompactTime(currentTime)} / {formatCompactTime(duration)}
          </span>

          <button
            type="button"
            aria-label={isMuted ? "Unmute" : "Mute"}
            title={isMuted ? "Unmute" : "Mute"}
            onClick={toggleMute}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-200 hover:bg-white/10"
          >
            {isMuted ? <VolumeXIcon className="size-3.5" /> : <Volume2Icon className="size-3.5" />}
          </button>

          <button
            type="button"
            aria-label="Playback speed"
            title="Cycle playback speed"
            onClick={cycleSpeed}
            className="h-6 min-w-9 shrink-0 cursor-pointer rounded-md border border-white/15 bg-white/5 px-1.5 font-mono text-[11px] font-semibold text-zinc-100 hover:bg-white/15"
          >
            {playbackRate}×
          </button>

          <button
            type="button"
            aria-label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
            title={isFullscreen ? "Exit fullscreen (F)" : "Fullscreen (F)"}
            onClick={toggleFullscreen}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-200 hover:bg-white/10"
          >
            {isFullscreen ? <Minimize2Icon className="size-3.5" /> : <ExpandIcon className="size-3.5" />}
          </button>
        </div>
      ) : null}

      {showMicroRail ? (
        <div
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "mt-1.5 flex w-full flex-col gap-1.5 rounded-xl border px-2.5 py-2 text-xs",
            isExpanded
              ? "max-w-[min(var(--media-width,48rem),48rem)] border-white/12 bg-zinc-900/90 text-zinc-100 shadow-lg backdrop-blur-md"
              : "max-w-[min(100%,30rem)] border-border/70 bg-popover/95 text-popover-foreground shadow-xs",
          )}
        >
          {!isExpanded && marks.length > 0 && duration > 0 ? (
            <div className="relative flex h-4 w-full items-center">
              <div className="h-1 w-full rounded-full bg-muted" />
              {marks.map((mark) => {
                const pct = Math.max(2, Math.min(98, (mark.time / duration) * 100));
                const isActive = activeMark?.id === mark.id;
                return (
                  <button
                    key={mark.id}
                    type="button"
                    title={`${mark.timecode}${mark.note ? ` · ${mark.note}` : ""}`}
                    onClick={() => jumpToMark(mark)}
                    style={{ left: `${pct}%` }}
                    className={cn(
                      "absolute top-1/2 -translate-x-1/2 -translate-y-1/2 cursor-pointer rounded-full bg-[#ff3b30] transition",
                      isActive ? "size-3 ring-2 ring-white shadow-sm" : "size-2.5 opacity-85 hover:scale-125 hover:opacity-100",
                    )}
                  />
                );
              })}
            </div>
          ) : null}
          <div className="flex min-h-7 items-center gap-1.5">
            {marks.length > 1 ? (
              <div
                className={cn(
                  "inline-flex shrink-0 items-center rounded-md border p-0.5",
                  isExpanded ? "border-white/15 bg-white/10" : "border-border bg-muted/60",
                )}
              >
                <button
                  type="button"
                  title="Previous mark"
                  aria-label="Previous mark"
                  onClick={() => stepMark(-1)}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center rounded",
                    isExpanded ? "text-zinc-200 hover:bg-white/15" : "text-muted-foreground hover:bg-background hover:text-foreground",
                  )}
                >
                  <ChevronLeftIcon className="size-3" />
                </button>
                <span className="px-1 font-mono text-[11px]">
                  {activeMarkIndex >= 0 ? activeMarkIndex + 1 : "–"}/{marks.length}
                </span>
                <button
                  type="button"
                  title="Next mark"
                  aria-label="Next mark"
                  onClick={() => stepMark(1)}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center rounded",
                    isExpanded ? "text-zinc-200 hover:bg-white/15" : "text-muted-foreground hover:bg-background hover:text-foreground",
                  )}
                >
                  <ChevronRightIcon className="size-3" />
                </button>
              </div>
            ) : null}
            {activeMark ? (
              <>
                <span className={cn("shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]", isExpanded ? "bg-white/10 text-zinc-200" : "bg-muted text-muted-foreground")}>
                  {activeMark.timecode}
                </span>
                <input
                  ref={noteInputRef}
                  type="text"
                  value={activeMark.note}
                  placeholder="Add a note for this frame (optional)…"
                  onChange={(e) =>
                    setVideoMarkupNote({
                      threadKey: props.threadKey,
                      videoKey,
                      markId: activeMark.id,
                      note: e.target.value,
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) return;
                    if (e.key === "Enter" || e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.blur();
                    }
                  }}
                  className={cn(
                    "h-7 min-w-0 flex-1 rounded-md border px-2 text-xs focus:outline-none",
                    isExpanded
                      ? "border-white/12 bg-black/35 text-white placeholder:text-zinc-400 focus:border-white/35"
                      : "border-input bg-background text-foreground placeholder:text-muted-foreground focus:border-ring",
                  )}
                />
                <button
                  type="button"
                  title="Undo last stroke (⌘Z / Mouse Back)"
                  onClick={() => handleUndo()}
                  className={cn("inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md", isExpanded ? "text-zinc-300 hover:bg-white/10" : "text-muted-foreground hover:bg-accent")}
                >
                  <Undo2Icon className="size-3.5" />
                </button>
                <button
                  type="button"
                  title="Delete mark"
                  onClick={() => {
                    clearPendingNudge();
                    removeVideoMarkupMark({ threadKey: props.threadKey, videoKey, markId: activeMark.id });
                  }}
                  className={cn("inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md", isExpanded ? "text-zinc-300 hover:bg-white/10 hover:text-red-300" : "text-muted-foreground hover:bg-accent hover:text-destructive")}
                >
                  <Trash2Icon className="size-3.5" />
                </button>
              </>
            ) : (
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                {marks.map((mark) => (
                  <button
                    key={mark.id}
                    type="button"
                    onClick={() => jumpToMark(mark)}
                    className={cn("inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px]", isExpanded ? "bg-white/10 text-zinc-200 hover:bg-white/20" : "bg-muted text-foreground hover:bg-accent")}
                  >
                    <span className="size-1.5 rounded-full bg-[#ff3b30]" />
                    <span>{mark.timecode}</span>
                  </button>
                ))}
              </div>
            )}
            <span className={cn("inline-flex shrink-0 items-center gap-1 text-[11px]", isExpanded ? "text-emerald-300/90" : "text-emerald-600 dark:text-emerald-400")}>
              {statusNotice ? (
                <span>{statusNotice}</span>
              ) : marks.length > 0 ? (
                <>
                  <CheckIcon className="size-3" aria-hidden="true" />
                  <span>Synced {marks.length}</span>
                </>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
