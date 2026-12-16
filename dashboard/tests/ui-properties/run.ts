import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadAssets } from "../../server/assets";
import { createApp, securityHeaders } from "../../server";
import { createFixtureQuery } from "./fixtures";
import { FIXTURE_NOW_ISO } from "./fixtures-core";
import {
  BOMBADIL_BIN,
  buildBombadilArgs,
  DASHBOARD_DIR,
  parseArgs,
} from "./run-options";

async function ensureDistBuilt(): Promise<void> {
  const indexHtml = join(DASHBOARD_DIR, "dist", "index.html");
  if (existsSync(indexHtml)) return;
  const proc = Bun.spawn(["bun", "build.ts"], {
    cwd: DASHBOARD_DIR,
    stdout: "inherit",
    stderr: "inherit",
  });
  const code = await proc.exited;
  if (code !== 0) {
    throw new Error(`Dashboard build failed with exit code ${code}`);
  }
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  await ensureDistBuilt();
  const assets = await loadAssets(securityHeaders);
  const query = createFixtureQuery();

  let app: ((req: Request) => Promise<Response>) | null = null;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => {
      if (!app) return new Response("initializing", { status: 503 });
      return app(request);
    },
  });
  const port = server.port ?? 0;
  app = createApp({
    query,
    assets,
    port,
    now: () => new Date(FIXTURE_NOW_ISO),
  });

  const tempDir = join(tmpdir(), `agent-introspection-bombadil-${process.pid}`);
  mkdirSync(tempDir, { recursive: true });
  const tracePath = opts.tracePath ?? join(tempDir, "dashboard.trace");
  const origin = `http://127.0.0.1:${port}${opts.startPath}`;

  try {
    const proc = Bun.spawn(buildBombadilArgs(opts, tracePath, origin), {
      cwd: DASHBOARD_DIR,
      stdout: "inherit",
      stderr: "inherit",
    });
    const code = await proc.exited;
    if (code !== 0) {
      const hint =
        opts.mode === "fuzz"
          ? `${tracePath.replace(/\.trace$/, "")}-<run-id>.trace`
          : tracePath;
      console.error(
        `\nBombadil exited with code ${code}. Trace saved at: ${hint}`,
      );
      console.error(`Inspect: ${BOMBADIL_BIN} browser inspect ${hint}`);
    } else if (!opts.keepTrace) {
      rmSync(tempDir, { recursive: true, force: true });
    }
    server.stop(true);
    process.exit(code);
  } catch (error) {
    server.stop(true);
    throw error;
  }
}

if (import.meta.main) {
  await main();
}
