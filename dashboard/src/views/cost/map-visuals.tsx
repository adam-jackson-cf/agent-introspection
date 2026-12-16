import type { Row } from "../../contracts";
import { Panel, useView } from "../../components";
import { fmtPct, fmtTokens } from "../../format";
import {
  QuadrantScatter,
  type QuadrantPoint,
} from "../../visualizations/QuadrantScatter";
import { buildBucketItems } from "./model";

const COST_MAP_GUIDE = (
  <ul className="popover-bullets">
    <li>
      <strong>4-Quadrant Cost Map:</strong> plots projects by{" "}
      <strong>tokens per task</strong> (leaner right →) versus{" "}
      <strong>errored token share</strong> (cleaner up ↑). Dot shade and size
      scale with task volume.
    </li>
    <li>
      <strong>Top-right quadrant:</strong> lean, clean-running projects;{" "}
      <strong>bottom-left</strong> flags heavy spend with elevated error waste.
    </li>
  </ul>
);

export function CostMapVisuals({ rows }: { rows: Row[] }) {
  const { minRateN } = useView();
  const items = buildBucketItems(rows, minRateN);
  const points: QuadrantPoint[] = items
    .filter((i) => i.tasks > 0 && i.totalTokens > 0 && i.tokensPerTask !== null)
    .map((i) => {
      const erroredShare = (i.erroredTokens / i.totalTokens) * 100;
      return {
        id: i.bucket,
        label: i.bucket,
        x: i.tokensPerTask!,
        y: erroredShare,
        tasks: i.tasks,
        lowHistory: i.tasks < minRateN,
        detail: `${fmtTokens(i.totalTokens)} total tokens`,
      };
    });

  return (
    <Panel
      id="cost-map-quadrant"
      title="Cost efficiency map"
      titleTip="Compare project token spend per task against errored token share. Leaner and cleaner projects sit up and right."
      source="by_bucket"
      signals={["usage.input_tokens", "usage.output_tokens"]}
      span={12}
      zone="breakdown"
      dataQ="Q23"
      hideContributors
      chartGuide={COST_MAP_GUIDE}
    >
      <QuadrantScatter
        points={points}
        ariaLabel="Project tokens per task versus errored token share quadrant"
        subtitle="Project unit token spend vs. errored-task token share (dot shade/size = task volume)"
        emptyHint={
          points.length === 0
            ? "No projects with recorded token spend in the active scope."
            : undefined
        }
        xAxis={{
          label: "Tokens per task (leaner right →)",
          lowerRight: true,
          format: (v) => fmtTokens(v),
          readoutFormat: (v) => `${fmtTokens(v)}/task`,
        }}
        yAxis={{
          label: "Errored token share (cleaner up ↑)",
          higherUp: false,
          format: (v) => fmtPct(v),
          readoutFormat: (v) => `${fmtPct(v)} errored tokens`,
        }}
        quadrants={{
          topRight: "Lean & clean",
          topLeft: "Heavy, low waste",
          bottomRight: "Lean, error waste",
          bottomLeft: "High burn & errors",
        }}
      />
    </Panel>
  );
}
