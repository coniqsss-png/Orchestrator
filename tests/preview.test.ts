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
    // Strips OSC ST-terminated hyperlinks as well as CSI sequences
    const oscHyperlink = "\u001b]8;;http://localhost:5173\u001b\\http://localhost:5173/\u001b]8;;\u001b\\";
    expect(stripAnsi(oscHyperlink)).toBe("http://localhost:5173/");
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

  it("handles missing cwd cleanly and reassembles split stdout chunks when detecting preview URLs", async () => {
    const root = createTempDir("orchestrator-preview-chunks-");
    const service = new PreviewService();
    try {
      const missingCwdState = await service.startDevServer({
        workspacePath: root,
        cwd: path.join(root, "does-not-exist"),
        command: "echo hi",
      });
      expect(missingCwdState.devStatus).toBe("error");
      expect(missingCwdState.devError).toContain("不存在");

      // Emit a localhost URL split mid-port across two stdout flushes to verify debounced framing
      const observedUrls: string[] = [];
      const unsubscribe = service.subscribe((s) => {
        if (s.detectedUrl) observedUrls.push(s.detectedUrl);
      });
      try {
        await service.startDevServer({
          workspacePath: root,
          cwd: root,
          command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('Ready at http://localhost:51'); setTimeout(() => { process.stdout.write('73/app\\n'); setTimeout(() => {}, 5000); }, 25);"`,
        });

        const started = Date.now();
        while (Date.now() - started < 3000) {
          const cur = service.getState(root);
          if (cur.detectedUrl) break;
          await new Promise((r) => setTimeout(r, 25));
        }

        const finalState = service.getState(root);
        expect(finalState.detectedUrl).toBe("http://localhost:5173/app");
        expect(finalState.devStatus).toBe("running");
        expect(observedUrls).not.toContain("http://localhost:51");
      } finally {
        unsubscribe();
      }

      // Even if a LAN IP chunk stalls past debounce (>70ms), a longer extending URL supersedes it
      await service.startDevServer({
        workspacePath: root,
        cwd: root,
        command: `${JSON.stringify(process.execPath)} -e "process.stdout.write('Network: http://192.168.1.5:51'); setTimeout(() => { process.stdout.write('73/app\\n'); setTimeout(() => {}, 5000); }, 110);"`,
      });
      const lanDeadline = Date.now() + 3000;
      while (Date.now() < lanDeadline) {
        if (service.getState(root).detectedUrl === "http://192.168.1.5:5173/app") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(service.getState(root).detectedUrl).toBe("http://192.168.1.5:5173/app");
    } finally {
      await service.stopWorkspace(root);
    }
  });
});
