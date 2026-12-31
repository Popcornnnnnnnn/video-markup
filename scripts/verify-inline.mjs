import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { strict as assert } from "node:assert";
import { launchBrowser } from "./test-browser.mjs";
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, truncate } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";

const home = await mkdtemp(join(tmpdir(), "markup-app-"));
const createClient = () => new Client(
  { name: "inline-test", version: "1" },
  {
    capabilities: {
      extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
    },
  },
);
const client = createClient();
const codex = createClient();
let browser;
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [resolve("runtime/cli.mjs"), "mcp", "--host", "antigravity"],
      env: { ...process.env, HOME: home, USERPROFILE: home, VIDEO_MARKUP_NO_OPEN: "1" },
    }),
  );
  const tools = (await client.listTools()).tools;
  const meta = tools.find((t) => t.name === "video_review_open")._meta;
  assert.equal(meta["com.google.antigravity/ui"].entrypoints[0].type, "aux_pane");
  const uri = meta.ui.resourceUri;
  const call = (name, args) => client.callTool({ name, arguments: args });
  const file = resolve(process.env.VIDEO_MARKUP_SAMPLE || "src/demo/sample.mp4");
  const manual = await call("video_review_open", {});
  const opened = await call("video_review_open", { file, lang: "zh" });
  const { id, mode } = opened.structuredContent;
  assert.equal(mode, "inline");
  assert.equal(opened.structuredContent.playerReady, false);
  assert.equal(opened.structuredContent.url, undefined);
  assert.equal((await call("video_review_ready", { id, key: crypto.randomUUID() })).isError, true);
  const html = (await client.readResource({ uri })).contents[0].text;
  browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 1260, height: 790 } });
  page.setDefaultTimeout(12000);
  page.on("pageerror", (e) => console.error(e.message.slice(0, 180)));
  // Give Chromium a committed host site before adding a sandboxed iframe.
  // Both origins are fulfilled in-process, with no network or local HTTP server.
  const hostUrl = "https://host.test/";
  const appUrl = "https://player.test/";
  await page.route(hostUrl, (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html><body>" }),
  );
  await page.route(appUrl, (route) => route.fulfill({ contentType: "text/html", body: html }));
  await page.goto(hostUrl);
  let active = client;
  await page.exposeFunction("callTool", (name, args) => active.callTool({ name, arguments: args }));
  // Minimal host surrogate. All tool calls go to the real stdio server.
  await page.evaluate(
    ({ appUrl, manual }) => {
      const frame = document.createElement("iframe");
      frame.style = "width:100%;height:750px;border:none";
      frame.sandbox = "allow-scripts";
      const post = (msg) => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...msg }, "*");
      window.onmessage = async ({ data }) => {
        const { id, method, params } = data;
        if (method === "ui/initialize")
          post({
            id,
            result: {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: "review-test", version: "1" },
              hostCapabilities: window.noDraft ? { serverTools: {} } : { serverTools: {}, updateModelContext: { text: {}, image: {} },
                experimental: { "openai/modelContext": {} } },
              hostContext: { theme: "dark", displayMode: "inline" },
            },
          });
        if (method === "ui/notifications/initialized")
          post({ method: "ui/notifications/tool-result", params: manual });
        if (method === "ui/message" || method === "ui/open-link") window.unexpected = method;
        if (method === "ui/update-model-context") {
          if (window.failClear && !params.content.length) {
            window.failClear = false;
            return post({ id, error: { code: -32603, message: "Try again" } });
          }
          window.context = params.content;
          post({ id, result: {} });
        }
        if (method === "tools/call")
          post({ id, result: await window.callTool(params.name, params.arguments) });
      };
      frame.src = appUrl;
      document.body.append(frame);
    },
    { appUrl, manual },
  );
  const frame = page.frameLocator("iframe");
  const showResult = (result) =>
    page.evaluate((params) => {
      document
        .querySelector("iframe")
        .contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*");
    }, result);
  await frame.getByText(/Ask your agent|告诉 Agent/).waitFor();
  // Even a decoded video must not confirm readiness in a hidden panel.
  await page.locator("iframe").evaluate((el) => { el.style.display = "none"; });
  await showResult(opened);
  await frame.locator("video").evaluate(async (video) => {
    if (video.readyState < 2)
      await new Promise((resolve) => video.addEventListener("loadeddata", resolve, { once: true }));
  });
  assert.equal((await call("video_review_wait", { id, timeoutMs: 50 })).structuredContent.status, "needs_display");
  await page.locator("iframe").evaluate((el) => { el.style.display = "block"; });
  assert.deepEqual((await call("video_review_wait", { id, timeoutMs: 3000 })).structuredContent,
    { id, status: "pending", playerReady: true, surface: "inline" });
  const area = frame.locator("[data-video-markup-gesture]");
  await area.hover();
  const box = await area.boundingBox();
  await page.mouse.move(box.x + box.width * 0.59, box.y + box.height * 0.09);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.84, box.y + box.height * 0.54, { steps: 10 });
  await page.mouse.up();
  await frame.locator("[data-video-note]:focus").waitFor();
  await page.keyboard.insertText("把这里缩小一点");
  await frame.getByTestId("review-mark").locator("img").waitFor();
  await mkdir(".verify", { recursive: true });
  await page.screenshot({ path: ".verify/inline-review.png" });
  const waiting = call("video_review_wait", { id, timeoutMs: 10000 });
  await frame.getByTestId("review-submit").click();
  await frame.getByTestId("review-submitted").waitFor();
  const result = (await waiting).structuredContent;
  assert.equal(result.status, "submitted");
  assert.match(result.prompt, /把这里缩小一点/);
  assert.ok(result.jsonPath.startsWith(await realpath(home)) || result.jsonPath.startsWith(home));
  const image = (await call("video_review_image", { id, index: 0 })).content[0];
  assert.equal(image.type, "image");
  assert.equal(image.data, await readFile(result.images[0], "base64"));
  // An unusually large local PNG must never disconnect other reviews.
  await truncate(result.images[0], 8 * 1024 * 1024);
  assert.equal((await call("video_review_image", { id, index: 0 })).structuredContent.path, result.images[0]);
  // Simulate a host that advertises Apps but never mounts the widget.
  const missing = await call("video_review_open", { file, lang: "zh" });
  const sameId = missing.structuredContent.id;
  const unseen = (await call("video_review_wait", { id: sameId, timeoutMs: 100 })).structuredContent;
  assert.equal(unseen.status, "needs_display");
  assert.equal(unseen.url, missing._meta.url);
  assert.ok(unseen.display.includes(`[打开批注播放器](${unseen.url})`));
  const tab = await browser.newPage({ viewport: { width: 800, height: 760 } });
  await tab.goto(unseen.url);
  assert.deepEqual((await call("video_review_wait", { id: sameId, timeoutMs: 3000 })).structuredContent,
    { id: sameId, status: "pending", playerReady: true, surface: "page" });
  await tab.getByTestId("review-comment").fill("保留原画幅");
  await tab.screenshot({ path: ".verify/confirmed-player.png" });
  const submitted = call("video_review_wait", { id: sameId, timeoutMs: 5000 });
  await tab.getByTestId("review-submit").click();
  await tab.getByTestId("review-submitted").waitFor();
  const recovered = (await submitted).structuredContent;
  assert.equal(recovered.id, sameId);
  assert.equal(recovered.status, "submitted");
  assert.equal(recovered.prompt, "保留原画幅");
  await tab.close();
  console.log("Missing widget → same review in a visible tab → submission passed");

  // Reuse the same panel for a large review and a blocked system browser.
  const large = join(home, "large.mp4");
  await copyFile(file, large);
  await truncate(large, 24 * 1024 * 1024 + 1);
  for (const args of [{ file: large }, { file, mode: "browser" }]) {
    const fallback = await call("video_review_open", { ...args, lang: "en" });
    const { id, mode, opened, url } = fallback.structuredContent;
    assert.equal(mode, args.mode ?? "in_app");
    assert.equal(opened, false);
    await showResult(fallback);
    const link = frame.getByLabel("Copy this local link into the built-in browser");
    await frame.locator(`input[readonly][value="${url}"]`).waitFor();
    assert.equal(await link.inputValue(), url);
    await call("video_review_cancel", { id });
  }
  console.log("MCP App iframe → submitted review → PNG readback passed");

  // The same player in a ChatGPT message must never redirect or send on its own.
  await codex.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve("dist/plugins/codex/runtime/cli.mjs"), "mcp", "--host", "codex"],
    env: { ...process.env, HOME: home, USERPROFILE: home, VIDEO_MARKUP_NO_OPEN: "1" },
  }));
  active = codex;
  const chat = async (name, args) => codex.callTool({ name, arguments: args });
  const resource = (await codex.readResource({ uri })).contents[0];
  assert.equal(resource.text, html);
  assert.deepEqual(resource._meta["openai/ui"], { availableDisplayModes: ["inline"], preferredDisplayMode: "inline" });
  const review = await chat("video_review_open", { file });
  const chatId = review.structuredContent.id;
  assert.equal(review.structuredContent.mode, "inline");
  assert.ok(!JSON.stringify(review).includes("127.0.0.1"));
  const stalled = await chat("video_review_wait", { id: chatId, timeoutMs: 0 });
  assert.equal(stalled.structuredContent.status, "inline_unconfirmed");
  assert.equal(stalled.structuredContent.url, undefined);
  await page.setViewportSize({ width: 744, height: 820 });
  await showResult(review);
  await frame.locator(".review-chat video").waitFor();
  const visible = await chat("video_review_wait", { id: chatId, timeoutMs: 3000 });
  assert.equal(visible.structuredContent.status, "inline_ready");
  assert.equal(await frame.getByTestId("review-submit").count(), 0);
  const rect = await area.boundingBox();
  await page.mouse.move(rect.x + rect.width * .59, rect.y + rect.height * .09);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .84, rect.y + rect.height * .54, { steps: 8 });
  await page.mouse.up();
  await frame.locator("[data-video-note]:focus").waitFor();
  await page.keyboard.insertText("把这里缩小一点");
  const checkNote = () => page.waitForFunction(() => window.context?.[0]?.text?.includes("把这里缩小一点"));
  await checkNote();
  const attached = await page.evaluate(() => window.context);
  assert.match(attached[0].text, /@ .*%/);
  assert.equal(attached[0]._meta["openai/group"].title, review._meta.session.name);
  assert.equal(attached[1]._meta["openai/title"], "00:00.00s");
  assert.equal(attached[1].type, "image");
  assert.equal(attached[1].mimeType, "image/png");
  assert.ok(attached[1].data.startsWith("iVBOR"));
  await frame.locator(".review-chat").screenshot({ path: ".verify/chat-inline.png" });
  await page.keyboard.press("Escape");
  await page.evaluate(() => { window.failClear = true; });
  await page.keyboard.press("Control+z");
  await frame.getByText("重试").click();
  await page.waitForFunction(() => window.context?.length === 0);
  await page.keyboard.press("Control+Shift+z");
  await checkNote();
  await frame.getByTestId("review-preview").click();
  assert.equal(await frame.getByTestId("review-prompt").textContent(), attached[0].text);
  await page.evaluate(() => {
    window.context = [];
    document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/host-context-changed",
      params: { "openai/modelContext": null },
    }, "*");
  });
  const reattach = frame.getByText("重新添加");
  await reattach.waitFor();
  await frame.locator("[data-video-markup-root]").focus();
  await page.keyboard.press("Control+z");
  await reattach.waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+z");
  await reattach.waitFor();
  assert.deepEqual(await page.evaluate(() => window.context), []);
  await reattach.click();
  await checkNote();
  assert.equal(await page.evaluate(() => window.unexpected), undefined);
  assert.equal((await chat("video_review_image", { id: chatId, index: 0 })).isError, true);
  // A loaded card owns a local Blob and must not consume an active upload slot.
  const pending = [];
  for (let i = 0; i < 16; i++) {
    const next = await chat("video_review_open", { file });
    assert.equal(next.structuredContent?.mode, "inline");
    pending.push(next.structuredContent.id);
  }
  assert.equal((await chat("video_review_open", { file })).isError, true);
  for (const id of pending) await chat("video_review_cancel", { id });
  await chat("video_review_cancel", { id: chatId });
  await truncate(large, 96 * 1024 * 1024 + 1);
  const bigger = await chat("video_review_open", { file: large });
  assert.equal(bigger.structuredContent.mode, "inline");
  assert.equal(bigger._meta.url, undefined);
  await showResult(bigger);
  const picker = frame.locator('input[type="file"]');
  await picker.setInputFiles(file);
  assert.equal(await picker.evaluate(el => el.files.length), 0);
  await picker.setInputFiles(large);
  await frame.locator(".review-chat video").waitFor();
  await chat("video_review_cancel", { id: bigger.structuredContent.id });
  console.log("Chat inline → draft text + image → undo/redo → preview without sending passed");

  // A host without context attachments keeps manual submission in the same card.
  await page.evaluate(() => { window.noDraft = true; });
  await page.setViewportSize({ width: 396, height: 680 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.locator("iframe").evaluate(el => { el.src = el.src; });
  await frame.getByText(/Ask your agent|告诉 Agent/).waitFor();
  const legacy = await chat("video_review_open", { file, lang: "en" });
  await showResult(legacy);
  await frame.locator("[data-video-note-frame]").click();
  await frame.locator("[data-video-note]:focus").waitFor();
  await page.keyboard.insertText("Hold this frame");
  await page.keyboard.press("Escape");
  await frame.locator(".review-chat").screenshot({ path: ".verify/chat-compact.png" });
  await frame.getByTestId("review-submit").click();
  await frame.getByTestId("review-submitted").waitFor();
  const saved = await chat("video_review_wait", { id: legacy.structuredContent.id });
  assert.match(saved.structuredContent.prompt, /Hold this frame/);
  assert.equal(saved.structuredContent.images.length, 1);
  assert.equal(await page.evaluate(() => window.unexpected), undefined);
  console.log("Chat without draft support → inline manual submission passed");
} finally {
  await browser?.close();
  await codex.close();
  await client.close();
  await rm(home, { recursive: true, force: true });
}
