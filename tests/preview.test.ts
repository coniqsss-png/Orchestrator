import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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

  it("resolves relative cwd inside workspace and blocks out-of-workspace & symlink-escaped cwd", async () => {
    const parent = createTempDir("orchestrator-preview-boundary-");
    const root = path.join(parent, "repo");
    const sub = path.join(root, "sub");
    const outside = path.join(parent, "outside");
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(sub, "index.html"), "<h1>Sub Preview</h1>", "utf8");
    fs.writeFileSync(path.join(outside, "index.html"), "<h1>Outside Secret</h1>", "utf8");
    fs.writeFileSync(
      path.join(outside, "package.json"),
      JSON.stringify({ name: "escaped", scripts: { dev: "vite", build: "vite build" } }),
      "utf8",
    );
    fs.symlinkSync(outside, path.join(root, "frontend"));

    // Symlinked subfolder pointing outside workspace must not be detected as a preview target
    const targets = detectPreviewTargets(root);
    expect(targets.some((t) => t.relativeCwd === "frontend")).toBe(false);

    const service = new PreviewService();
    try {
      // Relative cwd resolves against workspacePath (not process.cwd())
      const relStatic = await service.startDevServer({
        workspacePath: root,
        cwd: "sub",
        command: "__builtin_static__",
      });
      expect(relStatic.devStatus).toBe("running");
      expect(relStatic.devCwd).toBe(sub);
      const res = await fetch(relStatic.detectedUrl!);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("Sub Preview");

      // HEAD request returns 200 with empty body
      const headRes = await fetch(relStatic.detectedUrl!, { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe("");

      // Unreadable file returns HTTP 500 instead of prematurely sending 200 OK
      if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
        const unreadable = path.join(sub, "secret.txt");
        fs.writeFileSync(unreadable, "locked", "utf8");
        fs.chmodSync(unreadable, 0o000);
        try {
          const errRes = await fetch(`${relStatic.detectedUrl!}secret.txt`);
          expect(errRes.status).toBe(500);
        } finally {
          fs.chmodSync(unreadable, 0o644);
        }
      }

      // Relative traversal, absolute external path, and symlink escape are all blocked for dev server
      for (const badCwd of ["../outside", outside, "frontend", "../does-not-exist"]) {
        const blocked = await service.startDevServer({
          workspacePath: root,
          cwd: badCwd,
          command: "__builtin_static__",
        });
        expect(blocked.devStatus).toBe("error");
        expect(blocked.devError).toContain("安全限制");
        expect(blocked.detectedUrl).toBeNull();
        expect(blocked.devCwd).toBe(sub);
      }

      // Same workspace boundary enforcement applies to runBuild
      const blockedBuild = await service.runBuild({
        workspacePath: root,
        cwd: "../outside",
        command: "echo should-not-run",
      });
      expect(blockedBuild.buildStatus).toBe("error");
      expect(blockedBuild.logs.some((log) => log.text.includes("安全限制"))).toBe(true);

      // Relative cwd inside workspace works for runBuild
      const markerPath = path.join(sub, "built-ok.txt");
      const okBuild = await service.runBuild({
        workspacePath: root,
        cwd: "sub",
        command: `${JSON.stringify(process.execPath)} -e "require('node:fs').writeFileSync('built-ok.txt', 'ok')"`,
      });
      expect(okBuild.buildStatus).toBe("building");
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && service.getState(root).buildStatus === "building") {
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(service.getState(root).buildStatus).toBe("success");
      expect(fs.readFileSync(markerPath, "utf8")).toBe("ok");
    } finally {
      await service.stopWorkspace(root);
    }
  });

  it("prevents orphan dev processes and zombie servers under concurrent startDevServer and stopWorkspace", async () => {
    const root = createTempDir("orchestrator-preview-race-");
    fs.writeFileSync(path.join(root, "index.html"), "<h1>Static</h1>", "utf8");

    const service = new PreviewService();
    try {
      // Seed an active static server so the first startDevServer awaits HTTP server close
      const initial = await service.startDevServer({
        workspacePath: root,
        command: "__builtin_static__",
      });
      expect(initial.devStatus).toBe("running");

      const pidAPath = path.join(root, "pid-a.txt");
      const pidBPath = path.join(root, "pid-b.txt");
      const scriptA = path.join(root, "dev-a.cjs");
      const scriptB = path.join(root, "dev-b.cjs");
      fs.writeFileSync(
        scriptA,
        `require("node:fs").writeFileSync(${JSON.stringify(pidAPath)}, String(process.pid)); setTimeout(() => {}, 30000);\n`,
        "utf8",
      );
      fs.writeFileSync(
        scriptB,
        `require("node:fs").writeFileSync(${JSON.stringify(pidBPath)}, String(process.pid)); console.log("Ready at http://localhost:5199/"); setTimeout(() => {}, 30000);\n`,
        "utf8",
      );
      const cmdA = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptA)}`;
      const cmdB = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptB)}`;

      // Race two overlapping startDevServer calls: Call A must be superseded cleanly without spawning an orphan
      const [resA, resB] = await Promise.all([
        service.startDevServer({ workspacePath: root, cwd: root, command: cmdA }),
        service.startDevServer({ workspacePath: root, cwd: root, command: cmdB }),
      ]);
      expect(resA.devStatus).not.toBe("error");
      expect(resB.devStatus).not.toBe("error");

      const readyDeadline = Date.now() + 4000;
      while (Date.now() < readyDeadline) {
        if (service.getState(root).detectedUrl === "http://localhost:5199/" && fs.existsSync(pidBPath)) {
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(service.getState(root).detectedUrl).toBe("http://localhost:5199/");
      expect(fs.existsSync(pidAPath)).toBe(false);
      expect(fs.existsSync(pidBPath)).toBe(true);
      const pidB = Number(fs.readFileSync(pidBPath, "utf8").trim());

      // Stopping workspace must terminate winner process cleanly
      await service.stopWorkspace(root);
      const killDeadline = Date.now() + 3000;
      let pidBAlive = true;
      while (Date.now() < killDeadline) {
        try {
          process.kill(pidB, 0);
          await new Promise((r) => setTimeout(r, 30));
        } catch {
          pidBAlive = false;
          break;
        }
      }
      expect(pidBAlive).toBe(false);

      // Race startDevServer (while closing a static server) against stopWorkspace:
      // must not spawn an untracked child onto the disposed entry or resurrect it
      const seeded = await service.startDevServer({
        workspacePath: root,
        command: "__builtin_static__",
      });
      expect(seeded.devStatus).toBe("running");

      const leakedPidPath = path.join(root, "pid-leaked.txt");
      const scriptLeaked = path.join(root, "dev-leaked.cjs");
      fs.writeFileSync(
        scriptLeaked,
        `require("node:fs").writeFileSync(${JSON.stringify(leakedPidPath)}, String(process.pid)); setTimeout(() => {}, 30000);\n`,
        "utf8",
      );
      const cmdLeaked = `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptLeaked)}`;
      const [racedStart] = await Promise.all([
        service.startDevServer({ workspacePath: root, cwd: root, command: cmdLeaked }),
        service.stopWorkspace(root),
      ]);
      expect(racedStart.devStatus).toBe("stopped");
      await new Promise((r) => setTimeout(r, 150));
      expect(fs.existsSync(leakedPidPath)).toBe(false);

      // Race static server startup directly against stopWorkspace: server must close and not emit running
      const observedRunningAfterStop: string[] = [];
      let stopIssued = false;
      const unsub = service.subscribe((s) => {
        if (stopIssued && s.devStatus === "running" && s.detectedUrl) {
          observedRunningAfterStop.push(s.detectedUrl);
        }
      });
      try {
        const startStaticPromise = service.startDevServer({
          workspacePath: root,
          command: "__builtin_static__",
        });
        stopIssued = true;
        const stopPromise = service.stopWorkspace(root);
        const [staticRes] = await Promise.all([startStaticPromise, stopPromise]);
        expect(staticRes.devStatus).toBe("stopped");
        expect(observedRunningAfterStop).toEqual([]);
        // Calling getState after stopWorkspace starts fresh with empty logs (no zombie entry retained)
        expect(service.getState(root).logs).toEqual([]);
      } finally {
        unsub();
      }
    } finally {
      await service.stopWorkspace(root);
      service.stopAll(true);
    }
  });

  it("treats clearLogs and stopDevServer on missing entries as no-ops without inserting Map entries or probing disk", async () => {
    const unknownDir = createTempDir("orchestrator-preview-unknown-");
    const validDir = createTempDir("orchestrator-preview-known-");
    fs.writeFileSync(path.join(unknownDir, "index.html"), "<h1>Untracked</h1>", "utf8");
    fs.writeFileSync(path.join(validDir, "index.html"), "<h1>Tracked</h1>", "utf8");

    const service = new PreviewService();
    const emitted: string[] = [];
    const unsubscribe = service.subscribe((s) => emitted.push(s.workspacePath));
    const readdirSpy = vi.spyOn(fs, "readdirSync");
    try {
      expect(service.hasEntry(unknownDir)).toBe(false);

      const cleared = service.clearLogs(unknownDir);
      expect(cleared.workspacePath).toBe(path.resolve(unknownDir));
      expect(cleared.logs).toEqual([]);
      expect(cleared.devStatus).toBe("idle");
      expect(service.hasEntry(unknownDir)).toBe(false);

      const stopped = await service.stopDevServer(unknownDir);
      expect(stopped.workspacePath).toBe(path.resolve(unknownDir));
      expect(stopped.devStatus).toBe("idle");
      expect(service.hasEntry(unknownDir)).toBe(false);

      // Neither call should have emitted updates or probed the directory via detectPreviewTargets
      expect(emitted).toEqual([]);
      expect(readdirSpy).not.toHaveBeenCalled();

      // Once an authorized entry exists and has logs, clearLogs clears it and emits cleanly
      const started = await service.startDevServer({
        workspacePath: validDir,
        command: "__builtin_static__",
      });
      expect(service.hasEntry(validDir)).toBe(true);
      expect(started.logs.length).toBeGreaterThan(0);

      const emittedBeforeClear = emitted.length;
      const afterClear = service.clearLogs(validDir);
      expect(afterClear.logs).toEqual([]);
      expect(emitted.length).toBe(emittedBeforeClear + 1);
    } finally {
      readdirSpy.mockRestore();
      unsubscribe();
      await service.stopWorkspace(validDir);
      service.stopAll(true);
    }
  });

  it("upgrades LAN URL to loopback, blocks hijack by unrelated loopback ports in runtime logs, and clears detectedUrl on stopDevServer (B12)", async () => {
    const root = createTempDir("orchestrator-preview-b12-");
    const script = path.join(root, "dev-b12.cjs");
    fs.writeFileSync(
      script,
      [
        'console.log("  Network: http://192.168.1.9:5173/");',
        'setTimeout(() => console.log("  Local:   http://localhost:5173/"), 30);',
        'setTimeout(() => console.log("Proxying /api -> http://localhost:3001/health"), 80);',
        'setTimeout(() => console.error("ECONNREFUSED http://127.0.0.1:8080/graphql"), 120);',
        'setTimeout(() => console.log("READY_ALL_LOGS_EMITTED"), 160);',
        "setTimeout(() => {}, 30000);",
      ].join("\n"),
      "utf8",
    );

    const service = new PreviewService();
    const observedUrls: Array<string | null> = [];
    const unsubscribe = service.subscribe((s) => observedUrls.push(s.detectedUrl));
    try {
      await service.startDevServer({
        workspacePath: root,
        cwd: root,
        command: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`,
      });

      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        if (service.getState(root).logs.some((l) => l.text.includes("READY_ALL_LOGS_EMITTED"))) {
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }

      const runningState = service.getState(root);
      expect(runningState.logs.some((l) => l.text.includes("READY_ALL_LOGS_EMITTED"))).toBe(true);
      // Upgraded cleanly from LAN IP to loopback, and NEVER hijacked to :3001 or :8080
      expect(runningState.detectedUrl).toBe("http://localhost:5173/");
      expect(observedUrls).toContain("http://192.168.1.9:5173/");
      expect(observedUrls).toContain("http://localhost:5173/");
      expect(observedUrls).not.toContain("http://localhost:3001/health");
      expect(observedUrls).not.toContain("http://127.0.0.1:8080/graphql");

      // stopDevServer MUST reset detectedUrl to null and mark status stopped
      const stopped = await service.stopDevServer(root);
      expect(stopped.devStatus).toBe("stopped");
      expect(stopped.detectedUrl).toBeNull();
      expect(service.getState(root).detectedUrl).toBeNull();
    } finally {
      unsubscribe();
      await service.stopWorkspace(root);
      service.stopAll(true);
    }
  });

  it("hardens builtin static preview against non-GET methods, non-loopback Host headers, and dotfile/symlink leaks", async () => {
    const root = createTempDir("orchestrator-static-sec-");
    fs.writeFileSync(path.join(root, "index.html"), "<h1>OK</h1>", "utf8");
    fs.writeFileSync(path.join(root, ".env"), "SECRET=1\n", "utf8");
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.writeFileSync(path.join(root, ".git", "config"), "[core]\n", "utf8");
    fs.symlinkSync(path.join(root, ".env"), path.join(root, "public-env-alias.txt"));

    const service = new PreviewService();
    const requestRaw = (
      urlStr: string,
      method: string,
      headers?: Record<string, string>,
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const parsed = new URL(urlStr);
        const req = http.request(
          {
            hostname: parsed.hostname,
            port: parsed.port,
            path: parsed.pathname,
            method,
            headers,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req.on("error", reject);
        req.end();
      });

    try {
      const started = await service.startDevServer({
        workspacePath: root,
        command: "__builtin_static__",
      });
      expect(started.devStatus).toBe("running");
      const baseUrl = started.detectedUrl!;

      // Valid GET gets security headers
      const okRes = await requestRaw(`${baseUrl}index.html`, "GET");
      expect(okRes.status).toBe(200);
      expect(okRes.headers["cache-control"]).toBe("no-store");
      expect(okRes.headers["x-content-type-options"]).toBe("nosniff");

      // Non-GET/HEAD -> 405
      const postRes = await requestRaw(`${baseUrl}index.html`, "POST");
      expect(postRes.status).toBe(405);
      expect(postRes.headers.allow).toBe("GET, HEAD");

      // Non-loopback Host header -> 403 (DNS rebinding guard)
      const rebindRes = await requestRaw(`${baseUrl}index.html`, "GET", { Host: "evil.example:80" });
      expect(rebindRes.status).toBe(403);

      // Dotfiles & dot-directories & symlinks to dotfiles -> 403 (never SPA fallback 200)
      expect((await requestRaw(`${baseUrl}.env`, "GET")).status).toBe(403);
      expect((await requestRaw(`${baseUrl}.git/config`, "GET")).status).toBe(403);
      expect((await requestRaw(`${baseUrl}public-env-alias.txt`, "GET")).status).toBe(403);
    } finally {
      await service.stopWorkspace(root);
      service.stopAll(true);
    }
  });

  it("ignores symlinked or oversized package.json, blocks NUL/outside preview cwds pre-stat, and marks entries disposed in stopAll (B36)", async () => {
    const outer = createTempDir("orch-b36-prev-outer-");
    const ws = createTempDir("orch-b36-prev-ws-");

    // 1. Symlinked package.json pointing outside workspace MUST be ignored
    const outsidePkg = path.join(outer, "package.json");
    fs.writeFileSync(
      outsidePkg,
      JSON.stringify({ name: "outside", scripts: { dev: "vite" }, dependencies: { vite: "^6.0.0" } }),
      "utf8",
    );
    const subSymlink = path.join(ws, "web");
    fs.mkdirSync(subSymlink, { recursive: true });
    fs.symlinkSync(outsidePkg, path.join(subSymlink, "package.json"));

    // 2. Oversized (> 256 KiB) package.json MUST be ignored
    const subBig = path.join(ws, "frontend");
    fs.mkdirSync(subBig, { recursive: true });
    fs.writeFileSync(
      path.join(subBig, "package.json"),
      JSON.stringify({
        name: "huge",
        scripts: { dev: "vite" },
        pad: "a".repeat(300 * 1024),
      }),
      "utf8",
    );

    expect(detectPreviewTargets(ws)).toEqual([]);

    // 3. NUL byte and out-of-workspace cwd rejected with identical containment errors before probing disk
    const service = new PreviewService();
    try {
      const nulRes = await service.startDevServer({
        workspacePath: ws,
        cwd: "sub\0evil",
        command: "__builtin_static__",
      });
      expect(nulRes.devStatus).toBe("error");
      expect(nulRes.devError).toContain("路径无效");

      const outsideExisting = await service.startDevServer({
        workspacePath: ws,
        cwd: outer,
        command: "__builtin_static__",
      });
      const outsideMissing = await service.startDevServer({
        workspacePath: ws,
        cwd: path.join(outer, "definitely-missing-dir"),
        command: "__builtin_static__",
      });
      expect(outsideExisting.devStatus).toBe("error");
      expect(outsideMissing.devStatus).toBe("error");
      expect(outsideExisting.devError).toContain("必须位于当前工作区内");
      expect(outsideMissing.devError).toContain("必须位于当前工作区内");

      // 4. stopAll marks managed entries disposed and clears map so late child-exit callbacks emit nothing
      const emittedAfterStop: number[] = [];
      let listening = false;
      service.subscribe(() => {
        if (listening) emittedAfterStop.push(1);
      });
      const liveWs = createTempDir("orch-b36-prev-live-");
      await service.startDevServer({
        workspacePath: liveWs,
        command: `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000)"`,
      });
      listening = true;
      service.stopAll(true);
      await new Promise((r) => setTimeout(r, 150));
      expect(emittedAfterStop).toEqual([]);
    } finally {
      service.stopAll(true);
    }
  });
});
