#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, ".verify");
const docsDir = path.join(root, "docs");
fs.mkdirSync(outDir, { recursive: true });
fs.mkdirSync(docsDir, { recursive: true });

// Locate playwright-core from local T3 runtime or node_modules
function findPlaywright() {
  const runtimeDir = path.join(process.env.HOME ?? "", ".t3/runtime/versions");
  const runtimeCandidates = fs.existsSync(runtimeDir)
    ? fs
        .readdirSync(runtimeDir, { withFileTypes: true })
        .map((d) => path.join(runtimeDir, d.name, "node_modules/playwright-core"))
    : [];
  const candidates = [process.env.PLAYWRIGHT_CORE, ...runtimeCandidates].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(path.join(p, "index.js"))) return createRequire(import.meta.url)(p);
  }
  throw new Error("playwright-core not found; set PLAYWRIGHT_CORE");
}

const { chromium } = findPlaywright();
const port = 4178;
const server = spawn(
  "pnpm",
  ["vite", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
  {
    cwd: root,
    stdio: "ignore",
  },
);

async function waitForServer(url, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      /* waiting */
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Preview server did not start at ${url}`);
}

try {
  await waitForServer(`http://127.0.0.1:${port}/`);
  const chromeExec =
    "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
  const browser = await chromium.launch({
    executablePath: fs.existsSync(chromeExec) ? chromeExec : undefined,
    headless: true,
    args: ["--headless=new", "--mute-audio"],
  });

  const cases = [
    { name: "en-dark-idle-desktop", query: "?lang=en&theme=dark&state=idle", w: 1200, h: 760 },
    { name: "en-dark-marked-desktop", query: "?lang=en&theme=dark&state=marked", w: 1200, h: 760, savePreview: true },
    { name: "zh-light-marked-desktop", query: "?lang=zh&theme=light&state=marked", w: 1200, h: 760 },
    { name: "zh-dark-marked-desktop", query: "?lang=zh&theme=dark&state=marked", w: 1200, h: 760 },
    { name: "en-dark-marked-mobile", query: "?lang=en&theme=dark&state=marked", w: 390, h: 844 },
  ];

  const errors = [];
  for (const c of cases) {
    const page = await browser.newPage({ viewport: { width: c.w, height: c.h } });
    page.on("pageerror", (e) => errors.push(`${c.name}: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`${c.name} console.error: ${m.text()}`);
    });
    await page.goto(`http://127.0.0.1:${port}/${c.query}`, { waitUntil: "networkidle" });
    await page.waitForSelector("video");
    if (c.query.includes("state=marked")) {
      await page.waitForSelector(".draft-thumb", { timeout: 6000 });
      await page.waitForSelector("[data-video-markup-switcher]", { timeout: 6000 });
    }
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(outDir, `${c.name}.png`), fullPage: true });
    if (c.savePreview) {
      await page.screenshot({ path: path.join(docsDir, "preview.png"), fullPage: false });
    }
    await page.close();
  }

  // Interactive verification: draw 2 boxes on same frame -> verify #1/#2 coords & numbered badge PNG,
  // test Shift+drag freehand, test bidirectional thumbnail × delete, and test Clear / Simulate send.
  {
    const page = await browser.newPage({ viewport: { width: 1200, height: 760 } });
    page.on("pageerror", (e) => errors.push(`interactive: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(`interactive console.error: ${m.text()}`);
    });
    await page.goto(`http://127.0.0.1:${port}/?lang=en&theme=dark&state=idle`, {
      waitUntil: "networkidle",
    });
    await page.waitForSelector("video");
    await page.evaluate(async () => {
      const v = document.querySelector("video");
      if (v && v.readyState < 2) {
        await new Promise((r) => {
          v.addEventListener("loadeddata", r, { once: true });
          setTimeout(r, 2000);
        });
      }
      if (v) v.currentTime = 1.5;
    });
    await page.waitForTimeout(250);

    const gesture = page.locator("[data-video-markup-gesture]");
    const box = await gesture.boundingBox();
    if (!box) throw new Error("Gesture overlay bounding box missing");

    for (const modifier of ["Control", "Meta"]) {
      await page.locator(".draft-textarea").focus();
      await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * 0.2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5, { steps: 4 });
      await page.mouse.up();
      await page.waitForSelector(".draft-thumb", { timeout: 5000 });
      await page.mouse.move(0, 0);
      await page.keyboard.press(modifier + "+z");
      await page.waitForSelector(".draft-thumb", { state: "detached", timeout: 5000 });
      if (await page.locator(".draft-textarea").inputValue()) {
        errors.push(modifier + "+Z left a frame comment behind");
      }
    }

    // Draw Box #1
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.42, box.y + box.height * 0.55, { steps: 6 });
    await page.mouse.up();
    await page.waitForSelector(".draft-thumb", { timeout: 5000 });

    // Draw Box #2 on the same frame
    await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.72, { steps: 6 });
    await page.mouse.up();
    await page.waitForTimeout(300);

    await page.keyboard.press("Enter");
    await page.locator(".vm-note-input").fill("Second");
    await page.keyboard.press("Escape");
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.3);
    await page.locator(".vm-note-input").fill("First");
    await page.keyboard.press("Escape");
    const promptAfterTwoBoxes = await page.locator(".draft-summary").textContent();
    if (!promptAfterTwoBoxes.includes("#1 First") || !promptAfterTwoBoxes.includes("#2 Second") || promptAfterTwoBoxes.includes("%")) {
      errors.push(`Compact summary did not preserve the two separate notes: ${promptAfterTwoBoxes}`);
    }
    const thumbCount = await page.locator(".draft-thumb").count();
    if (thumbCount !== 1) {
      errors.push(`Expected 1 merged thumbnail for 2 boxes on same frame, got ${thumbCount}`);
    }

    const drag = async (x1, y1, x2, y2) => {
      await page.mouse.move(box.x + box.width * x1, box.y + box.height * y1);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * x2, box.y + box.height * y2, { steps: 5 });
      await page.mouse.up();
    };
    await drag(.2,.3,.24,.34);
    await drag(.46,.59,.5,.65);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+Shift+z");
    await page.waitForSelector(".vm-status svg", { timeout: 5000 });
    await page.locator(".vm-dot").hover();
    await page.waitForSelector(".vm-preview img", { timeout: 3000 });
    // Hold the initial database read until the reviewer has already drawn again.
    await page.addInitScript(() => {
      if (sessionStorage.getItem("delay-restore")) return;
      sessionStorage.setItem("delay-restore", "1");
      const original = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (...args) {
        const request = original.apply(this, args);
        if (args[0] === "video-markup-drafts") {
          request.addEventListener("success", event => {
            event.stopImmediatePropagation();
            window.resumeRestore = () => request.dispatchEvent(new Event("success"));
          }, { once: true });
        }
        return request;
      };
    });
    await page.reload({waitUntil: "networkidle"});
    await page.waitForFunction(() => !!window.resumeRestore);
    await drag(.15, .2, .42, .55);
    await page.evaluate(() => { document.querySelector("video").currentTime = 3; });
    await page.waitForFunction(() => !document.querySelector("video").seeking);
    await page.evaluate(() => window.resumeRestore());
    await page.waitForFunction(() => document.querySelectorAll(".draft-thumb").length === 2, undefined, {timeout:5000});
    const early = page.locator(".draft-row").filter({hasNotText: "First"});
    if (!(await early.locator(".draft-jump").innerText()).includes("00:00.00") ||
        await page.locator("video").evaluate(v => Math.abs(v.currentTime - 3) > .001)) {
      errors.push("A delayed capture followed the playhead or moved it back");
    }
    await early.locator("[data-remove-thumb]").click({force:true});
    await page.locator(".draft-jump").click();
    await page.waitForSelector(".vm-note-input", { timeout: 3000 });
    if (!(await page.locator(".draft-summary").textContent()).includes("#1 First")) errors.push("Editable notes not restored");
    await page.locator(".vm-note-input").press("Enter");
    await page.waitForFunction(() => !document.querySelector("video").paused, undefined, {timeout: 3000});
    await page.evaluate(() => document.querySelector("video").pause());
    await page.locator("[data-send-draft]").click();
    const payload = await page.locator(".draft-payload").textContent();
    if (!payload.includes("#1 19%,24%→50%,65%") || !payload.includes("#2 Second")) {
      errors.push("Resized and moved box missing from expanded payload: " + payload);
    }
    await page.mouse.move(box.x + 40, box.y + 50);
    const before = await page.locator("video").evaluate(v => v.currentTime);
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(t => document.querySelector("video").currentTime > t, before, {timeout:3000});
    const after = await page.locator("video").evaluate(v => v.currentTime);
    if (Math.abs((Math.floor(before * 25 + 0.001) + 1) / 25 - after) > .001) errors.push("Not one exact frame");
    await drag(.15,.2,.42,.55);
    await page.waitForSelector(".draft-thumb", { timeout: 5000 });
    // Bidirectional sync: click × on thumbnail -> removes mark & clears rail + prompt
    await page.locator(".draft-thumb").first().hover();
    await page.locator("[data-remove-thumb]").first().click();
    await page.waitForTimeout(200);
    const railCountAfterRemove = await page.locator("[data-video-markup-rail]").count();
    const promptAfterRemove = await page.locator(".draft-textarea").inputValue();
    if (railCountAfterRemove !== 0 || promptAfterRemove.trim() !== "") {
      errors.push(
        `Bidirectional remove failed: railCount=${railCountAfterRemove}, prompt=${JSON.stringify(promptAfterRemove)}`,
      );
    }

    // Shift + Drag freehand pen + Clear / Simulate send
    await page.keyboard.down("Shift");
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.4, { steps: 5 });
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.65, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await page.waitForSelector(".draft-thumb", { timeout: 5000 });
    const promptAfterFreehand = await page.locator(".draft-summary").textContent();
    if (!promptAfterFreehand.includes("Selected area")) {
      errors.push(`Shift+drag freehand did not sync coordinates: ${promptAfterFreehand}`);
    }

    await page.locator("[data-clear-draft]").click();
    await page.waitForTimeout(200);
    const railCountAfterClear = await page.locator("[data-video-markup-rail]").count();
    const thumbCountAfterClear = await page.locator(".draft-thumb").count();
    if (railCountAfterClear !== 0 || thumbCountAfterClear !== 0) {
      errors.push(
        `Clear / Simulate send failed: railCount=${railCountAfterClear}, thumbCount=${thumbCountAfterClear}`,
      );
    }

    const track = await page.locator(".vm-scrub").boundingBox();
    await page.keyboard.down("Shift");
    await page.mouse.move(track.x + track.width * .2, track.y + 8);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width * .8, track.y + 8, {steps:6});
    await page.mouse.up();
    await page.keyboard.up("Shift");
    await page.waitForSelector(".draft-thumb:nth-child(3)", {timeout:6000});
    await page.locator(".vm-note-input").fill("Cut faster");
    await page.locator("[data-send-draft]").click();
    const range = await page.locator(".draft-payload").textContent();
    if (!range.includes("–") || !range.includes("Cut faster")) errors.push("Range missing: " + range);
    await page.reload({waitUntil:"networkidle"});
    if (await page.locator(".draft-thumb").count()) errors.push("Sent marks returned after reload");
    await page.close();
  }

  await browser.close();

  if (errors.length > 0) {
    console.error("Verify found errors:\n" + errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Verified ${cases.length} visual states + interactive box editing, redo, persistence, ranges, frame stepping and draft sync with 0 errors. Preview saved to docs/preview.png.`,
    );
  }
} finally {
  server.kill("SIGTERM");
}
