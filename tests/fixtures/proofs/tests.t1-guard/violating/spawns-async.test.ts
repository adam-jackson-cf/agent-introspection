import { expect, test } from "bun:test";
import childProcess from "node:child_process";

test("a T1 bun test that starts a process without waiting for it", () => {
  const child = childProcess.spawn("true", [], { timeout: 5000 });
  expect(child.pid).toBeDefined();
});
