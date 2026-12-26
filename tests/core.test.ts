import { describe, expect, it, vi } from "vitest";
import {
  computeObjectContainRect,
  formatTimecode,
  normalizeClientPoint,
} from "../src/core/geometry.js";
import {
  findMarkNearTime,
  formatMarksPromptBlock,
  replacePromptBlock,
  VideoMarkupStore,
} from "../src/core/store.js";
import type { CapturedVideoFrame, DraftSyncAdapter } from "../src/core/types.js";

const FAKE_FRAME: CapturedVideoFrame = {
  dataUrl: "data:image/png;base64,iVBORw0KGgo=",
  width: 1080,
  height: 1920,
  timecode: "00:02.15s",
};

describe("geometry", () => {
  it("formats timecodes cleanly including edge values", () => {
    expect(formatTimecode(0)).toBe("00:00.00s");
    expect(formatTimecode(2.15)).toBe("00:02.15s");
    expect(formatTimecode(125.4)).toBe("02:05.40s");
    expect(formatTimecode(-5)).toBe("00:00.00s");
    expect(formatTimecode(Number.NaN)).toBe("00:00.00s");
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
});

describe("VideoMarkupStore & prompt sync", () => {
  it("merges strokes within 0.2s window, updates notes in place, and undoes back to empty", () => {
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
      stroke: { id: "s1", points: [{ x: 0.1, y: 0.1 }, { x: 0.4, y: 0.4 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(store.getMarks("vid-1")).toHaveLength(1);
    expect(prompt).toBe("Please fix these issues:\n\n[clip.mp4 @ 00:02.15s] (selected area)");

    // Second stroke at 2.25s merges into the same mark
    const m2 = store.addStroke({
      videoKey: "vid-1",
      mediaName: "clip.mp4",
      time: 2.25,
      stroke: { id: "s2", points: [{ x: 0.5, y: 0.5 }, { x: 0.8, y: 0.8 }] },
      baseFrame: FAKE_FRAME,
      adapter,
    });
    expect(m2.id).toBe(m1.id);
    expect(store.getMarks("vid-1")[0]!.strokes).toHaveLength(2);

    // Note edit updates in place without touching user's own text
    store.setNote({
      videoKey: "vid-1",
      markId: m1.id,
      note: "Make title bigger",
      adapter,
    });
    expect(prompt).toBe("Please fix these issues:\n\n[clip.mp4 @ 00:02.15s] Make title bigger");

    // Undo #1 removes s2, keeps mark
    const u1 = store.undoLastStroke({ videoKey: "vid-1", preferredMarkId: m1.id, adapter });
    expect(u1).toEqual({ undoneTimecode: "00:02.15s", removedMark: false });
    expect(store.getMarks("vid-1")[0]!.strokes).toHaveLength(1);

    // Undo #2 removes s1 and cleans up mark, image, and prompt block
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
    expect(findMarkNearTime(marks, 1.3)?.time).toBe(1.2);
    expect(findMarkNearTime(marks, 5.0)).toBeNull();
    expect(formatMarksPromptBlock("demo.mp4", marks)).toBe(
      "[demo.mp4 @ 00:01.20s] (selected area)\n[demo.mp4 @ 00:09.50s] (selected area)",
    );
  });
});
