"use client";
import { comparisonLabel, type ComparisonMeta } from "@/lib/comparison";
import { useWidgetData } from "../copilot/copilot-context";
export function ComparisonNote({ baseline }: { baseline?: ComparisonMeta }) {
  const label = comparisonLabel(baseline);
  useWidgetData("comparison-source", [{ label: "Comparison source", value: label }, { label: "Baseline release", value: baseline?.releaseId ?? "none" }], "All changes compare current data with the explicitly configured baseline under the same filters. Missing data or a zero denominator gives no percentage. Do not infer a prior period or use previous publication history.");
  // Comparison provenance remains available to Copilot and individual metrics.
  return null;
}
