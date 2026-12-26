[English](README.md) · **简体中文**

# video-markup

**[T3 Code](https://github.com/pingdotgg/t3code) 视频框选批注增强插件**：看视频时直接在画面上随手拖框标注，彻底去掉 PS 式复杂工具栏和弹窗切换，标记帧与精确时间码实时同步进聊天对话框。

同时提供零依赖核心库 + 独立 React 组件（`VideoMarkupPlayer`），可直接集成到任意 Web / AI 应用。

## 设计理念与交互

看 AI 生成的视频（9:16 竖屏短视频、录屏演示、动画成片）时，不需要切到「截图编辑器」模式，一切都在播放器内无缝完成：

| 操作 | 效果 |
| --- | --- |
| **单击画面** | 永远是原生播放 / 暂停，绝不误触 |
| **按住拖动（> 6px）** | 自动定格在**按下那一刻**的帧，直接框出带对比描边与半透明高亮的醒目红框 |
| **同一帧连画多框** | 自动合并为同一处标记并原位更新草稿图，绝不重复塞多张图 |
| **按 `Space` / 单击** | 立刻继续播放；笔迹自然淡出，拖回或点轨道红点时重新浮现 |
| **鼠标左侧返回键 / `⌘Z`** | 拦截 T3 Code 后退并逐笔撤销；撤空当前帧时同步清理草稿中的对应图片和文字 |
| **暂停时按 `←` / `→`** | 保持笔迹不动、画面逐帧微调，修正圈晚 1–2 帧的情况 |
| **按 `F` 或点右上角 `⛶`** | 真容器全屏——画面、框选层与底部极简轨道一起进入全屏，全屏下同样能直接框选 |
| **视频下方极简标记轨** | 只有标过之后才出现（绝不挡竖屏底部字幕），提供可点击红点进度轨与可选单行说明框 |

每次画完或改完备注都会**后台实时原位同步**到当前对话框草稿（带左上角时间码水印的标注 PNG + 按时间排序的 `[clip.mp4 @ 00:02.15s] ...` 说明），没有多余的「保存/放入草稿」按钮，看完视频直接关掉即可发送。

## 作为 T3 Code 增强插件安装

完整接入步骤见 [`integrations/t3-code/README.md`](integrations/t3-code/README.md)。

```bash
chmod +x integrations/t3-code/install.sh
./integrations/t3-code/install.sh /path/to/t3code
```

按 `integrations/t3-code/README.md` 中的 4 处轻量挂载完成构建后，在 T3 Code 桌面端点击 **View → Use Custom Frontend…** 指向 `apps/web/dist` 即可生效（随时可通过 **View → Restore Bundled Frontend** 还原官方前端）。

- 同时支持**聊天内嵌视频**、**大图预览窗**与**真全屏**，三处标记状态完全共享。
- 内置跨域资产帧抓取（`crossOrigin="anonymous"` + CORS/Blob 兜底），解决 `t3code://app` 到本机 `127.0.0.1` 的画布跨域限制。
- 纯净开源实现，不含任何私有环境 ID 或外部依赖。

## 独立 React / Web 组件用法

```tsx
import { VideoMarkupPlayer, VideoMarkupStore, replacePromptBlock } from "video-markup";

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
    onSyncPromptBlock: (nextBlock, prevBlock) => {
      setPrompt((p) => replacePromptBlock(p, prevBlock, nextBlock));
    },
  }}
/>
```

## 本地开发与交互演示

```bash
pnpm install
pnpm dev        # 启动交互式 Demo（含模拟 T3 Code 实时草稿同步）
pnpm typecheck  # 严格 TypeScript 类型检查
pnpm test       # 单元测试
pnpm build      # 构建 Demo 与库声明文件
pnpm verify     # Headless Chromium 多状态/中英/深浅/桌面+移动端视觉自检
```

## 开源协议

[MIT](LICENSE)
