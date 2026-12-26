import type { FreehandStroke, VideoMarkupMark } from "./types.js";

interface BadgeAnchor {
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

/**
 * Draws coral-red selection boxes (default) or freehand strokes with a dual-contrast white halo and dark drop
 * shadow so marks stay legible over both dark and bright video scenes.
 * When >= 2 strokes exist on the same frame, automatically renders compact numbered badges (1, 2, 3...)
 * matching the structured coordinate summary.
 */
export function drawMarkupStrokes(
  ctx: CanvasRenderingContext2D,
  strokes: ReadonlyArray<FreehandStroke>,
  width: number,
  height: number,
): void {
  const scale = Math.max(0.9, Math.min(2.4, Math.min(width, height) / 480));
  const coreWidth = Math.max(3, 3.6 * scale);
  const haloWidth = coreWidth + Math.max(2.4, 3 * scale);
  const badgeAnchors: BadgeAnchor[] = [];

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  for (const stroke of strokes) {
    if (stroke.points.length < 2) continue;
    const pts = stroke.points.map((p) => ({ x: p.x * width, y: p.y * height }));
    if (stroke.kind !== "freehand") {
      const start = pts[0]!;
      const end = pts[pts.length - 1]!;
      const x = Math.min(start.x, end.x);
      const y = Math.min(start.y, end.y);
      const bw = Math.abs(end.x - start.x);
      const bh = Math.abs(end.y - start.y);
      if (bw < 2 && bh < 2) continue;
      badgeAnchors.push({ label: String(badgeAnchors.length + 1), x, y });
      const radius = Math.min(8 * scale, bw / 4, bh / 4);
      const traceBox = () => {
        ctx.beginPath();
        ctx.roundRect(x, y, bw, bh, radius);
      };

      ctx.shadowBlur = 0;
      ctx.fillStyle = "rgba(255, 59, 48, 0.12)";
      traceBox();
      ctx.fill();

      ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
      ctx.shadowBlur = 5 * scale;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = haloWidth;
      traceBox();
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ff3b30";
      ctx.lineWidth = coreWidth;
      traceBox();
      ctx.stroke();
      continue;
    }

    badgeAnchors.push({
      label: String(badgeAnchors.length + 1),
      x: pts[0]!.x,
      y: pts[0]!.y,
    });

    const trace = () => {
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length - 1; i++) {
        const midX = (pts[i]!.x + pts[i + 1]!.x) / 2;
        const midY = (pts[i]!.y + pts[i + 1]!.y) / 2;
        ctx.quadraticCurveTo(pts[i]!.x, pts[i]!.y, midX, midY);
      }
      const last = pts[pts.length - 1]!;
      ctx.lineTo(last.x, last.y);
    };

    ctx.shadowColor = "rgba(0, 0, 0, 0.72)";
    ctx.shadowBlur = 5 * scale;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
    ctx.lineWidth = haloWidth;
    trace();
    ctx.stroke();

    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#ff3b30";
    ctx.lineWidth = coreWidth;
    trace();
    ctx.stroke();
  }

  // Draw numbered badges in a second pass so later strokes never occlude earlier numbers.
  if (badgeAnchors.length >= 2) {
    const r = Math.max(9.5, 10.5 * scale);
    const pad = r + 2.5 * scale;
    const fontSize = Math.round(11.5 * scale);
    ctx.font = `700 ${fontSize}px -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    for (const anchor of badgeAnchors) {
      const cx = Math.max(pad, Math.min(width - pad, anchor.x));
      const cy = Math.max(pad, Math.min(height - pad, anchor.y));

      ctx.shadowColor = "rgba(0, 0, 0, 0.55)";
      ctx.shadowBlur = 4 * scale;
      ctx.fillStyle = "#ff3b30";
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();

      ctx.shadowBlur = 0;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = Math.max(1.8, 2 * scale);
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.fillText(anchor.label, cx, cy + 0.5 * scale);
    }
  }

  ctx.restore();
}

export async function renderMarkedFramePng(
  mediaName: string,
  mark: Pick<VideoMarkupMark, "timecode" | "strokes" | "baseFrame">,
): Promise<File | null> {
  if (typeof Image === "undefined" || typeof document === "undefined") return null;
  const img = await new Promise<HTMLImageElement | null>((resolve) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => resolve(null);
    el.src = mark.baseFrame.dataUrl;
  });
  if (!img) return null;

  const canvas = document.createElement("canvas");
  canvas.width = mark.baseFrame.width;
  canvas.height = mark.baseFrame.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const scale = Math.max(0.55, Math.min(2.0, Math.min(canvas.width, canvas.height) / 520));
  const badgeText = `${mediaName} · ${mark.timecode}`;
  ctx.save();
  ctx.font = `600 ${Math.round(13 * scale)}px ui-monospace, SFMono-Regular, monospace`;
  const metrics = ctx.measureText(badgeText);
  const padX = 10 * scale;
  const padY = 6 * scale;
  const bw = metrics.width + padX * 2;
  const bh = 22 * scale + padY;
  ctx.fillStyle = "rgba(11, 13, 18, 0.72)";
  ctx.beginPath();
  ctx.roundRect(12 * scale, 12 * scale, bw, bh, 6 * scale);
  ctx.fill();
  ctx.fillStyle = "#f8fafc";
  ctx.textBaseline = "middle";
  ctx.fillText(badgeText, 12 * scale + padX, 12 * scale + bh / 2);
  ctx.restore();

  drawMarkupStrokes(ctx, mark.strokes, canvas.width, canvas.height);

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob((b) => resolve(b), "image/png"),
  );
  if (!blob) return null;
  const cleanBase = mediaName
    .replace(/\.[^.]+$/, "")
    .replace(/[^a-zA-Z0-9._-\u4e00-\u9fa5]/g, "_");
  const stamp = mark.timecode.replace(/[:]/g, "-");
  const fileName = `${cleanBase}_at_${stamp}.png`;
  return new File([blob], fileName, { type: "image/png" });
}
