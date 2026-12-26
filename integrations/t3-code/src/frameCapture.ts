export interface CapturedMediaFrame {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly timecode: string;
}

export interface PendingVideoOpenIntent {
  readonly initialTime?: number | null;
}

const pendingVideoOpenIntents = new WeakMap<object, PendingVideoOpenIntent>();

export function setPendingVideoOpenIntent(item: object, intent: PendingVideoOpenIntent): void {
  pendingVideoOpenIntents.set(item, intent);
}

export function getPendingVideoOpenIntent(
  item: object | undefined,
): PendingVideoOpenIntent | null {
  return item ? (pendingVideoOpenIntents.get(item) ?? null) : null;
}

export function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "00:00.00s";
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}s`;
}

export function captureMediaFrame(container: HTMLElement | null): CapturedMediaFrame | null {
  if (!container) return null;
  const video = container.querySelector<HTMLVideoElement>("video");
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

async function blobToVideoFrame(blob: Blob, targetTime: number): Promise<CapturedMediaFrame | null> {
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

export async function captureMediaFrameAsync(
  container: HTMLElement | null,
  options?: { readonly readFile?: (() => Promise<File>) | undefined },
): Promise<CapturedMediaFrame | null> {
  const sync = captureMediaFrame(container);
  if (sync) return sync;
  if (!container) return null;
  const video = container.querySelector<HTMLVideoElement>("video");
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
