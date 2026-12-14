import type { WindowMode } from "./contracts";

export type WindowBaselineLabels = {
  isActive: boolean;
  recentShort: string;
  priorShort: string;
  priorAvg: string;
  priorRate: string;
  priorPhrase: string;
  priorBaseline: string;
  compareShort: string;
  compareCompact: string;
  compareLong: string;
  noPrior: string;
};

/** Window-mode-aware baseline labels so active-days mode never displays calendar '42d' copy. */
export function windowBaselineLabels(
  windowMode?: WindowMode | string,
): WindowBaselineLabels {
  const isActive = windowMode === "active" || windowMode === "active_days";
  if (isActive) {
    return {
      isActive: true,
      recentShort: "Recent 14 active days",
      priorShort: "Prior 42 active days",
      priorAvg: "Prior 42 active-day avg",
      priorRate: "Prior 42 active-day rate",
      priorPhrase: "prior 42-active-day average",
      priorBaseline: "prior 42-active-day baseline",
      compareShort: "14 vs 42 active days",
      compareCompact: "14 vs 42 active",
      compareLong: "Recent 14 vs. prior 42 active days",
      noPrior: "No 42-active-day prior",
    };
  }
  return {
    isActive: false,
    recentShort: "Trailing 14d",
    priorShort: "Prior 42d",
    priorAvg: "Prior 42d avg",
    priorRate: "Prior 42d rate",
    priorPhrase: "prior 42-day average",
    priorBaseline: "prior 42-day baseline",
    compareShort: "14d vs 42d",
    compareCompact: "14d vs 42d",
    compareLong: "Trailing 14d vs. prior 42d",
    noPrior: "No 42d prior",
  };
}
