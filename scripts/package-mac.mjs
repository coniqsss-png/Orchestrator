import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateIconAssets } from "./iconAssets.mjs";
import {
  brandMacAppBundle,
  DEFAULT_APP_NAME,
  PROD_BUNDLE_ID,
} from "./macBundleBranding.mjs";

if (process.platform !== "darwin") {
  console.error("[package:mac] 此打包脚本仅支持 macOS。");
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const appName = pkg.productName || DEFAULT_APP_NAME;
const skipBuild = process.argv.includes("--skip-build");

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

const electronDistDir = path.join(rootDir, "node_modules", "electron", "dist");
const templateCandidates = [
  path.join(electronDistDir, `${appName}.app`),
  path.join(electronDistDir, "Electron.app"),
];
const templateApp = templateCandidates.find((candidate) =>
  fs.existsSync(path.join(candidate, "Contents", "Frameworks", "Electron Framework.framework")),
);
if (!templateApp) {
  console.error("[package:mac] 未找到完整的 Electron 运行时 .app，请重新安装依赖。");
  process.exit(1);
}

const releaseDir = path.join(rootDir, "release");
const appBundle = path.join(releaseDir, `${appName}.app`);
const stagingRoot = path.join(releaseDir, `.staging-${process.pid}-${Date.now()}`);
const stagedAppBundle = path.join(stagingRoot, `${appName}.app`);
const contentsDir = path.join(stagedAppBundle, "Contents");
const resourcesDir = path.join(contentsDir, "Resources");
const appPayloadDir = path.join(resourcesDir, "app");

console.log(`[package:mac] 3/5 生成简约纯色 ${appName}.icns 应用图标...`);
const { icnsPath, pngPath } = generateIconAssets(rootDir);

console.log(`[package:mac] 4/5 组装 release/${appName}.app...`);
fs.mkdirSync(stagingRoot, { recursive: true });

try {
  // Preserve macOS framework symlinks and permissions with `cp -Rp`
  execFileSync("cp", ["-Rp", "--", templateApp, stagedAppBundle], { stdio: "inherit" });

  // Replace stock default_app.asar & copy runtime icon
  fs.rmSync(path.join(resourcesDir, "default_app.asar"), { force: true });
  if (appName.toLowerCase() !== "electron") {
    fs.rmSync(path.join(resourcesDir, "electron.icns"), { force: true });
  }
  fs.copyFileSync(pngPath, path.join(resourcesDir, "icon.png"));

  // Copy bundled app output + minimal production package.json
  fs.mkdirSync(appPayloadDir, { recursive: true });
  execFileSync("cp", ["-Rp", "--", outDir, path.join(appPayloadDir, "out")], { stdio: "inherit" });
  const prodPkg = {
    name: pkg.name || "orchestrator",
    productName: appName,
    version: pkg.version || "0.1.0",
    description: pkg.description || "Local multi-agent orchestration workbench",
    main: "./out/main/index.js",
  };
  fs.writeFileSync(
    path.join(appPayloadDir, "package.json"),
    `${JSON.stringify(prodPkg, null, 2)}\n`,
    "utf8",
  );

  // Patch main + nested Helper Info.plist metadata & executables
  brandMacAppBundle({
    appBundle: stagedAppBundle,
    appName,
    bundleId: PROD_BUNDLE_ID,
    executableName: appName,
    iconFile: `${appName}.icns`,
    iconSourcePath: icnsPath,
    version: prodPkg.version,
    removeAsarIntegrity: true,
    codesign: false,
  });

  console.log("[package:mac] 5/5 执行本地 ad-hoc 代码签名 (codesign)...");
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", stagedAppBundle], {
    stdio: "inherit",
  });

  // Only replace the existing release bundle after assembly & signing succeed
  fs.rmSync(appBundle, { recursive: true, force: true });
  fs.renameSync(stagedAppBundle, appBundle);
} finally {
  fs.rmSync(stagingRoot, { recursive: true, force: true });
}

console.log("");
console.log(`✅ 打包完成: ${appBundle}`);
console.log("   你可以直接双击打开，或将其拖入 /Applications 文件夹长期使用。");
