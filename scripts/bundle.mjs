// Packs release/linux-unpacked + install scripts into a shareable tarball:
//   release/dusky-chat-<version>-linux-<arch>.tar.gz
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const arch = process.arch === "arm64" ? "arm64" : "x64";
const unpacked = fs.existsSync(`release/linux-${arch}-unpacked`)
  ? `release/linux-${arch}-unpacked`
  : "release/linux-unpacked";
const name = `dusky-chat-${pkg.version}-linux-${arch}`;
const out = path.join("release", name);

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.cpSync(unpacked, path.join(out, "app"), { recursive: true, verbatimSymlinks: true });
for (const f of ["install.sh", "uninstall.sh"]) {
  fs.copyFileSync(f, path.join(out, f));
  fs.chmodSync(path.join(out, f), 0o755);
}
fs.cpSync("packaging", path.join(out, "packaging"), { recursive: true });
fs.copyFileSync("packaging/README.txt", path.join(out, "README.txt"));
execFileSync("tar", ["-C", "release", "-czf", `release/${name}.tar.gz`, name], { stdio: "inherit" });
console.log(`\n  shareable bundle → release/${name}.tar.gz\n  (friends: tar xf it, then ./install.sh)\n`);
