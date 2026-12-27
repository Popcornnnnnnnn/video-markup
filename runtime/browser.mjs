import { spawn } from "node:child_process";

export async function openBrowser(url) {
  const [command, ...args] = process.platform === "darwin" ? ["open", url]
    : process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
    : ["xdg-open", url];
  return new Promise(resolve => {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.once("error", () => resolve(false));
    child.once("exit", code => resolve(code === 0));
    child.unref();
    setTimeout(() => resolve(true), 2000).unref();
  });
}
