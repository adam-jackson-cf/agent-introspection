import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import * as https from "node:https";
import * as net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { httpPost } from "../protocol/http-client";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "connect-proxy-"));
  tempDirs.push(dir);
  return dir;
}

function createSelfSignedCert(dir: string): {
  keyPath: string;
  certPath: string;
} {
  const keyPath = join(dir, "server.key");
  const certPath = join(dir, "server.crt");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=telemetry.connect.test",
      "-addext",
      "subjectAltName=DNS:telemetry.connect.test",
    ],
    { stdio: "ignore" },
  );
  return { keyPath, certPath };
}

function startHttpsTarget(
  keyPath: string,
  certPath: string,
  received: string[],
): Promise<{ port: number; close(): Promise<void> }> {
  const server = https.createServer(
    { key: readFileSync(keyPath), cert: readFileSync(certPath) },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push(Buffer.concat(chunks).toString("utf8"));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end('{"tunneled":true}');
      });
    },
  );
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function bridgeTunnel(
  client: net.Socket,
  targetPort: number,
  sockets: Set<net.Socket>,
): void {
  const upstream = net.connect(targetPort, "127.0.0.1", () => {
    sockets.add(upstream);
    upstream.on("close", () => sockets.delete(upstream));
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    client.pipe(upstream);
    upstream.pipe(client);
  });
  upstream.on("error", () => client.destroy());
}

function startForwardingConnectProxy(
  targetPort: number,
  seenAuthorities: string[],
): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<net.Socket>();
  const proxy = net.createServer((client) => {
    sockets.add(client);
    client.on("close", () => sockets.delete(client));
    client.once("data", (chunk) => {
      const firstLine = chunk.toString("latin1").split("\r\n", 1)[0] ?? "";
      seenAuthorities.push(firstLine);
      bridgeTunnel(client, targetPort, sockets);
    });
  });
  return new Promise((resolve) => {
    proxy.listen(0, "127.0.0.1", () => {
      const addr = proxy.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        port,
        close: () => {
          for (const s of sockets) s.destroy();
          return new Promise<void>((done) => proxy.close(() => done()));
        },
      });
    });
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("HTTPS_PROXY end-to-end CONNECT tunneling", () => {
  test("delivers HTTPS POST through CONNECT tunnel to unroutable target host", async () => {
    const dir = makeTempDir();
    const { keyPath, certPath } = createSelfSignedCert(dir);
    const received: string[] = [];
    const seenAuthorities: string[] = [];
    const target = await startHttpsTarget(keyPath, certPath, received);
    const proxy = await startForwardingConnectProxy(
      target.port,
      seenAuthorities,
    );

    const prevHttpsProxy = process.env["HTTPS_PROXY"];
    const prevNoProxy = process.env["NO_PROXY"];
    process.env["HTTPS_PROXY"] = `http://127.0.0.1:${proxy.port}`;
    delete process.env["NO_PROXY"];
    try {
      const resp = await httpPost({
        url: "https://telemetry.connect.test:8443/v1/ingest",
        body: Buffer.from('{"hello":"via-connect"}', "utf8"),
        contentType: "application/json",
        timeoutMs: 4000,
        tls: { caFile: certPath, certFile: "", keyFile: "" },
      });
      expect(resp.status).toBe(200);
      expect(resp.body.toString("utf8")).toContain('"tunneled":true');
      expect(seenAuthorities).toEqual([
        "CONNECT telemetry.connect.test:8443 HTTP/1.1",
      ]);
      expect(received).toEqual(['{"hello":"via-connect"}']);
    } finally {
      if (prevHttpsProxy === undefined) delete process.env["HTTPS_PROXY"];
      else process.env["HTTPS_PROXY"] = prevHttpsProxy;
      if (prevNoProxy !== undefined) process.env["NO_PROXY"] = prevNoProxy;
      await proxy.close();
      await target.close();
    }
  });
});
