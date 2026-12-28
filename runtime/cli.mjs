#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { openBrowser } from "./browser.mjs";

const help = `video-markup · Review a local video with your agent

  video-markup review <file> [--lang zh|en] [--out <directory>] [--no-open]
  video-markup mcp [--host codex|claude|antigravity]

Review opens a private local page. The link is written to stderr.
Submit to save Markdown, JSON and screenshots and print one JSON result to stdout.
Cancelling discards the review. The original video stays in place.
Use mcp to start a local stdio MCP server.`;

async function run() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      host: { type: "string" },
      help: { type: "boolean", short: "h" },
      lang: { type: "string", default: "zh" },
      out: { type: "string" },
      "no-open": { type: "boolean" },
    },
  });
  const [command, input] = positionals;
  if (!command || values.help) return console.log(help);
  if (
    values.host !== undefined &&
    (command !== "mcp" || !["codex", "claude", "antigravity"].includes(values.host))
  ) {
    throw Error(help);
  }
  if (command === "mcp" && !input) {
    const { serve } = await import("./mcp.mjs");
    return serve(values.host);
  }
  if (command !== "review" || !input || positionals.length !== 2 || !["zh", "en"].includes(values.lang)) {
    throw new Error(help);
  }
  const { createSession } = await import("./session.mjs");
  const finished = Promise.withResolvers();
  const session = await createSession({
    file: resolve(input),
    lang: values.lang,
    outDir: values.out && resolve(values.out),
    onFinish: () => finished.resolve(),
  });
  const cancel = () => {
    void session.close();
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    console.error(session.url);
    if (!values["no-open"]) void openBrowser(session.url);
    await finished.promise;
    console.log(JSON.stringify({ status: session.status(), ...session.result() }));
  } finally {
    await session.close();
  }
}
run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
