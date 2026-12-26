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

## 2. Wire the 4 host hooks in `apps/web/src`

1. **`components/media/MediaVideoPlayer.tsx`**:
   - Add optional props: `initialTime?: number | null`, `disableNativeFullscreen?: boolean`, `overlayActions?: ReactNode`.
   - On `<video>`: set `crossOrigin={actionsSource?.asset && !src.startsWith("blob:") ? "anonymous" : undefined}` and `controlsList={disableNativeFullscreen ? "nofullscreen" : undefined}`.
   - Apply `initialTime` once inside `onLoadedMetadata`.
   - Render `{!onOpen && src !== null && !failed ? overlayActions : null}` inside the outer `data-media-video-player="true"` span.
2. **`components/chat/ChatMarkdownMedia.tsx`** & **`components/ChatMarkdown.tsx`**:
   - Pass `onImageExpand` and `threadKey` (via `scopedThreadKey`) to `ChatMarkdownVideo`.
   - Render `<VideoMarkupPlayer mode="inline" ... />` in `ChatMarkdownVideo` so inline videos support direct drag-to-box-select, expand, and container fullscreen.
3. **`components/chat/ExpandedImageDialog.tsx`**:
   - Render `<VideoMarkupPlayer mode="expanded" threadKey={threadKey} ... />` inside `ExpandedVideo`.
   - In `Dialog`'s `onOpenChange`, cancel closing when `document.fullscreenElement` is active so pressing `Esc` exits fullscreen first.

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
