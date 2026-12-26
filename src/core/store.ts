import { formatTimecode } from "./geometry.js";
import { renderMarkedFramePng } from "./renderer.js";
import type {
  CapturedVideoFrame,
  DraftSyncAdapter,
  FreehandStroke,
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

export function formatMarksPromptBlock(
  mediaName: string,
  marks: ReadonlyArray<VideoMarkupMark>,
  emptyLabel = "(selected area)",
): string {
  if (marks.length === 0) return "";
  return [...marks]
    .sort((a, b) => a.time - b.time)
    .map((m) => {
      const note = m.note.trim();
      return note
        ? `[${mediaName} @ ${m.timecode}] ${note}`
        : `[${mediaName} @ ${m.timecode}] ${emptyLabel}`;
    })
    .join("\n");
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

  private syncPrompt(bucket: VideoBucket, adapter?: DraftSyncAdapter, emptyLabel?: string): void {
    const nextBlock = formatMarksPromptBlock(bucket.mediaName, bucket.marks, emptyLabel);
    const prevBlock = bucket.lastPromptBlock;
    bucket.lastPromptBlock = nextBlock;
    if (adapter && nextBlock !== prevBlock) {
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
    const file = await renderMarkedFramePng(bucket.mediaName, mark);
    if (!file) return;
    if (this.syncSeqByMarkId.get(mark.id) !== seq) return;
    const latest = this.buckets.get(bucket.videoKey);
    if (!latest?.marks.some((m) => m.id === mark.id)) return;
    adapter.onUpsertImage(mark.imageId, file, mark);
  }

  addStroke(input: {
    readonly videoKey: string;
    readonly mediaName: string;
    readonly time: number;
    readonly stroke: FreehandStroke;
    readonly baseFrame: CapturedVideoFrame;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
  }): VideoMarkupMark {
    const bucket = this.ensureBucket(input.videoKey, input.mediaName);
    const existing = findMarkNearTime(bucket.marks, input.time);
    const now = Date.now();
    let updated: VideoMarkupMark;
    let nextMarks: ReadonlyArray<VideoMarkupMark>;

    if (existing) {
      updated = {
        ...existing,
        strokes: [...existing.strokes, input.stroke],
        updatedAt: now,
      };
      nextMarks = bucket.marks.map((m) => (m.id === existing.id ? updated : m));
    } else {
      const id = `vmark-${now}-${Math.random().toString(36).slice(2, 6)}`;
      updated = {
        id,
        imageId: `markup-${id}`,
        time: input.time,
        timecode: formatTimecode(input.time),
        strokes: [input.stroke],
        note: "",
        baseFrame: input.baseFrame,
        updatedAt: now,
      };
      nextMarks = [...bucket.marks, updated].sort((a, b) => a.time - b.time);
    }

    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPrompt(nextBucket, input.adapter, input.emptyLabel);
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
  }): void {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return;
    const nextMarks = bucket.marks.map((m) =>
      m.id === input.markId ? { ...m, note: input.note, updatedAt: Date.now() } : m,
    );
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPrompt(nextBucket, input.adapter, input.emptyLabel);
    this.emit();
  }

  nudgeFrame(input: {
    readonly videoKey: string;
    readonly markId: string;
    readonly time: number;
    readonly baseFrame: CapturedVideoFrame;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
  }): void {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return;
    let updated: VideoMarkupMark | null = null;
    const nextMarks = bucket.marks
      .map((m) => {
        if (m.id !== input.markId) return m;
        updated = {
          ...m,
          time: input.time,
          timecode: formatTimecode(input.time),
          baseFrame: input.baseFrame,
          updatedAt: Date.now(),
        };
        return updated;
      })
      .sort((a, b) => a.time - b.time);
    if (!updated) return;
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPrompt(nextBucket, input.adapter, input.emptyLabel);
    this.emit();
    void this.syncImage(nextBucket, updated, input.adapter);
  }

  removeMark(input: {
    readonly videoKey: string;
    readonly markId: string;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
  }): void {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return;
    const target = bucket.marks.find((m) => m.id === input.markId);
    if (!target) return;
    const nextMarks = bucket.marks.filter((m) => m.id !== input.markId);
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    input.adapter?.onRemoveImage(target.imageId);
    this.syncPrompt(nextBucket, input.adapter, input.emptyLabel);
    this.emit();
  }

  undoLastStroke(input: {
    readonly videoKey: string;
    readonly preferredMarkId?: string | null | undefined;
    readonly adapter?: DraftSyncAdapter | undefined;
    readonly emptyLabel?: string | undefined;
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
      });
      return { undoneTimecode: target.timecode, removedMark: true };
    }

    const updated: VideoMarkupMark = {
      ...target,
      strokes: target.strokes.slice(0, -1),
      updatedAt: Date.now(),
    };
    const nextMarks = bucket.marks.map((m) => (m.id === target.id ? updated : m));
    const nextBucket: VideoBucket = { ...bucket, marks: nextMarks };
    this.buckets.set(input.videoKey, nextBucket);
    this.syncPrompt(nextBucket, input.adapter, input.emptyLabel);
    this.emit();
    void this.syncImage(nextBucket, updated, input.adapter);
    return { undoneTimecode: target.timecode, removedMark: false };
  }

  clear(): void {
    this.buckets.clear();
    this.syncSeqByMarkId.clear();
    this.emit();
  }
}

export const defaultVideoMarkupStore = new VideoMarkupStore();
