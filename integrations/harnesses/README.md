# Video Markup

[English](#english)

用本机 Node.js 22 或更高版本。从仓库根目录运行一次构建，然后任选一个客户端安装。请保留构建目录，尤其是隐藏的市场清单。安装后新开一个会话，输入「打开刚生成的视频，我要批注」。框选后直接输入，按 Enter 继续看。

- **ChatGPT 桌面版 / Codex** 在支持 MCP Apps 的本地对话中，点名 video-markup，视频会显示在消息里。拖框写意见，点「核对」看文字和截图。客户端支持图文草稿附件时，批注自动附到当前输入框，撤销同步移除。插件不会替你发送。不支持附件时，在卡片里点「提交批注」，再告诉 Agent「已提交」。
- 超过 96 MiB 或无法传输时，卡片会让你选择原文件。没有交互卡片支持时，只能用客户端原有的视频预览。ChatGPT 插件默认不会打开侧栏、浏览器或本机链接。
- **Antigravity App** 支持 MCP Apps 时，24 MiB 以内的视频在 Video Markup 侧栏打开。较大的视频由 Agent 在内置浏览器里打开，可以直接跳到后半段。
- **Claude Code 桌面版** 优先使用客户端提供的交互视图。没有该视图时，插件会让 Agent 在当前窗口的内置浏览器打开播放器。Claude Code 使用桌面应用 Code 页的 Browser 面板。
- **Claude Code 或 Antigravity 的终端或内置浏览器受限时**，对话里会给出本机链接。可以把完整链接粘贴到同一台电脑的应用内浏览器。只有明确要求外部浏览器时，插件才会唤起系统浏览器。

播放器在可见区域加载出第一帧后，插件才确认打开成功。Claude Code 或 Antigravity 的卡片没显示时，Agent 会尝试在应用内打开同一次批注。若仍未显示，请使用对话里的本机链接。

请保持会话连接，未提交的批注会在一小时后过期。单张截图超过 6 MiB 时会缩小，核对页显示的就是提交版本。每次最多 128 张截图，提交内容总计最多 96 MiB。以下安装命令只在本机生效。

## Build · 构建

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Claude Code

本次会话使用 / Load for one session

```sh
claude --plugin-dir "$PWD/dist/plugins/claude"
```

长期安装 / Install for future sessions

```sh
claude plugin marketplace add "$PWD/dist/plugins"
claude plugin install video-markup@video-markup-local
```

## Codex

```sh
codex plugin marketplace add "$PWD/dist/plugins"
codex plugin add video-markup@video-markup-local
```

## Antigravity

```sh
agy plugin install "$PWD/dist/plugins/antigravity"
```

## English

Use Node.js 22+ on the same machine as the video. From the repository root, build once and choose the install commands above for your client. Keep the generated marketplace directory, including hidden files. In a new session, ask “Open the latest video so I can mark it up.” Draw a box, type a note and press Enter to resume.

- **ChatGPT desktop / Codex** renders a video in the conversation when a local thread supports MCP Apps. Mention video-markup and drag on the video. Review text and screenshots in the card. On hosts with text and image context, edits and undo update draft attachments. You control sending. Otherwise choose **Submit review** in the card and tell the agent you submitted.
- For files over 96 MiB or failed transfers, select the original video in the card. Without interactive cards, only the host’s own playback preview may be available. The ChatGPT plugin defaults to inline only and does not open a side panel or browser.
- **Antigravity App** opens videos up to 24 MiB in the Video Markup side panel when MCP Apps are available. For larger files the agent can stream the review in the built-in browser.
- **Claude Code desktop** uses an embedded view where supported. Otherwise the plugin asks your agent to open the player in the app's built-in browser. In Claude Desktop this is the Browser pane of the Code tab.
- **Claude Code and Antigravity terminal or restricted browser** sessions get a private link. Paste the entire URL into an in-app browser on the same computer. The plugins only launch the system browser on explicit request.

The plugin confirms opening only after a video frame loads in view. In Claude Code or Antigravity, if the chat player fails to appear, the agent can open the same review in an in-app tab. If that fails, use the private link in chat.

Stay connected and submit within one hour. Individual screenshots over 6 MiB are resized before preview. Each submission supports up to 128 screenshots and a total payload of 96 MiB. The commands above install plugins locally.

## Verify · 检查安装

```sh
claude plugin details video-markup
codex plugin list -m video-markup-local --json
agy plugin list --json
```

## Uninstall · 卸载

```sh
claude plugin uninstall video-markup@video-markup-local
claude plugin marketplace remove video-markup-local
codex plugin remove video-markup@video-markup-local
codex plugin marketplace remove video-markup-local
agy plugin uninstall video-markup
```

## CLI / MCP

在构建后的仓库根目录试用。第一条命令使用示例视频，第二条启动供其他客户端连接的 stdio MCP 服务。

Run from a built checkout. The first command opens the sample video. The second starts an MCP server for a local stdio client.

```sh
node runtime/cli.mjs review src/demo/sample.mp4 --lang zh
node runtime/cli.mjs mcp
```

- **CLI** · 可用 `--lang en` 切换为英文，`--no-open` 只打印本机链接，`--out <目录>` 指定保存位置。保持命令运行，提交或取消后从 stdout 读取 JSON。默认保存到 `~/.local/share/video-markup/reviews/<id>/`，包含 Markdown、JSON 和 PNG。取消不生成批注文件。
- **MCP** · 在客户端里将命令设为 `node`，两个参数依次为构建后 `runtime/cli.mjs` 的绝对路径和 `mcp`。未指定 `--host` 的通用 MCP 服务在无法内嵌时默认启动系统浏览器。设置环境变量 `VIDEO_MARKUP_NO_OPEN=1` 可改为只返回链接。可配合 [Skill](../../skills/video-markup/SKILL.md)。会话链接仅限本机使用，请勿分享。提交后 Agent 可以读取意见和截图，使用远程模型时请留意发送内容。

Use `--lang en` for English, `--no-open` for a local link on stderr, or `--out <directory>` for a custom output folder. Keep the process running until stdout returns the submitted or cancelled JSON result. Submitted reviews include Markdown, JSON and PNG files under `~/.local/share/video-markup/reviews/<id>/` by default. Cancelling leaves no review files.

For MCP, configure `node` with the absolute path to the built `runtime/cli.mjs` and `mcp` as separate arguments. Without `--host`, the generic MCP server opens the system browser when it cannot embed the player. Set `VIDEO_MARKUP_NO_OPEN=1` to return just the link instead. The [skill](../../skills/video-markup/SKILL.md) explains how to use the tools. Keep the local link private. The calling agent can read submitted notes and screenshots, which may be sent to its model provider.
