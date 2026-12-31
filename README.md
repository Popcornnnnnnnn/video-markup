**简体中文** · [English](README.en.md)

# video-markup

**边看视频，边告诉 Agent 哪里要改。** 框住一个区域、批注整帧或选一段时间，播放器会把修改意见、时间和截图整理在一起。

- **[T3 Code 增强插件](integrations/t3-code/README.zh-CN.md)** · 在聊天里直接标，批注实时写进草稿，看完一起发。
- **[ChatGPT 桌面版 / Codex](integrations/harnesses/README.md#codex)** · 在支持 MCP Apps 的本地对话中说「用 video-markup 在消息里显示刚生成的视频」。在消息中的画面拖框，输入意见，按回车继续播放。支持草稿附件时，文字和截图一起进入输入框，撤销时一起移除。由你发送。
- **[Claude Code、Antigravity](integrations/harnesses/README.md)** · 安装后在新对话里说「打开刚生成的视频，我要批注」。优先在应用内批注，终端会给出本机链接。点「核对」看看文字和截图，再点「提交批注」交给当前 Agent。
- **[VS Code / Copilot](integrations/vscode/README.md)** · 右键视频选「批注视频」，保存后可复制给 Copilot。也能从支持 MCP 的对话发起。
- **[其他 Agent](integrations/harnesses/README.md#cli--mcp)** · 用通用命令行或 MCP 接入。

以下动图演示的是 T3 Code 版。[在线练习](https://popcornnnnnnnn.github.io/video-markup/?lang=zh) · [观看 30 秒录屏](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-zh.mp4)

## 框住想改的地方，松手就写

点开聊天里的视频，直接拖框。松手后光标自动就位，按 **Enter** 继续播放，消息还在草稿里。

![框住太阳，输入「把太阳缩小一点」，按回车继续看](docs/guide/box-zh.gif)

## 想改整幅画面，就批注这一帧

暂停，点左上角的「批注此帧」，直接写「天空再暖一点」。

![批注整帧](docs/guide/frame-zh.gif)

## 想改一段，就拖进度条

点「选片段」，在进度条上从起点拖到终点。也可以直接按住 **Shift** 拖进度条。

![拖选帆船需要减速的时间段](docs/guide/clip-zh.gif)

## 看完，回到对话框

关掉播放器，三条意见都在草稿里。可以继续改，也可以直接发送。

![回到草稿查看局部、整帧和片段批注](docs/guide/draft-zh.gif)

## 更多操作 · 点开看动图

### 画面上怎么标

<details>
<summary>手绘圈选</summary>

按住 **Shift** 在画面上拖动，圈出不规则的区域。

![手绘圈选](docs/guide/pen-zh.gif)

</details>

<details>
<summary>同一帧写多条意见</summary>

框完太阳，再框帆船。点哪个框就改哪条意见，同一帧共用一张截图。

![同一帧写多条意见](docs/guide/multi-zh.gif)

</details>

<details>
<summary>全屏批注</summary>

点全屏按钮或按 **F**，照常拖框、写意见，按 **Esc** 退出全屏。

![全屏批注](docs/guide/fullscreen-zh.gif)

</details>

### 怎么调整标记

<details>
<summary>移动选框</summary>

按住框内任意位置，把框拖到目标上。

![移动选框](docs/guide/move-zh.gif)

</details>

<details>
<summary>缩放选框</summary>

拖动角上的控制点，调整选框大小。

![缩放选框](docs/guide/resize-zh.gif)

</details>

<details>
<summary>撤销和重做</summary>

退出文字输入后，按 **⌘ Z** 撤销，加按 **Shift** 重做。也可以用鼠标后退键和前进键。Windows 和 Linux 用 **Ctrl** 替代 **⌘**。

![撤销和重做](docs/guide/undo-zh.gif)

> 编辑过文字后，撤销会优先恢复文字。撤掉最后一条批注时，草稿行和截图也会消失。只剩原视频时，重做可恢复批注、文字和截图。

</details>

<details>
<summary>把批注移到相邻帧</summary>

选中单帧批注，退出文字输入，按 **Option / Alt + ← 或 →**。留意下方时间戳的变化。

![把批注移到相邻帧](docs/guide/nudge-zh.gif)

</details>

### 怎么看得更仔细

<details>
<summary>逐帧查看</summary>

暂停后按 **←** 或 **→**。按住 **Shift** 每次跳约 0.25 秒。读不到视频索引时，播放器会估算帧间隔。

![逐帧查看](docs/guide/step-zh.gif)

</details>

<details>
<summary>切换播放速度</summary>

点进度条右边的 **1×**，继续点可循环切换倍速。

![切换播放速度](docs/guide/speed-zh.gif)

</details>

<details>
<summary>悬停预览</summary>

把鼠标移到进度条的红点或红条上，先看缩略图和意见。

![悬停预览](docs/guide/hover-zh.gif)

</details>

<details>
<summary>跳到上一处或下一处</summary>

点批注序号两侧的箭头，逐条回看。

![跳到上一处或下一处](docs/guide/stepper-zh.gif)

</details>

### 发送前怎么检查

<details>
<summary>从草稿跳回原画面</summary>

点草稿上方的时间戳，就能回到对应画面继续改。请保留原视频。

![从草稿跳回原画面](docs/guide/jump-zh.gif)

</details>

<details>
<summary>核对 Agent 会收到什么</summary>

点「核对」，查看时间、区域坐标和截图。片段会带上首、中、尾三张图。

![核对 Agent 会收到什么](docs/guide/review-zh.gif)

</details>

<details>
<summary>放大截图</summary>

点核对区的缩略图看大图，按 **Esc** 返回。

![放大截图](docs/guide/zoom-zh.gif)

</details>

<details>
<summary>删除一条批注</summary>

点核对区该行末尾的 **×**，对应文字和截图一起移除，原视频保留。

![删除一条批注](docs/guide/remove-zh.gif)

</details>

<details>
<summary>一次发送全部意见</summary>

等截图同步完成，点对话框的发送按钮。截图失败时，点「重试」或移除该条。

![一次发送全部意见](docs/guide/send-zh.gif)

</details>

演示使用真实插件和模拟对话。[在线练习](https://popcornnnnnnnn.github.io/video-markup/?lang=zh)也只模拟发送。

<details>
<summary>安装、独立组件和本地开发</summary>

## 安装到 T3 Code

这是社区维护的 Custom Frontend 插件。请先查看[兼容版本、构建及还原步骤](integrations/t3-code/README.zh-CN.md)。在本仓库根目录运行以下命令，安装器会检查冲突并应用补丁。

```bash
./integrations/t3-code/install.sh --check /path/to/t3code
./integrations/t3-code/install.sh /path/to/t3code
```

## 独立 React / Web 组件用法

独立组件可选传入每份草稿、每个视频唯一的 `persistenceKey` 开启本地恢复。示例中的 `onSyncPromptLine` 保留完整坐标。附件回调返回 `false` 或拒绝 Promise 表示同步失败。在线演示只模拟发送。

```tsx
import { VideoMarkupPlayer, VideoMarkupStore, syncPromptLine } from "video-markup";

const store = new VideoMarkupStore();

<VideoMarkupPlayer
  src="/demo.mp4"
  name="demo.mp4"
  locale="zh"
  store={store}
  adapter={{
    onUpsertImage: (imageId, pngFile, mark) => {
      // 原位新增或替换输入框草稿图片
    },
    onRemoveImage: (imageId) => {
      // 撤销清空或删除时同步移除
    },
    onSyncPromptLine: (update) => {
      // 单行锚点同步：仅改对应行，保留用户手动编辑的其他行
      setPrompt((p) => syncPromptLine(p, update));
    },
  }}
/>
```

## 本地开发与交互演示

```bash
pnpm install
pnpm dev        # 启动交互式 Demo（含模拟 T3 Code 实时双向草稿同步）
pnpm typecheck  # 严格 TypeScript 类型检查
pnpm test       # 单元测试
pnpm build      # 构建 Demo 与库声明文件
pnpm verify     # Headless Chromium 多状态/中英/深浅/桌面+移动端与交互自检
```

</details>

[MIT](LICENSE)

友情链接 · [LINUX DO](https://linux.do/)
