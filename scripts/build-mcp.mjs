import { build } from "esbuild";

// Bundle only the protocol SDK. Local packages don't require an npm install.
await build({
  entryPoints: ["scripts/mcp-entry.mjs"],
  outfile: "runtime/mcp.mjs",
  external: ["../runtime/session.mjs", "../runtime/browser.mjs"],
  platform: "node",
  format: "esm",
  target: "node22",
  bundle: true,
  minify: true,
  banner: {
    js: 'import { createRequire as __requireFrom } from "node:module"; const require=__requireFrom(import.meta.url);',
  },
});
