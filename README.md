**English** · [简体中文](README.zh-CN.md)

# video-markup

**A video review enhancement plugin for [T3 Code](https://github.com/pingdotgg/t3code).** Pause to comment on a frame, drag a box and type next to it, or select a clip. Press Enter to keep watching. Screenshots and comments go into the current chat draft. You decide when to send.

[Try the interactive demo](https://popcornnnnnnnn.github.io/video-markup/) · [Install in T3 Code](integrations/t3-code/README.md)

![Video player with an editable review draft](docs/preview.png)

## Review while watching

| Gesture | Result |
| --- | --- |
| Click or Space | Play or pause. Press F for fullscreen. |
| Pause → Frame | Comment on the entire picture without drawing. |
| Drag on the picture | Type next to the selection as soon as you release. Hold Shift to draw freehand. |
| Drag a box or a handle | Move or resize it. Select different regions on the same frame to edit their notes. |
| ← / → while paused | Inspect adjacent frames. Hold Shift for 0.25-second steps or Option / Alt to move the selected frame mark. |
| Select clip → drag on the timeline, or Shift-drag | Select a clip and attach the start, middle and end frames. |
| Hover a marker or click a draft timestamp | Preview a mark or jump back to the original frame. |
| ⌘ / Ctrl + Z or mouse Back | Undo a mark. Removing the last note or region on a frame also removes its screenshot. Your video stays attached. |
| ⌘ / Ctrl + Shift + Z or mouse Forward | Redo. Undo removes a fresh mark until you start typing. Once you edit the note, undo restores text. |

Drafts show timestamps and notes. Expand the optional preview to check the outgoing notes, coordinates and screenshots. A frame note and its regions share one image. Send with the regular T3 Code button. Retry or remove a failed capture. Editable marks are saved in local IndexedDB. Keep the source video available. Frame stepping uses the video index when supported and estimates cadence otherwise.

## Install in T3 Code

This community plugin uses T3 Code Desktop’s Custom Frontend feature. See the [compatible revision, build and rollback instructions](integrations/t3-code/README.md). From this repository, check for conflicts and apply the plugin.

```bash
./integrations/t3-code/install.sh --check /path/to/t3code
./integrations/t3-code/install.sh /path/to/t3code
```

## Standalone React / Web Usage

Pass a unique `persistenceKey` per draft and video to opt into local restoration. The standalone `onSyncPromptLine` adapter below includes coordinates. Return `false` or reject the attachment promise to report a failed sync. The demo simulates sending locally.

```tsx
import { VideoMarkupPlayer, VideoMarkupStore, syncPromptLine } from "video-markup";

const store = new VideoMarkupStore();

<VideoMarkupPlayer
  src="/demo.mp4"
  name="demo.mp4"
  store={store}
  adapter={{
    onUpsertImage: (imageId, pngFile, mark) => {
      // Attach or replace in-place in your composer
    },
    onRemoveImage: (imageId) => {
      // Remove if undone to empty or deleted
    },
    onSyncPromptLine: (update) => {
      // Per-line anchor sync preserves manual edits to other lines
      setPrompt((p) => syncPromptLine(p, update));
    },
  }}
/>
```

## Development & Interactive Demo

```bash
pnpm install
pnpm dev        # Interactive demo with simulated T3 Code live bidirectional draft sync
pnpm typecheck  # Strict TypeScript check
pnpm test       # Unit tests
pnpm build      # Build demo + library declarations
pnpm verify     # Headless Chromium visual + interactive audit (EN/ZH, light/dark, desktop/mobile)
```

## License

[MIT](LICENSE)
