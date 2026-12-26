import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  DraftId,
  recoverableVideoMarkupImages,
  videoMarkupAnchorOffset,
  resolveComposerDraftKey,
  useComposerDraftStore,
} from "../../composerDraftStore";
import type { VideoMarkupBucket, VideoMarkupMark } from "./videoMarkupStore";

// Keep source frames separate so typing a note never rewrites several full-size PNGs.
type FrameData = Pick<VideoMarkupMark, "baseFrame" | "rangeFrames">;
type SavedMark = Omit<VideoMarkupMark, keyof FrameData>;
interface SavedBucket extends Omit<VideoMarkupBucket, "marks" | "threadKey"> {
  readonly threadKey: string;
  readonly marks: readonly SavedMark[];
  readonly savedAt: number;
}

const orphanAge = 24 * 60 * 60 * 1000;
let opening: Promise<IDBDatabase> | undefined;
const pending = new Set<Promise<void>>();

function draftTarget(threadKey: string) {
  return parseScopedThreadKey(threadKey) ?? DraftId.make(threadKey);
}

function currentDraft(threadKey: string) {
  return useComposerDraftStore.getState().getComposerDraft(draftTarget(threadKey));
}

function anchor(bucket: SavedBucket, mark: SavedMark) {
  return bucket.compact ? `[@ ${mark.timecode}]` : `[${bucket.mediaName} @ ${mark.timecode}]`;
}

function isReferenced(bucket: SavedBucket, mark: SavedMark) {
  const draft = currentDraft(bucket.threadKey);
  if (!draft) return false;
  if (draft.images.some((image) => mark.imageIds.includes(image.id))) return true;
  // A reload can interrupt PNG encoding. The draft must still own the exact source.
  if (
    bucket.videoKey.startsWith("draft-video:") &&
    !draft.files.some((file) => "draft-video:" + file.id === bucket.videoKey)
  )
    return false;
  const prefix = anchor(bucket, mark);
  return draft.prompt.split("\n").some((line) => videoMarkupAnchorOffset(line, prefix) >= 0);
}

function registerBackup(bucket: SavedBucket, mark: SavedMark) {
  const threadKey = resolveComposerDraftKey(
    useComposerDraftStore.getState(),
    draftTarget(bucket.threadKey),
  );
  if (!threadKey) return;
  const prefix = anchor(bucket, mark);
  for (const id of mark.imageIds) recoverableVideoMarkupImages.set(id, { threadKey, prefix });
}

function frameKey(bucket: SavedBucket, mark: SavedMark) {
  return [bucket.threadKey, bucket.videoKey, mark.id];
}

function pruneOrphans(db: IDBDatabase) {
  // Normal sends and deletes remove their own entries. Sweep abandoned drafts on next boot.
  const tx = db.transaction(["buckets", "frames"], "readwrite");
  const request = tx
    .objectStore("buckets")
    .index("savedAt")
    .openCursor(IDBKeyRange.upperBound(Date.now() - orphanAge));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    const bucket: SavedBucket = cursor.value;
    if (
      useComposerDraftStore.persist.hasHydrated() &&
      !bucket.marks.some((mark) => isReferenced(bucket, mark))
    ) {
      for (const mark of bucket.marks) tx.objectStore("frames").delete(frameKey(bucket, mark));
      cursor.delete();
    }
    cursor.continue();
  };
}

function openDatabase() {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("t3code:video-markup", 1);
    request.onupgradeneeded = () => {
      const buckets = request.result.createObjectStore("buckets", {
        keyPath: ["threadKey", "videoKey"],
      });
      buckets.createIndex("thread", "threadKey");
      buckets.createIndex("savedAt", "savedAt");
      request.result.createObjectStore("frames");
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = db.onversionchange = () => {
        opening = undefined;
        db.close();
      };
      pruneOrphans(db);
      resolve(db);
    };
    request.onerror = () => {
      opening = undefined;
      reject(request.error);
    };
  }));
}

function finished(tx: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

async function write(bucket: VideoMarkupBucket, threadKey: string) {
  const db = await openDatabase();
  const tx = db.transaction(["buckets", "frames"], "readwrite");
  const metadata = tx.objectStore("buckets");
  const frames = tx.objectStore("frames");
  const key = [threadKey, bucket.videoKey];
  const saved: SavedBucket = {
    threadKey,
    videoKey: bucket.videoKey,
    mediaName: bucket.mediaName,
    compact: bucket.compact,
    marks: bucket.marks.map(({ baseFrame: _, rangeFrames: __, ...mark }) => mark),
    savedAt: Date.now(),
  };
  const request = metadata.get(key);
  let previous: SavedBucket | undefined;
  request.onsuccess = () => {
    previous = request.result;
    for (const mark of previous?.marks ?? []) {
      if (!saved.marks.some((m) => m.id === mark.id)) frames.delete(frameKey(saved, mark));
    }
    for (const mark of bucket.marks) {
      const prior = previous?.marks.find((m) => m.id === mark.id);
      if (prior && prior.time === mark.time && prior.endTime === mark.endTime) continue;
      frames.put(
        { baseFrame: mark.baseFrame, rangeFrames: mark.rangeFrames },
        frameKey(saved, mark),
      );
    }
    if (saved.marks.length) metadata.put(saved);
    else metadata.delete(key);
  };
  await finished(tx);
  for (const mark of previous?.marks ?? []) {
    for (const id of mark.imageIds) recoverableVideoMarkupImages.delete(id);
  }
  for (const mark of saved.marks) registerBackup(saved, mark);
}

function warn(threadKey: string, videoKey?: string) {
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent("video-markup-storage-error", {
        detail: { threadKey, videoKey },
      }),
    );
  }
}

export function saveVideoMarkupBucket(bucket: VideoMarkupBucket): void {
  const { threadKey, videoKey } = bucket;
  if (!threadKey) return;
  const operation = write(bucket, threadKey).catch(() => warn(threadKey, videoKey));
  pending.add(operation);
  void operation.then(() => pending.delete(operation));
}

export async function flushVideoMarkupPersistence(): Promise<void> {
  await Promise.all(pending);
}

export async function loadVideoMarkupBuckets(
  threadKey: string,
): Promise<readonly VideoMarkupBucket[]> {
  if (!currentDraft(threadKey)) return [];
  try {
    await flushVideoMarkupPersistence();
    const db = await openDatabase();
    const tx = db.transaction(["buckets", "frames"], "readonly");
    const request = tx.objectStore("buckets").index("thread").getAll(threadKey);
    const result: Array<SavedBucket & { restored: VideoMarkupMark[] }> = [];
    request.onsuccess = () => {
      for (const bucket of request.result as SavedBucket[]) {
        const restored: VideoMarkupMark[] = [];
        result.push({ ...bucket, restored });
        for (const mark of bucket.marks) {
          if (!isReferenced(bucket, mark)) continue;
          const lookup = tx.objectStore("frames").get(frameKey(bucket, mark));
          lookup.onsuccess = () => {
            const data: FrameData | undefined = lookup.result;
            // Only local capture data may reach the preview image or the PNG renderer.
            if (!data?.baseFrame?.dataUrl.startsWith("data:image/")) return;
            const captures = data.rangeFrames ?? [data.baseFrame];
            if (
              captures.length !== mark.imageIds.length ||
              !captures.every((frame) => frame.dataUrl.startsWith("data:image/"))
            )
              return;
            restored.push({ ...mark, ...data });
          };
        }
      }
    };
    await finished(tx);
    return result.flatMap((bucket) => {
      // The user could have sent or deleted the draft while IndexedDB was reading.
      const marks = bucket.restored.filter((mark) => isReferenced(bucket, mark));
      for (const mark of marks) registerBackup(bucket, mark);
      return marks.length
        ? [
            {
              threadKey,
              videoKey: bucket.videoKey,
              mediaName: bucket.mediaName,
              compact: bucket.compact,
              marks,
            },
          ]
        : [];
    });
  } catch {
    warn(threadKey);
    return [];
  }
}
