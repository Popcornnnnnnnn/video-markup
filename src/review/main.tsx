import { createRoot } from "react-dom/client";
import { App } from "@modelcontextprotocol/ext-apps";
import { Review, type ReviewPayload } from "./Review.js";

type Session = { id: string; name: string; size: number; lang: "zh" | "en"; mime: string };
type LocalHost = { session: Session; src: string };
declare global {
  interface Window {
    __VM_HOST__?: LocalHost;
    acquireVsCodeApi?: () => { postMessage(data: unknown): void };
  }
}
const root = createRoot(document.getElementById("root")!);
function show(
  { session, src }: LocalHost,
  save: (data?: ReviewPayload) => Promise<void>,
  onPlayerReady?: () => Promise<unknown>,
) {
  document.title = session.name + " · video-markup";
  document.documentElement.lang = session.lang;
  root.render(<Review session={session} src={src} submit={save} cancel={() => save()} onPlayerReady={onPlayerReady} />);
}
async function request(path: string, options?: RequestInit) {
  const res = await fetch(path, options);
  if (!res.ok) throw Error((await res.json()).error ?? "Review unavailable");
  return res.json();
}
function fail(error: unknown) {
  root.render(<p role="alert">{error instanceof Error ? error.message : "Review unavailable"}</p>);
}
function vscode(host: LocalHost) {
  const api = window.acquireVsCodeApi!();
  show(
    host,
    (payload) =>
      new Promise<void>((resolve, reject) => {
        const receive = ({ data }: MessageEvent) => {
          if (data?.type !== "done" && data?.type !== "error") return;
          window.removeEventListener("message", receive);
          if (data.type === "done") resolve();
          else reject(Error(data.message));
        };
        window.addEventListener("message", receive);
        api.postMessage(payload ? { type: "submit", payload } : { type: "cancel" });
      }),
  );
}

async function embedded() {
  const app = new App({ name: "video-markup", version: "0.2.3" }, {});
  let current = "";
  let media = "";
  app.ontoolresult = async (result) => {
    const meta = result._meta as { session?: Session; key?: string; url?: string } | undefined;
    if (!meta?.session) {
      if (!current && result.structuredContent?.status === "choose_video") {
        root.render(
          <p>
            {navigator.language.startsWith("zh")
              ? "在对话里告诉 Agent 想批注哪个视频，播放器会在这里打开。"
              : "Ask your agent to review a local video. The player will open here."}
          </p>,
        );
      } else if (!current)
        fail(Error("Review unavailable. Reopen in browser mode. 请使用浏览器模式重新打开。"));
      return;
    }
    if (meta.session.id === current) return;
    const session = meta.session;
    const { id, lang } = session;
    current = id;
    const url = meta.url;
    const manual = url ? (
      <label>
        {lang === "zh" ? "复制本机链接到内置浏览器" : "Copy this local link into the built-in browser"}
        <input readOnly value={url} onFocus={(e) => e.target.select()} style={{ width: "100%" }} />
      </label>
    ) : (
      <p>{lang === "zh" ? "请使用浏览器模式重新打开。" : "Reopen in browser mode."}</p>
    );
    const open =
      url && app.getHostCapabilities()?.openLinks ? (
        <button
          onClick={async () => {
            const result = await app.openLink({ url }).catch(() => ({ isError: true }));
            if (current === id && result.isError) root.render(manual);
          }}
        >
          {lang === "zh" ? "在浏览器打开视频" : "Open in browser"}
        </button>
      ) : (
        manual
      );
    if (!meta.key) {
      root.render(result.structuredContent?.mode === "in_app" ? manual : open);
      return;
    }
    async function call(name: string, args: Record<string, unknown>) {
      const reply = await app.callServerTool({ name, arguments: { ...args, id, key: meta?.key } });
      if (reply.isError) throw Error("Review tool failed");
      return reply.structuredContent;
    }
    try {
      const parts: ArrayBuffer[] = [];
      for (let offset = 0; offset < session.size; ) {
        if (current !== id) return;
        root.render(
          <p>
            {session.name} · {Math.floor((100 * offset) / session.size)}%
          </p>,
        );
        const data = await call("video_review_chunk", { offset });
        if (!data?.bytes || typeof data.bytes !== "string") throw Error("Video unavailable");
        const bytes = Uint8Array.from(atob(data.bytes), (c) => c.charCodeAt(0));
        parts.push(bytes.buffer);
        offset += bytes.length;
      }
      if (current !== id) return;
      if (media) URL.revokeObjectURL(media);
      media = URL.createObjectURL(new Blob(parts, { type: session.mime }));
      show({ session, src: media }, async (payload) => {
        await call("video_review_finish", payload ? { payload } : {});
      }, () => call("video_review_ready", {}));
    } catch {
      if (current === id) root.render(open);
    }
  };
  await app.connect();
}

async function start() {
  if (window.__VM_HOST__ && window.acquireVsCodeApi) return vscode(window.__VM_HOST__);
  if (window.parent !== window) return embedded();
  const session: Session = await request("./session");
  const post = (path: string, payload?: ReviewPayload) =>
    request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload ?? {}),
    });
  show(
    { session, src: "./video" },
    async (payload) => { await post(payload ? "./submit" : "./cancel", payload); },
    () => post("./ready"),
  );
}
void start().catch(fail);
