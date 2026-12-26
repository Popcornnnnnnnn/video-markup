import type { ContentRect, FreehandStroke, MarkupPoint } from "./types.js";

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00.00s";
  const ticks = Math.round(seconds * 100);
  const mins = Math.floor(ticks / 6000);
  const secs = (ticks % 6000) / 100;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}s`;
}

export function formatCompactTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}

export interface StrokePercentBounds {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export function computeStrokePercentBounds(stroke: FreehandStroke): StrokePercentBounds | null {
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
    x1: clampPercent(minX),
    y1: clampPercent(minY),
    x2: clampPercent(maxX),
    y2: clampPercent(maxY),
  };
}

/**
 * Formats normalized stroke bounding boxes into concise percentage coordinates
 * for AI models, automatically matching numbered PNG badges when >= 2 strokes exist.
 */
export function formatStrokesCoords(
  strokes: ReadonlyArray<FreehandStroke>,
  locale: "zh" | "en" = "en",
): string {
  const boundsList: StrokePercentBounds[] = [];
  for (const stroke of strokes) {
    const b = computeStrokePercentBounds(stroke);
    if (b) boundsList.push(b);
  }
  if (boundsList.length === 0) return "";
  if (boundsList.length === 1) {
    const b = boundsList[0]!;
    const label = locale === "zh" ? "区域" : "box";
    return `(${label} ${b.x1}%,${b.y1}%→${b.x2}%,${b.y2}%)`;
  }
  const parts = boundsList.map((b, idx) => `#${idx + 1} ${b.x1}%,${b.y1}%→${b.x2}%,${b.y2}%`);
  return `(${parts.join("; ")})`;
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

export type StrokeHit = {
  stroke: FreehandStroke;
  corner?: MarkupPoint;
  opposite?: MarkupPoint;
};

export function boxCorners(stroke: FreehandStroke) {
  const a = stroke.points[0]!;
  const b = stroke.points[stroke.points.length - 1]!;
  return [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
}

export function hitTest(
  strokes: readonly FreehandStroke[],
  point: MarkupPoint,
  { width, height }: ContentRect,
): StrokeHit | null {
  if (!width || !height) return null;
  const near = (p: MarkupPoint) => Math.hypot((p.x - point.x) * width, (p.y - point.y) * height) <= 9;
  for (let i = strokes.length - 1; i >= 0; i--) {
    const stroke = strokes[i]!;
    if (stroke.kind === "freehand") {
      if (stroke.points.some(near)) return { stroke };
      continue;
    }
    const corners = boxCorners(stroke);
    const corner = corners.findIndex(near);
    if (corner >= 0) return { stroke, corner: corners[corner]!, opposite: corners[(corner + 2) % 4]! };
    const [a, , b] = corners;
    if (point.x >= Math.min(a!.x, b!.x) && point.x <= Math.max(a!.x, b!.x) &&
        point.y >= Math.min(a!.y, b!.y) && point.y <= Math.max(a!.y, b!.y)) return { stroke };
  }
  return null;
}

export function transformBox(
  hit: StrokeHit, start: MarkupPoint, point: MarkupPoint, rect: ContentRect,
): FreehandStroke {
  const { stroke, opposite } = hit;
  if (opposite) {
    if (Math.abs(opposite.x - point.x) * rect.width < 4 ||
        Math.abs(opposite.y - point.y) * rect.height < 4) return stroke;
    return { ...stroke, points: [opposite, point] };
  }
  const [a, b] = stroke.points;
  const dx = Math.max(-Math.min(a!.x, b!.x), Math.min(1 - Math.max(a!.x, b!.x), point.x - start.x));
  const dy = Math.max(-Math.min(a!.y, b!.y), Math.min(1 - Math.max(a!.y, b!.y), point.y - start.y));
  return { ...stroke, points: stroke.points.map(p => ({ x: p.x + dx, y: p.y + dy })) };
}
