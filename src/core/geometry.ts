import type { ContentRect, MarkupPoint } from "./types.js";

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00.00s";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}s`;
}

/**
 * Computes the painted picture rect inside an `object-contain` `<video>` box so
 * strokes stay pixel-accurate on both 9:16 portrait and 16:9 landscape videos.
 */
export function computeObjectContainRect(
  boxWidth: number,
  boxHeight: number,
  videoWidth: number,
  videoHeight: number,
): ContentRect {
  if (boxWidth <= 0 || boxHeight <= 0) {
    return { left: 0, top: 0, width: 0, height: 0 };
  }
  if (videoWidth <= 0 || videoHeight <= 0) {
    return { left: 0, top: 0, width: boxWidth, height: boxHeight };
  }
  const videoRatio = videoWidth / videoHeight;
  const boxRatio = boxWidth / boxHeight;
  if (videoRatio > boxRatio) {
    const drawW = boxWidth;
    const drawH = boxWidth / videoRatio;
    return { left: 0, top: (boxHeight - drawH) / 2, width: drawW, height: drawH };
  }
  const drawH = boxHeight;
  const drawW = boxHeight * videoRatio;
  return { left: (boxWidth - drawW) / 2, top: 0, width: drawW, height: drawH };
}

export function normalizeClientPoint(
  clientX: number,
  clientY: number,
  boxLeft: number,
  boxTop: number,
  contentRect: ContentRect,
): MarkupPoint {
  const cw = contentRect.width || 1;
  const ch = contentRect.height || 1;
  return {
    x: Math.max(0, Math.min(1, (clientX - (boxLeft + contentRect.left)) / cw)),
    y: Math.max(0, Math.min(1, (clientY - (boxTop + contentRect.top)) / ch)),
  };
}
