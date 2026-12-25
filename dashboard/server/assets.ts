import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const MEDIA_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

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
          assets.set(
            path,
            new Response(bytes, {
              headers: {
                ...headers,
                "content-type":
                  MEDIA_TYPES[extname(path)] ?? "application/octet-stream",
              },
            }),
          );
        }
      }),
    );
  }
  await add(root);
  return assets;
}
