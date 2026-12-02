import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateIconAssets } from "./iconAssets.mjs";

if (process.platform !== "darwin") {
  console.error("[package:mac] 此打包脚本仅支持 macOS。");
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const skipBuild = process.argv.includes("--skip-build");

function setPlistValue(plistPath, key, value) {
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} ${value}`, plistPath], {
      stdio: "ignore",
    });
  } catch {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string ${value}`, plistPath], {
      stdio: "ignore",
    });
  }
}

// ---------------------------------------------------------------------------
// Main packaging pipeline
// ---------------------------------------------------------------------------

console.log("[package:mac] 1/5 检查 Electron 运行时...");
execFileSync(process.execPath, [path.join(rootDir, "scripts", "ensure-electron.mjs")], {
  cwd: rootDir,
  stdio: "inherit",
});

if (!skipBuild) {
  console.log("[package:mac] 2/5 构建主进程、预加载与渲染层 (electron-vite build)...");
  execFileSync("npm", ["run", "build"], { cwd: rootDir, stdio: "inherit" });
} else {
  console.log("[package:mac] 2/5 跳过构建 (--skip-build)");
}

const outDir = path.join(rootDir, "out");
if (!fs.existsSync(path.join(outDir, "main", "index.js"))) {
  console.error("[package:mac] 未找到 out/main/index.js，请先运行 npm run build。");
  process.exit(1);
}

const electronApp = path.join(rootDir, "node_modules", "electron", "dist", "Electron.app");
if (!fs.existsSync(electronApp)) {
  console.error("[package:mac] 未找到 Electron.app，请重新安装依赖。");
  process.exit(1);
}

const releaseDir = path.join(rootDir, "release");
const appBundle = path.join(releaseDir, "Orchestrator.app");
const contentsDir = path.join(appBundle, "Contents");
const resourcesDir = path.join(contentsDir, "Resources");
const appPayloadDir = path.join(resourcesDir, "app");

console.log("[package:mac] 3/5 生成简约纯色 Orchestrator.icns 应用图标...");
const { icnsPath, pngPath } = generateIconAssets(rootDir);

console.log("[package:mac] 4/5 组装 release/Orchestrator.app...");
fs.mkdirSync(releaseDir, { recursive: true });
fs.rmSync(appBundle, { recursive: true, force: true });

// Preserve macOS framework symlinks with `cp -R`
execFileSync("cp", ["-R", electronApp, appBundle], { stdio: "inherit" });

// Replace stock default_app.asar & electron.icns
fs.rmSync(path.join(resourcesDir, "default_app.asar"), { force: true });
fs.rmSync(path.join(resourcesDir, "electron.icns"), { force: true });
fs.copyFileSync(icnsPath, path.join(resourcesDir, "Orchestrator.icns"));
fs.copyFileSync(pngPath, path.join(resourcesDir, "icon.png"));

// Rename main executable for clean Dock / Activity Monitor identity
const oldExec = path.join(contentsDir, "MacOS", "Electron");
const newExec = path.join(contentsDir, "MacOS", "Orchestrator");
if (fs.existsSync(oldExec)) {
  fs.renameSync(oldExec, newExec);
}

// Copy bundled app output + minimal production package.json
fs.mkdirSync(appPayloadDir, { recursive: true });
execFileSync("cp", ["-R", outDir, path.join(appPayloadDir, "out")], { stdio: "inherit" });
const prodPkg = {
  name: pkg.name || "orchestrator",
  productName: pkg.productName || "Orchestrator",
  version: pkg.version || "0.1.0",
  description: pkg.description || "Local multi-agent orchestration workbench",
  main: "./out/main/index.js",
};
fs.writeFileSync(
  path.join(appPayloadDir, "package.json"),
  `${JSON.stringify(prodPkg, null, 2)}\n`,
  "utf8",
);

// Patch Info.plist metadata
const plistPath = path.join(contentsDir, "Info.plist");
setPlistValue(plistPath, "CFBundleName", "Orchestrator");
setPlistValue(plistPath, "CFBundleDisplayName", "Orchestrator");
setPlistValue(plistPath, "CFBundleIdentifier", "com.coniqs.orchestrator");
setPlistValue(plistPath, "CFBundleExecutable", "Orchestrator");
setPlistValue(plistPath, "CFBundleIconFile", "Orchestrator.icns");
setPlistValue(plistPath, "CFBundleShortVersionString", prodPkg.version);
setPlistValue(plistPath, "CFBundleVersion", prodPkg.version);

console.log("[package:mac] 5/5 执行本地 ad-hoc 代码签名 (codesign)...");
execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundle], {
  stdio: "inherit",
});

console.log("");
console.log(`✅ 打包完成: ${appBundle}`);
console.log("   你可以直接双击打开，或将其拖入 /Applications 文件夹长期使用。");
