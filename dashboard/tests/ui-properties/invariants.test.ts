import { describe, expect, test } from "bun:test";
import {
  checkApiViewErrorBanners,
  checkBrokenRenderedValues,
  checkDomSecretsAndHomePaths,
  checkUrlTabSync,
  collectVisibleDomText,
  findApiViewErrorBanner,
  findBrokenRenderedValue,
  findRawSecretOrHomePathLeak,
  type DocumentLike,
  type ElementLike,
  type RectLike,
} from "./invariant-checks";
import { buildBombadilArgs, parseArgs } from "./run-options";

function fakeElement(opts: {
  text?: string;
  innerText?: string;
  attrs?: Record<string, string>;
  rect?: RectLike;
  childrenBySelector?: Record<string, ElementLike[]>;
}): ElementLike {
  const attrs = opts.attrs ?? {};
  const children = opts.childrenBySelector ?? {};
  return {
    innerText: opts.innerText,
    textContent: opts.text ?? "",
    getAttribute: (name: string) => attrs[name] ?? null,
    getBoundingClientRect: () => opts.rect ?? { width: 120, height: 32 },
    querySelectorAll: (selector: string) => children[selector] ?? [],
  };
}

function fakeDocument(opts: {
  bodyText?: string;
  bySelector?: Record<string, ElementLike[]>;
}): DocumentLike {
  const map = opts.bySelector ?? {};
  return {
    readyState: "complete",
    body: { innerText: opts.bodyText ?? "", textContent: opts.bodyText ?? "" },
    querySelector: (selector: string) => map[selector]?.[0] ?? null,
    querySelectorAll: (selector: string) => map[selector] ?? [],
  };
}

describe("noRawSecretsOrHomePathsInDom helpers", () => {
  test("detects all required secret canary patterns without echoing values", () => {
    const samples: [string, string][] = [
      ["Anthropic", `token=${"sk"}-ant-api03-abcdefgh123456`],
      ["OpenAI", `token=${"sk"}-proj-abcdefgh123456`],
      ["GitHub classic", `tok=${"ghp"}_AbCdEfGhIjKlMnOpQrSt`],
      ["GitHub PAT", `tok=${"github_pat"}_11AAAAAA0123456789_abcdef`],
      ["AWS key", `aws=${"AKIA"}IOSFODNN7EXAMPLE`],
      ["PEM key", `-----BEGIN RSA ${"PRIVATE KEY"}-----`],
      ["JWT", `${"eyJ"}hbGciOiJIUzI1NiJ9.${"eyJ"}zdWIiOiIxMjM0NTY3ODkwIn0.sig`],
      ["Bearer", `Authorization: ${"Bearer"} AbCdEfGh1234567890_token`],
      ["URL creds", "https://deploy:s3cr3tpass@registry.example.com/pkg"],
    ];
    for (const [label, sample] of samples) {
      const issue = findRawSecretOrHomePathLeak(sample);
      expect(issue, `expected detection for ${label}`).not.toBe("");
      expect(issue).not.toContain("abcdefgh");
      expect(issue).not.toContain("s3cr3tpass");
    }
  });

  test("detects raw macOS, Linux, and /root/ home paths while allowing clean URLs", () => {
    expect(findRawSecretOrHomePathLeak("cwd /Users/alice/project")).toContain(
      "home path",
    );
    expect(findRawSecretOrHomePathLeak("cwd /home/bob/work")).toContain(
      "home path",
    );
    expect(findRawSecretOrHomePathLeak("config at /root/.bashrc")).toContain(
      "/root/",
    );
    expect(findRawSecretOrHomePathLeak("/root/app/main.py")).toContain(
      "/root/",
    );
    expect(
      findRawSecretOrHomePathLeak(
        "clean text ~/project https://docs.example.com/root/guide [REDACTED]",
      ),
    ).toBe("");
  });

  test("scans modals, popovers, tables, and SVG text nodes", () => {
    const doc = fakeDocument({
      bodyText: "Overview clean summary",
      bySelector: {
        "svg text": [fakeElement({ text: `axis /Users/eve/repo` })],
      },
    });
    expect(collectVisibleDomText(doc)).toContain("/Users/eve/repo");
    expect(checkDomSecretsAndHomePaths(doc)).toContain("home path");

    const modalDoc = fakeDocument({
      bodyText: "Clean page",
      bySelector: {
        '[role="dialog"]:not([hidden])': [
          fakeElement({ text: `${"ghp"}_AbCdEfGhIjKlMnOpQrSt` }),
        ],
      },
    });
    expect(checkDomSecretsAndHomePaths(modalDoc)).toContain("GitHub classic");
  });
});

describe("noBrokenRenderedValues helpers", () => {
  test("catches standalone NaN, Infinity, undefined, and [object Object]", () => {
    expect(findBrokenRenderedValue("Rate: NaN%")).toContain("NaN");
    expect(findBrokenRenderedValue("Delta: Infinity")).toContain("Infinity");
    expect(findBrokenRenderedValue("Delta: -Infinity")).toContain("Infinity");
    expect(findBrokenRenderedValue("Label: undefined")).toContain("undefined");
    expect(findBrokenRenderedValue("Cell: [object Object]")).toContain(
      "[object Object]",
    );
  });

  test("allows legitimate dashboard copy and formatted placeholders", () => {
    const clean = fakeDocument({
      bodyText:
        "Duration 120 nanoseconds; redefined threshold; rate —; 99.4%; 0 tasks",
      bySelector: {
        "svg text": [fakeElement({ text: "14d · 42%" })],
      },
    });
    expect(checkBrokenRenderedValues(clean)).toBe("");
  });
});

function makeTablist(
  tabs: { id: string; selected: boolean; controls?: string }[],
  ariaLabel = "Overview sections",
): ElementLike {
  const tabEls = tabs.map((t) =>
    fakeElement({
      text: t.id,
      attrs: {
        id: t.id,
        "aria-selected": t.selected ? "true" : "false",
        ...(t.controls ? { "aria-controls": t.controls } : {}),
      },
    }),
  );
  return fakeElement({
    attrs: { "aria-label": ariaLabel },
    childrenBySelector: {
      '[role="tab"]': tabEls,
      '[role="tab"][aria-selected="true"]': tabEls.filter(
        (el) => el.getAttribute("aria-selected") === "true",
      ),
    },
  });
}

describe("urlTabMatchesActiveTab helpers", () => {
  test("passes when URL ?tab= matches active tab and fails when stuck on old tab", () => {
    const syncedDoc = fakeDocument({
      bySelector: {
        '[role="tablist"]': [
          makeTablist([
            { id: "overview-tab-map", selected: false },
            { id: "overview-tab-cost", selected: true },
          ]),
        ],
      },
    });
    expect(checkUrlTabSync("?range=14&tab=cost", syncedDoc, "/overview")).toBe(
      "",
    );

    const staleDoc = fakeDocument({
      bySelector: {
        '[role="tablist"]': [
          makeTablist([
            { id: "overview-tab-map", selected: true },
            { id: "overview-tab-cost", selected: false },
          ]),
        ],
      },
    });
    expect(
      checkUrlTabSync("?range=14&tab=cost", staleDoc, "/overview"),
    ).toContain("URL ?tab=cost does not match active tab 'overview-tab-map'");
  });

  test("supports overview tab aliases and glossary search exemption", () => {
    const aliasDoc = fakeDocument({
      bySelector: {
        '[role="tablist"]': [
          makeTablist([
            { id: "overview-tab-map", selected: false },
            { id: "overview-tab-failures", selected: true },
          ]),
        ],
      },
    });
    expect(checkUrlTabSync("?tab=quality", aliasDoc, "/overview")).toBe("");

    const glossarySearchDoc = fakeDocument({
      bySelector: {
        ".gl-search-input.is-active": [fakeElement({ text: "" })],
        '[role="tablist"]': [
          makeTablist(
            [
              { id: "glossary-tab-signals", selected: false },
              { id: "glossary-tab-concepts", selected: false },
            ],
            "Glossary sections",
          ),
        ],
      },
    });
    expect(
      checkUrlTabSync("?tab=concepts", glossarySearchDoc, "/glossary"),
    ).toBe("");
  });

  test("ignores secondary subtab lists and empty ?tab= params", () => {
    const subtabDoc = fakeDocument({
      bySelector: {
        '[role="tablist"]': [
          makeTablist([
            { id: "verif-subtab-cost", selected: false },
            { id: "verif-subtab-other", selected: true },
          ]),
        ],
      },
    });
    expect(checkUrlTabSync("?tab=cost", subtabDoc, "/verification")).toBe("");
    expect(checkUrlTabSync("?range=14", subtabDoc, "/verification")).toBe("");
  });
});

describe("noApiViewErrorBanners helpers", () => {
  test("detects API/ClickHouse error banners and alert notices", () => {
    expect(
      findApiViewErrorBanner("Query failed. Try a shorter range or retry."),
    ).toContain("query failure");
    expect(
      findApiViewErrorBanner(
        "2 of this view's datasets could not be loaded (summary, daily).",
      ),
    ).toContain("partial dataset");
    expect(findApiViewErrorBanner("Safety summary unavailable")).toContain(
      "safety summary",
    );
    expect(
      findApiViewErrorBanner("DB::Exception: UNKNOWN_IDENTIFIER (Code: 47)"),
    ).toContain("ClickHouse");

    const alertDoc = fakeDocument({
      bySelector: {
        '.state-notice[role="alert"], .safety-highlights-error[role="alert"], .range-notice[role="status"]':
          [
            fakeElement({
              text: "Panel could not be displayed.",
              attrs: { role: "alert" },
            }),
          ],
      },
    });
    expect(checkApiViewErrorBanners(alertDoc)).toContain("error boundary");
  });

  test("allows clean dashboard views with ClickHouse headers, Claude Code counts, and drift badges", () => {
    const cleanDoc = fakeDocument({
      bodyText:
        "ClickHouse code · Claude Code: 2 healthy · No active alerts · 1 active drift alert",
    });
    expect(checkApiViewErrorBanners(cleanDoc)).toBe("");
  });
});

describe("Bombadil runner CLI presets", () => {
  test("supports deterministic --preset ci and flag overrides", () => {
    const ci = parseArgs(["--preset", "ci"]);
    expect(ci.mode).toBe("test");
    expect(ci.timeLimit).toBe("30s");
    expect(ci.parallelism).toBe(1);
    expect(ci.swarm).toBe(false);

    const ciArgs = buildBombadilArgs(ci, "/tmp/out.trace", "http://127.0.0.1");
    expect(ciArgs).toContain("test");
    expect(ciArgs).toContain("--time-limit");
    expect(ciArgs).toContain("30s");
    expect(ciArgs).not.toContain("--swarm");

    const overridden = parseArgs(["--preset", "ci", "--time-limit", "15s"]);
    expect(overridden.mode).toBe("test");
    expect(overridden.timeLimit).toBe("15s");
  });

  test("supports deep preset and explicit CLI flag overrides", () => {
    const deep = parseArgs([
      "--preset",
      "deep",
      "--mode",
      "fuzz",
      "--time-limit-run",
      "20s",
      "--parallelism",
      "2",
      "--width",
      "1440",
      "--height",
      "960",
      "--output-path",
      "/tmp/custom.trace",
      "--coverage-symbols",
      "all",
      "--start-path",
      "safety",
      "--no-swarm",
      "--swarm",
    ]);
    expect(deep.mode).toBe("fuzz");
    expect(deep.runLimit).toBe("20s");
    expect(deep.parallelism).toBe(2);
    expect(deep.width).toBe(1440);
    expect(deep.height).toBe(960);
    expect(deep.keepTrace).toBe(true);
    expect(deep.startPath).toBe("/safety");
    expect(deep.swarm).toBe(true);

    const fuzzArgs = buildBombadilArgs(
      deep,
      deep.tracePath ?? "/tmp/custom.trace",
      "http://127.0.0.1/safety",
    );
    expect(fuzzArgs).toContain("--time-limit-fuzz");
    expect(fuzzArgs).toContain("--swarm");
    expect(fuzzArgs).toContain("--coverage-symbols");
  });

  test("throws on unknown preset name", () => {
    expect(() => parseArgs(["--preset", "bogus"])).toThrow(
      "Unknown Bombadil preset",
    );
  });
});
