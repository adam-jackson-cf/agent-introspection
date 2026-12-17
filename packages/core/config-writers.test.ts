import { describe, expect, test } from "bun:test";
import {
  ConfigFileError,
  readTable,
  removeTomlKeys,
  tomlValue,
  updateTable,
} from "./config-writers";
import { parseToml } from "./toml";

const HTTP_LOGS = {
  "otlp-http": {
    endpoint: "http://localhost:4318/v1/logs",
    protocol: "binary",
  },
};

const CODEX = `# Codex settings
model = "gpt-5"

[otel]
environment = "dev" # kept
log_user_prompt = true
exporter = { otlp-grpc = { endpoint = "http://localhost:4317" } } # the logs exporter

# Notes about projects, kept
[projects."/work/repo"]
trust_level = "trusted"
`;

const SPLIT_OTEL = `[otel] # telemetry
# the deployment name
environment = "dev" # dev or prod
note = """
# not a comment
nor # this""" # but this is

# where logs go
[otel.exporter.otlp-grpc]
# the collector on this machine
endpoint = "http://localhost:4317" # gRPC
headers = [
  "a", # first
  # between
  "b",
]
`;

describe("config-writers parity with Python test_config_writers.py", () => {
  test("TOML edits managed key in place and preserves surrounding file", () => {
    const update = updateTable(CODEX, "toml", "otel", {
      exporter: HTTP_LOGS,
      trace_exporter: HTTP_LOGS,
    });
    expect(update.notes).toEqual([]);
    const lines = update.text.split("\n");
    expect(lines.slice(0, 6)).toEqual(CODEX.split("\n").slice(0, 6));
    expect(lines[6]).toBe(
      'exporter = { otlp-http = { endpoint = "http://localhost:4318/v1/logs", protocol = "binary" } } # the logs exporter',
    );
    expect(lines[7]?.startsWith("trace_exporter = { otlp-http = ")).toBe(true);
    expect(update.text.endsWith(CODEX.slice(CODEX.indexOf("\n# Notes")))).toBe(
      true,
    );
    const doc = parseToml(update.text);
    expect((doc["otel"] as Record<string, unknown>)["environment"]).toBe("dev");
    expect(doc["projects"]).toEqual({
      "/work/repo": { trust_level: "trusted" },
    });
  });

  test("TOML regenerates sub-table with moved comments matching Python output", () => {
    const text = `${SPLIT_OTEL}\n# after\n[tui]\nx = 1\n`;
    const update = updateTable(text, "toml", "otel", { log_user_prompt: true });
    expect(
      update.text.startsWith(
        "[otel]\n" +
          "# telemetry\n" +
          "# the deployment name\n" +
          "# dev or prod\n" +
          'environment = "dev"\n' +
          "# but this is\n" +
          'note = "# not a comment\\nnor # this"\n' +
          "# where logs go\n" +
          "# the collector on this machine\n" +
          "# gRPC\n" +
          "# first\n" +
          "# between\n" +
          "exporter = { otlp-grpc = ",
      ),
    ).toBe(true);
    expect(
      update.text.endsWith("log_user_prompt = true\n\n# after\n[tui]\nx = 1\n"),
    ).toBe(true);
    expect(
      (parseToml(update.text)["otel"] as Record<string, unknown>)["note"],
    ).toBe("# not a comment\nnor # this");
    expect(update.notes.length).toBe(1);
    expect(
      update.notes[0]?.endsWith(
        "its 9 comment line(s) now sit above the key each described",
      ),
    ).toBe(true);
  });

  test("TOML ignores header-like lines in multiline strings, keeps CRLF, rejects inline tables", () => {
    const ml =
      '[otel]\nnote = """\n[otel.exporter]\nexporter = 1\n"""\n\n[tui]\nx = 1\n';
    const doc = parseToml(
      updateTable(ml, "toml", "otel", { exporter: HTTP_LOGS }).text,
    );
    expect((doc["otel"] as Record<string, unknown>)["note"]).toBe(
      "[otel.exporter]\nexporter = 1\n",
    );
    expect((doc["otel"] as Record<string, unknown>)["exporter"]).toEqual(
      HTTP_LOGS,
    );

    const crlf = "# settings\r\nmodel = 'a'\r\n\r\n[tui]\r\nx = 1\r\n";
    expect(
      updateTable(crlf, "toml", "", { model: "b", effort: "high" }).text,
    ).toBe(
      '# settings\r\nmodel = "b"\r\neffort = "high"\r\n\r\n[tui]\r\nx = 1\r\n',
    );
    expect(updateTable("[otel]\nx = 1", "toml", "otel", { y: 2 }).text).toBe(
      "[otel]\nx = 1\ny = 2\n",
    );

    for (const bad of [
      'otel = { environment = "dev" }\n',
      'otel.environment = "dev"\n',
    ]) {
      expect(() =>
        updateTable(bad, "toml", "otel", { exporter: HTTP_LOGS }),
      ).toThrow(/change it by hand/);
    }
    expect(() =>
      removeTomlKeys(
        'signoz = { docker_host = "x", clickhouse_url = "http://127.0.0.1:8123" }\n',
        [["signoz", "docker_host"]],
      ),
    ).toThrow(/delete them by hand/);
  });

  test("TOML scalar round-trip and error cases match Python", () => {
    const roundTripValues: unknown[] = [
      "plain",
      'quote " backslash \\ tab \t newline \n bell \x07 delete \x7f',
      true,
      false,
      -42,
      1.5,
      1e300,
      Infinity,
      -Infinity,
      [1, "two", [3]],
      {},
      { "bare-key": { "key with space": "x", n: 1 } },
      new Date("2026-10-13T12:30:00.000Z"),
    ];
    for (const value of roundTripValues) {
      expect(parseToml(`v = ${tomlValue(value)}`)["v"]).toEqual(value);
    }
    expect(() =>
      updateTable('[[otel]]\nenvironment = "dev"\n', "toml", "otel", { a: 1 }),
    ).toThrow(/otel is not a table/);
    expect(() => readTable("[otel", "toml", "otel")).toThrow(/not valid TOML/);
    expect(() => updateTable("", "dotenv", "", { A: { b: 1 } })).toThrow(
      ConfigFileError,
    );
  });
});
