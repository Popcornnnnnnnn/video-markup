import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CornerDownLeft,
  Expand,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { bindPersistence } from "../core/persistence.js";
import { prepareVideoTiming, getVideoFrameTime, seekVideoFrame, captureVideoRange, stepVideoFrame, watchVideoTiming } from "../core/timing.js";
import { captureVideoFrame } from "../core/capture.js";
import {
  computeObjectContainRect, computeStrokePercentBounds, boxCorners, hitTest, transformBox, type StrokeHit,
  formatCompactTime,
  normalizeClientPoint,
} from "../core/geometry.js";
import { drawMarkupStrokes } from "../core/renderer.js";
import {
  defaultVideoMarkupStore,
  findMarkNearTime, formatMarkNote,
  type VideoMarkupStore,
} from "../core/store.js";
import type {
  ContentRect,
  DraftSyncAdapter,
  FreehandStroke,
  MarkupPoint,
  VideoMarkupMark,
} from "../core/types.js";

interface NoteEditor {
  key: number;
  markId?: string;
  strokeId?: string | undefined;
  pendingStroke?: FreehandStroke | undefined;
  clip?: boolean;
  text?: string;
}

// A capture can outlive the focused input when the reviewer presses Enter
// or immediately starts drawing another box.
interface NoteDraft {
  text: string;
  pristine: boolean;
  resumeAfterSeek?: boolean;
}

const DRAG_THRESHOLD_PX = 6;

const SHIFT_FRAME_STEP_SEC = 0.25;
const NUDGE_DEBOUNCE_MS = 120;
const FREEHAND_MIN_DIST = 0.0025;
const SPEED_STEPS = [1, 1.25, 1.5, 2] as const;

// Keep the editor clear of the selected area, top actions and native transport.
function notePlacement(rect: ContentRect, expanded: boolean, stroke?: FreehandStroke) {
  const width = rect.width + 2 * rect.left;
  const bottom = rect.height + 2 * rect.top - (expanded ? 8 : 48);
  const w = Math.min(244, Math.max(174, width * 0.48));
  const h = 40;
  const minY = 46;
  if (width < w + 16 || bottom < minY + h) return null;
  const box = stroke && computeStrokePercentBounds(stroke);
  if (!box) return null;
  const l = rect.left + box.x1 * rect.width / 100;
  const r = rect.left + box.x2 * rect.width / 100;
  const t = rect.top + box.y1 * rect.height / 100;
  const b = rect.top + box.y2 * rect.height / 100;
  const x = Math.min(width - w - 8, Math.max(8, l));
  const y = Math.min(bottom - h, Math.max(minY, (t + b - h) / 2));
  const gap = 12;
  if (b + gap + h <= bottom) return { left: x, top: b + gap, width: w };
  if (r + gap + w <= width - 8) return { left: r + gap, top: y, width: w };
  if (l - gap - w >= 8) return { left: l - gap - w, top: y, width: w };
  if (t - gap - h >= minY) return { left: x, top: t - gap - h, width: w };
  return null;
}

export interface VideoMarkupPlayerProps {
  readonly src: string;
  readonly name: string;
  readonly mode?: "inline" | "expanded" | undefined;
  readonly videoKey?: string | undefined;
  readonly persistenceKey?: string | undefined;
  readonly store?: VideoMarkupStore | undefined;
  readonly adapter?: DraftSyncAdapter | undefined;
  readonly locale?: "en" | "zh" | undefined;
  readonly crossOrigin?: "" | "anonymous" | "use-credentials" | undefined;
  /** Covers gestures and asynchronous captures before a mark reaches the store. */
  readonly onCapturePendingChange?: ((pending: boolean) => void) | undefined;
  readonly onExpand?: ((video: HTMLVideoElement | null) => void) | undefined;
  readonly readFile?: (() => Promise<File>) | undefined;
  readonly className?: string | undefined;
  readonly style?: CSSProperties | undefined;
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

export function VideoMarkupPlayer(props: VideoMarkupPlayerProps) {
  const store = props.store ?? defaultVideoMarkupStore;
  const videoKey = props.videoKey ?? `${props.src}::${props.name}`;
  const mode = props.mode ?? "inline";
  const locale = props.locale ?? "en";
  const isZh = locale === "zh";
  const emptyLabel = isZh ? "（已框选画面区域）" : "(selected area)";

  const context = { videoKey, adapter: props.adapter, locale, emptyLabel };
  const [storageFailed, setStorageFailed] = useState(false);
  const [selectedMark, setSelectedMark] = useState("");
  const [editor, setEditor] = useState<NoteEditor | null>(null);
  const draftRef = useRef<NoteDraft | null>(null);
  const editorKey = useRef(0);
  const closeEditor = useCallback(() => {
    draftRef.current = null;
    setEditor(null);
  }, []);
  const [selectClip, setSelectClip] = useState(false);
  const [hoverStroke, setHoverStroke] = useState("");
  const [previewId, setPreviewId] = useState("");
  const [interval, setIntervalDraft] = useState<[number,number] | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [showTrack, setShowTrack] = useState(false);
  const marks = useSyncExternalStore(
    store.subscribe,
    () => store.getMarks(videoKey),
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const scrubRef = useRef<HTMLDivElement>(null);

  const [contentRect, setContentRect] = useState<ContentRect>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isDrawing, setIsDrawing] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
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
    hit: StrokeHit | null;
    markId?: string | undefined;
  } | null>(null);
  const scrub = useRef<{id:number; start:number; range:boolean} | null>(null);
  const rangeCapture = useRef<AbortController | null>(null);
  const captures = useRef(new Set<symbol>());
  const [pendingFrames, setPendingFrames] = useState(false);
  const [pendingNudge, setPendingNudge] = useState(false);
  const pendingCapture = capturing || pendingFrames || pendingNudge || isDrawing || !!interval;
  useLayoutEffect(() => {
    props.onCapturePendingChange?.(pendingCapture);
  }, [pendingCapture, props.onCapturePendingChange]);
  const releaseCapture = useCallback((token: symbol) => {
    const active = captures.current.delete(token);
    setPendingFrames(captures.current.size > 0);
    return active;
  }, []);
  const generation = useRef(0);
  const stepQueue = useRef(Promise.resolve());
  const cancelled = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);
  const nudgingMarkIdRef = useRef<string | null>(null);

  const isExpanded = mode === "expanded" || isFullscreen;

  const flashNotice = useCallback((text: string) => {
    setStatusNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 1800);
  }, []);

  const clearPendingNudge = useCallback(() => {
    generation.current++;
    setPendingNudge(false);
    cancelled.current++;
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
    const video = videoRef.current!;
    const stop = watchVideoTiming(video, () => setCurrentTime(getVideoFrameTime(video)));
    const cancel = () => {
      clearPendingNudge();
      captures.current.clear();
      setPendingFrames(false);
      closeEditor();
      setSelectClip(false);
      rangeCapture.current?.abort();
    };
    const unsubscribe = store.onReset(key => { if (!key || key === videoKey) cancel(); });
    return () => {
      stop();
      cancel();
      unsubscribe();
    };
  }, [props.src, store, videoKey, clearPendingNudge, closeEditor]);

  const restored = useRef(Promise.resolve());
  const adapterRef = useRef(props.adapter);
  adapterRef.current = props.adapter;
  useEffect(() => {
    if (!props.persistenceKey) return;
    let finish!: () => void;
    restored.current = new Promise<void>(resolve => { finish = resolve; });
    return bindPersistence(store, props.persistenceKey, { videoKey, adapter: adapterRef.current,
      locale, emptyLabel, mediaName: props.name }, () => setStorageFailed(true), finish);
  }, [store, props.persistenceKey, videoKey, props.name, locale, emptyLabel]);

  const syncMetrics = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    setContentRect(
      computeObjectContainRect(
        video.clientWidth,
        video.clientHeight,
        video.videoWidth,
        video.videoHeight,
      ),
    );
    if (Number.isFinite(video.duration) && video.duration > 0) {
      setDuration(video.duration);
    }
    setIsMuted(video.muted);
    setPlaybackRate(video.playbackRate || 1);
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    syncMetrics();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncMetrics) : null;
    ro?.observe(video);
    return () => ro?.disconnect();
  }, [syncMetrics, props.src, isExpanded]);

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
      requestAnimationFrame(syncMetrics);
    };
    document.addEventListener("fullscreenchange", onFs);
    return () => document.removeEventListener("fullscreenchange", onFs);
  }, [syncMetrics]);

  const nudgingMark =
    !isPlaying && nudgingMarkIdRef.current
      ? marks.find((m) => m.id === nudgingMarkIdRef.current) ?? null
      : null;

  const atTime = marks.filter(mark => Math.abs(mark.time - currentTime) <= 0.0005);
  const activeMark = isPlaying ? null :
    nudgingMark ?? atTime.find(m => m.id === selectedMark) ?? atTime.find(m => !m.range) ?? atTime[0] ?? null;
  const activeStroke = editor?.pendingStroke ?? activeMark?.strokes.find(s => s.id === editor?.strokeId);
  const editing = editor && !isDrawing && (!editor.markId ||
    (editor.markId === activeMark?.id && (!editor.strokeId || !!activeStroke)));
  const placement = editing ? notePlacement(contentRect, isExpanded, activeStroke) : null;
  const floating = !!placement;

  const editNote = useCallback((markId: string, strokeId?: string) => {
    draftRef.current = null;
    setSelectClip(false);
    setSelectedMark(markId);
    setEditor({ key: ++editorKey.current, markId, strokeId });
  }, []);

  const beginNote = (stroke?: FreehandStroke, clip = false) => {
    const draft: NoteDraft = { text: "", pristine: true };
    draftRef.current = draft;
    setSelectClip(false);
    setEditor({ key: ++editorKey.current, pendingStroke: stroke, clip, text: "" });
    return draft;
  };

  const bindNote = (draft: NoteDraft, mark: VideoMarkupMark, strokeId?: string) => {
    if (!draft.pristine) store.setNote({ ...context, markId: mark.id, strokeId, note: draft.text });
    if (draftRef.current !== draft) return;
    setSelectedMark(mark.id);
    setEditor({ key: editorKey.current, markId: mark.id, strokeId });
  };

  useLayoutEffect(() => {
    if (editing) noteInputRef.current?.focus({ preventScroll: true });
  }, [editor?.key, editing, floating]);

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

      const list: FreehandStroke[] = [];
      if (activeMark) list.push(...activeMark.strokes);
      if (extraStroke) {
        const index = list.findIndex(s => s.id === extraStroke.id);
        if (index < 0) list.push(extraStroke);
        else list[index] = extraStroke;
      }
      if (list.length > 0) drawMarkupStrokes(ctx, list, w, h);
      const hover = list.find(s => s.id === hoverStroke);
      if (hover && hover.kind !== "freehand") {
        ctx.fillStyle = "white";
        ctx.strokeStyle = "#ff3b30";
        ctx.lineWidth = 1.5;
        for (const pt of boxCorners(hover)) {
          ctx.beginPath();
          ctx.arc(pt.x * w, pt.y * h, 4, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    },
    [activeMark, contentRect.height, contentRect.width, hoverStroke],
  );

  useEffect(() => {
    paintCanvas(liveStrokeRef.current ?? editor?.pendingStroke ?? null);
  }, [paintCanvas, marks, currentTime, isPlaying, isDrawing, editor?.pendingStroke]);

  const handleUndo = useCallback((redo = false) => {
    clearPendingNudge();
    closeEditor();
    if (rangeCapture.current) {
      rangeCapture.current.abort();
      return true;
    }
    const lastCapture = [...captures.current].at(-1);
    if (lastCapture && !redo) return releaseCapture(lastCapture);
    if (redo) return !!store.redo({ videoKey, adapter: props.adapter, emptyLabel, locale });
    if (liveStrokeRef.current) {
      liveStrokeRef.current = null;
      gestureRef.current = null;
      setIsDrawing(false);
      paintCanvas(null);
      return true;
    }
    const res = store.undoLastStroke({
      videoKey,
      preferredMarkId: activeMark?.id,
      adapter: props.adapter,
      emptyLabel,
      locale,
    });
    if (!res) return false;
    if (res.removedMark) clearPendingNudge();
    if (isPlaying) {
      flashNotice(
        isZh ? `已撤销 ${res.undoneTimecode} 的标记` : `Undid mark at ${res.undoneTimecode}`,
      );
    }
    return true;
  }, [
    activeMark?.id,
    releaseCapture,
    closeEditor,
    clearPendingNudge,
    emptyLabel,
    flashNotice,
    isPlaying,
    isZh,
    locale,
    paintCanvas,
    props.adapter,
    store,
    videoKey,
  ]);

  const handleNudgeFrame = useCallback(
    (direction: -1 | 1, coarse: boolean, move: boolean) => {
      const video = videoRef.current;
      if (!video || !video.paused || !Number.isFinite(video.duration)) return;
      closeEditor();
      const token = generation.current;
      const revision = ++cancelled.current;
      if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
      const targetId = !move || activeMark?.range ? null : nudgingMarkIdRef.current ?? activeMark?.id;
      setPendingNudge(!!targetId);
      stepQueue.current = stepQueue.current.then(async () => {
        if (token !== generation.current) return;
        const target = coarse
          ? Math.max(0, Math.min(video.duration, video.currentTime + direction * SHIFT_FRAME_STEP_SEC))
          : await stepVideoFrame(video, direction);
        if (token !== generation.current || !video.paused) return;
        seekVideoFrame(video, target);
        const time = getVideoFrameTime(video, target);
        const occupied = findMarkNearTime(store.getMarks(videoKey).filter(m => !m.range), time);
        nudgingMarkIdRef.current = occupied || !targetId ? null : targetId;
        setCurrentTime(time);
        if (revision !== cancelled.current) return;
        if (!targetId || occupied) {
          setPendingNudge(false);
          return;
        }
        nudgeTimerRef.current = window.setTimeout(async () => {
          await waitForSeekSettled(video);
          if (revision !== cancelled.current) return;
          if (video.seeking) {
            setPendingNudge(false);
            nudgingMarkIdRef.current = null;
            flashNotice(isZh ? "画面仍在定位，请重试" : "Still seeking. Try again.");
            return;
          }
          const frame = await captureVideoFrame(video, { readFile: props.readFile });
          if (revision !== cancelled.current) return;
          nudgingMarkIdRef.current = null;
          setPendingNudge(false);
          if (frame) store.nudgeFrame({
            videoKey, markId: targetId, time, baseFrame: frame, adapter: props.adapter, emptyLabel, locale,
          });
        }, NUDGE_DEBOUNCE_MS);
      }).catch(() => {
        if (revision === cancelled.current) setPendingNudge(false);
        flashNotice(isZh ? "无法定位此帧" : "Frame unavailable");
      });
    },
    [activeMark, closeEditor, emptyLabel, locale, props.adapter, props.readFile, store, videoKey, flashNotice, isZh],
  );

  useEffect(() => {
    const isActiveScope = () => isFullscreen || isHovered || isDrawing;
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
      handleUndo(e.button === 4);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      if (e.key === "Shift" && !isExpanded && isHovered) setShowTrack(true);
      const target = e.target;
      const owner = target instanceof Element ? target.closest("[data-markup-player]") : null;
      if (owner ? owner !== rootRef.current : !isActiveScope()) return;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      const blankNote = target === noteInputRef.current && draftRef.current?.pristine && !noteInputRef.current?.value;
      if (isEditable && !blankNote) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (handleUndo(e.shiftKey)) {
          if (blankNote) rootRef.current?.focus({ preventScroll: true });
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (isEditable) return;
      if (e.key === "Escape" && selectClip) {
        e.preventDefault();
        e.stopPropagation();
        setSelectClip(false);
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
        return;
      }
      if (e.key === " " && videoRef.current && target !== videoRef.current && !(target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        if (videoRef.current.paused) void videoRef.current.play().catch(() => {});
        else videoRef.current.pause();
        return;
      }
      if (!isPlaying && !e.metaKey && !e.ctrlKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        e.stopPropagation();
        handleNudgeFrame(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey, e.altKey);
        return;
      }
      if (!isPlaying && activeMark && e.key === "Enter" && !(target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        editNote(activeMark.id, activeMark.frameNoteIndex === undefined ? activeMark.strokes.at(-1)?.id : undefined);
      }
    };

    const resetTrack = () => setShowTrack(false);
    window.addEventListener("keyup", resetTrack);
    window.addEventListener("blur", resetTrack);
    window.addEventListener("mousedown", swallowThumb, true);
    window.addEventListener("mouseup", onThumbUp, true);
    window.addEventListener("auxclick", swallowThumb, true);
    window.addEventListener("pointerdown", swallowThumb, true);
    window.addEventListener("pointerup", swallowThumb, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keyup", resetTrack);
      window.removeEventListener("blur", resetTrack);
      window.removeEventListener("mousedown", swallowThumb, true);
      window.removeEventListener("mouseup", onThumbUp, true);
      window.removeEventListener("auxclick", swallowThumb, true);
      window.removeEventListener("pointerdown", swallowThumb, true);
      window.removeEventListener("pointerup", swallowThumb, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    activeMark,
    editNote,
    selectClip,
    handleNudgeFrame,
    handleUndo,
    isDrawing,
    isExpanded,
    isFullscreen,
    isHovered,
    isPlaying,
    toggleFullscreen,
  ]);

  const toNorm = (clientX: number, clientY: number): MarkupPoint => {
    const video = videoRef.current;
    if (!video) return { x: 0, y: 0 };
    const box = video.getBoundingClientRect();
    const rect = computeObjectContainRect(
      video.clientWidth,
      video.clientHeight,
      video.videoWidth,
      video.videoHeight,
    );
    return normalizeClientPoint(clientX, clientY, box.left, box.top, rect);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    const video = videoRef.current;
    if (event.button !== 0 || !video) return;
    event.preventDefault();
    clearPendingNudge();
    setSelectClip(false);
    const startPt = toNorm(event.clientX, event.clientY);
    event.currentTarget.focus({ preventScroll: true });
    const hit = !event.shiftKey && activeMark ? hitTest(activeMark.strokes, startPt, contentRect) : null;
    gestureRef.current = {
      hit,
      markId: activeMark?.id,
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPt,
      pressTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      wasPlaying: !video.paused && !video.ended,
      freehand: event.shiftKey,
      drawing: false,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const video = videoRef.current;
    if (!video) return;
    const pt = toNorm(event.clientX, event.clientY);
    if (!g || g.pointerId !== event.pointerId) {
      const hit = activeMark && !event.shiftKey ? hitTest(activeMark.strokes, pt, contentRect) : null;
      setHoverStroke(hit?.stroke.id ?? "");
      event.currentTarget.style.cursor = hit?.corner && hit.opposite
        ? (hit.corner.x - hit.opposite.x) * (hit.corner.y - hit.opposite.y) > 0 ? "nwse-resize" : "nesw-resize"
        : hit ? hit.stroke.kind === "freehand" ? "pointer" : "move" : "";
      return;
    }

    if (!g.drawing) {
      if (
        Math.hypot(event.clientX - g.startClientX, event.clientY - g.startClientY) <
        DRAG_THRESHOLD_PX
      ) {
        return;
      }
      g.drawing = true;
      closeEditor();
      event.currentTarget.focus({ preventScroll: true });
      setIsDrawing(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic pointer */
      }
      video.pause();
      if (g.wasPlaying && Math.abs(video.currentTime - g.pressTime) > 0.001) {
        try {
          seekVideoFrame(video, getVideoFrameTime(video, g.pressTime));
        } catch {
          /* Ignore rejected seek */
        }
      }
      setCurrentTime(getVideoFrameTime(video, g.pressTime));
      if (g.hit?.stroke.kind !== "freehand" && g.hit) {
        liveStrokeRef.current = transformBox(g.hit, g.startPt, pt, contentRect);
        paintCanvas(liveStrokeRef.current);
        return;
      }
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
      liveStrokeRef.current = g.hit && g.hit.stroke.kind !== "freehand"
        ? transformBox(g.hit, g.startPt, pt, contentRect)
        : { ...stroke, points: [stroke.points[0]!, pt] };
    }
    paintCanvas(liveStrokeRef.current);
  };

  const finishGesture = async (event: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const g = gestureRef.current;
    const video = videoRef.current;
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
      if (!cancelled && g.hit && g.markId) {
        editNote(g.markId, g.hit.stroke.id);
        return;
      }
      if (!cancelled && video) {
        if (video.paused || video.ended) void video.play().catch(() => {});
        else video.pause();
      }
      return;
    }

    const completed = liveStrokeRef.current;
    liveStrokeRef.current = null;
    setIsDrawing(false);

    if (cancelled || !completed || completed.points.length < 2 || !video) {
      paintCanvas(null);
      return;
    }

    if (g.hit && g.hit.stroke.kind !== "freehand" && g.markId) {
      editNote(g.markId, g.hit.stroke.id);
      store.updateStroke({ ...context, markId: g.markId, stroke: completed });
      return;
    }
    await captureMark(video, completed);
  };

  const captureMark = async (video: HTMLVideoElement, completed?: FreehandStroke) => {
    const draft = beginNote(completed);
    const token = Symbol();
    captures.current.add(token);
    setPendingFrames(true);
    await waitForSeekSettled(video, 3000);
    if (!captures.current.has(token)) return;
    if (video.seeking || !video.paused) {
      releaseCapture(token);
      if (draftRef.current === draft) closeEditor();
      paintCanvas(null);
      flashNotice(isZh ? "画面仍在定位，请重试" : "Still seeking. Try again.");
      return;
    }
    // Capture now. The playhead can move while the index or saved draft is loading.
    const at = video.currentTime;
    const snapshot = captureVideoFrame(video, { readFile: props.readFile });
    if (draft.resumeAfterSeek) void video.play().catch(() => {});
    const [baseFrame] = await Promise.all([
      snapshot,
      prepareVideoTiming(video),
      restored.current,
    ]);
    if (!releaseCapture(token)) return;
    if (!baseFrame) {
      if (draftRef.current === draft) closeEditor();
      paintCanvas(null);
      flashNotice(isZh ? "画面尚未加载完成" : "Video frame not ready yet");
      return;
    }

    const frameTime = getVideoFrameTime(video, at);
    const input = { ...context, mediaName: props.name, time: frameTime, baseFrame };
    const before = store.getMarks(videoKey);
    const mark = completed
      ? store.addStroke({ ...input, stroke: completed })
      : store.addFrame(input);
    if (draftRef.current === draft && video.paused && Math.abs(video.currentTime - at) < 0.001) {
      setCurrentTime(frameTime);
    }
    bindNote(draft, mark, completed?.id);
    if (before.includes(mark) && draftRef.current === draft) draftRef.current = null;
  };

  const jumpToMark = useCallback((mark: VideoMarkupMark) => {
    const video = videoRef.current;
    if (!video) return;
    clearPendingNudge();
    video.pause();
    try {
      seekVideoFrame(video, mark.time, "mark");
    } catch {
      /* Ignore */
    }
    setCurrentTime(mark.time);
    setIsPlaying(false);
    editNote(mark.id, mark.frameNoteIndex === undefined ? mark.strokes.at(-1)?.id : undefined);
  }, [clearPendingNudge, editNote]);

  useEffect(() => store.onJump((key, id) => {
    if (key !== videoKey) return;
    const mark = store.getMarks(key).find(m => m.id === id);
    if (mark) jumpToMark(mark);
  }), [videoKey, jumpToMark, store]);

  const activeMarkIndex = activeMark ? marks.findIndex((m) => m.id === activeMark.id) : -1;

  const stepMark = (dir: -1 | 1) => {
    if (marks.length === 0) return;
    if (activeMarkIndex >= 0) {
      const next = marks[(activeMarkIndex + dir + marks.length) % marks.length]!;
      jumpToMark(next);
      return;
    }
    if (dir > 0) {
      const next = marks.find((m) => m.time > currentTime + 0.05) ?? marks[0]!;
      jumpToMark(next);
    } else {
      const prev = [...marks].reverse().find((m) => m.time < currentTime - 0.05) ?? marks[marks.length - 1]!;
      jumpToMark(prev);
    }
  };

  const togglePlayPause = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused || video.ended) void video.play().catch(() => {});
    else video.pause();
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setIsMuted(video.muted);
  };

  const cycleSpeed = () => {
    const video = videoRef.current;
    if (!video) return;
    const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - playbackRate) < 0.01);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length]!;
    video.playbackRate = next;
    setPlaybackRate(next);
  };

  const seekByClientX = (clientX: number) => {
    const video = videoRef.current;
    const track = scrubRef.current;
    if (!video || !track || duration <= 0) return;
    const rect = track.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetTime = ratio * duration;
    clearPendingNudge();
    try {
      video.currentTime = targetTime;
    } catch {
      /* Ignore */
    }
    setCurrentTime(getVideoFrameTime(video, targetTime));
  };

  const trackTime = (clientX: number) => {
    const rect = scrubRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration;
  };

  const onScrubPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || duration <= 0) return;
    event.preventDefault();
    const start = trackTime(event.clientX);
    closeEditor();
    const range = selectClip || event.shiftKey;
    scrub.current = { id: event.pointerId, start, range };
    event.currentTarget.setPointerCapture(event.pointerId);
    if (range) {
      videoRef.current?.pause();
      clearPendingNudge();
      setIntervalDraft([start, start]);
      event.currentTarget.focus({ preventScroll: true });
    } else seekByClientX(event.clientX);
  };

  const onScrubPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = scrub.current;
    if (drag?.id !== event.pointerId) return;
    if (drag.range) setIntervalDraft([drag.start, trackTime(event.clientX)]);
    else seekByClientX(event.clientX);
  };

  const onScrubPointerUp = async (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = scrub.current;
    if (drag?.id !== event.pointerId) return;
    scrub.current = null;
    setIntervalDraft(null);
    const video = videoRef.current;
    if (!drag.range || !video || event.type === "pointercancel") return;
    const end = trackTime(event.clientX);
    if (Math.abs(drag.start - end) < 0.01) return;
    const draft = beginNote(undefined, true);
    rangeCapture.current?.abort();
    const request = new AbortController();
    rangeCapture.current = request;
    setCapturing(true);
    try {
      const [frames] = await Promise.all([
        captureVideoRange(video, drag.start, end, request.signal), restored.current,
      ]);
      if (request.signal.aborted) return;
      if (frames[0].time === frames[1].time || frames[1].time === frames[2].time) {
        if (draftRef.current === draft) closeEditor();
        flashNotice(isZh ? "请至少选择三帧" : "Select at least three frames");
        return;
      }
      const before = store.getMarks(videoKey);
      const mark = store.addRange({
        ...context, mediaName: props.name, start: frames[0].time, end: frames[2].time, frames,
      });
      if (draftRef.current === draft && video.paused) {
        seekVideoFrame(video, mark.time, "mark");
        setCurrentTime(mark.time);
      }
      bindNote(draft, mark);
      if (before.includes(mark) && draftRef.current === draft) draftRef.current = null;
    } catch {
      if (draftRef.current === draft) closeEditor();
      if (!request.signal.aborted) flashNotice(isZh ? "片段截图失败，请重试" : "Range capture failed. Try again.");
    } finally {
      if (rangeCapture.current === request) {
        rangeCapture.current = null;
        setCapturing(false);
      }
    }
  };

  const preview = marks.find(m => m.id === previewId);
  const failed = marks.some(m => m.syncState === "failed");
  const pending = marks.some(m => m.syncState === "pending");
  const progressPct = duration > 0 ? Math.max(0, Math.min(100, (currentTime / duration) * 100)) : 0;
  const showRail = selectClip || marks.length > 0 || statusNotice !== null || capturing || storageFailed || showTrack || interval !== null;

  const selection = interval && <span className="vm-interval" style={{
    left: `${Math.min(...interval) * 100 / duration}%`,
    width: `${Math.abs(interval[0] - interval[1]) * 100 / duration}%`,
  }} />;
  const timeline = duration > 0 && <>
    {marks.map(mark => (
      <button type="button" key={mark.id}
        className={`vm-dot ${activeMark?.id === mark.id ? "vm-dot-active" : ""}`}
        style={{ left: `${Math.max(1, Math.min(99, mark.time * 100 / duration))}%`,
          ...(mark.range && { width: `${(mark.range.end - mark.time) * 100 / duration}%`, transform: "translateY(-50%)" }) }}
        aria-label={isZh ? `跳到 ${mark.timecode}` : `Jump to ${mark.timecode}`}
        onPointerDown={e => { if (!e.shiftKey && !selectClip) e.stopPropagation(); }}
        onMouseEnter={() => setPreviewId(mark.id)} onMouseLeave={() => setPreviewId("")}
        onFocus={() => setPreviewId(mark.id)} onBlur={() => setPreviewId("")}
        onClick={e => { if (!e.shiftKey && !selectClip) { setPreviewId(""); jumpToMark(mark); } }} />
    ))}
    {preview && <div className="vm-preview" style={{ left: `clamp(0px, ${preview.time * 100 / duration}% - 66px, 100% - 132px)` }}>
      <img src={(preview.range?.middleFrame ?? preview.baseFrame).dataUrl} alt="" />
      <span>{preview.timecode}</span>
      {formatMarkNote(preview)}
    </div>}
  </>;

  const finishNote = (resume: boolean) => {
    const video = videoRef.current;
    if (resume && video) {
      if (video.seeking && !editor?.markId && !editor?.clip && draftRef.current) {
        draftRef.current.resumeAfterSeek = true;
      } else {
        void video.play().catch(() => {});
      }
    }
    closeEditor();
    rootRef.current?.focus({ preventScroll: true });
  };
  const note = editing && (
    <div
      key={editor.key}
      data-video-note-placement={placement ? "floating" : "docked"}
      style={{
        ...(placement ? { position: "absolute", ...placement, zIndex: 21 } : { width: "100%", maxWidth: 760, marginTop: 8 }),
        display: "flex", boxSizing: "border-box", height: 40, padding: 5, alignItems: "center",
        border: "1px solid #ffffff40", background: "#fafafcfa", borderRadius: 12,
        boxShadow: "0 3px 18px #0003, 0 0 0 1px #17171c20",
      }}
    >
      <input
        ref={noteInputRef}
        data-video-note=""
        type="text"
        className="vm-note-input"
        style={{ background: "transparent", border: 0, color: "#18181b", fontSize: 13, minWidth: 0, caretColor: "#e53730" }}
        value={editor.text ?? (activeStroke ? activeStroke.note : activeMark?.note) ?? ""}
        aria-label={isZh ? "批注" : "Comment"}
        placeholder={(editor.clip || (editor.markId && activeMark?.range)) ? (isZh ? "评论这段视频…" : "Comment on this clip…")
          : activeStroke ? (isZh ? "这里想怎么改？" : "What should change?")
          : (isZh ? "评论这一帧…" : "Comment on this frame…")}
        onChange={(e) => {
          const text = e.target.value;
          if (draftRef.current) {
            draftRef.current.text = text;
            draftRef.current.pristine = false;
          }
          if (editor.markId) {
            store.setNote({ ...context, markId: editor.markId, note: text, strokeId: editor.strokeId });
          } else {
            setEditor({ ...editor, text });
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter" || e.key === "Escape") {
            e.preventDefault();
            finishNote(e.key === "Enter");
          }
        }}
      />
      <button
        type="button"
        style={{ background: "#202024", color: "#fff", borderRadius: 8, height: 28, width: 28 }}
        className="vm-ctrl-btn"
        aria-label={isZh ? "继续播放" : "Resume playback"}
        title={isZh ? "继续播放 (Enter)" : "Resume playback (Enter)"}
        onClick={() => finishNote(true)}
      >
        <CornerDownLeft size={14} />
      </button>
    </div>
  );
  const actionStyle: CSSProperties = {
    width: "auto", paddingInline: 9, whiteSpace: "nowrap", fontSize: 12,
  };

  return (
    <div
      ref={rootRef}
      data-markup-player=""
      tabIndex={-1}
      data-video-markup-root="true"
      data-mode={isExpanded ? "expanded" : "inline"}
      data-fullscreen={isFullscreen ? "true" : undefined}
      onMouseEnter={e => { setIsHovered(true); if (e.shiftKey && !isExpanded) setShowTrack(true); }}
      onMouseLeave={() => setIsHovered(false)}
      className={`vm-root ${isFullscreen ? "vm-fullscreen" : ""} ${mode === "expanded" ? "vm-expanded" : ""} ${props.className ?? ""}`}
      style={props.style}
    >
      <div className="vm-stage">
        <video
          ref={videoRef}
          crossOrigin={props.crossOrigin}
          src={props.src}
          controls={!isExpanded}
          controlsList="nofullscreen"
          playsInline
          preload="metadata"
          aria-label={props.name}
          className="vm-video"
          onLoadedMetadata={syncMetrics}
          onLoadedData={syncMetrics}
          onTimeUpdate={(e) => setCurrentTime(getVideoFrameTime(e.currentTarget))}
          onSeeked={(e) => setCurrentTime(getVideoFrameTime(e.currentTarget))}
          onVolumeChange={(e) => setIsMuted(e.currentTarget.muted)}
          onRateChange={(e) => setPlaybackRate(e.currentTarget.playbackRate || 1)}
          onPlay={() => {
            clearPendingNudge();
            closeEditor();
            setSelectClip(false);
            setIsPlaying(true);
          }}
          onPause={(e) => {
            setIsPlaying(false);
            setCurrentTime(getVideoFrameTime(e.currentTarget));
          }}
          onEnded={(e) => {
            setIsPlaying(false);
            setCurrentTime(getVideoFrameTime(e.currentTarget));
          }}
        />

        <canvas
          ref={canvasRef}
          data-video-markup-canvas="true"
          style={{
            left: contentRect.left,
            top: contentRect.top,
            width: contentRect.width,
            height: contentRect.height,
          }}
          className={`vm-canvas ${isPlaying && !isDrawing ? "vm-canvas-hidden" : ""}`}
        />

        <div
          data-video-markup-gesture="true"
          onPointerDown={onPointerDown}
          tabIndex={-1}
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHoverStroke("")}
          onPointerUp={(e) => void finishGesture(e, false)}
          onPointerCancel={(e) => void finishGesture(e, true)}
          className={`vm-gesture ${isExpanded ? "vm-gesture-full" : ""} ${isDrawing ? "vm-drawing" : ""}`}
        />

        {placement && note}

        {isHovered && isPlaying && marks.length === 0 && !isDrawing && contentRect.width >= 420 ? (
          <span className="vm-hint">
            {isZh
              ? "拖动框选 · Shift 画笔 · 单击播放 · F 全屏"
              : "Drag box · Shift+drag pen · Click play · F fullscreen"}
          </span>
        ) : null}

        <div className={`vm-actions ${isHovered || selectClip ? "vm-actions-visible" : ""}`}>
          {!isDrawing && duration > 0 && (
            <>
              {!isPlaying && !selectClip && <button
                type="button"
                data-video-note-frame=""
                title={isZh ? "直接批注此帧，无需框选" : "Comment on the whole frame"}
                disabled={capturing}
                className="vm-icon-btn"
                style={actionStyle}
                onClick={() => {
                  if (activeMark?.frameNoteIndex !== undefined) editNote(activeMark.id);
                  else if (videoRef.current) void captureMark(videoRef.current);
                }}
              >
                {isZh ? "批注此帧" : "Frame"}
              </button>}
              <button
                type="button"
                data-video-select-clip=""
                disabled={capturing}
                className="vm-icon-btn"
                style={actionStyle}
                aria-pressed={selectClip}
                title={isZh ? "在进度条上拖动选取片段" : "Drag on the timeline to select a clip"}
                onClick={() => {
                  videoRef.current?.pause();
                  closeEditor();
                  setSelectClip(!selectClip);
                }}
              >
                {selectClip ? (isZh ? "取消" : "Cancel") : (isZh ? "选片段" : "Select clip")}
              </button>
            </>
          )}
          {props.onExpand && !isFullscreen ? (
            <button
              type="button"
              className="vm-icon-btn"
              aria-label={isZh ? "放大预览" : "Expand preview"}
              title={isZh ? "放大预览" : "Expand preview"}
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                props.onExpand?.(videoRef.current);
              }}
            >
              <Maximize2 size={14} />
            </button>
          ) : null}
          <button
            type="button"
            className="vm-icon-btn"
            aria-label={
              isFullscreen
                ? isZh
                  ? "退出全屏"
                  : "Exit fullscreen"
                : isZh
                  ? "全屏框选"
                  : "Fullscreen markup"
            }
            title={
              isFullscreen
                ? isZh
                  ? "退出全屏 (F)"
                  : "Exit fullscreen (F)"
                : isZh
                  ? "全屏框选 (F)"
                  : "Fullscreen markup (F)"
            }
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleFullscreen();
            }}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Expand size={14} />}
          </button>
        </div>
      </div>

      {!placement && note}

      {isExpanded ? (
        <div
          className="vm-controls"
          data-video-markup-controls="true"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="vm-ctrl-btn"
            aria-label={isPlaying ? (isZh ? "暂停" : "Pause") : isZh ? "播放" : "Play"}
            title={isPlaying ? (isZh ? "暂停 (Space)" : "Pause (Space)") : isZh ? "播放 (Space)" : "Play (Space)"}
            onClick={togglePlayPause}
          >
            {isPlaying ? <Pause size={14} /> : <Play size={14} />}
          </button>

          <div
            ref={scrubRef}
            className="vm-scrub"
            role="slider"
            tabIndex={0}
            aria-label={isZh ? "播放进度" : "Seek timeline"}
            aria-valuemin={0}
            aria-valuemax={Math.round(duration)}
            aria-valuenow={Math.round(currentTime)}
            onPointerDown={onScrubPointerDown}
            onPointerMove={onScrubPointerMove}
            onPointerUp={onScrubPointerUp}
            onPointerCancel={onScrubPointerUp}
          >
            <div className="vm-scrub-bg">
              <div className="vm-scrub-fill" style={{ width: `${progressPct}%` }} />
            </div>
            {selection}
            {timeline}
          </div>

          <span className="vm-ctrl-time">
            {formatCompactTime(currentTime)} / {formatCompactTime(duration)}
          </span>

          <button
            type="button"
            className="vm-ctrl-btn"
            aria-label={isMuted ? (isZh ? "取消静音" : "Unmute") : isZh ? "静音" : "Mute"}
            title={isMuted ? (isZh ? "取消静音" : "Unmute") : isZh ? "静音" : "Mute"}
            onClick={toggleMute}
          >
            {isMuted ? <VolumeX size={14} /> : <Volume2 size={14} />}
          </button>

          <button
            type="button"
            className="vm-ctrl-speed"
            aria-label={isZh ? "切换倍速" : "Playback speed"}
            title={isZh ? "切换倍速" : "Cycle playback speed"}
            onClick={cycleSpeed}
          >
            {playbackRate}×
          </button>

          <button
            type="button"
            className="vm-ctrl-btn"
            aria-label={isFullscreen ? (isZh ? "退出全屏" : "Exit fullscreen") : isZh ? "全屏" : "Fullscreen"}
            title={isFullscreen ? (isZh ? "退出全屏 (F)" : "Exit fullscreen (F)") : isZh ? "全屏 (F)" : "Fullscreen (F)"}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 size={14} /> : <Expand size={14} />}
          </button>
        </div>
      ) : null}

      {showRail ? (
        <div className="vm-rail" data-video-markup-rail="true" onClick={(e) => e.stopPropagation()}>
          {!isExpanded && duration > 0 && (
            <div ref={scrubRef} className="vm-track" tabIndex={0}
              onPointerDown={onScrubPointerDown} onPointerMove={onScrubPointerMove}
              onPointerUp={onScrubPointerUp} onPointerCancel={onScrubPointerUp}>
              <div className="vm-track-line" />
              {selection}
              {timeline}
            </div>
          )}

          <div className="vm-row">
            {marks.length > 1 ? (
              <div className="vm-switcher" data-video-markup-switcher="true">
                <button
                  type="button"
                  className="vm-switch-btn"
                  aria-label={isZh ? "上一处标记" : "Previous mark"}
                  title={isZh ? "上一处标记" : "Previous mark"}
                  onClick={() => stepMark(-1)}
                >
                  <ChevronLeft size={13} />
                </button>
                <span className="vm-switch-count">
                  {activeMarkIndex >= 0 ? activeMarkIndex + 1 : "–"}/{marks.length}
                </span>
                <button
                  type="button"
                  className="vm-switch-btn"
                  aria-label={isZh ? "下一处标记" : "Next mark"}
                  title={isZh ? "下一处标记" : "Next mark"}
                  onClick={() => stepMark(1)}
                >
                  <ChevronRight size={13} />
                </button>
              </div>
            ) : null}

            {activeMark ? (
              <>
                <span className="vm-timecode">{activeMark.timecode}</span>
                <button
                  type="button"
                  className="vm-rail-btn"
                  title={isZh ? "撤销上一笔 (⌘Z / 鼠标侧键)" : "Undo last stroke (⌘Z / Mouse Back)"}
                  aria-label={isZh ? "撤销" : "Undo"}
                  onClick={() => handleUndo()}
                >
                  <Undo2 size={14} />
                </button>
                <button
                  type="button"
                  className="vm-rail-btn vm-rail-btn-danger"
                  title={isZh ? "删除这帧标记" : "Delete mark"}
                  aria-label={isZh ? "删除标记" : "Delete mark"}
                  onClick={() => {
                    clearPendingNudge();
                    store.removeMark({
                      videoKey,
                      markId: activeMark.id,
                      adapter: props.adapter,
                      emptyLabel,
                      locale,
                    });
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </>
            ) : (
              <div className="vm-chips">
                {marks.map((mark) => (
                  <button
                    key={mark.id}
                    type="button"
                    className="vm-chip"
                    onClick={() => jumpToMark(mark)}
                  >
                    <span className="vm-chip-dot" />
                    <span>{mark.timecode}</span>
                  </button>
                ))}
              </div>
            )}

            <span className="vm-status" role="status">
              {selectClip ? (
                isZh ? "在进度条上拖动，选取片段" : "Drag on the timeline to select a clip"
              ) : failed ? (
                <button type="button" className="vm-retry" onClick={() => store.retrySync(context)}>
                  {isZh ? "同步失败 · 重试" : "Sync failed · Retry"}
                </button>
              ) : capturing || pending ? (
                isZh ? "同步中…" : "Syncing…"
              ) : storageFailed ? (
                isZh ? "未保存本地副本" : "Local save failed"
              ) : statusNotice ? (
                statusNotice
              ) : marks.some(m => m.syncState === "local") ? (
                isZh ? `已标记 ${marks.length} 处` : `${marks.length} marked`
              ) : marks.length > 0 ? (
                <>
                  <Check size={12} />
                  <span>{isZh ? `已同步 ${marks.length} 处` : `Synced ${marks.length}`}</span>
                </>
              ) : null}
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
