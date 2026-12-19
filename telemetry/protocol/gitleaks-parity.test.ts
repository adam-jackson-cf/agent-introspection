/**
 * Differential parity tests comparing our zero-dependency detector
 * (`telemetry/protocol/redact.ts` + `packages/core/redact.ts`) against
 * real-world false-positive regressions and, when `gitleaks` is installed
 * locally for development, against Gitleaks' built-in rule corpus.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { detectExposureKinds as detectCoreExposureKinds } from "../../packages/core/redact";
import {
  detectExposureKinds,
  redactCoreSecrets,
  shannonEntropy,
} from "./redact";

interface SecretSample {
  readonly name: string;
  readonly parts: readonly string[];
  readonly expectedKind: string;
  readonly gitleaksExpected: boolean;
}

// Synthetic, high-entropy test tokens split into parts so git secret scanners
// do not confuse fixture definitions with checked-in credentials.
const POSITIVE_SECRETS: readonly SecretSample[] = [
  {
    name: "huggingface_token",
    parts: ["HF_TOKEN=", "hf_", "qWzXrYtUpIoAsDfGhJkLzXcVbNmQwErTyU"],
    expectedKind: "prefixed_key",
    gitleaksExpected: true,
  },
  {
    name: "npm_token",
    parts: [
      "//registry.npmjs.org/:_authToken=",
      "npm_",
      "1a2B3c4D5e6F7g8H9i0J1k2L3m4N5o6P7q8R",
    ],
    expectedKind: "prefixed_key",
    gitleaksExpected: true,
  },
  {
    name: "github_pat",
    parts: ["GITHUB_TOKEN=", "ghp_", "9kLmNoPqRsTuVwXyZ0123456789AbCdEfGhI"],
    expectedKind: "prefixed_key",
    gitleaksExpected: true,
  },
  {
    name: "aws_access_key",
    parts: ["AWS_ACCESS_KEY_ID=", "AKIA", "W3M5N7P2Q4R6S2T4"],
    expectedKind: "prefixed_key",
    gitleaksExpected: true,
  },
  {
    name: "pypi_token",
    parts: [
      "TWINE_PASSWORD=",
      "pypi-",
      "AgEIcHlwaS5vcmcCJGE4ZjE3YjkyLWMxZTMtNDY1OC05YTIzLTRkNTZlNzg5MDEyMwACJXsicGVybWlzc2lvbnMiOiAidXNlciIsICJ2ZXJzaW9uIjogMX0AAAYg9kLmNoPqRsTuVwXyZ",
    ],
    expectedKind: "prefixed_key",
    gitleaksExpected: true,
  },
  {
    name: "perplexity_key",
    parts: [
      "PERPLEXITY_API_KEY=",
      "pplx-",
      "8f7e6d5c4b3a2918273645a9b8c7d6e5f4a3b2c1d0e9f8a7",
    ],
    expectedKind: "prefixed_key",
    gitleaksExpected: false,
  },
  {
    name: "pem_private_key",
    parts: [
      "-----BEGIN RSA ",
      "PRIVATE KEY-----\nMIIEpAIBAAKCAQEA9kLmNoPqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStU\nvWxYz876543210ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210AbCdEfGhIjKlMn\n-----END RSA ",
      "PRIVATE KEY-----",
    ],
    expectedKind: "pem_key",
    gitleaksExpected: true,
  },
];

const FALSE_POSITIVE_REGRESSIONS: readonly { name: string; text: string }[] = [
  {
    name: "hf_hub_download",
    text: "from huggingface_hub import hf_hub_download",
  },
  {
    name: "hf_tool_use_id",
    text: "attrs_string['tool_use_id'] AS hf_tool_use_id,",
  },
  { name: "npm_config_cache", text: 'export npm_config_cache="$HOME/.npm"' },
  { name: "npm_executable", text: 'npm_executable = shutil.which("npm")' },
  {
    name: "pplx_model_name",
    text: "`perplexity/pplx-70b-online` (the default)",
  },
  {
    name: "pypi_blog_slug",
    text: "https://blog.example.com/cloudflare-firewall-now-supports-pypi-packages/",
  },
  {
    name: "js_password_ternary",
    text: `autocomplete="'+(joining?'new-password':'current-password')+'"`,
  },
  {
    name: "css_safety_color",
    text: 'const SAFETY_COLORS = { secret: "var(--color-theme-safety)", fixtureWarning: "var(--color-cat-4)" };',
  },
  {
    name: "localhost_stub_apikey",
    text: 'baseUrl: "http://127.0.0.1:18100/v1", apiKey: "local-mlx"',
  },
  {
    name: "uri_env_template",
    text: "DATABASE_URL=postgres://admin:${DB_PASSWORD}@db.internal:5432/app",
  },
  {
    name: "co_authored_by_claude",
    text: "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>",
  },
  {
    name: "git_ssh_remote",
    text: "uv tool install --from git+ssh://git@github.com/org/repo.git",
  },
  {
    name: "tailscale_ssh_dest",
    text: 'DEST="dev@macbook-pro.tailf3b31b.ts.net:~/Projects/work"',
  },
  {
    name: "retina_image_filename",
    text: "evaluation/runs/09/play/frame@2x.jpg tracking0-aim.jpg",
  },
  {
    name: "github_notification_msgid",
    text: "org/repo/pull/35/review/5892190281@github.com",
  },
];

function cleanChildEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith("GIT_") && v !== undefined) env[k] = v;
  }
  return env;
}

function hasGitleaks(): boolean {
  const probe = spawnSync("gitleaks", ["version"], {
    encoding: "utf8",
    env: cleanChildEnv(),
  });
  return probe.status === 0;
}

describe("detector precision & Gitleaks differential parity", () => {
  test("zero-dep relay and core detectors agree on all positives and zero false positives", () => {
    for (const sample of POSITIVE_SECRETS) {
      const text = sample.parts.join("");
      expect(detectExposureKinds(text)).toContain(sample.expectedKind);
      expect(detectCoreExposureKinds(text)).toContain(sample.expectedKind);
    }
    for (const fp of FALSE_POSITIVE_REGRESSIONS) {
      expect(detectExposureKinds(fp.text)).toEqual([]);
      expect(detectCoreExposureKinds(fp.text)).toEqual([]);
    }
    expect(shannonEntropy("aaaaaaaaaaaa")).toBe(0);
    expect(shannonEntropy("aBcDeFgHiJkLmNoP0123")).toBeGreaterThan(4);
  });

  test("dev-only Gitleaks oracle matches zero false positives and catches standard vendor tokens", () => {
    if (!hasGitleaks()) return;
    const dir = mkdtempSync(join(tmpdir(), "ai-gitleaks-parity-"));
    try {
      const fpFile = join(dir, "benign_regressions.txt");
      writeFileSync(
        fpFile,
        FALSE_POSITIVE_REGRESSIONS.map((r) => `# ${r.name}\n${r.text}`).join(
          "\n\n",
        ),
        "utf8",
      );
      const fpRes = spawnSync(
        "gitleaks",
        ["dir", "--no-banner", "--redact", fpFile],
        { encoding: "utf8", env: cleanChildEnv() },
      );
      expect(fpRes.status).toBe(0);

      for (const sample of POSITIVE_SECRETS.filter((s) => s.gitleaksExpected)) {
        const posFile = join(dir, `${sample.name}.txt`);
        writeFileSync(posFile, `${sample.parts.join("")}\n`, "utf8");
        const posRes = spawnSync(
          "gitleaks",
          ["dir", "--no-banner", "--redact", posFile],
          { encoding: "utf8", env: cleanChildEnv() },
        );
        expect(posRes.status).toBe(1);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);

  test("embedded gitleaks-ts catches extended vendor tokens and base64-encoded secrets while honoring localhost curl policy", () => {
    const doppler = [
      "dp.pt.",
      "K9mP2xL7qR4vT8wZ1bN5cF3jH6yD0sA4eU2WK9mP2xL",
    ].join("");
    const pscale = ["pscale_tkn_", "K9mP2xL7qR4vT8wZ1bN5cF3jH6yD0sA4eU2W"].join(
      "",
    );
    const b64Pat = Buffer.from(
      ["GITHUB_TOKEN=", "ghp_", "K9mP2xL7qR4vT8wZ1bN5cF3jH6yD0sA4eU2W"].join(
        "",
      ),
      "utf8",
    ).toString("base64");

    for (const secret of [doppler, pscale, b64Pat]) {
      const sample = `payload=${secret}`;
      expect(detectExposureKinds(sample)).toContain("prefixed_key");
      expect(redactCoreSecrets(sample)).not.toContain(secret);
    }

    const localCurl = "curl -u admin:LocalPass99 http://127.0.0.1:8123/ping";
    expect(detectExposureKinds(localCurl)).toEqual([]);
  });
});
