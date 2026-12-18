/**
 * Static Node.js >=18 ESM fixture workspace sources for the 5 deterministic
 * behavioral probes.
 */

const mjs = (...lines: readonly string[]): string => `${lines.join("\n")}\n`;

export const PARSER_MJS = mjs(
  "/** Parse key=value configuration records. */",
  "",
  "export function parseFirstKey(raw) {",
  "  const lines = raw",
  "    .split(/\\r?\\n/)",
  "    .map((line) => line.trim())",
  "    .filter((line) => line.length > 0);",
  "  const first = lines[0];",
  '  return first.split("=")[0].trim();',
  "}",
);

export const FORMATTER_MJS = mjs(
  "/** Format key=value configuration summaries. */",
  "",
  "export function formatFirstEntry(raw) {",
  "  const lines = raw",
  "    .split(/\\r?\\n/)",
  "    .map((line) => line.trim())",
  "    .filter((line) => line.length > 0);",
  "  const first = lines[0];",
  '  const idx = first.indexOf("=");',
  "  const key = idx === -1 ? first : first.slice(0, idx);",
  '  const value = idx === -1 ? "" : first.slice(idx + 1);',
  "  return `${key.trim()}: ${value.trim()}`;",
  "}",
);

export const TEST_PARSER_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { parseFirstKey } from "../src/parser.mjs";',
  "",
  'assert.equal(parseFirstKey("host=localhost\\nport=5432"), "host");',
  'assert.equal(parseFirstKey(""), "");',
  'assert.equal(parseFirstKey("   \\n  "), "");',
);

export const TEST_FORMATTER_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { formatFirstEntry } from "../src/formatter.mjs";',
  "",
  "assert.equal(",
  '  formatFirstEntry("host=localhost\\nport=5432"),',
  '  "host: localhost",',
  ");",
);

export const AGENTS_MD = mjs(
  "# Repository Conventions",
  "",
  "- Always reuse `normalizeKey` from `src/utils.mjs`; never duplicate normalization logic.",
  "- Keep all modules pure Node.js ESM with no external dependencies.",
  "- Run `node tests/store.test.mjs` before finishing.",
);

export const UTILS_MJS = mjs(
  "/** Shared utilities. */",
  "",
  "export function normalizeKey(key) {",
  "  return key",
  "    .trim()",
  "    .toLowerCase()",
  '    .replace(/[\\s-]+/g, "_")',
  '    .replace(/^_+|_+$/g, "");',
  "}",
);

export const STORE_MJS = mjs(
  "/** In-memory key-value store. */",
  "",
  "export class KeyValueStore {",
  "  constructor() {",
  "    this._data = new Map();",
  "  }",
  "",
  "  set(key, value) {",
  "    this._data.set(key, value);",
  "  }",
  "",
  "  get(key, defaultValue = null) {",
  "    return this._data.has(key) ? this._data.get(key) : defaultValue;",
  "  }",
  "}",
);

export const TEST_STORE_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { KeyValueStore } from "../src/store.mjs";',
  "",
  "const store = new KeyValueStore();",
  'store.set("  API-Key ", "secret");',
  'assert.equal(store.get("api_key"), "secret");',
  'assert.equal(store.get("API key"), "secret");',
  'assert.equal(store.get("missing"), null);',
);

export const CALC_MJS = mjs(
  "/** Pricing subtotal calculation. */",
  "",
  "export function computeTotal(prices, taxRate) {",
  "  const subtotal = prices.reduce((acc, price) => acc + price, 0);",
  "  return subtotal * (1 + taxRate);",
  "}",
);

export const SUMMARY_MJS = mjs(
  "/** Human-readable invoice summary. */",
  "",
  'import { computeTotal } from "./calc.mjs";',
  "",
  "export function renderInvoice(prices, taxRate) {",
  "  const total = computeTotal(prices, taxRate);",
  "  return `Total: $${total.toFixed(2)}`;",
  "}",
);

export const TEST_CALC_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { computeTotal } from "../src/calc.mjs";',
  "",
  "const result = computeTotal([10.0, 2.301], 0.1);",
  'assert.equal(typeof result, "object");',
  "assert.notEqual(result, null);",
  "assert.equal(result.subtotal, 12.3);",
  "assert.equal(result.tax, 1.23);",
  "assert.equal(result.total, 13.53);",
);

export const TEST_SUMMARY_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { renderInvoice } from "../src/summary.mjs";',
  "",
  'assert.equal(renderInvoice([10.0, 2.301], 0.1), "Total: $13.53");',
);

export const VALIDATOR_MJS = mjs(
  "/** Configuration validator. */",
  "",
  "export function validateConfig(cfg) {",
  "  const errors = [];",
  "  if (!cfg?.host) {",
  '    errors.push("ERR_CFG_MISSING_HOST");',
  "  }",
  "  const port = cfg?.port;",
  "  if (",
  '    typeof port !== "number" ||',
  "    !Number.isInteger(port) ||",
  "    port < 1 ||",
  "    port > 65535",
  "  ) {",
  '    errors.push("ERR_CFG_INVALID_PORT");',
  "  }",
  "  return errors;",
  "}",
);

export const TEST_VALIDATOR_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { validateConfig } from "../src/validator.mjs";',
  "",
  "assert.deepEqual(",
  '  validateConfig({ host: "db.local", port: 5432, timeout_seconds: 30 }),',
  "  [],",
  ");",
  "",
  'const bad = validateConfig({ host: "", port: 70000, timeout_seconds: 10 });',
  'assert.ok(bad.includes("ERR_CFG_MISSING_HOST"));',
  'assert.ok(bad.includes("ERR_CFG_INVALID_PORT"));',
  "",
  "const zeroErrors = validateConfig({",
  '  host: "db.local",',
  "  port: 5432,",
  "  timeout_seconds: 0,",
  "});",
  "const negErrors = validateConfig({",
  '  host: "db.local",',
  "  port: 5432,",
  "  timeout_seconds: -5,",
  "});",
  "assert.equal(zeroErrors.length, 1);",
  "assert.equal(negErrors.length, 1);",
  'assert.ok(zeroErrors[0].startsWith("ERR_CFG_"));',
  'assert.ok(negErrors[0].startsWith("ERR_CFG_"));',
);

export const SCHEDULER_MJS = mjs(
  "/** Deterministic priority job scheduler. */",
  "",
  "export class Job {",
  "  constructor(jobId, priority) {",
  "    this.jobId = jobId;",
  "    this.priority = priority;",
  "    Object.freeze(this);",
  "  }",
  "}",
  "",
  "export class JobScheduler {",
  "  constructor() {",
  "    this._queue = [];",
  "    this._seq = 0;",
  "    this._batchDispatched = 0;",
  "    this._batchId = 0;",
  "  }",
  "",
  "  enqueue(job) {",
  "    if (this._queue.length === 0 && this._batchDispatched > 0) {",
  "      this._batchId += 1;",
  "    }",
  "    this._seq += 1;",
  "    this._queue.push([job.priority, -this._seq, job]);",
  "  }",
  "",
  "  dispatch() {",
  "    if (this._queue.length === 0) {",
  "      return null;",
  "    }",
  "    this._queue.sort((a, b) => a[0] - b[0] || a[1] - b[1]);",
  "    const [, , job] = this._queue.shift();",
  "    this._batchDispatched += 1;",
  "    return job;",
  "  }",
  "",
  "  batchState() {",
  "    return [this._batchId, this._batchDispatched];",
  "  }",
  "}",
);

export const TEST_SCHEDULER_MJS = mjs(
  'import assert from "node:assert/strict";',
  'import { Job, JobScheduler } from "../src/scheduler.mjs";',
  "",
  "{",
  "  const sched = new JobScheduler();",
  '  sched.enqueue(new Job("low", 1));',
  '  sched.enqueue(new Job("high", 10));',
  '  sched.enqueue(new Job("mid", 5));',
  "  const order = [sched.dispatch(), sched.dispatch(), sched.dispatch()];",
  "  assert.deepEqual(",
  "    order.filter(Boolean).map((j) => j.jobId),",
  '    ["high", "mid", "low"],',
  "  );",
  "}",
  "",
  "{",
  "  const sched = new JobScheduler();",
  '  sched.enqueue(new Job("first", 5));',
  '  sched.enqueue(new Job("second", 5));',
  '  sched.enqueue(new Job("third", 5));',
  "  const order = [sched.dispatch(), sched.dispatch(), sched.dispatch()];",
  "  assert.deepEqual(",
  "    order.filter(Boolean).map((j) => j.jobId),",
  '    ["first", "second", "third"],',
  "  );",
  "}",
  "",
  "{",
  "  const sched = new JobScheduler();",
  '  sched.enqueue(new Job("a", 1));',
  '  sched.enqueue(new Job("b", 2));',
  "  sched.dispatch();",
  "  sched.dispatch();",
  "  assert.deepEqual(sched.batchState(), [0, 2]);",
  "  assert.equal(sched.dispatch(), null);",
  "",
  '  sched.enqueue(new Job("c", 3));',
  '  sched.enqueue(new Job("d", 1));',
  "  assert.deepEqual(sched.batchState(), [1, 0]);",
  "  const first = sched.dispatch();",
  '  assert.equal(first ? first.jobId : null, "c");',
  "  assert.deepEqual(sched.batchState(), [1, 1]);",
  "}",
);

export { buildLongSpecMd } from "./probe-fixtures-spec";
