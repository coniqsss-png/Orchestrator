import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { WorktreeLockHolder, WorktreeLockState } from "../../shared/types";

const execFileAsync = promisify(execFile);

export type WorktreeLeaseMetadata = Omit<
  WorktreeLockHolder,
  "leaseId" | "worktreeKey" | "state" | "startedAt" | "survivingPgid"
>;

export interface WorktreeWriteLease {
  readonly leaseId: string;
  readonly keys: readonly string[];
  readonly holder: WorktreeLockHolder;
  getState(): WorktreeLockState;
  markStopping(): void;
  markStuck(survivingPgid?: number): void;
  isReleased(): boolean;
  release(options?: { force?: boolean }): void;
}

export type WorktreeAcquireResult =
  | { ok: true; lease: WorktreeWriteLease }
  | { ok: false; holder: WorktreeLockHolder; conflictKey: string; error: string };

export interface WorktreeWriteGateOptions {
  resolveKey?: (cwd: string) => Promise<string>;
  isProcessGroupAlive?: (pgid: number) => boolean;
  stuckPollIntervalMs?: number;
}

interface InternalLease extends WorktreeWriteLease {
  state: WorktreeLockState;
  survivingPgid?: number;
  survivingPgids: Set<number>;
  released: boolean;
  pollTimer?: NodeJS.Timeout;
  snapshot(key?: string): WorktreeLockHolder;
}

interface InternalWaiter {
  waiterId: string;
  key: string;
  threadId: string;
  canceled: boolean;
  onReady: () => void | Promise<void>;
}

/** Checks whether a POSIX process group (or Windows PID) still has a live process. */
export function isManagedProcessGroupAlive(pgid: number): boolean {
  if (!Number.isInteger(pgid) || pgid <= 0) return false;
  try {
    process.kill(process.platform === "win32" ? pgid : -pgid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means the process group exists and is owned by another user.
    return code === "EPERM";
  }
}

async function resolveExistingDirectory(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  const stat = await fs.stat(abs).catch(() => null);
  if (stat) {
    return stat.isDirectory() ? abs : path.dirname(abs);
  }
  let cursor = path.dirname(abs);
  for (let i = 0; i < 64; i += 1) {
    const parentStat = await fs.stat(cursor).catch(() => null);
    if (parentStat?.isDirectory()) return cursor;
    const next = path.dirname(cursor);
    if (next === cursor) break;
    cursor = next;
  }
  return path.dirname(abs);
}

/**
 * Resolves the canonical single-writer identity for a workspace directory or file path.
 *
 * - Inside a Git repository, uses `realpath(git rev-parse --absolute-git-dir)` so:
 *   - Subdirectories (`repo/app`, `repo/web`) and symlinks to the same worktree share ONE lock.
 *   - Linked Git worktrees (`.git/worktrees/<name>`) each get their OWN independent lock and can
 *     concurrently edit the same file without blocking one another or the main worktree.
 * - Outside Git, falls back to `dir:<realpath(existingDir)>`.
 */
export async function resolveWorktreeKey(targetPath: string): Promise<string> {
  const dir = await resolveExistingDirectory(targetPath);
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--absolute-git-dir"], {
      cwd: dir,
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    });
    const rawGitDir = stdout.trim();
    if (rawGitDir) {
      const realGitDir = await fs
        .realpath(path.resolve(dir, rawGitDir))
        .catch(() => path.resolve(dir, rawGitDir));
      return `git:${realGitDir}`;
    }
  } catch {
    // Non-Git directory or unreadable git metadata: fall back to canonical directory path.
  }
  const realDir = await fs.realpath(dir).catch(() => dir);
  return `dir:${realDir}`;
}

export function formatWorktreeBusyError(holder: WorktreeLockHolder): string {
  const actor = holder.memberHandle
    ? `@${holder.memberHandle}`
    : holder.label || "另一个写入任务";
  const threadPart = holder.threadTitle ? `（会话「${holder.threadTitle}」）` : "";
  if (holder.state === "stopping") {
    return `当前工作树正在等待 ${actor}${threadPart} 停止并退出子进程，退出完成前暂不能写入。`;
  }
  if (holder.state === "stuck") {
    const pidHint = holder.survivingPgid ? `（PGID ${holder.survivingPgid}）` : "";
    return `当前工作树的上一个受管进程 ${actor}${threadPart}${pidHint} 尚未完全退出，为保护工作区暂未释放写锁；待其退出后将自动解锁。`;
  }
  return `当前工作树正由 ${actor}${threadPart} 执行写入操作，已拦截并发写入。你可以等待当前任务结束，或新建隔离工作树并行处理。`;
}

function keysConflict(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.startsWith("dir:") && b.startsWith("dir:")) {
    const dirA = a.slice(4);
    const dirB = b.slice(4);
    const relAB = path.relative(dirA, dirB);
    if (relAB === "" || (!relAB.startsWith("..") && !path.isAbsolute(relAB))) {
      return true;
    }
    const relBA = path.relative(dirB, dirA);
    if (relBA === "" || (!relBA.startsWith("..") && !path.isAbsolute(relBA))) {
      return true;
    }
  }
  return false;
}

/**
 * Main-process single-writer coordinator keyed by canonical Git worktree identity.
 *
 * - Default `tryAcquire` is non-blocking and atomic across multiple keys (sorted lexicographically
 *   to make multi-worktree acquisition such as adoption deadlock-free).
 * - Optional FIFO waiter queue wakes strictly when the conflicting key is released.
 * - `releaseWithProcessCheck` refuses to unlock while a cancelled/timed-out process group is still
 *   alive, keeping the lease in `stuck` state until the OS confirms exit.
 */
export class WorktreeWriteGate {
  private readonly activeLeases = new Map<string, InternalLease>();
  private readonly waitersByKey = new Map<string, InternalWaiter[]>();
  private readonly waiterById = new Map<string, InternalWaiter>();
  private readonly resolveKeyFn: (cwd: string) => Promise<string>;
  private readonly isProcessGroupAliveFn: (pgid: number) => boolean;
  private readonly stuckPollIntervalMs: number;
  private readonly changeListeners = new Set<(key: string) => void>();
  private shuttingDown = false;

  constructor(options?: WorktreeWriteGateOptions) {
    this.resolveKeyFn = options?.resolveKey ?? resolveWorktreeKey;
    this.isProcessGroupAliveFn = options?.isProcessGroupAlive ?? isManagedProcessGroupAlive;
    this.stuckPollIntervalMs = Math.max(15, Math.floor(options?.stuckPollIntervalMs ?? 250));
  }

  resolveKey(targetPath: string): Promise<string> {
    return this.resolveKeyFn(targetPath);
  }

  onKeyReleased(listener: (key: string) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  isProcessGroupAlive(pgid: number): boolean {
    return this.isProcessGroupAliveFn(pgid);
  }

  private findConflictingLease(
    key: string,
  ): { conflictKey: string; lease: InternalLease } | undefined {
    const exact = this.activeLeases.get(key);
    if (exact) return { conflictKey: key, lease: exact };
    if (key.startsWith("dir:")) {
      for (const [activeKey, lease] of this.activeLeases.entries()) {
        if (activeKey.startsWith("dir:") && keysConflict(key, activeKey)) {
          return { conflictKey: activeKey, lease };
        }
      }
    }
    return undefined;
  }

  beginShutdown(): void {
    this.shuttingDown = true;
    for (const waiter of this.waiterById.values()) {
      waiter.canceled = true;
    }
    this.waiterById.clear();
    this.waitersByKey.clear();
    for (const listener of this.changeListeners) {
      try {
        listener("");
      } catch {
        // ignore listener errors
      }
    }
  }

  dispose(): void {
    this.beginShutdown();
    const seen = new Set<InternalLease>();
    for (const lease of this.activeLeases.values()) {
      if (seen.has(lease)) continue;
      seen.add(lease);
      if (lease.pollTimer) {
        clearInterval(lease.pollTimer);
        lease.pollTimer = undefined;
      }
    }
  }

  getHolder(key: string): WorktreeLockHolder | undefined {
    const conflict = this.findConflictingLease(key);
    return conflict?.lease.snapshot(conflict.conflictKey);
  }

  async getHolderForPath(targetPath: string): Promise<WorktreeLockHolder | undefined> {
    const key = await this.resolveKeyFn(targetPath);
    return this.getHolder(key);
  }

  listHolders(): WorktreeLockHolder[] {
    const out: WorktreeLockHolder[] = [];
    for (const [key, lease] of this.activeLeases.entries()) {
      out.push(lease.snapshot(key));
    }
    return out;
  }

  formatBusyError(holder: WorktreeLockHolder): string {
    return formatWorktreeBusyError(holder);
  }

  tryAcquire(keys: readonly string[], meta: WorktreeLeaseMetadata): WorktreeAcquireResult {
    const sortedKeys = Array.from(new Set(keys.filter(Boolean))).sort();
    if (sortedKeys.length === 0) {
      throw new Error("WorktreeWriteGate.tryAcquire requires at least one worktree key.");
    }
    if (this.shuttingDown) {
      const holder: WorktreeLockHolder = {
        leaseId: "shutdown",
        worktreeKey: sortedKeys[0],
        kind: meta.kind,
        state: "stopping",
        label: "应用正在退出",
        startedAt: new Date().toISOString(),
      };
      return {
        ok: false,
        holder,
        conflictKey: sortedKeys[0],
        error: "应用正在退出并清理受管进程，暂不接受新的写入任务。",
      };
    }

    for (const key of sortedKeys) {
      const conflict = this.findConflictingLease(key);
      if (conflict) {
        const holder = conflict.lease.snapshot(conflict.conflictKey);
        return {
          ok: false,
          holder,
          conflictKey: conflict.conflictKey,
          error: formatWorktreeBusyError(holder),
        };
      }
    }

    const leaseId = `wtl_${randomUUID().slice(0, 12)}`;
    const startedAt = new Date().toISOString();
    const self = this;

    const lease: InternalLease = {
      leaseId,
      keys: sortedKeys,
      state: "running",
      survivingPgids: new Set<number>(),
      released: false,
      get holder(): WorktreeLockHolder {
        return this.snapshot(sortedKeys[0]);
      },
      snapshot(key?: string): WorktreeLockHolder {
        return {
          leaseId,
          worktreeKey: key ?? sortedKeys[0],
          kind: meta.kind,
          state: this.state,
          label: meta.label,
          ...(meta.threadId ? { threadId: meta.threadId } : {}),
          ...(meta.threadTitle ? { threadTitle: meta.threadTitle } : {}),
          ...(meta.memberHandle ? { memberHandle: meta.memberHandle } : {}),
          startedAt,
          ...(this.survivingPgid !== undefined ? { survivingPgid: this.survivingPgid } : {}),
        };
      },
      getState(): WorktreeLockState {
        return this.state;
      },
      markStopping(): void {
        if (!this.released && this.state === "running") {
          this.state = "stopping";
        }
      },
      markStuck(survivingPgid?: number): void {
        if (this.released) return;
        this.state = "stuck";
        if (typeof survivingPgid === "number" && Number.isInteger(survivingPgid) && survivingPgid > 0) {
          this.survivingPgids.add(survivingPgid);
          this.survivingPgid = survivingPgid;
        }
      },
      isReleased(): boolean {
        return this.released;
      },
      release(options?: { force?: boolean }): void {
        if (this.released) return;
        if (this.state === "stuck" && !options?.force) {
          return;
        }
        this.released = true;
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = undefined;
        }
        const freedKeys: string[] = [];
        for (const key of sortedKeys) {
          if (self.activeLeases.get(key) === this) {
            self.activeLeases.delete(key);
            freedKeys.push(key);
          }
        }
        for (const key of freedKeys) {
          self.notifyKeyReleased(key);
        }
      },
    };

    for (const key of sortedKeys) {
      this.activeLeases.set(key, lease);
    }
    return { ok: true, lease };
  }

  async tryAcquireForPaths(
    paths: readonly string[],
    meta: WorktreeLeaseMetadata,
  ): Promise<WorktreeAcquireResult> {
    const keys = await Promise.all(paths.map((p) => this.resolveKeyFn(p)));
    return this.tryAcquire(keys, meta);
  }

  /**
   * Releases a lease ONLY after confirming that any reported surviving process group has exited.
   * Returns `true` if released immediately, or `false` if kept held in `stuck` state pending OS exit.
   */
  releaseWithProcessCheck(
    lease: WorktreeWriteLease,
    survivingPgid?: number | readonly number[],
    confirmedExited = true,
  ): boolean {
    if (lease.isReleased()) return true;
    const internal = lease as InternalLease;
    if (!confirmedExited) {
      const candidates = Array.isArray(survivingPgid)
        ? survivingPgid
        : typeof survivingPgid === "number"
          ? [survivingPgid]
          : [];
      for (const pgid of candidates) {
        if (Number.isInteger(pgid) && pgid > 0 && this.isProcessGroupAliveFn(pgid)) {
          internal.markStuck(pgid);
        }
      }
    }
    for (const pgid of Array.from(internal.survivingPgids)) {
      if (!this.isProcessGroupAliveFn(pgid)) {
        internal.survivingPgids.delete(pgid);
      }
    }
    if (internal.survivingPgids.size > 0) {
      internal.survivingPgid = Array.from(internal.survivingPgids)[0];
      if (!internal.pollTimer) {
        internal.pollTimer = setInterval(() => {
          if (internal.released) {
            if (internal.pollTimer) {
              clearInterval(internal.pollTimer);
              internal.pollTimer = undefined;
            }
            return;
          }
          for (const pgid of Array.from(internal.survivingPgids)) {
            if (!this.isProcessGroupAliveFn(pgid)) {
              internal.survivingPgids.delete(pgid);
            }
          }
          if (internal.survivingPgids.size === 0) {
            internal.survivingPgid = undefined;
            internal.release({ force: true });
          } else {
            internal.survivingPgid = Array.from(internal.survivingPgids)[0];
          }
        }, this.stuckPollIntervalMs);
        internal.pollTimer.unref?.();
      }
      return false;
    }
    internal.release({ force: true });
    return true;
  }

  /**
   * Acquires all requested keys atomically, waiting briefly when blocked by a transient holder
   * (e.g. concurrent adoption clicks) so the caller can re-verify against the updated repository state.
   */
  async acquireWhenFreeForPaths(
    paths: readonly string[],
    meta: WorktreeLeaseMetadata,
    options?: {
      timeoutMs?: number;
      waitOnlyIfHolderKind?: readonly WorktreeLockHolder["kind"][];
    },
  ): Promise<WorktreeAcquireResult> {
    const keys = await Promise.all(paths.map((p) => this.resolveKeyFn(p)));
    const first = this.tryAcquire(keys, meta);
    if (first.ok) return first;
    if (
      this.shuttingDown ||
      (options?.waitOnlyIfHolderKind &&
        !options.waitOnlyIfHolderKind.includes(first.holder.kind))
    ) {
      return first;
    }
    const timeoutMs = Math.max(50, Math.floor(options?.timeoutMs ?? 5_000));
    const deadline = Date.now() + timeoutMs;

    return new Promise<WorktreeAcquireResult>((resolve) => {
      let lastFailure = first;
      let timer: NodeJS.Timeout | undefined;
      let settled = false;

      const finish = (res: WorktreeAcquireResult) => {
        if (settled) return;
        settled = true;
        unsub();
        if (timer) clearTimeout(timer);
        resolve(res);
      };

      const attempt = () => {
        if (settled) return;
        const next = this.tryAcquire(keys, meta);
        if (next.ok) {
          finish(next);
          return;
        }
        lastFailure = next;
        if (
          this.shuttingDown ||
          Date.now() >= deadline ||
          (options?.waitOnlyIfHolderKind &&
            !options.waitOnlyIfHolderKind.includes(next.holder.kind))
        ) {
          finish(next);
        }
      };

      const unsub = this.onKeyReleased(() => {
        queueMicrotask(attempt);
      });

      timer = setTimeout(() => {
        finish(lastFailure);
      }, timeoutMs);
      timer.unref?.();

      queueMicrotask(attempt);
    });
  }

  enqueueWaiter(
    key: string,
    params: { threadId: string; onReady: () => void | Promise<void> },
  ): { waiterId: string } {
    if (this.shuttingDown) {
      return { waiterId: "" };
    }
    const waiterId = `wtw_${randomUUID().slice(0, 12)}`;
    const waiter: InternalWaiter = {
      waiterId,
      key,
      threadId: params.threadId,
      canceled: false,
      onReady: params.onReady,
    };
    let queue = this.waitersByKey.get(key);
    if (!queue) {
      queue = [];
      this.waitersByKey.set(key, queue);
    }
    queue.push(waiter);
    this.waiterById.set(waiterId, waiter);

    // Handle the race where the lock freed right between tryAcquire() and enqueueWaiter().
    if (!this.findConflictingLease(key)) {
      queueMicrotask(() => this.notifyKeyReleased(key));
    }
    return { waiterId };
  }

  cancelWaiter(waiterId: string): boolean {
    if (!waiterId) return false;
    const waiter = this.waiterById.get(waiterId);
    if (!waiter || waiter.canceled) return false;
    waiter.canceled = true;
    this.waiterById.delete(waiterId);
    const queue = this.waitersByKey.get(waiter.key);
    if (queue) {
      const idx = queue.indexOf(waiter);
      if (idx >= 0) queue.splice(idx, 1);
      if (queue.length === 0) this.waitersByKey.delete(waiter.key);
    }
    return true;
  }

  cancelWaitersForThread(threadId: string): number {
    let count = 0;
    for (const waiter of Array.from(this.waiterById.values())) {
      if (waiter.threadId === threadId && this.cancelWaiter(waiter.waiterId)) {
        count += 1;
      }
    }
    return count;
  }

  private notifyKeyReleased(key: string): void {
    for (const listener of this.changeListeners) {
      try {
        listener(key);
      } catch {
        // ignore listener errors
      }
    }
    if (this.shuttingDown || this.findConflictingLease(key)) return;
    const queue = this.waitersByKey.get(key);
    if (!queue || queue.length === 0) return;

    while (queue.length > 0 && !this.findConflictingLease(key)) {
      const next = queue.shift()!;
      this.waiterById.delete(next.waiterId);
      if (queue.length === 0) this.waitersByKey.delete(key);
      if (next.canceled) continue;
      // Wake one FIFO waiter at a time; if it re-acquires asynchronously and later releases,
      // the next waiter wakes cleanly. If it exits without acquiring, schedule next tick check.
      Promise.resolve()
        .then(() => next.onReady())
        .catch(() => undefined)
        .finally(() => {
          if (!this.findConflictingLease(key) && (this.waitersByKey.get(key)?.length ?? 0) > 0) {
            queueMicrotask(() => this.notifyKeyReleased(key));
          }
        });
      return;
    }
  }
}
