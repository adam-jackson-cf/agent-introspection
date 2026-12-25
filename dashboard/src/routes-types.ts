import type { ComponentType, ReactNode } from "react";
import type { Row, ViewId } from "./contracts";

export type DetailSpec = {
  id: string;
  title: string;
  question: string;
  component: ComponentType<{ data: Record<string, Row[]> }>;
};

export type ViewSpec = {
  id: ViewId;
  title: string;
  navTitle?: string;
  question: string;
  component: ComponentType<{
    data: Record<string, Row[]>;
    filterSlot?: ReactNode;
  }>;
  details?: DetailSpec[];
};

export const VIEW_TITLES: Readonly<Record<ViewId, string>> = {
  overview: "Overview",
  verification: "Verification",
  instruction: "Instruction",
  tools: "Tools",
  models: "Models",
  context: "Context",
  friction: "Friction",
  cost: "Cost",
  safety: "Safety",
  pipeline: "Pipeline",
};
