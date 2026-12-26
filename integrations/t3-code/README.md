# T3 Code Integration Guide

This folder packages **video-markup** as a clean enhancement plugin for **T3 Code** (`pingdotgg/t3code`) Custom Frontend — with zero private host IDs, zero external services, and zero changes to the official T3 Code server.

## 1. Copy plugin files into your T3 Code checkout

```bash
chmod +x integrations/t3-code/install.sh
./integrations/t3-code/install.sh /path/to/t3code
```

This copies three self-contained modules into `apps/web/src/plugins/video-markup/`:
- `frameCapture.ts` — same-origin & cross-origin CORS/blob frame capture (works cleanly from `t3code://app` to local `http://127.0.0.1:<port>/api/assets/...`)
- `videoMarkupStore.ts` — shared reactive store synced live in-place into `useComposerDraftStore` + `releaseAttachmentUpload`
- `VideoMarkupPlayer.tsx` — zero-chrome in-player markup overlay (inline, expanded, and container fullscreen)

## 2. Wire the host hooks in `apps/web/src`

1. **`components/media/MediaVideoPlayer.tsx`**:
   - Add optional props: `initialTime?: number | null`, `disableNativeFullscreen?: boolean`, `overlayActions?: ReactNode`.
   - On `<video>`: set `crossOrigin={actionsSource?.asset && !src.startsWith("blob:") ? "anonymous" : undefined}` and `controlsList={disableNativeFullscreen ? "nofullscreen" : undefined}`.
   - Apply `initialTime` once inside `onLoadedMetadata`.
   - Render `{!onOpen && src !== null && !failed ? overlayActions : null}` inside the outer `data-media-video-player="true"` span.
2. **`components/chat/ChatMarkdownMedia.tsx`** & **`components/ChatMarkdown.tsx`**:
   - Pass `onImageExpand` and `threadKey` (via `scopedThreadKey`) to `ChatMarkdownVideo`.
   - Render `<VideoMarkupPlayer mode="inline" ... />` in `ChatMarkdownVideo` so inline videos support direct drag-to-box-select, expand, and container fullscreen.
3. **`components/chat/ExpandedImagePreview.tsx`**:
   - Add `draftFileId?: string` to `ExpandedImageItem`. In the draft video branch of `buildExpandedImagePreview`, set `draftFileId: selected.id` alongside `ownsSrc: true`. This identifies the attachment across reopened previews.
4. **`components/chat/ExpandedImageDialog.tsx`**:
   - Render `<VideoMarkupPlayer mode="expanded" threadKey={threadKey} draftFileId={item.draftFileId} ... />` inside `ExpandedVideo`.
   - In `Dialog`'s `onOpenChange`, cancel closing when `document.fullscreenElement` is active so pressing `Esc` exits fullscreen first.
5. **`composerDraftStore.ts`**:
   - In `toHydratedThreadDraft`, replace `...files.map(fileContextReference)` with `...files.filter((file) => videoMimeType(file) === null).map(fileContextReference)`. This keeps the original video tile without recreating a standalone filename chip after undo and reload. Existing inline references in the saved text stay intact.

## 3. Build & Load in T3 Code Desktop

```bash
cd /path/to/t3code/apps/web
T3CODE_WEB_SOURCEMAP=0 VITE_RELEASE_CHANNEL=nightly vp build
```

Then in T3 Code Desktop:
1. Open **View → Use Custom Frontend…**
2. Point it at your built `dist/` folder and click **Trust and Use**.
3. To revert at any time: **View → Restore Bundled Frontend**.

You can toggle the plugin at runtime via DevTools `localStorage.setItem("t3-video-markup-enabled", "false")` (default `"true"`).
