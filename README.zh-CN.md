[English](README.md) · **简体中文**

# video-markup

**[T3 Code](https://github.com/pingdotgg/t3code) 视频框选批注增强插件**：看视频时直接在画面上随手拖框或自由画笔标注，彻底去掉 PS 式复杂工具栏和弹窗切换，自动生成多框编号与百分比坐标，并实时双向同步进聊天对话框。

同时提供零依赖核心库 + 独立 React 组件（`VideoMarkupPlayer`），可直接集成到任意 Web / AI 应用。

**[在线交互演示（GitHub Pages）→](https://popcornnnnnnnn.github.io/video-markup/)**

![video-markup 实时演示预览](docs/preview.png)

## 设计理念与核心能力

看 AI 生成的视频（9:16 竖屏短视频、录屏演示、动画成片）时，不需要切到「截图编辑器」模式，一切都在播放器内无缝完成：

| 操作 / 特性 | 效果 |
| --- | --- |
| **单击画面** | 永远是原生播放 / 暂停，绝不误触 |
| **按住拖动（> 6px）** | 自动定格在**按下那一刻**的帧，直接框出带对比描边与半透明高亮的醒目红框 |
| **`Shift + 拖动`（零按钮自由画笔）** | 无需任何额外工具栏，按住 Shift 即可平滑手绘圈出不规则区域 |
| **同帧多框自动编号（`1` / `2` / `3`）** | 同一帧画 2 个及以上区域时自动绘制清晰红底白字圆标，并输出对应的 `(#1 14%,22%→46%,62%; #2 56%,56%→88%,84%)` 百分比坐标给 AI |
| **草稿双向同步** | 在输入框删掉某张同步截图会立刻消除视频上的对应红点；清空或发送后视频状态干净复位 |
| **单行锚点文本同步** | 仅原地更新/增删变动的那一行，绝不覆盖你在对话框里手动修改的其他行 |
| **鼠标侧边返回键 / `⌘Z` / `Ctrl+Z`** | 逐笔撤销。撤掉某帧最后一笔时，同步删除对应的截图和评论。撤掉视频的最后一处批注后，T3 Code 还会清除单独占一行的文件名，保留原视频附件和正文里的引用。 |
| **暂停时按 `←` / `→`（`Shift + ←/→`）** | 即时画面微调（`1/30s` / 按住 Shift 为 `0.25s`），120ms 防抖静默重抓帧，连按不卡顿不竞态 |
| **`‹ 1/3 ›` 长视频标记切换** | 长视频密集标记时通过紧凑前后键精准跳转 |
| **`F` 全屏 / 放大模式（底部字幕零盲区）** | 隐藏原生覆盖式控件，框选热区扩展至 100% 全画面（底部字幕区域也能直接框选），并在视频正下方提供深色细条控制栏（播放/暂停、带红点的进度拖动条、时间、静音、`1×–2×` 倍速切换、全屏） |

每次画完或改完备注都会**后台实时原位同步**到当前对话框草稿（带左上角时间码水印的标注 PNG + 按时间排序的 `[clip.mp4 @ 00:01.24s] (#1 ...; #2 ...) ...` 说明），没有多余的「保存/放入草稿」按钮，看完视频直接关掉即可发送。

## 作为 T3 Code 增强插件安装

完整接入步骤见 [`integrations/t3-code/README.md`](integrations/t3-code/README.md)。

```bash
chmod +x integrations/t3-code/install.sh
./integrations/t3-code/install.sh /path/to/t3code
```

按 `integrations/t3-code/README.md` 中的 4 处轻量挂载完成构建后，在 T3 Code 桌面端点击 **View → Use Custom Frontend…** 指向 `apps/web/dist` 即可生效（随时可通过 **View → Restore Bundled Frontend** 还原官方前端）。

- 同时支持**聊天内嵌视频**、**大图预览窗**与**真全屏**，三处标记状态完全共享。
- 自动订阅 `useComposerDraftStore`，实现与 T3 Code 草稿的实时双向同步。
- 内置跨域资产帧抓取（`crossOrigin="anonymous"` + CORS/Blob 兜底），解决 `t3code://app` 到本机 `127.0.0.1` 的画布跨域限制。
- 纯净开源实现，不含任何私有环境 ID 或外部依赖。

## 独立 React / Web 组件用法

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
