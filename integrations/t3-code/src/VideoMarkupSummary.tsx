import { ChevronDownIcon, FilmIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import * as Schema from "effect/Schema";
import { AssetResource } from "@t3tools/contracts/assets";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DraftId,
  useComposerDraftStore,
  useComposerThreadDraft,
  videoMarkupAnchorOffset,
} from "../../composerDraftStore";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../../components/chat/ExpandedImagePreview";
import { toastManager } from "../../components/ui/toast";
import { setPendingVideoOpenIntent } from "./frameCapture";
import { vmText } from "./videoMarkupLocale";
import {
  expandVideoMarkupPrompt,
  removeVideoMarkupMark,
  retryVideoMarkupSync,
  useVideoMarkupBuckets,
  videoMarkupAnchor,
  type VideoMarkupBucket,
  type VideoMarkupMark,
} from "./videoMarkupStore";

function videoPreview(threadKey: string, { videoKey, mediaName }: VideoMarkupBucket) {
  const ref = parseScopedThreadKey(threadKey);
  if (!ref) return null;
  const draft = useComposerDraftStore.getState().getComposerDraft(ref);
  const file = draft?.files.find((file) => `draft-video:${file.id}` === videoKey);
  if (file) {
    if (file.file) return buildExpandedImagePreview([file], file.id);
    if (file.uploadedAttachmentId && file.uploadEnvironmentId === ref.environmentId) {
      return buildAttachmentVideoPreview(ref.environmentId, {
        ...file,
        id: file.uploadedAttachmentId,
      });
    }
  }
  // The original timeline player may have been virtualized away while reviewing.
  const prefix = `asset:${ref.environmentId}:`;
  if (!videoKey.startsWith(prefix)) return null;
  try {
    const resource = Schema.decodeUnknownSync(AssetResource)(
      JSON.parse(videoKey.slice(prefix.length)),
    );
    if ("threadId" in resource && resource.threadId !== ref.threadId) return null;
    return {
      index: 0,
      images: [
        {
          type: "video",
          src: null,
          name: mediaName,
          actionsSource: {
            kind: "video",
            name: mediaName,
            src: null,
            asset: { environmentId: ref.environmentId, resource },
          },
        },
      ],
    } satisfies ExpandedImagePreview;
  } catch {
    return null;
  }
}

export function VideoMarkupSummary({
  threadKey,
  onExpand,
}: {
  threadKey: string;
  onExpand: (preview: ExpandedImagePreview) => void;
}) {
  useEffect(() => {
    const warn = (event: Event) => {
      if ((event as CustomEvent).detail?.threadKey !== threadKey) return;
      toastManager.add({
        type: "warning",
        id: "video-markup-storage",
        title: vmText(
          "批注暂时只保存在当前窗口，刷新后可能无法编辑。",
          "Marks are only available in this window and may not be editable after reload.",
        ),
      });
    };
    window.addEventListener("video-markup-storage-error", warn);
    return () => window.removeEventListener("video-markup-storage-error", warn);
  }, [threadKey]);

  const buckets = useVideoMarkupBuckets(threadKey);
  const jump = (bucket: VideoMarkupBucket, mark: VideoMarkupMark) => {
    const handled = !window.dispatchEvent(
      new CustomEvent("video-markup-jump", {
        cancelable: true,
        detail: { threadKey, videoKey: bucket.videoKey, markId: mark.id },
      }),
    );
    if (handled) return;
    const preview = videoPreview(threadKey, bucket);
    const item = preview?.images[0];
    if (preview && item) {
      const paused = { ...item, autoPlay: false };
      setPendingVideoOpenIntent(paused, {
        initialTime: mark.time + 0.0001,
        initialMarkId: mark.id,
      });
      onExpand({ images: [paused], index: 0 });
      return;
    }
    toastManager.add({
      type: "info",
      title: vmText("请先重新打开原视频。", "Reopen the source video to jump to this frame."),
    });
  };
  return buckets.map((bucket) => (
    <VideoReview
      key={JSON.stringify([threadKey, bucket.videoKey])}
      threadKey={threadKey}
      bucket={bucket}
      showName={!bucket.compact || buckets.length > 1}
      onJump={(mark) => jump(bucket, mark)}
      onExpand={onExpand}
    />
  ));
}

interface ReviewProps {
  threadKey: string;
  bucket: VideoMarkupBucket;
  onJump: (mark: VideoMarkupMark) => void;
  onExpand: (preview: ExpandedImagePreview) => void;
}

function VideoReview({ showName, ...props }: ReviewProps & { showName: boolean }) {
  const { threadKey, bucket, onJump } = props;
  const { marks, mediaName, videoKey } = bucket;
  const [open, setOpen] = useState(false);
  const label = vmText("核对发送内容", "Preview outgoing marks");
  return (
    <div data-video-review="" className="min-w-0 py-1 text-xs">
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          title={label}
          data-video-preview=""
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md py-1 text-muted-foreground hover:text-foreground"
        >
          <FilmIcon className="size-3.5" />
          {vmText(
            `核对 ${marks.length} 处`,
            `Preview ${marks.length} ${marks.length === 1 ? "mark" : "marks"}`,
          )}
          <ChevronDownIcon className={open ? "size-3 rotate-180" : "size-3"} />
        </button>
        {showName && (
          <span title={mediaName} className="max-w-[32%] shrink-0 truncate font-medium">
            {mediaName}
          </span>
        )}
        <div className="flex min-w-0 items-center gap-2 overflow-x-auto">
          {marks.map((mark) => {
            const target = { threadKey, videoKey, markId: mark.id };
            return (
              <div key={mark.id} className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title={mark.note || mediaName}
                  data-video-jump={mark.timecode}
                  onClick={() => onJump(mark)}
                  className="cursor-pointer rounded-md bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground hover:bg-accent hover:underline"
                >
                  {mark.timecode}
                </button>
                {mark.syncStatus === "pending" && (
                  <span role="status" className="text-muted-foreground">
                    …
                  </span>
                )}
                {mark.syncStatus === "error" && (
                  <>
                    <button
                      type="button"
                      onClick={() => retryVideoMarkupSync(target)}
                      className="inline-flex items-center gap-1 text-destructive"
                    >
                      <RefreshCwIcon className="size-3" />
                      {vmText("重试", "Retry")}
                    </button>
                    <button
                      type="button"
                      aria-label={vmText("删除失败的批注", "Remove failed mark")}
                      onClick={() => removeVideoMarkupMark(target)}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </div>
      {open && <MarkPreview {...props} />}
    </div>
  );
}

// Read the same draft and PNGs as native send. Strokes alone miss manual edits.
function MarkPreview({ threadKey, bucket, onJump, onExpand }: ReviewProps) {
  const draft = useComposerThreadDraft(parseScopedThreadKey(threadKey) ?? DraftId.make(threadKey));
  const lines = draft.prompt.split("\n");
  const expanded = expandVideoMarkupPrompt(threadKey, draft.prompt).split("\n");
  const { mediaName, compact, videoKey, marks } = bucket;
  return (
    <div
      data-video-preview-content=""
      className="mt-1 max-h-48 space-y-2 overflow-y-auto overscroll-contain rounded-lg bg-muted/50 p-2"
    >
      <div className="truncate text-muted-foreground" title={mediaName}>
        {mediaName}
      </div>
      {marks.map((mark) => {
        const anchor = videoMarkupAnchor(compact ? "" : mediaName, mark);
        const index = lines.findIndex((entry) => videoMarkupAnchorOffset(entry, anchor) >= 0);
        const line = expanded[index];
        const images = mark.imageIds.flatMap(
          (id) => draft.images.find((image) => image.id === id) ?? [],
        );
        const ready = mark.syncStatus === "synced" && images.length === mark.imageIds.length;
        return (
          <div key={mark.id} className="flex items-start gap-2">
            <div className="min-w-0 flex-1 space-y-1">
              <button
                type="button"
                onClick={() => onJump(mark)}
                title={vmText("跳回视频", "Jump to video")}
                className="block max-w-full text-left wrap-anywhere whitespace-pre-wrap hover:underline"
              >
                {line ??
                  vmText(
                    `${mark.timecode} · 未找到对应的草稿行`,
                    `${mark.timecode} · Draft line not found`,
                  )}
              </button>
              {ready ? (
                <div className="flex gap-1">
                  {images.map((image) => (
                    <button
                      type="button"
                      className="min-w-0 rounded-md hover:opacity-80"
                      key={image.id}
                      onClick={() => {
                        const preview = buildExpandedImagePreview(images, image.id);
                        if (preview) onExpand(preview);
                      }}
                    >
                      <img
                        className="h-12 max-w-full rounded-md bg-black/5 object-contain"
                        src={image.previewUrl}
                        alt={image.name}
                      />
                    </button>
                  ))}
                </div>
              ) : (
                <span role="status" className="text-muted-foreground">
                  {mark.syncStatus === "pending"
                    ? vmText("正在准备截图…", "Preparing screenshots…")
                    : vmText(
                        "截图未就绪，请重试或移除。",
                        "Screenshots unavailable. Retry or remove.",
                      )}
                </span>
              )}
            </div>
            <button
              type="button"
              className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label={vmText(
                `移除 ${mark.timecode} 的批注和截图`,
                `Remove mark and screenshots at ${mark.timecode}`,
              )}
              onClick={() => removeVideoMarkupMark({ threadKey, videoKey, markId: mark.id })}
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
