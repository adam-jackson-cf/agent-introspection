import type { ThemeViewId } from "../../src/contracts";
import type { ViewQueries } from "./sql-base";
import { CONTEXT_QUERIES } from "./theme-context";
import { COST_QUERIES } from "./theme-cost";
import { FRICTION_QUERIES } from "./theme-friction";
import { INSTRUCTION_QUERIES } from "./theme-instruction";
import { MODELS_QUERIES } from "./theme-models";
import { TOOLS_QUERIES } from "./theme-tools";
import { VERIFICATION_QUERIES } from "./theme-verification";

export const STATIC_THEME_QUERIES: Record<
  Exclude<ThemeViewId, "safety">,
  ViewQueries
> = {
  verification: VERIFICATION_QUERIES,
  instruction: INSTRUCTION_QUERIES,
  tools: TOOLS_QUERIES,
  models: MODELS_QUERIES,
  context: CONTEXT_QUERIES,
  friction: FRICTION_QUERIES,
  cost: COST_QUERIES,
};
