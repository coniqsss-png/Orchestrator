import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  detectPreviewTargets,
  extractLocalPreviewUrl,
  PreviewService,
  stripAnsi,
} from "../electron/preview/PreviewService";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("PreviewService helpers", () => {
  it("strips ANSI color codes and extracts normalized localhost preview URLs", () => {
    const viteLine = "\u001b[32m  ➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m";
    expect(stripAnsi(viteLine)).toContain("http://localhost:5173/");
    expect(extractLocalPreviewUrl(viteLine)).toBe("http://localhost:5173/");

    expect(extractLocalPreviewUrl("Listening on http://0.0.0.0:3000/app")).toBe(
      "http://localhost:3000/app",
    );
    expect(extractLocalPreviewUrl("Ready at http://[::1]:4173/")).toBe(
      "http://localhost:4173/",
    );
    expect(extractLocalPreviewUrl("See docs at https://vitejs.dev/guide/")).toBeNull();
  });

  it("detects frontend Vue+Vite subfolder ahead of backend in a multi-folder project", () => {
    const root = createTempDir("orchestrator-preview-multi-");
    fs.mkdirSync(path.join(root, "frontend"), { recursive: true });
    fs.mkdirSync(path.join(root, "backend"), { recursive: true });

    fs.writeFileSync(
      path.join(root, "frontend", "package.json"),
      JSON.stringify({
        name: "teacher-frontend",
        scripts: { dev: "vite", build: "vue-tsc --noEmit && vite build" },
        dependencies: { vue: "^3.5.0" },
        devDependencies: { vite: "^6.0.0" },
      }),
    );
    fs.writeFileSync(
      path.join(root, "backend", "package.json"),
      JSON.stringify({
        name: "teacher-backend",
        scripts: { dev: "tsx watch src/index.ts" },
        dependencies: { express: "^4.21.0" },
      }),
    );

    const targets = detectPreviewTargets(root);
    expect(targets.length).toBe(2);
    expect(targets[0].relativeCwd).toBe("frontend");
    expect(targets[0].framework).toBe("Vue + Vite");
    expect(targets[0].devCommand).toBe("npm run dev");
    expect(targets[0].buildCommand).toBe("npm run build");
  });

  it("falls back to built-in static HTML preview and serves files cleanly", async () => {
    const root = createTempDir("orchestrator-preview-static-");
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Orchestrator Preview</h1>");

    const targets = detectPreviewTargets(root);
    expect(targets).toHaveLength(1);
    expect(targets[0].framework).toBe("Static HTML");
    expect(targets[0].devCommand).toBe("__builtin_static__");

    const service = new PreviewService();
    try {
      const started = await service.startDevServer({ workspacePath: root });
      expect(started.devStatus).toBe("running");
      expect(started.detectedUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);

      const response = await fetch(started.detectedUrl!);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Orchestrator Preview");
    } finally {
      await service.stopDevServer(root);
    }
  });
});
