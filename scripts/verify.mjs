#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const outDir = path.join(root, ".verify");
fs.mkdirSync(outDir, { recursive: true });

// Locate playwright-core from local T3 runtime or node_modules
function findPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_CORE,
    ...fs
      .readdirSync(path.join(process.env.HOME ?? "", ".t3/runtime/versions"), {
        withFileTypes: true,
      })
      .map((d) =>
        path.join(
          process.env.HOME ?? "",
          ".t3/runtime/versions",
          d.name,
          "node_modules/playwright-core",
        ),
      ),
  ].filter(Boolean);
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
    { name: "en-dark-idle-desktop", query: "?lang=en&theme=dark&state=idle", w: 1200, h: 780 },
    { name: "zh-light-marked-desktop", query: "?lang=zh&theme=light&state=marked", w: 1200, h: 780 },
    { name: "zh-dark-marked-desktop", query: "?lang=zh&theme=dark&state=marked", w: 1200, h: 780 },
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
    await page.waitForTimeout(350);
    await page.screenshot({ path: path.join(outDir, `${c.name}.png`), fullPage: true });
    await page.close();
  }
  await browser.close();

  if (errors.length > 0) {
    console.error("Verify found errors:\n" + errors.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(`Verified ${cases.length} visual states in ${outDir} with 0 errors.`);
  }
} finally {
  server.kill("SIGTERM");
}
