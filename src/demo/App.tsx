import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import { captureVideoFrame } from "../core/capture.js";
import { syncPromptLine, VideoMarkupStore } from "../core/store.js";
import type { DraftSyncAdapter } from "../core/types.js";
import { VideoMarkupPlayer } from "../react/VideoMarkupPlayer.js";
import sampleVideoUrl from "./sample.mp4?url";

interface DraftImage {
  readonly id: string;
  readonly name: string;
  readonly previewUrl: string;
}

const DEMO_VIDEO_KEY = "demo-sample";

function readInitialParam<T extends string>(key: string, allowed: ReadonlyArray<T>, fallback: T): T {
  const value = new URLSearchParams(window.location.search).get(key);
  return allowed.includes(value as T) ? (value as T) : fallback;
}

function createFallbackFrame(timecode: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 640;
  canvas.height = 360;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 640, 360);
    grad.addColorStop(0, "#171721");
    grad.addColorStop(1, "#0d0d12");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 640, 360);
  }
  return {
    dataUrl: canvas.toDataURL("image/png"),
    width: 640,
    height: 360,
    timecode,
  };
}

export function App() {
  const [lang, setLang] = useState<"en" | "zh">(() => readInitialParam("lang", ["en", "zh"], "en"));
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    readInitialParam("theme", ["light", "dark"], "dark"),
  );
  const initialState = readInitialParam("state", ["idle", "marked"], "idle");

  const [store] = useState(() => new VideoMarkupStore());
  const [draftPrompt, setDraftPrompt] = useState("");
  const [draftImages, setDraftImages] = useState<ReadonlyArray<DraftImage>>([]);
  const seededRef = useRef(false);
  const draftImagesRef = useRef<ReadonlyArray<DraftImage>>([]);
  draftImagesRef.current = draftImages;

  const isZh = lang === "zh";
  const emptyLabel = isZh ? "（已框选画面区域）" : "(selected area)";

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const adapter = useMemo<DraftSyncAdapter>(
    () => ({
      onUpsertImage: (imageId, file) => {
        const previewUrl = URL.createObjectURL(file);
        setDraftImages((prev) => {
          const existing = prev.find((img) => img.id === imageId);
          if (existing) {
            URL.revokeObjectURL(existing.previewUrl);
            return prev.map((img) =>
              img.id === imageId ? { id: imageId, name: file.name, previewUrl } : img,
            );
          }
          return [...prev, { id: imageId, name: file.name, previewUrl }];
        });
      },
      onRemoveImage: (imageId) => {
        setDraftImages((prev) => {
          const found = prev.find((img) => img.id === imageId);
          if (found) URL.revokeObjectURL(found.previewUrl);
          return prev.filter((img) => img.id !== imageId);
        });
      },
      onSyncPromptLine: (update) => {
        setDraftPrompt((current) => syncPromptLine(current, update));
      },
    }),
    [],
  );

  const handleRemoveDraftImage = useCallback(
    (imageId: string) => {
      const nextImages = draftImagesRef.current.filter((img) => {
        if (img.id === imageId) {
          URL.revokeObjectURL(img.previewUrl);
          return false;
        }
        return true;
      });
      setDraftImages(nextImages);
      store.reconcileExternalImages(
        DEMO_VIDEO_KEY,
        new Set(nextImages.map((img) => img.id)),
        adapter,
        emptyLabel,
        lang,
      );
    },
    [adapter, emptyLabel, lang, store],
  );

  const handleClearOrSend = useCallback(() => {
    for (const img of draftImagesRef.current) {
      URL.revokeObjectURL(img.previewUrl);
    }
    setDraftImages([]);
    setDraftPrompt("");
    store.clearVideo(DEMO_VIDEO_KEY);
  }, [store]);

  // Seed multi-box + multi-timestamp sample marks when loaded with ?state=marked for visual audits & preview.
  useEffect(() => {
    if (initialState !== "marked" || seededRef.current) return;
    seededRef.current = true;

    let cancelled = false;
    const seed = async () => {
      const video = document.querySelector<HTMLVideoElement>("[data-video-markup-root] video");
      const captureAt = async (time: number, timecode: string) => {
        if (!video) return createFallbackFrame(timecode);
        if (video.readyState < 2) {
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            video.addEventListener("loadeddata", done, { once: true });
            window.setTimeout(done, 1500);
          });
        }
        if (video.readyState >= 2) {
          await new Promise<void>((resolve) => {
            const done = () => resolve();
            video.addEventListener("seeked", done, { once: true });
            window.setTimeout(done, 400);
            try {
              video.currentTime = time;
            } catch {
              done();
            }
          });
          const frame = await captureVideoFrame(video);
          if (frame) return frame;
        }
        return createFallbackFrame(timecode);
      };

      const frame2 = await captureAt(3.4, "00:03.40s");
      const frame1 = await captureAt(1.24, "00:01.24s");
      if (cancelled) return;

      const mark1 = store.addStroke({
        videoKey: DEMO_VIDEO_KEY,
        mediaName: "sample.mp4",
        time: 1.24,
        stroke: {
          id: "seed-1a",
          kind: "box",
          points: [
            { x: 0.14, y: 0.22 },
            { x: 0.46, y: 0.62 },
          ],
        },
        baseFrame: frame1,
        adapter,
        emptyLabel,
        locale: lang,
      });
      store.addStroke({
        videoKey: DEMO_VIDEO_KEY,
        mediaName: "sample.mp4",
        time: 1.24,
        stroke: {
          id: "seed-1b",
          kind: "box",
          points: [
            { x: 0.56, y: 0.56 },
            { x: 0.88, y: 0.84 },
          ],
        },
        baseFrame: frame1,
        adapter,
        emptyLabel,
        locale: lang,
      });
      store.setNote({
        videoKey: DEMO_VIDEO_KEY,
        markId: mark1.id,
        note: isZh
          ? "#1 标题字号加大一点，#2 底部字幕稍微上移"
          : "Make #1 headline bolder and lift #2 subtitle slightly",
        adapter,
        emptyLabel,
        locale: lang,
      });

      const mark2 = store.addStroke({
        videoKey: DEMO_VIDEO_KEY,
        mediaName: "sample.mp4",
        time: 3.4,
        stroke: {
          id: "seed-2a",
          kind: "box",
          points: [
            { x: 0.24, y: 0.26 },
            { x: 0.74, y: 0.68 },
          ],
        },
        baseFrame: frame2,
        adapter,
        emptyLabel,
        locale: lang,
      });
      store.setNote({
        videoKey: DEMO_VIDEO_KEY,
        markId: mark2.id,
        note: isZh ? "这里的转场再干脆 0.2s" : "Tighten this transition by 0.2s",
        adapter,
        emptyLabel,
        locale: lang,
      });
    };

    void seed();
    return () => {
      cancelled = true;
    };
  }, [adapter, emptyLabel, initialState, isZh, lang, store]);

  const hasDraft = draftImages.length > 0 || draftPrompt.trim().length > 0;

  return (
    <div className="demo-shell">
      <header className="demo-header">
        <div>
          <span className="demo-badge">
            {isZh ? "T3 Code 增强插件 · 开源独立版" : "T3 Code Enhancement Plugin · Open Source"}
          </span>
          <h1 className="demo-title">video-markup</h1>
          <p className="demo-subtitle">
            {isZh
              ? "像真正看视频一样随手框选：单击播放/暂停，拖动框选或 Shift 自由画笔，自动编号与坐标实时双向同步到对话框。"
              : "Mark up videos while watching — click plays/pauses, drag box-selects or Shift+drag draws freehand, with numbered badges, AI coordinates & live bidirectional draft sync."}
          </p>
        </div>
        <div className="demo-controls">
          <button
            type="button"
            className="demo-btn"
            onClick={() => setLang(isZh ? "en" : "zh")}
          >
            {isZh ? "EN" : "中文"}
          </button>
          <button
            type="button"
            className="demo-btn"
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          >
            {theme === "dark" ? (isZh ? "浅色" : "Light") : isZh ? "深色" : "Dark"}
          </button>
        </div>
      </header>

      <div className="demo-grid">
        <section className="demo-card">
          <div className="demo-card-label">
            <span>
              {isZh
                ? "AI 回复里的视频（直接拖鼠标框选，按住 Shift 自由画笔）"
                : "Video in AI reply (drag to box-select, Shift+drag for freehand)"}
            </span>
          </div>
          <VideoMarkupPlayer
            src={sampleVideoUrl}
            name="sample.mp4"
            videoKey={DEMO_VIDEO_KEY}
            store={store}
            adapter={adapter}
            locale={lang}
          />
          <div className="demo-tips">
            <div className="demo-tip">
              <strong>{isZh ? "拖动框选 / Shift 画笔" : "Drag Box / Shift+Drag Pen"}</strong>
              {isZh
                ? "同帧多框自动编号 1/2/3 并输出坐标给 AI"
                : "Multi-boxes auto-number (1, 2, 3) with exact AI coords"}
            </div>
            <div className="demo-tip">
              <strong>{isZh ? "鼠标侧键 / ⌘Z" : "Mouse Back / ⌘Z"}</strong>
              {isZh
                ? "逐笔撤销；删右侧缩略图也会反向清除视频红点"
                : "Undoes stroke; removing a draft thumb removes its mark"}
            </div>
            <div className="demo-tip">
              <strong>{isZh ? "F 全屏 / ← → 逐帧" : "F Fullscreen / ← → Nudge"}</strong>
              {isZh
                ? "全屏控制栏外置底部零遮挡；Shift+←/→ 快进 0.25s"
                : "Subtitle-safe fullscreen bar; Shift+←/→ steps 0.25s"}
            </div>
          </div>
        </section>

        <section className="demo-card">
          <div className="demo-card-label">
            <span>
              {isZh
                ? "模拟 T3 Code 输入框草稿（实时双向同步）"
                : "Simulated T3 Code Composer Draft (Live Bidirectional Sync)"}
            </span>
            <div className="demo-card-actions">
              <span>{draftImages.length} PNG</span>
              <button
                type="button"
                className="demo-btn-sm"
                data-clear-draft="true"
                disabled={!hasDraft}
                onClick={handleClearOrSend}
              >
                {isZh ? "清空 / 模拟发送" : "Clear / Simulate send"}
              </button>
            </div>
          </div>
          {draftImages.length > 0 ? (
            <div className="draft-thumbs">
              {draftImages.map((img) => (
                <div key={img.id} className="draft-thumb" title={img.name}>
                  <img src={img.previewUrl} alt={img.name} />
                  <button
                    type="button"
                    className="draft-thumb-remove"
                    data-remove-thumb={img.id}
                    aria-label={isZh ? `移除 ${img.name}` : `Remove ${img.name}`}
                    title={isZh ? "移除截图并同步清除视频标记" : "Remove thumbnail & sync video mark"}
                    onClick={() => handleRemoveDraftImage(img.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          <textarea
            className="draft-textarea"
            value={draftPrompt}
            onChange={(e) => setDraftPrompt(e.target.value)}
            placeholder={
              isZh
                ? "在左侧视频画面上随手拖出一个或多个框，带编号红框与百分比坐标的截图和文字会自动实时同步到这里（手动编辑其他行不会被覆盖）…"
                : "Drag one or more boxes on the video — numbered PNG frames and % coordinates sync live here (manual edits to other lines are preserved)…"
            }
          />
        </section>
      </div>
    </div>
  );
}
