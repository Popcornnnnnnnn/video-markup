const { randomBytes } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const { dirname } = require("node:path");

function webviewHtml(html, webview, uri, { id, name, size, mime, lang }) {
  const src = webview.asWebviewUri(uri).toString();
  const host = JSON.stringify({ session: { id, name, size, mime, lang }, src }).replaceAll("<", "\\u003c");
  const nonce = randomBytes(20).toString("hex");
  // VS Code's file+ resource host is invalid as a literal CSP hostname.
  const media = webview.cspSource;
  const policy = [
    "default-src 'none'", "img-src blob: data:", "style-src 'unsafe-inline'",
    "script-src 'nonce-" + nonce + "'", "media-src blob: " + media, "connect-src " + media,
  ].join("; ");
  const bootstrap = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
    '<script nonce="' + nonce + '">window.__VM_HOST__=' + host + ';</script>';
  return html.replace(/<script(?=[\s>])/i, '<script nonce="' + nonce + '"')
    .replace(/<head>/i, () => "<head>" + bootstrap);
}

async function share(vscode, result, zh) {
  const copy = zh ? "复制给 Copilot" : "Copy for Copilot";
  const inspect = zh ? "查看批注" : "View notes";
  const action = await vscode.window.showInformationMessage(
    zh ? "批注已保存。可复制意见和截图路径，再粘贴到聊天框。" :
      "Saved. Copy the notes and screenshot paths, then paste them into chat.",
    copy, inspect,
  );
  if (action === copy) {
    await vscode.env.clipboard.writeText([
      result.prompt, "", result.video, result.markdownPath, ...result.images,
    ].join("\n"));
  } else if (action === inspect) {
    await vscode.window.showTextDocument(vscode.Uri.file(result.markdownPath));
  }
}

async function review(vscode, context, createSession, uri) {
  const zh = vscode.env.language.startsWith("zh");
  if (!uri) {
    const files = await vscode.window.showOpenDialog({
      canSelectMany: false, canSelectFolders: false, canSelectFiles: true,
      filters: { [zh ? "视频" : "Video"]: ["mp4", "m4v", "mov", "webm", "mkv", "ogv"] },
    });
    uri = files?.[0];
  }
  if (!uri) return;
  if (uri.scheme !== "file") throw new Error(zh ? "请选择本机上的视频。" : "Choose a local video.");
  const html = await readFile(context.asAbsolutePath("dist/review/index.html"), "utf8");
  const session = await createSession({ file: uri.fsPath, lang: zh ? "zh" : "en", editorPanel: true });
  let panel;
  try {
    panel = vscode.window.createWebviewPanel("videoMarkup.review", session.name, vscode.ViewColumn.Active, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.file(dirname(uri.fsPath))],
    });
    let busy = false;
    let disposed = false;
    panel.onDidDispose(() => {
      disposed = true;
      if (!busy) void session.close();
    });
    panel.webview.onDidReceiveMessage(async message => {
      if (busy || disposed || !["submit", "cancel"].includes(message?.type)) return;
      busy = true;
      let result;
      try {
        if (message.type === "submit") result = await session.submit(message.payload);
        else await session.cancel();
      } catch (error) {
        busy = false;
        if (disposed) await session.close();
        else await panel.webview.postMessage({ type: "error", message: error.message });
        return;
      }
      await session.close();
      if (!disposed) await panel.webview.postMessage({ type: "done" });
      if (result) {
        await share(vscode, result, zh).catch(error => vscode.window.showErrorMessage(error.message));
      }
    });
    panel.webview.html = webviewHtml(html, panel.webview, uri, session);
  } catch (error) {
    if (panel) panel.dispose();
    else await session.close();
    throw error;
  }
}

function activate(context, vscode = require("vscode"), createSession = async options => {
  const runtime = await import("./runtime/session.mjs");
  return runtime.createSession(options);
}) {
  context.subscriptions.push(vscode.commands.registerCommand("videoMarkup.review", uri =>
    review(vscode, context, createSession, uri).catch(error => vscode.window.showErrorMessage(error.message))
  ));
  if (vscode.lm?.registerMcpServerDefinitionProvider) {
    context.subscriptions.push(vscode.lm.registerMcpServerDefinitionProvider("videoMarkup.reviews", {
      provideMcpServerDefinitions() {
        return [new vscode.McpStdioServerDefinition(
          "Video Markup", "node", [context.asAbsolutePath("runtime/cli.mjs"), "mcp"],
          {}, context.extension.packageJSON.version,
        )];
      },
    }));
  }
}

module.exports = { activate };
