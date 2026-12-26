import { useSyncExternalStore } from "react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import { releaseAttachmentUpload } from "../../lib/attachmentUploadQueue";
import type { MediaActionSource } from "../../components/media/MediaActions";
import { formatTimecode, type CapturedMediaFrame } from "./frameCapture";

export interface MarkupPoint {
  readonly x: number;
  readonly y: number;
}

export interface FreehandStroke {
  readonly id: string;
  readonly kind?: "box" | "freehand" | undefined;
  readonly points: ReadonlyArray<MarkupPoint>;
}

export interface VideoMarkupMark {
  readonly id: string;
  readonly imageId: string;
  readonly time: number;
  readonly timecode: string;
  readonly strokes: ReadonlyArray<FreehandStroke>;
  readonly note: string;
  readonly baseFrame: CapturedMediaFrame;
  readonly updatedAt: number;
}

interface VideoMarkupBucket {
  readonly threadKey: string | null;
  readonly videoKey: string;
  readonly mediaName: string;
  readonly marks: ReadonlyArray<VideoMarkupMark>;
  lastPromptBlock: string;
}

export const MARK_TIME_MERGE_WINDOW_SEC = 0.2;
const EMPTY_MARKS: ReadonlyArray<VideoMarkupMark> = [];

const buckets = new Map<string, VideoMarkupBucket>();
const listeners = new Set<() => void>();
const syncSeqByMarkId = new Map<string, number>();

function emit() {
  for (const listener of listeners) listener();
}

export function buildVideoMarkupKey(input: {
  readonly actionsSource?: MediaActionSource | undefined;
  readonly originalUrl?: string | undefined;
  readonly src?: string | null | undefined;
  readonly name: string;
}): string {
  const asset = input.actionsSource?.asset;
  if (asset) return `asset:${asset.environmentId}:${JSON.stringify(asset.resource)}`;
  const ref = input.actionsSource?.reference;
  if (ref?.kind === "file") return `file:${ref.path}`;
  if (ref?.kind === "url") return `url:${ref.url}`;
  if (input.originalUrl) return `orig:${input.originalUrl}`;
  if (input.src) return `src:${input.src.split("#", 1)[0]}`;
  return `name:${input.name}`;
}

function bucketId(threadKey: string | null | undefined, videoKey: string): string {
  return `${threadKey ?? "__local__"}::${videoKey}`;
}

function ensureBucket(
  threadKey: string | null | undefined,
  videoKey: string,
  mediaName: string,
): VideoMarkupBucket {
  const key = bucketId(threadKey, videoKey);
  const existing = buckets.get(key);
  if (existing) return existing;
  const created: VideoMarkupBucket = {
    threadKey: threadKey ?? null,
    videoKey,
    mediaName,
    marks: EMPTY_MARKS,
    lastPromptBlock: "",
  };
  buckets.set(key, created);
  return created;
}

export function getVideoMarks(
  threadKey: string | null | undefined,
  videoKey: string,
): ReadonlyArray<VideoMarkupMark> {
  return buckets.get(bucketId(threadKey, videoKey))?.marks ?? EMPTY_MARKS;
}

export function useVideoMarks(
  threadKey: string | null | undefined,
  videoKey: string,
): ReadonlyArray<VideoMarkupMark> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => getVideoMarks(threadKey, videoKey),
  );
}

export function findMarkNearTime(
  marks: ReadonlyArray<VideoMarkupMark>,
  time: number,
  toleranceSec = MARK_TIME_MERGE_WINDOW_SEC,
): VideoMarkupMark | null {
  let best: VideoMarkupMark | null = null;
  let bestDist = Infinity;
  for (const mark of marks) {
    const dist = Math.abs(mark.time - time);
    if (dist <= toleranceSec && dist < bestDist) {
      best = mark;
      bestDist = dist;
    }
  }
  return best;
}

export function drawMarkupStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: ReadonlyArray<FreehandStroke>,
  width: number,
  height: number,
) {
  const scale = Math.max(0.9, Math.min(2.4, Math.min(width, height) / 480));
  const coreWidth = Math.max(3, 3.6 * scale);
  const haloWidth = coreWidth + Math.max(2.4, 3 * scale);

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    const pts = stroke.points.map((p) => ({ x: p.x * width, y: p.y * height }));
    if (stroke.kind !== "freehand") {
      const start = pts[0]!;
      const end = pts[pts.length - 1]!;
      const x = Math.min(start.x, end.x);
      const y = Math.min(start.y, end.y);
      const bw = Math.abs(end.x - start.x);
      const bh = Math.abs(end.y - start.y);
      if (bw < 2 && bh < 2) continue;
      const radius = Math.min(8 * scale, bw / 4, bh / 4);
      const traceBox = () => {
        ctx.beginPath();
        ctx.roundRect(x, y, bw, bh, radius);
      };

      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255, 59, 48, 0.12)";
      traceBox();
      ctx.fill();

      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = 5 * scale;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = haloWidth;
      traceBox();
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ff3b30";
      ctx.lineWidth = coreWidth;
      traceBox();
      ctx.stroke();
      continue;
    }

    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
        const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
        ctx.quadraticCurveTo(pts[i]!.x, pts[i]!.y, midX, midY);
      }
      const last = pts[pts.length - 1]!;
      ctx.lineTo(last.x, last.y);
    };

    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 5 * scale;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = haloWidth;
    trace();
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#ff3b30";
    ctx.lineWidth = coreWidth;
    trace();
    ctx.stroke();
  }
  ctx.restore();
}

export async function renderMarkedFramePng(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "baseFrame">,
): Promise<File | null> {
  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = mark.baseFrame.dataUrl;
  });
  if (!img) return null;

  const canvas = document.createElement("canvas");
  canvas.width = mark.baseFrame.width;
  canvas.height = mark.baseFrame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const scale = Math.max(0.55, Math.min(2.0, Math.min(canvas.width, canvas.height) / 520));
  const badgeText = `${mediaName} · ${mark.timecode}`;
  ctx.save();
  ctx.font = `600 ${Math.round(13 * scale)}px ui-monospace, SFMono-Regular, monospace`;
  const metrics = ctx.measureText(badgeText);
  const padX = 10 * scale;
  const padY = 6 * scale;
  const bw = metrics.width + padX * 2;
  const bh = 22 * scale + padY;
  ctx.fillStyle = "rgba(11, 13, 18, 0.72)";
  ctx.beginPath();
  ctx.roundRect(12 * scale, 12 * scale, bw, bh, 6 * scale);
  ctx.fill();
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, 12 * scale + padX, 12 * scale + bh / 2);
  ctx.restore();

  drawMarkupStrokes(ctx, mark.strokes, canvas.width, canvas.height);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png"),
  );
  if (!blob) return null;
  const cleanBase = mediaName
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-\u4e00-\u9fa5]/g, "_");
  const stamp = mark.timecode.replace(/[:]/g, "-");
  const fileName = `${cleanBase}_at_${stamp}.png`;
  return new File([blob], fileName, { type: "image/png" });
}

function formatVideoPromptBlock(
  mediaName: string,
  marks: ReadonlyArray<VideoMarkupMark>,
): string {
  if (marks.length === 0) return "";
  return [...marks]
    .sort((a, b) => a.time - b.time)
    .map((m) => {
      const note = m.note.trim();
      return note
        ? `[${mediaName} @ ${m.timecode}] ${note}`
        : `[${mediaName} @ ${m.timecode}] (selected area)`;
    })
    .join("\n");
}

function syncPromptToDraft(bucket: VideoMarkupBucket) {
  if (!bucket.threadKey) return;
  const target = parseScopedThreadKey(bucket.threadKey);
  if (!target) return;
  const store = useComposerDraftStore.getState();
  const existing = store.draftsByThreadKey[bucket.threadKey]?.prompt ?? "";
  const nextBlock = formatVideoPromptBlock(bucket.mediaName, bucket.marks);
  const prevBlock = bucket.lastPromptBlock;

  let nextPrompt: string;
  if (prevBlock && existing.includes(prevBlock)) {
    nextPrompt = existing.replace(prevBlock, nextBlock).replace(/\n{3,}/g, "\n\n").trim();
  } else if (nextBlock) {
    nextPrompt = existing.trim() ? `${existing.trimEnd()}\n\n${nextBlock}` : nextBlock;
  } else {
    nextPrompt = existing;
  }

  bucket.lastPromptBlock = nextBlock;
  if (nextPrompt !== existing) {
    store.setPrompt(target, nextPrompt);
  }
}

async function syncMarkImageToDraft(
  bucket: VideoMarkupBucket,
  mark: VideoMarkupMark,
  onAttachFallback?: (readFile: () => Promise<File>) => Promise<void>,
) {
  const seq = (syncSeqByMarkId.get(mark.id) ?? 0) + 1;
  syncSeqByMarkId.set(mark.id, seq);

  const file = await renderMarkedFramePng(bucket.mediaName, mark);
  if (!file) return;
  if (syncSeqByMarkId.get(mark.id) !== seq) return;
  const latestBucket = buckets.get(bucketId(bucket.threadKey, bucket.videoKey));
  if (!latestBucket?.marks.some((m) => m.id === mark.id)) return;

  if (!bucket.threadKey) {
    if (onAttachFallback) await onAttachFallback(async () => file);
    return;
  }
  const target = parseScopedThreadKey(bucket.threadKey);
  if (!target) return;

  const store = useComposerDraftStore.getState();
  const draft = store.draftsByThreadKey[bucket.threadKey];
  const existsInDraft = draft?.images.some((img) => img.id === mark.imageId) ?? false;
  if (existsInDraft) {
    releaseAttachmentUpload(mark.imageId);
    store.replaceImageFile(target, mark.imageId, file);
  } else {
    store.addImage(target, {
      type: "image",
      id: mark.imageId,
      name: file.name,
      mimeType: "image/png",
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
      file,
    });
  }
}

function removeMarkImageFromDraft(threadKey: string | null, imageId: string) {
  if (!threadKey) return;
  const target = parseScopedThreadKey(threadKey);
  if (!target) return;
  releaseAttachmentUpload(imageId);
  useComposerDraftStore.getState().removeImage(target, imageId);
}

export function addVideoMarkupStroke(input: {
  readonly threadKey: string | null | undefined;
  readonly videoKey: string;
  readonly mediaName: string;
  readonly time: number;
  readonly stroke: FreehandStroke;
  readonly baseFrame: CapturedMediaFrame;
  readonly onAttachFallback?: ((readFile: () => Promise<File>) => Promise<void>) | undefined;
}): VideoMarkupMark {
  const bucket = ensureBucket(input.threadKey, input.videoKey, input.mediaName);
  const existing = findMarkNearTime(bucket.marks, input.time);
  const now = Date.now();
  let updatedMark: VideoMarkupMark;
  let nextMarks: ReadonlyArray<VideoMarkupMark>;

  if (existing) {
    updatedMark = {
      ...existing,
      strokes: [...existing.strokes, input.stroke],
      updatedAt: now,
    };
    nextMarks = bucket.marks.map((m) => (m.id === existing.id ? updatedMark : m));
  } else {
    const id = `vmark-${now}-${Math.random().toString(36).slice(2, 6)}`;
    updatedMark = {
      id,
      imageId: `t3-vmark-${id}`,
      time: input.time,
      timecode: formatTimecode(input.time),
      strokes: [input.stroke],
      note: "",
      baseFrame: input.baseFrame,
      updatedAt: now,
    };
    nextMarks = [...bucket.marks, updatedMark].sort((a, b) => a.time - b.time);
  }

  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(bucketId(input.threadKey, input.videoKey), nextBucket);
  syncPromptToDraft(nextBucket);
  emit();
  void syncMarkImageToDraft(nextBucket, updatedMark, input.onAttachFallback);
  return updatedMark;
}

export function setVideoMarkupNote(input: {
  readonly threadKey: string | null | undefined;
  readonly videoKey: string;
  readonly markId: string;
  readonly note: string;
}): void {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  if (!bucket) return;
  const nextMarks = bucket.marks.map((m) =>
    m.id === input.markId ? { ...m, note: input.note, updatedAt: Date.now() } : m,
  );
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptToDraft(nextBucket);
  emit();
}

export function nudgeVideoMarkupFrame(input: {
  readonly threadKey: string | null | undefined;
  readonly videoKey: string;
  readonly markId: string;
  readonly time: number;
  readonly baseFrame: CapturedMediaFrame;
}): void {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  if (!bucket) return;
  let updatedMark: VideoMarkupMark | null = null;
  const nextMarks = bucket.marks
    .map((m) => {
      if (m.id !== input.markId) return m;
      updatedMark = {
        ...m,
        time: input.time,
        timecode: formatTimecode(input.time),
        baseFrame: input.baseFrame,
        updatedAt: Date.now(),
      };
      return updatedMark;
    })
    .sort((a, b) => a.time - b.time);
  if (!updatedMark) return;
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptToDraft(nextBucket);
  emit();
  void syncMarkImageToDraft(nextBucket, updatedMark);
}

export function removeVideoMarkupMark(input: {
  readonly threadKey: string | null | undefined;
  readonly videoKey: string;
  readonly markId: string;
}): void {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  if (!bucket) return;
  const target = bucket.marks.find((m) => m.id === input.markId);
  if (!target) return;
  const nextMarks = bucket.marks.filter((m) => m.id !== input.markId);
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  removeMarkImageFromDraft(nextBucket.threadKey, target.imageId);
  syncPromptToDraft(nextBucket);
  emit();
}

export function undoVideoMarkupStroke(input: {
  readonly threadKey: string | null | undefined;
  readonly videoKey: string;
  readonly preferredMarkId?: string | null | undefined;
}): { readonly undoneTimecode: string; readonly removedMark: boolean } | null {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  if (!bucket || bucket.marks.length === 0) return null;

  const target =
    (input.preferredMarkId
      ? bucket.marks.find((m) => m.id === input.preferredMarkId)
      : undefined) ??
    [...bucket.marks].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (!target) return null;

  if (target.strokes.length <= 1) {
    removeVideoMarkupMark({
      threadKey: input.threadKey,
      videoKey: input.videoKey,
      markId: target.id,
    });
    return { undoneTimecode: target.timecode, removedMark: true };
  }

  const updatedMark: VideoMarkupMark = {
    ...target,
    strokes: target.strokes.slice(0, -1),
    updatedAt: Date.now(),
  };
  const nextMarks = bucket.marks.map((m) => (m.id === target.id ? updatedMark : m));
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptToDraft(nextBucket);
  emit();
  void syncMarkImageToDraft(nextBucket, updatedMark);
  return { undoneTimecode: target.timecode, removedMark: false };
}
