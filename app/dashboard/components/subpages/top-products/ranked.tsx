"use client";

import { productRanks, metricChange, type ComparisonMeta } from "@/lib/comparison";
import { useMemo } from "react";

import type { ApiListing, RankedItem } from "../../types";
import { RankedListCard } from "../../ranked-list-card";
import { useWidgetData } from "../../copilot/copilot-context";

interface TopProductsRankedProps {
  filteredListings: ApiListing[];
  baselineListings: ApiListing[] | null;
  baseline?: ComparisonMeta;
  selectedPrimaryName: string | null;
  /** Label for the most recent rpt. period present in the dataset */
  currentPeriodLabel: string;
}

export function TopProductsRanked({
  filteredListings,
  baselineListings,
  baseline,
  selectedPrimaryName,
  currentPeriodLabel,
}: TopProductsRankedProps) {
  // Uncategorized listings (no resolved product name/category) are shown
  // under the "General-selling" label in this table — display-only rename,
  // the underlying grouping key is unchanged.
  const displayName = (name: string) => (name === "Unknown" ? "general-selling" : name);

  const rankedItems = useMemo((): RankedItem[] => {
    const counts: Record<string, number> = {};
    for (const l of filteredListings) {
      counts[l.secondaryCategory] = (counts[l.secondaryCategory] ?? 0) + 1;
    }
    const currentRanks = productRanks(filteredListings);
    const baselineRanks = baselineListings === null ? null : productRanks(baselineListings);
    return Object.entries(counts)
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .slice(0, 5)
      .map(([name, count]) => {
        const previousRank = baselineRanks?.get(name);
        const movement = previousRank == null ? null : previousRank - currentRanks.get(name)!;
        const rankLabel = baselineRanks === null ? "" : movement === null
          ? " · new to baseline ranking"
          : ` · rank ${movement > 0 ? "↑" : movement < 0 ? "↓" : "→"}${Math.abs(movement)}`;
        return {
          id: name,
          name: displayName(name),
          value: `${count} listings${rankLabel}`,
          ...metricChange(count, baselineListings?.filter((row) => row.secondaryCategory === name).length, baseline),
        };
      });
  }, [filteredListings, baselineListings, baseline]);

  // Report the FULL product ranking (not just the top-5 shown on screen)
  const allCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const l of filteredListings)
      counts[l.secondaryCategory] = (counts[l.secondaryCategory] ?? 0) + 1;
    return Object.entries(counts)
      .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
      .map(([label, value]) => {
        const change = metricChange(value, baselineListings?.filter((row) => row.secondaryCategory === label).length, baseline);
        return { label: displayName(label), value: `${value} listings; volume change ${change.direction ?? ""} ${change.change ?? "n/a"}` };
      });
  }, [filteredListings, baselineListings, baseline]);
  useWidgetData(
    "top-products-ranked",
    allCounts,
    "Ranked list of products (secondary drug categories) by number of illegal listings in the current reporting period. " +
      "The on-screen card shows only the top 5, but the data points here contain the complete ranking. " +
      "Data source: listing records in the published data release, grouped by secondaryCategory, after the page's category filter.",
  );

  return (
    <RankedListCard
      title={
        selectedPrimaryName
          ? `${selectedPrimaryName} — Top Products`
          : "Top 5 Ranked Products"
      }
      subtitle={`Listings by product · ${currentPeriodLabel} · % change vs baseline`}
      items={rankedItems}
    />
  );
}
