import { execFileSync } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dest = join(root, "dist", "vscode");
const source = join(root, "integrations", "vscode");
await rm(dest, { recursive: true, force: true });
await mkdir(join(dest, "dist", "review"), { recursive: true });
await mkdir(join(dest, "runtime"));
for (const file of ["extension.cjs", "package.nls.json", "package.nls.zh-cn.json", "README.md"]) {
  await copyFile(join(source, file), join(dest, file));
}
for (const file of ["LICENSE", "dist/review/index.html"]) {
  await copyFile(join(root, file), join(dest, file));
}
const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
manifest.version = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
await writeFile(join(dest, "package.json"), JSON.stringify(manifest, null, 2) + "\n");
for (const file of ["browser.mjs", "cli.mjs", "mcp.mjs", "session.mjs"]) {
  await copyFile(join(root, "runtime", file), join(dest, "runtime", file));
}
if (process.argv.includes("--vsix")) {
  execFileSync("npm", [
    "exec", "--yes", "--ignore-scripts", "--package=@vscode/vsce@4.1.1", "--",
    "vsce", "package", "--no-dependencies", "--out", "../video-markup.vsix"
  ], { cwd: dest, stdio: "inherit", shell: process.platform === "win32" });
}
