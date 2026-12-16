// Bakes the Upstash credentials from .env into electron/config.json (shipped inside the app).
import fs from "node:fs";

const env = {};
if (fs.existsSync(".env")) {
  for (const line of fs.readFileSync(".env", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
const pick = (k) => process.env[k] || env[k] || undefined;
const cfg = {
  restUrl: pick("UPSTASH_REDIS_REST_URL"),
  restToken: pick("UPSTASH_REDIS_REST_TOKEN"),
  redisUrl: pick("DUSKY_CHAT_REDIS_URL"),
  room: pick("DUSKY_CHAT_ROOM") || "general",
  ttlMinutes: Number(pick("DUSKY_CHAT_TTL_MINUTES")) || 30,
};
fs.writeFileSync("electron/config.json", JSON.stringify(cfg, null, 2) + "\n");
if (!(cfg.redisUrl || (cfg.restUrl && cfg.restToken))) {
  console.warn("\x1b[33m[dusky-chat] no Upstash credentials in .env — the build will show 'no key'.\x1b[0m");
} else {
  console.log(`[dusky-chat] config baked (room: ${cfg.room})`);
}
