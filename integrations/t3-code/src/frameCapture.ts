export function isVideoMarkupEnabled(): boolean {
  try {
    return localStorage.getItem("t3-video-markup-enabled") !== "false";
  } catch {
    return true;
  }
}

export interface CapturedMediaFrame {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly timecode: string | null;
}

export interface PendingVideoOpenIntent {
  readonly initialMarkId?: string;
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
  const ticks = Math.round(seconds * 100);
  const mins = Math.floor(ticks / 6000);
  const secs = (ticks % 6000) / 100;
  return `${String(mins).padStart(2, "0")}:${secs.toFixed(2).padStart(5, "0")}s`;
}

export function captureMediaFrame(container: HTMLElement | null): CapturedMediaFrame | null {
  if (!container) return null;
  const video = container.querySelector<HTMLVideoElement>("video");
  return video ? readFrame(video) : null;
}

function readFrame(video: HTMLVideoElement): CapturedMediaFrame | null {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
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

function waitForFrame(video: HTMLVideoElement, event: "loadeddata" | "seeked"): Promise<void> {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(event, done);
      video.removeEventListener("error", fail);
    };
    const done = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(new Error("Frame unavailable"));
    };
    const timer = setTimeout(fail, 8000);
    video.addEventListener(event, done);
    video.addEventListener("error", fail);
  });
}

async function blobToVideoFrame(blob: Blob, time: number): Promise<CapturedMediaFrame | null> {
  const objectUrl = URL.createObjectURL(blob);
  const probe = document.createElement("video");
  probe.muted = true;
  probe.playsInline = true;
  probe.preload = "auto";
  try {
    probe.src = objectUrl;
    await waitForFrame(probe, "loadeddata");
    if (Number.isFinite(time) && time > 0) {
      probe.currentTime = Number.isFinite(probe.duration)
        ? Math.min(time, Math.max(0, probe.duration - 0.0001))
        : time;
      if (probe.seeking) await waitForFrame(probe, "seeked");
    }
    return readFrame(probe);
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
  if (!container) return null;
  const video = container.querySelector<HTMLVideoElement>("video");
  if (!video) return null;
  const targetTime = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  const src = video.currentSrc || video.src;
  try {
    const blob = options?.readFile
      ? await options.readFile()
      : src
        ? await fetch(src, { mode: "cors", signal: AbortSignal.timeout(15000) }).then((res) => {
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
