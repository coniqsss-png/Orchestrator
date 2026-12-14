import { randomUUID } from "node:crypto";
import fsSync from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ImageAttachment } from "../../shared/types";

export const MAX_ATTACHMENT_IMAGE_BYTES = 15 * 1024 * 1024;
export const MAX_ATTACHMENT_IMPORT_BATCH = 12;
export const DEFAULT_ATTACHMENT_PRUNE_MIN_AGE_MS = 5 * 60_000;
const MAX_IMAGE_BYTES = MAX_ATTACHMENT_IMAGE_BYTES;
// Base64 expands raw bytes by 4/3; cap input length upfront before regex/decoding to prevent OOM
const MAX_DATA_URL_CHARS = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 256;
const DEFAULT_PREVIEW_CACHE_MAX_ENTRIES = 64;
const DEFAULT_PREVIEW_CACHE_MAX_BYTES = 48 * 1024 * 1024;
const MANAGED_ATTACHMENT_FILENAME_REGEX = /^img_[a-f0-9-]+\.(?:png|jpg|jpeg|webp|gif)$/i;

export type SupportedAttachmentImageMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "image/gif";

const EXT_TO_MIME: Record<string, SupportedAttachmentImageMime> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MIME_TO_EXT: Record<SupportedAttachmentImageMime, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
};

/**
 * Inspects binary magic bytes to verify genuine PNG / JPEG / GIF / WebP payloads
 * before accepting or persisting attachments to disk.
 */
export function detectImageMimeFromMagicBytes(
  buf: Buffer,
): SupportedAttachmentImageMime | null {
  if (!Buffer.isBuffer(buf) || buf.length < 3) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }

  // GIF: GIF87a or GIF89a
  if (
    buf.length >= 6 &&
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return "image/gif";
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

function isPathStrictlyInside(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return false;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

export function resolveDefaultAttachmentsDir(): string {
  const envDataDir = process.env.ORCHESTRATOR_DATA_DIR?.trim();
  return envDataDir
    ? path.join(path.resolve(envDataDir), "attachments")
    : path.join(os.homedir(), ".orchestrator", "attachments");
}

interface CachedPreviewEntry {
  mtimeMs: number;
  size: number;
  dataUrl: string;
  byteWeight: number;
  rawPaths: Set<string>;
}

/**
 * Bounded LRU in-memory cache that safely rehydrates image `previewDataUrl` strings
 * from regular image files strictly inside the configured attachments root directory.
 */
export class AttachmentPreviewCache {
  private readonly entries = new Map<string, CachedPreviewEntry>();
  private readonly rawPathToKey = new Map<string, string>();
  private totalBytes = 0;
  private readonly maxEntries: number;
  private readonly maxCacheBytes: number;

  constructor(options?: { maxEntries?: number; maxCacheBytes?: number }) {
    this.maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_PREVIEW_CACHE_MAX_ENTRIES);
    this.maxCacheBytes = Math.max(1, options?.maxCacheBytes ?? DEFAULT_PREVIEW_CACHE_MAX_BYTES);
  }

  get size(): number {
    return this.entries.size;
  }

  private deleteKey(key: string): void {
    const existing = this.entries.get(key);
    if (!existing) return;
    this.entries.delete(key);
    this.totalBytes = Math.max(0, this.totalBytes - existing.byteWeight);
    for (const rawPath of existing.rawPaths) {
      if (this.rawPathToKey.get(rawPath) === key) {
        this.rawPathToKey.delete(rawPath);
      }
    }
  }

  private evictRawPath(resolvedFilePath: string): void {
    const prevKey = this.rawPathToKey.get(resolvedFilePath);
    if (prevKey) {
      this.deleteKey(prevKey);
    }
  }

  private setEntry(key: string, resolvedFilePath: string, entry: Omit<CachedPreviewEntry, "rawPaths">): void {
    this.deleteKey(key);
    if (entry.byteWeight > this.maxCacheBytes) {
      return;
    }
    while (
      this.entries.size > 0 &&
      (this.entries.size >= this.maxEntries || this.totalBytes + entry.byteWeight > this.maxCacheBytes)
    ) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.deleteKey(oldestKey);
    }
    const stored: CachedPreviewEntry = {
      ...entry,
      rawPaths: new Set([resolvedFilePath]),
    };
    this.entries.set(key, stored);
    this.rawPathToKey.set(resolvedFilePath, key);
    this.totalBytes += entry.byteWeight;
  }

  getPreviewDataUrl(
    filePath: unknown,
    rootDir: string,
    maxBytes = MAX_ATTACHMENT_IMAGE_BYTES,
  ): string | undefined {
    if (typeof filePath !== "string" || !filePath.trim() || filePath.includes("\0")) {
      return undefined;
    }
    const resolvedFilePath = path.resolve(filePath);
    let realRoot: string;
    try {
      const resolvedRoot = path.resolve(rootDir);
      const rootLstat = fsSync.lstatSync(resolvedRoot);
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        this.evictRawPath(resolvedFilePath);
        return undefined;
      }
      realRoot = fsSync.realpathSync(resolvedRoot);
    } catch {
      this.evictRawPath(resolvedFilePath);
      return undefined;
    }

    let realTarget: string;
    try {
      const fileLstat = fsSync.lstatSync(resolvedFilePath);
      if (fileLstat.isSymbolicLink() || !fileLstat.isFile()) {
        this.evictRawPath(resolvedFilePath);
        return undefined;
      }
      realTarget = fsSync.realpathSync(resolvedFilePath);
    } catch {
      this.evictRawPath(resolvedFilePath);
      return undefined;
    }

    if (!isPathStrictlyInside(realTarget, realRoot)) {
      this.evictRawPath(resolvedFilePath);
      return undefined;
    }

    const ext = path.extname(realTarget).toLowerCase();
    const mimeType = EXT_TO_MIME[ext];
    if (!mimeType) {
      this.evictRawPath(resolvedFilePath);
      return undefined;
    }

    const cacheKey = `${realRoot}\0${realTarget}`;
    let stat: fsSync.Stats;
    try {
      stat = fsSync.statSync(realTarget);
    } catch {
      this.deleteKey(cacheKey);
      return undefined;
    }
    if (!stat.isFile() || stat.size <= 0 || stat.size > maxBytes) {
      this.deleteKey(cacheKey);
      return undefined;
    }

    const cached = this.entries.get(cacheKey);
    if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
      this.entries.delete(cacheKey);
      this.entries.set(cacheKey, cached);
      cached.rawPaths.add(resolvedFilePath);
      this.rawPathToKey.set(resolvedFilePath, cacheKey);
      return cached.dataUrl;
    }

    const openFlags = fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0);
    let fd: number | undefined;
    let rawBytes: Buffer;
    let finalStat: fsSync.Stats;
    try {
      fd = fsSync.openSync(realTarget, openFlags);
      finalStat = fsSync.fstatSync(fd);
      if (!finalStat.isFile() || finalStat.size <= 0 || finalStat.size > maxBytes) {
        this.deleteKey(cacheKey);
        return undefined;
      }
      const buf = Buffer.alloc(finalStat.size + 1);
      let totalRead = 0;
      while (totalRead < buf.length) {
        const n = fsSync.readSync(fd, buf, totalRead, buf.length - totalRead, totalRead);
        if (n <= 0) break;
        totalRead += n;
      }
      if (totalRead <= 0 || totalRead > maxBytes) {
        this.deleteKey(cacheKey);
        return undefined;
      }
      rawBytes = buf.subarray(0, totalRead);
    } catch {
      this.deleteKey(cacheKey);
      return undefined;
    } finally {
      if (fd !== undefined) {
        try {
          fsSync.closeSync(fd);
        } catch {
          // ignore close error
        }
      }
    }

    const detectedMime = detectImageMimeFromMagicBytes(rawBytes);
    if (!detectedMime || detectedMime !== mimeType) {
      this.deleteKey(cacheKey);
      return undefined;
    }

    const dataUrl = `data:${mimeType};base64,${rawBytes.toString("base64")}`;
    this.setEntry(cacheKey, resolvedFilePath, {
      mtimeMs: finalStat.mtimeMs,
      size: rawBytes.length,
      dataUrl,
      byteWeight: dataUrl.length,
    });
    return dataUrl;
  }

  evictPaths(filePaths: Iterable<string>): number {
    const keysToDelete = new Set<string>();
    const targetPaths = new Set<string>();
    for (const raw of filePaths) {
      if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) continue;
      const resolved = path.resolve(raw);
      targetPaths.add(resolved);
      const mapped = this.rawPathToKey.get(resolved);
      if (mapped) keysToDelete.add(mapped);
      try {
        const real = fsSync.realpathSync(resolved);
        targetPaths.add(real);
        const mappedReal = this.rawPathToKey.get(real);
        if (mappedReal) keysToDelete.add(mappedReal);
      } catch {
        // File may already be deleted on disk
      }
    }
    for (const [key, entry] of this.entries) {
      if (keysToDelete.has(key)) continue;
      const sepIdx = key.indexOf("\0");
      const realTarget = sepIdx >= 0 ? key.slice(sepIdx + 1) : key;
      if (targetPaths.has(realTarget)) {
        keysToDelete.add(key);
        continue;
      }
      for (const rawPath of entry.rawPaths) {
        if (targetPaths.has(rawPath)) {
          keysToDelete.add(key);
          break;
        }
      }
    }
    for (const key of keysToDelete) {
      this.deleteKey(key);
    }
    return keysToDelete.size;
  }

  retainOnlyPaths(referencedPaths: Iterable<string>): number {
    const keep = new Set<string>();
    for (const raw of referencedPaths) {
      if (typeof raw !== "string" || !raw.trim() || raw.includes("\0")) continue;
      const resolved = path.resolve(raw);
      keep.add(resolved);
      try {
        keep.add(fsSync.realpathSync(resolved));
      } catch {
        // Referenced path may be missing on disk
      }
    }
    const keysToDelete: string[] = [];
    for (const [key, entry] of this.entries) {
      const sepIdx = key.indexOf("\0");
      const realTarget = sepIdx >= 0 ? key.slice(sepIdx + 1) : key;
      let isKept = keep.has(realTarget);
      if (!isKept) {
        for (const rawPath of entry.rawPaths) {
          if (keep.has(rawPath)) {
            isKept = true;
            break;
          }
        }
      }
      if (!isKept) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      this.deleteKey(key);
    }
    return keysToDelete.length;
  }

  clear(): void {
    this.entries.clear();
    this.rawPathToKey.clear();
    this.totalBytes = 0;
  }
}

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
    this.rootDir = customRootDir ? path.resolve(customRootDir) : resolveDefaultAttachmentsDir();
  }

  private async ensureDir(): Promise<void> {
    const existing = await fs.lstat(this.rootDir).catch(() => null);
    if (existing) {
      if (existing.isSymbolicLink() || !existing.isDirectory()) {
        throw new Error("安全限制：附件存储目录不能为符号链接或非目录路径。");
      }
      return;
    }
    await fs.mkdir(this.rootDir, { recursive: true, mode: 0o700 });
    const created = await fs.lstat(this.rootDir);
    if (created.isSymbolicLink() || !created.isDirectory()) {
      throw new Error("安全限制：附件存储目录不能为符号链接或非目录路径。");
    }
  }

  async importFiles(filePaths: string[]): Promise<ImageAttachment[]> {
    if (!Array.isArray(filePaths) || filePaths.length === 0) {
      return [];
    }
    const candidates = filePaths.slice(0, MAX_ATTACHMENT_IMPORT_BATCH);
    const openFlags = fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0);
    let dirEnsured = false;
    const results: ImageAttachment[] = [];

    for (const rawPath of candidates) {
      if (typeof rawPath !== "string") continue;
      const sourcePath = rawPath.trim();
      if (!sourcePath || sourcePath.includes("\0") || !path.isAbsolute(sourcePath)) continue;

      const ext = path.extname(sourcePath).toLowerCase();
      const mimeType = EXT_TO_MIME[ext];
      if (!mimeType) continue;

      // Fail-closed: reject symlinks and non-regular files via lstat before opening.
      const lstat = await fs.lstat(sourcePath).catch(() => null);
      if (
        !lstat ||
        lstat.isSymbolicLink() ||
        !lstat.isFile() ||
        lstat.size === 0 ||
        lstat.size > MAX_IMAGE_BYTES
      ) {
        continue;
      }

      let buffer: Buffer;
      let fh: fs.FileHandle | undefined;
      try {
        fh = await fs.open(sourcePath, openFlags);
        const fstat = await fh.stat();
        if (!fstat.isFile() || fstat.size <= 0 || fstat.size > MAX_IMAGE_BYTES) {
          continue;
        }
        const readCap = Math.min(fstat.size + 1, MAX_IMAGE_BYTES + 1);
        const alloc = Buffer.alloc(readCap);
        let totalRead = 0;
        while (totalRead < readCap) {
          const { bytesRead } = await fh.read(alloc, totalRead, readCap - totalRead, totalRead);
          if (bytesRead <= 0) break;
          totalRead += bytesRead;
        }
        if (totalRead <= 0 || totalRead > MAX_IMAGE_BYTES) {
          continue;
        }
        buffer = alloc.subarray(0, totalRead);
      } catch {
        continue;
      } finally {
        if (fh) {
          await fh.close().catch(() => undefined);
        }
      }

      const detectedMime = detectImageMimeFromMagicBytes(buffer);
      if (!detectedMime || detectedMime !== mimeType) {
        continue;
      }

      if (!dirEnsured) {
        await this.ensureDir();
        dirEnsured = true;
      }

      const id = `img_${randomUUID().slice(0, 10)}`;
      const baseName = sanitizeAttachmentName(sourcePath, `${id}${ext}`);
      const targetPath = path.join(this.rootDir, `${id}${ext}`);
      try {
        await fs.writeFile(targetPath, buffer, { flag: "wx", mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
          await fs.rm(targetPath, { force: true }).catch(() => undefined);
        }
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

    const claimedMime: SupportedAttachmentImageMime =
      headerMatch[1] === "image/jpg"
        ? "image/jpeg"
        : (headerMatch[1] as SupportedAttachmentImageMime);
    const buffer = Buffer.from(rawBase64, "base64");
    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      throw new Error("图片大小超出限制（最大 15MB）。");
    }

    const detectedMime = detectImageMimeFromMagicBytes(buffer);
    if (!detectedMime) {
      throw new Error("图片文件内容无效或已损坏（未检测到合法的 PNG、JPEG、WebP 或 GIF 文件头）。");
    }
    if (detectedMime !== claimedMime) {
      throw new Error(
        `图片声明格式（${claimedMime}）与实际内容格式（${detectedMime}）不匹配，已拒绝保存。`,
      );
    }

    await this.ensureDir();
    const ext = MIME_TO_EXT[detectedMime] ?? ".png";
    const id = `img_${randomUUID().slice(0, 10)}`;
    const name = sanitizeAttachmentName(preferredName, `clipboard-${id.slice(4, 10)}${ext}`);
    const targetPath = path.join(this.rootDir, `${id}${ext}`);
    try {
      await fs.writeFile(targetPath, buffer, { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
        await fs.rm(targetPath, { force: true }).catch(() => undefined);
      }
      throw error;
    }

    return {
      id,
      name,
      path: targetPath,
      mimeType: detectedMime,
      previewDataUrl: `data:${detectedMime};base64,${buffer.toString("base64")}`,
    };
  }

  /**
   * Garbage-collects orphaned managed `img_*` regular files directly inside `rootDir`
   * that are no longer referenced by any persisted thread and are older than `minAgeMs`
   * (default 5 minutes so unsent Composer draft attachments are never deleted).
   * Strictly ignores symlinks, subdirectories, and unrelated filenames.
   */
  async pruneUnreferencedFiles(
    referencedPaths: Iterable<string>,
    options?: { minAgeMs?: number; nowMs?: number },
  ): Promise<{ deletedPaths: string[] }> {
    const deletedPaths: string[] = [];
    let realRoot: string;
    try {
      const rootStat = await fs.lstat(this.rootDir);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        return { deletedPaths };
      }
      realRoot = await fs.realpath(this.rootDir);
    } catch {
      return { deletedPaths };
    }

    const retainedRealPaths = new Set<string>();
    const retainedResolvedPaths = new Set<string>();
    for (const rawPath of referencedPaths) {
      if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) continue;
      const resolved = path.resolve(rawPath);
      retainedResolvedPaths.add(resolved);
      try {
        retainedRealPaths.add(await fs.realpath(resolved));
      } catch {
        // Referenced path may no longer exist on disk
      }
    }

    const minAgeMs =
      typeof options?.minAgeMs === "number" &&
      Number.isFinite(options.minAgeMs) &&
      options.minAgeMs >= 0
        ? options.minAgeMs
        : DEFAULT_ATTACHMENT_PRUNE_MIN_AGE_MS;
    const nowMs =
      typeof options?.nowMs === "number" && Number.isFinite(options.nowMs)
        ? options.nowMs
        : Date.now();

    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(realRoot, { withFileTypes: true });
    } catch {
      return { deletedPaths };
    }

    for (const entry of entries) {
      if (!MANAGED_ATTACHMENT_FILENAME_REGEX.test(entry.name)) continue;
      const candidatePath = path.join(realRoot, entry.name);
      if (!isPathStrictlyInside(candidatePath, realRoot) || path.dirname(candidatePath) !== realRoot) {
        continue;
      }

      let lstat: fsSync.Stats;
      try {
        lstat = await fs.lstat(candidatePath);
      } catch {
        continue;
      }
      // Strictly never follow or delete symlinks or non-regular files
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        continue;
      }

      const logicalPath = path.join(this.rootDir, entry.name);
      if (
        retainedRealPaths.has(candidatePath) ||
        retainedResolvedPaths.has(candidatePath) ||
        retainedResolvedPaths.has(logicalPath)
      ) {
        continue;
      }

      const ageMs = nowMs - lstat.mtimeMs;
      if (minAgeMs > 0 && ageMs < minAgeMs) {
        continue;
      }

      try {
        await fs.unlink(candidatePath);
        deletedPaths.push(candidatePath);
      } catch {
        // Ignore concurrent ENOENT or permission errors cleanly
      }
    }

    return { deletedPaths };
  }
}
