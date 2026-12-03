import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const DEFAULT_APP_NAME = "Orchestrator";
export const DEV_BUNDLE_ID = "com.coniqs.orchestrator.dev";
export const PROD_BUNDLE_ID = "com.coniqs.orchestrator";
export const HELPER_SUFFIXES = ["", " (GPU)", " (Plugin)", " (Renderer)"];

const VALID_PLIST_KEY = /^[A-Za-z0-9_.-]+$/;

function assertPlistKey(key) {
  if (typeof key !== "string" || !VALID_PLIST_KEY.test(key)) {
    throw new Error(`Invalid Info.plist key: ${String(key)}`);
  }
}

export function readPlistValue(plistPath, key) {
  assertPlistKey(key);
  if (!fs.existsSync(plistPath)) return null;
  try {
    return execFileSync("/usr/libexec/PlistBuddy", ["-c", `Print :${key}`, plistPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function setPlistValue(plistPath, key, value) {
  assertPlistKey(key);
  if (!fs.existsSync(plistPath)) {
    throw new Error(`Info.plist not found: ${plistPath}`);
  }
  const escaped = String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"');
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Set :${key} "${escaped}"`, plistPath], {
      stdio: "ignore",
    });
  } catch {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Add :${key} string "${escaped}"`, plistPath], {
      stdio: "ignore",
    });
  }
}

export function deletePlistKey(plistPath, key) {
  assertPlistKey(key);
  if (!fs.existsSync(plistPath)) return;
  try {
    execFileSync("/usr/libexec/PlistBuddy", ["-c", `Delete :${key}`, plistPath], {
      stdio: "ignore",
    });
  } catch {
    // Key already absent
  }
}

function filesAreEqual(pathA, pathB) {
  try {
    if (!fs.existsSync(pathA) || !fs.existsSync(pathB)) return false;
    const statA = fs.statSync(pathA);
    const statB = fs.statSync(pathB);
    if (!statA.isFile() || !statB.isFile() || statA.size !== statB.size) return false;
    return fs.readFileSync(pathA).equals(fs.readFileSync(pathB));
  } catch {
    return false;
  }
}

function resolveHelperSource(frameworksDir, appName, suffix) {
  const brandedName = `${appName} Helper${suffix}.app`;
  const stockName = `Electron Helper${suffix}.app`;
  const brandedPath = path.join(frameworksDir, brandedName);
  const stockPath = path.join(frameworksDir, stockName);
  if (fs.existsSync(brandedPath)) {
    return { currentPath: brandedPath, targetPath: brandedPath, helperBaseName: `${appName} Helper${suffix}` };
  }
  if (fs.existsSync(stockPath)) {
    return { currentPath: stockPath, targetPath: brandedPath, helperBaseName: `${appName} Helper${suffix}` };
  }
  return null;
}

export function isMacAppBundleBranded({
  appBundle,
  appName = DEFAULT_APP_NAME,
  bundleId,
  executableName,
  iconFile = `${appName}.icns`,
  iconSourcePath,
}) {
  const contentsDir = path.join(appBundle, "Contents");
  const plistPath = path.join(contentsDir, "Info.plist");
  const execPath = path.join(contentsDir, "MacOS", executableName);
  const targetIconPath = path.join(contentsDir, "Resources", iconFile);

  if (!fs.existsSync(plistPath) || !fs.existsSync(execPath)) {
    return false;
  }

  if (
    readPlistValue(plistPath, "CFBundleName") !== appName ||
    readPlistValue(plistPath, "CFBundleDisplayName") !== appName ||
    readPlistValue(plistPath, "CFBundleIdentifier") !== bundleId ||
    readPlistValue(plistPath, "CFBundleExecutable") !== executableName ||
    readPlistValue(plistPath, "CFBundleIconFile") !== iconFile
  ) {
    return false;
  }

  if (iconSourcePath && !filesAreEqual(iconSourcePath, targetIconPath)) {
    return false;
  }

  const frameworksDir = path.join(contentsDir, "Frameworks");
  const helperBundleId = `${bundleId}.helper`;
  for (const suffix of HELPER_SUFFIXES) {
    const helperBaseName = `${appName} Helper${suffix}`;
    const helperBundle = path.join(frameworksDir, `${helperBaseName}.app`);
    const helperPlist = path.join(helperBundle, "Contents", "Info.plist");
    const helperExec = path.join(helperBundle, "Contents", "MacOS", helperBaseName);
    if (!fs.existsSync(helperPlist) || !fs.existsSync(helperExec)) {
      return false;
    }
    if (
      readPlistValue(helperPlist, "CFBundleName") !== helperBaseName ||
      readPlistValue(helperPlist, "CFBundleDisplayName") !== helperBaseName ||
      readPlistValue(helperPlist, "CFBundleExecutable") !== helperBaseName ||
      readPlistValue(helperPlist, "CFBundleIdentifier") !== helperBundleId
    ) {
      return false;
    }
  }

  return true;
}

export function brandMacAppBundle({
  appBundle,
  appName = DEFAULT_APP_NAME,
  bundleId,
  executableName,
  iconFile = `${appName}.icns`,
  iconSourcePath,
  version,
  removeAsarIntegrity = false,
  codesign = true,
}) {
  const contentsDir = path.join(appBundle, "Contents");
  const resourcesDir = path.join(contentsDir, "Resources");
  const frameworksDir = path.join(contentsDir, "Frameworks");
  const plistPath = path.join(contentsDir, "Info.plist");

  // Rename main executable if requested
  const macOsDir = path.join(contentsDir, "MacOS");
  const targetExec = path.join(macOsDir, executableName);
  if (!fs.existsSync(targetExec)) {
    const stockExec = path.join(macOsDir, "Electron");
    if (fs.existsSync(stockExec)) {
      fs.renameSync(stockExec, targetExec);
    }
  }

  // Install branded icon
  if (iconSourcePath && fs.existsSync(iconSourcePath)) {
    fs.mkdirSync(resourcesDir, { recursive: true });
    const stockIcns = path.join(resourcesDir, "electron.icns");
    const targetIcns = path.join(resourcesDir, iconFile);
    if (stockIcns.toLowerCase() !== targetIcns.toLowerCase()) {
      fs.rmSync(stockIcns, { force: true });
    }
    if (path.resolve(iconSourcePath) !== path.resolve(targetIcns)) {
      fs.copyFileSync(iconSourcePath, targetIcns);
    }
  }

  // Patch main Info.plist
  setPlistValue(plistPath, "CFBundleName", appName);
  setPlistValue(plistPath, "CFBundleDisplayName", appName);
  setPlistValue(plistPath, "CFBundleIdentifier", bundleId);
  setPlistValue(plistPath, "CFBundleExecutable", executableName);
  setPlistValue(plistPath, "CFBundleIconFile", iconFile);
  if (version) {
    setPlistValue(plistPath, "CFBundleShortVersionString", version);
    setPlistValue(plistPath, "CFBundleVersion", version);
  }
  if (removeAsarIntegrity) {
    deletePlistKey(plistPath, "ElectronAsarIntegrity");
  }

  // Rename & patch nested Electron Helper apps so macOS & Electron resolve them cleanly
  const helperBundleId = `${bundleId}.helper`;
  for (const suffix of HELPER_SUFFIXES) {
    const helperInfo = resolveHelperSource(frameworksDir, appName, suffix);
    if (!helperInfo) continue;

    if (helperInfo.currentPath.toLowerCase() !== helperInfo.targetPath.toLowerCase()) {
      fs.rmSync(helperInfo.targetPath, { recursive: true, force: true });
      fs.renameSync(helperInfo.currentPath, helperInfo.targetPath);
    }

    const helperMacOsDir = path.join(helperInfo.targetPath, "Contents", "MacOS");
    const targetHelperExec = path.join(helperMacOsDir, helperInfo.helperBaseName);
    const stockHelperExec = path.join(helperMacOsDir, `Electron Helper${suffix}`);
    if (!fs.existsSync(targetHelperExec) && fs.existsSync(stockHelperExec)) {
      fs.renameSync(stockHelperExec, targetHelperExec);
    }

    const helperPlist = path.join(helperInfo.targetPath, "Contents", "Info.plist");
    if (!fs.existsSync(helperPlist)) continue;
    setPlistValue(helperPlist, "CFBundleName", helperInfo.helperBaseName);
    setPlistValue(helperPlist, "CFBundleDisplayName", helperInfo.helperBaseName);
    setPlistValue(helperPlist, "CFBundleExecutable", helperInfo.helperBaseName);
    setPlistValue(helperPlist, "CFBundleIdentifier", helperBundleId);
  }

  // Bump bundle mtime so Finder / Dock refreshes bundle metadata
  const now = new Date();
  try {
    fs.utimesSync(appBundle, now, now);
  } catch {
    // ignore
  }

  if (codesign) {
    try {
      execFileSync("codesign", ["--force", "--deep", "--sign", "-", appBundle], {
        stdio: ["ignore", "ignore", "pipe"],
        encoding: "utf8",
      });
    } catch (error) {
      const detail =
        error && typeof error === "object" && "stderr" in error && error.stderr
          ? String(error.stderr).trim()
          : error instanceof Error
            ? error.message
            : String(error);
      throw new Error(`codesign failed for ${appBundle}: ${detail}`);
    }
  }
}
