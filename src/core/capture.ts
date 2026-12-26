import { formatTimecode } from "./geometry.js";
import type { CapturedVideoFrame } from "./types.js";

export function captureVideoFrameSync(video: HTMLVideoElement | null): CapturedVideoFrame | null {
  if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  try {
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
      timecode: formatTimecode(video.currentTime),
    };
  } catch {
    return null;
  }
}

async function blobToVideoFrame(blob: Blob, targetTime: number): Promise<CapturedVideoFrame | null> {
  const objectUrl = URL.createObjectURL(blob);
  const probe = document.createElement("video");
  probe.muted = true;
  probe.playsInline = true;
  probe.preload = "auto";
  probe.src = objectUrl;
  try {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        probe.removeEventListener("loadeddata", onLoaded);
        probe.removeEventListener("error", onErr);
      };
      const onLoaded = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error("Video decode failed"));
      };
      probe.addEventListener("loadeddata", onLoaded);
      probe.addEventListener("error", onErr);
    });
    if (Number.isFinite(targetTime) && targetTime > 0) {
      const clamped =
        Number.isFinite(probe.duration) && probe.duration > 0
          ? Math.min(targetTime, Math.max(0, probe.duration - 0.05))
          : targetTime;
      if (Math.abs(probe.currentTime - clamped) > 0.02) {
        await new Promise<void>((resolve) => {
          const onSeeked = () => {
            probe.removeEventListener("seeked", onSeeked);
            resolve();
          };
          probe.addEventListener("seeked", onSeeked);
          probe.currentTime = clamped;
        });
      }
    }
    if (probe.videoWidth <= 0 || probe.videoHeight <= 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = probe.videoWidth;
    canvas.height = probe.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
    return {
      dataUrl: canvas.toDataURL("image/png"),
      width: canvas.width,
      height: canvas.height,
      timecode: formatTimecode(targetTime),
    };
  } catch {
    return null;
  } finally {
    probe.removeAttribute("src");
    probe.load();
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Captures the current `<video>` frame synchronously when same-origin/CORS-clean,
 * and falls back to a CORS fetch / custom reader into a local `blob:` URL if the
 * canvas would otherwise be tainted (e.g. Electron custom-protocol to localhost).
 */
export async function captureVideoFrame(
  video: HTMLVideoElement | null,
  options?: { readonly readFile?: (() => Promise<File>) | undefined },
): Promise<CapturedVideoFrame | null> {
  const sync = captureVideoFrameSync(video);
  if (sync) return sync;
  if (!video) return null;

  const targetTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const src = video.currentSrc || video.src;
  try {
    const blob = options?.readFile
      ? await options.readFile()
      : src
        ? await fetch(src, { mode: "cors" }).then((res) => {
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return res.blob();
          })
        : null;
    if (!blob) return null;
    return await blobToVideoFrame(blob, targetTime);
  } catch {
    return null;
  }
}
