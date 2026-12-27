import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { activate } from "./extension.cjs";

function fakeEditor(choice) {
  const seen = { responses: [], closes: 0 };
  const webview = {
    cspSource: "https://*.vscode-cdn.net",
    asWebviewUri: () => "https://file.test/test.mp4",
    onDidReceiveMessage: listener => { seen.message = listener; },
    postMessage: data => seen.responses.push(data),
  };
  const vscode = {
    env: { language: "en", clipboard: { writeText: text => { seen.clipboard = text; } } },
    Uri: { file: path => ({ scheme: "file", fsPath: path }) }, ViewColumn: { Active: 1 },
    commands: { registerCommand: (id, run) => { seen.run = run; } },
    lm: { registerMcpServerDefinitionProvider: (id, provider) => { seen.provider = provider; } },
    McpStdioServerDefinition: class { constructor(label, command, args) { this.args = args; } },
    window: {
      createWebviewPanel: () => ({ webview, onDidDispose: fn => { seen.dispose = fn; } }),
      showErrorMessage: message => { seen.error = message; },
      showInformationMessage: () => choice,
    },
  };
  const context = {
    extension: { packageJSON: { version: "0.2.0" } }, subscriptions: [],
    asAbsolutePath: file => file === "dist/review/index.html"
      ? join(import.meta.dirname, "../../index.html") : file,
  };
  activate(context, vscode, async () => ({
    id: "1", name: "</script>.mp4", size: 512, lang: "en", url: "http://private.test",
    async submit(payload) {
      if (!payload) throw new Error("Missing marks");
      return { prompt: payload.prompt, images: ["1.png"], markdownPath: "review.md", video: "test.mp4" };
    },
    async cancel() { seen.cancelled = true; },
    async close() { seen.closes++; },
  }));
  return { seen, webview, uri: vscode.Uri.file("/test.mp4") };
}

test("review uses the local media URI and keeps clipboard writes opt-in", async () => {
  const { seen, webview, uri } = fakeEditor();
  await seen.run(uri);
  assert.match(webview.html, /window\.__VM_HOST__/);
  assert.match(webview.html, /script-src 'nonce-/);
  assert.match(webview.html, /media-src blob: https:\/\/\*\.vscode-cdn\.net/);
  assert.match(webview.html, /https:\/\/file.test\/test.mp4/);
  assert.doesNotMatch(webview.html, /private.test|<\/script>\.mp4/);
  await seen.message({ type: "submit", payload: { prompt: "Crop" } });
  assert.deepEqual(seen.responses, [{ type: "done" }]);
  assert.equal(seen.clipboard, undefined);
  assert.deepEqual(seen.provider.provideMcpServerDefinitions()[0].args, ["runtime/cli.mjs", "mcp"]);
});

test("save can retry and duplicate submissions are ignored", async () => {
  const { seen, uri } = fakeEditor("Copy for Copilot");
  await seen.run(uri);
  await seen.message({ type: "submit" });
  assert.equal(seen.responses[0].type, "error");
  assert.equal(seen.closes, 0);
  const send = () => seen.message({ type: "submit", payload: { prompt: "Crop" } });
  await Promise.all([send(), send()]);
  assert.equal(seen.closes, 1);
  assert.equal(seen.clipboard, "Crop\n\ntest.mp4\nreview.md\n1.png");
});

test("remote URLs are rejected and cancellation never shares notes", async () => {
  const { seen, uri } = fakeEditor("Copy for Copilot");
  await seen.run({ scheme: "https" });
  assert.match(seen.error, /local video/);
  assert.equal(seen.message, undefined);
  await seen.run(uri);
  await seen.message({ type: "cancel" });
  assert.equal(seen.cancelled, true);
  assert.equal(seen.closes, 1);
  assert.equal(seen.clipboard, undefined);
});

test("closing a tab releases the session and ignores later messages", async () => {
  const { seen, uri } = fakeEditor("Copy for Copilot");
  await seen.run(uri);
  seen.dispose();
  await seen.message({ type: "submit", payload: { prompt: "Crop" } });
  assert.equal(seen.closes, 1);
  assert.equal(seen.clipboard, undefined);
});
