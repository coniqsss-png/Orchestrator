import { execFile } from "node:child_process";
import fs from "node:fs";
import { shell } from "electron";
import type { LocalFileOpenRequest, LocalFileOpenResult } from "../../shared/types";
import {
  readAuthorizedLocalTarget,
  readLocalTarget,
  resolveAuthorizedLocalTarget,
  resolveLocalTargetPath,
  safeExists,
  searchWorkspaceContent,
  writeLocalFile,
} from "./localPathResolver";

export {
  readAuthorizedLocalTarget,
  readLocalTarget,
  resolveAuthorizedLocalTarget,
  resolveLocalTargetPath,
  searchWorkspaceContent,
  writeLocalFile,
};

interface EditorCandidate {
  name: string;
  binary: string;
  buildArgs: (filePath: string, line?: number) => string[];
}

const MACOS_EDITORS: EditorCandidate[] = [
  {
    name: "Antigravity",
    binary: "/Applications/Antigravity.app/Contents/Resources/app/bin/antigravity",
    buildArgs: (filePath, line) => (line ? ["--goto", `${filePath}:${line}`] : [filePath]),
  },
  {
    name: "Cursor",
    binary: "/Applications/Cursor.app/Contents/Resources/app/bin/cursor",
    buildArgs: (filePath, line) => (line ? ["--goto", `${filePath}:${line}`] : [filePath]),
  },
  {
    name: "VS Code",
    binary: "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    buildArgs: (filePath, line) => (line ? ["--goto", `${filePath}:${line}`] : [filePath]),
  },
  {
    name: "Zed",
    binary: "/opt/homebrew/bin/zed",
    buildArgs: (filePath, line) => (line ? [`${filePath}:${line}`] : [filePath]),
  },
];

async function tryLaunchEditor(filePath: string, line?: number): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  const safeLine =
    typeof line === "number" && Number.isInteger(line) && line > 0 ? line : undefined;

  for (const editor of MACOS_EDITORS) {
    if (!safeExists(editor.binary)) continue;
    const launched = await new Promise<boolean>((resolve) => {
      execFile(
        editor.binary,
        editor.buildArgs(filePath, safeLine),
        { timeout: 10_000 },
        (error) => {
          resolve(!error);
        },
      );
    });
    if (launched) return editor.name;
  }
  return null;
}

export async function openResolvedLocalTarget(
  resolved: string,
  input: Pick<LocalFileOpenRequest, "line" | "revealInFinder">,
): Promise<LocalFileOpenResult> {
  if (input.revealInFinder) {
    shell.showItemInFolder(resolved);
    return { ok: true, resolvedPath: resolved, openedWith: "Finder" };
  }

  let isDir = false;
  try {
    isDir = fs.statSync(resolved).isDirectory();
  } catch {
    // ignore
  }

  if (isDir) {
    const openErr = await shell.openPath(resolved);
    if (openErr) {
      return { ok: false, resolvedPath: resolved, error: openErr };
    }
    return { ok: true, resolvedPath: resolved, openedWith: "Finder" };
  }

  const launchedEditor = await tryLaunchEditor(resolved, input.line);
  if (launchedEditor) {
    return { ok: true, resolvedPath: resolved, openedWith: launchedEditor };
  }

  const openErr = await shell.openPath(resolved);
  if (openErr) {
    return { ok: false, resolvedPath: resolved, error: openErr };
  }
  return { ok: true, resolvedPath: resolved, openedWith: "默认应用" };
}

export async function openLocalTarget(input: LocalFileOpenRequest): Promise<LocalFileOpenResult> {
  const resolved = resolveLocalTargetPath(input.targetPath, input.cwd, input.hintPaths);
  if (!resolved) {
    return {
      ok: false,
      error: `未在本地找到路径：${input.targetPath}`,
    };
  }
  return openResolvedLocalTarget(resolved, input);
}
