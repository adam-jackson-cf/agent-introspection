import { expect, test } from "bun:test";
import net from "node:net";

test("a T1 bun test that opens a socket through a Socket instance", () => {
  const socket = new net.Socket();
  socket.on("error", () => undefined);
  socket.connect(9, "127.0.0.1");
  socket.destroy();
  expect(socket.destroyed).toBe(true);
});
