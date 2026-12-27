**English** · [简体中文](README.zh-CN.md)

# video-markup

**A video review plugin for [T3 Code](https://github.com/pingdotgg/t3code).** Drag a box around something you want to change, type a note and keep watching. T3 Code adds timestamps, screenshots and notes to your chat draft. Send them to your agent together when you’re ready.

[Try the interactive demo](https://popcornnnnnnnn.github.io/video-markup/) · [Watch the 30-second walkthrough](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-en.mp4) · [Install in T3 Code](integrations/t3-code/README.md)

[![Drag a box around the sun, type “Make the sun smaller” and resume playback in T3 Code](docs/guide/box-en.gif)](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-en.mp4)

## Leave your first note

1. **Open a video.** Click a video in a T3 Code message, or drag a file into the chat box and click its thumbnail.
2. **Drag on the picture.** Try drawing a box around the sun. Playback pauses. As soon as you release the mouse, you can type next to the box. If space is tight, the input appears below the video.
3. **Press Enter to keep watching.** Your note is already in the draft. Mark the next change, then close the player to see all your notes together.

> Click to play or pause. Drag to draw a box. You can start without selecting a tool. Enter in a video note resumes playback and leaves the message unsent.

## What do you want to change?

| Scope | How to mark it | Example note |
| --- | --- | --- |
| One object | Drag a box around it. Hold Shift and drag on the picture to draw freehand. | Make the sun smaller. |
| The whole frame | Pause, move the pointer over the video and click **Frame** at the top left. | Warm up the sky. |
| Motion or timing | Click **Select clip**, then drag from start to end on the timeline. | Slow the boat down here. |

![The red bar on the timeline marks the part of the sailboat animation to slow down](docs/guide/clip-en.png)

A clip includes the time range and three screenshots from the start, middle and end. For a one-frame glitch, pause and use the arrow keys to find the exact frame.

## Check the draft and send

The three notes below use five screenshots. The box and the frame each use one, and the clip uses three. The last thumbnail is the original video.

![The chat draft with five screenshots, the original video and three timestamped notes](docs/guide/draft-en.png)

- **Review.** Click **Preview** above the draft to see the outgoing text, region coordinates and screenshots. Click a thumbnail to enlarge it. You can skip this step.
- **Edit.** Click a timestamp to jump back, then click a box to edit its note. Drag the box to move it or a handle to resize it. Marks on the same frame share a screenshot. When editing text in the draft, keep the timestamp in brackets.
- **Remove.** Click × on a preview row to remove that entry and its screenshots. The original video stays attached.
- **Send.** Wait for screenshots to sync, then use the regular T3 Code send button. If a capture fails, click **Retry** or remove the entry. The walkthrough uses the actual plugin in a test chat. The interactive demo also simulates sending.

## Undo and shortcuts

Before typing, press **⌘ Z** on Mac or **Ctrl + Z** on Windows or Linux to undo a new mark. Once you’ve edited the note, undo restores text, even if you’ve cleared it. To undo the mark itself, wait for the screenshot to sync, press Esc to leave the input and then undo.

Removing the last mark on a frame also removes its draft line and screenshot.

| Action | Shortcut in the player |
| --- | --- |
| Play or pause | Space |
| Toggle fullscreen | F. You can still add notes in fullscreen. |
| Select a clip | Hold Shift and drag on the annotation timeline. |
| Step through frames | Pause and press ← or →. Hold Shift for quarter-second steps. |
| Move a selected frame mark | Hold Option or Alt and press ← or →. |
| Undo or redo | Mouse Back or Forward. Add Shift to the undo shortcut to redo. |

Leave the text input before using player shortcuts. Editable marks are saved locally. Keep the source video available to revisit them. Reloading clears undo history. If the video index is unavailable, the player estimates frame intervals.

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
