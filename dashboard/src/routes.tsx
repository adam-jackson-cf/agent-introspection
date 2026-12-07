import { type ComponentType } from "react";
import {
  LONG_RANGE_VIEWS,
  type Features,
  type Row,
  type ViewId,
  type ViewPath,
} from "./contracts";
import { HEALTH_VIEWS } from "./routes-health";
import { OUTCOME_VIEWS } from "./routes-outcomes";

export type DetailSpec = {
  id: string;
  title: string;
  question: string;
  component: ComponentType<{ data: Record<string, Row[]> }>;
};

export type ViewSpec = {
  id: ViewId;
  title: string;
  question: string;
  questionWithout?: { feature: keyof Features; question: string };
  component: ComponentType<{ data: Record<string, Row[]> }>;
  details?: DetailSpec[];
};

export type StageId = "overview" | "themes" | "actions" | "reference";

export type StageSpec = {
  id: StageId;
  title: string;
  defaultPath: ViewPath;
  views: readonly ViewId[];
  includesGlossary?: boolean;
};

export const NAV_STAGES: readonly StageSpec[] = [
  {
    id: "overview",
    title: "Overview",
    defaultPath: "overview",
    views: ["overview"],
  },
  {
    id: "themes",
    title: "Themes",
    defaultPath: "verification",
    views: [
      "verification",
      "tools",
      "guardrails",
      "friction",
      "intent",
      "cache",
      "cost",
      "provider",
      "effort",
      "recurrence",
    ],
  },
  {
    id: "actions",
    title: "Actions",
    defaultPath: "interventions",
    views: ["interventions"],
  },
  {
    id: "reference",
    title: "Reference",
    defaultPath: "pipeline",
    views: ["pipeline"],
    includesGlossary: true,
  },
];

export const NAV_GROUPS: { title: string; views: readonly ViewId[] }[] =
  NAV_STAGES.map((stage) => ({ title: stage.title, views: stage.views }));

const BY_ID = new Map(
  [...HEALTH_VIEWS, ...OUTCOME_VIEWS].map((view) => [view.id, view]),
);
export const VIEWS: ViewSpec[] = NAV_STAGES.flatMap((stage) =>
  stage.views.map((id) => BY_ID.get(id)!),
);
export const stageOfView = (id: ViewId): StageSpec =>
  NAV_STAGES.find((stage) => stage.views.includes(id))!;
export const groupOf = (id: ViewId): string => stageOfView(id).title;

export type Location =
  | { kind: "view"; view: ViewSpec; detail?: DetailSpec }
  | { kind: "glossary" }
  | { kind: "session"; harness: string; session: string }
  | { kind: "unknown" };

export const stageOfLocation = (location: Location): StageSpec => {
  if (location.kind === "view") return stageOfView(location.view.id);
  if (location.kind === "glossary" || location.kind === "session")
    return NAV_STAGES[3]!;
  return NAV_STAGES[0]!;
};

const readViewLocation = (path: string): Location => {
  const [id, detailId] = path.split("/");
  const view = VIEWS.find((entry) => entry.id === id);
  if (!view) return { kind: "unknown" };
  if (detailId === undefined) return { kind: "view", view };
  const detail = view.details?.find((entry) => entry.id === detailId);
  return detail ? { kind: "view", view, detail } : { kind: "unknown" };
};

export const readLocation = (
  pathname: string = window.location.pathname,
  search: string = window.location.search,
): Location => {
  const path = pathname.replace(/^\//, "") || "overview";
  if (path === "session") {
    const query = new URLSearchParams(search);
    return {
      kind: "session",
      harness: query.get("harness") ?? "",
      session: query.get("session") ?? "",
    };
  }
  if (path === "glossary") return { kind: "glossary" };
  return readViewLocation(path);
};

export const locationSupportsLongRange = (location: Location): boolean =>
  location.kind === "view" && LONG_RANGE_VIEWS.has(location.view.id);

export const locationPath = (location: {
  view: ViewSpec;
  detail?: DetailSpec;
}): ViewPath =>
  (location.detail
    ? `${location.view.id}/${location.detail.id}`
    : location.view.id) as ViewPath;
