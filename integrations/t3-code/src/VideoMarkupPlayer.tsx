import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  CheckIcon,
  CornerDownLeftIcon,
  MessageSquarePlusIcon,
  ScissorsIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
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
import {
  isVideoMarkupEnabled,
  captureMediaFrame,
  captureMediaFrameAsync,
  type CapturedMediaFrame,
} from "./frameCapture";
import {
  addVideoMarkupFrame,
  addVideoMarkupStroke,
  ensureVideoMarkupLoaded,
  addVideoMarkupRange,
  beginVideoMarkupCapture,
  updateVideoMarkupStroke,
  redoVideoMarkupStroke,
  retryVideoMarkupSync,
  buildVideoMarkupKey,
  drawMarkupStrokes,
  findMarkNearTime,
  getVideoMarks,
  nudgeVideoMarkupFrame,
  removeVideoMarkupMark,
  setVideoMarkupNote,
  undoVideoMarkupStroke,
  useVideoMarks,
  type FreehandStroke,
  type MarkupPoint,
  type VideoMarkupMark,
} from "./videoMarkupStore";
import { vmText } from "./videoMarkupLocale";
import {
  watchVideoTiming,
  getVideoFrameTime,
  prepareVideoTiming,
  stepVideoFrame,
  seekVideoFrame,
  captureVideoRange,
} from "./videoMarkupTiming";
import { cn } from "../../lib/utils";

const DRAG_THRESHOLD_PX = 6;
const COARSE_STEP_SEC = 0.25;
const NUDGE_DEBOUNCE_MS = 120;
const PLAYBACK_RATES = [1, 1.25, 1.5, 2] as const;
const HINT_STORAGE_KEY = "t3-video-markup-hint-seen-v2";

interface NoteEditor {
  readonly key: string;
  readonly markId?: string;
  readonly strokeId?: string | undefined;
  readonly pendingStroke?: FreehandStroke | undefined;
  readonly pendingClip?: boolean;
  readonly text?: string;
}

interface PendingCapture {
  readonly key: string;
  readonly controller: AbortController;
  readonly done: () => void;
  text: string;
  resume: boolean;
}

interface ContentRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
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

function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

async function waitForSeekSettled(video: HTMLVideoElement): Promise<boolean> {
  if (!video.seeking) return true;
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve(!video.seeking);
    };
    const timer = window.setTimeout(done, 3000);
    video.addEventListener("seeked", done, { once: true });
  });
}

type StrokeHit = {
  readonly stroke: FreehandStroke;
  readonly cursor: "move" | "nwse-resize" | "nesw-resize" | "pointer";
  readonly fixed?: MarkupPoint;
};

function corners(stroke: FreehandStroke) {
  const a = stroke.points[0]!;
  const b = stroke.points[stroke.points.length - 1]!;
  return [a, { x: a.x, y: b.y }, b, { x: b.x, y: a.y }];
}

function hitTest(
  strokes: readonly FreehandStroke[],
  point: MarkupPoint,
  rect: ContentRect,
): StrokeHit | undefined {
  const { width, height } = rect;
  if (!width || !height) return;
  const near = (pt: MarkupPoint) =>
    Math.hypot((pt.x - point.x) * width, (pt.y - point.y) * height) <= 9;
  let inside: StrokeHit | undefined;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const stroke = strokes[i]!;
    if (stroke.kind === "freehand") {
      if (stroke.points.some(near)) return { stroke, cursor: "pointer" };
      continue;
    }
    const pts = corners(stroke);
    const index = pts.findIndex(near);
    if (index !== -1) {
      const fixed = pts[(index + 2) % 4]!;
      const hit = pts[index]!;
      const diagonal = (hit.x - fixed.x) * (hit.y - fixed.y) > 0;
      return { stroke, fixed, cursor: diagonal ? "nwse-resize" : "nesw-resize" };
    }
    const a = pts[0]!;
    const b = pts[2]!;
    if ((point.x - a.x) * (point.x - b.x) <= 0 && (point.y - a.y) * (point.y - b.y) <= 0) {
      inside ??= { stroke, cursor: "move" };
    }
  }
  return inside;
}

function editBox(hit: StrokeHit, start: MarkupPoint, pt: MarkupPoint): FreehandStroke {
  if (hit.fixed) return { ...hit.stroke, points: [hit.fixed, pt] };
  const a = hit.stroke.points[0]!;
  const b = hit.stroke.points[hit.stroke.points.length - 1]!;
  const dx = Math.max(-Math.min(a.x, b.x), Math.min(1 - Math.max(a.x, b.x), pt.x - start.x));
  const dy = Math.max(-Math.min(a.y, b.y), Math.min(1 - Math.max(a.y, b.y), pt.y - start.y));
  return { ...hit.stroke, points: [a, b].map(({ x, y }) => ({ x: x + dx, y: y + dy })) };
}

// Anchor to the selection, never to the moving pointer or the length of the note.
// If every side would cover the selection or controls, use the rail below the video.
function notePosition(stroke: FreehandStroke, rect: ContentRect, externalControls: boolean) {
  let left = 1,
    top = 1,
    right = 0,
    bottom = 0;
  for (const point of stroke.points) {
    left = Math.min(left, point.x);
    top = Math.min(top, point.y);
    right = Math.max(right, point.x);
    bottom = Math.max(bottom, point.y);
  }
  const x1 = rect.left + rect.width * left;
  const x2 = rect.left + rect.width * right;
  const y1 = rect.top + rect.height * top;
  const y2 = rect.top + rect.height * bottom;
  const width = Math.min(252, Math.max(168, rect.width * 0.49));
  const height = 38;
  const gap = 12;
  const maxX = rect.left * 2 + rect.width - width - 8;
  const maxY = rect.top * 2 + rect.height - height - (externalControls ? 8 : 42);
  const x = Math.min(maxX, Math.max(8, x1));
  const y = Math.min(maxY, Math.max(42, (y1 + y2 - height) / 2));
  const positions = [
    { left: x2 + gap, top: y },
    { left: x1 - width - gap, top: y },
    { left: x, top: y2 + gap },
    { left: x, top: y1 - height - gap },
  ];
  const position = positions.find(
    (p) => p.left >= 8 && p.left <= maxX && p.top >= 42 && p.top <= maxY,
  );
  return position && { ...position, width, height };
}

function MarkPreview({ mark, left }: { mark: VideoMarkupMark; left: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const frame = mark.rangeFrames?.[1] ?? mark.baseFrame;
  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, frame.width, frame.height);
    drawMarkupStrokes(ctx, mark.strokes, frame.width, frame.height);
  }, [frame, mark.strokes]);
  return (
    <div
      data-video-preview=""
      className="pointer-events-none absolute bottom-full z-30 mb-1 w-36 overflow-hidden rounded-lg border border-white/15 bg-zinc-950 text-left text-white shadow-lg"
      style={{ left: `${left}%`, transform: `translateX(-${left}%)` }}
    >
      <div className="relative">
        <img className="max-h-24 w-full object-contain" src={frame.dataUrl} alt="" />
        <canvas
          ref={canvas}
          width={frame.width}
          height={frame.height}
          className="absolute inset-0 size-full object-contain"
        />
      </div>
      <div className="px-2 py-1.5 text-[11px]">
        <div className="font-mono text-zinc-300">{mark.timecode}</div>
        {mark.note && <div className="line-clamp-3 break-words">{mark.note}</div>}
      </div>
    </div>
  );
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
  readonly initialMarkId?: string | undefined;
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
  const surfaceRef = useRef<HTMLDivElement>(null);
  const [editor, setEditor] = useState<NoteEditor | null>(
    props.initialMarkId ? { key: props.initialMarkId, markId: props.initialMarkId } : null,
  );
  const pristine = useRef(false);
  const pending = useRef<PendingCapture | null>(null);
  const [selectingClip, setSelectingClip] = useState(false);
  const [hoveredStrokeId, hoverStroke] = useState<string>();
  const [previewId, setPreviewId] = useState<string>();
  const [chosenMarkId, setChosenMarkId] = useState(props.initialMarkId);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const scrubRef = useRef<{ pointerId: number; from: number; range: boolean } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const cancelCapture = useCallback(() => {
    const task = pending.current;
    if (!task) return;
    pending.current = null;
    task.controller.abort();
    task.done();
    setRange(null);
    setCapturing(false);
    setEditor(null);
  }, []);
  const frameStepQueue = useRef(Promise.resolve());
  const stepId = useRef(0);

  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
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
  const [playbackRate, setPlaybackRate] = useState<number>(1);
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
    kind: "box" | "freehand";
    drawing: boolean;
    hit: StrokeHit | undefined;
    markId: string | undefined;
  } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const nudgeTimerRef = useRef<number | null>(null);
  const pendingNudgeRef = useRef<{ markId: string; done: () => void } | null>(null);
  const clearNudge = useCallback(() => {
    if (nudgeTimerRef.current !== null) window.clearTimeout(nudgeTimerRef.current);
    pendingNudgeRef.current?.done();
    pendingNudgeRef.current = null;
  }, []);

  const flashNotice = useCallback((text: string) => {
    setStatusNotice(text);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(
    () => () => {
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
      clearNudge();
      cancelCapture();
      stepId.current++;
    },
    [clearNudge, cancelCapture, videoKey, props.threadKey],
  );

  // Locate the underlying <video> rendered by MediaVideoPlayer and track its geometry + playback.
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

  useEffect(() => {
    if (!videoEl) return;
    const updateMetrics = () => {
      setContentRect(getVideoContentRect(videoEl));
      if (Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
        setDuration(videoEl.duration);
      }
    };
    const onTime = () =>
      setCurrentTime(videoEl.paused ? getVideoFrameTime(videoEl) : videoEl.currentTime);
    const unwatch = enabled ? watchVideoTiming(videoEl, onTime) : undefined;
    const onPlay = () => {
      if (videoEl.paused) return;
      cancelCapture();
      clearNudge();
      stepId.current++;
      setIsPlaying(true);
      setEditor(null);
      setSelectingClip(false);
      setChosenMarkId(undefined);
      hoverStroke(undefined);
    };
    const onPause = () => {
      setIsPlaying(false);
      onTime();
    };
    const onVolume = () => setIsMuted(videoEl.muted || videoEl.volume === 0);
    const onRate = () => setPlaybackRate(videoEl.playbackRate || 1);

    updateMetrics();
    onTime();
    setIsPlaying(!videoEl.paused && !videoEl.ended);
    setIsMuted(videoEl.muted || videoEl.volume === 0);
    setPlaybackRate(videoEl.playbackRate || 1);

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

    const resizeObserver =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateMetrics) : null;
    resizeObserver?.observe(videoEl);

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
      resizeObserver?.disconnect();
      unwatch?.();
    };
  }, [videoEl, enabled, clearNudge, cancelCapture]);

  useEffect(() => {
    const initial = props.initialTime;
    if (!enabled || !videoEl || initial == null || initial < 0 || props.autoPlay) return;
    // The native preview clamps the last 50ms. A review link can target any frame.
    const seek = () => seekVideoFrame(videoEl, initial);
    if (videoEl.readyState >= 1) seek();
    else videoEl.addEventListener("loadedmetadata", seek, { once: true });
    return () => videoEl.removeEventListener("loadedmetadata", seek);
  }, [videoEl, props.initialTime, props.autoPlay, enabled]);

  const chosen = marks.find((mark) => mark.id === chosenMarkId);
  const activeMark = isPlaying
    ? null
    : chosen &&
        currentTime >= chosen.time - 0.001 &&
        currentTime <= (chosen.endTime ?? chosen.time) + 0.001
      ? chosen
      : findMarkNearTime(marks, currentTime);
  const editing = editor && !isDrawing && (!editor.markId || activeMark?.id === editor.markId);
  const activeStroke =
    editor && !editor.markId
      ? editor.pendingStroke
      : (activeMark?.strokes.find((s) => s.id === editor?.strokeId) ??
        (activeMark?.frameNote === undefined ? activeMark?.strokes.at(-1) : undefined));
  const openNote = useCallback((markId: string, strokeId?: string) => {
    setSelectingClip(false);
    pristine.current = false;
    setEditor({ key: crypto.randomUUID(), markId, strokeId });
  }, []);

  const activeMarkIndex = activeMark ? marks.findIndex((m) => m.id === activeMark.id) : -1;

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

      const strokes = [...(activeMark?.strokes ?? [])];
      if (extraStroke) {
        const i = strokes.findIndex((s) => s.id === extraStroke.id);
        if (i === -1) strokes.push(extraStroke);
        else strokes[i] = extraStroke;
      }
      if (!strokes.length) return;
      drawMarkupStrokes(ctx, strokes, w, h);
      const highlighted = strokes.find(
        (stroke) => stroke.id === (extraStroke?.id ?? hoveredStrokeId),
      );
      if (!highlighted || highlighted.kind === "freehand") return;
      ctx.fillStyle = "white";
      ctx.strokeStyle = "#cf231e";
      ctx.lineWidth = 1.5;
      for (const pt of corners(highlighted)) {
        ctx.beginPath();
        ctx.arc(pt.x * w, pt.y * h, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    },
    [activeMark, contentRect.height, contentRect.width, hoveredStrokeId],
  );

  useEffect(() => {
    paintCanvas(liveStrokeRef.current ?? editor?.pendingStroke ?? null);
  }, [paintCanvas, marks, currentTime, isPlaying, isDrawing, editor?.pendingStroke]);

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
    const playerContainer = rootRef.current?.querySelector<HTMLElement>(
      "[data-media-video-player]",
    );
    if (!playerContainer) return null;
    const sync = captureMediaFrame(playerContainer);
    if (sync) return sync;
    return captureMediaFrameAsync(playerContainer, {
      readFile: props.readMediaFile,
    });
  }, [mediaName, props.readMediaFile]);

  const handleUndo = useCallback(
    (redo = false) => {
      clearNudge();
      stepId.current++;
      if (pending.current) {
        if (document.activeElement === noteInputRef.current) {
          surfaceRef.current?.focus({ preventScroll: true });
        }
        cancelCapture();
        return true;
      }
      if (selectingClip || scrubRef.current?.range) {
        setSelectingClip(false);
        scrubRef.current = null;
        setRange(null);
        return true;
      }
      if (liveStrokeRef.current) {
        liveStrokeRef.current = null;
        gestureRef.current = null;
        setIsDrawing(false);
        paintCanvas(null);
        return true;
      }
      const scope = { threadKey: props.threadKey, videoKey };
      const result = redo
        ? redoVideoMarkupStroke(scope)
        : undoVideoMarkupStroke({ ...scope, preferredMarkId: activeMark?.id });
      if (!result) return false;
      if (document.activeElement === noteInputRef.current) {
        surfaceRef.current?.focus({ preventScroll: true });
      }
      setEditor(null);
      if (isPlaying || redo) {
        flashNotice(
          redo
            ? vmText(`已重做 ${result.undoneTimecode}`, `Redone · ${result.undoneTimecode}`)
            : vmText(`已撤销 ${result.undoneTimecode}`, `Undone · ${result.undoneTimecode}`),
        );
      }
      return true;
    },
    [
      activeMark?.id,
      selectingClip,
      cancelCapture,
      clearNudge,
      flashNotice,
      isPlaying,
      paintCanvas,
      props.threadKey,
      videoKey,
    ],
  );

  // Serialize step requests until the frame index is ready. Only retiming a mark needs a PNG.
  const handleNudgeFrame = useCallback(
    (direction: -1 | 1, coarse: boolean, retime: boolean) => {
      if (!videoEl?.paused || capturing) return;
      const movingId = retime
        ? (pendingNudgeRef.current?.markId ??
          (activeMark?.endTime == null ? activeMark?.id : undefined))
        : undefined;
      if (retime && !movingId) return;
      if (!retime) clearNudge();
      const token = stepId.current;
      frameStepQueue.current = frameStepQueue.current
        .then(async () => {
          if (token !== stepId.current) return;
          const from = videoEl.currentTime;
          const next = coarse
            ? Math.max(0, Math.min(videoEl.duration, from + direction * COARSE_STEP_SEC))
            : await stepVideoFrame(videoEl, direction, from);
          if (token !== stepId.current || !videoEl.paused || !Number.isFinite(next)) return;
          const time = getVideoFrameTime(videoEl, next);
          if (
            movingId &&
            marks.some(
              (m) => m.id !== movingId && m.endTime == null && Math.abs(m.time - time) <= 0.001,
            )
          ) {
            flashNotice(vmText("这一帧已有标记", "This frame is already marked"));
            return;
          }
          setChosenMarkId(undefined);
          setEditor(null);
          seekVideoFrame(videoEl, time);
          setCurrentTime(time);
          if (!movingId) return;
          const pending = { markId: movingId, done: beginVideoMarkupCapture(props.threadKey) };
          clearNudge();
          pendingNudgeRef.current = pending;
          nudgeTimerRef.current = window.setTimeout(async () => {
            try {
              if (!(await waitForSeekSettled(videoEl)) || pendingNudgeRef.current !== pending)
                return;
              if (!videoEl.paused || Math.abs(getVideoFrameTime(videoEl) - time) > 0.001) return;
              const frame = await captureCurrentBaseFrame();
              if (pendingNudgeRef.current !== pending) return;
              if (!frame) throw new Error("No frame");
              nudgeVideoMarkupFrame({
                threadKey: props.threadKey,
                videoKey,
                markId: movingId,
                time: getVideoFrameTime(videoEl),
                baseFrame: frame,
              });
            } catch {
              flashNotice(vmText("无法更新这一帧", "Could not update frame"));
            } finally {
              if (pendingNudgeRef.current === pending) clearNudge();
            }
          }, NUDGE_DEBOUNCE_MS);
        })
        .catch(() => flashNotice(vmText("无法定位下一帧", "Could not step to frame")));
    },
    [
      activeMark,
      capturing,
      marks,
      clearNudge,
      captureCurrentBaseFrame,
      props.threadKey,
      videoEl,
      videoKey,
      flashNotice,
    ],
  );

  const togglePlayPause = useCallback(() => {
    if (!videoEl) return;
    if (videoEl.paused || videoEl.ended) void videoEl.play().catch(() => {});
    else videoEl.pause();
  }, [videoEl]);

  const toggleMute = useCallback(() => {
    if (!videoEl) return;
    videoEl.muted = !videoEl.muted;
    setIsMuted(videoEl.muted);
  }, [videoEl]);

  const cyclePlaybackRate = useCallback(() => {
    if (!videoEl) return;
    const currentIdx = PLAYBACK_RATES.findIndex((r) => Math.abs(r - playbackRate) < 0.05);
    const nextRate = PLAYBACK_RATES[(currentIdx + 1) % PLAYBACK_RATES.length] ?? 1;
    videoEl.playbackRate = nextRate;
    setPlaybackRate(nextRate);
  }, [playbackRate, videoEl]);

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
    const onFullscreenChange = () => {
      const root = rootRef.current;
      const active = root !== null && document.fullscreenElement === root;
      setIsFullscreen(active);
      if (videoEl) {
        requestAnimationFrame(() => setContentRect(getVideoContentRect(videoEl)));
      }
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, [videoEl]);

  // Mouse side Back/Forward capture + keyboard undo / frame-nudge / fullscreen.
  useEffect(() => {
    if (!enabled) return;
    const isActiveScope = () => {
      if (props.mode === "expanded" || isFullscreen || isDrawing) return true;
      return isHovered && !rootRef.current?.closest("[inert]");
    };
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
      if (e.key === "Shift" && isHovered && !e.metaKey && !e.ctrlKey) setShiftHeld(true);
      const target = e.target;
      const owner = target instanceof Element ? target.closest("[data-markup-player]") : null;
      if (owner ? owner !== rootRef.current : !isActiveScope()) return;
      const isEditable =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable);
      // A cleared text field must keep its own undo history, even if it is empty now.
      const undoNewMark =
        !e.shiftKey &&
        pristine.current &&
        target instanceof HTMLInputElement &&
        target === noteInputRef.current &&
        !target.value;
      if (isEditable && !undoNewMark) return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (handleUndo(e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (isEditable) return;
      if (e.key === "Escape" && selectingClip) {
        e.preventDefault();
        e.stopPropagation();
        setSelectingClip(false);
        return;
      }
      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        toggleFullscreen();
        return;
      }
      if (e.ctrlKey || e.metaKey) return;
      if (
        e.key === " " &&
        videoEl &&
        target !== videoEl &&
        !(target instanceof HTMLButtonElement)
      ) {
        e.preventDefault();
        e.stopPropagation();
        togglePlayPause();
        return;
      }
      if (!isPlaying && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        e.stopPropagation();
        handleNudgeFrame(e.key === "ArrowLeft" ? -1 : 1, e.shiftKey, e.altKey);
        return;
      }
      if (!isPlaying && activeMark && e.key === "Enter" && !(target instanceof HTMLButtonElement)) {
        e.preventDefault();
        e.stopPropagation();
        openNote(activeMark.id, activeStroke?.id);
      }
    };

    const clearShift = () => setShiftHeld(false);
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Shift") clearShift();
    };
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", clearShift);
    window.addEventListener("mousedown", swallowThumb, true);
    window.addEventListener("mouseup", onThumbUp, true);
    window.addEventListener("auxclick", swallowThumb, true);
    window.addEventListener("pointerdown", swallowThumb, true);
    window.addEventListener("pointerup", swallowThumb, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", clearShift);
      window.removeEventListener("mousedown", swallowThumb, true);
      window.removeEventListener("mouseup", onThumbUp, true);
      window.removeEventListener("auxclick", swallowThumb, true);
      window.removeEventListener("pointerdown", swallowThumb, true);
      window.removeEventListener("pointerup", swallowThumb, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [
    activeMark,
    activeStroke,
    openNote,
    selectingClip,
    enabled,
    handleNudgeFrame,
    handleUndo,
    isDrawing,
    isFullscreen,
    isHovered,
    isPlaying,
    props.mode,
    toggleFullscreen,
    togglePlayPause,
    videoEl,
  ]);

  const onGesturePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0 || !videoEl || capturing || gestureRef.current) return;
    event.preventDefault();
    clearNudge();
    stepId.current++;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      /* Synthetic pointer events have no capturable pointer. */
    }
    const startPt = toNormalized(event.clientX, event.clientY, videoEl);
    gestureRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPt,
      pressTime: getVideoFrameTime(videoEl),
      hit:
        !event.shiftKey && activeMark
          ? hitTest(activeMark.strokes, startPt, contentRect)
          : undefined,
      markId: activeMark?.id,
      wasPlaying: !videoEl.paused && !videoEl.ended,
      kind: event.shiftKey ? "freehand" : "box",
      drawing: false,
    };
  };

  const onGesturePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    if (!videoEl) return;
    const pt = toNormalized(event.clientX, event.clientY, videoEl);
    if (!g) {
      const hit =
        !event.shiftKey && activeMark ? hitTest(activeMark.strokes, pt, contentRect) : undefined;
      hoverStroke(hit?.stroke.id);
      event.currentTarget.style.cursor = hit?.cursor ?? (event.shiftKey ? "crosshair" : "");
      return;
    }
    if (g.pointerId !== event.pointerId) return;

    if (!g.drawing) {
      const distPx = Math.hypot(event.clientX - g.startClientX, event.clientY - g.startClientY);
      if (distPx < DRAG_THRESHOLD_PX) return;
      g.drawing = true;
      event.currentTarget.focus({ preventScroll: true });
      setEditor(null);
      setSelectingClip(false);
      setIsDrawing(true);
      if (showHint) {
        setShowHint(false);
        markHintSeen();
      }
      if (g.hit && g.hit.cursor !== "pointer") {
        liveStrokeRef.current = editBox(g.hit, g.startPt, pt);
        paintCanvas(liveStrokeRef.current);
        return;
      }
      videoEl.pause();
      if (g.wasPlaying && Math.abs(videoEl.currentTime - g.pressTime) > 0.001) {
        try {
          seekVideoFrame(videoEl, g.pressTime);
        } catch {
          /* Keep current frame if seek is rejected. */
        }
      }
      setCurrentTime(g.pressTime);
      liveStrokeRef.current = {
        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: g.kind,
        points: [g.startPt, pt],
      };
      paintCanvas(liveStrokeRef.current);
      return;
    }

    const stroke = liveStrokeRef.current;
    if (!stroke) return;
    if (g.hit && g.hit.cursor !== "pointer") {
      liveStrokeRef.current = editBox(g.hit, g.startPt, pt);
    } else if (g.kind === "freehand") {
      const prev = stroke.points[stroke.points.length - 1]!;
      if (Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.0025) return;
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
      if (cancelled) return;
      if (g.hit && g.markId) {
        openNote(g.markId, g.hit.stroke.id);
      } else {
        togglePlayPause();
      }
      return;
    }

    const completedStroke = liveStrokeRef.current;
    liveStrokeRef.current = null;
    setIsDrawing(false);

    if (cancelled || !completedStroke || completedStroke.points.length < 2 || !videoEl) {
      paintCanvas(null);
      return;
    }

    if (completedStroke.kind !== "freehand") {
      const [a, b] = completedStroke.points;
      if (
        !a ||
        !b ||
        Math.abs(a.x - b.x) * contentRect.width < 2 ||
        Math.abs(a.y - b.y) * contentRect.height < 2
      ) {
        paintCanvas(null);
        return;
      }
    }
    const scope = { threadKey: props.threadKey, videoKey };
    if (g.hit && g.hit.cursor !== "pointer" && g.markId) {
      updateVideoMarkupStroke({ ...scope, markId: g.markId, stroke: completedStroke });
      openNote(g.markId, completedStroke.id);
      return;
    }
    await captureNote(completedStroke, g.markId);
  };

  // Start the input in the pointer event. Keep its DOM identity through capture
  // so typing, IME composition and native text undo survive slow frame indexing.
  const beginNote = (stroke?: FreehandStroke, clip = false) => {
    const task: PendingCapture = {
      key: crypto.randomUUID(),
      controller: new AbortController(),
      done: beginVideoMarkupCapture(props.threadKey),
      text: "",
      resume: false,
    };
    pending.current = task;
    pristine.current = true;
    setEditor({ key: task.key, pendingStroke: stroke, pendingClip: clip, text: "" });
    setCapturing(true);
    return task;
  };

  const completeNote = (task: PendingCapture, mark: VideoMarkupMark, strokeId?: string) => {
    if (pending.current !== task) return;
    pending.current = null;
    const scope = { threadKey: props.threadKey, videoKey, markId: mark.id };
    if (task.text) {
      const prior = strokeId ? "" : (mark.frameNote ?? mark.note);
      setVideoMarkupNote({
        ...scope,
        strokeId,
        note: prior ? prior + " · " + task.text : task.text,
      });
    }
    setCapturing(false);
    setRange(null);
    setChosenMarkId(mark.id);
    setCurrentTime(mark.time);
    setIsPlaying(false);
    if (task.resume) {
      void videoEl?.play().catch(() => {});
    } else {
      setEditor({ key: task.key, markId: mark.id, strokeId });
    }
  };

  const captureNote = async (stroke?: FreehandStroke, selectedMarkId?: string) => {
    if (!videoEl || capturing) return;
    if (!stroke && activeMark?.frameNote !== undefined) {
      openNote(activeMark.id);
      return;
    }
    clearNudge();
    stepId.current++;
    videoEl.pause();
    const task = beginNote(stroke);
    try {
      if (!(await waitForSeekSettled(videoEl))) throw new Error("Seek timed out");
      if (pending.current !== task || !videoEl.paused) return;
      const at = videoEl.currentTime;
      const baseFrame = await captureCurrentBaseFrame();
      if (!baseFrame) throw new Error("No frame");
      await Promise.all([
        prepareVideoTiming(videoEl),
        props.threadKey && ensureVideoMarkupLoaded(props.threadKey),
      ]);
      if (pending.current !== task || !videoEl.paused || Math.abs(videoEl.currentTime - at) > 0.001)
        return;
      const frameTime = getVideoFrameTime(videoEl, at);
      const input = {
        threadKey: props.threadKey,
        videoKey,
        mediaName,
        time: frameTime,
        selectedMarkId,
        baseFrame,
        onAttachFallback: props.onAttachFallback,
      };
      const before = getVideoMarks(props.threadKey, videoKey);
      const mark = stroke ? addVideoMarkupStroke({ ...input, stroke }) : addVideoMarkupFrame(input);
      if (!stroke && before.some((m) => m.id === mark.id && m.frameNote !== undefined)) {
        pristine.current = false;
      }
      completeNote(task, mark, stroke?.id);
    } catch {
      if (pending.current === task)
        flashNotice(vmText("无法截取此帧，请重试", "Could not capture frame. Try again."));
    } finally {
      if (pending.current === task) cancelCapture();
      task.done();
    }
  };

  const jumpToMark = useCallback(
    (mark: VideoMarkupMark, strokeId?: string) => {
      if (!videoEl) return;
      cancelCapture();
      clearNudge();
      stepId.current++;
      videoEl.pause();
      seekVideoFrame(videoEl, mark.time, "mark");
      setChosenMarkId(mark.id);
      openNote(mark.id, strokeId);
      setCurrentTime(mark.time);
      setIsPlaying(false);
    },
    [videoEl, clearNudge, openNote, cancelCapture],
  );

  useEffect(() => {
    if (!enabled || !videoEl) return;
    const onJump = (e: Event) => {
      const detail = (
        e as CustomEvent<{ threadKey: string; videoKey: string; markId: string; strokeId?: string }>
      ).detail;
      if (!detail || detail.threadKey !== props.threadKey || detail.videoKey !== videoKey) return;
      const mark = marks.find((m) => m.id === detail.markId);
      if (!mark) return;
      e.preventDefault();
      jumpToMark(mark, detail.strokeId);
      if (props.mode === "inline")
        rootRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    window.addEventListener("video-markup-jump", onJump);
    return () => window.removeEventListener("video-markup-jump", onJump);
  }, [videoKey, videoEl, props.mode, props.threadKey, marks, jumpToMark, enabled]);

  const stepMark = (delta: -1 | 1) => {
    if (marks.length === 0) return;
    const baseIdx = activeMarkIndex === -1 ? (delta > 0 ? -1 : 0) : activeMarkIndex;
    const nextIdx = (baseIdx + delta + marks.length) % marks.length;
    jumpToMark(marks[nextIdx]!);
  };

  const isExpanded = props.mode === "expanded" || isFullscreen;
  const useExternalControls = enabled && isExpanded;
  const compactActions = contentRect.left * 2 + contentRect.width < 274;
  const showRangeOverlay =
    !isExpanded && marks.length === 0 && !isDrawing && (shiftHeld || selectingClip || !!range);
  const preview = marks.find((m) => m.id === previewId);
  const failed = marks.filter((m) => m.syncStatus === "error");
  const syncing = capturing || marks.some((m) => m.syncStatus === "pending");

  const commitRange = async (from: number, to: number) => {
    if (!videoEl || pending.current) return;
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    const task = beginNote(undefined, true);
    const { controller } = task;
    try {
      const [frames] = await Promise.all([
        captureVideoRange(videoEl, start, end, controller.signal),
        props.threadKey && ensureVideoMarkupLoaded(props.threadKey),
      ]);
      if (controller.signal.aborted) return;
      if (frames[0].time === frames[1].time || frames[1].time === frames[2].time) {
        flashNotice(vmText("请选取更长的片段", "Select a longer clip"));
        return;
      }
      const before = getVideoMarks(props.threadKey, videoKey);
      const mark = addVideoMarkupRange({
        threadKey: props.threadKey,
        videoKey,
        mediaName,
        time: frames[0].time,
        endTime: frames[2].time,
        frames,
        onAttachFallback: props.onAttachFallback,
      });
      if (before.some((m) => m.id === mark.id)) pristine.current = false;
      seekVideoFrame(videoEl, mark.time, "mark");
      completeNote(task, mark);
    } catch {
      if (!controller.signal.aborted)
        flashNotice(vmText("片段截图失败，请重试", "Could not capture clip. Try again."));
    } finally {
      if (pending.current === task) cancelCapture();
      task.done();
    }
  };

  const pointerTime = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return duration * Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || 1)));
  };

  const scrub = (e: React.PointerEvent<HTMLDivElement>) => {
    const pointer = scrubRef.current;
    if (!videoEl || !pointer || pointer.pointerId !== e.pointerId) return;
    const time = pointerTime(e);
    if (pointer.range) {
      setRange({ start: Math.min(time, pointer.from), end: Math.max(time, pointer.from) });
    } else {
      videoEl.currentTime = time;
      setCurrentTime(getVideoFrameTime(videoEl, time));
    }
  };

  const pct = (time: number) =>
    duration > 0 ? Math.max(0, Math.min(100, (time / duration) * 100)) : 0;
  const timeline = (
    <div
      role="slider"
      aria-label={vmText("视频进度", "Video timeline")}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(currentTime)}
      aria-valuetext={formatShortTime(currentTime)}
      title={vmText(
        "按住 Shift 拖动选择片段 · ← → 逐帧",
        "Shift + drag to mark a clip · ← → step frame",
      )}
      tabIndex={0}
      onPointerDown={(e) => {
        if (!videoEl || e.button !== 0 || capturing || duration <= 0 || scrubRef.current) return;
        e.preventDefault();
        clearNudge();
        stepId.current++;
        setChosenMarkId(undefined);
        setPreviewId(undefined);
        e.currentTarget.focus({ preventScroll: true });
        setEditor(null);
        const selectRange = selectingClip || e.shiftKey;
        if (selectRange) videoEl.pause();
        scrubRef.current = { pointerId: e.pointerId, range: selectRange, from: pointerTime(e) };
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* A synthetic test pointer cannot be captured. */
        }
        scrub(e);
      }}
      onPointerMove={scrub}
      onPointerUp={(e) => {
        const pointer = scrubRef.current;
        if (!pointer || e.pointerId !== pointer.pointerId) return;
        scrub(e);
        scrubRef.current = null;
        if (!pointer.range) return;
        const to = pointerTime(e);
        if (Math.abs(to - pointer.from) < 0.001) setRange(null);
        else {
          setSelectingClip(false);
          void commitRange(pointer.from, to);
        }
      }}
      onLostPointerCapture={() => {
        if (!scrubRef.current) return;
        scrubRef.current = null;
        setRange(null);
      }}
      onPointerCancel={() => {
        scrubRef.current = null;
        setRange(null);
      }}
      className={cn(
        "relative flex h-5 min-h-5 min-w-0 flex-1 touch-none items-center select-none",
        shiftHeld || selectingClip || range ? "cursor-crosshair" : "cursor-pointer",
      )}
    >
      <div
        className={cn(
          "h-1 w-full overflow-hidden rounded-full",
          isExpanded || showRangeOverlay ? "bg-white/20" : "bg-muted",
        )}
      >
        <div
          className={cn(
            "h-full",
            isExpanded || showRangeOverlay ? "bg-white/75" : "bg-muted-foreground/50",
          )}
          style={{ width: `${pct(currentTime)}%` }}
        />
      </div>
      {useExternalControls && (
        <div
          className="pointer-events-none absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white shadow"
          style={{ left: `${pct(currentTime)}%` }}
        />
      )}
      {duration > 0 &&
        marks.map((mark) => {
          const current = activeMark?.id === mark.id;
          const start = pct(mark.time);
          const clip = mark.endTime !== undefined;
          return (
            <button
              key={mark.id}
              type="button"
              aria-label={vmText(`跳到批注 ${mark.timecode}`, `Jump to mark at ${mark.timecode}`)}
              onPointerEnter={() => {
                if (!scrubRef.current) setPreviewId(mark.id);
              }}
              onPointerLeave={() => setPreviewId(undefined)}
              onFocus={() => setPreviewId(mark.id)}
              onBlur={() => setPreviewId(undefined)}
              onPointerDown={(e) => {
                if (!e.shiftKey && !selectingClip) e.stopPropagation();
              }}
              onClick={(e) => {
                e.stopPropagation();
                if (!e.shiftKey && !selectingClip && !pending.current) jumpToMark(mark);
              }}
              style={{
                left: `${start}%`,
                width: mark.endTime !== undefined ? `${pct(mark.endTime) - start}%` : undefined,
              }}
              className={cn(
                "absolute top-1/2 h-2.5 -translate-y-1/2 cursor-pointer rounded-full bg-[#ff3b30]",
                clip ? "min-w-1 opacity-70" : "z-10 w-2.5 -translate-x-1/2",
                current ? "ring-2 ring-current" : "hover:ring-2 hover:ring-current",
              )}
            />
          );
        })}
      {range ? (
        <>
          <span
            data-video-range=""
            className="pointer-events-none absolute h-3 min-w-1 rounded-sm border-x-2 border-white bg-red-500/90 shadow"
            style={{ left: `${pct(range.start)}%`, width: `${pct(range.end) - pct(range.start)}%` }}
          />
          <span className="pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 w-max -translate-x-1/2 rounded bg-zinc-950/95 px-2 py-1 font-mono text-[11px] text-white shadow">
            {formatShortTime(range.start)} – {formatShortTime(range.end)}
          </span>
        </>
      ) : preview ? (
        <MarkPreview mark={preview} left={pct(preview.time)} />
      ) : null}
    </div>
  );

  const position =
    editing && activeStroke
      ? notePosition(activeStroke, contentRect, useExternalControls)
      : undefined;
  const floating = !!position;
  useLayoutEffect(() => {
    if (editing) noteInputRef.current?.focus({ preventScroll: true });
  }, [editing, editor?.key, floating]);

  const finishNote = () => {
    setEditor(null);
    surfaceRef.current?.focus({ preventScroll: true });
    if (pending.current) pending.current.resume = true;
    else void videoEl?.play().catch(() => {});
  };
  const editorNode = editing ? (
    <div
      data-video-note-placement={position ? "floating" : "docked"}
      style={position}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "flex items-center gap-1 rounded-xl border p-1 shadow-sm transition-shadow",
        position
          ? "absolute z-30 border-white/25 bg-zinc-950/95 text-white shadow-lg shadow-black/25 backdrop-blur-lg"
          : cn(
              "min-w-40 flex-1",
              isExpanded
                ? "border-white/20 bg-black/35 text-white"
                : "border-border bg-background text-foreground",
            ),
      )}
    >
      <input
        key={editor.key}
        ref={noteInputRef}
        data-video-note=""
        aria-label={vmText("批注内容", "Markup note")}
        type="text"
        value={
          editor.text ??
          (activeStroke
            ? (activeStroke.note ?? "")
            : (activeMark?.frameNote ?? activeMark?.note ?? ""))
        }
        placeholder={
          editor.pendingClip || activeMark?.endTime !== undefined
            ? vmText("这段想怎么改？", "Add a clip note…")
            : activeStroke
              ? vmText("这里想怎么改？", "Add a note…")
              : vmText("这一帧想怎么改？", "Add a frame note…")
        }
        onChange={(e) => {
          pristine.current = false;
          const note = e.target.value;
          if (pending.current?.key === editor.key) {
            pending.current.text = note;
            setEditor({ ...editor, text: note });
          } else if (activeMark && editor.markId === activeMark.id) {
            setVideoMarkupNote({
              threadKey: props.threadKey,
              videoKey,
              markId: activeMark.id,
              strokeId: activeStroke?.id,
              note,
            });
          }
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            finishNote();
          } else if (e.key === "Escape") {
            e.preventDefault();
            cancelCapture();
            setEditor(null);
            surfaceRef.current?.focus({ preventScroll: true });
          }
        }}
        className="h-7 min-w-0 flex-1 bg-transparent px-1.5 text-left text-[13px] caret-red-500 outline-none placeholder:opacity-60"
      />
      <button
        type="button"
        title={vmText("记下并继续播放 (Enter)", "Keep watching (Enter)")}
        aria-label={vmText("记下并继续播放", "Keep watching")}
        onClick={finishNote}
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-current/10 transition hover:bg-current/20"
      >
        <CornerDownLeftIcon className="size-3.5" />
      </button>
    </div>
  ) : null;

  const overlayNodes: ReactNode = enabled ? (
    <>
      {/* Full-picture markup overlay */}
      <canvas
        ref={canvasRef}
        data-video-markup-canvas="true"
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

      {/* Transparent gesture surface: 100% full-frame in expanded/fullscreen, avoids native bottom bar in inline */}
      <div
        data-video-gesture-surface="true"
        ref={surfaceRef}
        onPointerLeave={(e) => {
          hoverStroke(undefined);
          e.currentTarget.style.cursor = "";
        }}
        onPointerDown={onGesturePointerDown}
        tabIndex={-1}
        onPointerMove={onGesturePointerMove}
        onPointerUp={(e) => void finishGesture(e, false)}
        onPointerCancel={(e) => void finishGesture(e, true)}
        className={cn(
          "absolute inset-x-0 top-0 z-10 touch-none select-none outline-none",
          useExternalControls ? "bottom-0" : "bottom-[40px]",
          isDrawing ? "cursor-crosshair" : "cursor-default",
        )}
      />

      {showRangeOverlay && duration > 0 && (
        <div className="absolute inset-x-0 bottom-0 z-20 flex h-10 items-center bg-zinc-950/95 px-3 text-white">
          {timeline}
        </div>
      )}

      {position ? editorNode : null}
      {!isDrawing && duration > 0 && (
        <div
          className={cn(
            "absolute top-2 left-2 z-20 flex items-center gap-1 transition-opacity",
            !selectingClip &&
              "pointer-events-none opacity-0 group-hover/markup-video:pointer-events-auto group-hover/markup-video:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
          )}
        >
          {!isPlaying && !selectingClip && (
            <button
              type="button"
              data-video-frame-note=""
              disabled={capturing}
              aria-label={vmText("批注此帧", "Comment on frame")}
              title={vmText("直接批注此帧，无需框选", "Comment on this frame without drawing")}
              className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-black/60 px-2 text-xs text-white backdrop-blur-md transition hover:bg-black/80"
              onClick={(e) => {
                e.stopPropagation();
                void captureNote(undefined, activeMark?.id);
              }}
            >
              <MessageSquarePlusIcon className="size-3.5" />
              {!compactActions && vmText("批注此帧", "Frame")}
            </button>
          )}
          <button
            type="button"
            data-video-select-clip=""
            disabled={capturing}
            aria-pressed={selectingClip}
            aria-label={
              selectingClip
                ? vmText("取消选择", "Cancel selection")
                : vmText("选片段", "Select clip")
            }
            title={vmText(
              "拖动进度条选择片段，也可以按住 Shift 拖动",
              "Drag the timeline to select a clip, or Shift + drag",
            )}
            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-black/60 px-2 text-xs text-white backdrop-blur-md transition hover:bg-black/80 aria-pressed:bg-white aria-pressed:text-black"
            onClick={(e) => {
              e.stopPropagation();
              videoEl?.pause();
              setEditor(null);
              setSelectingClip(!selectingClip);
            }}
          >
            <ScissorsIcon className="size-3.5" />
            {selectingClip
              ? vmText("取消", "Cancel")
              : !compactActions && vmText("选片段", "Select clip")}
          </button>
        </div>
      )}
      {selectingClip && !range && (
        <span className="pointer-events-none absolute inset-x-0 bottom-11 z-20 flex justify-center">
          <span className="rounded-full bg-black/70 px-2.5 py-1 text-[11px] text-white backdrop-blur-md">
            {vmText("横向拖动进度条选片段", "Drag across the timeline to select a clip")}
          </span>
        </span>
      )}
      {/* One-time subtle hover whisper until first mark */}
      {showHint &&
      isHovered &&
      marks.length === 0 &&
      !isDrawing &&
      !selectingClip &&
      !compactActions &&
      contentRect.height + 2 * contentRect.top >= 124 ? (
        <span className="pointer-events-none absolute bottom-12 left-2.5 z-20 rounded-full bg-black/55 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur-md">
          {shiftHeld
            ? vmText(
                "拖动画面手绘 · 拖动进度条选片段",
                "Drag to draw · Drag timeline to mark a clip",
              )
            : vmText("拖动框选 · Shift 手绘或选片段", "Drag to mark · Shift for pen or clip")}
        </span>
      ) : null}

      {/* Subtle hover-only top-right actions: expand (inline) + true annotatable fullscreen */}
      <div className="pointer-events-auto absolute top-2 right-2 z-20 flex items-center gap-1 opacity-0 transition group-hover/markup-video:opacity-100 focus-within:opacity-100">
        {props.mode === "inline" && props.onExpand && !isFullscreen ? (
          <button
            type="button"
            aria-label="Expand video preview"
            title={vmText(
              "放大观看（100% 全画面框选，不挡底部字幕）",
              "Expand to mark the full picture",
            )}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              props.onExpand?.(videoEl);
            }}
            className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/55 text-white/90 backdrop-blur-md transition hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <Maximize2Icon className="size-3.5" aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={isFullscreen ? "Exit fullscreen annotation" : "Fullscreen with annotation"}
          title={
            isFullscreen
              ? vmText("退出全屏 (F)", "Exit fullscreen (F)")
              : vmText("全屏观看并支持全画面框选 (F)", "Fullscreen with annotation (F)")
          }
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            toggleFullscreen();
          }}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md border border-white/15 bg-black/55 text-white/90 backdrop-blur-md transition hover:bg-black/80 focus-visible:outline-2 focus-visible:outline-ring"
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

  const showMicroRail =
    enabled && (useExternalControls || marks.length > 0 || statusNotice !== null || capturing);

  return (
    <div
      ref={rootRef}
      data-markup-player=""
      data-video-markup-root="true"
      data-video-fullscreen={isFullscreen ? "true" : undefined}
      onMouseEnter={(e) => {
        setIsHovered(true);
        setShiftHeld(e.shiftKey);
      }}
      onMouseLeave={() => {
        setIsHovered(false);
        setShiftHeld(false);
        setPreviewId(undefined);
      }}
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
        hideNativeControls={useExternalControls}
        className={
          isFullscreen ? "flex min-h-0 w-full flex-1 items-center justify-center" : props.className
        }
        videoClassName={
          isFullscreen
            ? "h-full max-h-full w-full max-w-full bg-black object-contain"
            : props.videoClassName
        }
        stateClassName={props.stateClassName}
        style={isFullscreen ? undefined : props.style}
        copyMarkdown={props.copyMarkdown}
        onRetry={props.onRetry}
        actionsSource={props.actionsSource}
        overlayActions={overlayNodes}
      />

      {/* Below-video control & markup rail: NEVER covers bottom portrait subtitles */}
      {showMicroRail ? (
        <div
          data-video-markup-rail="true"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "mt-1.5 flex w-full flex-col gap-1.5 rounded-xl border px-2.5 py-2 text-xs",
            isExpanded
              ? "max-w-[min(var(--media-width,42rem),42rem)] border-white/12 bg-zinc-900/92 text-zinc-100 shadow-lg backdrop-blur-md"
              : "max-w-[min(100%,30rem)] border-border/70 bg-popover/95 text-popover-foreground shadow-xs",
          )}
        >
          {/* External playback bar in expanded/fullscreen (integrated scrub track + mark dots) */}
          {useExternalControls ? (
            <div data-video-external-controls="true" className="flex items-center gap-2">
              <button
                type="button"
                aria-label={isPlaying ? "Pause video" : "Play video"}
                title={
                  isPlaying
                    ? vmText("暂停 (Space)", "Pause (Space)")
                    : vmText("播放 (Space)", "Play (Space)")
                }
                onClick={togglePlayPause}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-100 transition hover:bg-white/10"
              >
                {isPlaying ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
              </button>

              <span className="shrink-0 font-mono text-[11px] text-zinc-300 tabular-nums">
                {formatShortTime(currentTime)} / {formatShortTime(duration)}
              </span>

              {timeline}

              <button
                type="button"
                aria-label="Toggle playback speed"
                title={vmText("切换倍速", "Playback speed")}
                onClick={cyclePlaybackRate}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center justify-center rounded-md px-1.5 font-mono text-[11px] text-zinc-200 transition hover:bg-white/10"
              >
                {playbackRate}×
              </button>

              <button
                type="button"
                aria-label={isMuted ? "Unmute video" : "Mute video"}
                title={isMuted ? vmText("取消静音", "Unmute") : vmText("静音", "Mute")}
                onClick={toggleMute}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-200 transition hover:bg-white/10"
              >
                {isMuted ? (
                  <VolumeXIcon className="size-3.5" />
                ) : (
                  <Volume2Icon className="size-3.5" />
                )}
              </button>

              <button
                type="button"
                aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
                title={
                  isFullscreen
                    ? vmText("退出全屏 (F)", "Exit fullscreen (F)")
                    : vmText("全屏 (F)", "Fullscreen (F)")
                }
                onClick={toggleFullscreen}
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-zinc-200 transition hover:bg-white/10"
              >
                {isFullscreen ? (
                  <Minimize2Icon className="size-3.5" />
                ) : (
                  <ExpandIcon className="size-3.5" />
                )}
              </button>
            </div>
          ) : marks.length > 0 && duration > 0 ? (
            timeline
          ) : null}

          {marks.length > 0 || statusNotice !== null || capturing ? (
            <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-1.5">
              {marks.length > 1 ? (
                <div
                  data-video-mark-stepper="true"
                  className={cn(
                    "inline-flex shrink-0 items-center rounded-md border",
                    isExpanded ? "border-white/12 bg-white/5" : "border-border/70 bg-muted/60",
                  )}
                >
                  <button
                    type="button"
                    aria-label="Previous mark"
                    title={vmText("上一处标记", "Previous mark")}
                    onClick={() => stepMark(-1)}
                    className={cn(
                      "inline-flex size-6 cursor-pointer items-center justify-center rounded-l-md transition",
                      isExpanded
                        ? "text-zinc-300 hover:bg-white/10 hover:text-white"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <ChevronLeftIcon className="size-3.5" />
                  </button>
                  <span className="px-1 font-mono text-[11px] tabular-nums">
                    {activeMarkIndex >= 0 ? activeMarkIndex + 1 : "–"}/{marks.length}
                  </span>
                  <button
                    type="button"
                    aria-label="Next mark"
                    title={vmText("下一处标记", "Next mark")}
                    onClick={() => stepMark(1)}
                    className={cn(
                      "inline-flex size-6 cursor-pointer items-center justify-center rounded-r-md transition",
                      isExpanded
                        ? "text-zinc-300 hover:bg-white/10 hover:text-white"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <ChevronRightIcon className="size-3.5" />
                  </button>
                </div>
              ) : null}

              {position ? null : editorNode}
              {activeMark && !capturing ? (
                <>
                  <span
                    title={vmText(
                      "← → 逐帧查看 · Alt + ← → 移动标记",
                      "← → step frames · Alt + ← → move mark",
                    )}
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px]",
                      isExpanded ? "bg-white/10 text-zinc-200" : "bg-muted text-muted-foreground",
                    )}
                  >
                    {activeMark.timecode}
                  </span>
                  <button
                    type="button"
                    title={vmText("撤销上一笔 (⌘Z / 鼠标侧键)", "Undo (Ctrl/⌘ Z · Mouse Back)")}
                    aria-label="Undo last stroke"
                    onClick={() => handleUndo()}
                    className={cn(
                      "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition",
                      isExpanded
                        ? "text-zinc-300 hover:bg-white/10 hover:text-white"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                    )}
                  >
                    <Undo2Icon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    title={vmText("删除这帧标记", "Delete this mark")}
                    aria-label={`Delete mark at ${activeMark.timecode}`}
                    onClick={() =>
                      removeVideoMarkupMark({
                        threadKey: props.threadKey,
                        videoKey,
                        markId: activeMark.id,
                      })
                    }
                    className={cn(
                      "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition",
                      isExpanded
                        ? "text-zinc-300 hover:bg-white/10 hover:text-red-300"
                        : "text-muted-foreground hover:bg-accent hover:text-destructive",
                    )}
                  >
                    <Trash2Icon className="size-3.5" />
                  </button>
                </>
              ) : editorNode && !position ? null : (
                <div className="flex-1" />
              )}

              <span
                data-video-markup-status="true"
                role="status"
                className={cn(
                  "inline-flex shrink-0 items-center gap-1 text-[11px]",
                  failed.length > 0 || statusNotice
                    ? isExpanded
                      ? "text-amber-200"
                      : "text-amber-700 dark:text-amber-300"
                    : syncing
                      ? "opacity-75"
                      : isExpanded
                        ? "text-emerald-300"
                        : "text-emerald-700 dark:text-emerald-400",
                )}
              >
                {failed.length > 0 ? (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 hover:underline"
                    onClick={() => {
                      for (const mark of failed)
                        retryVideoMarkupSync({
                          threadKey: props.threadKey,
                          videoKey,
                          markId: mark.id,
                          onAttachFallback: props.onAttachFallback,
                        });
                    }}
                  >
                    <RefreshCwIcon className="size-3" />
                    {vmText(
                      `${failed.length} 处未同步 · 重试`,
                      `${failed.length} unsynced · Retry`,
                    )}
                  </button>
                ) : syncing ? (
                  <>
                    <LoaderCircleIcon className="size-3 animate-spin" />
                    {vmText("同步中…", "Syncing…")}
                  </>
                ) : statusNotice ? (
                  <span>{statusNotice}</span>
                ) : marks.length > 0 ? (
                  <>
                    <CheckIcon className="size-3" aria-hidden="true" />
                    <span>{vmText(`已同步 ${marks.length} 处`, `${marks.length} synced`)}</span>
                  </>
                ) : null}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
