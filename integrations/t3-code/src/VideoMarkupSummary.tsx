import { FilmIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect } from "react";
import * as Schema from "effect/Schema";
import { AssetResource } from "@t3tools/contracts/assets";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import {
  buildAttachmentVideoPreview,
  buildExpandedImagePreview,
  type ExpandedImagePreview,
} from "../../components/chat/ExpandedImagePreview";
import { toastManager } from "../../components/ui/toast";
import { setPendingVideoOpenIntent } from "./frameCapture";
import { vmText } from "./videoMarkupLocale";
import {
  removeVideoMarkupMark,
  retryVideoMarkupSync,
  useVideoMarkupBuckets,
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
  return buckets.map((bucket) => {
    const { marks, mediaName, videoKey } = bucket;
    if (!marks.length) return null;
    return (
      <div
        key={videoKey}
        data-video-review=""
        className="flex min-w-0 items-center gap-2 overflow-x-auto py-1 text-xs"
      >
        <FilmIcon className="size-3.5 shrink-0 text-muted-foreground" />
        {(!bucket.compact || buckets.length > 1) && (
          <span title={mediaName} className="max-w-[32%] shrink-0 truncate font-medium">
            {mediaName}
          </span>
        )}
        <span className="shrink-0 text-muted-foreground">
          {vmText(`${marks.length} 处`, `${marks.length} ${marks.length === 1 ? "mark" : "marks"}`)}
        </span>
        {marks.map((mark) => {
          const target = { threadKey, videoKey, markId: mark.id };
          return (
            <div key={mark.id} className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                title={mark.note || mediaName}
                data-video-jump={mark.timecode}
                onClick={() => jump(bucket, mark)}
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
    );
  });
}
