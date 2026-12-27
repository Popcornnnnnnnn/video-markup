import { useEffect, useSyncExternalStore } from "react";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import { vmText } from "./videoMarkupLocale";
import { sameVideoFrame } from "./videoMarkupTiming";
import { loadVideoMarkupBuckets, saveVideoMarkupBucket } from "./videoMarkupPersistence";
import { formatInlineContextReference } from "@t3tools/client-runtime/composer-editor/inline-context-references";
import { fileContextReference } from "../../lib/composerContextRecords";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DraftId,
  resolveComposerDraftKey,
  useComposerDraftStore,
  videoMarkupAnchorOffset,
} from "../../composerDraftStore";
import { releaseAttachmentUpload } from "../../lib/attachmentUploadQueue";
import { formatTimecode, type CapturedMediaFrame } from "./frameCapture";
import type { MediaActionSource } from "../../components/media/MediaActions";

export interface MarkupPoint {
  readonly x: number;
  readonly y: number;
}

export interface FreehandStroke {
  readonly id: string;
  readonly kind?: "box" | "freehand" | undefined;
  readonly points: ReadonlyArray<MarkupPoint>;
  readonly note?: string | undefined;
}

type SyncStatus = "pending" | "synced" | "error";
type ThreadKey = string | null | undefined;
type Fallback = (readFile: () => Promise<File>) => Promise<void>;

export interface VideoMarkupMark {
  readonly syncStatus: SyncStatus;
  readonly endTime?: number | undefined;
  readonly rangeFrames?: readonly CapturedMediaFrame[] | undefined;
  readonly imageIds: readonly string[];
  readonly id: string;
  readonly imageId: string;
  readonly time: number;
  readonly timecode: string;
  readonly strokes: ReadonlyArray<FreehandStroke>;
  // Present, even while empty, when a whole-frame comment shares this capture.
  readonly frameNote?: string | undefined;
  readonly frameNoteIndex?: number | undefined;
  readonly note: string;
  readonly baseFrame: CapturedMediaFrame;
  readonly updatedAt: number;
  readonly lastPromptLine: string;
}

export interface VideoMarkupBucket {
  readonly threadKey: string | null;
  readonly videoKey: string;
  readonly mediaName: string;
  readonly compact?: boolean | undefined;
  readonly marks: ReadonlyArray<VideoMarkupMark>;
}

interface VideoRef {
  readonly threadKey: ThreadKey;
  readonly videoKey: string;
}

interface MarkRef extends VideoRef {
  readonly markId: string;
}

interface NewMark extends VideoRef {
  readonly mediaName: string;
  readonly time: number;
  readonly onAttachFallback?: Fallback | undefined;
}

interface Change {
  before: VideoMarkupMark | undefined;
  after: VideoMarkupMark | undefined;
}

interface MarkupHistory {
  undo: Change[];
  redo: Change[];
  removedChip?: string | undefined;
}

const EMPTY_MARKS: readonly VideoMarkupMark[] = [];
const EMPTY_BUCKETS: readonly VideoMarkupBucket[] = [];
const buckets = new Map<string, VideoMarkupBucket>();
const sending = new Map<string, { draftKey: string; bucket: VideoMarkupBucket }>();
const snapshots = new Map<string | null, readonly VideoMarkupBucket[]>();
const history = new Map<string, MarkupHistory>();
const listeners = new Set<() => void>();
const loads = new Map<string, Promise<void>>();
const captures = new Map<string | null, number>();
const renders = new Map<string, symbol>();
let draftUnsubscribe: (() => void) | null = null;
let writingDraft = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function draftTarget(threadKey: string) {
  return parseScopedThreadKey(threadKey) ?? DraftId.make(threadKey);
}

function readDraft(threadKey: string) {
  return useComposerDraftStore.getState().getComposerDraft(draftTarget(threadKey));
}

function emit() {
  for (const listener of listeners) listener();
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
    const draft = readDraft(input.threadKey);
    const file = draft?.files.find(
      (entry) =>
        entry.uploadEnvironmentId === asset.environmentId &&
        entry.uploadedAttachmentId === resource.attachmentId,
    );
    if (file) return DRAFT_VIDEO_PREFIX + file.id;
  }
  if (asset) {
    return `asset:${asset.environmentId}:${JSON.stringify(asset.resource)}`;
  }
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
  const draft = readDraft(threadKey);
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

function publish(bucket: VideoMarkupBucket, persist = true) {
  const key = bucketId(bucket.threadKey, bucket.videoKey);
  buckets.set(key, bucket);
  snapshots.delete(bucket.threadKey);
  if (persist && bucket.threadKey) saveVideoMarkupBucket(bucket);
  emit();
}

function ensureBucket(input: NewMark): VideoMarkupBucket {
  ensureDraftSubscription();
  const { threadKey, videoKey, mediaName } = input;
  const existing = buckets.get(bucketId(threadKey, videoKey));
  if (existing) return existing;
  // Two attachments can share a filename and timecode. Give each a stable, readable
  // label for the prompt anchor so editing one can't change the other.
  const label = mediaName.replace(/[\r\n]/g, " ");
  const names = new Set(
    Array.from(buckets.values())
      .filter((b) => b.threadKey === (threadKey ?? null))
      .map((b) => b.mediaName),
  );
  let unique = label;
  for (let n = 2; names.has(unique); n++) unique = `${label} (${n})`;
  // The first attached video already has a filename chip in the editor.
  // Reserve the short anchor for that video for the lifetime of this draft.
  const compact = videoKey.startsWith(DRAFT_VIDEO_PREFIX) && names.size === 0;
  return { threadKey: threadKey ?? null, videoKey, mediaName: unique, compact, marks: EMPTY_MARKS };
}

export function getVideoMarkupBuckets(threadKey: ThreadKey): readonly VideoMarkupBucket[] {
  const scope = threadKey ?? null;
  const cached = snapshots.get(scope);
  if (cached) return cached;
  const list = Array.from(buckets.values()).filter(
    (bucket) => bucket.threadKey === scope && bucket.marks.length,
  );
  if (list.length === 0) return EMPTY_BUCKETS;
  snapshots.set(scope, list);
  return list;
}

export function getVideoMarks(threadKey: ThreadKey, videoKey: string): readonly VideoMarkupMark[] {
  return buckets.get(bucketId(threadKey, videoKey))?.marks ?? EMPTY_MARKS;
}

export function beginVideoMarkupCapture(threadKey: ThreadKey): () => void {
  const key = threadKey ?? null;
  captures.set(key, (captures.get(key) ?? 0) + 1);
  emit();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    const remaining = (captures.get(key) ?? 0) - 1;
    if (remaining > 0) captures.set(key, remaining);
    else captures.delete(key);
    emit();
  };
}

export function getVideoMarkupSyncStatus(threadKey: ThreadKey): SyncStatus {
  let pending = captures.has(threadKey ?? null);
  for (const { marks } of getVideoMarkupBuckets(threadKey)) {
    for (const mark of marks) {
      if (mark.syncStatus === "error") return "error";
      if (mark.syncStatus === "pending") pending = true;
    }
  }
  return pending ? "pending" : "synced";
}

function useRestore(threadKey: ThreadKey) {
  useEffect(() => {
    if (threadKey) void ensureVideoMarkupLoaded(threadKey);
  }, [threadKey]);
}

export function useVideoMarkupSyncStatus(threadKey: ThreadKey): SyncStatus {
  useRestore(threadKey);
  return useSyncExternalStore(subscribe, () => getVideoMarkupSyncStatus(threadKey));
}

export function useVideoMarkupBuckets(threadKey: ThreadKey): readonly VideoMarkupBucket[] {
  useRestore(threadKey);
  return useSyncExternalStore(subscribe, () => getVideoMarkupBuckets(threadKey));
}

export function useVideoMarks(threadKey: ThreadKey, videoKey: string): readonly VideoMarkupMark[] {
  useRestore(threadKey);
  return useSyncExternalStore(subscribe, () => getVideoMarks(threadKey, videoKey));
}

export function findMarkNearTime(
  marks: readonly VideoMarkupMark[],
  time: number,
): VideoMarkupMark | null {
  return (
    marks.find((mark) => mark.endTime === undefined && sameVideoFrame(mark.time, time)) ??
    marks.find((mark) => mark.endTime !== undefined && mark.time <= time && time <= mark.endTime) ??
    null
  );
}

function clampPct(value: number): number {
  return Math.max(0, Math.min(100, Math.round(value * 100)));
}

function getStrokeBounds(stroke: FreehandStroke): {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
} | null {
  if (stroke.points.length < 2) return null;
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
  return {
    x1: clampPct(minX),
    y1: clampPct(minY),
    x2: clampPct(maxX),
    y2: clampPct(maxY),
  };
}

export function formatStrokesCoords(strokes: ReadonlyArray<FreehandStroke>): string {
  return strokes
    .map((stroke) => getStrokeBounds(stroke))
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .map((b) => `(${vmText("区域", "box")} ${b.x1}%,${b.y1}%→${b.x2}%,${b.y2}%)`)
    .join(" ");
}

function prefix(mediaName: string, mark: Pick<VideoMarkupMark, "timecode">) {
  return mediaName ? `[${mediaName} @ ${mark.timecode}]` : `[@ ${mark.timecode}]`;
}

export { prefix as videoMarkupAnchor };

export function formatMarkPromptLine(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "note" | "endTime">,
): string {
  const empty =
    mark.endTime !== undefined
      ? vmText("片段", "Clip")
      : mark.strokes.length
        ? vmText("已框选", "Marked")
        : vmText("整帧", "Whole frame");
  return `${prefix(mediaName, mark)} ${mark.note.trim() || empty}`;
}

// Pair unedited region notes with their coordinates. A manually rewritten line must
// never pick up old wording that still exists on the player's boxes.
function expandMarkLine(anchor: string, fullAnchor: string, mark: VideoMarkupMark, line: string) {
  const detail =
    mark.endTime !== undefined
      ? vmText("（起点、中间、终点三帧）", "(start, middle and end frames)")
      : formatStrokesCoords(mark.strokes);
  const expanded = [fullAnchor, detail].filter(Boolean).join(" ");
  if (line.startsWith(expanded)) return line;
  if (mark.strokes.length && mark.note.trim()) {
    const parts = mark.strokes.map((stroke) =>
      [formatStrokesCoords([stroke]), stroke.note?.trim()].filter(Boolean).join(" "),
    );
    if (mark.frameNote?.trim()) {
      parts.unshift(`(${vmText("整帧", "whole frame")}) ${mark.frameNote.trim()}`);
    }
    const paired = fullAnchor + " " + parts.join(" · ");
    if (line === mark.lastPromptLine || line === paired) return paired;
  }
  return expanded + line.slice(anchor.length);
}

// Keep coordinates out of the editable draft. Expand the actual edited line, once, at send.
export function expandVideoMarkupPrompt(threadKey: string, prompt: string): string {
  const details = new Map<string, { mark: VideoMarkupMark; fullAnchor: string }>();
  for (const { mediaName, compact, marks } of getVideoMarkupBuckets(threadKey)) {
    for (const mark of marks) {
      details.set(prefix(compact ? "" : mediaName, mark), {
        mark,
        fullAnchor: prefix(mediaName, mark),
      });
    }
  }
  if (!details.size) return prompt;
  return prompt
    .split("\n")
    .map((line) => {
      for (const [anchor, { mark, fullAnchor }] of details) {
        const offset = videoMarkupAnchorOffset(line, anchor);
        if (offset < 0) continue;
        details.delete(anchor);
        return line.slice(0, offset) + expandMarkLine(anchor, fullAnchor, mark, line.slice(offset));
      }
      return line;
    })
    .join("\n");
}

// Treat native composer edits as text edits, just like typing beside a box. Do not
// rewrite the editor while the user is typing or add geometry undo entries.
function readComposerNotes(bucket: VideoMarkupBucket, prompt: string): VideoMarkupBucket {
  const lines = prompt.split("\n");
  const marks = bucket.marks.map((mark) => {
    const anchor = prefix(bucket.compact ? "" : bucket.mediaName, mark);
    const line = lines.find((entry) => videoMarkupAnchorOffset(entry, anchor) >= 0);
    if (!line) return mark;
    const lastPromptLine = line.slice(videoMarkupAnchorOffset(line, anchor));
    if (lastPromptLine === mark.lastPromptLine) return mark;
    const raw = lastPromptLine.slice(anchor.length).replace(/^ /, "");
    const note = raw.trim();
    if (mark.endTime !== undefined) return { ...mark, lastPromptLine, note };

    // Compact lines omit empty comments. Only split a rewrite when each visible
    // part has a matching target. A single comment can contain literal separators.
    const slots = [mark.frameNote, ...mark.strokes.map((stroke) => stroke.note)];
    const visible = slots.flatMap((value, i) => (value?.trim() ? [i] : []));
    const parts = raw.split(" · ");
    const notes = new Map<number, string>();
    const start = mark.frameNote !== undefined ? 0 : 1;
    if (parts.length > 1 && parts.length === slots.length - start) {
      parts.forEach((part, i) => notes.set(i + start, part.trim()));
    } else if (visible.length > 1 && visible.length === parts.length) {
      visible.forEach((slot, i) => notes.set(slot, parts[i]!.trim()));
    } else {
      const match = visible.find((slot) => slots[slot]?.trim() === note);
      notes.set(match ?? visible[0] ?? start, note);
    }
    const frameNote = mark.frameNote !== undefined ? (notes.get(0) ?? "") : undefined;
    return withStrokes(
      { ...mark, lastPromptLine, frameNote },
      mark.strokes.map((stroke, i) => ({ ...stroke, note: notes.get(i + 1) })),
    );
  });
  return marks.some((mark, i) => mark !== bucket.marks[i]) ? { ...bucket, marks } : bucket;
}

function syncPrompt(
  prompt: string,
  mediaName: string,
  before: VideoMarkupMark | undefined,
  after: VideoMarkupMark | undefined,
  preserveManualNote: boolean,
): string {
  const lines = prompt.split("\n");
  if (before) {
    const anchor = prefix(mediaName, before);
    let index = lines.indexOf(before.lastPromptLine);
    if (index === -1) index = lines.findIndex((line) => videoMarkupAnchorOffset(line, anchor) >= 0);
    // The user may have removed this line or rewritten its anchor.
    if (index < 0) return prompt;
    if (after) {
      const line = lines[index]!;
      const offset = videoMarkupAnchorOffset(line, anchor);
      const current = line.slice(offset);
      lines[index] =
        line.slice(0, offset) +
        (preserveManualNote && current !== before.lastPromptLine
          ? prefix(mediaName, after) + current.slice(anchor.length)
          : after.lastPromptLine);
    } else {
      lines.splice(index, 1);
      if (index === lines.length && lines[index - 1] === "") lines.pop();
      else if (index === 0 && lines[0] === "") lines.shift();
    }
    return lines.join("\n");
  }
  if (!after) return prompt;
  const trimmed = prompt.trimEnd();
  if (!trimmed) return after.lastPromptLine;
  const last = trimmed.slice(trimmed.lastIndexOf("\n") + 1);
  const separator = last.startsWith(mediaName ? `[${mediaName} @ ` : "[@ ") ? "\n" : "\n\n";
  return trimmed + separator + after.lastPromptLine;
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
  const cleanBase = mediaName.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9._-\u4e00-\u9fa5]/g, "_");
  const stamp = mark.timecode.replace(/[:\/]/g, "-");
  const fileName = `${cleanBase.slice(0, 200)}_at_${stamp}.png`;
  return new File([blob], fileName, { type: "image/png" });
}

function writeDraft(fn: () => void) {
  const previous = writingDraft;
  writingDraft = true;
  try {
    fn();
  } finally {
    writingDraft = previous;
  }
}

function removeImages(threadKey: string, mark: VideoMarkupMark) {
  const store = useComposerDraftStore.getState();
  const target = draftTarget(threadKey);
  for (const id of mark.imageIds) {
    releaseAttachmentUpload(id);
    if (store.getComposerDraft(target)?.images.some((image) => image.id === id)) {
      store.removeImage(target, id);
    }
  }
}

function replaceMark(
  bucket: VideoMarkupBucket,
  id: string,
  next: VideoMarkupMark | undefined,
): VideoMarkupBucket {
  const marks = bucket.marks.filter((mark) => mark.id !== id);
  if (next) {
    marks.push(next);
    marks.sort((a, b) => a.time - b.time);
  }
  return { ...bucket, marks };
}

function setSyncStatus(key: string, markId: string, syncStatus: SyncStatus) {
  const bucket = buckets.get(key);
  const mark = bucket?.marks.find((candidate) => candidate.id === markId);
  if (!bucket || !mark || mark.syncStatus === syncStatus) return;
  publish(replaceMark(bucket, markId, { ...mark, syncStatus }));
}

function attachFiles(threadKey: string, mark: VideoMarkupMark, files: readonly File[]) {
  const target = draftTarget(threadKey);
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(target);
  if (!draft) return false;
  const present = new Set(draft.images.map((image) => image.id));
  const extras = mark.imageIds.filter((id) => !present.has(id));
  if (present.size + draft.files.length + extras.length > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
    return false;
  }
  // Add an entire range in a single store update. A rejected batch must not leave loose frames.
  const incoming = files.flatMap((file, index) => {
    const id = mark.imageIds[index]!;
    if (present.has(id)) return [];
    return [
      {
        type: "image" as const,
        id,
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        previewUrl: URL.createObjectURL(file),
        file,
      },
    ];
  });
  if (incoming.length) {
    const accepted = store.addImages(target, incoming, { allowDuplicates: true });
    if (accepted.length !== incoming.length) {
      for (const id of accepted) {
        releaseAttachmentUpload(id);
        store.removeImage(target, id);
      }
      return false;
    }
  }
  for (const [index, id] of mark.imageIds.entries()) {
    if (!present.has(id)) continue;
    releaseAttachmentUpload(id);
    if (!store.replaceImageFile(target, id, files[index]!)) return false;
  }
  const current = store.getComposerDraft(target);
  return mark.imageIds.every((id, i) =>
    current?.images.some((image) => image.id === id && image.file === files[i]),
  );
}

async function syncMarkImageToDraft(
  bucket: VideoMarkupBucket,
  mark: VideoMarkupMark,
  fallback?: Fallback,
) {
  const key = bucketId(bucket.threadKey, bucket.videoKey);
  const token = Symbol();
  renders.set(mark.id, token);
  let success = false;
  try {
    const frames = mark.rangeFrames ?? [mark.baseFrame];
    const files: File[] = [];
    for (const [index, frame] of frames.entries()) {
      const timecode = mark.rangeFrames
        ? `${frame.timecode ?? mark.timecode} (${index + 1}/3)`
        : mark.timecode;
      const rendered = await renderMarkedFramePng(bucket.mediaName, {
        timecode,
        strokes: mark.strokes,
        baseFrame: frame,
      });
      if (
        !rendered ||
        rendered.size > PROVIDER_SEND_TURN_MAX_IMAGE_BYTES ||
        renders.get(mark.id) !== token
      )
        return;
      files.push(rendered);
    }
    if (bucket.threadKey) {
      const threadKey = bucket.threadKey;
      writeDraft(() => {
        success = attachFiles(threadKey, mark, files);
      });
    } else if (fallback) {
      for (const file of files) {
        if (renders.get(mark.id) !== token) return;
        await fallback(async () => file);
      }
      success = true;
    }
  } catch {
    // Keep the mark editable and expose retry; never claim a partial attachment was synced.
  } finally {
    if (renders.get(mark.id) === token) {
      renders.delete(mark.id);
      setSyncStatus(key, mark.id, success ? "synced" : "error");
    }
  }
}

export function retryVideoMarkupSync(input: MarkRef & { onAttachFallback?: Fallback | undefined }) {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  const mark = bucket?.marks.find((item) => item.id === input.markId);
  if (!bucket || !mark || mark.syncStatus !== "error") return;
  setSyncStatus(key, mark.id, "pending");
  void syncMarkImageToDraft(bucket, mark, input.onAttachFallback);
}

// A transport may release the draft before the server replies. The send handler
// keeps its own snapshot until acknowledgement, including for side chats.
export function restoreVideoMarkupDraft(
  snapshot: readonly VideoMarkupBucket[],
  failedPrompt?: string,
) {
  const restoredLines = failedPrompt?.split("\n").length ?? 0;
  for (const bucket of snapshot) {
    const { threadKey } = bucket;
    if (!threadKey) continue;
    const draft = readDraft(threadKey);
    const ids = new Set(draft?.images.map((image) => image.id));
    const current = buckets.get(bucketId(threadKey, bucket.videoKey)) ?? bucket;
    const marks = [...getVideoMarks(threadKey, bucket.videoKey)];
    const lines = draft?.prompt.split("\n") ?? [];
    let changed = false;
    for (const saved of bucket.marks) {
      if (marks.some((m) => m.id === saved.id) || !saved.imageIds.every((id) => ids.has(id)))
        continue;
      // Side chat appends the failed prompt after any newer draft. When both
      // annotated the same frame, keep separate editable timestamps and PNGs.
      let timecode = saved.timecode;
      for (let n = 2; marks.some((m) => m.timecode === timecode); n++) {
        timecode = `${saved.timecode} · ${n}`;
      }
      const oldPrefix = prefix(bucket.compact ? "" : bucket.mediaName, saved);
      const nextPrefix = prefix(current.compact ? "" : current.mediaName, { timecode });
      if (oldPrefix !== nextPrefix) {
        // Search only the appended section, even if an anchor was manually deleted.
        const index = lines.findLastIndex(
          (line, i) =>
            i >= lines.length - restoredLines && videoMarkupAnchorOffset(line, oldPrefix) >= 0,
        );
        if (index >= 0) {
          lines[index] = lines[index]!.replace(oldPrefix, () => nextPrefix);
          changed = true;
        }
      }
      marks.push({
        ...saved,
        timecode,
        lastPromptLine: nextPrefix + saved.lastPromptLine.slice(oldPrefix.length),
      });
    }
    if (changed)
      writeDraft(() =>
        useComposerDraftStore.getState().setPrompt(draftTarget(threadKey), lines.join("\n")),
      );
    publish(
      readComposerNotes(
        { ...current, marks: marks.sort((a, b) => a.time - b.time) },
        lines.join("\n"),
      ),
    );
  }
}

function ensureDraftSubscription() {
  if (draftUnsubscribe) return;
  draftUnsubscribe = useComposerDraftStore.subscribe((state, previous) => {
    const sendingChanged = state.sendingDraftsByThreadKey !== previous.sendingDraftsByThreadKey;
    if (writingDraft || (!sendingChanged && state.draftsByThreadKey === previous.draftsByThreadKey))
      return;
    // T3 temporarily removes a sending draft. A failed upload puts those same attachment
    // IDs back before it releases the draft, so defer deleting editable geometry until then.
    if (sendingChanged) {
      for (const [key, held] of sending) {
        if (state.sendingDraftsByThreadKey[held.draftKey]) continue;
        sending.delete(key);
        restoreVideoMarkupDraft([held.bucket]);
      }
    }
    for (const [key, bucket] of buckets) {
      if (!bucket.threadKey) continue;
      const target = draftTarget(bucket.threadKey);
      const draftKey = resolveComposerDraftKey(state, target) ?? "";
      const priorKey = resolveComposerDraftKey(previous, target) ?? "";
      const draft = state.draftsByThreadKey[draftKey];
      const prior = previous.draftsByThreadKey[priorKey];
      if (draft === prior) continue;
      const cleared = !draft || (!draft.images.length && !draft.prompt.trim());
      if (cleared) {
        // T3 clears persisted image metadata after the last undo. The same file-only
        // draft is still open, so its redo stack must survive that notification.
        if (
          draft &&
          prior &&
          !bucket.marks.length &&
          !prior.images.length &&
          !prior.prompt.trim() &&
          draft.files.some((file) => DRAFT_VIDEO_PREFIX + file.id === bucket.videoKey)
        ) {
          continue;
        }
        history.delete(key);
        if (!bucket.marks.length) continue;
        for (const mark of bucket.marks) renders.delete(mark.id);
        const held = state.sendingDraftsByThreadKey[priorKey];
        if (held) sending.set(key, { draftKey: priorKey, bucket });
        publish({ ...bucket, marks: EMPTY_MARKS }, !held);
        continue;
      }
      const current =
        draft.prompt !== prior?.prompt ? readComposerNotes(bucket, draft.prompt) : bucket;
      if (current !== bucket) publish(current);
      const ids = new Set(draft.images.map((image) => image.id));
      for (const mark of current.marks) {
        if (!mark.imageIds.some((id) => !ids.has(id))) continue;
        if (
          mark.syncStatus !== "synced" &&
          !mark.imageIds.some(
            (id) => !ids.has(id) && prior?.images.some((image) => image.id === id),
          )
        )
          continue;
        const stack = history.get(key);
        if (stack) {
          const keep = (change: Change) => (change.after ?? change.before)?.id !== mark.id;
          stack.undo = stack.undo.filter(keep);
          stack.redo = stack.redo.filter(keep);
        }
        // Deleting any member removes all of that range's PNGs, never another mark's.
        commitChange(buckets.get(key)!, mark, undefined, "history");
      }
    }
  });
}

export function ensureVideoMarkupLoaded(threadKey: string): Promise<void> {
  ensureDraftSubscription();
  const cached = loads.get(threadKey);
  if (cached) return cached;
  const finish = beginVideoMarkupCapture(threadKey);
  const task = loadVideoMarkupBuckets(threadKey)
    .then((restored) => {
      if (loads.get(threadKey) !== task) return;
      const draft = readDraft(threadKey);
      if (!draft) return;
      const ids = new Set(draft.images.map((image) => image.id));
      for (const saved of restored) {
        const key = bucketId(threadKey, saved.videoKey);
        if (saved.threadKey !== threadKey || buckets.has(key)) continue;
        const marks = saved.marks.map((mark) =>
          mark.syncStatus === "synced" && !mark.imageIds.every((id) => ids.has(id))
            ? { ...mark, syncStatus: "pending" as const }
            : mark,
        );
        const bucket = readComposerNotes({ ...saved, marks }, draft.prompt);
        publish(bucket, false);
        for (const mark of bucket.marks) {
          if (mark.syncStatus === "pending") void syncMarkImageToDraft(bucket, mark);
        }
      }
    })
    .finally(finish);
  loads.set(threadKey, task);
  return task;
}

function undoStack(key: string) {
  const stack = history.get(key) ?? { undo: [], redo: [] };
  history.set(key, stack);
  return stack;
}

// The only path that changes geometry, its compact line and its generated PNGs.
function commitChange(
  bucket: VideoMarkupBucket,
  before: VideoMarkupMark | undefined,
  replacement: VideoMarkupMark | undefined,
  mode: "record" | "history" | "note",
  fallback?: Fallback,
): VideoMarkupMark | undefined {
  const { threadKey, videoKey } = bucket;
  const mediaName = bucket.compact ? "" : bucket.mediaName;
  const id = (replacement ?? before)!.id;
  const key = bucketId(threadKey, videoKey);
  const after: VideoMarkupMark | undefined = replacement && {
    ...replacement,
    lastPromptLine: formatMarkPromptLine(mediaName, replacement),
    updatedAt: Date.now(),
    syncStatus: mode === "note" ? replacement.syncStatus : "pending",
  };
  const next = replaceMark(bucket, id, after);
  if (mode === "record") {
    const stack = undoStack(key);
    stack.undo.push({ before, after });
    if (stack.undo.length > 32) stack.undo.shift();
    stack.redo.length = 0;
  }
  if (!after) renders.delete(id);
  if (threadKey) {
    writeDraft(() => {
      if (!after && before) removeImages(threadKey, before);
      const draft = readDraft(threadKey);
      const existing = draft?.prompt ?? "";
      const stack = history.get(key);
      // Restore only the standalone file reference we removed, never a stale draft.
      let base = existing;
      if (
        mode === "history" &&
        !before &&
        !existing &&
        stack?.removedChip &&
        draft?.files.some((file) => DRAFT_VIDEO_PREFIX + file.id === videoKey)
      ) {
        base = stack.removedChip;
      }
      const changed = syncPrompt(base, mediaName, before, after, mode !== "note");
      const prompt = next.marks.length ? changed : withoutVideoChip(changed, threadKey, videoKey);
      if (stack) stack.removedChip = !prompt && changed ? changed : undefined;
      if (prompt !== existing)
        useComposerDraftStore.getState().setPrompt(draftTarget(threadKey), prompt);
    });
  }
  publish(next);
  if (after && mode !== "note") void syncMarkImageToDraft(next, after, fallback);
  return after;
}

// 120fps (and faster) frames can share a centisecond. Keep millisecond precision
// when necessary so the draft anchor and the screenshot label agree.
function frameTimecode(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  if (ms % 10 === 0) return formatTimecode(ms / 1000);
  const whole = formatTimecode(Math.floor(ms / 1000)).split(".")[0];
  return `${whole}.${String(ms % 1000).padStart(3, "0")}s`;
}

function newMark(
  time: number,
  baseFrame: CapturedMediaFrame,
  frames?: readonly CapturedMediaFrame[],
): VideoMarkupMark {
  const id = `vmark-${crypto.randomUUID()}`;
  const imageId = `video-markup-${id}`;
  return {
    id,
    imageId,
    imageIds: frames ? frames.map((_, i) => (i === 0 ? imageId : `${imageId}-${i}`)) : [imageId],
    time,
    timecode: frameTimecode(time),
    strokes: [],
    note: "",
    baseFrame,
    updatedAt: Date.now(),
    lastPromptLine: "",
    syncStatus: "pending",
  };
}

function withStrokes(mark: VideoMarkupMark, strokes: readonly FreehandStroke[]): VideoMarkupMark {
  const note = [mark.frameNote?.trim(), ...strokes.map((stroke) => stroke.note?.trim())]
    .filter(Boolean)
    .join(" · ");
  return { ...mark, strokes, note };
}

interface FrameInput extends NewMark {
  readonly baseFrame: CapturedMediaFrame;
  readonly selectedMarkId?: string | undefined;
}

function frameTarget(input: FrameInput) {
  const bucket = ensureBucket(input);
  const matching = bucket.marks.filter(
    (mark) => mark.endTime === undefined && sameVideoFrame(mark.time, input.time),
  );
  const before = matching.find((mark) => mark.id === input.selectedMarkId) ?? matching[0];
  return { bucket, before, mark: before ?? newMark(input.time, input.baseFrame) };
}

export function addVideoMarkupFrame(input: FrameInput): VideoMarkupMark {
  const { bucket, before, mark } = frameTarget(input);
  if (mark.frameNote !== undefined) return mark;
  const after = { ...mark, frameNote: "", frameNoteIndex: mark.strokes.length };
  return commitChange(bucket, before, after, "record", input.onAttachFallback)!;
}

export function addVideoMarkupStroke(
  input: FrameInput & { readonly stroke: FreehandStroke },
): VideoMarkupMark {
  const { bucket, before, mark } = frameTarget(input);
  const after = withStrokes(mark, [...mark.strokes, input.stroke]);
  return commitChange(bucket, before, after, "record", input.onAttachFallback)!;
}

export function addVideoMarkupRange(
  input: NewMark & { readonly endTime: number; readonly frames: readonly CapturedMediaFrame[] },
): VideoMarkupMark {
  if (input.frames.length !== 3 || !(input.time < input.endTime)) {
    throw new RangeError("A video range requires three frames and increasing times");
  }
  const bucket = ensureBucket(input);
  const before = bucket.marks.find(
    (mark) =>
      mark.endTime !== undefined &&
      sameVideoFrame(mark.time, input.time) &&
      sameVideoFrame(mark.endTime, input.endTime),
  );
  const after = {
    ...(before ?? newMark(input.time, input.frames[0]!, input.frames)),
    endTime: input.endTime,
    timecode: `${frameTimecode(input.time)}–${frameTimecode(input.endTime)}`,
    rangeFrames: input.frames,
  };
  return commitChange(bucket, before, after, "record", input.onAttachFallback)!;
}

function editMark(
  input: MarkRef,
  edit: (mark: VideoMarkupMark) => VideoMarkupMark | undefined,
  mode: "record" | "note" = "record",
) {
  const bucket = buckets.get(bucketId(input.threadKey, input.videoKey));
  const before = bucket?.marks.find((mark) => mark.id === input.markId);
  if (!bucket || !before) return;
  const after = edit(before);
  if (after !== before) commitChange(bucket, before, after, mode);
}

export function setVideoMarkupNote(
  input: MarkRef & { note: string; strokeId?: string | undefined },
) {
  editMark(
    input,
    (mark) => {
      if (mark.endTime !== undefined) return { ...mark, note: input.note };
      if (input.strokeId === undefined && mark.frameNote !== undefined) {
        return withStrokes({ ...mark, frameNote: input.note }, mark.strokes);
      }
      const id = input.strokeId ?? mark.strokes.at(-1)?.id;
      return withStrokes(
        mark,
        mark.strokes.map((stroke) => (stroke.id === id ? { ...stroke, note: input.note } : stroke)),
      );
    },
    "note",
  );
}

export function updateVideoMarkupStroke(input: MarkRef & { stroke: FreehandStroke }) {
  editMark(input, (mark) =>
    withStrokes(
      mark,
      mark.strokes.map((stroke) =>
        stroke.id === input.stroke.id ? { ...input.stroke, note: stroke.note } : stroke,
      ),
    ),
  );
}

export function nudgeVideoMarkupFrame(
  input: MarkRef & { time: number; baseFrame: CapturedMediaFrame },
) {
  const marks = getVideoMarks(input.threadKey, input.videoKey);
  if (
    marks.some(
      (mark) =>
        mark.id !== input.markId &&
        mark.endTime === undefined &&
        sameVideoFrame(mark.time, input.time),
    )
  )
    return;
  editMark(input, (mark) =>
    mark.endTime !== undefined
      ? mark
      : {
          ...mark,
          time: input.time,
          timecode: frameTimecode(input.time),
          baseFrame: input.baseFrame,
        },
  );
}

export function removeVideoMarkupMark(input: MarkRef) {
  editMark(input, () => undefined);
}

function restoreChange(
  input: VideoRef & { preferredMarkId?: string | null | undefined },
  redo: boolean,
) {
  const key = bucketId(input.threadKey, input.videoKey);
  const bucket = buckets.get(key);
  if (!bucket) return null;
  const stack = undoStack(key);
  const source = redo ? stack.redo : stack.undo;
  const destination = redo ? stack.undo : stack.redo;
  const index = input.preferredMarkId
    ? source.findLastIndex((entry) => (entry.after ?? entry.before)?.id === input.preferredMarkId)
    : source.length - 1;
  const entry = index >= 0 ? source.splice(index, 1)[0] : undefined;
  const restore = redo ? entry?.after : entry?.before;
  const id = (entry?.after ?? entry?.before)?.id ?? input.preferredMarkId;
  const current = id
    ? bucket.marks.find((mark) => mark.id === id)
    : bucket.marks.reduce<VideoMarkupMark | undefined>(
        (last, mark) => (!last || mark.updatedAt > last.updatedAt ? mark : last),
        undefined,
      );
  let next = restore;
  if (!entry) {
    // After a refresh the insertion index still orders a frame note among its regions.
    if (redo || !current) return null;
    if (current.strokes.length && current.frameNoteIndex === current.strokes.length) {
      next = withStrokes(
        { ...current, frameNote: undefined, frameNoteIndex: undefined },
        current.strokes,
      );
    } else if (
      current.strokes.length > 1 ||
      (current.strokes.length > 0 && current.frameNote !== undefined)
    ) {
      next = withStrokes(current, current.strokes.slice(0, -1));
    }
  } else if (next && current && next.endTime === undefined) {
    // Text edits belong to the text field's own undo stack. Keep edits on surviving boxes.
    next = withStrokes(
      next.frameNote !== undefined && current.frameNote !== undefined
        ? { ...next, frameNote: current.frameNote }
        : next,
      next.strokes.map((stroke) => {
        const latest = current.strokes.find((item) => item.id === stroke.id);
        return latest ? { ...stroke, note: latest.note } : stroke;
      }),
    );
  }
  if (!current && !next) return null;
  destination.push(redo ? { before: current, after: next } : { before: next, after: current });
  commitChange(bucket, current, next, "history");
  return { undoneTimecode: (current ?? next)!.timecode, removedMark: !next };
}

export function undoVideoMarkupStroke(
  input: VideoRef & { preferredMarkId?: string | null | undefined },
) {
  return restoreChange(input, false);
}

export function redoVideoMarkupStroke(input: VideoRef) {
  return restoreChange(input, true);
}

export function resetVideoMarkupStoreForTests(): void {
  buckets.clear();
  snapshots.clear();
  history.clear();
  sending.clear();
  loads.clear();
  captures.clear();
  renders.clear();
  emit();
}
