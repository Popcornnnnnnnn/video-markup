import { formatStrokesCoords, formatTimecode } from "./geometry.js";
import { renderMarkedFramePng } from "./renderer.js";
import type {
  CapturedVideoFrame,
  DraftSyncAdapter,
  FreehandStroke,
  PromptLineSyncUpdate,
  VideoMarkupMark,
} from "./types.js";

export const MARK_TIME_MERGE_WINDOW_SEC = 0.0005;
const EMPTY_MARKS: ReadonlyArray<VideoMarkupMark> = [];

interface VideoBucket {
  readonly videoKey: string;
  readonly mediaName: string;
  marks: ReadonlyArray<VideoMarkupMark>;
  past: Change[];
  future: Change[];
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

export function formatMarkNote(mark: Pick<VideoMarkupMark, "note" | "strokes">): string {
  const notes = mark.strokes.map(stroke => stroke.note?.trim());
  return [mark.note.trim(), ...notes].filter(Boolean).join(" · ");
}

export function formatMarkPromptLine(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "note" | "range" | "frameNoteIndex">,
  emptyLabel = "(selected area)",
  locale?: "zh" | "en",
): string {
  const resolvedLocale = inferLocale(emptyLabel, locale);
  const anchor = `[${mediaName} @ ${mark.timecode}]`;
  const frame = resolvedLocale === "zh" ? "整帧" : "Whole frame";
  const note = mark.note.trim();
  if (!mark.strokes.length) {
    if (!mark.range) return `${anchor} ${note || frame}`;
    const range = resolvedLocale === "zh" ? "起点、中间、终点" : "Start, middle, end";
    return `${anchor} ${note ? `(${range}) ${note}` : range}`;
  }
  if (mark.frameNoteIndex === undefined && !mark.strokes.some(s => s.note?.trim())) {
    return `${anchor} ${formatStrokesCoords(mark.strokes, resolvedLocale)} ${note || emptyLabel}`;
  }
  const parts = mark.strokes.map(stroke =>
    `${formatStrokesCoords([stroke], resolvedLocale)} ${stroke.note?.trim() || emptyLabel}`,
  );
  if (note) parts.unshift(`(${frame}) ${note}`);
  else if (mark.frameNoteIndex !== undefined) parts.unshift(frame);
  return `${anchor} ${parts.join(" · ")}`;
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

// Comments can contain literal separators. Split only at generated region labels.
function promptParts(body: string) {
  let region = 0;
  return body.split(/ · (?=\((?:box|区域) \d+%,)/).map(part => {
    const label = part.match(/^(?:\((?:box|区域) \d+%,\d+%→\d+%,\d+%\) )+/)?.[0];
    const prefix = label ?? part.match(/^\((?:Whole frame|整帧)\) /)?.[0] ?? "";
    return { key: label ? ++region : 0, prefix, text: part.slice(prefix.length) };
  });
}

// Only replace comments edited in the player. Carry native composer wording
// across added regions, changed coordinates, and the inverse changes on undo.
function mergePromptLine(current: string, update: PromptLineSyncUpdate): string {
  const { prevLine, prevPrefix, nextLine, mediaName } = update;
  if (!nextLine || !prevLine || !prevPrefix || current.trim() === prevLine) return nextLine ?? "";
  const timecode = extractTimecodeFromLine(nextLine, `[${mediaName} @ `);
  if (!timecode) return nextLine;
  const prefix = `[${mediaName} @ ${timecode}]`;
  const before = promptParts(prevLine.slice(prevPrefix.length).trim());
  const edited = promptParts(current.trim().slice(prevPrefix.length).trim());
  const after = promptParts(nextLine.slice(prefix.length).trim());
  const body = after.map(part => {
    const original = before.find(p => p.key === part.key);
    const manual = edited.find(p => p.key === part.key);
    return part.prefix + (manual && original?.text === part.text ? manual.text : part.text);
  });
  return prefix + " " + body.join(" · ");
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
      lines[matchIdx] = mergePromptLine(lines[matchIdx]!, update);
      return lines.join("\n");
    }
    lines.splice(matchIdx, 1);
    return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  // A missing anchor may be a deliberate deletion in the composer.
  if (!update.nextLine || update.prevPrefix) {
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
  // Legacy adapters supply a block even when only one anchored line changed.
  // Match the anchors, since the previously generated block may no longer exist.
  const mediaName = prevBlock.match(/^\[(.+?) @ \d+:\d+/)?.[1];
  if (mediaName) {
    const anchored = (block: string) => new Map(block.split("\n").filter(Boolean).map(line => {
      const time = extractTimecodeFromLine(line, `[${mediaName} @ `);
      return [`[${mediaName} @ ${time}]`, line];
    }));
    const oldLines = anchored(prevBlock);
    const newLines = anchored(nextBlock);
    const removed = [...oldLines.keys()].filter(key => !newLines.has(key));
    const added = [...newLines.keys()].filter(key => !oldLines.has(key));
    if (removed.length === 1 && added.length === 1) {
      // Moving a mark changes only its anchor.
      return syncPromptLine(existingPrompt, {
        prevLine: oldLines.get(removed[0]!)!, prevPrefix: removed[0]!, nextLine: newLines.get(added[0]!)!, mediaName,
      });
    }
    let prompt = existingPrompt;
    for (const key of new Set([...oldLines.keys(), ...newLines.keys()])) {
      const prevLine = oldLines.get(key) ?? null;
      const nextLine = newLines.get(key) ?? null;
      if (prevLine !== nextLine) {
        prompt = syncPromptLine(prompt, { prevLine, prevPrefix: prevLine ? key : null, nextLine, mediaName });
      }
    }
    return prompt;
  }
  if (prevBlock && existingPrompt.includes(prevBlock)) {
    return existingPrompt.replace(prevBlock, nextBlock).replace(/\n{3,}/g, "\n\n").trim();
  }
  if (!nextBlock) return existingPrompt;
  return existingPrompt.trim() ? `${existingPrompt.trimEnd()}\n\n${nextBlock}` : nextBlock;
}

function markId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `vmark-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface Change {
  before: VideoMarkupMark | null;
  after: VideoMarkupMark | null;
}

interface MarkContext {
  readonly videoKey: string;
  readonly adapter?: DraftSyncAdapter | undefined;
  readonly emptyLabel?: string | undefined;
  readonly locale?: "zh" | "en" | undefined;
}

interface FrameInput extends MarkContext {
  mediaName: string;
  time: number;
  baseFrame: CapturedVideoFrame;
}

export function markImageIds(mark: VideoMarkupMark): string[] {
  const id = mark.imageId;
  return mark.range ? [id, id + "-middle", id + "-end"] : [id];
}

export class VideoMarkupStore {
  private readonly buckets = new Map<string, VideoBucket>();
  private readonly resets = new Set<(videoKey?: string) => void>();
  private readonly jumps = new Set<(videoKey: string, markId: string) => void>();
  private readonly listeners = new Set<() => void>();
  private readonly generations = new Map<string, symbol>();
  private readonly uploads = new Map<string, Promise<void>>();
  private readonly syncedImageIds = new Set<string>();
  private readonly renderFrame: typeof renderMarkedFramePng;

  constructor(options?: VideoMarkupStoreOptions) {
    this.renderFrame = options?.renderFrame ?? renderMarkedFramePng;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  onReset(listener: (videoKey?: string) => void) {
    this.resets.add(listener);
    return () => { this.resets.delete(listener); };
  }

  onJump(listener: (videoKey: string, markId: string) => void) {
    this.jumps.add(listener);
    return () => { this.jumps.delete(listener); };
  }

  jumpToMark(videoKey: string, markId: string) {
    for (const jump of this.jumps) jump(videoKey, markId);
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  private ensureBucket(videoKey: string, mediaName: string): VideoBucket {
    const existing = this.buckets.get(videoKey);
    if (existing) return existing;
    const created: VideoBucket = {
      videoKey, mediaName, marks: EMPTY_MARKS, lastPromptBlock: "", past: [], future: [],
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

  private changeState(bucket: VideoBucket, id: string, syncState: NonNullable<VideoMarkupMark["syncState"]>) {
    bucket.marks = bucket.marks.map(m => m.id === id ? { ...m, syncState } : m);
    this.emit();
  }

  private async syncImage(bucket: VideoBucket, mark: VideoMarkupMark, adapter: DraftSyncAdapter) {
    const token = Symbol();
    this.generations.set(mark.id, token);
    const current = () => this.generations.get(mark.id) === token;
    const ids = markImageIds(mark);
    const frames = mark.range
      ? [mark.baseFrame, mark.range.middleFrame, mark.range.endFrame]
      : [mark.baseFrame];
    try {
      for (const [i, baseFrame] of frames.entries()) {
        const id = ids[i]!;
        const file = await this.renderFrame(bucket.mediaName, {
          strokes: mark.strokes, baseFrame,
          timecode: mark.range ? baseFrame.timecode : mark.timecode,
        });
        if (!current()) return;
        if (!file) throw new Error("Frame encoding failed");
        const pending = this.uploads.get(id);
        if (pending) await pending.catch(() => {});
        if (!current()) return;
        const result = adapter.onUpsertImage(id, file, mark);
        if (result instanceof Promise || (result && typeof (result as PromiseLike<unknown>).then === "function")) {
          const upload = Promise.resolve(result).then(accepted => {
            if (accepted === false) throw new Error("Attachment rejected");
          });
          this.uploads.set(id, upload);
          try {
            await upload;
          } finally {
            this.uploads.delete(id);
            if (!this.generations.has(mark.id)) adapter.onRemoveImage(id);
          }
        } else if (result === false) throw new Error("Attachment rejected");
        if (!current()) return;
        this.syncedImageIds.add(id);
      }
      this.changeState(bucket, mark.id, "synced");
    } catch {
      if (current()) this.changeState(bucket, mark.id, "failed");
    }
  }

  retrySync(input: MarkContext) {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket || !input.adapter) return;
    for (const mark of bucket.marks) {
      if (mark.syncState !== "failed") continue;
      this.changeState(bucket, mark.id, "pending");
      void this.syncImage(bucket, mark, input.adapter);
    }
  }

  private change(
    bucket: VideoBucket, context: MarkContext, before: VideoMarkupMark | null,
    candidate: VideoMarkupMark | null, action: "commit" | "history" | "note" | "external" = "commit",
  ) {
    const { adapter, locale, emptyLabel } = context;
    const lastPromptLine = candidate
      ? formatMarkPromptLine(bucket.mediaName, candidate, emptyLabel, locale) : null;
    const syncState = action === "note" ? before!.syncState! : adapter ? "pending" : "local";
    const after: VideoMarkupMark | null = candidate
      ? { ...candidate, updatedAt: Date.now(), lastPromptLine: lastPromptLine!, syncState } : null;
    const id = (after ?? before)!.id;
    if (action === "commit") {
      bucket.past.push({ before, after });
      if (bucket.past.length > 40) bucket.past.splice(0, bucket.past.length - 40);
      bucket.future = [];
    } else if (action === "external") {
      bucket.past = bucket.past.filter(step => (step.after ?? step.before)?.id !== id);
      bucket.future = [];
    }
    const kept = bucket.marks.filter(m => m.id !== id);
    if (after) kept.push(after);
    bucket.marks = kept.sort((a, b) => a.time - b.time);
    if (!after && before) {
      this.generations.delete(id);
      for (const imageId of markImageIds(before)) {
        this.syncedImageIds.delete(imageId);
        adapter?.onRemoveImage(imageId);
      }
    }
    if (adapter?.onSyncPromptLine) {
      if (before?.lastPromptLine !== lastPromptLine) adapter.onSyncPromptLine({
        prevLine: before?.lastPromptLine ?? null,
        prevPrefix: before ? `[${bucket.mediaName} @ ${before.timecode}]` : null,
        nextLine: lastPromptLine,
        mediaName: bucket.mediaName,
      });
    } else if (adapter?.onSyncPromptBlock) {
      const block = formatMarksPromptBlock(bucket.mediaName, bucket.marks, emptyLabel, locale);
      if (block !== bucket.lastPromptBlock) adapter.onSyncPromptBlock(block, bucket.lastPromptBlock);
      bucket.lastPromptBlock = block;
    }
    if (after && adapter && action !== "note") void this.syncImage(bucket, after, adapter);
    this.emit();
    return after;
  }

  addFrame(input: FrameInput): VideoMarkupMark {
    return this.addToFrame(input);
  }

  addStroke(input: FrameInput & { stroke: FreehandStroke }): VideoMarkupMark {
    return this.addToFrame(input, input.stroke);
  }

  private addToFrame(input: FrameInput, stroke?: FreehandStroke): VideoMarkupMark {
    const bucket = this.ensureBucket(input.videoKey, input.mediaName);
    const existing = findMarkNearTime(bucket.marks.filter(m => !m.range), input.time);
    if (!stroke && existing?.frameNoteIndex !== undefined) return existing;
    const id = existing?.id ?? markId();
    const base = existing ?? {
      id, imageId: `markup-${id}`, time: input.time, timecode: formatTimecode(input.time),
      strokes: [], note: "", baseFrame: input.baseFrame, updatedAt: Date.now(),
    };
    return this.change(bucket, input, existing, stroke
      ? { ...base, strokes: [...base.strokes, stroke] }
      : { ...base, frameNoteIndex: base.strokes.length })!;
  }

  addRange(input: MarkContext & {
    mediaName: string; start: number; end: number;
    frames: readonly [CapturedVideoFrame, CapturedVideoFrame, CapturedVideoFrame];
  }): VideoMarkupMark {
    const bucket = this.ensureBucket(input.videoKey, input.mediaName);
    const timecode = `${formatTimecode(input.start)}–${formatTimecode(input.end)}`;
    const existing = bucket.marks.find(m => m.timecode === timecode);
    if (existing) return existing;
    const id = markId();
    const [baseFrame, middleFrame, endFrame] = input.frames;
    return this.change(bucket, input, null, {
      id, imageId: `markup-${id}`, time: input.start, timecode, strokes: [], note: "", baseFrame,
      range: { end: input.end, middleFrame, endFrame }, updatedAt: Date.now(),
    })!;
  }

  setNote(input: MarkContext & { markId: string; note: string; strokeId?: string | undefined }) {
    const bucket = this.buckets.get(input.videoKey);
    const mark = bucket?.marks.find(m => m.id === input.markId);
    if (!bucket || !mark) return;
    const updated = input.strokeId
      ? { ...mark, strokes: mark.strokes.map(s => s.id === input.strokeId ? { ...s, note: input.note } : s) }
      : { ...mark, note: input.note };
    this.change(bucket, input, mark, updated, "note");
  }

  updateStroke(input: MarkContext & { markId: string; stroke: FreehandStroke }) {
    const bucket = this.buckets.get(input.videoKey);
    const mark = bucket?.marks.find(m => m.id === input.markId);
    if (!bucket || !mark) return;
    this.change(bucket, input, mark, {
      ...mark, strokes: mark.strokes.map(s => s.id === input.stroke.id ? input.stroke : s),
    });
  }

  nudgeFrame(input: MarkContext & { markId: string; time: number; baseFrame: CapturedVideoFrame }) {
    const bucket = this.buckets.get(input.videoKey);
    const mark = bucket?.marks.find(m => m.id === input.markId);
    if (!bucket || !mark || mark.range || findMarkNearTime(bucket.marks.filter(m => !m.range), input.time)) return;
    this.change(bucket, input, mark, {
      ...mark, time: input.time, timecode: formatTimecode(input.time), baseFrame: input.baseFrame,
    });
  }

  removeMark(input: MarkContext & { markId: string }) {
    const bucket = this.buckets.get(input.videoKey);
    const target = bucket?.marks.find(m => m.id === input.markId);
    if (target && bucket) this.change(bucket, input, target, null);
  }

  private history(input: MarkContext & { preferredMarkId?: string | null | undefined }, redo: boolean) {
    const bucket = this.buckets.get(input.videoKey);
    if (!bucket) return null;
    const from = redo ? bucket.future : bucket.past;
    const to = redo ? bucket.past : bucket.future;
    let index = from.length - 1;
    if (input.preferredMarkId) {
      for (let i = index; i >= 0; i--) {
        const step = from[i]!;
        if ((step.after ?? step.before)?.id === input.preferredMarkId) {
          index = i;
          break;
        }
      }
    }
    const step = from.splice(index, 1)[0];
    if (!step) return null;
    const target = redo ? step.after : step.before;
    const prior = (step.after ?? step.before)!;
    const current = bucket.marks.find(m => m.id === prior.id) ?? null;
    const updated = target && current ? {
      ...target,
      note: target.frameNoteIndex === current.frameNoteIndex ? current.note : target.note,
      strokes: target.strokes.map(s => {
        const match = current.strokes.find(t => t.id === s.id);
        return match?.note !== undefined ? { ...s, note: match.note } : s;
      }),
    } : target;
    to.push(redo ? { before: current, after: updated } : { before: updated, after: current });
    this.change(bucket, input, current, updated, "history");
    return { undoneTimecode: prior.timecode, removedMark: updated === null };
  }

  undoLastStroke(input: MarkContext & { preferredMarkId?: string | null | undefined }) {
    return this.history(input, false);
  }

  redo(input: MarkContext) {
    return this.history(input, true);
  }

  reconcileExternalImages(
    videoKey: string, presentImageIds: ReadonlySet<string>, adapter?: DraftSyncAdapter,
    emptyLabel?: string, locale?: "zh" | "en",
  ): ReadonlyArray<VideoMarkupMark> {
    const bucket = this.buckets.get(videoKey);
    if (!bucket) return EMPTY_MARKS;
    const removed = bucket.marks.filter(m =>
      markImageIds(m).some(id => this.syncedImageIds.has(id) && !presentImageIds.has(id)));
    for (const mark of removed) {
      this.change(bucket, { videoKey, adapter, emptyLabel, locale }, mark, null, "external");
    }
    return removed;
  }

  restore(input: MarkContext & { mediaName: string; marks: readonly VideoMarkupMark[] }) {
    const bucket = this.ensureBucket(input.videoKey, input.mediaName);
    if (bucket.marks.length) return;
    for (const mark of input.marks) {
      if (mark.range) {
        this.change(bucket, input, null, mark);
        continue;
      }
      let previous: VideoMarkupMark | null = null;
      // Replay the frame note in its original position among region additions.
      const total = mark.strokes.length + Number(mark.frameNoteIndex !== undefined);
      for (let i = Math.max(1, total - 39); i < total; i++) {
        const beforeNote = mark.frameNoteIndex !== undefined && i <= mark.frameNoteIndex;
        const count = mark.frameNoteIndex !== undefined && !beforeNote ? i - 1 : i;
        const partial = {
          ...mark,
          note: beforeNote ? "" : mark.note,
          frameNoteIndex: beforeNote ? undefined : mark.frameNoteIndex,
          strokes: mark.strokes.slice(0, count),
        };
        bucket.past.push({ before: previous, after: partial });
        previous = partial;
      }
      this.change(bucket, input, null, mark);
      bucket.past[bucket.past.length - 1]!.before = previous;
    }
  }

  clearVideo(videoKey: string, adapter?: DraftSyncAdapter, emptyLabel?: string, locale?: "zh" | "en") {
    for (const reset of this.resets) reset(videoKey);
    const bucket = this.buckets.get(videoKey);
    if (!bucket) return;
    for (const mark of bucket.marks) {
      this.change(bucket, { videoKey, adapter, emptyLabel, locale }, mark, null, "external");
    }
    this.buckets.delete(videoKey);
    this.emit();
  }

  clear(): void {
    for (const reset of this.resets) reset();
    this.buckets.clear();
    this.generations.clear();
    this.syncedImageIds.clear();
    this.emit();
  }
}

export const defaultVideoMarkupStore = new VideoMarkupStore();
