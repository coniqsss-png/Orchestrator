import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateIconAssets } from "./iconAssets.mjs";
import {
  brandMacAppBundle,
  DEFAULT_APP_NAME,
  DEV_BUNDLE_ID,
  isMacAppBundleBranded,
} from "./macBundleBranding.mjs";

if (process.platform !== "darwin") {
  process.exit(0);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const appName = rootPkg.productName || DEFAULT_APP_NAME;

const electronDir = path.join(rootDir, "node_modules", "electron");
const distDir = path.join(electronDir, "dist");
const pathTxtFile = path.join(electronDir, "path.txt");
const stockAppBundle = path.join(distDir, "Electron.app");
const brandedAppBundle = path.join(distDir, `${appName}.app`);
// Keep executable name as "Electron" in dev so `app.isPackaged` stays false and default_app.asar runs
const expectedRelExec = `${appName}.app/Contents/MacOS/Electron`;

function hasFramework(bundleDir) {
  return fs.existsSync(
    path.join(bundleDir, "Contents", "Frameworks", "Electron Framework.framework"),
  );
}

const pkgPath = path.join(electronDir, "package.json");
if (!fs.existsSync(pkgPath)) {
  process.exit(0);
}

if (!hasFramework(stockAppBundle) && !hasFramework(brandedAppBundle)) {
  const { version } = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const zipName = `electron-v${version}-darwin-${process.arch}.zip`;
  const cacheRoot = path.join(os.homedir(), "Library", "Caches", "electron");

  function findCachedZip(dir, depth = 0) {
    if (depth > 5 || !fs.existsSync(dir)) return null;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isFile() && entry.name === zipName) return full;
      if (entry.isDirectory()) {
        const found = findCachedZip(full, depth + 1);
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
  try {
    execFileSync("unzip", ["-oq", cachedZip, "-d", distDir], { stdio: "inherit" });
    console.log(`[ensure-electron] 已自动修复 macOS Electron.app 框架文件 (${version})`);
  } catch (error) {
    console.warn(
      `[ensure-electron] 解压缓存压缩包失败 (${cachedZip})：${error instanceof Error ? error.message : String(error)}；请重新运行 node node_modules/electron/install.js`,
    );
    process.exit(0);
  }
}

// Migrate stock Electron.app -> Orchestrator.app so macOS Dock, Menu Bar, and Cmd+Tab show "Orchestrator"
if (
  hasFramework(stockAppBundle) &&
  brandedAppBundle.toLowerCase() !== stockAppBundle.toLowerCase()
) {
  if (fs.existsSync(brandedAppBundle)) {
    fs.rmSync(brandedAppBundle, { recursive: true, force: true });
  }
  fs.renameSync(stockAppBundle, brandedAppBundle);
}

if (!hasFramework(brandedAppBundle)) {
  process.exit(0);
}

function isNonEmptyFile(filePath) {
  try {
    return fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

const iconFile = `${appName}.icns`;
const buildIcnsPath = path.join(rootDir, "build", "Orchestrator.icns");
const buildPngPath = path.join(rootDir, "build", "icon.png");
if (!isNonEmptyFile(buildIcnsPath) || !isNonEmptyFile(buildPngPath)) {
  generateIconAssets(rootDir);
}

if (
  !isMacAppBundleBranded({
    appBundle: brandedAppBundle,
    appName,
    bundleId: DEV_BUNDLE_ID,
    executableName: "Electron",
    iconFile,
    iconSourcePath: buildIcnsPath,
  })
) {
  brandMacAppBundle({
    appBundle: brandedAppBundle,
    appName,
    bundleId: DEV_BUNDLE_ID,
    executableName: "Electron",
    iconFile,
    iconSourcePath: buildIcnsPath,
    codesign: true,
  });
  console.log(`[ensure-electron] 已将开发态 macOS 应用名称与图标配置为 ${appName}`);
}

const currentPathTxt = fs.existsSync(pathTxtFile)
  ? fs.readFileSync(pathTxtFile, "utf8").trim()
  : "";
if (currentPathTxt !== expectedRelExec) {
  fs.writeFileSync(pathTxtFile, expectedRelExec, "utf8");
  console.log(`[ensure-electron] 已自动更新 node_modules/electron/path.txt -> ${expectedRelExec}`);
}
