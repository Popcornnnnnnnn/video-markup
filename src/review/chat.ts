import type { App } from "@modelcontextprotocol/ext-apps";
import { useEffect, useRef, useState } from "react";
import { markImageIds } from "../core/store.js";
import type { VideoMarkupMark } from "../core/types.js";

type Draft = { prompt: string; frames: { title: string; url: string }[] };
export type ChatCard = {
  attach?: (draft: Draft) => Promise<void>;
  onDetach?: (callback: () => void) => () => void;
};

// Model context is scoped to this widget. Never send a message or edit the user's text.
export function chatCard(app: App, name: string): ChatCard {
  const capabilities = app.getHostCapabilities()?.updateModelContext;
  if (!capabilities?.text || !capabilities.image) return {};
  const label = (title: string) => ({ "openai/group": { title: name }, "openai/title": title });
  return {
    onDetach(callback) {
      app.onhostcontextchanged = (change) => {
        if (change["openai/modelContext"] === null) callback();
      };
      return () => { app.onhostcontextchanged = undefined; };
    },
    async attach({ prompt, frames }) {
      await app.updateModelContext({
        content: prompt ? [
          { type: "text", text: prompt, _meta: label(name) },
          ...frames.map(({ title, url }) => ({
            type: "image" as const, mimeType: "image/png",
            data: url.slice(url.indexOf(",") + 1), _meta: label(title),
          })),
        ] : [],
      }, { timeout: 8000 });
    },
  };
}

export function useChatDraft(
  chat: ChatCard | undefined, prompt: string, marks: readonly VideoMarkupMark[],
  images: Map<string, string>, pending: boolean,
) {
  const attach = chat?.attach;
  const [detached, setDetached] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "attached" | "failed" | "oversize">("idle");
  const [retry, setRetry] = useState(0);
  const queue = useRef(Promise.resolve());
  const touched = useRef(false);
  // A cleared attachment may mean the user sent or removed it. Preserve local
  // edits but require an explicit action before putting it back in the composer.
  useEffect(() => chat?.onDetach?.(() => {
    if (touched.current) setDetached(true);
  }), [chat]);
  useEffect(() => {
    if (!attach) return;
    if (detached) {
      if (!prompt) setDetached(false);
      return;
    }
    if (!prompt && !touched.current) {
      setState("idle");
      return;
    }
    setState("saving");
    if (pending) return;
    if (marks.some(m => m.syncState !== "synced" || markImageIds(m).some(id => !images.has(id)))) {
      setState("failed");
      return;
    }
    // Coalesce typing and serialize updates so an older response cannot restore an undone mark.
    let obsolete = false;
    const timer = window.setTimeout(() => {
      queue.current = queue.current.then(async () => {
        if (obsolete) return;
        const frames = marks.flatMap(mark => markImageIds(mark).map((id, index) => ({
          title: mark.range ? `${mark.timecode} · ${index + 1}/3` : mark.timecode,
          url: images.get(id)!,
        })));
        const bytes = frames.reduce((sum, frame) => sum + frame.url.length, new Blob([prompt]).size);
        if (frames.length > 128 || bytes > 96 * 1024 * 1024) {
          setState("oversize");
          return;
        }
        touched.current = !!prompt;
        try {
          await attach({ prompt, frames });
          if (!obsolete) setState(prompt ? "attached" : "idle");
        } catch {
          // A failed clear must remain retryable even after the last mark is gone.
          touched.current = true;
          if (!obsolete) setState("failed");
        }
      });
    }, prompt ? 160 : 0);
    return () => { obsolete = true; clearTimeout(timer); };
  }, [attach, prompt, marks, images, pending, retry, detached]);
  return {
    state: detached ? "detached" : state,
    retry: () => { setDetached(false); setRetry(n => n + 1); },
  };
}
