// release/dusky-chat-<version>-linux-<arch>.tar.gz = binary + install/uninstall + packaging
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const conf = JSON.parse(fs.readFileSync("src-tauri/tauri.conf.json", "utf8"));
const arch = process.arch === "arm64" ? "arm64" : "x64";
const name = `dusky-chat-${conf.version}-linux-${arch}`;
const out = path.join("release", name);

fs.rmSync("release", { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync("src-tauri/target/release/dusky-chat", path.join(out, "dusky-chat"));
fs.chmodSync(path.join(out, "dusky-chat"), 0o755);
for (const f of ["install.sh", "uninstall.sh"]) {
  fs.copyFileSync(f, path.join(out, f));
  fs.chmodSync(path.join(out, f), 0o755);
}
fs.cpSync("packaging", path.join(out, "packaging"), { recursive: true });
fs.copyFileSync("packaging/README.txt", path.join(out, "README.txt"));
execFileSync("tar", ["-C", "release", "-czf", `release/${name}.tar.gz`, name]);
const mb = (fs.statSync(`release/${name}.tar.gz`).size / 1048576).toFixed(1);
console.log(`\n  shareable bundle → release/${name}.tar.gz (${mb} MB)\n`);
