# Video Markup for T3 Code

[简体中文](README.zh-CN.md)

Drag a box on a video while watching it in T3 Code. The player pauses and adds a timestamped line and an annotated PNG to your current draft. Type immediately next to the selection. Press Enter to resume playback. You decide when to send.

This is a community **Custom Frontend** integration for T3 Code Desktop. It changes only the web client. It requires a source checkout and a build. The patch targets [T3 Code v0.1.18-nightly.20261225.6774](https://github.com/pingdotgg/t3code/tree/v0.1.18-nightly.20261225.6774) (`b601fc0`). Other revisions may need adjustments.

## Install

Start with a clean checkout of that T3 Code revision. Use its pinned Node and pnpm versions. From the root of this video-markup repository, substitute your checkout path below.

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

The preflight checks patch compatibility and file collisions without writing. The installer applies [host.patch](host.patch) and copies the [plugin modules](src/) to `apps/web/src/plugins/video-markup/`. The new files are untracked until you add them. You can rerun an identical installation. If your checkout has custom edits or an older plugin, save them and use a fresh checkout or merge the patch manually.

Review the resulting code before loading it. In T3 Code Desktop, choose **View → Use Custom Frontend…**, select the built `apps/web/dist/` directory, and choose **Trust and Use**. To switch back, choose **View → Restore Bundled Frontend**. Switching back leaves your source checkout and local data in place.

## Review a video

| Action | How |
| --- | --- |
| Pause or play | Click the picture or press Space. |
| Comment on a whole frame | Pause and click **Frame**. Type without drawing a box. |
| Mark a region | Drag on the picture. Drag an existing box to move it or a handle to resize it. Shift-drag to draw freehand. |
| Comment on multiple regions | Click the region you want to edit. When space is tight, the note moves below the picture. A frame and its regions share one screenshot. |
| Mark a clip | Click **Select clip** and drag on the timeline, or Shift-drag. One clip uses three image slots for the start, middle and end. |
| Review a moment | Click a timestamp in the composer or a marker on the timeline. |
| Step through frames | Pause and press ← or →. Hold Shift for 0.25-second steps. Hold Alt/Option to move the selected frame mark with the playhead. |
| Undo or redo | With the player active, use Ctrl/⌘ Z or Ctrl/⌘ Shift Z, or mouse Back/Forward if the device delivers these buttons. Undo removes a fresh mark until you start typing. Once you edit the note, undo restores text. |
| Annotate in fullscreen | Use the player's fullscreen button or F. Esc exits fullscreen. |

Try marking two regions on one frame, then undo twice. The first undo leaves the other region. The second removes the corresponding line, image and timestamp together. Your original video and unrelated draft text stay in place.

## Drafts and sending

- Click **Preview** to inspect the outgoing notes and their screenshots, jump back to the video or remove a mark. Preview is optional. Send with the regular composer button.
- Marks are grouped by video. The draft keeps short lines. When sending, the plugin adds percentage coordinates to matching lines, or identifies the three clip frames. Keep each `[@ time]` or `[filename @ time]` prefix intact for this to work.
- Wait for the PNGs to finish before sending. If an attachment fails, use **Retry** or remove that mark. The usual T3 Code attachment limits apply.
- The plugin stores editable marks and captured frames locally in IndexedDB, scoped to the draft and video. Keep the original video available to jump back. Undo history stays in memory. If local storage fails, a warning indicates the marks may no longer be editable after a reload.
- Frame stepping uses a supported video index where available and estimates cadence otherwise. Some cross-origin videos can play but block frame capture.

## Host integration

[host.patch](host.patch) wires the player into Markdown and expanded previews, carries the playback position and draft attachment ID, and preserves the video tile after undo and reload. It also connects the composer review row, storage fallback and send checks. The plugin uses T3 Code's existing styles and dependencies. Upstream code is covered by the [T3 Code license](T3-CODE-LICENSE).

To turn off player gestures, set `localStorage.setItem("t3-video-markup-enabled", "false")` in the frontend's DevTools and reload. Remove that key and reload to enable them again. This switch leaves the draft and send hooks installed.

### Test the installed integration

For a development checkout, copy the [browser tests](tests/) alongside the installed plugin modules. Run these commands from the plugin repository with the same `T3` as above and Chromium available to Playwright.

```bash
cp -n integrations/t3-code/tests/*.ts* "$T3/apps/web/src/plugins/video-markup/"
(cd "$T3/apps/web" && pnpm exec vp test run src/plugins/video-markup/)
```
