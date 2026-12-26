**English** · [简体中文](README.zh-CN.md)

# video-markup

**An enhancement plugin for [T3 Code](https://github.com/pingdotgg/t3code)** that lets you box-select or freehand-mark regions directly on videos while watching — with zero Photoshop toolbars, zero mode switching, numbered multi-box AI coordinates, and live bidirectional draft sync straight into your chat composer.

Also ships as a standalone, framework-light TypeScript core + React component (`VideoMarkupPlayer`) you can drop into any web app.

**[Try the Live Interactive Demo →](https://popcornnnnnnnn.github.io/video-markup/)**

![video-markup live demo preview](docs/preview.png)

## Why

Reviewing AI-generated videos (9:16 portrait clips, walkthroughs, screen recordings) shouldn't feel like exporting screenshots into a separate editor. **video-markup** keeps your native watching flow untouched:

| Gesture / Feature | Behavior |
| --- | --- |
| **Click on video** | Native play / pause (never hijacked) |
| **Drag (> 6px)** | Freezes at the exact press-down frame and draws a high-contrast coral-red selection box directly on the video |
| **`Shift + Drag` (zero-UI freehand)** | Switches smoothly into a freehand pen with zero extra toolbar buttons |
| **Multi-box auto-numbering (`1`, `2`, `3`)** | Drawing 2+ boxes on the same frame automatically adds crisp numbered badges and outputs matching `(#1 14%,22%→46%,62%; #2 56%,56%→88%,84%)` coordinates for AI |
| **Bidirectional draft sync** | Deleting a synced thumbnail in the composer draft immediately removes its red dot on the video; sending/clearing resets the video cleanly |
| **Per-line anchor prompt sync** | Updates, inserts, or removes only the changed mark's line — manual edits you make to other lines in the composer are never overwritten |
| **Mouse Back / `⌘Z` / `Ctrl+Z`** | Undo one stroke at a time. Removing the last stroke on a frame clears its screenshot and comment. After the last marked frame, T3 Code also removes the standalone filename line and keeps the video attachment and any references in your own text. |
| **`←` / `→` (`Shift + ←/→`) while paused** | Instant visual frame nudge (`1/30s` or `0.25s` with Shift) with 120ms debounced frame re-capture |
| **`‹ 1/3 ›` long-video mark switcher** | Cycle effortlessly through closely spaced marks in long videos |
| **`F` or expanded mode (zero subtitle blind zone)** | Hides native `<video controls>`, expands the gesture surface to 100% full-frame so bottom subtitles are box-selectable, and places a sleek dark slim control bar (play/pause, seek scrub bar with red mark dots, time, mute, `1×–2×` speed cycle, fullscreen) strictly below the video |

Every stroke and note **syncs live in place** into your composer draft (annotated PNG with top-left timecode badge + chronological `[clip.mp4 @ 00:01.24s] (#1 ...; #2 ...) ...` lines). Close the preview whenever you finish watching — your feedback is already waiting in the chat input.

## Install as a T3 Code Enhancement Plugin

See [`integrations/t3-code/README.md`](integrations/t3-code/README.md) for the complete Custom Frontend setup.

```bash
chmod +x integrations/t3-code/install.sh
./integrations/t3-code/install.sh /path/to/t3code
```

Then wire the 4 lightweight hooks listed in `integrations/t3-code/README.md`, build `apps/web`, and load the `dist/` folder via **View → Use Custom Frontend…** in T3 Code Desktop.

- Works on **inline chat videos**, **expanded lightbox previews**, and **true fullscreen** (all three share the exact same marks).
- Automatically reconciles marks bidirectionally with `useComposerDraftStore`.
- Handles cross-origin local asset URLs (`t3code://app` → `http://127.0.0.1:<port>/api/assets/...`) via `crossOrigin="anonymous"` plus automatic CORS/blob fallback.
- Contains zero private environment IDs or external dependencies.

## Standalone React / Web Usage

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
