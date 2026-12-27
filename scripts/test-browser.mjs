import { existsSync } from "node:fs";
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_CORE || "playwright-core");
const chrome = "/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";

export function launchBrowser() {
  return chromium.launch({
    executablePath: process.env.CHROME || (existsSync(chrome) ? chrome : undefined),
    headless: true,
    args: ["--headless=new", "--mute-audio"],
  });
}
