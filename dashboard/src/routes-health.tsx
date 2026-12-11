import type { ViewSpec } from "./routes";
import { Context } from "./views/Context";
import Cost from "./views/Cost";
import { Models } from "./views/Models";
import Overview from "./views/Overview";
import { Pipeline } from "./views/Pipeline";
import { PipelineCoverage } from "./views/PipelineCoverage";

export const HEALTH_VIEWS: ViewSpec[] = [
  {
    id: "overview",
    title: "Overview",
    navTitle: "Summary",
    question:
      "Which quality themes and projects are improving, stable, or worsening?",
    component: Overview,
  },
  {
    id: "models",
    title: "Models",
    question:
      "How are models, reasoning efforts, provider latency, and subagent delegations performing?",
    component: Models,
  },
  {
    id: "context",
    title: "Context",
    question:
      "How efficiently is prompt caching working, and where do cache cliffs, compactions, and duplicate rereads occur?",
    component: Context,
  },
  {
    id: "cost",
    title: "Cost",
    question:
      "Where is agent token volume going across project buckets, errored tasks, subagents, service tiers, and long-tail sessions?",
    component: Cost,
  },
  {
    id: "pipeline",
    title: "Pipeline",
    navTitle: "Overview",
    question:
      "Is the fact loader fresh, complete, and correct for every harness?",
    component: Pipeline,
    details: [
      {
        id: "coverage",
        title: "Coverage grid",
        question: "Which signal × harness cells are not healthy, and why?",
        component: PipelineCoverage,
      },
    ],
  },
];
