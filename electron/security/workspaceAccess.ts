import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function isPathInsideOrEqual(targetPath: string, rootDir: string): boolean {
  const normTarget = path.resolve(targetPath);
  const normRoot = path.resolve(rootDir);
  if (normTarget === normRoot) return true;
  const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget.startsWith(prefix);
}

export function tryRealpath(targetPath: string): string | null {
  try {
    return fs.realpathSync(path.resolve(targetPath));
  } catch {
    return null;
  }
}

interface NormalizedAuthorizedRoots {
  lexicalRoots: string[];
  realRoots: string[];
}

function normalizeAuthorizedRoots(roots: Iterable<string>): NormalizedAuthorizedRoots {
  const lexicalSet = new Set<string>();
  const realSet = new Set<string>();

  for (const root of roots) {
    if (typeof root !== "string" || !root.trim()) continue;
    const resolvedRoot = path.resolve(root);
    lexicalSet.add(resolvedRoot);
    const realRoot = tryRealpath(resolvedRoot);
    if (realRoot) {
      realSet.add(realRoot);
      lexicalSet.add(realRoot);
      // On macOS, /var and /tmp are symlinks to /private/var and /private/tmp.
      // Register the standard alias for pre-probe lexical filtering; realpath containment
      // against `realRoots` is still always enforced afterwards.
      if (process.platform === "darwin") {
        if (realRoot.startsWith("/private/var/") || realRoot.startsWith("/private/tmp/")) {
          lexicalSet.add(realRoot.slice("/private".length));
        }
      }
    }
  }

  return {
    lexicalRoots: Array.from(lexicalSet),
    realRoots: Array.from(realSet),
  };
}

export function isLexicallyUnderAuthorizedRoots(
  targetPath: string,
  roots: Iterable<string>,
): boolean {
  if (typeof targetPath !== "string" || !targetPath.trim()) return false;
  const resolvedTarget = path.resolve(targetPath);
  const { lexicalRoots } = normalizeAuthorizedRoots(roots);
  return lexicalRoots.some((root) => isPathInsideOrEqual(resolvedTarget, root));
}

/** Paths the user explicitly chose via a system open/save dialog. */
export class UserAuthorizedPathSet {
  private readonly realPaths = new Set<string>();
  private readonly candidateToReal = new Map<string, string>();

  add(filePath: string): void {
    if (typeof filePath !== "string" || !filePath.trim()) return;
    const resolved = path.resolve(filePath);
    const real = tryRealpath(resolved) ?? resolved;
    this.realPaths.add(real);
    this.candidateToReal.set(resolved, real);
  }

  has(filePath: string): boolean {
    if (typeof filePath !== "string" || !filePath.trim()) return false;
    if (this.realPaths.size === 0 && this.candidateToReal.size === 0) return false;
    const resolved = path.resolve(filePath);
    const expectedFromCandidate = this.candidateToReal.get(resolved);
    if (expectedFromCandidate !== undefined) {
      const currentReal = tryRealpath(resolved) ?? resolved;
      return currentReal === expectedFromCandidate;
    }
    if (this.realPaths.has(resolved)) {
      const currentReal = tryRealpath(resolved) ?? resolved;
      return currentReal === resolved;
    }
    return false;
  }

  clear(): void {
    this.realPaths.clear();
    this.candidateToReal.clear();
  }
}

export function isUnderAuthorizedRoots(targetPath: string, roots: Iterable<string>): boolean {
  if (typeof targetPath !== "string" || !targetPath.trim()) return false;
  const resolvedTarget = path.resolve(targetPath);
  const { lexicalRoots, realRoots } = normalizeAuthorizedRoots(roots);
  if (realRoots.length === 0) return false;
  // Reject lexically outside paths before probing the target on disk.
  if (!lexicalRoots.some((root) => isPathInsideOrEqual(resolvedTarget, root))) {
    return false;
  }
  const realTarget = tryRealpath(resolvedTarget);
  if (!realTarget) return false;
  return realRoots.some((realRoot) => isPathInsideOrEqual(realTarget, realRoot));
}

export function hasEscapingSymlinkAncestor(
  targetPath: string,
  roots: Iterable<string>,
): boolean {
  if (typeof targetPath !== "string" || !targetPath.trim()) return false;
  const { lexicalRoots, realRoots } = normalizeAuthorizedRoots(roots);
  if (realRoots.length === 0) return false;

  let cursor = path.dirname(path.resolve(targetPath));
  while (cursor && lexicalRoots.some((root) => isPathInsideOrEqual(cursor, root))) {
    const realCursor = tryRealpath(cursor);
    if (realCursor !== null) {
      return !realRoots.some((realRoot) => isPathInsideOrEqual(realCursor, realRoot));
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    cursor = parent;
  }
  return false;
}

export function isAuthorizedWorkspaceDirectory(
  targetDir: unknown,
  roots: Iterable<string>,
): boolean {
  if (typeof targetDir !== "string" || !targetDir.trim()) return false;
  if (!isUnderAuthorizedRoots(targetDir, roots)) return false;
  const realTarget = tryRealpath(targetDir);
  if (!realTarget) return false;
  try {
    return fs.statSync(realTarget).isDirectory();
  } catch {
    return false;
  }
}

/**
 * A local file/dir is readable when it sits under a registered workspace/worktree root,
 * or when the user previously picked it through a system dialog.
 */
export function isAuthorizedLocalTarget(
  targetPath: string,
  roots: Iterable<string>,
  userPicked: UserAuthorizedPathSet,
): boolean {
  if (typeof targetPath !== "string" || !targetPath.trim() || targetPath.includes("\0")) {
    return false;
  }
  if (userPicked.has(targetPath)) return true;
  return isUnderAuthorizedRoots(targetPath, roots);
}

/**
 * Only allow adding a workspace folder that the user explicitly chose via the OS
 * directory picker (or that is already persisted as a workspace) and resolves to
 * an existing directory. Authorization is verified BEFORE probing the filesystem.
 */
export function isAuthorizedWorkspaceAddition(
  folderPath: unknown,
  existingWorkspacePaths: Iterable<string>,
  userPicked: UserAuthorizedPathSet,
): boolean {
  if (typeof folderPath !== "string") return false;
  const trimmed = folderPath.trim();
  if (!trimmed || trimmed.includes("\0")) return false;

  const resolved = path.resolve(trimmed);
  let authorized = userPicked.has(trimmed);
  if (!authorized) {
    for (const existing of existingWorkspacePaths) {
      if (typeof existing !== "string" || !existing.trim()) continue;
      const resolvedExisting = path.resolve(existing);
      if (resolvedExisting === resolved) {
        authorized = true;
        break;
      }
      const realExisting = tryRealpath(resolvedExisting);
      if (realExisting && realExisting === resolved) {
        authorized = true;
        break;
      }
    }
  }
  if (!authorized) return false;

  const realTarget = tryRealpath(resolved);
  if (!realTarget) return false;
  try {
    return fs.statSync(realTarget).isDirectory();
  } catch {
    return false;
  }
}

export function filterAuthorizedImageImportPaths(
  filePaths: unknown,
  authorizedRoots: Iterable<string>,
  userPicked: UserAuthorizedPathSet,
  maxBatch: number,
): string[] {
  if (!Array.isArray(filePaths) || maxBatch <= 0) return [];
  const scanCap = Math.max(maxBatch * 4, 64);
  const authorized: string[] = [];
  for (let i = 0; i < filePaths.length && i < scanCap && authorized.length < maxBatch; i++) {
    const candidate = filePaths[i];
    if (typeof candidate !== "string") continue;
    const trimmed = candidate.trim();
    if (!trimmed || trimmed.includes("\0") || !path.isAbsolute(trimmed)) continue;
    if (!isAuthorizedLocalTarget(trimmed, authorizedRoots, userPicked)) continue;
    authorized.push(trimmed);
  }
  return authorized;
}

export interface WebviewGuestLike {
  isDestroyed(): boolean;
  getType(): string;
  hostWebContents?: unknown;
}

export function isOwnedWebviewGuest(
  guest: WebviewGuestLike | null | undefined,
  sender: unknown,
): boolean {
  if (!guest || !sender) return false;
  try {
    return (
      !guest.isDestroyed() &&
      guest.getType() === "webview" &&
      guest.hostWebContents === sender
    );
  } catch {
    return false;
  }
}

export function sanitizeCaptureFileName(name: unknown, fallback: string): string {
  if (typeof name !== "string") return fallback;
  const cleaned = name
    .replace(/[\0\r\n\t/\\]/g, "-")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 120)
    .trim();
  return cleaned || fallback;
}

export function writeFileAtomically(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(
    dir,
    `.${base}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );
  let moved = false;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx", mode: 0o644 });
    fs.renameSync(tmpPath, filePath);
    moved = true;
  } finally {
    if (!moved) {
      try {
        fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure when temp file was never created
      }
    }
  }
}
