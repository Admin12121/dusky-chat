// Bakes the Upstash credentials (+ a build stamp) into src-tauri/config.json,
// which is compiled into the binary. Sources: env vars > .env
import fs from "node:fs";
import { execSync } from "node:child_process";

const env = {};
if (fs.existsSync(".env")) {
  for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const pick = (k) => process.env[k] || env[k] || undefined;

// build stamp = last commit time, so "newer code" really means newer (not just rebuilt)
let build = Math.floor(Date.now() / 1000);
try {
  build = Number(execSync("git log -1 --format=%ct", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim()) || build;
} catch {}

const cfg = {
  restUrl: pick("UPSTASH_REDIS_REST_URL")?.replace(/\/$/, ""),
  restToken: pick("UPSTASH_REDIS_REST_TOKEN"),
  room: pick("DUSKY_CHAT_ROOM") || "general",
  ttlMinutes: Number(pick("DUSKY_CHAT_TTL_MINUTES")) || 30,
  build,
};
fs.writeFileSync("src-tauri/config.json", JSON.stringify(cfg, null, 2) + "\n");
if (!(cfg.restUrl && cfg.restToken)) {
  console.warn("\x1b[33m[dusky-chat] no Upstash key baked in (fine for a personal install: it's read from ~/.config/dusky-chat/config.json)\x1b[0m");
} else {
  console.log(`[dusky-chat] config baked (room: ${cfg.room}, build ${build})`);
}
