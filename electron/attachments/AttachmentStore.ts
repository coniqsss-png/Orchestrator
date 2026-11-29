import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ImageAttachment } from "../../shared/types";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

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

export class AttachmentStore {
  readonly rootDir: string;

  constructor(customRootDir?: string) {
    this.rootDir = customRootDir ?? path.join(os.homedir(), ".orchestrator", "attachments");
  }

  private async ensureDir(): Promise<void> {
    await fs.mkdir(this.rootDir, { recursive: true });
  }

  async importFiles(filePaths: string[]): Promise<ImageAttachment[]> {
    await this.ensureDir();
    const results: ImageAttachment[] = [];

    for (const sourcePath of filePaths) {
      const ext = path.extname(sourcePath).toLowerCase();
      const mimeType = EXT_TO_MIME[ext];
      if (!mimeType) continue;

      const stat = await fs.stat(sourcePath).catch(() => null);
      if (!stat?.isFile() || stat.size === 0 || stat.size > MAX_IMAGE_BYTES) continue;

      const buffer = await fs.readFile(sourcePath);
      const id = `img_${randomUUID().slice(0, 10)}`;
      const baseName = path.basename(sourcePath);
      const targetPath = path.join(this.rootDir, `${id}${ext}`);
      await fs.writeFile(targetPath, buffer);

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
    const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
    if (!match) {
      throw new Error("不支持的图片格式，请使用 PNG、JPEG、WebP 或 GIF。");
    }
    const mimeType = match[1];
    const buffer = Buffer.from(match[2].replace(/\s+/g, ""), "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new Error("图片大小超出限制（最大 15MB）。");
    }

    await this.ensureDir();
    const ext = MIME_TO_EXT[mimeType] ?? ".png";
    const id = `img_${randomUUID().slice(0, 10)}`;
    const name = preferredName?.trim() || `clipboard-${id.slice(4, 10)}${ext}`;
    const targetPath = path.join(this.rootDir, `${id}${ext}`);
    await fs.writeFile(targetPath, buffer);

    return {
      id,
      name,
      path: targetPath,
      mimeType,
      previewDataUrl: `data:${mimeType};base64,${buffer.toString("base64")}`,
    };
  }
}
