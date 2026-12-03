import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

// ---------------------------------------------------------------------------
// Minimalist Flat Orchestrator Icon Generator (Zero-dependency PNG + SVG + ICNS)
// - Pure flat matte warm obsidian squircle (#181715), NO background gradient
// - Open architectural "O" arc (#FAF9F7) + signature terracotta orbital node (#D97757)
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

// Apple macOS Big Sur+ continuous-curvature squircle (straight sides + superelliptic G2 corners)
function sdAppleSquircle(px, py, cx, cy, halfSize, cornerRadius = halfSize * 0.448) {
  const qx = Math.abs(px - cx) - (halfSize - cornerRadius);
  const qy = Math.abs(py - cy) - (halfSize - cornerRadius);
  if (qx > 0 && qy > 0) {
    const p = 2.55;
    const nx = qx / cornerRadius;
    const ny = qy / cornerRadius;
    const k = Math.pow(Math.pow(nx, p) + Math.pow(ny, p), 1 / p);
    return (k - 1) * cornerRadius;
  }
  return Math.max(qx, qy) - cornerRadius;
}

// Signed distance to a rounded-cap circular arc
function sdRoundedArc(px, py, cx, cy, radius, halfThick, midAngle, halfSpan) {
  const dx = px - cx;
  const dy = py - cy;
  const c = Math.cos(midAngle);
  const s = Math.sin(midAngle);
  const lx = dx * c + dy * s;
  const ly = Math.abs(-dx * s + dy * c);
  const scx = Math.cos(halfSpan);
  const scy = Math.sin(halfSpan);
  if (scx * ly > scy * lx) {
    return Math.hypot(lx - scx * radius, ly - scy * radius) - halfThick;
  }
  return Math.abs(Math.hypot(lx, ly) - radius) - halfThick;
}

export function buildOrchestratorIconSvg() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024" fill="none">
  <rect x="100" y="100" width="824" height="824" rx="186" ry="186" fill="#181715"/>
  <path d="M 706.51 540.37 A 200 200 0 1 1 483.63 317.49" stroke="#FAF9F7" stroke-width="68" stroke-linecap="round"/>
  <circle cx="649.42" cy="374.58" r="52" fill="#D97757"/>
</svg>
`;
}

export function renderOrchestratorIconPng(size = 1024) {
  if (!Number.isInteger(size) || size <= 0 || size > 4096) {
    throw new RangeError(`Invalid icon size: ${String(size)}`);
  }
  const rgba = Buffer.alloc(size * size * 4);
  const s = size / 1024;
  const cx = 512 * s;
  const cy = 512 * s;
  const halfSize = 412 * s; // Standard Apple HIG 824x824 squircle on 1024x1024 canvas
  const aa = Math.max(0.75, 0.85 * s);

  // Strictly flat solid palette (no gradients)
  const BG_R = 24;
  const BG_G = 23;
  const BG_B = 21; // #181715 matte warm obsidian

  const FG_R = 250;
  const FG_G = 249;
  const FG_B = 247; // #FAF9F7 crisp warm ivory

  const AC_R = 217;
  const AC_G = 119;
  const AC_B = 87; // #D97757 signature terracotta

  // Hairline matte edge so dark squircle remains crisp on Dark Mode docks too (still flat, no gradient)
  const EDGE_R = 44;
  const EDGE_G = 42;
  const EDGE_B = 39;

  const ringR = 200 * s;
  const ringHalfThick = 34 * s;
  const halfSpan = (128 * Math.PI) / 180;
  const dotR = 52 * s;
  const ox = cx - 4 * s;
  const oy = cy + 4 * s;
  const dotX = ox + Math.cos(-Math.PI / 4) * ringR;
  const dotY = oy + Math.sin(-Math.PI / 4) * ringR;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dSq = sdAppleSquircle(px, py, cx, cy, halfSize);

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      // Subtle external macOS dock drop shadow outside the squircle body
      if (dSq > 0) {
        const dShadow = sdAppleSquircle(px, py - 10 * s, cx, cy, halfSize);
        const shadowSpan = 26 * s;
        if (dShadow < shadowSpan) {
          a = (1 - smoothstep(0, shadowSpan, Math.max(0, dShadow))) * 0.16;
        }
      }

      if (dSq < aa) {
        const bodyCov = 1 - smoothstep(-aa, aa, dSq);
        let br = BG_R;
        let bg = BG_G;
        let bb = BG_B;

        // Uniform 1.5px hairline border inside outer edge for Dark Mode legibility
        if (dSq > -2.2 * s) {
          const edgeCov = smoothstep(-2.2 * s, -0.6 * s, dSq) * 0.7;
          br = br * (1 - edgeCov) + EDGE_R * edgeCov;
          bg = bg * (1 - edgeCov) + EDGE_G * edgeCov;
          bb = bb * (1 - edgeCov) + EDGE_B * edgeCov;
        }

        // Open geometric "O" arc
        const dArc = sdRoundedArc(px, py, ox, oy, ringR, ringHalfThick, (3 * Math.PI) / 4, halfSpan);
        if (dArc < aa) {
          const cov = 1 - smoothstep(-aa, aa, dArc);
          br = br * (1 - cov) + FG_R * cov;
          bg = bg * (1 - cov) + FG_G * cov;
          bb = bb * (1 - cov) + FG_B * cov;
        }

        // Terracotta orbital conductor node
        const dDot = Math.hypot(px - dotX, py - dotY) - dotR;
        if (dDot < aa) {
          const cov = 1 - smoothstep(-aa, aa, dDot);
          br = br * (1 - cov) + AC_R * cov;
          bg = bg * (1 - cov) + AC_G * cov;
          bb = bb * (1 - cov) + AC_B * cov;
        }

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

export function generateIconAssets(rootDir) {
  const buildDir = path.join(rootDir, "build");
  const publicDir = path.join(rootDir, "public");
  fs.mkdirSync(buildDir, { recursive: true });
  fs.mkdirSync(publicDir, { recursive: true });

  const svgContent = buildOrchestratorIconSvg();
  const buildSvgPath = path.join(buildDir, "icon.svg");
  const publicSvgPath = path.join(publicDir, "icon.svg");
  fs.writeFileSync(buildSvgPath, svgContent, "utf8");
  fs.writeFileSync(publicSvgPath, svgContent, "utf8");

  const masterPngPath = path.join(buildDir, "icon.png");
  const masterPngBuf = renderOrchestratorIconPng(1024);
  fs.writeFileSync(masterPngPath, masterPngBuf);

  const outputIcnsPath = path.join(buildDir, "Orchestrator.icns");
  if (process.platform === "darwin") {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "orchestrator-icon-"));
    const iconsetDir = path.join(tmpDir, "Orchestrator.iconset");
    fs.mkdirSync(iconsetDir, { recursive: true });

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

    try {
      for (const [name, px] of targets) {
        const dest = path.join(iconsetDir, name);
        if (px === 1024) {
          fs.copyFileSync(masterPngPath, dest);
        } else {
          execFileSync("sips", ["-z", String(px), String(px), masterPngPath, "--out", dest], {
            stdio: "ignore",
          });
        }
      }
      const tmpIcnsPath = path.join(tmpDir, "Orchestrator.icns");
      execFileSync("iconutil", ["-c", "icns", iconsetDir, "-o", tmpIcnsPath], {
        stdio: "inherit",
      });
      const stagedOut = `${outputIcnsPath}.${process.pid}.tmp`;
      fs.copyFileSync(tmpIcnsPath, stagedOut);
      fs.renameSync(stagedOut, outputIcnsPath);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return {
    svgPath: buildSvgPath,
    publicSvgPath,
    pngPath: masterPngPath,
    icnsPath: outputIcnsPath,
  };
}

// Allow running directly: `node scripts/iconAssets.mjs`
const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const rootDir = path.resolve(path.dirname(currentFile), "..");
  const outputs = generateIconAssets(rootDir);
  console.log("[icon] Generated:", outputs);
}
