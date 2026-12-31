// Bundled into runtime/mcp.mjs. Each stdio connection owns its review sessions.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  getUiCapability,
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { createSession, playerHtml } from "../runtime/session.mjs";
import { openBrowser } from "../runtime/browser.mjs";

const uri = "ui://video-markup/review.html";
const reply = (data, text = JSON.stringify(data)) => ({
  content: [{ type: "text", text }],
  structuredContent: data,
});
const sessionId = z.string().uuid();
const sessions = new Map();
const get = (id, key) => {
  const entry = sessions.get(id);
  if (!entry || (key !== undefined && key !== entry.key)) throw Error("Unknown review on this connection");
  return entry;
};

// A plugin can ask its host to display a URL. The stdio server itself can
// launch only an external application, so leave navigation to the host.
const panes = {
  claude: "Claude Desktop's built-in Browser pane in the Code tab",
  antigravity: "Antigravity App's built-in Browser in the side panel",
};

export async function serve(host) {
  let disconnected = false;
  const mcp = new McpServer({ name: "video-markup", version: "0.3.2" });
  const html = await playerHtml();
  registerAppResource(mcp, "Video review", uri, {}, async () => ({
    contents: [
      {
        uri,
        mimeType: RESOURCE_MIME_TYPE,
        text: html,
        ...(host === "codex" && {
          _meta: { "openai/ui": { availableDisplayModes: ["inline"], preferredDisplayMode: "inline" } },
        }),
      },
    ],
  }));
  // Only a UI-capable client needs to discover the private view actions.
  mcp.server.oninitialized = () => {
    const ui = getUiCapability(mcp.server.getClientCapabilities());
    const canRender = !!ui && (!ui.mimeTypes || ui.mimeTypes.includes(RESOURCE_MIME_TYPE));
    const sidePanel = canRender && host === "antigravity";
    const meta = canRender ? { ui: { resourceUri: uri } } : {};
    if (sidePanel) {
      meta["com.google.antigravity/ui"] = { entrypoints: [{ type: "aux_pane", title: "Video Markup" }] };
    }
    const videoPath = z.string().refine(isAbsolute, "Expected an absolute file path");
    mcp.registerTool(
      "video_review_open",
      {
        description: host === "codex"
          ? "Show a user-selected local video in the chat message for playback and annotation. Check readiness once, then stop to let the user send their draft. Never redirect or submit for them."
          : "Start a human review of a user-selected local video. Use auto unless an external browser was explicitly requested. This only requests a player. Follow display instructions and call video_review_wait to confirm a visible frame. Never submit for the user.",
        inputSchema: {
          file: sidePanel ? videoPath.optional() : videoPath,
          lang: z.enum(["zh", "en"]).default("zh"),
          mode: host === "codex" ? z.enum(["auto", "inline"]).default("inline")
            : z.enum(["auto", "inline", "browser"]).default("auto"),
        },
        _meta: meta,
      },
      async ({ file, lang, mode }, { signal }) => {
        // Manual launches from Antigravity's Plugins menu have no file argument.
        if (!file) return reply({ status: "choose_video" }, "Ask the user which local video to review.");
        const chat = host === "codex";
        if (chat && !canRender) {
          return reply({
            status: "inline_unavailable", playerReady: false,
            display: "This connection lacks interactive chat cards. Explain that annotation is unavailable here. Show a playback-only video embed in the reply when supported. Stop. Never use a browser, terminal or link.",
          });
        }
        // Loaded chat cards use the browser's Blob and no longer reserve a transfer slot.
        const active = [...sessions.values()].filter(({ session }) =>
          session.status() === "pending" && (session.url || !session.surface()));
        if (active.length >= 16)
          throw Error("Review limit reached. Close unused reviews or start a new connection.");
        const finished = Promise.withResolvers();
        const session = await createSession({
          file,
          lang,
          inlineOnly: chat,
          onFinish: () => {
            finished.resolve();
            void session.close();
            setTimeout(() => sessions.delete(session.id), 30 * 60 * 1000).unref();
          },
        });
        if (disconnected || signal.aborted) {
          await session.close();
          throw Error("Review cancelled while opening");
        }
        const { id, name, size, mime, url } = session;
        // Avoid fetching an entire large export over JSON-RPC. The local player
        // streams byte ranges and returns results through the same wait tool.
        const inline = chat || (canRender && mode !== "browser" && size <= 24 * 1024 * 1024);
        const key = inline ? randomUUID() : null;
        sessions.set(id, { session, key, finished: finished.promise, confirmed: false });
        const inApp = !inline && host && mode !== "browser";
        const opened =
          !inline && !inApp && process.env.VIDEO_MARKUP_NO_OPEN !== "1" && (await openBrowser(url));
        if (chat) {
          return {
            ...reply({
              id, mode: "inline", status: "loading", playerReady: false,
              display: "The player belongs in this message. Check video_review_wait once for readiness, then end the turn so the user can annotate and send their draft. Never open a browser, terminal or link.",
            }),
            _meta: { session: { id, name, size, lang, mime }, key, chat: true },
          };
        }
        const data = {
          id,
          status: "pending",
          mode: inline ? "inline" : inApp ? "in_app" : "browser",
          playerReady: false,
          display: "Do not announce success yet. Call video_review_wait now to check for a visible video frame.",
          ...(inApp && {
            display: `Open the exact url in ${panes[host]} now, then confirm a visible frame with video_review_wait. If unavailable, show a clickable private link in this conversation. Never launch an external browser automatically or interact with the review.`,
          }),
          opened,
          ...(!inline && { url }),
        };
        return { ...reply(data), _meta: { session: { id, name, size, lang, mime }, key, url } };
      },
    );
    if (!canRender) return;
    const appOnly = { ui: { visibility: ["app"] } };
    const credentials = { id: sessionId, key: z.string().uuid() };
    registerAppTool(
      mcp,
      "video_review_chunk",
      {
        description: "Read the next video chunk inside the review view.",
        inputSchema: { ...credentials, offset: z.number().int().nonnegative() },
        _meta: appOnly,
      },
      async ({ id, key, offset }) => {
        const bytes = await get(id, key).session.read(offset, 384 * 1024);
        return reply({ bytes: bytes.toString("base64") }, "Video chunk");
      },
    );
    registerAppTool(
      mcp,
      "video_review_ready",
      {
        description: "Report the first visible video frame in the review view.",
        inputSchema: credentials,
        _meta: appOnly,
      },
      async ({ id, key }) => {
        get(id, key).session.inlineReady();
        return reply({ ok: true });
      },
    );
    registerAppTool(
      mcp,
      "video_review_finish",
      {
        description: "Handle an explicit submit or cancel in the review view.",
        inputSchema: { ...credentials, payload: z.record(z.string(), z.unknown()).optional() },
        _meta: appOnly,
      },
      async ({ id, key, payload }) => {
        const { session } = get(id, key);
        if (payload) await session.submit(payload);
        else await session.cancel();
        return reply({ status: session.status() });
      },
    );
  };
  mcp.registerTool(
    "video_review_wait",
    {
      description:
        "In ChatGPT / Codex check once, then end the turn. For other clients: confirm the player first. On needs_display, stop polling and follow display instructions. Only repeat while pending with playerReady. Submitted notes include paths to local screenshots. Use video_review_image to view a screenshot by index.",
      inputSchema: { id: sessionId, timeoutMs: z.number().int().min(0).max(25000).default(20000) },
      annotations: { readOnlyHint: true },
    },
    async ({ id, timeoutMs }, extra) => {
      const entry = get(id);
      const { session, finished } = entry;
      // The host can advertise Apps and still fail to mount its sandbox.
      // Return the first confirmation immediately, even if it preceded this call.
      const confirming = !entry.confirmed;
      if (session.status() === "pending" && timeoutMs) {
        const timer = new AbortController();
        try {
          await Promise.race([
            finished,
            ...(confirming ? [session.whenReady] : []),
            delay(confirming ? Math.min(timeoutMs, 6000) : timeoutMs, null, {
              signal: AbortSignal.any([timer.signal, extra.signal]),
            }),
          ]);
        } finally {
          timer.abort();
        }
      }
      const result = session.result();
      if (!result && session.status() === "pending") {
        const surface = session.surface();
        if (!session.url) {
          if (!surface) return reply({
            id, status: "inline_unconfirmed", playerReady: false,
            display: "The chat player has not confirmed a visible frame. Stop here. Do not poll, open a side panel, provide URLs, or ask for terminal commands. The card can still finish loading.",
          });
          entry.confirmed = true;
          return reply({
            id, status: "inline_ready", playerReady: true, surface,
            display: "End this turn now. Leave the player in the message and let the user send the draft. Do not poll.",
          });
        }
        if (!surface) {
          const url = session.url;
          const label = session.lang === "zh" ? "打开批注播放器" : "Open review player";
          const display = `No visible frame confirmed. Stop polling. Open this same review in ${panes[host] ?? "a visible in-app browser"} once if not already attempted. If blocked or still unconfirmed, show [${label}](${url}) in this conversation and stop. Never open a second review or launch an external browser.`;
          return reply({ id, status: "needs_display", playerReady: false, url, display });
        }
        entry.confirmed = true;
        return reply({ id, status: "pending", playerReady: true, surface });
      }
      if (!result) return reply({ id, status: session.status() });
      const { prompt, video, images, jsonPath, markdownPath, marks } = result;
      return reply({
        id,
        status: "submitted",
        prompt,
        video,
        images,
        jsonPath,
        markdownPath,
        marks: marks.map(({ time, end, note, images }) => ({ time, end, note, images })),
      });
    },
  );
  mcp.registerTool(
    "video_review_image",
    {
      description: "Read one submitted screenshot by zero-based index in the review's images list.",
      inputSchema: { id: sessionId, index: z.number().int().nonnegative() },
      annotations: { readOnlyHint: true },
    },
    async ({ id, index }) => {
      const path = get(id).session.result()?.images[index];
      if (!path) throw Error("No submitted screenshot at that index");
      const data = await readFile(path, "base64");
      // A default stdio client closes on a message over 10 MiB.
      if (data.length > 8 * 1024 * 1024) return reply({ path }, "Read the large screenshot locally: " + path);
      return { content: [{ type: "image", mimeType: "image/png", data }] };
    },
  );
  mcp.registerTool(
    "video_review_cancel",
    {
      description: "Cancel a pending review only at the user's request.",
      inputSchema: { id: sessionId },
    },
    async ({ id }) => {
      const { session } = get(id);
      await session.cancel();
      return reply({ id, status: session.status() });
    },
  );
  mcp.server.onclose = () => {
    disconnected = true;
    for (const { session } of sessions.values()) void session.close();
    sessions.clear();
  };
  process.stdin.once("end", () => void mcp.close());
  // Match the local review payload limit plus room for the JSON-RPC envelope.
  await mcp.connect(
    new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 97 * 1024 * 1024 }),
  );
}
