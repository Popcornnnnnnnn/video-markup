import { formatStrokesCoords, formatTimecode } from "./geometry.js";
import { renderMarkedFramePng } from "./renderer.js";
import type {
  CapturedVideoFrame,
  DraftSyncAdapter,
  FreehandStroke,
  PromptLineSyncUpdate,
  VideoMarkupMark,
} from "./types.js";

export const MARK_TIME_MERGE_WINDOW_SEC = 0.2;
const EMPTY_MARKS: ReadonlyArray<VideoMarkupMark> = [];

interface VideoBucket {
  readonly videoKey: string;
  readonly mediaName: string;
  readonly marks: ReadonlyArray<VideoMarkupMark>;
  lastPromptBlock: string;
}

export interface VideoMarkupStoreOptions {
  readonly renderFrame?: typeof renderMarkedFramePng | undefined;
}

function inferLocale(emptyLabel: string, explicit?: "zh" | "en"): "zh" | "en" {
  if (explicit) return explicit;
  return /[\u4e00-\u9fa5]/.test(emptyLabel) ? "zh" : "en";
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

export function formatMarkPromptLine(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "note">,
  emptyLabel = "(selected area)",
  locale?: "zh" | "en",
): string {
  const resolvedLocale = inferLocale(emptyLabel, locale);
  const coords = formatStrokesCoords(mark.strokes, resolvedLocale);
  const noteText = mark.note.trim() || emptyLabel;
  return coords
    ? `[${mediaName} @ ${mark.timecode}] ${coords} ${noteText}`
    : `[${mediaName} @ ${mark.timecode}] ${noteText}`;
}

export function formatMarksPromptBlock(
  mediaName: string,
  marks: ReadonlyArray<VideoMarkupMark>,
  emptyLabel = "(selected area)",
  locale?: "zh" | "en",
): string {
  if (marks.length === 0) return "";
  return [...marks]
    .sort((a, b) => a.time - b.time)
    .map((m) => formatMarkPromptLine(mediaName, m, emptyLabel, locale))
    .join("\n");
}

function extractTimecodeFromLine(line: string, mediaPrefix: string): string | null {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith(mediaPrefix)) return null;
  const closeIdx = trimmed.indexOf("]", mediaPrefix.length);
  if (closeIdx === -1) return null;
  return trimmed.slice(mediaPrefix.length, closeIdx);
}

/**
 * Per-line anchor prompt sync: updates, inserts, or removes ONLY the target mark's
 * line while preserving any manual edits the user made to other mark lines or surrounding text.
 */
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

  if (!update.nextLine) {
    return existingPrompt;
  }

  const mediaPrefix = `[${update.mediaName} @ `;
  const nextTimecode = extractTimecodeFromLine(update.nextLine, mediaPrefix);
  const matchingIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.trimStart().startsWith(mediaPrefix)) {
      matchingIndices.push(i);
    }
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

  if (!existingPrompt.trim()) {
    return update.nextLine;
  }
  return `${existingPrompt.trimEnd()}\n\n${update.nextLine}`;
}

export function replacePromptBlock(
  existingPrompt: string,
  prevBlock: string,
  nextBlock: string,
): string {
  if (prevBlock && existingPrompt.includes(prevBlock)) {
    return existingPrompt.replace(prevBlock, nextBlock).replace(/\n{3,}/g, "\n\n").trim();
  }
  if (!nextBlock) return existingPrompt;
  return existingPrompt.trim() ? `${existingPrompt.trimEnd()}\n\n${nextBlock}` : nextBlock;
}

export class VideoMarkupStore {
  private readonly buckets = new Map<string, VideoBucket>();
  private readonly listeners = new Set<() => void>();
  private readonly syncSeqByMarkId = new Map<string, number>();
  private readonly syncedImageIds = new Set<string>();
  private readonly renderFrame: typeof renderMarkedFramePng;

  constructor(options?: VideoMarkupStoreOptions) {
    this.renderFrame = options?.renderFrame ?? renderMarkedFramePng;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private ensureBucket(videoKey: string, mediaName: string): VideoBucket {
    const existing = this.buckets.get(videoKey);
    if (existing) return existing;
    const created: VideoBucket = {
      videoKey,
      mediaName,
      marks: EMPTY_MARKS,
      lastPromptBlock: "",
    };
    this.buckets.set(videoKey, created);
    return created;
  }

  getMarks(videoKey: string): ReadonlyArray<VideoMarkupMark> {
    return this.buckets.get(videoKey)?.marks ?? EMPTY_MARKS;
  }

  isImageSynced(imageId: string): boolean {
    return this.syncedImageIds.has(imageId);
  }

  private syncPromptForMark(
    bucket: VideoBucket,
    lineUpdate: PromptLineSyncUpdate,
    adapter?: DraftSyncAdapter,
    emptyLabel?: string,
    locale?: "zh" | "en",
  ): void {
    const nextBlock = formatMarksPromptBlock(bucket.mediaName, bucket.marks, emptyLabel, locale);
    const prevBlock = bucket.lastPromptBlock;
    bucket.lastPromptBlock = nextBlock;
    if (!adapter) return;
    if (adapter.onSyncPromptLine) {
      if (lineUpdate.prevLine !== lineUpdate.nextLine) {
        adapter.onSyncPromptLine(lineUpdate);
      }
      return;
    }
    if (adapter.onSyncPromptBlock && nextBlock !== prevBlock) {
      adapter.onSyncPromptBlock(nextBlock, prevBlock);
    }
  }

  private async syncImage(
    bucket: VideoBucket,
    mark: VideoMarkupMark,
    adapter?: DraftSyncAdapter,
  ): Promise<void> {
    if (!adapter) return;
    const seq = (this.syncSeqByMarkId.get(mark.id) ?? 0) + 1;
    this.syncSeqByMarkId.set(mark.id, seq);
    const file = await this.renderFrame(bucket.mediaName, mark);
    if (!file) return;
    if (this.syncSeqByMarkId.get(mark.id) !== seq) return;
    const latest = this.buckets.get(bucket.videoKey);
    if (!latest?.marks.some((m) => m.id === mark.id)) return;
    adapter.onUpsertImage(mark.imageId, file, mark);
    this.syncedImageIds.add(mark.imageId);
  }

  addStroke(input: {
    readonly videoKey: string;
    readonly mediaName: string;
    readonly time: number;
    readonly stroke: FreehandStroke;
    readonly baseFrame: CapturedVideoFrame;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): VideoMarkupMark {
    const bucket = this.ensureBucket(input.videoKey, input.mediaName);
    const existing = findMarkNearTime(bucket.marks, input.time);
    const now = Date.now();
    let updated: VideoMarkupMark;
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
      const nextLine = formatMarkPromptLine(bucket.mediaName, candidate, input.emptyLabel, input.locale);
      updated = { ...candidate, lastPromptLine: nextLine };
      nextMarks = bucket.marks.map((m) => (m.id === existing.id ? updated : m));
    } else {
      const id = `vmark-${now}-${Math.random().toString(36).slice(2, 6)}`;
      const candidate: VideoMarkupMark = {
        id,
        imageId: `markup-${id}`,
        time: input.time,
        timecode: formatTimecode(input.time),
        strokes: [input.stroke],
        note: "",
        baseFrame: input.baseFrame,
        updatedAt: now,
      };
      const nextLine = formatMarkPromptLine(bucket.mediaName, candidate, input.emptyLabel, input.locale);
      updated = { ...candidate, lastPromptLine: nextLine };
      nextMarks = [...bucket.marks, updated].sort((a, b) => a.time - b.time);
    }

    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPromptForMark(
      nextBucket,
      {
        prevLine,
        prevPrefix,
        nextLine: updated.lastPromptLine ?? null,
        mediaName: nextBucket.mediaName,
      },
      input.adapter,
      input.emptyLabel,
      input.locale,
    );
    this.emit();
    void this.syncImage(nextBucket, updated, input.adapter);
    return updated;
  }

  setNote(input: {
    readonly videoKey: string;
    readonly markId: string;
    readonly note: string;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): void {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return;
    const existing = bucket.marks.find((m) => m.id === input.markId);
    if (!existing) return;
    const prevLine = existing.lastPromptLine ?? null;
    const prevPrefix = `[${bucket.mediaName} @ ${existing.timecode}]`;
    const candidate: VideoMarkupMark = { ...existing, note: input.note, updatedAt: Date.now() };
    const nextLine = formatMarkPromptLine(bucket.mediaName, candidate, input.emptyLabel, input.locale);
    const updated: VideoMarkupMark = { ...candidate, lastPromptLine: nextLine };
    const nextMarks = bucket.marks.map((m) => (m.id === input.markId ? updated : m));
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPromptForMark(
      nextBucket,
      {
        prevLine,
        prevPrefix,
        nextLine,
        mediaName: nextBucket.mediaName,
      },
      input.adapter,
      input.emptyLabel,
      input.locale,
    );
    this.emit();
  }

  nudgeFrame(input: {
    readonly videoKey: string;
    readonly markId: string;
    readonly time: number;
    readonly baseFrame: CapturedVideoFrame;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): void {
    const bucket = this.buckets.get(input.videoKey);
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
    const nextLine = formatMarkPromptLine(bucket.mediaName, candidate, input.emptyLabel, input.locale);
    const updated: VideoMarkupMark = { ...candidate, lastPromptLine: nextLine };
    const nextMarks = bucket.marks
      .map((m) => (m.id === input.markId ? updated : m))
      .sort((a, b) => a.time - b.time);
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPromptForMark(
      nextBucket,
      {
        prevLine,
        prevPrefix,
        nextLine,
        mediaName: nextBucket.mediaName,
      },
      input.adapter,
      input.emptyLabel,
      input.locale,
    );
    this.emit();
    void this.syncImage(nextBucket, updated, input.adapter);
  }

  removeMark(input: {
    readonly videoKey: string;
    readonly markId: string;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): void {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return;
    const target = bucket.marks.find((m) => m.id === input.markId);
    if (!target) return;
    const nextMarks = bucket.marks.filter((m) => m.id !== input.markId);
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncedImageIds.delete(target.imageId);
    this.syncSeqByMarkId.delete(target.id);
    input.adapter?.onRemoveImage(target.imageId);
    this.syncPromptForMark(
      nextBucket,
      {
        prevLine: target.lastPromptLine ?? null,
        prevPrefix: `[${bucket.mediaName} @ ${target.timecode}]`,
        nextLine: null,
        mediaName: nextBucket.mediaName,
      },
      input.adapter,
      input.emptyLabel,
      input.locale,
    );
    this.emit();
  }

  undoLastStroke(input: {
    readonly videoKey: string;
    readonly preferredMarkId?: string | null | undefined;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
    readonly locale?: "zh" | "en" | undefined;
  }): { readonly undoneTimecode: string; readonly removedMark: boolean } | null {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket || bucket.marks.length === 0) return null;
    const target =
      (input.preferredMarkId
        ? bucket.marks.find((m) => m.id === input.preferredMarkId)
        : undefined) ??
      [...bucket.marks].sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!target) return null;

    if (target.strokes.length <= 1) {
      this.removeMark({
        videoKey: input.videoKey,
        markId: target.id,
        adapter: input.adapter,
        emptyLabel: input.emptyLabel,
        locale: input.locale,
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
    const nextLine = formatMarkPromptLine(bucket.mediaName, candidate, input.emptyLabel, input.locale);
    const updated: VideoMarkupMark = { ...candidate, lastPromptLine: nextLine };
    const nextMarks = bucket.marks.map((m) => (m.id === target.id ? updated : m));
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPromptForMark(
      nextBucket,
      {
        prevLine,
        prevPrefix,
        nextLine,
        mediaName: nextBucket.mediaName,
      },
      input.adapter,
      input.emptyLabel,
      input.locale,
    );
    this.emit();
    void this.syncImage(nextBucket, updated, input.adapter);
    return { undoneTimecode: target.timecode, removedMark: false };
  }

  /**
   * Bidirectional draft sync: removes marks whose rendered PNGs were previously synced
   * to the external composer draft (`syncedImageIds`) and have since been removed externally.
   */
  reconcileExternalImages(
    videoKey: string,
    presentImageIds: ReadonlySet<string>,
    adapter?: DraftSyncAdapter,
    emptyLabel?: string,
    locale?: "zh" | "en",
  ): ReadonlyArray<VideoMarkupMark> {
    const bucket = this.buckets.get(videoKey);
    if (!bucket || bucket.marks.length === 0) return EMPTY_MARKS;

    const removed: VideoMarkupMark[] = [];
    const remaining: VideoMarkupMark[] = [];
    for (const mark of bucket.marks) {
      if (this.syncedImageIds.has(mark.imageId) && !presentImageIds.has(mark.imageId)) {
        removed.push(mark);
        this.syncedImageIds.delete(mark.imageId);
        this.syncSeqByMarkId.delete(mark.id);
      } else {
        remaining.push(mark);
      }
    }
    if (removed.length === 0) return EMPTY_MARKS;

    const nextBucket: VideoBucket = { ...bucket, marks: remaining };
    this.buckets.set(videoKey, nextBucket);
    const prevBlock = nextBucket.lastPromptBlock;
    const nextBlock = formatMarksPromptBlock(nextBucket.mediaName, remaining, emptyLabel, locale);
    nextBucket.lastPromptBlock = nextBlock;

    if (adapter?.onSyncPromptLine) {
      for (const mark of removed) {
        adapter.onSyncPromptLine({
          prevLine: mark.lastPromptLine ?? null,
          prevPrefix: `[${nextBucket.mediaName} @ ${mark.timecode}]`,
          nextLine: null,
          mediaName: nextBucket.mediaName,
        });
      }
    } else if (adapter?.onSyncPromptBlock && nextBlock !== prevBlock) {
      adapter.onSyncPromptBlock(nextBlock, prevBlock);
    }

    this.emit();
    return removed;
  }

  /**
   * Resets all marks for a single video (e.g. after sending or clearing the composer draft).
   * If `adapter` is provided, also removes synced images and prompt lines via the adapter.
   */
  clearVideo(
    videoKey: string,
    adapter?: DraftSyncAdapter,
    emptyLabel?: string,
    locale?: "zh" | "en",
  ): void {
    const bucket = this.buckets.get(videoKey);
    if (!bucket) return;
    const removed = bucket.marks;
    const prevBlock = bucket.lastPromptBlock;
    for (const mark of removed) {
      this.syncedImageIds.delete(mark.imageId);
      this.syncSeqByMarkId.delete(mark.id);
    }
    this.buckets.delete(videoKey);

    if (adapter && removed.length > 0) {
      for (const mark of removed) {
        adapter.onRemoveImage(mark.imageId);
      }
      if (adapter.onSyncPromptLine) {
        for (const mark of removed) {
          adapter.onSyncPromptLine({
            prevLine: mark.lastPromptLine ?? null,
            prevPrefix: `[${bucket.mediaName} @ ${mark.timecode}]`,
            nextLine: null,
            mediaName: bucket.mediaName,
          });
        }
      } else if (adapter.onSyncPromptBlock) {
        const nextBlock = formatMarksPromptBlock(bucket.mediaName, EMPTY_MARKS, emptyLabel, locale);
        if (nextBlock !== prevBlock) {
          adapter.onSyncPromptBlock(nextBlock, prevBlock);
        }
      }
    }
    this.emit();
  }

  clear(): void {
    this.buckets.clear();
    this.syncSeqByMarkId.clear();
    this.syncedImageIds.clear();
    this.emit();
  }
}

export const defaultVideoMarkupStore = new VideoMarkupStore();
