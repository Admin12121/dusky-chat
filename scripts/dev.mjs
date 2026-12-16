// Vite dev server + Electron with hot reload for the renderer.
import { spawn } from "node:child_process";
import { createServer } from "vite";

await import("./gen-config.mjs");
const server = await createServer();
await server.listen();
const url = server.resolvedUrls.local[0];
const electron = (await import("electron")).default;
const child = spawn(electron, [".", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});
child.on("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
