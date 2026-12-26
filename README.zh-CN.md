[English](README.md) · **简体中文**

# video-markup

**[T3 Code](https://github.com/pingdotgg/t3code) 视频批注增强插件**。看到要改的地方，直接拖框，按 Enter 写一句话，再按 Enter 继续播放。批注和截图自动进入当前对话草稿，发出前仍可编辑。

[在线试用](https://popcornnnnnnnn.github.io/video-markup/?lang=zh) · [安装到 T3 Code](integrations/t3-code/README.zh-CN.md)

![播放器与对话草稿](docs/preview.png)

## 边看边批注

| 操作 | 效果 |
| --- | --- |
| 单击画面或按空格 | 播放或暂停。按 F 全屏。 |
| 拖动画面 | 在按下的位置定格并框选。按住 Shift 拖动可手绘。 |
| 拖动已有框或控制点 | 移动或缩放。点选同帧不同区域，可以分别写评论。 |
| 暂停后按 ← / → | 查看相邻帧。按住 Shift 每次跳 0.25 秒，按住 Option / Alt 则移动选中的帧批注。 |
| 按住 Shift 拖动批注进度条 | 选择片段，自动附上首、中、尾三张图。 |
| 悬停时间轴标记或点击草稿时间 | 预览或跳回原画面。 |
| ⌘ / Ctrl + Z，或鼠标后退键 | 逐笔撤销。最后一笔撤回后，对应截图和批注行一起移除，保留原视频。 |
| ⌘ / Ctrl + Shift + Z，或鼠标前进键 | 重做。输入框保留自己的文字撤销快捷键。 |

草稿中显示时间和评论，发送时补上文件名、编号和区域坐标。截图失败可重试或移除。批注保存在本机 IndexedDB，重新打开时仍需能访问原视频。逐帧查看优先使用视频索引，无法读取时按帧率估算。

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
