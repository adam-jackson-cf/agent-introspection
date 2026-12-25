import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export const randomHex = (bytes: number): string =>
  randomBytes(bytes).toString("hex");

const STALE_LOCK_MS = 60_000;

function lockFilePath(stateDir: string): string {
  return join(stateDir, "flush.lock");
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isLockStale(lockPath: string, nowMs: number): boolean {
  try {
    const st = statSync(lockPath);
    if (nowMs - st.mtimeMs > STALE_LOCK_MS) return true;
    const raw = readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw) as { pid?: unknown };
    if (typeof parsed.pid === "number" && !isProcessAlive(parsed.pid)) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

function tryCreateLockFile(lockPath: string, body: string): boolean {
  const fd = openSync(
    lockPath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
    0o600,
  );
  try {
    writeFileSync(fd, body, "utf8");
  } finally {
    closeSync(fd);
  }
  return true;
}

function makeLockRelease(lockPath: string, token: string): () => void {
  return () => {
    try {
      const raw = readFileSync(lockPath, "utf8");
      const parsed = JSON.parse(raw) as { token?: unknown };
      if (parsed.token !== token) return;
      unlinkSync(lockPath);
    } catch {
      return;
    }
  };
}

function acquireReclaimMutex(reclaimPath: string, nowMs: number): boolean {
  const body = `${JSON.stringify({ pid: process.pid, ts: nowMs })}\n`;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return tryCreateLockFile(reclaimPath, body);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") return false;
      if (attempt === 0 && isLockStale(reclaimPath, nowMs)) {
        try {
          unlinkSync(reclaimPath);
        } catch {
          return false;
        }
        continue;
      }
      return false;
    }
  }
  return false;
}

function reclaimStaleLock(
  lockPath: string,
  body: string,
  token: string,
  nowMs: number,
): (() => void) | null {
  if (!isLockStale(lockPath, nowMs)) return null;
  const reclaimPath = `${lockPath}.reclaim`;
  if (!acquireReclaimMutex(reclaimPath, nowMs)) return null;
  try {
    if (!isLockStale(lockPath, nowMs)) return null;
    try {
      unlinkSync(lockPath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") return null;
    }
    try {
      tryCreateLockFile(lockPath, body);
      return makeLockRelease(lockPath, token);
    } catch {
      return null;
    }
  } finally {
    try {
      unlinkSync(reclaimPath);
    } catch {
      void reclaimPath;
    }
  }
}

export function acquireFlushLock(
  stateDir: string,
  nowMs = Date.now(),
): (() => void) | null {
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const lockPath = lockFilePath(stateDir);
  const token = randomHex(12);
  const body = `${JSON.stringify({ pid: process.pid, ts: nowMs, token })}\n`;

  try {
    tryCreateLockFile(lockPath, body);
    return makeLockRelease(lockPath, token);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") return null;
  }

  return reclaimStaleLock(lockPath, body, token, nowMs);
}
