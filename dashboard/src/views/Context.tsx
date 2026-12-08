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
  SessionLink,
  useView,
  VerdictBanner,
  verdictFromData,
} from "../components";
import {
  allRow,
  fmtCount,
  fmtPct,
  maybe,
  num,
  orDash,
  SERIES,
  shortTime,
} from "../format";

const DAILY_RATE_SERIES: Series[] = [
  { key: "cache_hit_rate", label: "Cache hit rate", color: SERIES[0]! },
  { key: "cache_cliff_rate", label: "Cache cliff rate", color: SERIES[1]! },
];

const DAILY_TOKEN_SERIES: Series[] = [
  { key: "cached_input", label: "Cached input", color: SERIES[0]! },
  { key: "cache_creation_input", label: "Cache creation", color: SERIES[1]! },
  { key: "fresh_uncached", label: "Fresh uncached", color: SERIES[2]! },
];

const DAILY_TOKEN_COLUMNS: Column[] = [
  { key: "day", label: "Day", render: (row) => orDash(row["day"]) },
  {
    key: "cached_input",
    label: "Cached input",
    numeric: true,
    render: (row) => fmtCount(num(row["cached_input"])),
  },
  {
    key: "cache_creation_input",
    label: "Cache creation",
    numeric: true,
    render: (row) => fmtCount(num(row["cache_creation_input"])),
  },
  {
    key: "fresh_uncached",
    label: "Fresh uncached",
    numeric: true,
    render: (row) => fmtCount(num(row["fresh_uncached"])),
  },
  {
    key: "input_tokens",
    label: "Total input",
    numeric: true,
    render: (row) => fmtCount(num(row["input_tokens"])),
  },
];

const BY_MODEL_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  { key: "model", label: "Model", render: (row) => orDash(row["model"]) },
  {
    key: "tasks",
    label: "Tasks",
    numeric: true,
    render: (row) => fmtCount(num(row["tasks"])),
  },
  {
    key: "input_tokens",
    label: "Input tokens",
    numeric: true,
    render: (row) => fmtCount(num(row["input_tokens"])),
  },
  {
    key: "cache_hit_rate",
    label: "Cache hit",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_hit_rate"])),
  },
  {
    key: "uncached_input",
    label: "Uncached",
    numeric: true,
    render: (row) => fmtCount(num(row["uncached_input"])),
  },
  {
    key: "cache_creation_5m_tokens",
    label: "5m writes",
    numeric: true,
    render: (row) => fmtCount(num(row["cache_creation_5m_tokens"])),
  },
  {
    key: "cache_creation_1h_tokens",
    label: "1h writes",
    numeric: true,
    render: (row) => fmtCount(num(row["cache_creation_1h_tokens"])),
  },
  {
    key: "cache_cliff_rate",
    label: "Cache cliff",
    numeric: true,
    render: (row) => (
      <RateValue pct={maybe(row["cache_cliff_rate"])} n={num(row["tasks"])} />
    ),
  },
  {
    key: "total_compactions",
    label: "Compactions",
    numeric: true,
    render: (row) =>
      `${fmtCount(num(row["total_compactions"]))} (${fmtCount(num(row["explicit_compactions"]))} explicit · ${fmtCount(num(row["inferred_compactions"]))} inferred)`,
  },
  {
    key: "duplicate_exact_rereads",
    label: "Duplicate re-reads",
    numeric: true,
    render: (row) => fmtCount(num(row["duplicate_exact_rereads"])),
  },
];

const UNCACHED_SESSION_COLUMNS: Column[] = [
  {
    key: "harness",
    label: "Harness",
    render: (row) => <HarnessName value={row["harness"]} />,
  },
  {
    key: "session_id",
    label: "Session",
    render: (row) => (
      <SessionLink harness={row["harness"]} session={row["session_id"]} />
    ),
  },
  { key: "models", label: "Models", render: (row) => orDash(row["models"]) },
  {
    key: "uncached",
    label: "Uncached",
    numeric: true,
    render: (row) => fmtCount(num(row["uncached"])),
  },
  {
    key: "cache_rate",
    label: "Cache hit",
    numeric: true,
    render: (row) => fmtPct(maybe(row["cache_rate"])),
  },
  {
    key: "creation",
    label: "Cache writes",
    numeric: true,
    render: (row) => fmtCount(num(row["creation"])),
  },
  {
    key: "output",
    label: "Output",
    numeric: true,
    render: (row) => fmtCount(num(row["output"])),
  },
  {
    key: "operations",
    label: "Operations",
    numeric: true,
    render: (row) => fmtCount(num(row["operations"])),
  },
  {
    key: "last_seen",
    label: "Last seen (UTC)",
    render: (row) => shortTime(row["last_seen"]),
  },
];

function ContextGlance({ all }: { all: Row }) {
  const tasks = num(all["tasks"]);
  return (
    <Section title="At a glance" zone="primary" strip columns={5}>
      <Kpi
        title="Input tokens"
        source="kpi"
        value={fmtCount(num(all["input_tokens"]))}
        detail={`${fmtCount(num(all["uncached_input"]))} uncached · ${fmtCount(num(all["cached_input"]))} cached`}
        signals={["usage.input_tokens", "usage.uncached_input"]}
        span={1}
      />
      <Kpi
        title="Cache hit rate"
        source="kpi"
        value={fmtPct(maybe(all["cache_hit_rate"]))}
        detail={`${fmtCount(num(all["cached_input"]))} of ${fmtCount(num(all["input_tokens"]))} input tokens`}
        n={tasks}
        signals={["usage.cache_utilization"]}
        span={1}
      />
      <Kpi
        title="Cache cliff rate"
        source="kpi"
        value={fmtPct(maybe(all["cache_cliff_rate"]))}
        detail={`${fmtCount(num(all["cache_cliff_tasks"]))} of ${fmtCount(tasks)} tasks`}
        n={tasks}
        signals={["context.cache_cliff"]}
        span={1}
      />
      <Kpi
        title="Cache writes (5m / 1h)"
        source="kpi"
        value={fmtCount(num(all["cache_creation_input"]))}
        detail={`${fmtCount(num(all["cache_creation_5m_tokens"]))} 5m · ${fmtCount(num(all["cache_creation_1h_tokens"]))} 1h`}
        signals={["context.cache_ttl", "usage.cache_creation"]}
        span={1}
      />
      <Kpi
        title="Compactions & re-reads"
        source="kpi"
        value={fmtCount(num(all["total_compactions"]))}
        detail={`${fmtCount(num(all["explicit_compactions"]))} explicit · ${fmtCount(num(all["inferred_compactions"]))} inferred · ${fmtCount(num(all["duplicate_exact_rereads"]))} duplicate re-reads`}
        signals={["context.compaction"]}
        span={1}
      />
    </Section>
  );
}

export function Context({ data }: { data: Record<string, Row[]> }) {
  const { minRateN } = useView();
  const all = allRow(data["kpi"]);
  const daily = data["daily"] ?? [];
  const dailyRates = daily.map((row) => ({
    ...row,
    cache_hit_rate_n: num(row["tasks"]),
    cache_cliff_rate_n: num(row["tasks"]),
  }));
  const dailyTokens = daily.map((row) => {
    const creation = num(row["cache_creation_input"]);
    const uncached = num(row["uncached_input"]);
    return {
      ...row,
      cached_input: num(row["cached_input"]),
      cache_creation_input: creation,
      fresh_uncached: Math.max(0, uncached - creation),
    };
  });

  return (
    <>
      <VerdictBanner verdict={verdictFromData(data)} />
      <ContextGlance all={all} />
      <Section title="Daily trend" zone="primary">
        <Panel
          title="Daily cache hit and cache cliff rates"
          source="daily"
          subtitle="Token-weighted cache hit rate and share of tasks with a mid-session cache cliff (UTC days); dashed bridges connect active days across idle gaps"
          signals={["usage.cache_utilization", "context.cache_cliff"]}
          span={6}
        >
          <DailyChart
            rows={dailyRates}
            series={DAILY_RATE_SERIES}
            seriesKind="rate"
            height={220}
            max={100}
            fixed
            markers={{ minN: minRateN }}
            format={(value) => fmtPct(value, 0)}
          />
          <TableView
            columns={[
              { key: "day", label: "Day" },
              ...rateSeriesColumns(DAILY_RATE_SERIES),
            ]}
            rows={dailyRates}
          />
        </Panel>
        <Panel
          title="Daily token consumption"
          source="daily"
          subtitle="Stacked cached, cache-creation, and fresh uncached input tokens per day; stack height is total input tokens (UTC days)"
          signals={[
            "usage.input_tokens",
            "usage.uncached_input",
            "usage.cache_creation",
          ]}
          span={6}
        >
          <DailyChart
            rows={dailyTokens}
            series={DAILY_TOKEN_SERIES}
            seriesKind="volume"
            height={220}
            format={fmtCount}
          />
          <TableView columns={DAILY_TOKEN_COLUMNS} rows={dailyTokens} />
        </Panel>
      </Section>
      <Section title="Cache and compaction breakdown" zone="detail">
        <Panel
          title="Cache and compaction by model"
          source="by_model"
          subtitle="Harness and model ordered by input tokens; includes 5m vs 1h cache writes, cache cliffs, compactions, and duplicate exact re-reads"
          signals={[
            "usage.input_tokens",
            "usage.cache_utilization",
            "context.cache_ttl",
            "context.compaction",
            "context.cache_cliff",
          ]}
          span={12}
        >
          <DataTable
            columns={BY_MODEL_COLUMNS}
            rows={data["by_model"] ?? []}
            empty="No context and cache rows in the selected range."
          />
        </Panel>
        <Panel
          title="Sessions with most uncached input"
          source="uncached_sessions"
          subtitle="Top 20 sessions by uncached input tokens; open a session to inspect tasks and calls"
          signals={["usage.uncached_input", "usage.cache_utilization"]}
          span={12}
        >
          <DataTable
            columns={UNCACHED_SESSION_COLUMNS}
            rows={data["uncached_sessions"] ?? []}
            empty="No usage-active sessions in the selected range."
          />
        </Panel>
      </Section>
    </>
  );
}

export default Context;
