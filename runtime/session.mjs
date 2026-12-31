import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import { mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";

// Keep one self-contained player per process. Hosts may remove the old
// plugin directory during an update while this process still owns a review.
let player;
export function playerHtml() {
  return player ??= readFile(new URL("../dist/review/index.html", import.meta.url), "utf8");
}

const MiB = 1024 * 1024;
const MAX_BODY = 96 * MiB;
const types = new Map([
  [".mp4", "video/mp4"], [".m4v", "video/mp4"], [".mov", "video/quicktime"],
  [".webm", "video/webm"], [".mkv", "video/x-matroska"], [".ogv", "video/ogg"],
]);

class RequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function check(ok, message, status) {
  if (!ok) throw new RequestError(message, status);
}

function isVideo(header, mime) {
  switch (mime) {
    case "video/ogg": return header.toString("ascii", 0, 4) === "OggS";
    case "video/webm":
    case "video/x-matroska": return header.readUInt32BE(0) === 0x1a45dfa3;
    default: return ["ftyp", "moov", "mdat", "wide", "free"].includes(header.toString("ascii", 4, 8));
  }
}

function rangeOf(header, size) {
  if (!header) return [0, size - 1];
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return start <= end ? [start, end] : null;
}

async function body(req) {
  check(/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""), "Expected application/json", 415);
  check(Number(req.headers["content-length"] ?? 0) <= MAX_BODY, "Review exceeds 96 MiB", 413);
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    check(total <= MAX_BODY, "Review exceeds 96 MiB", 413);
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RequestError("Invalid JSON");
  }
}

const pngPrefix = "data:image/png;base64,";
const pngHeader = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const pngEnd = Buffer.from("0000000049454e44ae426082", "hex");

function validate(payload) {
  check(typeof payload?.prompt === "string" && payload.prompt.length <= 100_000, "Invalid prompt");
  check(Array.isArray(payload.marks) && payload.marks.length <= 128, "Invalid marks");
  check(payload.marks.length || payload.prompt.trim(), "Empty review");
  const pngs = [];
  let bytes = Buffer.byteLength(payload.prompt);
  let pointCount = 0;
  const note = value => typeof value === "string" && value.length <= 16_384;
  const unit = n => Number.isFinite(n) && n >= 0 && n <= 1;
  const marks = payload.marks.map(mark => {
    check(Number.isFinite(mark?.time) && mark.time >= 0 && note(mark.note), "Invalid mark");
    const { time, end } = mark;
    check(end === undefined || (Number.isFinite(end) && end > time), "Invalid clip interval");
    check(Array.isArray(mark.strokes) && mark.strokes.length <= 512, "Invalid strokes");
    const strokes = mark.strokes.map(stroke => {
      check(stroke?.kind === "box" || stroke?.kind === "freehand", "Invalid stroke kind");
      check(stroke.note === undefined || note(stroke.note), "Invalid stroke note");
      check(Array.isArray(stroke.points) && stroke.points.length >= 2, "Missing coordinates");
      pointCount += stroke.points.length;
      check(pointCount <= 100_000, "Too many points", 413);
      const points = stroke.points.map(p => {
        check(unit(p?.x) && unit(p.y), "Coordinates must be between 0 and 1");
        return { x: p.x, y: p.y };
      });
      return { kind: stroke.kind, points, note: stroke.note };
    });
    check(Array.isArray(mark.images) && mark.images.length === (end === undefined ? 1 : 3),
      "Expected one screenshot per frame or three per clip");
    const images = mark.images.map(url => {
      check(typeof url === "string" && url.startsWith(pngPrefix), "Expected PNG data URL");
      bytes += url.length;
      check(bytes <= MAX_BODY && pngs.length < 128, "Review exceeds 96 MiB or 128 screenshots", 413);
      const raw = url.slice(pngPrefix.length);
      check(Buffer.byteLength(raw, "base64") <= 32 * MiB, "Screenshot exceeds 32 MiB", 413);
      const png = Buffer.from(raw, "base64");
      check(png.length >= 57 && png.subarray(0, 16).equals(pngHeader) && png.subarray(-12).equals(pngEnd)
        && png.toString("base64") === raw, "Invalid PNG screenshot");
      const pixels = png.readUInt32BE(16) * png.readUInt32BE(20);
      check(pixels > 0 && pixels <= 64_000_000, "Invalid screenshot dimensions");
      return pngs.push(png) - 1;
    });
    return { time, ...(end !== undefined && { end }), note: mark.note, strokes, images };
  });
  return { prompt: payload.prompt, marks, pngs };
}

async function save(parent, id, video, lang, payload) {
  const { prompt, marks, pngs } = validate(payload);
  const dir = join(parent, id);
  const images = pngs.map((_, i) => join(dir, String(i + 1).padStart(3, "0") + ".png"));
  for (const mark of marks) mark.images = mark.images.map(i => images[i]);
  const result = { id, video, prompt, marks, images,
    jsonPath: join(dir, "review.json"), markdownPath: join(dir, "review.md") };
  // Keep user text literal. Only locally generated filenames are rendered as links.
  const literal = text => {
    const longest = Array.from(text.matchAll(/~+/g)).reduce((n, m) => Math.max(n, m[0].length), 2);
    const fence = "~".repeat(longest + 1);
    return [fence, text, fence].join("\n");
  };
  const markdown = [lang === "zh" ? "# 视频批注" : "# Video review", literal(video), literal(prompt)];
  for (const mark of marks) {
    const range = mark.end === undefined ? "" : " – " + mark.end + "s";
    markdown.push("## " + mark.time + "s" + range);
    for (const path of mark.images) markdown.push("![" + basename(path) + "](" + basename(path) + ")");
  }
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(parent, ".review-"));
  try {
    const write = (name, data) => writeFile(join(staging, name), data, { mode: 0o600 });
    for (const [i, png] of pngs.entries()) await write(basename(images[i]), png);
    await write("review.json", JSON.stringify(result, null, 2) + "\n");
    await write("review.md", markdown.join("\n\n") + "\n");
    await rename(staging, dir);
    return result;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

export async function createSession({
  file, lang = "zh", outDir = join(homedir(), ".local", "share", "video-markup", "reviews"),
  ttlMs = 3_600_000, onFinish, editorPanel = false, inlineOnly = false,
}) {
  check(typeof file === "string" && file.length, "Choose a local video");
  check(lang === "zh" || lang === "en", "Expected zh or en");
  check(Number.isSafeInteger(ttlMs) && ttlMs > 0 && ttlMs <= 2_147_483_647, "Invalid session lifetime");
  const parent = resolve(outDir);
  const video = await realpath(file);
  const mime = types.get(extname(video).toLowerCase());
  check(mime, "Choose an MP4, M4V, MOV, WebM, MKV or OGV video");
  const id = randomUUID();
  const prefix = "/" + randomBytes(24).toString("base64url") + "/";
  const flags = constants.O_RDONLY | constants.O_NONBLOCK;
  const handle = await open(video, flags);
  const server = editorPanel || inlineOnly ? null : createServer({ requestTimeout: 60_000, headersTimeout: 10_000 });
  let size, stat;
  try {
    stat = await handle.stat();
    size = stat.size;
    check(stat.isFile() && size >= 12, "Expected a regular video file");
    const header = Buffer.alloc(12);
    await handle.read(header, 0, header.length, 0);
    check(isVideo(header, mime), "Unsupported video container");
    if (!server) {
      // Only the HTTP player keeps an open file for streaming.
      await handle.close();
    } else {
      await playerHtml();
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
  } catch (error) {
    await handle.close();
    throw error;
  }
  const info = { id, name: basename(video), size, mime, lang };
  const host = !server ? null : "127.0.0.1:" + server.address().port;
  const origin = "http://" + host;
  const firstFrame = Promise.withResolvers();
  let surface = null;
  function markReady(view) {
    pending();
    if (surface) return;
    surface = view;
    firstFrame.resolve();
  }
  let status = "pending";
  let result = null;
  let saving = null;
  let closing;
  const timer = editorPanel ? null : setTimeout(() => { void close("expired"); }, ttlMs);
  function finish(next, response) {
    status = next;
    const notify = () => onFinish?.(next, result);
    if (!response || response.destroyed) return notify();
    response.once("close", notify);
  }
  function pending() {
    check(status === "pending" && !closing && !saving, "Review already finished or busy", 409);
  }
  async function submit(payload, response) {
    pending();
    saving = save(parent, id, video, lang, payload);
    try {
      result = await saving;
      finish("submitted", response);
      return result;
    } finally {
      saving = null;
    }
  }
  async function cancel(response) {
    pending();
    finish("cancelled", response);
  }
  function close(reason = "cancelled") {
    closing ??= Promise.resolve().then(async () => {
      clearTimeout(timer);
      if (saving) await saving.catch(() => {});
      if (server) {
        server.close();
        server.closeAllConnections();
        await handle.close();
      }
      if (status === "pending") finish(reason);
    });
    return closing;
  }
  // Positional reads keep concurrent HTTP seeks and MCP reads independent.
  async function read(offset, length) {
    check(!closing && status === "pending", "Session closed", 410);
    check(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(length)
      && length > 0 && length <= 8 * MiB, "Invalid video read");
    const data = Buffer.allocUnsafe(Math.min(length, Math.max(0, size - offset)));
    if (!data.length) return data;
    // Inline cards may remount long after loading. Reopen only the original file,
    // for this chunk, and never follow a replacement symlink.
    const source = inlineOnly ? await open(video, flags | constants.O_NOFOLLOW) : handle;
    try {
      if (inlineOnly) {
        const current = await source.stat();
        check(current.dev === stat.dev && current.ino === stat.ino && current.size === size &&
          current.mtimeMs === stat.mtimeMs, "Video changed during review", 409);
        check(!closing && status === "pending", "Session closed", 410);
      }
      const { bytesRead } = await source.read(data, 0, data.length, offset);
      check(bytesRead > 0, "Video changed during review", 409);
      return data.subarray(0, bytesRead);
    } finally {
      if (inlineOnly) await source.close();
    }
  }

  let receiving = false;
  async function route(req, res) {
    const json = value => {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(value));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src 'self' blob:; connect-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      const path = req.url.split("?")[0];
      check(req.headers.host === host && path.startsWith(prefix), "Not found", 404);
      const key = path.slice(prefix.length);
      check(!req.headers.origin || req.headers.origin === origin, "Invalid origin", 403);
      check(!req.headers["sec-fetch-site"] || ["none", "same-origin"].includes(req.headers["sec-fetch-site"])
        || (!key && req.method === "GET" && req.headers["sec-fetch-mode"] === "navigate"), "Invalid site", 403);
      if (req.method === "POST") {
        pending();
        if (key === "ready") {
          await body(req);
          markReady("page");
          return json({ ok: true });
        }
        if (key === "cancel") {
          await cancel(res);
          return json({ ok: true });
        }
        check(key === "submit", "Not found", 404);
        check(!receiving, "Submission in progress", 409);
        receiving = true;
        try {
          return json(await submit(await body(req), res));
        } finally {
          receiving = false;
        }
      }
      check(req.method === "GET" || req.method === "HEAD", "Method not allowed", 405);
      check(status === "pending", "Session closed", 410);
      if (key === "session") return json(info);
      if (!key) {
        const html = await playerHtml();
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        return res.end(html);
      }
      check(key === "video", "Not found", 404);
      res.setHeader("Accept-Ranges", "bytes");
      const range = rangeOf(req.headers.range, size);
      if (!range) {
        res.writeHead(416, { "Content-Range": "bytes */" + size });
        return res.end();
      }
      const [start, end] = range;
      if (req.headers.range) res.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + size);
      res.writeHead(req.headers.range ? 206 : 200, { "Content-Type": mime, "Content-Length": end - start + 1 });
      if (req.method === "HEAD") return res.end();
      await pipeline(async function* () {
        for (let pos = start; pos <= end;) {
          const data = await read(pos, Math.min(256 * 1024, end - pos + 1));
          pos += data.length;
          yield data;
        }
      }, res);
    } catch (error) {
      if (res.headersSent || res.destroyed) return res.destroy();
      res.statusCode = error instanceof RequestError ? error.status : 500;
      json({ error: error instanceof RequestError ? error.message : "Local review unavailable" });
    }
  }
  const session = { ...info, submit: payload => submit(payload), cancel: () => cancel(),
    status: () => status, result: () => result, close: () => close() };
  if (editorPanel) return session;
  server?.on("request", route);
  return { ...session, ...(server && { url: origin + prefix }), read,
    inlineReady: () => markReady("inline"), surface: () => surface, whenReady: firstFrame.promise };
}
