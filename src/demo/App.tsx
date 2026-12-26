import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { X } from "lucide-react";
import { captureVideoFrame } from "../core/capture.js";
import { formatMarkNote, formatMarksPromptBlock, markImageIds, VideoMarkupStore } from "../core/store.js";
import { seekVideoFrame } from "../core/timing.js";
import type { DraftSyncAdapter } from "../core/types.js";
import { VideoMarkupPlayer } from "../react/VideoMarkupPlayer.js";
import sampleVideoUrl from "./sample.mp4?url";

const videoKey = "demo-sample";
const mediaName = "sample.mp4";
const params = new URLSearchParams(window.location.search);
const previewSeed = params.get("state") === "preview";
const seeded = previewSeed || params.get("state") === "marked";

function Thumbnail({ file }: { file: File }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);
  return url ? <img src={url} alt={file.name} /> : null;
}

export function App() {
  const [lang, setLang] = useState<"en" | "zh">(params.get("lang") === "zh" ? "zh" : "en");
  const [theme, setTheme] = useState(params.get("theme") === "light" ? "light" : "dark");
  const [store] = useState(() => new VideoMarkupStore());
  const [comment, setComment] = useState("");
  const [payload, setPayload] = useState("");
  const [preview, setPreview] = useState(previewSeed);
  const [images, setImages] = useState(() => new Map<string, File>());
  const marks = useSyncExternalStore(store.subscribe, () => store.getMarks(videoKey));
  const isZh = lang === "zh";
  const emptyLabel = isZh ? "已框选画面区域" : "Selected area";
  const ready = marks.every(mark => mark.syncState === "synced" && markImageIds(mark).every(id => images.has(id)));
  const prompt = [comment.trim(), formatMarksPromptBlock(mediaName, marks, emptyLabel, lang)].filter(Boolean).join("\n\n");
  const hasDraft = !!(marks.length || comment.trim());
  const adapter = useMemo<DraftSyncAdapter>(() => ({
    onUpsertImage(id, file) {
      setImages(prev => new Map(prev).set(id, file));
    },
    onRemoveImage(id) {
      setImages(prev => {
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
    },
  }), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);

  useEffect(() => {
    if (hasDraft) setPayload("");
    if (!marks.length && !previewSeed) setPreview(false);
  }, [hasDraft, marks.length]);

  // The visual-audit URL is isolated from the reviewer's saved draft.
  useEffect(() => {
    if (!seeded) return;
    const video = document.querySelector<HTMLVideoElement>("[data-video-markup-root] video")!;
    let cancelled = false;
    const seed = async () => {
      const context = { videoKey, mediaName, adapter, emptyLabel, locale: lang };
      for (const time of [3.4, 1.24]) {
        const settled = new Promise<void>(resolve => {
          video.addEventListener("seeked", () => resolve(), { once: true });
        });
        seekVideoFrame(video, time);
        await settled;
        if (cancelled) return;
        const baseFrame = await captureVideoFrame(video);
        if (!baseFrame || cancelled) return;
        if (time === 3.4) {
          const mark = store.addFrame({ ...context, time, baseFrame });
          store.setNote({ ...context, markId: mark.id, note: isZh ? "动画减速 20%" : "Slow the motion by 20%" });
        } else {
          const mark = store.addStroke({
            ...context, time, baseFrame,
            stroke: {
              id: "title", kind: "box", points: [{ x: 0.14, y: 0.22 }, { x: 0.36, y: 0.62 }],
              note: isZh ? "降低绿色饱和度" : "Soften the green",
            },
          });
          store.jumpToMark(videoKey, mark.id);
        }
      }
    };
    const start = () => { if (!store.getMarks(videoKey).length) void seed(); };
    if (video.readyState >= 1) start();
    else video.addEventListener("loadedmetadata", start, { once: true });
    return () => {
      cancelled = true;
      video.removeEventListener("loadedmetadata", start);
    };
  }, [adapter, emptyLabel, isZh, lang, store]);

  function clear() {
    setComment("");
    setPreview(false);
    setPayload("");
    store.clearVideo(videoKey, adapter);
  }

  function simulateSend() {
    clear();
    setPayload(prompt);
  }

  return (
    <div className="demo-shell">
      <header className="demo-header">
        <div>
          <span className="demo-badge">{isZh ? "T3 Code 增强插件" : "T3 Code enhancement plugin"}</span>
          <h1 className="demo-title">video-markup</h1>
          <p className="demo-subtitle">
            {isZh ? "拖框后直接写，回车继续看。暂停时也可以批注整帧，或在进度条上选片段。"
              : "Drag a box and type. Press Enter to keep watching. You can also mark a whole frame or a clip."}
          </p>
        </div>
        <div className="demo-controls">
          <button type="button" className="demo-btn" onClick={() => setLang(isZh ? "en" : "zh")}>
            {isZh ? "EN" : "中文"}
          </button>
          <button type="button" className="demo-btn" onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>
            {theme === "dark" ? (isZh ? "浅色" : "Light") : isZh ? "深色" : "Dark"}
          </button>
        </div>
      </header>

      <div className="demo-grid">
        <section className="demo-card">
          <div className="demo-card-label">{isZh ? "视频预览" : "Video preview"}</div>
          <VideoMarkupPlayer
            mode="expanded" src={sampleVideoUrl} name={mediaName} videoKey={videoKey}
            persistenceKey={seeded ? undefined : "sample-draft-v1"}
            store={store} adapter={adapter} locale={lang}
          />
          <details className="demo-shortcuts">
            <summary>{isZh ? "快捷键" : "Keyboard shortcuts"}</summary>
            <div className="demo-tips">
              <div className="demo-tip">
                <strong>{isZh ? "Shift + 拖动" : "Shift + drag"}</strong>
                {isZh ? "画面上自由画，进度条上选片段" : "Draw on the video or select a range on the timeline."}
              </div>
              <div className="demo-tip">
                <strong>{isZh ? "← → 逐帧" : "← → Step frames"}</strong>
                {isZh ? "按住 Alt 移动批注，按 F 全屏" : "Hold Alt to move a mark. Press F for fullscreen."}
              </div>
              <div className="demo-tip">
                <strong>{isZh ? "撤销与重做" : "Undo and redo"}</strong>
                {isZh ? "⌘Z 或 Ctrl+Z 撤销，加按 Shift 重做" : "Use ⌘Z or Ctrl+Z. Add Shift to redo."}
              </div>
            </div>
          </details>
        </section>

        <section className="demo-card">
          <div className="demo-card-label">
            <span>{isZh ? "对话草稿" : "Composer draft"}</span>
            <div className="demo-card-actions">
              <span>{images.size} PNG</span>
              <button type="button" className="demo-btn-sm" data-clear-draft="true"
                disabled={!hasDraft} onClick={clear}>{isZh ? "清空" : "Clear"}</button>
              <button type="button" className="demo-btn-sm" data-send-draft="true"
                disabled={!hasDraft || !ready} onClick={simulateSend}>{isZh ? "模拟发送" : "Simulate send"}</button>
            </div>
          </div>
          {marks.length > 0 && <div className="draft-summary">
            <div className="demo-card-label">
              <strong>{mediaName} · {isZh ? `${marks.length} 处批注` : `${marks.length} ${marks.length === 1 ? "mark" : "marks"}`}</strong>
              <button type="button" className="demo-btn-sm" data-view-draft="" aria-expanded={preview}
                onClick={() => setPreview(!preview)}>
                {preview ? (isZh ? "收起预览" : "Hide preview") : (isZh ? "查看发送内容" : "Preview message")}
              </button>
            </div>
            {marks.map(mark => (
              <div className="draft-row" key={mark.id}>
                <button className="draft-jump" onClick={() => store.jumpToMark(videoKey, mark.id)}>
                  <span className="vm-timecode">{mark.timecode}</span>
                  {formatMarkNote(mark) || (mark.range ? (isZh ? "片段" : "Clip")
                    : mark.strokes.length ? emptyLabel : isZh ? "整帧" : "Whole frame")}
                </button>
                <div className="draft-thumbs">
                  {markImageIds(mark).map(id => {
                    const file = images.get(id);
                    return file && <div className="draft-thumb" key={id}><Thumbnail file={file} /></div>;
                  })}
                </div>
                <button type="button" className="draft-thumb-remove" data-remove-thumb={mark.imageId}
                  aria-label={isZh ? `删除 ${mark.timecode} 批注` : `Remove mark at ${mark.timecode}`}
                  onClick={() => store.removeMark({ videoKey, markId: mark.id, adapter, emptyLabel, locale: lang })}>
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>}
          <textarea className="draft-textarea" value={comment} onChange={e => setComment(e.target.value)}
            placeholder={isZh ? "补充整体修改意见…" : "Add an overall comment…"} />
          {marks.length > 0 && preview && (
            <section className="draft-preview">
              {ready ? <>
                <pre className="draft-payload">{prompt}</pre>
                {marks.map(mark => (
                  <button type="button" className="draft-images" key={mark.id}
                    onClick={() => store.jumpToMark(videoKey, mark.id)}>
                    <span>{mark.timecode}</span>
                    {markImageIds(mark).map(id => <Thumbnail key={id} file={images.get(id)!} />)}
                  </button>
                ))}
              </> : <span role="status">{isZh ? "等待截图同步…" : "Waiting for screenshots…"}</span>}
            </section>
          )}
          <span className="demo-caption">{isZh ? "仅在本地模拟发送，不会上传视频或批注。"
            : "Local demo. Your video and notes stay on this device."}</span>
          {!hasDraft && payload && <pre className="draft-payload">{payload}</pre>}
        </section>
      </div>
    </div>
  );
}
