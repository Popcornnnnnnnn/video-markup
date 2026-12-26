import { describe, expect, it, vi } from "vitest";
import {
  computeObjectContainRect,
  formatCompactTime,
  formatStrokesCoords,
  formatTimecode,
  normalizeClientPoint,
} from "../src/core/geometry.js";
import {
  findMarkNearTime,
  formatMarksPromptBlock,
  replacePromptBlock,
  syncPromptLine,
  VideoMarkupStore,
} from "../src/core/store.js";
import type { CapturedVideoFrame, DraftSyncAdapter, FreehandStroke } from "../src/core/types.js";

const FAKE_FRAME: CapturedVideoFrame = {
  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  width: 1080,
  height: 1920,
  timecode: "00:02.15s",
};

const makeFakeFile = (name = "clip_at_00-02.15s.png") =>
  new File([new Uint8Array([137, 80, 78, 71])], name, { type: "image/png" });

describe("geometry & structured coordinates", () => {
  it("formats timecodes and compact times cleanly including edge values", () => {
    expect(formatTimecode(0)).toBe("00:00.00s");
    expect(formatTimecode(2.15)).toBe("00:02.15s");
    expect(formatTimecode(125.4)).toBe("02:05.40s");
    expect(formatTimecode(-5)).toBe("00:00.00s");
    expect(formatTimecode(Number.NaN)).toBe("00:00.00s");
    expect(formatCompactTime(0)).toBe("00:00");
    expect(formatCompactTime(65.8)).toBe("01:05");
    expect(formatCompactTime(-1)).toBe("00:00");
  });

  it("computes exact pillarboxed rect for 9:16 portrait video inside 16:9 box", () => {
    const rect = computeObjectContainRect(640, 360, 1080, 1920);
    expect(rect.height).toBe(360);
    expect(rect.width).toBeCloseTo(202.5, 3);
    expect(rect.left).toBeCloseTo(218.75, 3);
    expect(rect.top).toBe(0);
  });

  it("computes exact letterboxed rect for 16:9 landscape video inside square box", () => {
    const rect = computeObjectContainRect(400, 400, 1920, 1080);
    expect(rect.width).toBe(400);
    expect(rect.height).toBeCloseTo(225, 3);
    expect(rect.left).toBe(0);
    expect(rect.top).toBeCloseTo(87.5, 3);
  });

  it("normalizes client points against content rect and clamps to [0, 1]", () => {
    const rect = computeObjectContainRect(640, 360, 1080, 1920);
    const center = normalizeClientPoint(100 + 320, 50 + 180, 100, 50, rect);
    expect(center.x).toBeCloseTo(0.5, 3);
    expect(center.y).toBeCloseTo(0.5, 3);
    const outside = normalizeClientPoint(100, 50, 100, 50, rect);
    expect(outside).toEqual({ x: 0, y: 0 });
  });

  it("formats single-stroke and multi-stroke bounding box coordinates with clamping", () => {
    const box1: FreehandStroke = {
      id: "b1",
      kind: "box",
      points: [
        { x: 0.68, y: 0.91 },
        { x: 0.12, y: 0.74 },
      ],
    };
    const box2: FreehandStroke = {
      id: "b2",
      kind: "box",
      points: [
        { x: 0.7, y: 0.1 },
        { x: 1.2, y: 0.28 },
      ],
    };
    const freehand: FreehandStroke = {
      id: "f1",
      kind: "freehand",
      points: [
        { x: 0.2, y: 0.3 },
        { x: 0.15, y: 0.5 },
        { x: 0.45, y: 0.42 },
      ],
    };

    expect(formatStrokesCoords([])).toBe("");
    expect(formatStrokesCoords([box1], "en")).toBe("(box 12%,74%→68%,91%)");
    expect(formatStrokesCoords([box1], "zh")).toBe("(区域 12%,74%→68%,91%)");
    expect(formatStrokesCoords([box1, box2], "en")).toBe(
      "(box 12%,74%→68%,91%) (box 70%,10%→100%,28%)",
    );
    expect(formatStrokesCoords([freehand], "en")).toBe("(box 15%,30%→45%,50%)");
  });
});

describe("per-line anchor prompt sync", () => {
  it("preserves edits to empty frame placeholders through region additions and frame moves", () => {
    let prompt = "";
    const adapter: DraftSyncAdapter = {
      onUpsertImage: vi.fn(),
      onRemoveImage: vi.fn(),
      onSyncPromptLine: update => { prompt = syncPromptLine(prompt, update); },
    };
    const store = new VideoMarkupStore();
    const context = { videoKey: "empty", mediaName: "a.mp4", time: 2, baseFrame: FAKE_FRAME, adapter, locale: "zh" } as const;
    const mark = store.addFrame(context);
    prompt = prompt.replace("整帧", "保留暖色");
    store.addStroke({ ...context, stroke: { id: "b", points: [{ x: .1, y: .1 }, { x: .2, y: .2 }] } });
    store.setNote({ ...context, markId: mark.id, strokeId: "b", note: "放大" });
    store.nudgeFrame({ ...context, markId: mark.id, time: 3 });
    expect(prompt).toBe("[a.mp4 @ 00:03.00s] 保留暖色 · (区域 10%,10%→20%,20%) 放大");
    prompt = "保留这行";
    store.setNote({ ...context, markId: mark.id, strokeId: "b", note: "拉近" });
    expect(prompt).toBe("保留这行");
  });

  it.each(["line", "block"])("keeps manual edits when adding and editing regions on the same frame (%s)", mode => {
    let prompt = "Intro";
    const adapter: DraftSyncAdapter = {
      onUpsertImage: vi.fn(),
      onRemoveImage: vi.fn(),
      onSyncPromptLine: mode === "line" ? update => { prompt = syncPromptLine(prompt, update); } : undefined,
      onSyncPromptBlock: (next, prev) => { prompt = replacePromptBlock(prompt, prev, next); },
    };
    const store = new VideoMarkupStore();
    const context = { videoKey: "edited", mediaName: "demo.mp4", time: 2, baseFrame: FAKE_FRAME, adapter };
    const mark = store.addFrame(context);
    store.setNote({ ...context, markId: mark.id, note: "Warmer" });
    prompt = prompt.replace("Warmer", "Cooler · keep contrast");
    const stroke = { id: "title", points: [{ x: .1, y: .2 }, { x: .3, y: .4 }] };
    store.addStroke({ ...context, stroke });
    store.setNote({ ...context, markId: mark.id, strokeId: stroke.id, note: "Move" });
    expect(prompt).toBe("Intro\n\n[demo.mp4 @ 00:02.00s] (Whole frame) Cooler · keep contrast · (box 10%,20%→30%,40%) Move");
    prompt = prompt.replace("Move", "Shrink");
    store.setNote({ ...context, markId: mark.id, note: "Fade" });
    expect(prompt).toBe("Intro\n\n[demo.mp4 @ 00:02.00s] (Whole frame) Fade · (box 10%,20%→30%,40%) Shrink");
    store.undoLastStroke(context);
    expect(prompt).toBe("Intro\n\n[demo.mp4 @ 00:02.00s] Fade");
    store.undoLastStroke(context);
    expect(prompt).toBe("Intro");
  });

  it("preserves manual edits to other mark lines without duplicating blocks", () => {
    const store = new VideoMarkupStore();
    let prompt = "Please polish these moments:";
    const adapter: DraftSyncAdapter = {
      onUpsertImage: vi.fn(),
      onRemoveImage: vi.fn(),
      onSyncPromptLine: (update) => {
        prompt = syncPromptLine(prompt, update);
      },
    };

    const m1 = store.addStroke({
      videoKey: "vid-anchor",
      mediaName: "clip.mp4",
      time: 1.0,
      stroke: { id: "s1", kind: "box", points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(prompt).toBe(
      "Please polish these moments:\n\n[clip.mp4 @ 00:01.00s] (box 10%,20%→40%,50%) (selected area)",
    );

    // User manually edits m1's line directly inside the composer textarea
    prompt = prompt.replace("(selected area)", "My hand-written composer note!");

    // Adding a second mark inserts chronologically and preserves m1's manual edit intact
    const m2 = store.addStroke({
      videoKey: "vid-anchor",
      mediaName: "clip.mp4",
      time: 3.5,
      stroke: { id: "s2", kind: "box", points: [{ x: 0.5, y: 0.5 }, { x: 0.8, y: 0.9 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(prompt).toBe(
      [
        "Please polish these moments:",
        "",
        "[clip.mp4 @ 00:01.00s] (box 10%,20%→40%,50%) My hand-written composer note!",
        "[clip.mp4 @ 00:03.50s] (box 50%,50%→80%,90%) (selected area)",
      ].join("\n"),
    );

    // Adding a second box on m2 updates ONLY m2's line with both regions; m1 stays untouched
    store.addStroke({
      videoKey: "vid-anchor",
      mediaName: "clip.mp4",
      time: 3.5,
      stroke: { id: "s3", kind: "box", points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(prompt).toBe(
      [
        "Please polish these moments:",
        "",
        "[clip.mp4 @ 00:01.00s] (box 10%,20%→40%,50%) My hand-written composer note!",
        "[clip.mp4 @ 00:03.50s] (box 50%,50%→80%,90%) (box 10%,10%→20%,20%) (selected area)",
      ].join("\n"),
    );

    // Editing m1's note matches via [clip.mp4 @ 00:01.00s] fallback prefix without duplicating
    store.setNote({
      videoKey: "vid-anchor",
      markId: m1.id,
      note: "Updated from rail",
      adapter,
    });
    expect(prompt).toBe(
      [
        "Please polish these moments:",
        "",
        "[clip.mp4 @ 00:01.00s] (box 10%,20%→40%,50%) Updated from rail",
        "[clip.mp4 @ 00:03.50s] (box 50%,50%→80%,90%) (box 10%,10%→20%,20%) (selected area)",
      ].join("\n"),
    );

    // Removing m2 leaves m1 and user intro intact
    store.removeMark({ videoKey: "vid-anchor", markId: m2.id, adapter });
    expect(prompt).toBe(
      [
        "Please polish these moments:",
        "",
        "[clip.mp4 @ 00:01.00s] (box 10%,20%→40%,50%) Updated from rail",
      ].join("\n"),
    );
  });
});

describe("bidirectional draft sync & clearVideo", () => {
  it("reconciles only after async PNG render syncs and removes mark + prompt line when deleted externally", async () => {
    let resolveRender!: (file: File | null) => void;
    const renderFrame = vi.fn(
      () =>
        new Promise<File | null>((resolve) => {
          resolveRender = resolve;
        }),
    );
    const store = new VideoMarkupStore({ renderFrame });
    let prompt = "Check this clip:";
    const presentImages = new Set<string>();

    const adapter: DraftSyncAdapter = {
      onUpsertImage: (imageId) => {
        presentImages.add(imageId);
      },
      onRemoveImage: (imageId) => {
        presentImages.delete(imageId);
      },
      onSyncPromptLine: (update) => {
        prompt = syncPromptLine(prompt, update);
      },
    };

    const mark = store.addStroke({
      videoKey: "vid-bi",
      mediaName: "clip.mp4",
      time: 2.15,
      stroke: { id: "s1", kind: "box", points: [{ x: 0.1, y: 0.2 }, { x: 0.5, y: 0.6 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });

    // Before async PNG render finishes, mark is NOT in syncedImageIds -> reconcile must NOT drop it
    expect(store.isImageSynced(mark.imageId)).toBe(false);
    const earlyRemoved = store.reconcileExternalImages("vid-bi", new Set(), adapter);
    expect(earlyRemoved).toHaveLength(0);
    expect(store.getMarks("vid-bi")).toHaveLength(1);

    // Complete async render -> mark becomes synced
    resolveRender(makeFakeFile());
    await Promise.resolve();
    await Promise.resolve();
    expect(store.isImageSynced(mark.imageId)).toBe(true);
    expect(presentImages.has(mark.imageId)).toBe(true);

    // Simulate user clicking × on the draft thumbnail externally
    presentImages.delete(mark.imageId);
    const removed = store.reconcileExternalImages("vid-bi", presentImages, adapter);
    expect(removed).toHaveLength(1);
    expect(removed[0]!.id).toBe(mark.id);
    expect(store.getMarks("vid-bi")).toHaveLength(0);
    expect(store.isImageSynced(mark.imageId)).toBe(false);
    expect(prompt).toBe("Check this clip:");
  });

  it("resets marks cleanly on clearVideo (simulate send)", () => {
    const store = new VideoMarkupStore();
    store.addStroke({
      videoKey: "vid-clear",
      mediaName: "clip.mp4",
      time: 1.5,
      stroke: { id: "s1", kind: "box", points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 }] },
      baseFrame: FAKE_FRAME,
    });
    store.addStroke({
      videoKey: "vid-clear",
      mediaName: "clip.mp4",
      time: 4.0,
      stroke: { id: "s2", kind: "freehand", points: [{ x: 0.2, y: 0.2 }, { x: 0.3, y: 0.35 }, { x: 0.5, y: 0.4 }] },
      baseFrame: FAKE_FRAME,
    });
    expect(store.getMarks("vid-clear")).toHaveLength(2);
    store.clearVideo("vid-clear");
    expect(store.getMarks("vid-clear")).toHaveLength(0);
  });
});

describe("VideoMarkupStore legacy block adapter & freehand/box strokes", () => {
  it("supports mixed box & freehand strokes on the same frame and legacy onSyncPromptBlock", () => {
    const store = new VideoMarkupStore();
    let prompt = "Please fix these issues:";
    const removedImages: string[] = [];
    const adapter: DraftSyncAdapter = {
      onUpsertImage: vi.fn(),
      onRemoveImage: (id) => removedImages.push(id),
      onSyncPromptBlock: (nextBlock, prevBlock) => {
        prompt = replacePromptBlock(prompt, prevBlock, nextBlock);
      },
    };

    const m1 = store.addStroke({
      videoKey: "vid-1",
      mediaName: "clip.mp4",
      time: 2.15,
      stroke: { id: "s1", kind: "box", points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(store.getMarks("vid-1")).toHaveLength(1);
    expect(prompt).toBe(
      "Please fix these issues:\n\n[clip.mp4 @ 00:02.15s] (box 10%,10%→40%,40%) (selected area)",
    );

    // Second stroke (freehand) at the same timestamp merges into the same mark
    const m2 = store.addStroke({
      videoKey: "vid-1",
      mediaName: "clip.mp4",
      time: 2.15,
      stroke: {
        id: "s2",
        kind: "freehand",
        points: [
          { x: 0.5, y: 0.5 },
          { x: 0.65, y: 0.7 },
          { x: 0.8, y: 0.8 },
        ],
      },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(m2.id).toBe(m1.id);
    expect(store.getMarks("vid-1")[0]!.strokes.map((s) => s.kind)).toEqual(["box", "freehand"]);

    // Note edit updates in place with both region coordinates
    store.setNote({
      videoKey: "vid-1",
      markId: m1.id,
      note: "Make title bigger",
      adapter,
    });
    expect(prompt).toBe(
      "Please fix these issues:\n\n[clip.mp4 @ 00:02.15s] (box 10%,10%→40%,40%) (box 50%,50%→80%,80%) Make title bigger",
    );

    // Undo #1 removes freehand stroke, reverts coords to single box
    const u1 = store.undoLastStroke({ videoKey: "vid-1", preferredMarkId: m1.id, adapter });
    expect(u1).toEqual({ undoneTimecode: "00:02.15s", removedMark: false });
    expect(store.getMarks("vid-1")[0]!.strokes).toHaveLength(1);
    expect(prompt).toBe(
      "Please fix these issues:\n\n[clip.mp4 @ 00:02.15s] (box 10%,10%→40%,40%) Make title bigger",
    );

    // Undo #2 removes box stroke and cleans up mark, image, and prompt block
    const u2 = store.undoLastStroke({ videoKey: "vid-1", preferredMarkId: m1.id, adapter });
    expect(u2).toEqual({ undoneTimecode: "00:02.15s", removedMark: true });
    expect(store.getMarks("vid-1")).toHaveLength(0);
    expect(removedImages).toEqual([m1.imageId]);
    expect(prompt).toBe("Please fix these issues:");
  });

  it("sorts multiple timestamps chronologically and finds nearest mark within tolerance", () => {
    const store = new VideoMarkupStore();
    store.addStroke({
      videoKey: "vid-2",
      mediaName: "demo.mp4",
      time: 9.5,
      stroke: { id: "s1", points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] },
      baseFrame: FAKE_FRAME,
    });
    store.addStroke({
      videoKey: "vid-2",
      mediaName: "demo.mp4",
      time: 1.2,
      stroke: { id: "s2", points: [{ x: 0.3, y: 0.3 }, { x: 0.4, y: 0.4 }] },
      baseFrame: FAKE_FRAME,
    });
    const marks = store.getMarks("vid-2");
    expect(marks.map((m) => m.time)).toEqual([1.2, 9.5]);
    expect(findMarkNearTime(marks, 1.3, 0.11)?.time).toBe(1.2);
    expect(findMarkNearTime(marks, 5.0)).toBeNull();
    expect(formatMarksPromptBlock("demo.mp4", marks)).toBe(
      [
        "[demo.mp4 @ 00:01.20s] (box 30%,30%→40%,40%) (selected area)",
        "[demo.mp4 @ 00:09.50s] (box 10%,10%→20%,20%) (selected area)",
      ].join("\n"),
    );
  });
});

describe("review gestures and attachment status", () => {
  const input = {
    videoKey: "video", mediaName: "clip.mp4", time: 2,
    stroke: { id: "one", kind: "box", points: [{ x: 0.1, y: 0.2 }, { x: 0.4, y: 0.5 }] },
    baseFrame: FAKE_FRAME,
  } as const;

  it("keeps a frame-only comment distinct from a clip and removes the image and line on undo", async () => {
    const store = new VideoMarkupStore({ renderFrame: async () => makeFakeFile() });
    let prompt = "Keep me";
    const adapter: DraftSyncAdapter = {
      onUpsertImage: vi.fn(),
      onRemoveImage: vi.fn(),
      onSyncPromptLine: update => { prompt = syncPromptLine(prompt, update); },
    };
    const context = { ...input, adapter, locale: "zh" } as const;
    const frame = store.addFrame(context);
    expect(frame.strokes).toEqual([]);
    expect(prompt).toBe("Keep me\n\n[clip.mp4 @ 00:02.00s] 整帧");
    store.setNote({ ...context, markId: frame.id, note: "标题向上移动" });
    expect(prompt).toContain("标题向上移动");
    expect(store.addFrame(context).id).toBe(frame.id);
    await vi.waitFor(() => expect(store.isImageSynced(frame.imageId)).toBe(true));
    expect(adapter.onUpsertImage).toHaveBeenCalledTimes(1);
    store.undoLastStroke(context);
    expect(adapter.onRemoveImage).toHaveBeenCalledWith(frame.imageId);
    expect(prompt).toBe("Keep me");
    store.redo(context);
    expect(prompt).toContain("标题向上移动");
    expect(store.getMarks(input.videoKey)).toHaveLength(1);
  });

  it("restores an unnumbered frame note between two boxes and undoes each in order", () => {
    const store = new VideoMarkupStore();
    const first = store.addStroke(input);
    const context = { ...input, markId: first.id };
    store.setNote({ ...context, strokeId: "one", note: "Move up" });
    const frame = store.addFrame(input);
    expect(frame.imageId).toBe(first.imageId);
    store.setNote({ ...context, note: "Warm this scene" });
    store.addStroke({ ...input, stroke: { id: "two", points: [{ x: .6, y: .2 }, { x: .9, y: .5 }] } });
    store.setNote({ ...context, strokeId: "two", note: "Shrink" });
    const restored = new VideoMarkupStore();
    restored.restore({ ...context, marks: structuredClone(store.getMarks(input.videoKey)) });
    const current = () => restored.getMarks(input.videoKey)[0];
    const expected = "[clip.mp4 @ 00:02.00s] (Whole frame) Warm this scene · (box 10%,20%→40%,50%) Move up · (box 60%,20%→90%,50%) Shrink";
    expect(current()?.lastPromptLine).toBe(expected);
    restored.undoLastStroke(context);
    expect(current()?.note).toBe("Warm this scene");
    expect(current()?.strokes).toHaveLength(1);
    restored.undoLastStroke(context);
    expect(current()?.lastPromptLine).toBe("[clip.mp4 @ 00:02.00s] (box 10%,20%→40%,50%) Move up");
    restored.undoLastStroke(context);
    expect(current()).toBeUndefined();
    for (let i = 0; i < 3; i++) restored.redo(context);
    expect(current()?.lastPromptLine).toBe(expected);
  });

  it("keeps adjacent 60 fps frames distinct and restores removed per-box notes on redo", () => {
    const store = new VideoMarkupStore();
    const first = store.addStroke(input);
    store.addStroke({ ...input, stroke: { ...input.stroke, id: "two" } });
    store.setNote({ ...input, markId: first.id, strokeId: "two", note: "Caption" });
    store.addStroke({ ...input, time: input.time + 1 / 60 });
    expect(store.getMarks(input.videoKey)).toHaveLength(2);
    store.undoLastStroke({ ...input, preferredMarkId: first.id });
    expect(store.getMarks(input.videoKey)[0]!.strokes).toHaveLength(1);
    store.redo(input);
    expect(store.getMarks(input.videoKey)[0]!.strokes[1]?.note).toBe("Caption");
    store.clearVideo(input.videoKey);
    expect(store.redo(input)).toBeNull();
  });

  it("waits for attachment acceptance and supports retry after rejection", async () => {
    const store = new VideoMarkupStore({ renderFrame: async () => makeFakeFile() });
    const adapter = {
      onUpsertImage: vi.fn().mockRejectedValueOnce(new Error("full")).mockResolvedValueOnce(true),
      onRemoveImage: vi.fn(),
    };
    const mark = store.addStroke({ ...input, adapter });
    const state = () => store.getMarks(input.videoKey)[0]?.syncState;
    expect(state()).toBe("pending");
    await vi.waitFor(() => expect(state()).toBe("failed"));
    expect(store.isImageSynced(mark.imageId)).toBe(false);
    store.retrySync({ ...input, adapter });
    await vi.waitFor(() => expect(state()).toBe("synced"));
    expect(store.isImageSynced(mark.imageId)).toBe(true);
  });

  it("removes a late async attachment after undo, without reviving the mark", async () => {
    const store = new VideoMarkupStore({ renderFrame: async () => makeFakeFile() });
    let release!: () => void;
    const ids = new Set<string>();
    const adapter = {
      onUpsertImage: async (id: string) => {
        await new Promise<void>(resolve => { release = resolve; });
        ids.add(id);
      },
      onRemoveImage: (id: string) => { ids.delete(id); },
    };
    store.addStroke({ ...input, adapter });
    await Promise.resolve();
    store.undoLastStroke({ ...input, adapter });
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(ids.size).toBe(0);
    expect(store.getMarks(input.videoKey)).toHaveLength(0);
  });

  it("stores three images for a range and removes the whole group on external deletion", async () => {
    const store = new VideoMarkupStore({ renderFrame: async () => makeFakeFile() });
    const ids = new Set<string>();
    const adapter = {
      onUpsertImage: (id: string) => { ids.add(id); },
      onRemoveImage: (id: string) => { ids.delete(id); },
    };
    const range = store.addRange({ ...input, adapter, start: 1, end: 3, frames: [FAKE_FRAME, FAKE_FRAME, FAKE_FRAME] });
    store.setNote({ ...input, adapter, markId: range.id, note: "Cut the pause" });
    expect(store.getMarks(input.videoKey)[0]?.lastPromptLine).toBe(
      "[clip.mp4 @ 00:01.00s–00:03.00s] (Start, middle, end) Cut the pause",
    );
    await vi.waitFor(() => expect(ids.size).toBe(3));
    ids.delete(range.imageId + "-middle");
    store.reconcileExternalImages(input.videoKey, ids, adapter);
    expect(ids.size).toBe(0);
    expect(store.getMarks(input.videoKey)).toHaveLength(0);
  });
});

it("keeps an early mark selectable when playback reveals a rounded frame interval", async () => {
  const { watchVideoTiming, getVideoFrameTime, stepVideoFrame, seekVideoFrame } =
    await import("../src/core/timing.js");
  let next!: VideoFrameRequestCallback;
  const video = Object.assign(new EventTarget(), {
    src: "", currentSrc: "", currentTime: 10.02, duration: 60,
    readyState: 2, paused: false, seeking: false,
    requestVideoFrameCallback: (callback: VideoFrameRequestCallback) => { next = callback; return 1; },
    cancelVideoFrameCallback: () => {},
  }) as unknown as HTMLVideoElement;
  const stop = watchVideoTiming(video);
  try {
    const mark = getVideoFrameTime(video);
    seekVideoFrame(video, mark, "mark");
    expect(video.currentTime).toBeGreaterThan(mark);
    expect(video.currentTime - mark).toBeLessThan(0.0005);
    for (let i = 0; i < 16; i++) {
      next(0, { mediaTime: Math.round(i * 1000 / 30) / 1000, presentedFrames: i + 1 } as VideoFrameCallbackMetadata);
    }
    seekVideoFrame(video, mark);
    expect(getVideoFrameTime(video)).toBeCloseTo(mark, 3);
    expect(await stepVideoFrame(video, 1)).toBeCloseTo(mark + .033, 3);
    for (const direction of [1, -1] as const) {
      for (let i = 0; i < 30; i++) seekVideoFrame(video, await stepVideoFrame(video, direction));
    }
    expect(video.currentTime).toBeCloseTo(mark, 8);
  } finally {
    stop();
  }
});
