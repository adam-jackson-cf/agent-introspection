import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { createApp, securityHeaders } from "../server";
import { loadAssets, precompressedAssetBody } from "./assets";
import { HOST, registry, registryRows } from "./test-fixtures";

describe("dashboard static asset caching and precompression", () => {
  test("sets immutable Cache-Control on /assets/*, no-cache on /index.html, and serves precompressed gzip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dash-assets-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      const jsBody = `console.log(${JSON.stringify("a".repeat(2048))});`;
      writeFileSync(join(dir, "index.html"), "<!doctype html><html></html>");
      writeFileSync(join(dir, "assets", "main-abc123.js"), jsBody);
      writeFileSync(join(dir, "favicon.svg"), "<svg></svg>");
      const assets = await loadAssets(securityHeaders, dir);
      expect(
        precompressedAssetBody(assets.get("/assets/main-abc123.js")!),
      ).toBeDefined();
      expect(
        precompressedAssetBody(assets.get("/favicon.svg")!),
      ).toBeUndefined();

      const app = createApp({
        assets,
        query: async (sql) => registryRows(registry(), sql),
      });

      const htmlRes = await app(
        new Request("http://127.0.0.1:4173/pipeline", { headers: HOST }),
      );
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("cache-control")).toBe("no-cache");

      const svgRes = await app(
        new Request("http://127.0.0.1:4173/favicon.svg", { headers: HOST }),
      );
      expect(svgRes.status).toBe(200);
      expect(svgRes.headers.get("cache-control")).toBe("public, max-age=3600");

      const jsRes = await app(
        new Request("http://127.0.0.1:4173/assets/main-abc123.js", {
          headers: { ...HOST, "accept-encoding": "gzip" },
        }),
      );
      expect(jsRes.status).toBe(200);
      expect(jsRes.headers.get("cache-control")).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(jsRes.headers.get("content-encoding")).toBe("gzip");
      expect(jsRes.headers.get("vary")).toBe("Accept-Encoding");
      const decoded = new TextDecoder().decode(
        Bun.gunzipSync(new Uint8Array(await jsRes.arrayBuffer())),
      );
      expect(decoded).toBe(jsBody);

      const headRes = await app(
        new Request("http://127.0.0.1:4173/assets/main-abc123.js", {
          method: "HEAD",
          headers: { ...HOST, "accept-encoding": "gzip" },
        }),
      );
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("content-encoding")).toBe("gzip");
      expect((await headRes.arrayBuffer()).byteLength).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
