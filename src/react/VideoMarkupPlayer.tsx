import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { Check, Expand, Maximize2, Minimize2, Trash2, Undo2 } from "lucide-react";
import { captureVideoFrame } from "../core/capture.js";
import { computeObjectContainRect, normalizeClientPoint } from "../core/geometry.js";
import { drawMarkupStrokes } from "../core/renderer.js";
import {
  defaultVideoMarkupStore,
  findMarkNearTime,
  type VideoMarkupStore,
} from "../core/store.js";
import type {
  ContentRect,
  DraftSyncAdapter,
  FreehandStroke,
  MarkupPoint,
  VideoMarkupMark,
} from "../core/types.js";

const DRAG_THRESHOLD_PX = 6;
const FRAME_STEP_SEC = 1 / 25;

export interface VideoMarkupPlayerProps {
  readonly src: string;
  readonly name: string;
  readonly videoKey?: string | undefined;
  readonly store?: VideoMarkupStore | undefined;
  readonly adapter?: DraftSyncAdapter | undefined;
  readonly locale?: "en" | "zh" | undefined;
  readonly crossOrigin?: "" | "anonymous" | "use-credentials" | undefined;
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
  const isZh = props.locale === "zh";
  const emptyLabel = isZh ? "（已框选画面区域）" : "(selected area)";

  const marks = useSyncExternalStore(
    store.subscribe,
    () => store.getMarks(videoKey),
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);

  const [contentRect, setContentRect] = useState<ContentRect>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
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
    drawing: boolean;
  } | null>(null);
  const noticeTimerRef = useRef<number | null>(null);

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
    },
    [],
  );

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
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    syncMetrics();
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncMetrics) : null;
    ro?.observe(video);
    return () => ro?.disconnect();
  }, [syncMetrics, props.src]);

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

  const activeMark: VideoMarkupMark | null = !isPlaying
    ? findMarkNearTime(marks, currentTime, 0.25)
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

      const list: FreehandStroke[] = [];
      if (activeMark) list.push(...activeMark.strokes);
      if (extraStroke) list.push(extraStroke);
      if (list.length > 0) drawMarkupStrokes(ctx, list, w, h);
    },
    [activeMark, contentRect.height, contentRect.width],
  );

  useEffect(() => {
    paintCanvas(liveStrokeRef.current);
  }, [paintCanvas, marks, currentTime, isPlaying, isDrawing]);

  const handleUndo = useCallback(() => {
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
    });
    if (!res) return false;
    if (isPlaying) {
      flashNotice(
        isZh ? `已撤销 ${res.undoneTimecode} 的标记` : `Undid mark at ${res.undoneTimecode}`,
      );
    }
    return true;
  }, [activeMark?.id, emptyLabel, flashNotice, isPlaying, isZh, paintCanvas, props.adapter, store, videoKey]);

  const handleNudgeFrame = useCallback(
    async (deltaSec: number) => {
      const video = videoRef.current;
      if (!video || !activeMark || isPlaying) return;
      const maxT = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      video.currentTime = Math.max(0, Math.min(maxT, video.currentTime + deltaSec));
      await waitForSeekSettled(video);
      setCurrentTime(video.currentTime);
      const frame = await captureVideoFrame(video, { readFile: props.readFile });
      if (!frame) return;
      store.nudgeFrame({
        videoKey,
        markId: activeMark.id,
        time: video.currentTime,
        baseFrame: frame,
        adapter: props.adapter,
        emptyLabel,
      });
    },
    [activeMark, emptyLabel, isPlaying, props.adapter, props.readFile, store, videoKey],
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
      if (e.button === 3) handleUndo();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || !isActiveScope()) return;
      const target = e.target;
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
      if (isFullscreen && e.key === " " && videoRef.current && target !== videoRef.current) {
        e.preventDefault();
        e.stopPropagation();
        if (videoRef.current.paused) void videoRef.current.play().catch(() => {});
        else videoRef.current.pause();
        return;
      }
      if (!isPlaying && activeMark && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        e.stopPropagation();
        void handleNudgeFrame(e.key === "ArrowLeft" ? -FRAME_STEP_SEC : FRAME_STEP_SEC);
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
  }, [activeMark, handleNudgeFrame, handleUndo, isDrawing, isFullscreen, isHovered, isPlaying, toggleFullscreen]);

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
    gestureRef.current = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startPt: toNorm(event.clientX, event.clientY),
      pressTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      wasPlaying: !video.paused && !video.ended,
      drawing: false,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const g = gestureRef.current;
    const video = videoRef.current;
    if (!g || g.pointerId !== event.pointerId || !video) return;
    const pt = toNorm(event.clientX, event.clientY);

    if (!g.drawing) {
      if (Math.hypot(event.clientX - g.startClientX, event.clientY - g.startClientY) < DRAG_THRESHOLD_PX) {
        return;
      }
      g.drawing = true;
      setIsDrawing(true);
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        /* Synthetic pointer */
      }
      video.pause();
      if (g.wasPlaying && Math.abs(video.currentTime - g.pressTime) > 0.03) {
        try {
          video.currentTime = g.pressTime;
        } catch {
          /* Ignore rejected seek */
        }
      }
      setCurrentTime(g.pressTime);
      liveStrokeRef.current = {
        id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        kind: "box",
        points: [g.startPt, pt],
      };
      paintCanvas(liveStrokeRef.current);
      return;
    }

    const stroke = liveStrokeRef.current;
    if (!stroke) return;
    liveStrokeRef.current = { ...stroke, points: [stroke.points[0]!, pt] };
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

    await waitForSeekSettled(video);
    const frameTime = Number.isFinite(video.currentTime) ? video.currentTime : g.pressTime;
    setCurrentTime(frameTime);
    const baseFrame = await captureVideoFrame(video, { readFile: props.readFile });
    if (!baseFrame) {
      paintCanvas(null);
      flashNotice(isZh ? "画面尚未加载完成" : "Video frame not ready yet");
      return;
    }

    store.addStroke({
      videoKey,
      mediaName: props.name,
      time: frameTime,
      stroke: completed,
      baseFrame,
      adapter: props.adapter,
      emptyLabel,
    });
  };

  const jumpToMark = (mark: VideoMarkupMark) => {
    const video = videoRef.current;
    if (!video) return;
    video.pause();
    try {
      video.currentTime = mark.time;
    } catch {
      /* Ignore */
    }
    setCurrentTime(mark.time);
    setIsPlaying(false);
  };

  const showRail = marks.length > 0 || statusNotice !== null;

  return (
    <div
      ref={rootRef}
      data-video-markup-root="true"
      data-fullscreen={isFullscreen ? "true" : undefined}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      className={`vm-root ${isFullscreen ? "vm-fullscreen" : ""} ${props.className ?? ""}`}
      style={props.style}
    >
      <div className="vm-stage">
        <video
          ref={videoRef}
          src={props.src}
          crossOrigin={props.crossOrigin}
          controls
          controlsList="nofullscreen"
          playsInline
          preload="metadata"
          aria-label={props.name}
          className="vm-video"
          onLoadedMetadata={syncMetrics}
          onLoadedData={syncMetrics}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onSeeked={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => setIsPlaying(true)}
          onPause={(e) => {
            setIsPlaying(false);
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onEnded={(e) => {
            setIsPlaying(false);
            setCurrentTime(e.currentTarget.currentTime);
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
          onPointerMove={onPointerMove}
          onPointerUp={(e) => void finishGesture(e, false)}
          onPointerCancel={(e) => void finishGesture(e, true)}
          className={`vm-gesture ${isDrawing ? "vm-drawing" : ""}`}
        />

        {isHovered && marks.length === 0 && !isDrawing ? (
          <span className="vm-hint">
            {isZh ? "拖动框选 · 单击播放 · F 全屏" : "Drag to box-select · Click to play · F fullscreen"}
          </span>
        ) : null}

        <div className={`vm-actions ${isHovered || isFullscreen ? "vm-actions-visible" : ""}`}>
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
            aria-label={isFullscreen ? (isZh ? "退出全屏" : "Exit fullscreen") : isZh ? "全屏框选" : "Fullscreen markup"}
            title={isFullscreen ? (isZh ? "退出全屏 (F)" : "Exit fullscreen (F)") : isZh ? "全屏框选 (F)" : "Fullscreen markup (F)"}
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

      {showRail ? (
        <div className="vm-rail" data-video-markup-rail="true" onClick={(e) => e.stopPropagation()}>
          {marks.length > 0 && duration > 0 ? (
            <div className="vm-track" aria-label={isZh ? "已标记时间点" : "Marked timestamps"}>
              <div className="vm-track-line" />
              {marks.map((mark) => {
                const pct = Math.max(2, Math.min(98, (mark.time / duration) * 100));
                const isActive = activeMark?.id === mark.id;
                return (
                  <button
                    key={mark.id}
                    type="button"
                    className={`vm-dot ${isActive ? "vm-dot-active" : ""}`}
                    style={{ left: `${pct}%` }}
                    title={`${mark.timecode}${mark.note ? ` · ${mark.note}` : ""}`}
                    aria-label={`Jump to ${mark.timecode}`}
                    onClick={() => jumpToMark(mark)}
                  />
                );
              })}
            </div>
          ) : null}

          <div className="vm-row">
            {activeMark ? (
              <>
                <span className="vm-timecode">{activeMark.timecode}</span>
                <input
                  ref={noteInputRef}
                  type="text"
                  className="vm-note-input"
                  value={activeMark.note}
                  placeholder={isZh ? "补充这帧说明（可选）…" : "Add a note for this frame (optional)…"}
                  onChange={(e) =>
                    store.setNote({
                      videoKey,
                      markId: activeMark.id,
                      note: e.target.value,
                      adapter: props.adapter,
                      emptyLabel,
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
                />
                <button
                  type="button"
                  className="vm-rail-btn"
                  title={isZh ? "撤销上一笔 (⌘Z / 鼠标侧键)" : "Undo last stroke (⌘Z / Mouse Back)"}
                  aria-label="Undo"
                  onClick={() => handleUndo()}
                >
                  <Undo2 size={14} />
                </button>
                <button
                  type="button"
                  className="vm-rail-btn vm-rail-btn-danger"
                  title={isZh ? "删除这帧标记" : "Delete mark"}
                  aria-label="Delete mark"
                  onClick={() =>
                    store.removeMark({
                      videoKey,
                      markId: activeMark.id,
                      adapter: props.adapter,
                      emptyLabel,
                    })
                  }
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

            <span className="vm-status">
              {statusNotice ? (
                statusNotice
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
