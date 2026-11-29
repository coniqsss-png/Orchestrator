import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

if (process.platform !== "darwin") {
  console.error("[package:mac] 此打包脚本仅支持 macOS。");
  process.exit(1);
}

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const skipBuild = process.argv.includes("--skip-build");

// ---------------------------------------------------------------------------
// Minimal zero-dependency PNG encoder + monochrome "OR" macOS squircle icon
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function sdBox(px, py, x0, y0, x1, y1) {
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const hx = (x1 - x0) * 0.5;
  const hy = (y1 - y0) * 0.5;
  const dx = Math.abs(px - cx) - hx;
  const dy = Math.abs(py - cy) - hy;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}

function sdEllipseApprox(px, py, cx, cy, rx, ry) {
  const dx = px - cx;
  const dy = py - cy;
  const nx = dx / rx;
  const ny = dy / ry;
  const k0 = Math.hypot(nx, ny);
  if (k0 === 0) return -Math.min(rx, ry);
  const k1 = Math.hypot(nx / rx, ny / ry);
  return (k0 * (k0 - 1)) / k1;
}

function sdSquircle(px, py, cx, cy, halfSize, power) {
  const ax = Math.abs(px - cx) / halfSize;
  const ay = Math.abs(py - cy) / halfSize;
  const val = Math.pow(Math.pow(ax, power) + Math.pow(ay, power), 1 / power);
  return (val - 1) * halfSize;
}

function sdMonogramOR(px, py) {
  // O: centered at (374, 512), outer semi-axes (112, 146), stroke 44px
  const sdOOuter = sdEllipseApprox(px, py, 374, 512, 112, 146);
  const sdOInner = sdEllipseApprox(px, py, 374, 512, 68, 102);
  const sdO = Math.max(sdOOuter, -sdOInner);

  // R: left x=540, y in [366, 658], stroke 44px
  const sdRStem = sdBox(px, py, 540, 366, 584, 658);
  const sdRTop = sdBox(px, py, 540, 366, 662, 410);
  const sdRMid = sdBox(px, py, 540, 486, 662, 530);

  // Right bowl semicircle centered at (662, 448), outer r=82, inner r=38, clipped to x >= 662
  const rBowl = Math.hypot(px - 662, py - 448);
  const sdBowlRing = Math.max(rBowl - 82, 38 - rBowl);
  const sdRBowl = Math.max(sdBowlRing, 662 - px);

  // Diagonal leg from (654, 512) to (738, 658), width 44px, flush bottom y <= 658
  const legSlope = (738 - 654) / (658 - 512);
  const legNorm = Math.hypot(1, legSlope);
  const legCenterX = 654 + legSlope * (py - 512);
  const sdLegStrip = Math.abs(px - legCenterX) / legNorm - 22;
  const sdRLeg = Math.max(sdLegStrip, Math.max(510 - py, py - 658));

  const sdR = Math.min(sdRStem, sdRTop, sdRMid, sdRBowl, sdRLeg);
  return Math.min(sdO, sdR);
}

function renderOrchestratorIconPng(size = 1024) {
  const rgba = Buffer.alloc(size * size * 4);
  const cx = size * 0.5;
  const cy = size * 0.5;
  const halfSize = size * 0.402; // macOS Big Sur+ squircle inset (~100px on 1024)

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dSq = sdSquircle(px, py, cx, cy, halfSize, 4.6);

      // Subtle soft drop shadow beneath squircle
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (dSq > 1.5) {
        const dShadow = sdSquircle(px, py - 14, cx, cy, halfSize, 4.6);
        if (dShadow < 42) {
          const shadowAlpha = (1 - smoothstep(0, 42, Math.max(0, dShadow))) * 0.24;
          a = shadowAlpha;
        }
      }

      if (dSq < 1.5) {
        const bodyCov = 1 - smoothstep(-0.9, 0.9, dSq);
        const t = clamp((py - (cy - halfSize)) / (halfSize * 2), 0, 1);

        // Deep monochrome charcoal gradient (#222226 -> #09090b)
        let br = 34 * (1 - t) + 9 * t;
        let bg = 34 * (1 - t) + 9 * t;
        let bb = 38 * (1 - t) + 11 * t;

        // Subtle inner rim highlight along top/edges
        if (dSq > -7 && dSq < 0) {
          const rim = (1 - Math.abs(dSq + 2.2) / 3.2) * (1 - t * 0.65);
          const lift = clamp(rim, 0, 1) * 38;
          br += lift;
          bg += lift;
          bb += lift;
        }

        // Crisp monochrome "OR" monogram
        const dGlyph = sdMonogramOR(px, py);
        if (dGlyph < 1.5) {
          const glyphCov = 1 - smoothstep(-0.9, 0.9, dGlyph);
          br = br * (1 - glyphCov) + 250 * glyphCov;
          bg = bg * (1 - glyphCov) + 250 * glyphCov;
          bb = bb * (1 - glyphCov) + 252 * glyphCov;
        }

        // Composite body over shadow
        const outA = bodyCov + a * (1 - bodyCov);
        if (outA > 0) {
          r = (br * bodyCov + r * a * (1 - bodyCov)) / outA;
          g = (bg * bodyCov + g * a * (1 - bodyCov)) / outA;
          b = (bb * bodyCov + b * a * (1 - bodyCov)) / outA;
          a = outA;
        }
      }

      const idx = (y * size + x) * 4;
      rgba[idx] = clamp(Math.round(r), 0, 255);
      rgba[idx + 1] = clamp(Math.round(g), 0, 255);
      rgba[idx + 2] = clamp(Math.round(b), 0, 255);
      rgba[idx + 3] = clamp(Math.round(a * 255), 0, 255);
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

function generateIcns(outputIcnsPath) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-icon-"));
  const iconsetDir = path.join(tmpDir, "Orchestrator.iconset");
  fs.mkdirSync(iconsetDir, { recursive: true });

  const masterPng = path.join(tmpDir, "icon_1024.png");
  fs.writeFileSync(masterPng, renderOrchestratorIconPng(1024));

  const targets = [
    ["icon_16x16.png", 16],
    ["icon_16x16@2x.png", 32],
    ["icon_32x32.png", 32],
    ["icon_32x32@2x.png", 64],
    ["icon_128x128.png", 128],
    ["icon_128x128@2x.png", 256],
    ["icon_256x256.png", 256],
    ["icon_256x256@2x.png", 512],
    ["icon_512x512.png", 512],
    ["icon_512x512@2x.png", 1024],
  ];

  for (const [name, px] of targets) {
    const dest = path.join(iconsetDir, name);
    if (px === 1024) {
      fs.copyFileSync(masterPng, dest);
    } else {
      execFileSync("sips", ["-z", String(px), String(px), masterPng, "--out", dest], {
        stdio: "ignore",
      });
    }
  }

  fs.mkdirSync(path.dirname(outputIcnsPath), { recursive: true });
  execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", outputIcnsPath], {
    stdio: "inherit",
  });
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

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

console.log("[package:mac] 3/5 生成极简黑白 Orchestrator.icns 应用图标...");
const icnsPath = path.join(rootDir, "build", "Orchestrator.icns");
generateIcns(icnsPath);

console.log("[package:mac] 4/5 组装 release/Orchestrator.app...");
fs.mkdirSync(releaseDir, { recursive: true });
fs.rmSync(appBundle, { recursive: true, force: true });

// Preserve macOS framework symlinks with `cp -R`
execFileSync("cp", ["-R", electronApp, appBundle], { stdio: "inherit" });

// Replace stock default_app.asar & electron.icns
fs.rmSync(path.join(resourcesDir, "default_app.asar"), { force: true });
fs.rmSync(path.join(resourcesDir, "electron.icns"), { force: true });
fs.copyFileSync(icnsPath, path.join(resourcesDir, "Orchestrator.icns"));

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
