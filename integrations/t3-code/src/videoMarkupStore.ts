import { useSyncExternalStore } from "react";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { fileContextReference } from "../../lib/composerContextRecords";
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
  readonly lastPromptLine?: string | undefined;
}

export interface PromptLineSyncUpdate {
  readonly clearedVideoKey?: string | undefined;
  readonly prevLine: string | null;
  readonly prevPrefix: string | null;
  readonly nextLine: string | null;
  readonly mediaName: string;
}

interface VideoMarkupBucket {
  readonly threadKey: string | null;
  readonly videoKey: string;
  readonly mediaName: string;
  readonly marks: ReadonlyArray<VideoMarkupMark>;
}

interface BadgeAnchor {
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

export const MARK_TIME_MERGE_WINDOW_SEC = 0.2;
const EMPTY_MARKS: ReadonlyArray<VideoMarkupMark> = [];

const buckets = new Map<string, VideoMarkupBucket>();
const listeners = new Set<() => void>();
const syncSeqByMarkId = new Map<string, number>();
const syncedImageIds = new Set<string>();
let reconcilingExternal = false;

function emit() {
  for (const listener of listeners) listener();
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}

export function formatStrokesCoords(
  strokes: ReadonlyArray<FreehandStroke>,
  locale: "zh" | "en" = "en",
): string {
  const boundsList: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pt of stroke.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
    boundsList.push({
      x1: clampPercent(minX),
      y1: clampPercent(minY),
      x2: clampPercent(maxX),
      y2: clampPercent(maxY),
    });
  }
  if (boundsList.length === 0) return "";
  if (boundsList.length === 1) {
    const b = boundsList[0]!;
    const label = locale === "zh" ? "区域" : "box";
    return `(${label} ${b.x1}%,${b.y1}%→${b.x2}%,${b.y2}%)`;
  }
  return `(${boundsList.map((b, i) => `#${i + 1} ${b.x1}%,${b.y1}%→${b.x2}%,${b.y2}%`).join("; ")})`;
}

export function formatMarkPromptLine(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "note">,
  emptyLabel = "(selected area)",
  locale: "zh" | "en" = "en",
): string {
  const coords = formatStrokesCoords(mark.strokes, locale);
  const note = mark.note.trim() || emptyLabel;
  return coords
    ? `[${mediaName} @ ${mark.timecode}] ${coords} ${note}`
    : `[${mediaName} @ ${mark.timecode}] ${note}`;
}

function extractTimecodeFromLine(line: string, mediaPrefix: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith(mediaPrefix)) return null;
  const closeIdx = trimmed.indexOf("]", mediaPrefix.length);
  if (closeIdx === -1) return null;
  return trimmed.slice(mediaPrefix.length, closeIdx);
}

export function syncPromptLine(
  existingPrompt: string,
  update: PromptLineSyncUpdate,
): string {
  const lines = existingPrompt.length > 0 ? existingPrompt.split("\n") : [];
  let matchIdx = -1;

  if (update.prevLine) {
    const trimmedPrev = update.prevLine.trim();
    matchIdx = lines.findIndex((line) => line === update.prevLine || line.trim() === trimmedPrev);
  }
  if (matchIdx === -1 && update.prevPrefix) {
    const prefix = update.prevPrefix;
    matchIdx = lines.findIndex((line) => line.trimStart().startsWith(prefix));
  }

  if (matchIdx !== -1) {
    if (update.nextLine) {
      lines[matchIdx] = update.nextLine;
      return lines.join("\n");
    }
    lines.splice(matchIdx, 1);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  if (!update.nextLine) return existingPrompt;

  const mediaPrefix = `[${update.mediaName} @ `;
  const nextTimecode = extractTimecodeFromLine(update.nextLine, mediaPrefix);
  const matchingIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trimStart().startsWith(mediaPrefix)) matchingIndices.push(i);
  }
  if (matchingIndices.length > 0) {
    if (nextTimecode !== null) {
      for (const idx of matchingIndices) {
        const lineTc = extractTimecodeFromLine(lines[idx]!, mediaPrefix);
        if (lineTc !== null && lineTc > nextTimecode) {
          lines.splice(idx, 0, update.nextLine);
          return lines.join("\n");
        }
      }
    }
    const lastIdx = matchingIndices[matchingIndices.length - 1]!;
    lines.splice(lastIdx + 1, 0, update.nextLine);
    return lines.join("\n");
  }

  return existingPrompt.trim()
    ? `${existingPrompt.trimEnd()}\n\n${update.nextLine}`
    : update.nextLine;
}

const DRAFT_VIDEO_PREFIX = "draft-video:";

export function buildVideoMarkupKey(input: {
  readonly draftFileId?: string | undefined;
  readonly threadKey?: string | undefined;
  readonly actionsSource?: MediaActionSource | undefined;
  readonly originalUrl?: string | undefined;
  readonly src?: string | null | undefined;
  readonly name: string;
}): string {
  // Opening a draft attachment twice creates different blob URLs for the same video.
  if (input.draftFileId) return DRAFT_VIDEO_PREFIX + input.draftFileId;
  const asset = input.actionsSource?.asset;
  const resource = asset?.resource;
  if (input.threadKey && asset && resource?._tag === "attachment") {
    const draft = useComposerDraftStore.getState().draftsByThreadKey[input.threadKey];
    const file = draft?.files.find(
      (entry) => entry.uploadEnvironmentId === asset.environmentId &&
        entry.uploadedAttachmentId === resource.attachmentId,
    );
    if (file) return DRAFT_VIDEO_PREFIX + file.id;
  }
  if (asset) return `asset:${asset.environmentId}:${JSON.stringify(asset.resource)}`;
  const ref = input.actionsSource?.reference;
  if (ref?.kind === "file") return `file:${ref.path}`;
  if (ref?.kind === "url") return `url:${ref.url}`;
  if (input.originalUrl) return `orig:${input.originalUrl}`;
  if (input.src) return `src:${input.src.split("#", 1)[0]}`;
  return `name:${input.name}`;
}

// Drop only the standalone chip for this draft video. Keep the file and inline prose.
function withoutVideoChip(prompt: string, threadKey: string, videoKey?: string): string {
  if (!videoKey?.startsWith(DRAFT_VIDEO_PREFIX)) return prompt;
  const draft = useComposerDraftStore.getState().draftsByThreadKey[threadKey];
  const file = draft?.files.find((entry) => DRAFT_VIDEO_PREFIX + entry.id === videoKey);
  if (!file) return prompt;
  const chip = formatInlineContextReference(fileContextReference(file));
  const lines = prompt.split("\n");
  const index = lines.findIndex((line) => line.trim() === chip);
  if (index < 0) return prompt;
  lines.splice(index, 1);
  if (lines[index] === "") lines.splice(index, 1);
  return lines.join("\n").trimEnd();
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
  const badgeAnchors: BadgeAnchor[] = [];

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
      badgeAnchors.push({ label: String(badgeAnchors.length + 1), x, y });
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

    badgeAnchors.push({
      label: String(badgeAnchors.length + 1),
      x: pts[0]!.x,
      y: pts[0]!.y,
    });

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

  if (badgeAnchors.length >= 2) {
    const r = Math.max(9.5, 10.5 * scale);
    const pad = r + 2.5 * scale;
    const fontSize = Math.round(11.5 * scale);
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const anchor of badgeAnchors) {
      const cx = Math.max(pad, Math.min(width - pad, anchor.x));
      const cy = Math.max(pad, Math.min(height - pad, anchor.y));

      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 4 * scale;
      ctx.fillStyle = "#ff3b30";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(1.8, 2 * scale);
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.fillText(anchor.label, cx, cy + 0.5 * scale);
    }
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

function syncPromptLineToDraft(threadKey: string | null, update: PromptLineSyncUpdate) {
  if (!threadKey) return;
  const target = parseScopedThreadKey(threadKey);
  if (!target) return;
  const store = useComposerDraftStore.getState();
  const existing = store.draftsByThreadKey[threadKey]?.prompt ?? "";
  const nextPrompt = withoutVideoChip(syncPromptLine(existing, update), threadKey, update.clearedVideoKey);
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
  syncedImageIds.add(mark.imageId);
}

function removeMarkImageFromDraft(threadKey: string | null, imageId: string) {
  if (!threadKey) return;
  const target = parseScopedThreadKey(threadKey);
  if (!target) return;
  releaseAttachmentUpload(imageId);
  useComposerDraftStore.getState().removeImage(target, imageId);
}

/**
 * Bidirectional draft sync: reconciles synced marks against the external composer
 * draft's current image set. Any mark whose rendered PNG was already synced and
 * then deleted externally (or cleared on send) is removed along with its prompt line.
 */
export function reconcileExternalImages(
  threadKey: string | null | undefined,
  videoKey: string,
  presentImageIds: ReadonlySet<string>,
): void {
  const key = bucketId(threadKey, videoKey);
  const bucket = buckets.get(key);
  if (!bucket || bucket.marks.length === 0) return;

  const removed: VideoMarkupMark[] = [];
  const remaining: VideoMarkupMark[] = [];
  for (const mark of bucket.marks) {
    if (syncedImageIds.has(mark.imageId) && !presentImageIds.has(mark.imageId)) {
      removed.push(mark);
      syncedImageIds.delete(mark.imageId);
      syncSeqByMarkId.delete(mark.id);
    } else {
      remaining.push(mark);
    }
  }
  if (removed.length === 0) return;

  buckets.set(key, { ...bucket, marks: remaining });
  for (const mark of removed) {
    syncPromptLineToDraft(bucket.threadKey, {
      clearedVideoKey: remaining.length === 0 ? bucket.videoKey : undefined,
      prevLine: mark.lastPromptLine ?? null,
      prevPrefix: `[${bucket.mediaName} @ ${mark.timecode}]`,
      nextLine: null,
      mediaName: bucket.mediaName,
    });
  }
  emit();
}

export function clearVideo(threadKey: string | null | undefined, videoKey: string): void {
  const key = bucketId(threadKey, videoKey);
  const bucket = buckets.get(key);
  if (!bucket) return;
  for (const mark of bucket.marks) {
    syncedImageIds.delete(mark.imageId);
    syncSeqByMarkId.delete(mark.id);
  }
  buckets.delete(key);
  emit();
}

// Keep T3 Code's composer draft and video marks bidirectionally synchronized.
useComposerDraftStore.subscribe((state) => {
  if (reconcilingExternal || buckets.size === 0) return;
  reconcilingExternal = true;
  try {
    for (const bucket of [...buckets.values()]) {
      if (!bucket.threadKey || bucket.marks.length === 0) continue;
      const draft = state.draftsByThreadKey[bucket.threadKey];
      const presentIds = new Set((draft?.images ?? []).map((img) => img.id));
      reconcileExternalImages(bucket.threadKey, bucket.videoKey, presentIds);
    }
  } finally {
    reconcilingExternal = false;
  }
});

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
  let prevLine: string | null = null;
  let prevPrefix: string | null = null;

  if (existing) {
    prevLine = existing.lastPromptLine ?? null;
    prevPrefix = `[${bucket.mediaName} @ ${existing.timecode}]`;
    const candidate: VideoMarkupMark = {
      ...existing,
      strokes: [...existing.strokes, input.stroke],
      updatedAt: now,
    };
    updatedMark = {
      ...candidate,
      lastPromptLine: formatMarkPromptLine(bucket.mediaName, candidate),
    };
    nextMarks = bucket.marks.map((m) => (m.id === existing.id ? updatedMark : m));
  } else {
    const id = `vmark-${now}-${Math.random().toString(36).slice(2, 6)}`;
    const candidate: VideoMarkupMark = {
      id,
      imageId: `t3-vmark-${id}`,
      time: input.time,
      timecode: formatTimecode(input.time),
      strokes: [input.stroke],
      note: "",
      baseFrame: input.baseFrame,
      updatedAt: now,
    };
    updatedMark = {
      ...candidate,
      lastPromptLine: formatMarkPromptLine(bucket.mediaName, candidate),
    };
    nextMarks = [...bucket.marks, updatedMark].sort((a, b) => a.time - b.time);
  }

  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(bucketId(input.threadKey, input.videoKey), nextBucket);
  syncPromptLineToDraft(nextBucket.threadKey, {
    prevLine,
    prevPrefix,
    nextLine: updatedMark.lastPromptLine ?? null,
    mediaName: nextBucket.mediaName,
  });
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
  const existing = bucket.marks.find((m) => m.id === input.markId);
  if (!existing) return;
  const prevLine = existing.lastPromptLine ?? null;
  const prevPrefix = `[${bucket.mediaName} @ ${existing.timecode}]`;
  const candidate: VideoMarkupMark = { ...existing, note: input.note, updatedAt: Date.now() };
  const updatedMark: VideoMarkupMark = {
    ...candidate,
    lastPromptLine: formatMarkPromptLine(bucket.mediaName, candidate),
  };
  const nextMarks = bucket.marks.map((m) => (m.id === input.markId ? updatedMark : m));
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptLineToDraft(nextBucket.threadKey, {
    prevLine,
    prevPrefix,
    nextLine: updatedMark.lastPromptLine ?? null,
    mediaName: nextBucket.mediaName,
  });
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
  const existing = bucket.marks.find((m) => m.id === input.markId);
  if (!existing) return;
  const prevLine = existing.lastPromptLine ?? null;
  const prevPrefix = `[${bucket.mediaName} @ ${existing.timecode}]`;
  const candidate: VideoMarkupMark = {
    ...existing,
    time: input.time,
    timecode: formatTimecode(input.time),
    baseFrame: input.baseFrame,
    updatedAt: Date.now(),
  };
  const updatedMark: VideoMarkupMark = {
    ...candidate,
    lastPromptLine: formatMarkPromptLine(bucket.mediaName, candidate),
  };
  const nextMarks = bucket.marks
    .map((m) => (m.id === input.markId ? updatedMark : m))
    .sort((a, b) => a.time - b.time);
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptLineToDraft(nextBucket.threadKey, {
    prevLine,
    prevPrefix,
    nextLine: updatedMark.lastPromptLine ?? null,
    mediaName: nextBucket.mediaName,
  });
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
  syncedImageIds.delete(target.imageId);
  syncSeqByMarkId.delete(target.id);
  removeMarkImageFromDraft(nextBucket.threadKey, target.imageId);
  syncPromptLineToDraft(nextBucket.threadKey, {
    clearedVideoKey: nextMarks.length === 0 ? bucket.videoKey : undefined,
    prevLine: target.lastPromptLine ?? null,
    prevPrefix: `[${bucket.mediaName} @ ${target.timecode}]`,
    nextLine: null,
    mediaName: nextBucket.mediaName,
  });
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

  const prevLine = target.lastPromptLine ?? null;
  const prevPrefix = `[${bucket.mediaName} @ ${target.timecode}]`;
  const candidate: VideoMarkupMark = {
    ...target,
    strokes: target.strokes.slice(0, -1),
    updatedAt: Date.now(),
  };
  const updatedMark: VideoMarkupMark = {
    ...candidate,
    lastPromptLine: formatMarkPromptLine(bucket.mediaName, candidate),
  };
  const nextMarks = bucket.marks.map((m) => (m.id === target.id ? updatedMark : m));
  const nextBucket: VideoMarkupBucket = { ...bucket, marks: nextMarks };
  buckets.set(key, nextBucket);
  syncPromptLineToDraft(nextBucket.threadKey, {
    prevLine,
    prevPrefix,
    nextLine: updatedMark.lastPromptLine ?? null,
    mediaName: nextBucket.mediaName,
  });
  emit();
  void syncMarkImageToDraft(nextBucket, updatedMark);
  return { undoneTimecode: target.timecode, removedMark: false };
}
