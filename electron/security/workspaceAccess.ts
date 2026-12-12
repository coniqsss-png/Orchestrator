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

/** Paths the user explicitly chose via a system open/save dialog. */
export class UserAuthorizedPathSet {
  private readonly paths = new Set<string>();

  add(filePath: string): void {
    if (typeof filePath !== "string" || !filePath.trim()) return;
    const real = tryRealpath(filePath) ?? path.resolve(filePath);
    this.paths.add(real);
  }

  has(filePath: string): boolean {
    if (typeof filePath !== "string" || !filePath.trim()) return false;
    const real = tryRealpath(filePath) ?? path.resolve(filePath);
    return this.paths.has(real);
  }

  clear(): void {
    this.paths.clear();
  }
}

export function isUnderAuthorizedRoots(targetPath: string, roots: Iterable<string>): boolean {
  const realTarget = tryRealpath(targetPath);
  if (!realTarget) return false;
  for (const root of roots) {
    if (!root) continue;
    try {
      const realRoot = fs.realpathSync(path.resolve(root));
      if (isPathInsideOrEqual(realTarget, realRoot)) return true;
    } catch {
      // ignore missing workspace dir
    }
  }
  return false;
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
  if (userPicked.has(targetPath)) return true;
  return isUnderAuthorizedRoots(targetPath, roots);
}
