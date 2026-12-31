import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const plugins = resolve(import.meta.dirname, "../../dist/plugins");
const file = resolve(import.meta.dirname, "../../src/demo/sample.mp4");
const json = (path) => JSON.parse(readFileSync(path, "utf8"));

test("local marketplaces point at the bundled plugin folders", () => {
  const claude = json(join(plugins, ".claude-plugin/marketplace.json"));
  const codex = json(join(plugins, ".agents/plugins/marketplace.json"));
  assert.equal(claude.plugins[0].source, "./claude");
  assert.equal(codex.plugins[0].source.path, "./codex");
  for (const catalog of [claude, codex]) {
    assert.equal(catalog.name, "video-markup-local");
    assert.equal(catalog.plugins[0].name, "video-markup");
  }
});

for (const [host, config, variable] of [
  ["claude", ".mcp.json", "CLAUDE_PLUGIN_ROOT"],
  ["codex", "mcp.json", "PLUGIN_ROOT"],
  ["antigravity", "mcp_config.json", "PLUGIN_ROOT"],
]) {
  test(`${host} loads its skill, player and MCP tools outside the checkout`, { timeout: 15000 }, async (t) => {
    // A host installs a copy, with no access to the checkout's node_modules.
    const dir = mkdtempSync(join(tmpdir(), "video review "));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    cpSync(join(plugins, host), dir, { recursive: true });
    const manifest = json(join(dir, host === "claude" ? ".claude-plugin/plugin.json" : "plugin.json"));
    assert.equal(manifest.name, "video-markup");
    assert.match(readFileSync(join(dir, "skills/video-markup/SKILL.md"), "utf8"), /video_review_open/);
    const player = readFileSync(join(dir, "dist/review/index.html"), "utf8");
    assert.match(player, /<script>/);
    const [server] = Object.values(json(join(dir, config)).mcpServers);
    assert.equal(server.command, "node");
    assert.deepEqual(server.args, ["${" + variable + "}/runtime/cli.mjs", "mcp", "--host", host]);
    const args = server.args.map((arg) => arg.replace("${" + variable + "}", dir));
    // Even on a machine with a desktop, an auto review must not launch another app.
    const marker = join(dir, "external");
    for (const executable of ["open", "xdg-open"]) {
      writeFileSync(join(dir, executable), '#!/bin/sh\n: > "$HOME/external"\n', {mode: 0o755});
    }
    const client = new Client({ name: "plugin-test", version: "1.0.0" });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: tmpdir(), env: { HOME: dir, PATH: dir } }));
      const inventory = await client.listTools();
      const names = inventory.tools.map((tool) => tool.name);
      assert.ok(names.includes("video_review_open"));
      assert.ok(names.includes("video_review_wait"));
      assert.ok(names.includes("video_review_image"));
      assert.ok(names.includes("video_review_cancel"));
      const resource = await client.readResource({ uri: "ui://video-markup/review.html" });
      assert.equal(resource.contents[0].text, player);
      const review = (await client.callTool({name:"video_review_open", arguments:{file}})).structuredContent;
      if (host === "codex") {
        assert.equal(review.status, "inline_unavailable");
        assert.ok(!names.includes("video_review_chunk"));
        const blocked = await client.callTool({ name: "video_review_open", arguments: { file, mode: "browser" } });
        assert.equal(blocked.isError, true);
        assert.equal(review.url, undefined);
        assert.equal(existsSync(marker), false);
        return;
      }
      assert.equal(review.mode, "in_app");
      assert.equal(review.opened, false);
      assert.match(review.display, new RegExp(host, "i"));
      assert.equal(existsSync(marker), false);
      assert.equal((await (await fetch(review.url + "session")).json()).id, review.id);
      // A plugin update can remove the previous package while its process still serves a review.
      rmSync(join(dir, "dist/review/index.html"));
      assert.equal((await client.readResource({ uri: resource.contents[0].uri })).contents[0].text, player);
      assert.equal(await (await fetch(review.url)).text(), player);
      await client.callTool({name:"video_review_cancel", arguments:{id:review.id}});
    } finally {
      await client.close();
    }
  });
}

test("a text-only agent receives no draft or images before the user submits", async (t) => {
  const home = mkdtempSync(join(tmpdir(), "video-review-client-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const client = new Client({ name: "text-only", version: "1" });
  const call = (name, args) => client.callTool({ name, arguments: args });
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(plugins, "claude/runtime/cli.mjs"), "mcp", "--host", "claude"],
      env: { HOME: home, USERPROFILE: home, VIDEO_MARKUP_NO_OPEN: "1" },
    }));
    const { tools } = await client.listTools();
    assert.ok(!tools.some(tool => ["video_review_chunk", "video_review_ready", "video_review_finish"].includes(tool.name)));
    const { id, url, mode } = (await call("video_review_open", { file })).structuredContent;
    assert.equal(mode, "in_app");
    const unseen = (await call("video_review_wait", { id, timeoutMs: 0 })).structuredContent;
    assert.equal(unseen.status, "needs_display");
    assert.equal(unseen.playerReady, false);
    assert.equal(unseen.url, url);
    assert.equal((await call("video_review_image", { id, index: 0 })).isError, true);
    const waiting = call("video_review_wait", { id, timeoutMs: 5000 });
    const res = await fetch(url + "submit", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Warm up the sky", marks: [] }),
    });
    assert.equal(res.status, 200);
    const result = (await waiting).structuredContent;
    assert.equal(result.status, "submitted");
    assert.equal(result.prompt, "Warm up the sky");
    const next = (await call("video_review_open", { file })).structuredContent;
    assert.notEqual(next.id, id);
    await call("video_review_cancel", { id: next.id });
    assert.deepEqual((await call("video_review_wait", { id: next.id })).structuredContent,
      { id: next.id, status: "cancelled" });
  } finally {
    await client.close();
  }
});


test("Antigravity handles manual launches and streams large reviews in the built-in browser", async t => {
  const home = mkdtempSync(join(tmpdir(), "video-panel-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const longVideo = join(home, "long.mp4");
  cpSync(file, longVideo);
  truncateSync(longVideo, 24 * 1024 * 1024 + 1);
  const client = new Client({ name: "antigravity-test", version: "1" }, {
    capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } },
  });
  const call = async args => (await client.callTool({ name: "video_review_open", arguments: args })).structuredContent;
  try {
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(plugins, "antigravity/runtime/cli.mjs"), "mcp", "--host", "antigravity"],
      env: { HOME: home, PATH: home },
    }));
    assert.equal((await call({})).status, "choose_video");
    const review = await call({ file: longVideo });
    assert.equal(review.mode, "in_app");
    assert.equal(review.opened, false);
    const response = await fetch(review.url+"video", { headers: { range: "bytes=0-63" } });
    assert.equal(response.status, 206);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), readFileSync(file).subarray(0,64));
    await client.callTool({name:"video_review_cancel", arguments:{id:review.id}});
  } finally {
    await client.close();
  }
});
