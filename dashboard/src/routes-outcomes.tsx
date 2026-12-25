import type { ViewSpec } from "./routes-types";
import { Friction } from "./views/friction";
import Instruction from "./views/instruction";
import { Safety } from "./views/safety";
import Tools from "./views/tools";
import Verification from "./views/verification";

export const OUTCOME_VIEWS: ViewSpec[] = [
  {
    id: "verification",
    title: "Verification",
    question:
      "How often do source-editing tasks verify before finishing, check diffs, trigger guardrails, or abandon red checks?",
    component: Verification,
  },
  {
    id: "instruction",
    title: "Instruction",
    question:
      "Which skills, hooks, and instruction files are loaded, and how often do agents ignore instructions or miss context?",
    component: Instruction,
  },
  {
    id: "tools",
    title: "Tools",
    question:
      "Which tools, error categories, repeated calls, and workspace environments drive failures and recovery overhead?",
    component: Tools,
  },
  {
    id: "friction",
    title: "Friction",
    question:
      "How often do users correct, interrupt, steer, or express frustration with tasks, and what handoff intents follow?",
    component: Friction,
  },
  {
    id: "safety",
    title: "Safety",
    question:
      "Where are secrets, PII, sensitive file touches, or tool refusals occurring in agent sessions, and which workflows drive them?",
    component: Safety,
  },
];
