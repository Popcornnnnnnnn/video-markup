#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import { launchBrowser } from "./test-browser.mjs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

const root = path.resolve(import.meta.dirname, "..");
const video = path.join(root, "src/demo/sample.mp4");
const shots = path.join(root, ".verify");
fs.mkdirSync(shots, { recursive: true });

async function within(promise, description) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 15_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function markAndSubmit(page) {
  const note = "把选区的颜色调淡一点";
  const marks = page.getByTestId("review-mark");
  const gesture = page.locator("[data-video-markup-gesture]");
  await gesture.hover();
  const box = await gesture.boundingBox();
  assert.ok(box);
  await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.57, { steps: 8 });
  await page.mouse.up();
  await page.locator("[data-video-note]:focus").waitFor();
  await page.keyboard.insertText(note);
  await marks.locator("img").waitFor();
  await page.screenshot({ path: path.join(shots, "agent-zh-box.png"), fullPage: true });

  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+z");
  await marks.waitFor({ state: "detached" });
  assert.ok(await page.getByTestId("review-submit").isDisabled());
  await page.keyboard.press("Control+Shift+z");
  await marks.locator("img").waitFor();
  const clip = "这一段慢一点";
  await page.locator("[data-video-select-clip]").click();
  const track = await page.locator(".vm-scrub").boundingBox();
  assert.ok(track);
  await page.mouse.move(track.x + track.width * 0.35, track.y + track.height / 2);
  await page.mouse.down();
  await page.mouse.move(track.x + track.width * 0.8, track.y + track.height / 2, { steps: 6 });
  await page.mouse.up();
  await page.locator("[data-video-note]:focus").waitFor();
  await page.keyboard.insertText(clip);
  await marks.nth(1).locator("img").nth(2).waitFor();
  await page.keyboard.press("Escape");
  const overall = "保留原来的画幅";
  await page.getByTestId("review-comment").fill(overall);
  await page.getByTestId("review-preview").click();
  const prompt = await page.getByTestId("review-prompt").textContent();
  assert.ok(prompt.includes(overall));
  assert.ok(prompt.includes(note) && prompt.includes("%"), "Redo must restore both note and region");
  assert.ok(prompt.includes(clip) && prompt.includes("–"), "Clip needs a range and a comment");
  const images = await page.locator(".review-screens img").evaluateAll(nodes => nodes.map(img => img.src));
  assert.equal(new Set(images).size, 4, "Expected four different frames from the moving sample video");
  await page.screenshot({ path: path.join(shots, "agent-zh-preview.png"), fullPage: true });
  await page.getByTestId("review-submit").click();
  await page.getByTestId("review-submitted").waitFor();
  return { prompt, images };
}

function checkReview(result, { prompt, images }, out) {
  assert.equal(result.status, "submitted");
  assert.equal(result.video, video);
  assert.equal(result.prompt, prompt);
  assert.equal(result.marks.length, 2);
  assert.equal(result.marks[0].strokes[0].kind, "box");
  assert.ok(result.marks[1].end > result.marks[1].time);
  assert.deepEqual(result.marks.map(mark => mark.images.length), [1, 3]);
  assert.deepEqual(result.images, result.marks.flatMap(mark => mark.images));
  assert.equal(new Set(result.images).size, 4);
  for (const file of [result.jsonPath, result.markdownPath, ...result.images]) {
    assert.ok(path.isAbsolute(file) && file.startsWith(out + path.sep));
  }
  const saved = JSON.parse(fs.readFileSync(result.jsonPath, "utf8"));
  assert.deepEqual(saved.marks, result.marks);
  assert.equal(saved.prompt, prompt);
  const markdown = fs.readFileSync(result.markdownPath, "utf8");
  assert.ok(markdown.includes(prompt));
  for (const [index, file] of result.images.entries()) {
    assert.ok(markdown.includes(path.basename(file)));
    const png = fs.readFileSync(file);
    assert.ok(images[index] === "data:image/png;base64," + png.toString("base64"), "Preview differs from saved PNG");
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 640);
    assert.equal(png.readUInt32BE(20), 360);
  }
}

async function run(browser, lang, viewport) {
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vm-review-")));
  const child = spawn(process.execPath, [
    "runtime/cli.mjs", "review", video, "--no-open", "--out", out, "--lang", lang,
  ], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  let output = "";
  child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
  const lines = createInterface({ input: child.stderr });
  const endpoint = new Promise((resolve, reject) => {
    lines.on("line", line => {
      const match = line.match(/http:\/\/127\.0\.0\.1:\d+\/\S+/);
      if (match) resolve(match[0]);
    });
    lines.once("close", () => reject(new Error("CLI exited before publishing its review URL")));
  });
  const errors = [];
  let page;
  try {
    const url = await within(endpoint, "CLI startup");
    page = await browser.newPage({ viewport, hasTouch: lang === "en", colorScheme: lang === "zh" ? "dark" : "light" });
    page.setDefaultTimeout(12_000);
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    assert.deepEqual(errors, [], "The bundled review page failed during startup");
    await page.waitForFunction(() => document.querySelector("video")?.readyState >= 2);
    assert.equal(await page.getByTestId("review-cancel").textContent(), lang === "zh" ? "取消" : "Cancel");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    let preview;
    if (lang === "zh") {
      preview = await markAndSubmit(page);
    } else {
      await page.screenshot({ path: path.join(shots, "agent-en-mobile.png"), fullPage: true });
      await page.locator("[data-video-note-frame]").tap();
      await page.locator("[data-video-note]:focus").fill("Keep this frame");
      await page.getByTestId("review-mark").locator("img").waitFor();
      await page.getByTestId("review-cancel").tap();
      await page.getByTestId("review-cancelled").waitFor();
    }
    const [exit] = await within(closed, "CLI completion");
    assert.equal(exit, 0);
    const result = JSON.parse(output);
    if (lang === "zh") checkReview(result, preview, out);
    else {
      assert.equal(result.status, "cancelled");
      assert.deepEqual(fs.readdirSync(out), []);
    }
    assert.deepEqual(errors, []);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await page?.close();
    await within(closed, "CLI shutdown");
    fs.rmSync(out, { recursive: true, force: true });
  }
}

const browser = await launchBrowser();
try {
  await run(browser, "zh", { width: 1280, height: 820 });
  await run(browser, "en", { width: 390, height: 844 });
  console.log("Verified local CLI review, undo/redo, preview, PNG and text handoff, and mobile cancellation.");
} finally {
  await browser.close();
}
