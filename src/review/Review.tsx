import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ArrowUpRight, Check, Film, ListChecks, MessageSquare, X } from "lucide-react";
import { formatMarksPromptBlock, markImageIds, VideoMarkupStore } from "../core/store.js";
import type { DraftSyncAdapter, MarkupPoint } from "../core/types.js";
import { useChatDraft, type ChatCard } from "./chat.js";
import { VideoMarkupPlayer } from "../react/VideoMarkupPlayer.js";
import "../demo/index.css";
import "./review.css";

export interface ReviewPayload {
  prompt: string;
  marks: {
    time: number;
    end?: number;
    note: string;
    strokes: { kind: "box" | "freehand"; points: MarkupPoint[]; note?: string }[];
    images: string[];
  }[];
}

interface ReviewProps {
  session: { id: string; name: string; lang: "zh" | "en"; size: number };
  src: string;
  submit: (payload: ReviewPayload) => Promise<void>;
  cancel: () => Promise<void>;
  chat: ChatCard | undefined;
  onPlayerReady: (() => Promise<unknown>) | undefined;
}

// Leave ordinary frames untouched. Keep large captures within the image tool's
// budget, with the exact same pixels shown in Preview and saved to disk.
async function asDataUrl(file: File) {
  if (file.size > 6 * 1024 * 1024) {
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, Math.sqrt(1_200_000 / (bitmap.width * bitmap.height)));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(bitmap.width * scale));
      canvas.height = Math.max(1, Math.floor(bitmap.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Cannot resize screenshot");
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/png");
    } finally {
      bitmap.close();
    }
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export function Review(props: ReviewProps) {
  return <SessionReview key={props.session.id} {...props} />;
}

function SessionReview({ session, src, submit, cancel, onPlayerReady, chat }: ReviewProps) {
  const { id: videoKey, name, lang: locale } = session;
  const zh = locale === "zh";
  const vscode = !!(window.__VM_HOST__ && window.acquireVsCodeApi);
  const submitLabel = vscode ? (zh ? "保存批注" : "Save review") : (zh ? "提交批注" : "Submit review");
  const emptyLabel = zh ? "已框选区域" : "Selected area";
  const [store] = useState(() => new VideoMarkupStore());
  const [comment, setComment] = useState("");
  const [preview, setPreview] = useState(false);
  const [loading, setLoading] = useState(false);
  const [videoError, setVideoError] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<"draft" | "working" | "submitted" | "cancelled">("draft");
  const stage = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const video = stage.current?.querySelector("video");
    if (!video || !onPlayerReady) return;
    // A mounted iframe or a downloaded file alone does not mean a playable frame is visible.
    let visible = false;
    let reported = false;
    const check = () => {
      if (reported || !visible || document.hidden || video.error ||
          video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return;
      reported = true;
      void onPlayerReady().catch(() => { reported = false; });
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = !!entry && entry.intersectionRatio > 0;
      check();
    });
    observer.observe(video);
    video.addEventListener("loadeddata", check);
    video.addEventListener("playing", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      observer.disconnect();
      video.removeEventListener("loadeddata", check);
      video.removeEventListener("playing", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [onPlayerReady]);
  const images = useRef(new Map<string, string>());
  const adapter = useMemo<DraftSyncAdapter>(() => ({
    async onUpsertImage(id, file) {
      images.current.set(id, await asDataUrl(file));
    },
    onRemoveImage(id) {
      images.current.delete(id);
    },
  }), []);
  const context = { videoKey, adapter, locale, emptyLabel };
  const marks = useSyncExternalStore(store.subscribe, () => store.getMarks(videoKey));
  const prompt = [comment.trim(), formatMarksPromptBlock(name, marks, emptyLabel, locale)]
    .filter(Boolean).join("\n\n");
  const busy = status === "working";
  const pending = loading || marks.some(mark => mark.syncState === "pending");
  const draft = useChatDraft(chat, prompt, marks, images.current, pending);
  const ready = !busy && !pending && !!prompt && marks.every(mark =>
    mark.syncState === "synced" && markImageIds(mark).every(id => images.current.has(id)),
  );

  function retryDraft() {
    store.retrySync(context);
    draft.retry();
    stage.current?.querySelector<HTMLElement>("[data-video-markup-root]")?.focus({ preventScroll: true });
  }

  async function finish(send: boolean) {
    if (busy || (send && !ready)) return;
    setStatus("working");
    setError("");
    stage.current?.querySelector("video")?.pause();
    try {
      if (send) {
        const payload: ReviewPayload = {
          prompt,
          marks: marks.map(mark => ({
            time: mark.time,
            ...(mark.range && { end: mark.range.end }),
            note: mark.note,
            strokes: mark.strokes.map(stroke => ({
              kind: stroke.kind ?? "box",
              points: [...stroke.points],
              ...(stroke.note !== undefined && { note: stroke.note }),
            })),
            images: markImageIds(mark).map(id => images.current.get(id)!),
          })),
        };
        const count = payload.marks.reduce((n, mark) => n + mark.images.length, 0);
        if (count > 128 || new Blob([JSON.stringify(payload)]).size > 96 * 1024 * 1024) {
          throw Error(zh
            ? "批注超过 96 MiB 或 128 张截图。请删减部分批注，分批提交。"
            : "Review exceeds 96 MiB or 128 images. Remove some marks and submit in batches.");
        }
        await submit(payload);
      } else {
        await cancel();
      }
      images.current.clear();
      store.clear();
      setComment("");
      setStatus(send ? "submitted" : "cancelled");
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message :
        zh ? "操作失败，请重试。" : "Something went wrong. Please try again.");
      setStatus("draft");
    }
  }

  if (status === "submitted" || status === "cancelled") {
    const sent = status === "submitted";
    const sentTitle = vscode ? (zh ? "批注已保存" : "Review saved") : (zh ? "批注已提交" : "Review submitted");
    return <main className="review review-result" role="status" data-testid={`review-${status}`} lang={locale}>
      {sent ? <Check size={28} /> : <X size={28} />}
      <h1>{sent ? sentTitle : (zh ? "已取消批注" : "Review cancelled")}</h1>
      <p>{sent && vscode
        ? (zh ? "在 VS Code 通知里点「复制给 Copilot」，粘贴到对话框后发送。"
          : "Choose Copy for Copilot in the VS Code notification, then paste into chat and send.")
        : sent && chat ? (zh ? "在对话中说「已提交」以读取批注。" : "Tell the chat you submitted to retrieve the review.")
          : (zh ? "可以返回对话了。" : "You can return to the conversation.")}</p>
    </main>;
  }

  return <main className={chat ? "review review-chat" : "review"} lang={locale} aria-busy={busy}>
    <header className="review-header">
      <Film size={18} aria-hidden />
      <h1 title={name}>{name}</h1>
      {!chat && <button className="review-text" type="button" data-testid="review-cancel"
        disabled={busy} onClick={() => void finish(false)}>{zh ? "取消" : "Cancel"}</button>}
    </header>
    <div className="review-grid" inert={busy}>
      <div ref={stage} className="review-stage" onErrorCapture={e => {
        if (e.target instanceof HTMLVideoElement) setVideoError(true);
      }}>
        <VideoMarkupPlayer mode="expanded" crossOrigin={src.startsWith("https:") ? "anonymous" : undefined}
          src={src} name={name} videoKey={videoKey} locale={locale} store={store}
          adapter={adapter} onCapturePendingChange={setLoading} />
        {videoError && <p className="review-error" role="alert">{zh
          ? "视频无法播放，请检查文件是否可用，或改用 H.264 编码的 MP4。"
          : "Video unavailable. Check the file or use an H.264 MP4."}</p>}
      </div>
      {chat && <div className="chat-caption">
        <span role="status">
          {draft.state === "failed" ? (zh ? "同步失败，请核对草稿" : "Sync failed. Check draft")
            : draft.state === "oversize" ? (zh ? "草稿未更新，请删减批注" : "Draft unchanged · Remove some marks")
            : draft.state === "detached" ? (zh ? "批注已从草稿移除" : "Removed from draft")
            : draft.state === "saving" ? (zh ? "正在更新草稿…" : "Updating draft…")
            : draft.state === "attached" ? (zh ? "已附到草稿，发送前可修改" : "Attached to draft · Edit before sending")
            : prompt ? (zh ? "待提交" : "Ready to submit")
            : (zh ? "拖框写批注，回车继续看" : "Drag to annotate · Enter to resume")}
        </span>
        {draft.state === "detached" && <button className="review-text" onClick={retryDraft}>
          {zh ? "重新添加" : "Reattach"}
        </button>}
        {draft.state === "failed" && <button className="review-text" onClick={retryDraft}>{zh ? "重试" : "Retry"}</button>}
        {!!prompt && <button type="button" className="review-text" data-testid="review-preview"
          aria-expanded={preview} onClick={() => setPreview(!preview)}>
          <ListChecks size={15} />{preview ? (zh ? "收起" : "Hide") : (zh ? "核对" : "Review")}
        </button>}
        {!chat.attach && !!prompt && <button className="review-submit" data-testid="review-submit"
          disabled={!ready} onClick={() => void finish(true)}>{submitLabel}</button>}
        {error && <p className="review-error" role="alert">{error}</p>}
      </div>}
      {(!chat || (preview && prompt)) && <section className="review-notes">
        {!chat && <div className="review-heading">
          <h2>{zh ? "批注" : "Notes"}{marks.length > 0 && <span>{marks.length}</span>}</h2>
          {!!prompt && <button type="button" className="review-text" data-testid="review-preview"
            aria-expanded={preview} onClick={() => setPreview(!preview)}>
            <ListChecks size={16} />{preview ? (zh ? "返回编辑" : "Edit notes") : (zh ? "核对" : "Preview")}
          </button>}
        </div>}
        {preview && prompt ? (
          <div className="review-list">
            <pre data-testid="review-prompt">{prompt}</pre>
            {marks.map(mark => <div key={mark.id} className="review-screens">
              <time>{mark.timecode}</time>
              {markImageIds(mark).map(id => {
                const image = images.current.get(id);
                return image && <img key={id} alt={mark.timecode} src={image} />;
              })}
            </div>)}
          </div>
        ) : (
          <div className="review-list">
            {!marks.length && <div className="review-empty">
              <MessageSquare aria-hidden size={21} strokeWidth={1.6} />
              <p>{zh ? "在视频上拖框，松手就能写。" : "Drag a box on the video to leave a note."}</p>
              <span>{zh ? "按回车继续播放，看完一起提交。" : "Press Enter to keep watching. Submit when ready."}</span>
            </div>}
            {marks.map(mark => {
              const jump = () => {
                store.jumpToMark(videoKey, mark.id);
                stage.current?.scrollIntoView({ block: "nearest" });
              };
              const edit = (label: string, value: string, strokeId?: string) => (
                <input key={strokeId ?? "frame"} className="review-input" value={value}
                  aria-label={mark.timecode + " " + label} placeholder={label}
                  onChange={e => store.setNote({ ...context, markId: mark.id, strokeId, note: e.target.value })} />
              );
              return <article key={mark.id} data-testid="review-mark">
                <div className="review-row">
                  <button type="button" className="review-jump" onClick={jump}
                    title={zh ? "跳到此处" : "Jump to mark"}>
                    {markImageIds(mark).map(id => {
                      const image = images.current.get(id);
                      return image && <img key={id} src={image} alt="" />;
                    })}
                    <time>{mark.timecode}</time>
                  </button>
                  <button type="button" className="review-text review-remove"
                    aria-label={(zh ? "删除批注 " : "Remove mark ") + mark.timecode}
                    onClick={() => store.removeMark({ ...context, markId: mark.id })}><X size={16} /></button>
                </div>
                {mark.range ? edit(zh ? "片段" : "Clip", mark.note) :
                  mark.frameNoteIndex !== undefined && edit(zh ? "整帧" : "Whole frame", mark.note)}
                {mark.strokes.map((stroke, i) => edit(
                  (zh ? "区域 " : "Region ") + (i + 1), stroke.note ?? "", stroke.id,
                ))}
              </article>;
            })}
          </div>
        )}
        {!chat && <div className="review-footer">
          {!(preview && prompt) && <textarea data-testid="review-comment" rows={2} value={comment}
            aria-label={zh ? "整体意见" : "Overall feedback"}
            placeholder={zh ? "补充整体意见（可选）" : "Overall feedback (optional)"}
            onChange={e => setComment(e.target.value)} />}
          <button type="button" data-testid="review-submit" disabled={!ready}
            onClick={() => void finish(true)} className="review-submit">
            {busy ? (zh ? "处理中…" : "Working…") : pending ? (zh ? "准备截图…" : "Preparing images…")
              : submitLabel}
            <ArrowUpRight size={16} aria-hidden />
          </button>
          {error && <p role="alert" className="review-error">{error}</p>}
        </div>}
      </section>}
    </div>
  </main>;
}
