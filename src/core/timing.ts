// Read the movie index only. In particular, never buffer a remote video to learn its frame rate.
const MAX_INDEX_BYTES = 4 * 1024 * 1024;
const MAX_FRAMES = 500_000;
const SEEK_EPSILON = 0.0001;

function fourCC(bytes: DataView, pos: number) {
  return String.fromCharCode(...new Uint8Array(bytes.buffer, bytes.byteOffset + pos, 4));
}

function boxHeader(bytes: DataView, pos: number) {
  const type = fourCC(bytes, pos + 4);
  const shortSize = bytes.getUint32(pos);
  const size = shortSize === 1 ? Number(bytes.getBigUint64(pos + 8)) : shortSize;
  const header = shortSize === 1 ? 16 : 8;
  if (!Number.isSafeInteger(size) || size < header) throw new Error("Invalid movie box");
  return { type, size, header };
}

function* children(parent: DataView, type: string): Generator<DataView, undefined> {
  for (let offset = 0; offset + 8 <= parent.byteLength;) {
    const box = boxHeader(parent, offset);
    if (offset + box.size > parent.byteLength) return;
    if (box.type === type) {
      yield new DataView(
        parent.buffer,
        parent.byteOffset + offset + box.header,
        box.size - box.header,
      );
    }
    offset += box.size;
  }
}

function child(parent: DataView | undefined, type: string): DataView | undefined {
  return parent && children(parent, type).next().value;
}

// Decode timestamps (stts) plus composition offsets (ctts) give presentation order
// for both variable-rate and B-frame video. Never count audio samples as frames.
function presentationTimes(movie: DataView): Float64Array | undefined {
  if (child(movie, "mvex")) return; // Fragmented files have additional timestamps in moof boxes.
  for (const track of children(movie, "trak")) {
    const media = child(track, "mdia");
    const handler = child(media, "hdlr");
    if (!handler || fourCC(handler, 8) !== "vide") continue;
    const header = child(media, "mdhd");
    const scale = header?.getUint32(header.getUint8(0) === 1 ? 20 : 12);
    const table = child(child(media, "minf"), "stbl");
    const durations = child(table, "stts");
    const offsets = child(table, "ctts");
    if (!scale || !durations) continue;
    const entries = durations.getUint32(4);
    let count = 0;
    for (let i = 0; i < entries; i++) count += durations.getUint32(8 + i * 8);
    if (!count || count > MAX_FRAMES) continue;
    const times = new Float64Array(count);
    let sample = 0;
    let ticks = 0;
    for (let i = 0; i < entries; i++) {
      const repeat = durations.getUint32(8 + i * 8);
      const step = durations.getUint32(12 + i * 8);
      for (let j = 0; j < repeat; j++) {
        times[sample++] = ticks;
        ticks += step;
      }
    }
    if (offsets) {
      sample = 0;
      const signed = offsets.getUint8(0) === 1;
      for (let i = 0; i < offsets.getUint32(4); i++) {
        const end = sample + offsets.getUint32(8 + i * 8);
        if (end > count) return;
        const at = 12 + i * 8;
        const delta = signed ? offsets.getInt32(at) : offsets.getUint32(at);
        for (; sample < end; sample++) times[sample] = times[sample]! + delta;
      }
      if (sample !== count) return;
      times.sort();
    }
    const edits = child(child(track, "edts"), "elst");
    let origin = times[0]!;
    if (edits && edits.getUint32(4) > 0) {
      // A simple trim is common on phone recordings. Multiple edits need a full demuxer.
      if (edits.getUint32(4) > 1) return;
      origin = edits.getUint8(0) === 1 ? Number(edits.getBigInt64(16)) : edits.getInt32(12);
      if (origin < 0) return;
    }
    let kept = 0;
    for (const time of times) {
      const seconds = Math.max(0, (time - origin) / scale);
      if (!kept || seconds > times[kept - 1]!) times[kept++] = seconds;
    }
    return times.subarray(0, kept);
  }
}

async function loadTimeline(url: string, signal: AbortSignal) {
  const inline = url.startsWith("data:");
  if (inline && url.length > MAX_INDEX_BYTES) return;
  async function read(start: number, length: number) {
    const response = await fetch(url, {
      headers: { Range: `bytes=${start}-${start + length - 1}` },
      signal,
    });
    if (
      !inline &&
      (response.status !== 206 || Number(response.headers.get("Content-Length")) > length)
    ) {
      await response.body?.cancel();
      throw new Error("Video byte ranges unavailable");
    }
    if (inline) return new DataView(await response.arrayBuffer());
    const bytes = new Uint8Array(length);
    const body = response.body?.getReader();
    if (!body) throw new Error("Video metadata unavailable");
    let pos = 0;
    try {
      while (pos < length) {
        const { value, done } = await body.read();
        if (done) break;
        bytes.set(value, pos);
        pos += value.length;
      }
      return new DataView(bytes.buffer, 0, pos);
    } finally {
      await body.cancel();
    }
  }
  let start = 0;
  let bytes = await read(0, 16_384);
  let pos = 0;
  for (let i = 0; i < 12; i++) {
    if (pos + 16 > bytes.byteLength) {
      if (inline) return;
      start += pos;
      pos = 0;
      bytes = await read(start, 16_384);
    }
    const { type, header, size } = boxHeader(bytes, pos);
    if (type === "moov") {
      if (size > MAX_INDEX_BYTES) return;
      if (pos + size > bytes.byteLength) {
        bytes = await read(start + pos, size);
        pos = 0;
      }
      return presentationTimes(new DataView(bytes.buffer, pos + header, size - header));
    }
    if (i === 0 && type !== "ftyp" && type !== "mdat") return;
    pos += size;
  }
}

interface Timing {
  src: string;
  controller: AbortController;
  ready: Promise<void>;
  times?: Float64Array;
  step?: number;
}
const timings = new WeakMap<HTMLVideoElement, Timing>();

function timeline(video: HTMLVideoElement): Timing {
  const src = video.currentSrc || video.src;
  const previous = timings.get(video);
  if (previous?.src === src) return previous;
  previous?.controller.abort();
  const controller = new AbortController();
  const data: Timing = { src, controller, ready: Promise.resolve() };
  timings.set(video, data);
  if (src) {
    const timer = setTimeout(() => controller.abort(), 4000);
    data.ready = loadTimeline(src, controller.signal)
      .then((times) => {
        if (times?.length) data.times = times;
      })
      .catch(() => {
        // Unsupported formats, streams and non-range servers use the observed frame cadence.
      })
      .finally(() => clearTimeout(timer));
  }
  return data;
}

export function prepareVideoTiming(video: HTMLVideoElement): Promise<void> {
  return timeline(video).ready;
}

export function watchVideoTiming(video: HTMLVideoElement, onReady?: () => void) {
  let callback = 0;
  let disposed = false;
  const start = () => {
    const data = timeline(video);
    void data.ready.then(() => {
      if (!disposed && timings.get(video) === data) onReady?.();
    });
    if (typeof video.requestVideoFrameCallback !== "function") return;
    if (callback) video.cancelVideoFrameCallback(callback);
    const samples: number[] = [];
    let previous: VideoFrameCallbackMetadata | undefined;
    const measure: VideoFrameRequestCallback = (_, frame) => {
      if (disposed || data.times || timings.get(video) !== data) return;
      if (previous && !video.seeking && !video.paused) {
        const delta =
          (frame.mediaTime - previous.mediaTime) /
          (frame.presentedFrames - previous.presentedFrames);
        if (delta >= 1 / 240 && delta <= 0.25) {
          samples.push(delta);
          data.step = [...samples].sort((a, b) => a - b)[samples.length >> 1]!;
        }
      }
      previous = frame;
      if (samples.length < 15) callback = video.requestVideoFrameCallback(measure);
    };
    callback = video.requestVideoFrameCallback(measure);
  };
  video.addEventListener("loadedmetadata", start);
  if (video.readyState >= 1) start();
  return () => {
    disposed = true;
    video.removeEventListener("loadedmetadata", start);
    if (callback) video.cancelVideoFrameCallback(callback);
    timings.get(video)?.controller.abort();
    timings.delete(video);
  };
}

function frameAt(times: Float64Array, time: number) {
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (times[mid]! <= time + SEEK_EPSILON) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

export function sameVideoFrame(a: number, b: number) {
  return Math.abs(a - b) < 0.001;
}

export function getVideoFrameTime(video: HTMLVideoElement, time = video.currentTime) {
  const data = timings.get(video);
  if (Number.isFinite(video.duration))
    time = Math.max(0, Math.min(time, video.duration - 2 * SEEK_EPSILON));
  if (data?.times) return data.times[frameAt(data.times, time)]!;
  // An observed interval estimates a step, never an absolute frame boundary.
  // Rounding the playhead to a changing estimate makes saved timestamps unreachable.
  return time;
}

// At exact fractional PTS boundaries Chromium may truncate to the preceding
// presentation frame. Seek just inside the desired sample but report its real PTS.
export function seekVideoFrame(
  video: HTMLVideoElement,
  time: number,
  source: HTMLVideoElement | "mark" = video,
) {
  const max = Number.isFinite(video.duration) ? video.duration - SEEK_EPSILON : Infinity;
  // An absolute jump can land just inside the saved frame before the index loads.
  // Relative steps on unindexed video must never accumulate this offset.
  const offset = source === "mark" || timings.get(source)?.times ? SEEK_EPSILON : 0;
  video.currentTime = Math.max(0, Math.min(time + offset, max));
}

export async function stepVideoFrame(
  video: HTMLVideoElement,
  direction: -1 | 1,
  from = video.currentTime,
) {
  const data = timeline(video);
  await data.ready;
  if (data.times) {
    const times = data.times;
    const last = Number.isFinite(video.duration)
      ? frameAt(times, video.duration - 2 * SEEK_EPSILON)
      : times.length - 1;
    const target = Math.min(last, Math.max(0, frameAt(times, from) + direction));
    return times[target]!;
  }
  const step = data.step ?? 1 / 30;
  const time = getVideoFrameTime(video, from) + step * direction;
  return Math.max(0, getVideoFrameTime(video, time));
}

export interface TimedVideoFrame {
  readonly dataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly time: number;
  readonly timecode: string;
}

function waitForVideo(
  probe: HTMLVideoElement,
  event: "loadedmetadata" | "seeked",
  signal: AbortSignal,
) {
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = () => {
      clearTimeout(timer);
      probe.removeEventListener(event, done);
      probe.removeEventListener("error", fail);
      signal.removeEventListener("abort", fail);
    };
    const done = () => {
      cleanup();
      resolve();
    };
    const fail = () => {
      cleanup();
      reject(signal.reason ?? new Error("Video frame unavailable"));
    };
    const timer = setTimeout(fail, 10000);
    probe.addEventListener(event, done);
    probe.addEventListener("error", fail);
    signal.addEventListener("abort", fail);
  });
}

export async function captureVideoRange(
  video: HTMLVideoElement,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<readonly [TimedVideoFrame, TimedVideoFrame, TimedVideoFrame]> {
  signal.throwIfAborted();
  const src = video.currentSrc || video.src;
  if (!src || !Number.isFinite(start + end)) throw new Error("Invalid video range");
  const probe = document.createElement("video");
  probe.preload = "metadata";
  probe.muted = true;
  probe.playsInline = true;
  probe.crossOrigin = video.crossOrigin ?? "anonymous";
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  try {
    probe.src = src;
    await Promise.all([waitForVideo(probe, "loadedmetadata", signal), prepareVideoTiming(video)]);
    const scale = Math.min(1, 1920 / Math.max(probe.videoWidth, probe.videoHeight));
    canvas.width = Math.round(probe.videoWidth * scale);
    canvas.height = Math.round(probe.videoHeight * scale);
    const frame = async (target: number): Promise<TimedVideoFrame> => {
      signal.throwIfAborted();
      const time = getVideoFrameTime(video, target);
      seekVideoFrame(probe, time, video);
      await waitForVideo(probe, "seeked", signal);
      signal.throwIfAborted();
      if ((video.currentSrc || video.src) !== src) throw new Error("Video source changed");
      ctx.drawImage(probe, 0, 0, canvas.width, canvas.height);
      const ticks = Math.round(time * 100);
      const timecode = `${String(Math.floor(ticks / 6000)).padStart(2, "0")}:${((ticks % 6000) / 100).toFixed(2).padStart(5, "0")}s`;
      return {
        dataUrl: canvas.toDataURL("image/png"),
        width: canvas.width,
        height: canvas.height,
        time,
        timecode,
      };
    };
    return [
      await frame(Math.min(start, end)),
      await frame((start + end) / 2),
      await frame(Math.max(start, end)),
    ];
  } finally {
    probe.removeAttribute("src");
    probe.load();
  }
}
