import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { hydrateImagesFromPersisted, useComposerDraftStore } from "../../composerDraftStore";
import type { VideoMarkupBucket } from "./videoMarkupStore";
import {
  flushVideoMarkupPersistence,
  loadVideoMarkupBuckets,
  saveVideoMarkupBucket,
} from "./videoMarkupPersistence";

it("recovers editable clip frames after a quota failure without dropping unrelated images or reviving a cleared draft", async () => {
  const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("markup-restore"));
  const threadKey = scopedThreadKey(thread);
  const draft = useComposerDraftStore.getState();
  const rangeFrames = ["AA==", "AQ==", "Ag=="].map((png) => ({
    dataUrl: "data:image/png;base64," + png,
    width: 1,
    height: 1,
    timecode: null,
  }));
  const line = "[clip.mp4 @ 00:01–00:03] Improve pacing";
  const bucket: VideoMarkupBucket = {
    threadKey,
    videoKey: "file:/example/clip.mp4",
    mediaName: "clip.mp4",
    marks: [
      {
        id: "clip",
        imageId: "clip-1",
        imageIds: ["clip-1", "clip-2", "clip-3"],
        syncStatus: "pending",
        time: 1,
        endTime: 3,
        timecode: "00:01–00:03",
        baseFrame: rangeFrames[0]!,
        rangeFrames,
        strokes: [],
        note: "Improve pacing",
        lastPromptLine: line,
        updatedAt: Date.now(),
      },
    ],
  };
  const image = {
    id: "clip-1",
    mimeType: "image/png",
    name: "clip.png",
    sizeBytes: 1,
    dataUrl: rangeFrames[0]!.dataUrl,
  };
  const other = { ...image, id: "user", name: "user.png", dataUrl: rangeFrames[2]!.dataUrl };
  try {
    draft.setPrompt(thread, line);
    saveVideoMarkupBucket(bucket);
    await flushVideoMarkupPersistence();
    const write = Storage.prototype.setItem;
    using _quota = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (value === image.dataUrl) throw new DOMException("Storage full", "QuotaExceededError");
      write.call(this, key, value);
    });
    draft.addImages(thread, hydrateImagesFromPersisted([other, image]));
    await draft.syncPersistedAttachments(thread, [other, image]);
    await useComposerDraftStore.persist.rehydrate();
    expect(draft.getComposerDraft(thread)?.images.map((entry) => entry.id)).toEqual(["user"]);
    expect(draft.getComposerDraft(thread)?.prompt).toBe(line);
    expect(await loadVideoMarkupBuckets(threadKey)).toEqual([bucket]);

    draft.setPrompt(thread, "New message");
    expect(await loadVideoMarkupBuckets(threadKey)).toEqual([]);
    saveVideoMarkupBucket({ ...bucket, marks: [] });
    draft.setPrompt(thread, line);
    expect(await loadVideoMarkupBuckets(threadKey)).toEqual([]);
  } finally {
    draft.clearComposerContent(thread);
    saveVideoMarkupBucket({ ...bucket, marks: [] });
    await flushVideoMarkupPersistence();
  }
});
