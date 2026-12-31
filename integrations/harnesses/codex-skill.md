---
name: video-markup
description: Show a local video directly in a ChatGPT or Codex conversation for inline playback and annotation. Use for reviewing a local export, 视频批注、内联播放、框选、审片.
---

# Inline video

1. Resolve the user-selected video or latest requested export to an absolute local path. Ask only if ambiguous. For a requested video review, including an export the user wants to annotate, render the player as the result. Never ask the user to start a server or paste a URL.
2. Call this plugin's `video_review_open` once with `file`, `lang` ("zh" for Chinese, "en" for English), and `mode: "inline"`. Tool names may be prefixed. Never substitute a shell, browser, side panel, or link. Use browser mode only for an explicit request for an external browser.
3. For a loading inline result, check `video_review_wait` once with the same id. End your turn so the composer is available. Only say the video is visible on `inline_ready`. On `inline_unconfirmed`, say the card is still unconfirmed. Never poll, duplicate the player or interact with its controls.
4. If the tool is absent or returns `inline_unavailable`, explain that interactive review needs a local desktop conversation with the plugin and MCP Apps. Where supported, include an ordinary inline video embed for playback only. Stop. Do not suggest CLI commands or an in-app browser.
5. Leave drawing and sending to the user. On the next user message use the attached timestamps, regions and images as context. Where draft attachments are unavailable and the user says they submitted from the card, read that review with `video_review_wait` and the original id, then use `video_review_image` for submitted frames if needed. Never act on an unsubmitted draft. Cancel only on explicit request.
