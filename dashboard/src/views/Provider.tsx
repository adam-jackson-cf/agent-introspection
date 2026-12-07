import {
  DailyChart,
  DataTable,
  TableView,
  type Column,
  type Series,
} from "../charts";
import { type Row } from "../contracts";
import {
  HarnessName,
  Kpi,
  Panel,
  RateValue,
  rateSeriesColumns,
  Section,
  useSelectedHarnesses,
  useVisible,
  ViewLink,
} from "../components";
import {
  fmtCount,
  fmtPct,
  fmtSeconds,
  HARNESS_COLOR,
  HARNESS_LABEL,
  maybe,
  num,
  SERIES,
} from "../format";

const MIN_RATE_CALLS = 5;
const isAll = (row: Row) => row["harness"] === "";

const fmtRate = (value: number | null, calls?: number): string =>
  value === null || (calls !== undefined && calls < MIN_RATE_CALLS)
    ? "—"
    : `${value.toFixed(0)} tok/s`;

const fmtRateCell = (value: number | null, calls: number): string =>
  value === null || calls < MIN_RATE_CALLS ? "—" : value.toFixed(0);

const UNATTRIBUTED_RETRIES = "not attributable to project buckets";

function retryRoute(row: Row): string {
  const harness = String(row["harness"]);
  if (harness.startsWith("codex"))
    return maybe(row["attempts"]) === null
      ? `sampling attempts ${UNATTRIBUTED_RETRIES}`
      : `${fmtCount(num(row["attempts"]))} sampling attempts over ${fmtCount(num(row["steps"]))} steps`;
  if (harness === "oh-my-pi") return "auto-retry starts (activity hook)";
  return maybe(row["failed_attempts"]) === null
    ? `requests with attempt > 1 · failed and exhausted attempts ${UNATTRIBUTED_RETRIES}`
    : `requests with attempt > 1 · ${fmtCount(num(row["failed_attempts"]))} failed attempts · ${fmtCount(num(row["exhausted"]))} exhausted`;
}

function dailyByDay(daily: Row[]): { errors: Row[]; ttft: Row[] } {
  const errors: Record<string, Row> = {};
  const ttft: Record<string, Row> = {};
  for (const row of daily) {
    const day = String(row["day"]);
    const harness = String(row["harness"]);
    errors[day] = {
      ...(errors[day] ?? { day }),
      [harness]: maybe(row["error_rate"]),
      [`${harness}_n`]: num(row["rated_calls"]),
    };
    ttft[day] = {
      ...(ttft[day] ?? { day }),
      [harness]: maybe(row["ttft_p50"]),
    };
  }
  return { errors: Object.values(errors), ttft: Object.values(ttft) };
}

function throughputDailyByModel(rows: Row[]): {
  rows: Row[];
  series: Series[];
} {
  const totals = new Map<string, number>();
  for (const row of rows) {
    const model = String(row["model"] ?? "");
    if (!model) continue;
    totals.set(model, (totals.get(model) ?? 0) + num(row["calls"]));
  }
  const topModels = [...totals.entries()]
    .toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, SERIES.length)
    .map(([model]) => model);
  const included = new Set(topModels);
  const byDay = new Map<string, Row>();
  for (const row of rows) {
    const model = String(row["model"] ?? "");
    if (!included.has(model)) continue;
    const day = String(row["day"]);
    const rate =
      num(row["calls"]) >= MIN_RATE_CALLS ? maybe(row["output_rate"]) : null;
    byDay.set(day, { ...(byDay.get(day) ?? { day }), [model]: rate });
  }
  const series: Series[] = topModels.map((model, index) => ({
    key: model,
    label: model,
    color: SERIES[index]!,
  }));
  return { rows: [...byDay.values()], series };
}

function latencyColumns(
  throughputShown: boolean,
  genRateShown: boolean,
): Column[] {
  const columns: Column[] = [
    { key: "model", label: "Model" },
    {
      key: "calls",
      label: "Calls",
      numeric: true,
      render: (row) => fmtCount(num(row["calls"])),
    },
    {
      key: "p50",
      label: "P50 latency",
      numeric: true,
      render: (row) => fmtSeconds(maybe(row["p50"])),
    },
    {
      key: "p95",
      label: "P95 latency",
      numeric: true,
      render: (row) => fmtSeconds(maybe(row["p95"])),
    },
    {
      key: "ttft_p50",
      label: "P50 TTFT",
      numeric: true,
      render: (row) => fmtSeconds(maybe(row["ttft_p50"])),
    },
    {
      key: "ttft_p95",
      label: "P95 TTFT",
      numeric: true,
      render: (row) => fmtSeconds(maybe(row["ttft_p95"])),
    },
  ];
  if (throughputShown) {
    columns.push(
      {
        key: "output_rate",
        label: "Output rate (tok/s)",
        numeric: true,
        render: (row) =>
          fmtRateCell(maybe(row["output_rate"]), num(row["timed_calls"])),
      },
      {
        key: "output_rate_p50",
        label: "P50 rate",
        numeric: true,
        render: (row) =>
          fmtRateCell(maybe(row["output_rate_p50"]), num(row["rate_calls"])),
      },
      {
        key: "output_rate_p10",
        label: "P10 rate",
        numeric: true,
        render: (row) =>
          fmtRateCell(maybe(row["output_rate_p10"]), num(row["rate_calls"])),
      },
    );
  }
  if (genRateShown) {
    columns.push({
      key: "tps_p50",
      label: "Gen rate P50",
      numeric: true,
      render: (row) =>
        fmtRateCell(maybe(row["tps_p50"]), num(row["gen_calls"])),
    });
  }
  return columns;
}

function providerModel(data: Record<string, Row[]>) {
  const kpi = data["kpi"] ?? [];
  const retryAll = data["retries"] ?? [];
  const daily = dailyByDay(data["daily"] ?? []);
  const throughputDaily = throughputDailyByModel(
    data["throughput_daily"] ?? [],
  );
  return {
    all: kpi.find(isAll) ?? {},
    throughput: data["throughput_kpi"]?.[0] ?? {},
    retries: retryAll
      .filter((row) => !isAll(row))
      .map((row) => ({
        harness: row["harness"],
        extra: row["extra"],
        route: retryRoute(row),
      })),
    extraAttempts: retryAll.some(isAll)
      ? maybe(retryAll.find(isAll)!["extra"])
      : 0,
    errorDaily: daily.errors,
    ttftDaily: daily.ttft,
    throughputDaily,
    latency: data["latency"] ?? [],
  };
}

function hourRateDetail(tp: Row): string {
  const prefix = tp["hour_label"] ? `${String(tp["hour_label"])} · ` : "";
  const p50 = fmtRate(
    maybe(tp["hour_output_rate_p50"]),
    num(tp["hour_rate_calls"]),
  );
  return `${prefix}P50 ${p50} · n=${fmtCount(num(tp["hour_calls"]))}`;
}

function windowRateDetail(tp: Row): string {
  const p50 = fmtRate(maybe(tp["output_rate_p50"]), num(tp["rate_calls"]));
  const p10 = fmtRate(maybe(tp["output_rate_p10"]), num(tp["rate_calls"]));
  return `P50 ${p50} · P10 ${p10} · n=${fmtCount(num(tp["calls"]))}`;
}

function GlanceSection(props: {
  all: Row;
  throughput: Row;
  extraAttempts: number | null;
  disconnectsShown: boolean;
}) {
  const { all, throughput, extraAttempts, disconnectsShown } = props;
  return (
    <Section title="At a glance">
      <Kpi
        title="Model calls"
        value={fmtCount(num(all["calls"]))}
        detail={`${fmtCount(num(all["failed"]))} failed · ${fmtCount(num(all["cancelled"]))} cancelled by the user`}
        signals={["provider.calls"]}
        source="kpi"
      />
      <Kpi
        title="Call error rate"
        value={fmtPct(maybe(all["error_rate"]), 2)}
        detail={`failed / model calls not cancelled by the user · n=${fmtCount(num(all["rated_calls"]))}`}
        n={num(all["rated_calls"])}
        signals={["provider.error_rate"]}
        source="kpi"
      />
      {disconnectsShown ? (
        <Kpi
          title="Stream disconnects"
          value={fmtCount(num(all["disconnects"]))}
          detail={`of ${fmtCount(num(all["disconnect_den"]))} response streams`}
          signals={["provider.stream_disconnects"]}
          source="kpi"
        />
      ) : (
        <Kpi
          title="Retries"
          value={fmtCount(extraAttempts)}
          detail={
            extraAttempts === null
              ? `unavailable: some harness retries are ${UNATTRIBUTED_RETRIES}`
              : "attempts beyond the first per logical call"
          }
          signals={["provider.retries"]}
          source="retries"
        />
      )}
      <Kpi
        title="Unknown outcomes"
        value={fmtCount(num(all["unknown"]))}
        detail="calls with no success flag, error, or finish reason"
        signals={["provider.unknown_outcomes"]}
        source="kpi"
      />
      <Kpi
        title="Output rate (last hour)"
        value={fmtRate(
          maybe(throughput["hour_output_rate"]),
          num(throughput["hour_calls"]),
        )}
        detail={hourRateDetail(throughput)}
        signals={["provider.throughput"]}
        source="throughput_kpi"
      />
      <Kpi
        title="Output rate (window)"
        value={fmtRate(
          maybe(throughput["output_rate"]),
          num(throughput["calls"]),
        )}
        detail={windowRateDetail(throughput)}
        signals={["provider.throughput"]}
        source="throughput_kpi"
      />
    </Section>
  );
}

function DailySection(props: {
  series: Series[];
  errorDaily: Row[];
  ttftDaily: Row[];
  throughputDaily: { rows: Row[]; series: Series[] };
}) {
  const { series, errorDaily, ttftDaily, throughputDaily } = props;
  return (
    <Section title="Daily trend">
      <Panel
        title="Daily call error rate"
        subtitle="Per harness (UTC days)"
        signals={["provider.error_rate"]}
        source="daily"
      >
        <DailyChart
          rows={errorDaily}
          series={series}
          kind="line"
          format={(value) => fmtPct(value, 1)}
        />
        <TableView
          columns={[{ key: "day", label: "Day" }, ...rateSeriesColumns(series)]}
          rows={errorDaily}
        />
      </Panel>
      <Panel
        title="Daily median time to first token"
        subtitle="Per harness (UTC days)"
        signals={["provider.ttft"]}
        source="daily"
      >
        <DailyChart
          rows={ttftDaily}
          series={series}
          kind="line"
          format={fmtSeconds}
        />
        <TableView
          columns={[
            { key: "day", label: "Day" },
            ...series.map((entry) => ({
              key: entry.key,
              label: `${entry.label} (s)`,
              numeric: true,
            })),
          ]}
          rows={ttftDaily}
        />
      </Panel>
      <Panel
        title="Daily output rate by model"
        subtitle="Aggregate Σ output tokens / Σ call seconds for top models · buckets with < 5 calls omitted (UTC days)"
        signals={["provider.throughput"]}
        source="throughput_daily"
        span={12}
      >
        <DailyChart
          rows={throughputDaily.rows}
          series={throughputDaily.series}
          kind="line"
          format={(value) => fmtRate(value)}
        />
        <TableView
          columns={[
            { key: "day", label: "Day" },
            ...throughputDaily.series.map((entry) => ({
              key: entry.key,
              label: `${entry.label} (tok/s)`,
              numeric: true,
            })),
          ]}
          rows={throughputDaily.rows}
        />
      </Panel>
    </Section>
  );
}

function ErrorsSection(props: {
  data: Record<string, Row[]>;
  retries: Row[];
  conformanceShown: boolean;
}) {
  const { data, retries, conformanceShown } = props;
  return (
    <Section
      title={
        conformanceShown
          ? "Errors, retries, and conformance"
          : "Errors and retries"
      }
    >
      <Panel
        title="Call errors by class"
        signals={["provider.error_rate", "provider.stream_disconnects"]}
        source="errors"
      >
        <DataTable
          columns={[
            {
              key: "harness",
              label: "Harness",
              render: (row) => <HarnessName value={row["harness"]} />,
            },
            { key: "model", label: "Model" },
            { key: "error_class", label: "Class" },
            { key: "n", label: "Calls", numeric: true },
            {
              key: "last_seen",
              label: "Last seen (UTC)",
              render: (row) => String(row["last_seen"]).slice(0, 16),
            },
          ]}
          rows={data["errors"] ?? []}
          empty="No failed model calls in the selected range."
        />
        <ViewLink view="friction">Open Friction</ViewLink>
      </Panel>
      <Panel
        title="Retries"
        subtitle="Attempts beyond the first"
        signals={["provider.retries"]}
        source="retries"
      >
        <DataTable
          columns={[
            {
              key: "harness",
              label: "Harness",
              render: (row) => <HarnessName value={row["harness"]} />,
            },
            {
              key: "extra",
              label: "Extra attempts",
              numeric: true,
              render: (row) => fmtCount(maybe(row["extra"])),
            },
            { key: "route", label: "Measured as" },
          ]}
          rows={retries}
          empty="No model calls in the selected range."
        />
      </Panel>
      <Panel
        title="Model conformance"
        subtitle="Calls whose served model differs from the requested model"
        signals={["provider.model_conformance"]}
        source="conformance"
        span={12}
      >
        <DataTable
          columns={[
            {
              key: "harness",
              label: "Harness",
              render: (row) => <HarnessName value={row["harness"]} />,
            },
            {
              key: "with_response_model",
              label: "Calls with a served model",
              numeric: true,
            },
            { key: "mismatched", label: "Mismatched", numeric: true },
            {
              key: "rate",
              label: "Mismatch rate",
              numeric: true,
              render: (row) => (
                <RateValue
                  pct={maybe(row["mismatch_rate"])}
                  n={num(row["with_response_model"])}
                  digits={2}
                />
              ),
            },
          ]}
          rows={data["conformance"] ?? []}
          empty="No calls report a served model in the selected range."
        />
      </Panel>
    </Section>
  );
}

export default function Provider({ data }: { data: Record<string, Row[]> }) {
  const selected = useSelectedHarnesses();
  const disconnectsShown = useVisible("provider.stream_disconnects");
  const throughputShown = useVisible("provider.throughput");
  const genRateShown = useVisible("provider.generation_rate");
  const conformanceShown = useVisible("provider.model_conformance");
  const model = providerModel(data);
  const series = selected.map((harness) => ({
    key: harness,
    label: HARNESS_LABEL[harness],
    color: HARNESS_COLOR[harness],
  }));
  return (
    <>
      <GlanceSection
        all={model.all}
        throughput={model.throughput}
        extraAttempts={model.extraAttempts}
        disconnectsShown={disconnectsShown}
      />
      <DailySection
        series={series}
        errorDaily={model.errorDaily}
        ttftDaily={model.ttftDaily}
        throughputDaily={model.throughputDaily}
      />
      <Section title="Where does provider time go?">
        <Panel
          title={
            throughputShown
              ? "Latency, time to first token, and throughput by model"
              : "Latency and time to first token by model"
          }
          subtitle="Per model across selected harnesses; output rate is Σ output tokens / Σ call seconds (P50/P10 over ≥ 50 output tokens; — for < 5 calls). Generation rate excludes TTFT and overstates hidden-reasoning models."
          signals={[
            "provider.latency",
            "provider.ttft",
            "provider.throughput",
            "provider.generation_rate",
          ]}
          source="latency"
          span={12}
        >
          <DataTable
            columns={latencyColumns(throughputShown, genRateShown)}
            rows={model.latency}
          />
        </Panel>
      </Section>
      <ErrorsSection
        data={data}
        retries={model.retries}
        conformanceShown={conformanceShown}
      />
    </>
  );
}
