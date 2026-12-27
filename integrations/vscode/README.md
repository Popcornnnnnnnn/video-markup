# Video Markup · VS Code / Copilot

## 在 VS Code 里批注

使用桌面版 VS Code 1.105 或更新版本，在受信任的本机工作区中打开扩展视图，选择「从 VSIX 安装」，选中 `video-markup.vsix`。

1. 在资源管理器里右键视频，选择「批注视频」。也可以在命令面板搜索 **Video Markup**。
2. 拖框写意见，按 Enter 继续播放。点提交后，批注、时间和截图保存在本机。
3. 在 VS Code 通知中点「查看批注」检查 Markdown，或点「复制给 Copilot」，再粘贴到聊天框。复制内容包括批注和本地文件路径。Agent 读不到这些文件时，手动添加截图。由你决定何时发送。

**从 Copilot 发起。** 请确保 VS Code 能找到 Node.js 22 或更新版本。在支持扩展提供的 MCP 服务的客户端中，启用 Video Markup 工具，再让 Copilot 打开指定视频并等待结果。这条路径通过 MCP 向调用方返回提交后的意见。可用性取决于 Copilot 会话及工作区策略。

## Review in VS Code

In a trusted local workspace in desktop VS Code 1.105 or later, choose **Extensions → Install from VSIX…** and select `video-markup.vsix`.

1. Right-click a local video in Explorer and choose **Review Video**, or search for **Video Markup** in the Command Palette.
2. Drag a box, type a note, and press Enter to keep watching. Submit to save locally.
3. Choose **View notes** in the VS Code notification to inspect the Markdown, or choose **Copy for Copilot** and paste into chat. The clipboard contains notes and file paths. Attach the screenshots manually if your agent cannot access those files. Send when ready.

**From Copilot.** With Node.js 22+ on the editor’s PATH, enable the Video Markup tools in a client that supports extension-provided MCP servers. Ask Copilot to open a specific video and wait for the review. This route returns the submitted feedback through MCP. Availability depends on the session and organization policy.

## 本地文件 · Local files

- `~/.local/share/video-markup/reviews/<id>/` — `review.md`, `review.json`, PNG
- 窗口关闭前请先保存。支持的视频编码取决于 VS Code。Save before closing the tab. Codec support depends on the [VS Code webview](https://code.visualstudio.com/api/extension-guides/webview#supported-media-formats).
- 从仓库根目录构建 · Build from the repository root with Node.js 22+ and pnpm

```sh
pnpm install --frozen-lockfile
pnpm build
node scripts/package-vscode.mjs --vsix
code --install-extension dist/video-markup.vsix
```
