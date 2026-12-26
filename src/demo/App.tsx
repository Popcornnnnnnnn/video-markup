import { useEffect, useMemo, useState } from "react";
import { VideoMarkupPlayer } from "../react/VideoMarkupPlayer.js";
import { replacePromptBlock, VideoMarkupStore } from "../core/store.js";
import type { DraftSyncAdapter } from "../core/types.js";
import sampleVideoUrl from "./sample.mp4?url";

interface DraftImage {
  readonly id: string;
  readonly name: string;
  readonly previewUrl: string;
}

function readInitialParam<T extends string>(key: string, allowed: ReadonlyArray<T>, fallback: T): T {
  const value = new URLSearchParams(window.location.search).get(key);
  return allowed.includes(value as T) ? (value as T) : fallback;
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
      onSyncPromptBlock: (nextBlock, prevBlock) => {
        setDraftPrompt((current) => replacePromptBlock(current, prevBlock, nextBlock));
      },
    }),
    [],
  );

  // Seed a sample mark when loaded with ?state=marked for automated visual audits.
  useEffect(() => {
    if (initialState !== "marked") return;
    const canvas = document.createElement("canvas");
    canvas.width = 640;
    canvas.height = 360;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#18181b";
    ctx.fillRect(0, 0, 640, 360);
    const dataUrl = canvas.toDataURL("image/png");
    const mark = store.addStroke({
      videoKey: "demo-sample",
      mediaName: "sample.mp4",
      time: 1.24,
      stroke: {
        id: "seed-1",
        points: [
          { x: 0.35, y: 0.3 },
          { x: 0.58, y: 0.28 },
          { x: 0.62, y: 0.56 },
          { x: 0.36, y: 0.58 },
          { x: 0.35, y: 0.3 },
        ],
      },
      baseFrame: { dataUrl, width: 640, height: 360, timecode: "00:01.24s" },
      adapter,
      emptyLabel: lang === "zh" ? "（已圈出画面区域）" : "(circled area)",
    });
    store.setNote({
      videoKey: "demo-sample",
      markId: mark.id,
      note: lang === "zh" ? "这里的转场可以再干脆一点" : "Tighten this transition by 0.2s",
      adapter,
    });
  }, [adapter, initialState, lang, store]);

  const isZh = lang === "zh";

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
              ? "像真正看视频一样随手圈画：单击播放/暂停，拖动直接圈画（支持内嵌、放大与真全屏），松手实时同步到对话框。"
              : "Mark up videos while watching — click plays/pauses, drag circles directly on the video (inline, expanded & fullscreen), and marks sync live to your chat draft."}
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
            <span>{isZh ? "AI 回复里的视频（直接拖鼠标圈一圈试试）" : "Video in AI reply (drag to circle directly)"}</span>
          </div>
          <VideoMarkupPlayer
            src={sampleVideoUrl}
            name="sample.mp4"
            videoKey="demo-sample"
            store={store}
            adapter={adapter}
            locale={lang}
          />
          <div className="demo-tips">
            <div className="demo-tip">
              <strong>{isZh ? "单击 / 拖动" : "Click / Drag"}</strong>
              {isZh ? "单击播放暂停，拖动超过 6px 即刻定格圈画" : "Click toggles play; drag >6px freezes & draws"}
            </div>
            <div className="demo-tip">
              <strong>{isZh ? "鼠标侧键 / ⌘Z" : "Mouse Back / ⌘Z"}</strong>
              {isZh ? "拦截返回并逐笔撤销，撤空自动清理草稿" : "Undoes last stroke without navigating back"}
            </div>
            <div className="demo-tip">
              <strong>{isZh ? "F 全屏 / ← → 微调" : "F Fullscreen / ← → Nudge"}</strong>
              {isZh ? "真全屏继续圈画，方向键逐帧微调画面" : "Draw in fullscreen; arrow keys nudge frame"}
            </div>
          </div>
        </section>

        <section className="demo-card">
          <div className="demo-card-label">
            <span>{isZh ? "模拟 T3 Code 输入框草稿（实时同步）" : "Simulated T3 Code Composer Draft (Live Sync)"}</span>
            <span>{draftImages.length} PNG</span>
          </div>
          {draftImages.length > 0 ? (
            <div className="draft-thumbs">
              {draftImages.map((img) => (
                <div key={img.id} className="draft-thumb" title={img.name}>
                  <img src={img.previewUrl} alt={img.name} />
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
                ? "在左侧视频画面上随手拖一圈，带红圈和时间码的截图与文字会自动原位同步到这里…"
                : "Drag directly on the video — annotated PNG frames and exact timecodes sync right here automatically…"
            }
          />
        </section>
      </div>
    </div>
  );
}
