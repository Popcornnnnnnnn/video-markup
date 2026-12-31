[简体中文](README.md) · **English**

# video-markup

**Show your agent what to change as you watch.** Draw a box, comment on a frame or select a clip. The player pairs each note with its timestamp and screenshots.

- **[T3 Code enhancement plugin](integrations/t3-code/README.md)** · Mark the video in chat. Notes appear in your draft as you go. Send when ready.
- **[ChatGPT desktop / Codex](integrations/harnesses/README.md#codex)** · In a local conversation with MCP Apps, ask “Use video-markup to show the latest video inline.” Drag directly on the video, type a note and press Enter to resume. On hosts with draft attachments, undo removes the text and screenshot together. You send the message.
- **[Claude Code and Antigravity](integrations/harnesses/README.md#english)** · In a new conversation, ask “Open the latest video so I can mark it up.” Review inside the app where supported. Terminal sessions get a local link. Choose **Preview** to check the text and images, then **Submit review** to return them to your agent.
- **[VS Code / Copilot](integrations/vscode/README.md#review-in-vs-code)** · Right-click a video, choose **Review Video**, then save and copy for Copilot. You can also start from an MCP-enabled conversation.
- **[Other agents](integrations/harnesses/README.md#cli--mcp)** · Connect over MCP or use the CLI.

The GIFs below show T3 Code. [Try the interactive demo](https://popcornnnnnnnn.github.io/video-markup/) · [Watch the 30-second walkthrough](https://popcornnnnnnnn.github.io/video-markup/guide/walkthrough-en.mp4)

## Drag a box and start typing

Open a video in chat and drag on the picture. Release to type. **Enter** resumes playback and leaves your message unsent.

![Box the sun, type “Make the sun smaller” and press Enter to keep watching](docs/guide/box-en.gif)

## Comment on the whole frame

Pause and click **Frame** at the top left. Try “Warm up the sky.”

![Comment on a frame](docs/guide/frame-en.gif)

## Mark a stretch of video

Click **Select clip** and drag from start to end on the timeline. You can also hold **Shift** as you drag.

![Select the interval where the boat should slow down](docs/guide/clip-en.gif)

## Return to the chat

Close the player to see all three notes in the draft. Edit them or send them together.

![The chat draft holds a region, a frame and a clip note](docs/guide/draft-en.gif)

## More gestures · expand to watch

### Mark the picture

<details>
<summary>Draw freehand</summary>

Hold **Shift** and drag on the picture to circle an irregular shape.

![Draw freehand](docs/guide/pen-en.gif)

</details>

<details>
<summary>Add several notes to one frame</summary>

Draw a second box. Click either box to edit its note. Both notes share one screenshot.

![Add several notes to one frame](docs/guide/multi-en.gif)

</details>

<details>
<summary>Mark up in fullscreen</summary>

Click the fullscreen icon or press **F**. Draw and type as usual. Press **Esc** to exit fullscreen.

![Mark up in fullscreen](docs/guide/fullscreen-en.gif)

</details>

### Adjust a mark

<details>
<summary>Move a box</summary>

Drag inside the box to reposition it.

![Move a box](docs/guide/move-en.gif)

</details>

<details>
<summary>Resize a box</summary>

Drag a corner handle to change the area.

![Resize a box](docs/guide/resize-en.gif)

</details>

<details>
<summary>Undo and redo</summary>

Leave the text field, then press **⌘ Z** to undo. Add **Shift** to redo. Mouse Back and Forward also work. Use **Ctrl** instead of **⌘** on Windows and Linux.

![Undo and redo](docs/guide/undo-en.gif)

> After typing, undo first restores text. Undoing the last mark removes its draft line and screenshot. Even if only the video remains, redo restores the mark, note and screenshot.

</details>

<details>
<summary>Move a note to the next or previous frame</summary>

Select a frame mark and leave the text field. Hold **Option** or **Alt** and press **←** or **→**. Watch the timestamp change.

![Move a note to the next or previous frame](docs/guide/nudge-en.gif)

</details>

### Find the right moment

<details>
<summary>Step through frames</summary>

Pause and press **←** or **→**. Hold **Shift** for quarter-second steps. If the video index is unavailable, the player estimates frame intervals.

![Step through frames](docs/guide/step-en.gif)

</details>

<details>
<summary>Change playback speed</summary>

Click **1×** beside the timeline to cycle through playback speeds.

![Change playback speed](docs/guide/speed-en.gif)

</details>

<details>
<summary>Preview without seeking</summary>

Hover over a red dot or bar on the timeline to see the thumbnail and note.

![Preview without seeking](docs/guide/hover-en.gif)

</details>

<details>
<summary>Go through marks in order</summary>

Click the arrows beside the mark counter to jump between notes.

![Go through marks in order](docs/guide/stepper-en.gif)

</details>

### Check before sending

<details>
<summary>Jump back from the draft</summary>

Click a timestamp above the draft to revisit that moment. Keep the source video available.

![Jump back from the draft](docs/guide/jump-en.gif)

</details>

<details>
<summary>Preview what your agent will receive</summary>

Click **Preview** to check timestamps, coordinates and screenshots. A clip includes its first, middle and last frames.

![Preview what your agent will receive](docs/guide/review-en.gif)

</details>

<details>
<summary>Inspect a screenshot</summary>

Click a thumbnail in the preview to enlarge it. Press **Esc** to return.

![Inspect a screenshot](docs/guide/zoom-en.gif)

</details>

<details>
<summary>Remove a mark</summary>

Click **×** at the end of a preview row to remove the note and its screenshots. The video stays attached.

![Remove a mark](docs/guide/remove-en.gif)

</details>

<details>
<summary>Send all notes together</summary>

Once the screenshots sync, click the usual send button. If a capture fails, click **Retry** or remove that mark.

![Send all notes together](docs/guide/send-en.gif)

</details>

The recordings use the plugin in a test chat. The [interactive demo](https://popcornnnnnnnn.github.io/video-markup/) also simulates sending.

<details>
<summary>Installation, standalone component and development</summary>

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

</details>

[MIT](LICENSE)

Community · [LINUX DO](https://linux.do/)
