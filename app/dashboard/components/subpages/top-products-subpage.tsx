"use client";

import { useCallback, useEffect, useState, useMemo } from "react";
import useSWR from "swr";

import { comparisonMeta, filterListings } from "@/lib/comparison";
import { getCategoryColor } from "@/lib/category-color";
import type { ApiListing, CategoryOption, PieChartNodeData } from "../types";
import { CategoryDropdown } from "../ui/category-dropdown";
import { useCopilot } from "../copilot/copilot-context";
import type { FilterAction } from "../copilot/types";
import { SelectableCard } from "../ui/selectable-card";
import { MetricsRow } from "./top-products/metrics-row";
import { TopProductsRanked } from "./top-products/ranked";
import { ListingTrendChart } from "./top-products/trend-chart";
import { ProductDistribution } from "./top-products/distribution";
import { MethodologyCard } from "./top-products/methodology-card";
import { OverallSummaryStrip } from "./top-products/overall-summary-strip";
import { formatRptPeriodLabel, parseRptPeriodKey } from "./top-products/config";
import { PageHeading } from "../ui/page-heading";
import { ComparisonNote } from "../ui/comparison-note";
import { PageLoadingState, PageErrorState } from "../ui/page-state";

// ── API response shape ────────────────────────────────────────────────────────
interface TopProductsPayload {
  baseline?: import("@/lib/comparison").BaselineData<ApiListing[]>;
  title: string;
  summary: string;
  categories: CategoryOption[];
  drillablePieData: PieChartNodeData[];
  /** From the published release's name (channel pointer); empty for mock data */
  reportingPeriodId?: string;
  /** Admin-configured, end-user-facing label for reportingPeriodId (see
   *  lib/releases.ts `setReleaseDisplayName`) — this is what should be
   *  shown to end users; reportingPeriodId is the internal code and is
   *  only used for data grouping / copilot context. */
  reportingPeriodDisplayName?: string;
  /** Display-name map covering every known reporting period (internal code
   *  -> display name), for charts that show multiple periods at once. */
  reportingPeriodLabels?: Record<string, string>;
  domainSummary: { total: number; aliveCount: number; socialCount: number };
  listings: ApiListing[];
}

const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error("Failed to fetch listings");
    return r.json() as Promise<TopProductsPayload>;
  });

// ── Component ─────────────────────────────────────────────────────────────────
export function TopProductsSubpage() {
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>("all");
  const { updatePageContext, registerFilterHandler } = useCopilot();

  const { data, error, isLoading } = useSWR<TopProductsPayload>(
    "/api/listings/top-products",
    fetcher,
    { revalidateOnFocus: false },
  );

  // Resolve category option id (e.g. "glp-1") → primaryCategory name (e.g. "GLP-1")
  const selectedPrimaryName = useMemo(() => {
    if (selectedCategoryId === "all" || !data) return null;
    return data.categories.find((c) => c.id === selectedCategoryId)?.name ?? null;
  }, [selectedCategoryId, data]);

  // Filter listings by selected category
  const filteredListings = useMemo((): ApiListing[] => {
    const rows = data?.listings ?? [];
    return filterListings(rows, selectedPrimaryName);
  }, [data?.listings, selectedPrimaryName]);

  const filteredBaseline = useMemo(() => {
    const rows = data?.baseline?.data;
    if (!rows) return null;
    return filterListings(rows, selectedPrimaryName);
  }, [data?.baseline, selectedPrimaryName]);
  // Comparison chart uses separate slots even when two versions share a period.
  const comparisonListings = useMemo(() => [
    ...(filteredBaseline ?? []).map((row) => ({ ...row, reportingPeriodId: "baseline" })),
    ...filteredListings.map((row) => ({ ...row, reportingPeriodId: "current" })),
  ], [filteredBaseline, filteredListings]);

  // Derived from full dataset so x-axis stays stable across filter changes
  const allRptPeriodKeys = useMemo((): string[] => {
    const keys = [...new Set((data?.listings ?? []).map((l) => l.reportingPeriodId))];
    return keys.sort((a, b) => parseRptPeriodKey(a).getTime() - parseRptPeriodKey(b).getTime());
  }, [data?.listings]);

  // The most recent rpt. period actually present in the data — prefers the
  // admin-configured display name (see lib/releases.ts
  // `setReleaseDisplayName`); falls back to formatting the internal
  // reportPeriod code when no display name has been configured, so card
  // labels always show something sensible regardless of release age.
  const currentPeriodLabel = useMemo(() => {
    if (data?.reportingPeriodDisplayName) return data.reportingPeriodDisplayName;
    const latest = allRptPeriodKeys[allRptPeriodKeys.length - 1];
    return latest ? formatRptPeriodLabel(latest) : "";
  }, [allRptPeriodKeys, data?.reportingPeriodDisplayName]);

  // Real, dynamically-derived category list (excludes the "all" pseudo-option
  // used only by the dropdown filter).
  const realCategories = useMemo(
    () => (data?.categories ?? []).filter((c) => c.id !== "all"),
    [data?.categories],
  );

  // ── Register filter handler for Copilot ──────────────────────────────────
  const applyFilter = useCallback(
    (action: FilterAction) => {
      if (action.type === "SET_CATEGORIES" && data) {
        const matched = data.categories.find((c) =>
          action.categories.includes(c.name),
        );
        setSelectedCategoryId(matched?.id ?? "all");
      } else if (action.type === "CLEAR_FILTERS") {
        setSelectedCategoryId("all");
      }
    },
    [data],
  );

  useEffect(() => {
    registerFilterHandler(applyFilter);
  }, [registerFilterHandler, applyFilter]);

  // ── Sync page context ────────────────────────────────────────────────────
  useEffect(() => {
    updatePageContext({
      comparison: comparisonMeta(data?.baseline),
      page: "top-products",
      pageTitle: "Top Products",
      // Reporting period straight from the release name (channel pointer).
      // Mock data carries no release — label it as such, no derivation.
      reportingPeriod: data?.reportingPeriodId || "mock-data",
      reportingPeriodDisplayName: currentPeriodLabel || undefined,
      filters: {
        categories: selectedPrimaryName ? [selectedPrimaryName] : [],
      },
      availableFilters: {
        categories: realCategories.map((c) => c.name),
        // The Top Products category dropdown is single-select (one active
        // category id at a time, or "all") — unlike Domain/Social Insights.
        categorySelectionMode: "single",
      },
      stats: [
        {
          label: "Total Listings",
          value: filteredListings.length,
        },
        {
          label: "Online",
          value: filteredListings.filter((l) => l.source === "online").length,
        },
        {
          label: "Social",
          value: filteredListings.filter((l) => l.source === "social").length,
        },
      ],
    });
  }, [updatePageContext, data?.baseline, selectedPrimaryName, filteredListings, data?.reportingPeriodId, currentPeriodLabel, realCategories]);

  return (
    <section>
      {data && <ComparisonNote baseline={data.baseline} />}
      <PageHeading title="Overview">
          The data provided here from ASOP Global Foundation and S-3 Research initially covers two categories of medicines: cancer and metabolic disease.
      </PageHeading>

      {/* Persistent, all-category snapshot — deliberately independent of the
          category filter below, so it always reflects the full dataset. */}
      <div className="mb-4">
        <OverallSummaryStrip allListings={data?.listings ?? []} domainSummary={data?.domainSummary ?? { total: 0, aliveCount: 0, socialCount: 0 }} />
      </div>

      {/* Category filter is a chart-level control (scopes the ranked list /
          trend chart / distribution chart below), kept visually close to
          the grid it affects rather than up near the page title. Always
          mounted (not gated on data having loaded yet) so it stays
          persistent alongside the summary strip above, matching Domain
          Insights / Social Media Insights. */}
      <div className="mb-4 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
        <span className="text-xs font-medium uppercase tracking-wide text-slate-400">
          Chart Filter
        </span>
        <div className="w-full sm:w-auto sm:min-w-xs">
          <CategoryDropdown
            categories={data?.categories ?? []}
            selectedId={selectedCategoryId}
            onSelect={setSelectedCategoryId}
          />
        </div>
      </div>

      {isLoading && <PageLoadingState label="listings data" />}
      {(error || (!isLoading && !data)) && <PageErrorState label="listings data" />}

      {!isLoading && !error && data && (
        <div className="animate-fade-slide-in">
          <div className="grid grid-cols-12 gap-6 items-stretch">
        {/* Left column */}
        <div className="col-span-12 flex flex-col gap-6 lg:col-span-6">
          <MetricsRow
            filteredListings={filteredListings}
            baselineListings={filteredBaseline}
            baseline={data.baseline}
            selectedPrimaryName={selectedPrimaryName}
            currentPeriodLabel={currentPeriodLabel}
          />
          <div className="grid">
            <SelectableCard
              widget={{
                widgetId: "top-products-ranked",
                title: selectedPrimaryName ? `${selectedPrimaryName} — Top Products` : "Top 5 Ranked Products",
                type: "ranked-list",
                description: "Ranks products by how many illegal listings were found for them this reporting period — use it to see which specific drugs are most commonly sold illegally.",
              }}
            >
              <TopProductsRanked
                filteredListings={filteredListings}
                baselineListings={filteredBaseline}
                baseline={data.baseline}
                selectedPrimaryName={selectedPrimaryName}
                currentPeriodLabel={currentPeriodLabel}
              />
            </SelectableCard>
          </div>
          <MethodologyCard />
        </div>

        {/* Right column */}
        <div className="col-span-12 flex flex-col gap-6 lg:col-span-6">
          <div className="h-[360px]">
          <SelectableCard
            expandable
            className="h-full"
            widget={{
              widgetId: "top-products-trend",
              title: selectedPrimaryName ? `${selectedPrimaryName} — Listing Trend` : "Listing Trend",
              type: "chart",
              description: "Bar chart of illegal listing volume, one bar per reporting period, broken down by drug category. Use it to spot categories that are growing or declining over time.",
            }}
          >
            <ListingTrendChart
              filteredListings={comparisonListings}
              allRptPeriodKeys={filteredBaseline === null ? ["current"] : ["baseline", "current"]}
              selectedPrimaryName={selectedPrimaryName}
              categories={[...new Set([...realCategories.map((c) => c.name), ...(data.baseline?.data ?? []).map((row) => row.primaryCategory)])].map((name) => ({ id: name, name, color: getCategoryColor(name) }))}
              currentPeriodLabel={currentPeriodLabel}
              periodLabels={{ current: `Current · ${currentPeriodLabel}`, baseline: `Baseline · ${data.baseline?.label ?? ""}` }}
            />
          </SelectableCard>
          </div>
          <div className="h-[420px]">
          <SelectableCard
            expandable
            className="h-full"
            widget={{
              widgetId: "top-products-distribution",
              title: "Product Distribution",
              type: "distribution",
              description: "Shows how illegal listings break down by drug category and then by specific product within each category. The inner ring is each category's share; the outer ring is individual products.",
            }}
          >
            <ProductDistribution
              drillablePieData={data.drillablePieData}
              categories={data.categories}
              selectedCategoryId={selectedCategoryId}
              onCategorySelect={setSelectedCategoryId}
              periodLabel={currentPeriodLabel}
            />
          </SelectableCard>
          </div>
        </div>
      </div>
        </div>
      )}
    </section>
  );
}

