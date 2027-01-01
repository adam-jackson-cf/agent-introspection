import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gzip } from "node:zlib";

const gzipAsync = promisify(gzip);

const MEDIA_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

const MIN_PRECOMPRESS_BYTES = 1024;
const PRECOMPRESSED_ASSETS = new WeakMap<Response, Uint8Array>();

function cacheControlForAsset(path: string): string {
  if (path.startsWith("/assets/")) return "public, max-age=31536000, immutable";
  if (path === "/index.html") return "no-cache";
  return "public, max-age=3600";
}

export function precompressedAssetBody(
  asset: Response,
): Uint8Array | undefined {
  return PRECOMPRESSED_ASSETS.get(asset);
}

function defaultDistDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(here, "index.html"))) return here;
  return join(here, "..", "dist");
}

export async function loadAssets(
  headers: Record<string, string>,
  rootDir?: string,
): Promise<Map<string, Response>> {
  const root = rootDir ?? defaultDistDir();
  const assets = new Map<string, Response>();
  async function add(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });
    await Promise.all(
      entries.map(async (entry) => {
        const file = join(directory, entry.name);
        if (entry.isDirectory()) {
          await add(file);
        } else if (entry.isFile() && entry.name !== "server.mjs") {
          const path = `/${relative(root, file).replaceAll("\\", "/")}`;
          const bytes = await readFile(file);
          const response = new Response(bytes, {
            headers: {
              ...headers,
              "cache-control": cacheControlForAsset(path),
              "content-type":
                MEDIA_TYPES[extname(path)] ?? "application/octet-stream",
            },
          });
          if (bytes.byteLength >= MIN_PRECOMPRESS_BYTES) {
            PRECOMPRESSED_ASSETS.set(
              response,
              await gzipAsync(bytes, { level: 6 }),
            );
          }
          assets.set(path, response);
        }
      }),
    );
  }
  await add(root);
  return assets;
}
