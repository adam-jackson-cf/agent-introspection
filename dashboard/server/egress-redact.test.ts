import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  detectExposureKinds,
  EgressSanitizationError,
  egressScrubCount,
  EXPOSURE_DETECTORS,
  REDACTED_EGRESS,
  redactErrorText,
  resetEgressScrubCount,
  sanitizeResponsePayload,
} from "./egress-redact";

const CANARIES: readonly { kind: string; text: string; secret: string }[] = [
  {
    kind: "prefixed_key",
    text: "key sk-proj-CanaryOpenAIKey123456 failed",
    secret: "CanaryOpenAIKey123456",
  },
  {
    kind: "prefixed_key",
    text: "token ghp_CanaryGitHubToken12345678 failed",
    secret: "CanaryGitHubToken12345678",
  },
  {
    kind: "prefixed_key",
    text: "aws AKIAIOSFODNN7CANARYKEY rejected",
    secret: "AKIAIOSFODNN7CANARYKEY",
  },
  {
    kind: "prefixed_key",
    text: "pypi-CanaryPypiToken12345678 rejected",
    secret: "CanaryPypiToken12345678",
  },
  {
    kind: "prefixed_key",
    text: "hf_CanaryHuggingFace12345678 rejected",
    secret: "CanaryHuggingFace12345678",
  },
  {
    kind: "pem_key",
    text: "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEACanaryKeyBody\n-----END RSA PRIVATE KEY-----",
    secret: "CanaryKeyBody",
  },
  {
    kind: "uri_password",
    text: "connect postgres://admin:SecretPass99@db.internal:5432/app",
    secret: "SecretPass99",
  },
  {
    kind: "auth_header",
    text: "Authorization: Bearer CanaryBearerToken987654321",
    secret: "CanaryBearerToken987654321",
  },
  {
    kind: "cli_basic_auth",
    text: "curl -u svcuser:CanaryBasicPass99 https://api.example.com",
    secret: "CanaryBasicPass99",
  },
  {
    kind: "jwt",
    text: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJjYW5hcnkxMjM0NTYifQ.CanaryJwtSignature1234567890",
    secret: "CanaryJwtSignature1234567890",
  },
  {
    kind: "kv_secret",
    text: 'config password="CanaryKvSecret99" loaded',
    secret: "CanaryKvSecret99",
  },
  {
    kind: "email",
    text: "notify alice.canary@example.com on failure",
    secret: "alice.canary@example.com",
  },
];

describe("egress-redact (Dashboard HTTP fail-closed gate & Python parity)", () => {
  beforeEach(() => {
    resetEgressScrubCount();
  });

  test("Python <-> TS parity: covers every kind defined in redact.EXPOSURE_KIND_PATTERNS", () => {
    const pyPath = resolve(
      import.meta.dir,
      "../../src/agent_introspection/foundation/redact.py",
    );
    const pySource = readFileSync(pyPath, "utf8");
    const blockMatch =
      /EXPOSURE_KIND_PATTERNS[\s\S]*?=\s*\(([\s\S]*?)\n\)/.exec(pySource);
    expect(blockMatch).not.toBeNull();
    const pyKinds = [...blockMatch![1]!.matchAll(/\(\s*"([a-z_]+)"\s*,/g)].map(
      (m) => m[1]!,
    );
    const tsKinds = EXPOSURE_DETECTORS.map((d) => d.kind);
    expect(tsKinds).toEqual(pyKinds);

    for (const sample of CANARIES) {
      expect(detectExposureKinds(sample.text)).toContain(sample.kind);
    }
  });

  test("tightened precision excludes routine prose, code expressions, and numeric uid:gid", () => {
    const safeSamples = [
      "basic authentication is enabled",
      "basic configuration for local dev",
      "SELECT * FROM pk_session_events",
      "api_key = os.environ.get('API_KEY')",
      "secret = process.env.MY_SECRET",
      "password = settings.db_password",
      "password = config.password",
      "api_key: Optional[str]",
      "private_key = /etc/ssl/key.pem",
      "private_key = ./certs/dev.pem",
      "docker run --user 1000:1000 alpine id",
      "curl -u 1000:1000 https://example.com",
      "basic config.yaml settings",
      'password="REDACTED"',
      'password="placeholder"',
      'api_key="your_api_key"',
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
    const quotedAlphaSecrets = [
      'password = "correcthorsebattery"',
      'api_key = "lowercasesecretkey"',
      "secret = 'mysecretpassphrase'",
      'password="REDACTED" and password="correcthorsebattery"',
    ];
    for (const sample of quotedAlphaSecrets) {
      expect(detectExposureKinds(sample)).toContain("kv_secret");
    }
    const scrubbedAlpha = sanitizeResponsePayload({
      detail: 'password = "correcthorsebattery"',
    }) as { detail: string };
    expect(scrubbedAlpha.detail).not.toContain("correcthorsebattery");
    expect(
      detectExposureKinds(
        "sk-example1234567890 and sk-proj-RealLiveKey123456789",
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
      model: "sk-proj-StuffedInModel9999",
      session_id: "postgres://admin:StuffedInSess99@db/app",
    });
    const wire = JSON.stringify(sanitized);
    expect(wire).not.toContain("StuffedInModel9999");
    expect(wire).not.toContain("StuffedInSess99");
  });

  test("fallback aggressive redaction replaces kv-secret leaf values and fails closed if secret persists", () => {
    const sanitized = sanitizeResponsePayload({
      password: "PlainCanaryPassword99",
    }) as { password: string };
    expect(sanitized.password).toBe(REDACTED_EGRESS);

    expect(() =>
      sanitizeResponsePayload(
        { ok: true },
        { serialize: () => '{"leak":"ghp_UnredactableCanary123456"}' },
      ),
    ).toThrow(EgressSanitizationError);
  });

  test("redactErrorText strips secrets, emails, and home paths from error strings", () => {
    const msg =
      "DB::Exception failed for /Users/alice/repo postgres://u:ErrPass99@h/db sk-proj-ErrKey123456789 alice@example.com";
    const cleaned = redactErrorText(msg);
    expect(cleaned).not.toContain("ErrPass99");
    expect(cleaned).not.toContain("ErrKey123456789");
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
