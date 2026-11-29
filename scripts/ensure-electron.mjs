import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") {
  process.exit(0);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electronDir = path.join(rootDir, "node_modules", "electron");
const distDir = path.join(electronDir, "dist");
const pathTxtFile = path.join(electronDir, "path.txt");
const expectedRelExec = "Electron.app/Contents/MacOS/Electron";
const frameworkMarker = path.join(
  distDir,
  "Electron.app",
  "Contents",
  "Frameworks",
  "Electron Framework.framework",
);

const pkgPath = path.join(electronDir, "package.json");
if (!fs.existsSync(pkgPath)) {
  process.exit(0);
}

if (!fs.existsSync(frameworkMarker)) {
  const { version } = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const zipName = `electron-v${version}-darwin-${process.arch}.zip`;
  const cacheRoot = path.join(os.homedir(), "Library", "Caches", "electron");

  function findCachedZip(dir) {
    if (!fs.existsSync(dir)) return null;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === zipName) return full;
      if (entry.isDirectory()) {
        const found = findCachedZip(full);
        if (found) return found;
      }
    }
    return null;
  }

  const cachedZip = findCachedZip(cacheRoot);
  if (!cachedZip) {
    console.warn(`[ensure-electron] 未找到缓存压缩包 ${zipName}，请运行 node node_modules/electron/install.js`);
    process.exit(0);
  }

  fs.mkdirSync(distDir, { recursive: true });
  execFileSync("unzip", ["-oq", cachedZip, "-d", distDir], { stdio: "inherit" });
  console.log(`[ensure-electron] 已自动修复 macOS Electron.app 框架文件 (${version})`);
}

const currentPathTxt = fs.existsSync(pathTxtFile)
  ? fs.readFileSync(pathTxtFile, "utf8").trim()
  : "";
if (currentPathTxt !== expectedRelExec) {
  fs.writeFileSync(pathTxtFile, expectedRelExec, "utf8");
  console.log("[ensure-electron] 已自动补全 node_modules/electron/path.txt");
}
