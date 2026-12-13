import { existsSync, mkdirSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadAssets } from "../../server/assets";
import { createApp, securityHeaders } from "../../server";
import { createFixtureQuery } from "./fixtures";
import { FIXTURE_NOW_ISO } from "./fixtures-core";

const DASHBOARD_DIR = resolve(import.meta.dir, "../..");
const BOMBADIL_BIN = join(DASHBOARD_DIR, "node_modules", ".bin", "bombadil");
const SPEC_PATH = join(import.meta.dir, "properties.ts");

type RunMode = "test" | "fuzz";

type RunOptions = {
  mode: RunMode;
  timeLimit: string;
  runLimit: string;
  parallelism: number;
  swarm: boolean;
  width: number;
  height: number;
  tracePath?: string | undefined;
  coverageSymbols?: string | undefined;
  keepTrace: boolean;
  startPath: string;
};

const VALUE_SETTERS: Record<string, (opts: RunOptions, value: string) => void> =
  {
    "--mode": (opts, value) => {
      if (value === "test" || value === "fuzz") opts.mode = value;
    },
    "--time-limit": (opts, value) => {
      opts.timeLimit = value;
    },
    "--time-limit-run": (opts, value) => {
      opts.runLimit = value;
    },
    "--parallelism": (opts, value) => {
      opts.parallelism = Math.max(1, Number(value) || 1);
    },
    "--width": (opts, value) => {
      opts.width = Number(value);
    },
    "--height": (opts, value) => {
      opts.height = Number(value);
    },
    "--output-path": (opts, value) => {
      opts.tracePath = value;
      opts.keepTrace = true;
    },
    "--coverage-symbols": (opts, value) => {
      opts.coverageSymbols = value;
    },
    "--start-path": (opts, value) => {
      opts.startPath = value.startsWith("/") ? value : `/${value}`;
    },
  };

function defaultOptions(): RunOptions {
  const envMode = process.env["BOMBADIL_MODE"];
  const defaultWorkers = Math.min(4, Math.max(1, availableParallelism()));
  return {
    mode: envMode === "test" ? "test" : "fuzz",
    timeLimit: process.env["BOMBADIL_TIME_LIMIT"] ?? "30s",
    runLimit: process.env["BOMBADIL_RUN_LIMIT"] ?? "30s",
    parallelism: Math.max(
      1,
      Number(process.env["BOMBADIL_PARALLELISM"] ?? defaultWorkers),
    ),
    swarm: process.env["BOMBADIL_SWARM"] !== "0",
    width: Number(process.env["BOMBADIL_WIDTH"] ?? 1024),
    height: Number(process.env["BOMBADIL_HEIGHT"] ?? 900),
    tracePath: process.env["BOMBADIL_TRACE_PATH"],
    coverageSymbols: process.env["BOMBADIL_COVERAGE_SYMBOLS"],
    keepTrace: process.env["BOMBADIL_KEEP_TRACE"] === "1",
    startPath: "/",
  };
}

function parseArgs(argv: string[]): RunOptions {
  const opts = defaultOptions();
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i] ?? "";
    if (flag === "--swarm") {
      opts.swarm = true;
      continue;
    }
    if (flag === "--no-swarm") {
      opts.swarm = false;
      continue;
    }
    const setter = VALUE_SETTERS[flag];
    const value = argv[i + 1];
    if (setter && value !== undefined) {
      setter(opts, value);
      i += 1;
    }
  }
  return opts;
}

function buildBombadilArgs(
  opts: RunOptions,
  tracePath: string,
  origin: string,
): string[] {
  const args = [
    BOMBADIL_BIN,
    "browser",
    opts.mode,
    "--headless",
    "--exit-on-violation",
    "--width",
    String(opts.width),
    "--height",
    String(opts.height),
    "--output-path",
    tracePath,
    "--output-path-overwrite",
  ];
  if (opts.coverageSymbols) {
    args.push("--coverage-symbols", opts.coverageSymbols);
  }
  if (process.platform === "linux") {
    args.push("--no-sandbox");
  }
  if (opts.mode === "fuzz") {
    args.push(
      "--time-limit-fuzz",
      opts.timeLimit,
      "--time-limit-run",
      opts.runLimit,
      "--parallelism",
      String(opts.parallelism),
    );
    if (opts.swarm) args.push("--swarm");
  } else {
    args.push("--time-limit", opts.timeLimit);
  }
  args.push(origin, SPEC_PATH);
  return args;
}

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

await main();
