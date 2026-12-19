import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test } from "bun:test";
import { EXPOSURE_KIND_PATTERNS } from "../../packages/core/redact";
import {
  CANONICAL_EXPOSURE_KINDS,
  detectExposureKinds,
  EgressSanitizationError,
  egressScrubCount,
  REDACTED_EGRESS,
  redactErrorText,
  resetEgressScrubCount,
  sanitizeResponsePayload,
} from "./egress-redact";

interface SharedCanary {
  name: string;
  parts: string[];
  forbidden_parts: string[];
  exposure_kind: string | null;
}

const SHARED_CORPUS = JSON.parse(
  readFileSync(
    resolve(import.meta.dir, "../../tests/fixtures/sanitization_canaries.json"),
    "utf8",
  ),
) as { positive_canaries: SharedCanary[]; benign_lookalikes: string[] };

const CANARIES: readonly { kind: string; text: string; secret: string }[] = [
  ...SHARED_CORPUS.positive_canaries
    .filter(
      (entry): entry is SharedCanary & { exposure_kind: string } =>
        entry.exposure_kind !== null,
    )
    .map((entry) => ({
      kind: entry.exposure_kind,
      text: entry.parts.join(""),
      secret: entry.forbidden_parts.join(""),
    })),
  {
    kind: "prefixed_key",
    text: `aws ${"AKIA"}W3M5N7P2Q4R6S2T4 rejected`,
    secret: `${"AKIA"}W3M5N7P2Q4R6S2T4`,
  },
  {
    kind: "prefixed_key",
    text: `${"pypi-"}AgEIcHlwaS5vcmcCJGE4ZjE3YjkyLWMxZTMtNDY1OC05YTIzLTRkNTZlNzg5MDEyMwACJXsicGVybWlzc2lvbnMiOiAidXNlciIsICJ2ZXJzaW9uIjogMX0AAAYg9kLmNoPqRsTuVwXyZ rejected`,
    secret:
      "AgEIcHlwaS5vcmcCJGE4ZjE3YjkyLWMxZTMtNDY1OC05YTIzLTRkNTZlNzg5MDEyMwACJXsicGVybWlzc2lvbnMiOiAidXNlciIsICJ2ZXJzaW9uIjogMX0AAAYg9kLmNoPqRsTuVwXyZ",
  },
  {
    kind: "prefixed_key",
    text: `${"hf_"}qWzXrYtUpIoAsDfGhJkLzXcVbNmQwErTyU rejected`,
    secret: "qWzXrYtUpIoAsDfGhJkLzXcVbNmQwErTyU",
  },
];

describe("egress-redact (Dashboard HTTP fail-closed gate & core redact parity)", () => {
  beforeEach(() => {
    resetEgressScrubCount();
  });

  test("core <-> dashboard parity: covers every kind defined in packages/core/redact EXPOSURE_KIND_PATTERNS", () => {
    const coreKinds = EXPOSURE_KIND_PATTERNS.map(([kind]) => kind);
    expect(CANONICAL_EXPOSURE_KINDS).toEqual(coreKinds);

    for (const sample of CANARIES) {
      expect(detectExposureKinds(sample.text)).toContain(sample.kind);
    }
  });

  test("tightened precision excludes routine prose, code expressions, and numeric uid:gid", () => {
    const safeSamples = [
      ...SHARED_CORPUS.benign_lookalikes,
      'api_key="your-api-key-here"',
      'password="changeme123"',
      'password="sample_token"',
      'password="/path/to/key"',
      'password="./certs/dev.pem"',
      'password="../certs/dev.pem"',
      'password="~/keys/id_rsa"',
      `password="os.environ.get('PW')"`,
      'password="process.env.DB_PASS"',
      'password="settings.db_password"',
      'password="config.api_key"',
      'password="Optional[str]"',
      'token="Password"',
      "sk-example1234567890abcd",
      "ghp_dummy1234567890abcdef",
      "sk-fake_1234567890abcdef",
      "sk-xxxxxxxxxxxxxxxxxxxxxx",
      'api_key = "configuration_template"',
      'secret = "application_controller"',
      'password = "correcthorsebattery"',
      "curl -u admin:LocalPass123 http://localhost:8080/health",
      "curl -u admin:LocalPass123 http://127.0.0.1:8123/ping",
      "curl -u admin:LocalPass123 http://[::1]:8123/ping",
      'curl -u svc:LocalPass99 -X POST -H "Content-Type: application/json" http://127.0.0.1:8123/ping',
      `curl -sSf -u svc:LocalPass99 -d '{"a": 1}' -o /dev/null 'http://127.0.0.1:8123/ping'`,
      'curl -u admin:LocalPass123 -H "Origin: https://example.com" http://127.0.0.1:8123/ping',
    ];
    for (const sample of safeSamples) {
      expect(detectExposureKinds(sample)).toEqual([]);
    }
    const highEntropyKvSecrets = [
      'password = "xK9mP2qR7vN4bL8zW1cF"',
      'api_key = "m8Np3rS6wV9yB2eG4kJ7"',
      "secret = 'qW9Xr4tUp2oAs7fGh5kL'",
      'password="REDACTED" and password="xK9mP2qR7vN4bL8zW1cF"',
    ];
    for (const sample of highEntropyKvSecrets) {
      expect(detectExposureKinds(sample)).toContain("kv_secret");
    }
    const scrubbedKv = sanitizeResponsePayload({
      detail: 'password = "xK9mP2qR7vN4bL8zW1cF"',
    }) as { detail: string };
    expect(scrubbedKv.detail).not.toContain("xK9mP2qR7vN4bL8zW1cF");
    expect(
      detectExposureKinds(
        `sk-example1234567890 and ${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
      ),
    ).toContain("prefixed_key");
    const mustDetectCli = [
      "curl -u admin:Local123 http://localhost:8080 && curl -u svc:ProdPass99 https://api.prod.example",
      'curl -u admin:RealPass99 -H "Origin: http://localhost:3000" https://api.prod.example.com',
      "curl -x http://127.0.0.1:8080 -u admin:RealPass99 https://api.prod.example.com",
      "curl --proxy=http://127.0.0.1:8080 -u admin:RealPass99 https://api.prod.example.com",
      "curl -u admin:RealPass99 http://localhost:8080/a https://api.prod.example.com/b",
      "curl -u svc:RealPass99 http://localhost:8080/health api.prod.example.com/data",
      "curl -u svc:RealPass99 http://localhost:8080/health $REMOTE_URL",
      "curl -u svc:RealPass99 --url https://api.prod.example.com http://localhost:8080",
      "curl -u svc:RealPass99 --url=https://api.prod.example.com http://localhost:8080",
      "curl -U proxyuser:ProxyPass99 -x http://127.0.0.1:8080 http://localhost:8080/api",
      "curl -Uproxyuser:ProxyPass99 http://localhost:8080/api",
      "curl -u svc:RealPass99 --resolve localhost:8080:93.184.216.34 http://localhost:8080/",
      "curl -u svc:RealPass99 --resolve=localhost:8080:93.184.216.34 http://localhost:8080/",
      "curl -u svc:RealPass99 --connect-to localhost:8080:prod.example.com:443 https://localhost:8080/",
      "curl -u svc:RealPass99 --connect-to=localhost:8080:prod.example.com:443 https://localhost:8080/",
      'curl --proxy http://proxy.example.invalid:8080 --noproxy "" -u svc:ReviewSynthetic99 http://localhost:8123/ping',
      "curl --proxy=http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl -x http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --http-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --https-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --all-proxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --preproxy http://proxy.example.invalid:8080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --socks5-hostname proxy.example.invalid:1080 -u svc:ReviewSynthetic99 http://localhost:8123/ping",
      "curl --config /tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
      "curl --config=/tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
      "curl -K /tmp/curlrc -u svc:RealPass99 http://localhost:8123/ping",
      "curl --location-trusted -u svc:RealPass99 http://localhost:8123/ping",
      "curl --location -u svc:RealPass99 http://localhost:8123/ping",
      "curl -L -u svc:RealPass99 http://localhost:8123/ping",
      "curl -fsSL -u svc:RealPass99 http://localhost:8123/ping",
      "curl -u svc:RealPass99 http://localhost:8123/ping --next https://api.prod.example.com",
      "curl -u admin:RealPass99 http://localhost.evil.com/api",
      "curl -u admin:RealPass99 http://127.0.0.1.nip.io/api",
      "curl -u admin:RealPass99 prod.internal/api",
    ];
    for (const sample of mustDetectCli) {
      expect(detectExposureKinds(sample)).toContain("cli_basic_auth");
    }
  });

  test("sanitizeResponsePayload strips all canaries, tracks scrub count, and preserves safe keys", () => {
    const body = {
      model: "gemini-4-hydrogen-tiered-high",
      command_head: "exec_command",
      session_id: "550e8400-e29b-41d4-a716-446655440000",
      rows: CANARIES.map((c) => ({ detail: c.text })),
    };
    const sanitized = sanitizeResponsePayload(body) as {
      model: string;
      command_head: string;
      session_id: string;
      rows: { detail: string }[];
    };
    const wire = JSON.stringify(sanitized);
    for (const sample of CANARIES) {
      expect(wire).not.toContain(sample.secret);
    }
    expect(sanitized.model).toBe("gemini-4-hydrogen-tiered-high");
    expect(sanitized.command_head).toBe("exec_command");
    expect(egressScrubCount()).toBeGreaterThanOrEqual(CANARIES.length);
  });

  test("SAFE_EXACT_KEYS still scrubs high-confidence secrets stuffed into metadata fields", () => {
    const sanitized = sanitizeResponsePayload({
      model: `${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7`,
      session_id: "postgres://admin:StuffedInSess99@db/app",
    });
    const wire = JSON.stringify(sanitized);
    expect(wire).not.toContain("k9Mp2qR7vN4bL8zW1cFh");
    expect(wire).not.toContain("StuffedInSess99");
  });

  test("fallback aggressive redaction replaces kv-secret leaf values and fails closed if secret persists", () => {
    const sanitized = sanitizeResponsePayload({
      password: "xK9mP2qR7vN4bL8zW1cF",
    }) as { password: string };
    expect(sanitized.password).toBe(REDACTED_EGRESS);

    expect(() =>
      sanitizeResponsePayload(
        { ok: true },
        {
          serialize: () =>
            `{"leak":"${"ghp_"}k9Mp2qR7vN4bL8zW1cFhJ3tLyN0aD8xQ5mR2"}`,
        },
      ),
    ).toThrow(EgressSanitizationError);
  });

  test("redactErrorText strips secrets, emails, and home paths from error strings", () => {
    const msg = `DB::Exception failed for /Users/alice/repo postgres://u:ErrPass99@h/db ${"sk-"}k9Mp2qR7vN4bL8zW1cFh${"T3BlbkFJ"}m8Np3rS6wV9yB2eG4kJ7 alice@example.com`;
    const cleaned = redactErrorText(msg);
    expect(cleaned).not.toContain("ErrPass99");
    expect(cleaned).not.toContain("k9Mp2qR7vN4bL8zW1cFh");
    expect(cleaned).not.toContain("alice@example.com");
    expect(cleaned).not.toContain("/Users/alice");
  });

  test("credential-flag parity: scrubs quoted, unquoted, short -p/-a, attached, and argv secrets in payloads and errors", () => {
    const flagCases: readonly {
      label: string;
      text: string;
      secret: string;
    }[] = [
      {
        label: "docker long quoted",
        text: 'docker login --username alice --password "CanaryDockerPass99" registry.local',
        secret: "CanaryDockerPass99",
      },
      {
        label: "docker long single-quoted",
        text: "docker login --password 'CanarySinglePass99'",
        secret: "CanarySinglePass99",
      },
      {
        label: "docker short -p",
        text: 'docker login -u alice -p "CanaryShortPass99"',
        secret: "CanaryShortPass99",
      },
      {
        label: "mysql attached -p",
        text: "mysql -u root -pCanaryMysqlAttached99 appdb",
        secret: "CanaryMysqlAttached99",
      },
      {
        label: "redis-cli -a",
        text: "redis-cli -h 127.0.0.1 -a CanaryRedisPass99 ping",
        secret: "CanaryRedisPass99",
      },
      {
        label: "api token flag",
        text: "gh-helper --api-token CanaryFlagToken99 list",
        secret: "CanaryFlagToken99",
      },
      {
        label: "argv plain quotes",
        text: '["docker", "login", "--password", "CanaryArgvPass99"]',
        secret: "CanaryArgvPass99",
      },
      {
        label: "argv escaped quotes",
        text: '[\\"docker\\", \\"login\\", \\"--password\\", \\"CanaryEscapedArgv99\\"]',
        secret: "CanaryEscapedArgv99",
      },
      {
        label: "argv short -p",
        text: '["docker", "login", "-u", "alice", "-p", "CanaryArgvShort99"]',
        secret: "CanaryArgvShort99",
      },
    ];

    const payload = sanitizeResponsePayload({
      rows: flagCases.map((c) => ({ detail: c.text })),
      argv: ["docker", "login", "--password", "CanaryJsonArrayPass99"],
      safe: "docker login --username alice --password-stdin registry.local",
    }) as { safe: string };
    const wire = JSON.stringify(payload);
    for (const c of flagCases) {
      expect(wire).not.toContain(c.secret);
      const errOut = redactErrorText(`failed running ${c.text}`);
      expect(errOut).not.toContain(c.secret);
    }
    expect(wire).not.toContain("CanaryJsonArrayPass99");
    expect(payload.safe).toContain("--password-stdin");

    expect(() =>
      sanitizeResponsePayload(
        { ok: true },
        {
          serialize: () =>
            '{"cmd":"docker login --password \\"UnredactableFlagPass99\\""}',
        },
      ),
    ).toThrow(EgressSanitizationError);
  });

  test("quoted Basic-auth credentials with spaces and escaped quotes leave no password fragments", () => {
    const quotedCases = [
      {
        text: 'curl -u "alice:first SyntheticSuffix99" https://example.com',
        fragments: ["first", "SyntheticSuffix99"],
      },
      {
        text: "curl -u 'alice:first SingleSuffix99' https://example.com",
        fragments: ["first", "SingleSuffix99"],
      },
      {
        text: 'curl --user="alice:first \\"InnerQuote\\" EscapedSuffix99" https://example.com',
        fragments: ["first", "InnerQuote", "EscapedSuffix99"],
      },
      {
        text: 'curl -u "alice:first UnclosedSuffix99',
        fragments: ["first", "UnclosedSuffix99"],
      },
      {
        text: '["curl", "-u", "alice:first ArgvBasicSuffix99"]',
        fragments: ["first", "ArgvBasicSuffix99"],
      },
      {
        text: '[\\"curl\\", \\"-u\\", \\"alice:first JsonEscapedSuffix99\\"]',
        fragments: ["first", "JsonEscapedSuffix99"],
      },
    ];

    const sanitized = sanitizeResponsePayload({
      rows: quotedCases.map((c) => ({ detail: c.text })),
    });
    const wire = JSON.stringify(sanitized);
    for (const c of quotedCases) {
      const errOut = redactErrorText(`command failed: ${c.text}`);
      for (const frag of c.fragments) {
        expect(wire).not.toContain(frag);
        expect(errOut).not.toContain(frag);
      }
    }
  });

  test("key/value 'is' separator parity: scrubs 'password is ...' in payloads and errors without mangling prose", () => {
    const isCases = [
      { text: "DB password is CanaryIsPass99", secret: "CanaryIsPass99" },
      { text: 'api_key is "CanaryIsKey99"', secret: "CanaryIsKey99" },
      { text: "secret is 'CanaryIsSecret99'", secret: "CanaryIsSecret99" },
      { text: "access_token is CanaryIsToken99", secret: "CanaryIsToken99" },
    ];
    const sanitized = sanitizeResponsePayload({
      rows: isCases.map((c) => ({ detail: c.text })),
      prose: "local authentication is enabled for dev",
    }) as { prose: string };
    const wire = JSON.stringify(sanitized);
    for (const c of isCases) {
      expect(wire).not.toContain(c.secret);
      expect(redactErrorText(`error: ${c.text}`)).not.toContain(c.secret);
    }
    expect(sanitized.prose).toBe("local authentication is enabled for dev");

    expect(() =>
      sanitizeResponsePayload(
        { ok: true },
        { serialize: () => '{"msg":"password is UnredactableIsPass99"}' },
      ),
    ).toThrow(EgressSanitizationError);
  });
});
