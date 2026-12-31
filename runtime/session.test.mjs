import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSession } from "./session.mjs";

const file = fileURLToPath(new URL("../src/demo/sample.mp4", import.meta.url));
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const stroke = { kind: "box", points: [{ x: .1, y: .2 }, { x: .6, y: .7 }], note: "Move" };
const payload = {
  prompt: "Move the button.\nSlow the animation.",
  marks: [
    { time: 1, note: "", strokes: [stroke], images: [png] },
    { time: 2, end: 4, note: "Slow", strokes: [], images: [png, png, png] },
  ],
};

async function start(t, options) {
  const outDir = await mkdtemp(join(tmpdir(), "video-markup-test-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const session = await createSession({ file, outDir, ...options });
  t.after(() => session.close());
  return { session, outDir };
}

function post(url, value, headers) {
  return fetch(url, {
    method: "POST", body: JSON.stringify(value),
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

test("streams just the selected video, with independent ranges and positional reads", async t => {
  const { session: s } = await start(t);
  const data = await readFile(file);
  assert.deepEqual(await (await fetch(s.url + "session")).json(), {
    id: s.id, name: "sample.mp4", size: data.length, lang: "zh", mime: "video/mp4",
  });
  const head = await fetch(s.url + "video", { method: "HEAD" });
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(head.headers.get("content-length"), String(data.length));
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const seek = range => fetch(s.url + "video", { headers: { range } });
  const [middle, suffix, tail] = await Promise.all([
    seek("bytes=100-299"), seek("bytes=-8"), s.read(data.length - 2, 16),
  ]);
  assert.equal(middle.status, 206);
  assert.equal(middle.headers.get("content-range"), "bytes 100-299/" + data.length);
  assert.deepEqual(Buffer.from(await middle.arrayBuffer()), data.subarray(100, 300));
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), data.subarray(-8));
  assert.deepEqual(tail, data.subarray(-2));
  assert.equal((await s.read(data.length, 123)).length, 0);
  await assert.rejects(s.read(0, 16 * 1024 * 1024));
  for (const range of ["bytes=" + data.length + "-", "bytes=3-2", "bytes=-0", "bytes=1-2,4-5"]) {
    const res = await seek(range);
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */" + data.length);
  }
  assert.deepEqual(Buffer.from(await (await fetch(s.url + "video")).arrayBuffer()), data);
});

test("rejects non-media, unscoped routes, cross-origin writes and invalid screenshots without persisting a review", async t => {
  const { session: s, outDir } = await start(t);
  const fake = join(outDir, "text.mp4");
  await writeFile(fake, "not a video file");
  await assert.rejects(createSession({ file: fake }), /container/);
  await assert.rejects(createSession({ file: fileURLToPath(import.meta.url) }), /Choose/);
  assert.equal((await fetch(new URL("/video", s.url))).status, 404);
  assert.equal((await fetch(s.url + "other.mp4")).status, 404);
  assert.equal((await post(s.url + "cancel", {}, { origin: "https://example.org" })).status, 403);
  assert.equal((await post(s.url + "submit", payload, { "content-type": "text/plain" })).status, 415);
  for (const invalid of [
    { prompt: "   ", marks: [] },
    { ...payload, marks: [{ ...payload.marks[0], images: ["data:image/png;base64,AAAA"] }] },
    { ...payload, marks: [{ ...payload.marks[1], images: [png] }] },
    { ...payload, marks: [{ ...payload.marks[0], time: -1 }] },
    { ...payload, marks: [{ ...payload.marks[0], strokes: [{ ...stroke, points: [{ x: 2, y: 0 }, {}] }] }] },
  ]) {
    assert.equal((await post(s.url + "submit", invalid)).status, 400);
  }
  assert.deepEqual(await readdir(outDir), ["text.mp4"]);
  assert.equal(s.status(), "pending");
  assert.equal(s.result(), null);
});

test("one approved submission writes exactly one local review and four referenced screenshots", async t => {
  const notifications = [];
  const { session: s, outDir } = await start(t, { onFinish: (...args) => notifications.push(args) });
  const req = () => post(s.url + "submit", payload, { origin: new URL(s.url).origin });
  const responses = await Promise.all([req(), req()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const result = await responses.find(r => r.ok).json();
  assert.equal(s.status(), "submitted");
  assert.deepEqual(s.result(), result);
  assert.deepEqual(notifications, [["submitted", result]]);
  assert.deepEqual(await readdir(outDir), [s.id]);
  assert.equal(result.video, file);
  assert.equal(result.images.length, 4);
  assert.deepEqual(result.marks.flatMap(m => m.images), result.images);
  assert.deepEqual(result.marks[0].strokes, [stroke]);
  assert.deepEqual(JSON.parse(await readFile(result.jsonPath, "utf8")), result);
  const md = await readFile(result.markdownPath, "utf8");
  assert.ok(md.includes(payload.prompt));
  for (const [i, image] of result.images.entries()) {
    assert.ok(md.includes("00" + (i + 1) + ".png"));
    assert.equal((await readFile(image)).toString("base64"), png.split(",")[1]);
  }
  await assert.rejects(s.cancel());
  assert.equal((await fetch(s.url + "video")).status, 410);
});

test("direct submission, cancellation and expiry each notify once and release the session", async t => {
  const calls = [];
  const onFinish = status => calls.push(status);
  const a = await start(t, { onFinish });
  const submitted = a.session.submit({ prompt: "One change", marks: [] });
  await assert.rejects(a.session.submit(payload), /busy/);
  assert.equal((await submitted).prompt, "One change");
  await a.session.close();
  const b = await start(t, { onFinish });
  assert.equal((await post(b.session.url + "cancel", {})).status, 200);
  assert.equal(b.session.status(), "cancelled");
  assert.deepEqual(await readdir(b.outDir), []);
  await b.session.close();
  const expired = Promise.withResolvers();
  const c = await start(t, { ttlMs: 40, onFinish: status => { onFinish(status); expired.resolve(); } });
  await expired.promise;
  assert.equal(c.session.status(), "expired");
  await assert.rejects(c.session.submit(payload));
  await assert.rejects(fetch(c.session.url));
  assert.deepEqual(calls, ["submitted", "cancelled", "expired"]);
});

test("editor panels have no local link and remain editable until the panel closes", async t => {
  const { session } = await start(t, { editorPanel: true, ttlMs: 1 });
  assert.equal(session.url, undefined);
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(session.status(), "pending");
  assert.equal((await session.submit(payload)).images.length, 4);
  await session.close();
  assert.equal(session.status(), "submitted");
});

test("inline cards can remount without reading a replacement file", async t => {
  const dir = await mkdtemp(join(tmpdir(), "markup-card-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "clip.mp4");
  const bytes = await readFile(file);
  await writeFile(path, bytes);
  const { session } = await start(t, { file: path, inlineOnly: true });
  assert.equal(session.url, undefined);
  session.inlineReady();
  assert.deepEqual(await session.read(8, 32), bytes.subarray(8, 40));
  await rename(path, path + ".old");
  await writeFile(path, bytes);
  await assert.rejects(session.read(8, 32), /changed/);
  await session.close();
  await assert.rejects(session.read(8, 32), /closed/);
});
