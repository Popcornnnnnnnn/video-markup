# T3 Code 视频批注增强插件

[English](README.md)

看视频时，直接拖动画面框选。视频会暂停，当前对话的草稿里会多一行带时间戳的批注和一张标记截图。松手就能在框旁打字，按 Enter 继续观看。最后由你发送。

这是适用于 T3 Code 桌面版的社区增强插件，通过 **Custom Frontend** 加载。安装需要用源码构建前端，服务端无需改动。补丁适配 [T3 Code v0.1.18-nightly.20261225.6774](https://github.com/pingdotgg/t3code/tree/v0.1.18-nightly.20261225.6774)（`b601fc0`），其他版本可能需要手动调整。

## 安装

准备一份上述版本的干净 T3 Code 源码，使用项目指定的 Node 和 pnpm 版本。在 video-markup 仓库根目录运行以下命令，先把第一行换成 T3 Code 源码目录。

```bash
T3=/path/to/t3code
./integrations/t3-code/install.sh --check "$T3"
./integrations/t3-code/install.sh "$T3"
cd "$T3"
git status --short -- apps/web/src
git diff -- apps/web/src
pnpm install --frozen-lockfile
cd apps/web
T3CODE_WEB_SOURCEMAP=0 VITE_RELEASE_CHANNEL=nightly pnpm run build
```

预检只检查补丁能否应用以及是否存在同名文件冲突。安装时，脚本会应用 [host.patch](host.patch)，再把[插件源码](src/)复制到 `apps/web/src/plugins/video-markup/`。这些新增文件最初显示为未跟踪。相同版本可以重复安装。如果已有自定义改动或旧版插件，请先保存，再换一份干净源码安装，或手动合并补丁。

检查改动后，在 T3 Code 桌面版选择 **View → Use Custom Frontend…**，选中构建生成的 `apps/web/dist/`，再点 **Trust and Use**。要切回内置版，选择 **View → Restore Bundled Frontend**。切回后源码改动和本地数据会保留。

## 边看边批注

| 操作 | 用法 |
| --- | --- |
| 暂停或播放 | 单击画面或按空格。 |
| 评论整帧 | 暂停后点「批注此帧」，直接写意见。 |
| 标记区域 | 拖动画面即可框选。拖动已有的框可以移动它，拖动控制点可以调整大小。按住 Shift 拖动画面可以手绘。 |
| 同一帧分别写多条批注 | 单击对应区域，输入框会出现在选区旁边，空间不足时移到画面下方。整帧与局部意见共用一张截图。 |
| 标记一段视频 | 点「选片段」后在进度条上拖动，也可以按住 Shift 拖动。一个片段会占用三个图片名额，分别截取开头、中间和结尾。 |
| 回看某一处 | 单击输入区的时间戳或时间轴上的标记。 |
| 逐帧查看 | 暂停后按 ← 或 →。按住 Shift 每次移动 0.25 秒，按住 Alt/Option 可把选中的单帧标记一起移动。 |
| 撤销或重做 | 在播放器内按 Ctrl/⌘ Z 或 Ctrl/⌘ Shift Z。鼠标支持时也可用后退键和前进键。新建后没打字时可直接撤销标记。编辑过文字后，撤销优先恢复文字。 |
| 全屏批注 | 点播放器的全屏按钮或按 F。按 Esc 退出全屏。 |

可以在同一帧框两处，连续撤销两次试试。第一次撤销会保留另一处标记。第二次撤销会同时移除对应的批注行、截图和时间戳，保留原视频和其他草稿文字。

## 草稿与发送

- 点「核对」可查看发送时的批注文字和截图，点文字跳回画面，点缩略图放大，点 × 移除这条批注。也可以跳过核对，直接用原来的发送按钮。
- 批注按视频分组。草稿里只显示简短的批注行，发送时会补充区域的百分比坐标或片段的三帧说明。手动改写时，请保留行首的 `[@ 时间]` 或 `[文件名 @ 时间]`，以便插件识别。
- 等截图准备好再发送。若截图添加失败，可以点**重试**或删除这条批注。图片数量和大小仍受 T3 Code 的附件限制。
- 插件会按草稿和视频把可编辑的标记和截图保存在本地 IndexedDB 中。要跳回对应画面，需要能访问原视频。撤销历史仅保留在内存中。如果本地保存失败，插件会提醒你刷新后可能无法继续编辑。
- 逐帧查看优先使用可读取的视频索引，其他情况下会估算帧间隔。部分跨域视频可以播放，但会限制截图。

## 接入方式

[host.patch](host.patch) 把播放器接入消息和放大预览，传递播放位置和草稿附件标识，并在撤销后刷新时保留原视频卡片。补丁也接入了批注列表、存储空间不足时的恢复逻辑和发送前检查。插件沿用 T3 Code 的样式和依赖。上游代码遵循 [T3 Code 许可证](T3-CODE-LICENSE)。

要关闭播放器批注手势，在前端 DevTools 中执行 `localStorage.setItem("t3-video-markup-enabled", "false")` 后刷新。删除这个键并刷新即可重新启用。这个开关会保留草稿和发送相关功能。

### 验证安装

在开发用的 T3 Code 源码中，可以把[浏览器测试](tests/)复制到已安装的插件目录，验证草稿恢复、撤销和发送失败等情况。保留上文的 `T3` 变量，确保 Playwright 可使用 Chromium，然后在插件仓库根目录运行以下命令。

```bash
cp -n integrations/t3-code/tests/*.ts* "$T3/apps/web/src/plugins/video-markup/"
(cd "$T3/apps/web" && pnpm exec vp test run src/plugins/video-markup/)
```
