import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ImageAttachment } from "../../shared/types";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
// Base64 expands raw bytes by 4/3; cap input length upfront before regex/decoding to prevent OOM
const MAX_DATA_URL_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 256;

const EXT_TO_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MIME_TO_EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

function sanitizeAttachmentName(rawName: string | undefined, fallback: string): string {
  if (typeof rawName !== "string") return fallback;
  const cleaned = path
    .basename(rawName.trim())
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return fallback;
  return cleaned.slice(0, 120);
}

export class AttachmentStore {
  readonly rootDir: string;

  constructor(customRootDir?: string) {
    this.rootDir = customRootDir ?? path.join(os.homedir(), ".orchestrator", "attachments");
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
  }

  async importFiles(filePaths: string[]): Promise<ImageAttachment[]> {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return [];
    }
    await this.ensureDir();
    const results: ImageAttachment[] = [];

    for (const sourcePath of filePaths) {
      if (typeof sourcePath !== "string" || !sourcePath.trim()) continue;
      const ext = path.extname(sourcePath).toLowerCase();
      const mimeType = EXT_TO_MIME[ext];
      if (!mimeType) continue;

      const stat = await fs.stat(sourcePath).catch(() => null);
      if (!stat?.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) continue;

      let buffer: Buffer;
      try {
        buffer = await fs.readFile(sourcePath);
      } catch {
        continue;
      }
      if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) continue;

      const id = `img_${randomUUID().slice(0, 10)}`;
      const baseName = sanitizeAttachmentName(sourcePath, `${id}${ext}`);
      const targetPath = path.join(this.rootDir, `${id}${ext}`);
      try {
        await fs.writeFile(targetPath, buffer);
      } catch {
        await fs.rm(targetPath, { force: true }).catch(() => undefined);
        continue;
      }

      results.push({
        id,
        name: baseName,
        path: targetPath,
        mimeType,
        previewDataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
      });
    }

    return results;
  }

  async saveDataUrl(dataUrl: string, preferredName?: string): Promise<ImageAttachment> {
    if (typeof dataUrl !== "string") {
      throw new Error("不支持的图片格式，请使用 PNG、JPEG、WebP 或 GIF。");
    }
    if (dataUrl.length > MAX_DATA_URL_CHARS) {
      throw new Error("图片大小超出限制（最大 15MB）。");
    }

    const sepIdx = dataUrl.indexOf(";base64,");
    if (sepIdx <= 0) {
      throw new Error("不支持的图片格式，请使用 PNG、JPEG、WebP 或 GIF。");
    }
    const header = dataUrl.slice(0, sepIdx).toLowerCase();
    const headerMatch = /^data:(image\/(?:png|jpeg|jpg|webp|gif))$/.exec(header);
    if (!headerMatch) {
      throw new Error("不支持的图片格式，请使用 PNG、JPEG、WebP 或 GIF。");
    }

    const rawBase64 = dataUrl.slice(sepIdx + ";base64,".length).replace(/\s+/g, "");
    if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      throw new Error("图片数据损坏或 Base64 编码无效。");
    }

    const mimeType = headerMatch[1] === "image/jpg" ? "image/jpeg" : headerMatch[1];
    const buffer = Buffer.from(rawBase64, "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new Error("图片大小超出限制（最大 15MB）。");
    }

    await this.ensureDir();
    const ext = MIME_TO_EXT[mimeType] ?? ".png";
    const id = `img_${randomUUID().slice(0, 10)}`;
    const name = sanitizeAttachmentName(preferredName, `clipboard-${id.slice(4, 10)}${ext}`);
    const targetPath = path.join(this.rootDir, `${id}${ext}`);
    try {
      await fs.writeFile(targetPath, buffer);
    } catch (error) {
      await fs.rm(targetPath, { force: true }).catch(() => undefined);
      throw error;
    }

    return {
      id,
      name,
      path: targetPath,
      mimeType,
      previewDataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
    };
  }
}
