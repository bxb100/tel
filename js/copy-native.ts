import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const profile = process.argv[2] === "debug" ? "debug" : "release";
const root = resolve(import.meta.dir, "..");
const ext =
  process.platform === "darwin"
    ? "dylib"
    : process.platform === "win32"
      ? "dll"
      : "so";
const prefix = process.platform === "win32" ? "" : "lib";
const src = resolve(root, "target", profile, `${prefix}tel.${ext}`);
const outDir = resolve(root, "native");
const dst = resolve(outDir, "tel.node");

if (!existsSync(src)) {
  throw new Error(`Native build artifact not found at ${src}`);
}

mkdirSync(outDir, { recursive: true });
copyFileSync(src, dst);
console.log(`Copied ${src} -> ${dst}`);
