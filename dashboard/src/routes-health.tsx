import type { ViewSpec } from "./routes";
import Cache from "./views/Cache";
import Cost from "./views/Cost";
import Effort from "./views/Effort";
import Friction from "./views/Friction";
import Overview from "./views/Overview";
import Pipeline from "./views/Pipeline";
import PipelineCoverage from "./views/PipelineCoverage";
import Tools from "./views/Tools";

export const HEALTH_VIEWS: ViewSpec[] = [
  {
    id: "overview",
    title: "Overview",
    question:
      "Which project buckets and themes are improving, steady, or worsening?",
    component: Overview,
  },
  {
    id: "pipeline",
    title: "Pipeline",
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
  {
    id: "cache",
    title: "Cache efficiency",
    question:
      "Where are tokens consumed, and how much input is served from cache?",
    component: Cache,
  },
  {
    id: "cost",
    title: "Cost",
    question:
      "Where is agent spend going across project buckets, subagents, and long-tail sessions?",
    component: Cost,
  },
  {
    id: "effort",
    title: "Reasoning effort",
    question: "Does heavier reasoning effort earn its cost?",
    component: Effort,
  },
  {
    id: "tools",
    title: "Tool failures",
    question:
      "Which tools fail, how often, in which tasks, and do they repeat or loop?",
    component: Tools,
  },
  {
    id: "friction",
    title: "Friction",
    question:
      "How often do users interrupt, steer, or follow up quickly, and do tasks finish cleanly?",
    component: Friction,
  },
];
