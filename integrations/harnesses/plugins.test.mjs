import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const plugins = resolve(import.meta.dirname, "../../dist/plugins");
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
    assert.deepEqual(server.args, ["${" + variable + "}/runtime/cli.mjs", "mcp"]);
    const args = server.args.map((arg) => arg.replace("${" + variable + "}", dir));
    const client = new Client({ name: "plugin-test", version: "1.0.0" });
    try {
      await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: tmpdir() }));
      const inventory = await client.listTools();
      const names = inventory.tools.map((tool) => tool.name);
      assert.ok(names.includes("video_review_open"));
      assert.ok(names.includes("video_review_wait"));
      assert.ok(names.includes("video_review_image"));
      assert.ok(names.includes("video_review_cancel"));
      const resource = await client.readResource({ uri: "ui://video-markup/review.html" });
      assert.equal(resource.contents[0].text, player);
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
      command: process.execPath, args: [join(plugins, "codex/runtime/cli.mjs"), "mcp"],
      env: { HOME: home, USERPROFILE: home, VIDEO_MARKUP_NO_OPEN: "1" },
    }));
    const { tools } = await client.listTools();
    assert.ok(!tools.some(tool => ["video_review_chunk", "video_review_finish"].includes(tool.name)));
    const file = resolve(import.meta.dirname, "../../src/demo/sample.mp4");
    const { id, url, mode } = (await call("video_review_open", { file })).structuredContent;
    assert.equal(mode, "browser");
    assert.deepEqual((await call("video_review_wait", { id, timeoutMs: 0 })).structuredContent,
      { id, status: "pending" });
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
