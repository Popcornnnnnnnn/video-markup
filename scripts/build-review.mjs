import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";

const dir = "dist/review";
await mkdir(dir, { recursive: true });
const { outputFiles } = await build({
  entryPoints: ["src/review/main.tsx"],
  bundle: true,
  minify: true,
  outdir: dir,
  write: false,
  target: "es2022",
  format: "iife",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
const file = (suffix) => outputFiles.find((f) => f.path.endsWith(suffix))?.text;
if (!file(".js") || !file(".css")) throw Error("Review assets are missing");
await writeFile(
  dir + "/index.html",
  `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>video-markup</title>
<style>${file(".css")}</style></head>
<body><div id="root"></div><script>${file(".js")}</script></body></html>`,
);
