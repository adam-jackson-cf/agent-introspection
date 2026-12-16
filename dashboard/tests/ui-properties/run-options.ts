import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";

export const DASHBOARD_DIR = resolve(import.meta.dir, "../..");
export const BOMBADIL_BIN = join(
  DASHBOARD_DIR,
  "node_modules",
  ".bin",
  "bombadil",
);
export const SPEC_PATH = join(import.meta.dir, "properties.ts");

type RunMode = "test" | "fuzz";
type PresetName = "ci" | "deep";

export type RunOptions = {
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

const PRESETS: Readonly<Record<PresetName, Partial<RunOptions>>> = {
  ci: {
    mode: "test",
    timeLimit: "30s",
    runLimit: "30s",
    parallelism: 1,
    swarm: false,
    width: 1280,
    height: 900,
  },
  deep: {
    mode: "fuzz",
    timeLimit: "3m",
    runLimit: "45s",
    parallelism: 4,
    swarm: true,
    width: 1024,
    height: 900,
  },
};

const VALUE_SETTERS: Record<string, (opts: RunOptions, value: string) => void> =
  {
    "--preset": (opts, value) => {
      if (value !== "ci" && value !== "deep") {
        throw new Error(
          `Unknown Bombadil preset '${value}' (expected: ci, deep)`,
        );
      }
      Object.assign(opts, PRESETS[value]);
    },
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

export function parseArgs(argv: string[]): RunOptions {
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

export function buildBombadilArgs(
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
