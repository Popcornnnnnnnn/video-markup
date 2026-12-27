[English](README.md) · **简体中文**

# video-markup

**[T3 Code](https://github.com/pingdotgg/t3code) 视频批注增强插件**。边看视频边提修改意见，截图、时间和文字会自动进入当前对话草稿。看完后，再把所有意见一起发给 Agent。

[在线练习](https://popcornnnnnnnn.github.io/video-markup/?lang=zh) · [观看 30 秒录屏](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-zh.mp4) · [安装到 T3 Code](integrations/t3-code/README.zh-CN.md)

[![在 T3 Code 里框住太阳，输入「把太阳缩小一点」，然后继续播放](docs/guide/box-zh.gif)](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-zh.mp4)

## 跟着做一次

1. **打开视频。** 在 T3 Code 里点开消息中的视频，或把本地视频拖进对话框，点缩略图播放。
2. **拖框，松手就写。** 比如想把太阳缩小，直接在画面上框住太阳。视频会暂停，光标自动进入框旁的输入框。空间不够时，输入框会移到画面下方。
3. **按 Enter 继续看。** 刚才的意见已经在草稿里。接着标下一处，看完关掉播放器，就能看到全部意见。

> 在播放器里，单击是播放或暂停，拖动才是框选。无需先点画笔。批注框里的 Enter 只会继续播放，不会把消息发出去。

## 怎么选最省事？

| 想改什么 | 怎么操作 | 可以这样写 |
| --- | --- | --- |
| 某个具体位置 | 直接拖框。要圈不规则区域，按住 Shift 在画面上拖动 | 把太阳缩小一点。 |
| 整张画面的布局或颜色 | 暂停，鼠标移入画面，点左上角的「批注此帧」 | 天空再暖一点。 |
| 一段动作或转场 | 点「选片段」，再在进度条上从起点拖到终点 | 这段让帆船慢一点。 |

![在进度条上选择片段，红色短条对应要调整的时间范围](docs/guide/clip-zh.png)

片段会带上起止时间和首、中、尾三张截图。如果只有某一帧闪了一下，可以暂停后逐帧找到它，单独批注。

## 看完再发

下面这三条意见一共带了五张截图。框选太阳和批注天空各一张，帆船减速的片段占三张。最后一张带播放图标的是原视频。

![对话草稿里的五张截图、原视频和三行带时间的修改意见](docs/guide/draft-zh.png)

- **核对。** 点草稿上方的「核对」，可以查看即将发送的文字、区域坐标和截图。点缩略图看大图。这一步可以跳过。
- **回看或修改。** 点草稿时间戳跳回画面，点已有的框修改意见。拖动框内区域可以移动框，拖动角上的控制点可以调整大小。同一帧可以写多条意见，共用一张截图。只想改一句话，可以直接编辑草稿，保留行首方括号里的时间信息。
- **删除。** 在核对区点行尾的 × 会移除该处的文字和截图，原视频保留。
- **发送。** 等截图同步完成，再点 T3 Code 原来的发送按钮。截图失败时，点「重试」或移除该处。录屏使用真实插件和模拟对话，在线练习页也只模拟发送。

## 撤销和常用快捷键

刚画完还没打字，按 **⌘ Z**（Windows 和 Linux 用 **Ctrl + Z**）就能撤销。编辑过文字后，即使刚把字清空，撤销也优先恢复文字。想撤掉刚才画的框，等截图同步后按 Esc 离开输入框，再撤销。

撤掉同一帧的最后一条批注时，草稿里的对应行和截图会一起消失。

| 操作 | 快捷方式 |
| --- | --- |
| 播放或暂停 | 空格 |
| 切换全屏 | F。全屏里也能批注 |
| 选片段 | 按住 Shift 在进度条上拖动 |
| 逐帧查看 | 暂停后按 ← 或 →。加按 Shift，每次跳约 0.25 秒 |
| 把批注移到相邻帧 | 选中单帧批注，按住 Option 或 Alt，再按 ← 或 → |
| 撤销、重做 | 鼠标后退键、前进键，或在撤销快捷键上加按 Shift 重做 |

使用播放器快捷键时，先退出文字输入。可编辑的批注保存在本机，回看需要原视频。刷新后撤销历史会清空。读不到视频索引时，逐帧查看会按帧率估算。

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

## 开源协议

[MIT](LICENSE)
