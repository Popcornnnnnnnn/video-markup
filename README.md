**English** · [简体中文](README.zh-CN.md)

# video-markup

**An enhancement plugin for [T3 Code](https://github.com/pingdotgg/t3code)** that lets you box-select regions directly on videos while watching — with zero Photoshop toolbars, zero mode switching, and live draft sync straight into your chat composer.

Also ships as a standalone, framework-light TypeScript core + React component (`VideoMarkupPlayer`) you can drop into any web app.

## Why

Reviewing AI-generated videos (9:16 portrait clips, walkthroughs, screen recordings) shouldn't feel like exporting screenshots into a separate editor. **video-markup** keeps your native watching flow untouched:

| Gesture | Behavior |
| --- | --- |
| **Click on video** | Native play / pause (never hijacked) |
| **Drag (> 6px)** | Freezes at the exact press-down frame and draws a high-contrast coral-red selection box directly on the video |
| **Draw multiple boxes** | Multiple boxes on the same frame merge automatically into a single marked frame |
| **Space / Click** | Resumes playback immediately; strokes fade out cleanly and reappear if you scrub back |
| **Mouse side Back (`button === 3`) / `⌘Z`** | Undoes the last stroke without navigating T3 Code back; undoing the final stroke removes the mark from your draft in place |
| **`←` / `→` while paused on a mark** | Nudges the underlying frame ±1 frame while keeping your drawing in place |
| **`F` or top-right `⛶` icon** | True container fullscreen — video, drawing overlay, and timeline marker rail all work in fullscreen |
| **Below-video micro rail** | Appears only once you mark a frame (never overlaps portrait subtitles), with clickable red timestamp dots and an optional single-line note |

Every stroke and note **syncs live in place** into your composer draft (annotated PNG with top-left timecode badge + chronological `[clip.mp4 @ 00:02.15s] ...` lines). Close the preview whenever you finish watching — your feedback is already waiting in the chat input.

## Install as a T3 Code Enhancement Plugin

See [`integrations/t3-code/README.md`](integrations/t3-code/README.md) for the complete Custom Frontend setup.

```bash
chmod +x integrations/t3-code/install.sh
./integrations/t3-code/install.sh /path/to/t3code
```

Then wire the 4 lightweight hooks listed in `integrations/t3-code/README.md`, build `apps/web`, and load the `dist/` folder via **View → Use Custom Frontend…** in T3 Code Desktop.

- Works on **inline chat videos**, **expanded lightbox previews**, and **true fullscreen** (all three share the exact same marks).
- Handles cross-origin local asset URLs (`t3code://app` → `http://127.0.0.1:<port>/api/assets/...`) via `crossOrigin="anonymous"` plus automatic CORS/blob fallback.
- Contains zero private environment IDs or external dependencies.

## Standalone React / Web Usage

```tsx
import { VideoMarkupPlayer, VideoMarkupStore, replacePromptBlock } from "video-markup";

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
    onSyncPromptBlock: (nextBlock, prevBlock) => {
      setPrompt((p) => replacePromptBlock(p, prevBlock, nextBlock));
    },
  }}
/>
```

## Development & Interactive Demo

```bash
pnpm install
pnpm dev        # Interactive demo with simulated T3 Code live draft sync
pnpm typecheck  # Strict TypeScript check
pnpm test       # Unit tests
pnpm build      # Build demo + library declarations
pnpm verify     # Headless Chromium visual audit (EN/ZH, light/dark, desktop/mobile)
```

## License

[MIT](LICENSE)
