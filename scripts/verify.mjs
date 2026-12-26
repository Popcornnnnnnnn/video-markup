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

    const promptAfterTwoBoxes = await page.locator(".draft-textarea").inputValue();
    if (!promptAfterTwoBoxes.includes("#1 ") || !promptAfterTwoBoxes.includes("#2 ")) {
      errors.push(`Multi-box prompt missing #1/#2 coords: ${promptAfterTwoBoxes}`);
    }
    const thumbCount = await page.locator(".draft-thumb").count();
    if (thumbCount !== 1) {
      errors.push(`Expected 1 merged thumbnail for 2 boxes on same frame, got ${thumbCount}`);
    }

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
    const promptAfterFreehand = await page.locator(".draft-textarea").inputValue();
    if (!promptAfterFreehand.includes("(box ")) {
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

    await page.close();
  }

  await browser.close();

  if (errors.length > 0) {
    console.error("Verify found errors:\n" + errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(
      `Verified ${cases.length} visual states + interactive multi-box/freehand/bidirectional sync with 0 errors. Preview saved to docs/preview.png.`,
    );
  }
} finally {
  server.kill("SIGTERM");
}
