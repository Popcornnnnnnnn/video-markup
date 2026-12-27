import { afterEach, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useComposerDraftStore } from "../../composerDraftStore";
import { flushVideoMarkupPersistence } from "./videoMarkupPersistence";
import {
  addVideoMarkupFrame,
  addVideoMarkupRange,
  addVideoMarkupStroke,
  ensureVideoMarkupLoaded,
  expandVideoMarkupPrompt,
  getVideoMarkupBuckets,
  restoreVideoMarkupDraft,
  getVideoMarks,
  getVideoMarkupSyncStatus,
  redoVideoMarkupStroke,
  resetVideoMarkupStoreForTests,
  retryVideoMarkupSync,
  setVideoMarkupNote,
  undoVideoMarkupStroke,
  updateVideoMarkupStroke,
} from "./videoMarkupStore";

const thread = scopeThreadRef(EnvironmentId.make("local"), ThreadId.make("video-store-test"));
const threadKey = scopedThreadKey(thread);
const scope = { threadKey, videoKey: "file:clip.mp4", mediaName: "clip.mp4" };
const draft = () => useComposerDraftStore.getState().getComposerDraft(thread);
const marks = () => getVideoMarks(threadKey, scope.videoKey);
const status = () => getVideoMarkupSyncStatus(threadKey);
const synced = () => vi.waitFor(() => expect(status()).toBe("synced"));
const canvas = document.createElement("canvas");
const baseFrame = { dataUrl: canvas.toDataURL(), width: 300, height: 150, timecode: "00:00.00s" };
const stroke = {
  id: "a",
  points: [
    { x: 0.1, y: 0.2 },
    { x: 0.4, y: 0.5 },
  ],
};

afterEach(async () => {
  useComposerDraftStore.getState().clearComposerContent(thread);
  await flushVideoMarkupPersistence();
  resetVideoMarkupStoreForTests();
});

it("keeps neighboring frames separate, restores editable geometry and expands notes only for send", async () => {
  const first = addVideoMarkupStroke({ ...scope, time: 0, baseFrame, stroke });
  const ref = { ...scope, markId: first.id };
  setVideoMarkupNote({ ...ref, strokeId: "a", note: "Move title" });
  addVideoMarkupStroke({ ...scope, time: 0, baseFrame, stroke: { ...stroke, id: "b" } });
  setVideoMarkupNote({ ...ref, strokeId: "b", note: "Crop" });
  addVideoMarkupStroke({ ...scope, time: 1 / 60, baseFrame, stroke });
  await synced();
  expect(draft()?.images).toHaveLength(2);
  expect(draft()?.prompt).toContain("Move title · Crop");
  expect(draft()?.prompt).not.toContain("#");
  expect(draft()?.prompt).not.toContain("%");
  resetVideoMarkupStoreForTests();
  await ensureVideoMarkupLoaded(threadKey);
  expect(marks()[0]?.strokes[1]?.note).toBe("Crop");
  updateVideoMarkupStroke({
    ...ref,
    stroke: {
      ...stroke,
      points: [
        { x: 0, y: 0 },
        { x: 1, y: 1 },
      ],
    },
  });
  const outgoing = expandVideoMarkupPrompt(threadKey, draft()!.prompt);
  expect(outgoing).toContain("0%,0%→100%,100%) Move title");
  expect(outgoing).toContain("10%,20%→40%,50%) Crop");
  expect(outgoing).not.toContain("#");
  expect(expandVideoMarkupPrompt(threadKey, outgoing)).toBe(outgoing);
  const rewritten = draft()!.prompt.replace("Move title · Crop", "Leave both alone");
  const edited = expandVideoMarkupPrompt(threadKey, rewritten);
  expect(edited).toContain("Leave both alone");
  expect(edited).not.toContain("Move title");
  undoVideoMarkupStroke(scope);
  expect(marks()[0]?.strokes[0]?.points).toEqual(stroke.points);
  redoVideoMarkupStroke(scope);
  await synced();
  expect(marks()[0]?.strokes[0]?.note).toBe("Move title");
  expect(marks()[0]?.strokes[0]?.points[1]?.x).toBe(1);
  expect(draft()?.images).toHaveLength(2);
});

it("shares a frame capture across whole-frame and region comments and undoes each separately after reload", async () => {
  const input = { ...scope, time: 0, baseFrame };
  const frame = addVideoMarkupFrame(input);
  const ref = { ...scope, markId: frame.id };
  setVideoMarkupNote({ ...ref, note: "Soften the lighting" });
  expect(addVideoMarkupFrame(input).frameNote).toBe("Soften the lighting");
  expect(marks()[0]?.strokes).toEqual([]);
  expect(expandVideoMarkupPrompt(threadKey, draft()!.prompt)).toBe(draft()!.prompt);
  const boxed = addVideoMarkupStroke({ ...input, stroke });
  setVideoMarkupNote({ ...ref, strokeId: stroke.id, note: "Crop" });
  setVideoMarkupNote({ ...ref, note: "Warm the lighting" });
  await synced();
  expect(boxed.id).toBe(frame.id);
  expect(draft()?.images.map((image) => image.id)).toEqual([frame.imageId]);
  expect(draft()?.prompt).toContain("Warm the lighting · Crop");
  const outgoing = expandVideoMarkupPrompt(threadKey, draft()!.prompt);
  expect(outgoing).toContain("Warm the lighting · ");
  expect(outgoing).toContain("10%,20%→40%,50%) Crop");
  expect(expandVideoMarkupPrompt(threadKey, outgoing)).toBe(outgoing);
  resetVideoMarkupStoreForTests();
  await ensureVideoMarkupLoaded(threadKey);
  undoVideoMarkupStroke(scope);
  await synced();
  expect(marks()[0]?.frameNote).toBe("Warm the lighting");
  expect(marks()[0]?.strokes).toEqual([]);
  expect(draft()?.prompt).not.toContain("Crop");
  expect(draft()?.images).toHaveLength(1);
  undoVideoMarkupStroke(scope);
  expect(marks()).toHaveLength(0);
  expect(draft()?.prompt ?? "").toBe("");
  expect(draft()?.images ?? []).toHaveLength(0);
  redoVideoMarkupStroke(scope);
  redoVideoMarkupStroke(scope);
  await synced();
  expect(marks()[0]?.frameNote).toBe("Warm the lighting");
  expect(marks()[0]?.strokes[0]?.note).toBe("Crop");
});

it("keeps redo through attachment cleanup but discards it when the source video is cleared", async () => {
  const store = useComposerDraftStore.getState();
  const file = new File(["video"], "clip.mp4", { type: "video/mp4" });
  const input = { ...scope, videoKey: "draft-video:original", time: 0, baseFrame };
  store.addFiles(
    thread,
    [
      {
        type: "file",
        id: "original",
        name: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        file,
      },
    ],
    { appendReference: true },
  );
  const mark = addVideoMarkupStroke({ ...input, stroke });
  setVideoMarkupNote({ ...input, markId: mark.id, strokeId: stroke.id, note: "Crop" });
  await synced();
  const original = draft()!.prompt;
  expect(original).toContain("clip.mp4");
  undoVideoMarkupStroke(input);
  store.clearPersistedAttachments(thread);
  expect(draft()?.files[0]?.file).toBe(file);
  expect(draft()?.images).toHaveLength(0);
  expect(draft()?.prompt).toBe("");
  expect(redoVideoMarkupStroke(input)).not.toBeNull();
  await synced();
  expect(draft()?.images.map((image) => image.id)).toEqual([mark.imageId]);
  expect(draft()?.prompt).toBe(original);
  expect(getVideoMarks(threadKey, input.videoKey)[0]?.strokes[0]?.points).toEqual(stroke.points);

  undoVideoMarkupStroke(input);
  store.clearComposerContent(thread);
  expect(redoVideoMarkupStroke(input)).toBeNull();
});

it("allows adding and undoing a whole-frame comment on an existing box", async () => {
  const input = { ...scope, time: 0, baseFrame };
  const box = addVideoMarkupStroke({ ...input, stroke });
  const ref = { ...scope, markId: box.id };
  setVideoMarkupNote({ ...ref, note: "Crop" });
  addVideoMarkupFrame(input);
  setVideoMarkupNote({ ...ref, note: "Cool the frame" });
  await synced();
  resetVideoMarkupStoreForTests();
  await ensureVideoMarkupLoaded(threadKey);
  undoVideoMarkupStroke(scope);
  expect(marks()[0]?.frameNote).toBeUndefined();
  expect(marks()[0]?.note).toBe("Crop");
  redoVideoMarkupStroke(scope);
  await synced();
  expect(marks()[0]?.note).toBe("Cool the frame · Crop");
  expect(draft()?.images).toHaveLength(1);
});

it("keeps the latest native composer wording when adding and undoing a region", async () => {
  const input = { ...scope, videoKey: "draft-video:original", time: 0, baseFrame };
  const frame = addVideoMarkupFrame(input);
  const ref = { ...input, markId: frame.id };
  setVideoMarkupNote({ ...ref, note: "Warmer" });
  const store = useComposerDraftStore.getState();
  store.setPrompt(thread, "/side " + draft()!.prompt.replace("Warmer", "Cooler"));
  const edited = draft()!.prompt;
  expect(getVideoMarks(threadKey, input.videoKey)[0]?.frameNote).toBe("Cooler");
  addVideoMarkupStroke({ ...input, stroke });
  setVideoMarkupNote({ ...ref, strokeId: stroke.id, note: "Move" });
  await synced();
  expect(draft()!.prompt).toBe(edited + " · Move");
  const outgoing = expandVideoMarkupPrompt(threadKey, draft()!.prompt);
  expect(outgoing).toContain("Cooler · ");
  expect(outgoing).toContain("10%,20%→40%,50%) Move");
  expect(outgoing).not.toContain("Warmer");
  undoVideoMarkupStroke(input);
  expect(draft()!.prompt).toBe(edited);
  redoVideoMarkupStroke(input);
  await synced();
  expect(draft()!.prompt).toBe(edited + " · Move");
});

it("uses native edits on surviving boxes, even after reload and a later player edit", async () => {
  const input = { ...scope, time: 0, baseFrame };
  const first = addVideoMarkupStroke({ ...input, stroke: { ...stroke, note: "Original" } });
  addVideoMarkupStroke({ ...input, stroke: { ...stroke, id: "b", note: "Second" } });
  await synced();
  const store = useComposerDraftStore.getState();
  store.setPrompt(thread, draft()!.prompt.replace("Original", "Updated"));
  resetVideoMarkupStoreForTests();
  await ensureVideoMarkupLoaded(threadKey);
  expect(marks()[0]?.strokes[0]?.note).toBe("Updated");
  setVideoMarkupNote({ ...scope, markId: first.id, strokeId: "b", note: "Move" });
  expect(draft()!.prompt).toContain("Updated · Move");
  undoVideoMarkupStroke(scope);
  await synced();
  expect(draft()!.prompt).toContain("Updated");
  expect(draft()!.prompt).not.toContain("Move");
});

it("reflects composer changes on clip notes without changing the attachments", async () => {
  addVideoMarkupRange({ ...scope, time: 0, endTime: 1, frames: [baseFrame, baseFrame, baseFrame] });
  await synced();
  const current = draft()!;
  const anchor = current.prompt.slice(0, current.prompt.indexOf("]") + 1);
  useComposerDraftStore.getState().setPrompt(thread, anchor + " Skip this");
  expect(marks()[0]?.note).toBe("Skip this");
  expect(draft()!.images).toEqual(current.images);
  expect(expandVideoMarkupPrompt(threadKey, draft()!.prompt)).toContain("Skip this");
});

it("never reports rejected frames as synced and deletes all three frames when a range is removed", async () => {
  const add = vi.spyOn(useComposerDraftStore.getState(), "addImages").mockReturnValueOnce([]);
  const mark = addVideoMarkupRange({
    ...scope,
    time: 0,
    endTime: 1,
    frames: [baseFrame, baseFrame, baseFrame],
  });
  expect(status()).toBe("pending");
  try {
    await vi.waitFor(() => expect(status()).toBe("error"));
    expect(draft()?.images).toHaveLength(0);
  } finally {
    add.mockRestore();
  }
  retryVideoMarkupSync({ ...scope, markId: mark.id });
  await synced();
  expect(draft()?.images.map((image) => image.id)).toEqual(mark.imageIds);
  expect(draft()?.images).toHaveLength(3);
  useComposerDraftStore.getState().removeImage(thread, mark.imageIds[1]!);
  expect(marks()).toHaveLength(0);
  expect(draft()?.images ?? []).toHaveLength(0);
  expect(draft()?.prompt ?? "").toBe("");
});

it("hides a sending mark immediately and restores its geometry if T3 returns the failed draft", async () => {
  const mark = addVideoMarkupStroke({ ...scope, time: 0, baseFrame, stroke });
  await synced();
  const current = draft()!;
  const store = useComposerDraftStore.getState();
  const send = Promise.withResolvers<void>();
  store.clearComposerContent(thread, { keepSavedUntil: send.promise });
  expect(marks()).toHaveLength(0);
  store.setPrompt(thread, current.prompt);
  store.addImages(thread, current.images);
  send.resolve();
  await send.promise;
  expect(marks()[0]?.id).toBe(mark.id);
  expect(expandVideoMarkupPrompt(threadKey, current.prompt)).toContain("10%,20%→40%,50%");
});

it("recovers a server rejection after the transport has already released the draft", async () => {
  const mark = addVideoMarkupStroke({ ...scope, time: 0, baseFrame, stroke });
  await synced();
  const current = draft()!;
  const snapshot = getVideoMarkupBuckets(threadKey);
  const store = useComposerDraftStore.getState();
  const send = Promise.withResolvers<void>();
  store.clearComposerContent(thread, { keepSavedUntil: send.promise });
  send.resolve();
  await send.promise;
  await flushVideoMarkupPersistence();
  expect(marks()).toHaveLength(0);
  store.setPrompt(thread, current.prompt);
  store.addImages(thread, current.images);
  restoreVideoMarkupDraft(snapshot);
  resetVideoMarkupStoreForTests();
  await ensureVideoMarkupLoaded(threadKey);
  expect(marks()[0]?.id).toBe(mark.id);
  expect(expandVideoMarkupPrompt(threadKey, draft()!.prompt)).toContain("10%,20%→40%,50%");
});

it("separates high-rate timestamps and two videos with the same name", async () => {
  const first = addVideoMarkupStroke({ ...scope, time: 0.025, baseFrame, stroke });
  const second = addVideoMarkupStroke({ ...scope, time: 4 / 120, baseFrame, stroke });
  const third = addVideoMarkupStroke({
    ...scope,
    videoKey: "other",
    time: first.time,
    baseFrame,
    stroke,
  });
  expect(first.timecode).not.toBe(second.timecode);
  expect(first.lastPromptLine).not.toBe(third.lastPromptLine);
  await synced();
  useComposerDraftStore.getState().removeImage(thread, first.imageId);
  expect(draft()?.prompt).toContain(second.lastPromptLine);
  expect(draft()?.prompt).toContain(third.lastPromptLine);
  expect(draft()?.prompt).not.toContain(first.lastPromptLine);
});

it.each([
  [0, ""],
  [2, "/side "],
  [0, "/side "],
  [0, "  /BTW  "],
  [0, "/side\n"],
] as const)(
  "keeps the correct box per note after a newer mark at %ss and failed %j chat",
  async (time, command) => {
    const original = addVideoMarkupStroke({
      ...scope,
      time: 0,
      baseFrame,
      stroke: { ...stroke, note: "Original" },
    });
    await synced();
    const failed = draft()!;
    const snapshot = getVideoMarkupBuckets(threadKey);
    const store = useComposerDraftStore.getState();
    store.clearComposerContent(thread);
    const newer = addVideoMarkupStroke({
      ...scope,
      time,
      baseFrame,
      stroke: {
        ...stroke,
        id: "new",
        note: "New",
        points: [
          { x: 0.5, y: 0.6 },
          { x: 0.7, y: 0.8 },
        ],
      },
    });
    await synced();
    const failedPrompt = command + failed.prompt;
    store.setPrompt(thread, draft()!.prompt + "\n\n" + failedPrompt);
    store.addImages(thread, failed.images);
    restoreVideoMarkupDraft(snapshot, failedPrompt);
    restoreVideoMarkupDraft(snapshot, failedPrompt);
    expect(marks().map((mark) => mark.time)).toEqual([0, time]);
    expect(new Set(marks().map((mark) => mark.timecode)).size).toBe(2);
    const outgoing = expandVideoMarkupPrompt(threadKey, draft()!.prompt);
    expect(outgoing).toContain("50%,60%→70%,80%) New");
    expect(outgoing).toContain("10%,20%→40%,50%) Original");
    expect(draft()!.prompt.startsWith(newer.lastPromptLine + "\n\n" + command)).toBe(true);
    resetVideoMarkupStoreForTests();
    await ensureVideoMarkupLoaded(threadKey);
    setVideoMarkupNote({ ...scope, markId: original.id, note: "Revised" });
    expect(draft()!.prompt).toContain("Revised");
    expect(draft()!.prompt).toContain("New");
    store.removeImage(thread, original.imageId);
    expect(marks().map((mark) => mark.id)).toEqual([newer.id]);
    expect(draft()!.prompt).toBe(
      newer.lastPromptLine + (command.endsWith("\n") ? "\n\n/side" : ""),
    );
  },
);
