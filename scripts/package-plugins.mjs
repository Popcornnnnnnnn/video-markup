import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = join(root, "dist/plugins");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const manifest = {
  name: "video-markup",
  version: pkg.version,
  description: "Review local videos by marking a region, frame or clip. Send timestamped feedback and screenshots back to your agent after checking the draft.",
  author: { name: pkg.author },
  homepage: pkg.homepage,
  license: pkg.license,
};
const title = "Video Markup";
const marketplace = "video-markup-local";
const icon = "assets/icon.png";
const runtime = readdirSync(join(root, "runtime")).filter(
  (file) => file.endsWith(".mjs") && !file.endsWith(".test.mjs"),
);
for (const file of ["cli.mjs", "session.mjs", "browser.mjs", "mcp.mjs"]) {
  if (!runtime.includes(file)) throw new Error(`Missing runtime/${file}. Run pnpm build:agent first.`);
}

function json(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}

function server(variable, host) {
  return { command: "node", args: ["${" + variable + "}/runtime/cli.mjs", "mcp", "--host", host] };
}

for (const host of ["claude", "codex", "antigravity"]) {
  const dir = join(out, host);
  rmSync(dir, { recursive: true, force: true });
  const copy = (src, dest = src) => {
    mkdirSync(dirname(join(dir, dest)), { recursive: true });
    copyFileSync(join(root, src), join(dir, dest));
  };
  copy("LICENSE");
  copy("integrations/harnesses/video-markup.png", icon);
  copy("integrations/harnesses/README.md", "README.md");
  const skill = "skills/video-markup/SKILL.md";
  copy(host === "codex" ? "integrations/harnesses/codex-skill.md" : skill, skill);
  copy("dist/review/index.html");
  for (const file of runtime) copy("runtime/" + file);

  if (host === "claude") {
    json(join(dir, ".claude-plugin/plugin.json"), {
      ...manifest,
      network: { hosts: ["127.0.0.1"] },
    });
    json(join(dir, ".mcp.json"), { mcpServers: { review: server("CLAUDE_PLUGIN_ROOT", host) } });
    json(join(out, ".claude-plugin/marketplace.json"), {
      name: marketplace,
      owner: manifest.author,
      description: manifest.description,
      plugins: [{ name: manifest.name, source: "./claude" }],
    });
  } else if (host === "codex") {
    json(join(dir, "plugin.json"), {
      $schema: "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
      ...manifest,
      extensions: { "com.openai": { interface: { displayName: title } } },
    });
    json(join(dir, "mcp.json"), {
      $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
      mcpServers: { "video-markup": { type: "stdio", ...server("PLUGIN_ROOT", host) } },
    });
    json(join(out, ".agents/plugins/marketplace.json"), {
      name: marketplace,
      interface: { displayName: title },
      plugins: [{
        name: manifest.name,
        source: { source: "local", path: "./codex" },
        policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" },
        category: "Productivity",
      }],
    });
  } else {
    json(join(dir, "plugin.json"), {
      $schema: "https://antigravity.google/schemas/v1/plugin.json",
      ...manifest,
      displayName: title,
      logo: icon,
      suggestedPrompts: ["Open my latest video export so I can mark the changes I want."],
    });
    json(join(dir, "mcp_config.json"), { mcpServers: { review: server("PLUGIN_ROOT", host) } });
  }
}
