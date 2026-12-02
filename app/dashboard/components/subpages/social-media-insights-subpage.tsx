"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { comparisonMeta } from "@/lib/comparison";
import useSWR from "swr";

import type { SocialMediaPayload } from "../types";
import { MultiCategoryDropdown } from "../ui/multi-category-dropdown";
import { useCopilot } from "../copilot/copilot-context";
import type { FilterAction } from "../copilot/types";
import { SelectableCard } from "../ui/selectable-card";
import { SocialSummaryStrip }     from "./social-media/social-summary-strip";
import { StatsRow }               from "./social-media/stats-row";
import { PlatformTabs }           from "./social-media/platform-tabs";
import { KeywordRankingsCard }    from "./social-media/keyword-rankings-card";
import { MentionsChartCard }      from "./social-media/mentions-chart-card";
import { SignalSamplesCard }      from "./social-media/signal-samples-card";
import { KeywordPerformanceCard } from "./social-media/keyword-performance-card";
import { ProductSignalChartCard }  from "./social-media/product-signal-chart-card";
import { PageHeading } from "../ui/page-heading";
import { ComparisonNote } from "../ui/comparison-note";
import { PageLoadingState, PageErrorState } from "../ui/page-state";

const fetcher = (url: string) =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error("Failed to fetch");
    return r.json() as Promise<SocialMediaPayload>;
  });

export function SocialMediaInsightsSubpage() {
  // selectedIds = CategoryOption.id values = primaryCategory names (e.g. "GLP-1")
  const [selectedIds, setSelectedIds]           = useState<string[]>([]);
  const [selectedPlatform, setSelectedPlatform] = useState<string>("all");
  const { updatePageContext, registerFilterHandler } = useCopilot();

  // Build API query string
  const params = new URLSearchParams();
  if (selectedIds.length > 0) params.set("categories", selectedIds.join(","));
  if (selectedPlatform !== "all") params.set("platform", selectedPlatform);

  const { data, isValidating, error } = useSWR<SocialMediaPayload>(
    `/api/social-media?${params}`,
    fetcher,
    { revalidateOnFocus: false, keepPreviousData: true },
  );

  // Unfiltered snapshot (no categories/platform params) — powers the
  // SocialSummaryStrip, which must always reflect all-category/all-platform
  // totals regardless of the page's current filter selection.
  const { data: allData } = useSWR<SocialMediaPayload>(
    "/api/social-media",
    fetcher,
    { revalidateOnFocus: false },
  );

  // Dynamically derived from the release's product categories (real release:
  // product_info-driven registry; mock release: derived from mockSocialPosts
  // itself) — see buildSocialCategoryOptions() in lib/release-mapping.ts.
  // Empty array until the first API response arrives.
  const categoryOptions = useMemo(
    () => data?.categoryOptions ?? [],
    [data?.categoryOptions],
  );

  function handleToggle(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((c) => c !== id) : [...prev, id],
    );
    setSelectedPlatform("all");
  }

  function handleClear() {
    setSelectedIds([]);
    setSelectedPlatform("all");
  }

  // ── Register filter handler for Copilot ──────────────────────────────────
  const applyFilter = useCallback((action: FilterAction) => {
    if (action.type === "SET_CATEGORIES") {
      setSelectedIds(action.categories);
      setSelectedPlatform("all");
    } else if (action.type === "SET_PLATFORM") {
      setSelectedPlatform(action.platform);
    } else if (action.type === "CLEAR_FILTERS") {
      setSelectedIds([]);
      setSelectedPlatform("all");
    }
  }, []);

  useEffect(() => {
    registerFilterHandler(applyFilter);
  }, [registerFilterHandler, applyFilter]);

  // ── Sync page context ────────────────────────────────────────────────────
  useEffect(() => {
    const m = data?.metrics;
    updatePageContext({
      comparison: comparisonMeta(data?.baseline),
      page: "social-media-insights",
      pageTitle: "Social Media Insights",
      // Mock social posts carry no release metadata — label as mock data.
      reportingPeriod: data?.reportingPeriodId || "mock-data",
      reportingPeriodDisplayName: data?.reportingPeriodDisplayName,
      filters: {
        categories: selectedIds,
        platform: selectedPlatform !== "all" ? selectedPlatform : undefined,
      },
      availableFilters: {
        categories: categoryOptions.map((c) => c.name),
        categorySelectionMode: "multi",
        platforms: (data?.platformTabs ?? []).map((p) => p.platform),
      },
      stats: m
        ? [
            { label: "Total Data Collected", value: m.totalRawCount },
            { label: "Unique Social Media Sellers", value: m.uniqueAccounts },
            { label: "Total Selling Posts/Comments", value: m.totalPosts },
          ]
        : [],
    });
  }, [updatePageContext, data?.baseline, selectedIds, selectedPlatform, data?.metrics, data?.platformTabs, data?.reportingPeriodId, data?.reportingPeriodDisplayName, categoryOptions]);

  return (
    <section>
      {data && <ComparisonNote baseline={data.baseline} />}
      {/* ── Header ── */}
      <PageHeading title="Social Media Insights">
          Platform trends, keyword tracking, and mention activity across drug categories.
      </PageHeading>

      {/* ── Summary Strip — always unfiltered, does not react to category/platform selection ── */}
      <div className="mb-5">
        <SocialSummaryStrip metrics={allData?.metrics} productSignalCounts={allData?.productSignalCounts} />
      </div>

      {/* ── Filters row: category dropdown + platform tabs together ── */}
      <div className="mb-5 flex flex-col justify-between items-start gap-4 sm:flex-row sm:items-center">
        <div className="w-full sm:w-auto">
          <PlatformTabs
            tabs={data?.platformTabs ?? []}
            selected={selectedPlatform}
            onSelect={setSelectedPlatform}
          />
        </div>
        <div className="w-full sm:w-auto sm:min-w-xs">
          <MultiCategoryDropdown
            categories={categoryOptions}
            selectedIds={selectedIds}
            onToggle={handleToggle}
            onClear={handleClear}
          />
        </div>
      </div>

      {/* ── Error ── */}
      {error && <PageErrorState label="social media data" />}

      {/* ── Dashboard Grid — always mounted once data arrives; overlay on revalidate ── */}
      {!error && (
        <div className="relative">
          {/* Subtle revalidation overlay — no unmount flicker. Always
              mounted (rather than conditionally rendered) so opacity can
              transition on BOTH the appear and disappear edges; a
              conditionally-mounted element has no prior frame to transition
              from on mount, so it would otherwise only fade out. Only
              relevant once data has arrived — during the initial load there's
              nothing underneath to tint, so keep it hidden then. */}
          {data && (
            <div
              className={`absolute inset-0 z-10 bg-white/40 rounded-2xl pointer-events-none transition-opacity duration-150 ${
                isValidating ? "opacity-100" : "opacity-0"
              }`}
            />
          )}

          {!data ? (
            <PageLoadingState label="social media data" />
          ) : (
            <div className="animate-fade-slide-in">
              {/* Row 1: Stats (5) + Signal Samples (7) — height is set once
                  on this flex row container; both cards stretch to fill it
                  via h-full, so changing the row height here is the only
                  place that needs editing to resize both cards together.
                  (flex, not grid — flex respects the container's explicit
                  height instead of auto-sizing the row to fit content.) */}
              <div className="flex flex-col lg:flex-row gap-4 mb-4 h-auto lg:h-[350px]">
                <div className="w-full lg:basis-5/12 lg:min-w-0 h-[300px] lg:h-full">
                  <StatsRow metrics={data.metrics} baseline={data.baseline} unavailableMetrics={data.unavailableMetrics} />
                </div>
                <div className="w-full lg:basis-7/12 lg:min-w-0 h-[300px] lg:h-full">
                  <SelectableCard
                    className="h-full"
                    widget={{
                      widgetId: "social-signal-samples",
                      title: "Selling Posts/Comments Samples",
                      type: "table",
                      description: "A scrollable feed of real posts and comments flagged as illegal drug-selling activity. Use it to see actual examples behind the summary numbers.",
                    }}
                  >
                    <SignalSamplesCard categories={selectedIds} platform={selectedPlatform} />
                  </SelectableCard>
                </div>
              </div>

              {/* Row 2: Mentions (3) + Keyword Rankings (3) + Performance (3)
                  + By Product (3) — height is set once on this flex row
                  container; all four cards stretch to fill it via h-full,
                  so changing the row height here is the only place needed
                  to resize the whole row. */}
              <div className="flex flex-col lg:flex-row gap-4 h-auto lg:h-[330px]">
                <div className="w-full lg:basis-1/4 lg:min-w-0 h-[380px] lg:h-full">
                  <SelectableCard
                    expandable
                    className="h-full"
                    widget={{
                      widgetId: "social-product-signal-chart",
                      title: "Selling by Product",
                      type: "chart",
                      description: "Ranks specific products/drugs by how many flagged selling posts mention them. Taller bars mean that product appears in more illicit posts.",
                    }}
                  >
                    <ProductSignalChartCard productSignalCounts={data.productSignalCounts} />
                  </SelectableCard>
                </div>
                <div className="w-full lg:basis-1/4 lg:min-w-0 h-[380px] lg:h-full">
                  <SelectableCard
                    className="h-full"
                    widget={{
                      widgetId: "social-communication-channels",
                      title: "Communication Channels",
                      type: "chart",
                      description: "Shows how sellers tell buyers to reach them off-platform — email, phone, WhatsApp, Telegram, etc. — based on contact info in flagged posts. Higher counts mean that channel is more commonly used to move conversations off the social platform.",
                    }}
                  >
                    <MentionsChartCard mentionsByApp={data.mentionsByApp} />
                  </SelectableCard>
                </div>
                <div className="w-full lg:basis-1/4 lg:min-w-0 h-[380px] lg:h-full">
                  <SelectableCard
                    className="h-full"
                    widget={{
                      widgetId: "social-keyword-rankings",
                      title: "Keyword Rankings",
                      type: "ranked-list",
                      description: "Ranks monitored keywords by how many flagged selling posts they appear in, along with growth versus the prior reporting period. Rising keywords can signal emerging illicit seller activity.",
                    }}
                  >
                    <KeywordRankingsCard rankings={data.keywordRankings} platform={selectedPlatform} categories={selectedIds} onlyAccountBasedData={data.onlyAccountBasedData ?? false} />
                  </SelectableCard>
                </div>
                <div className="w-full lg:basis-1/4 lg:min-w-0 h-[380px] lg:h-full">
                  <SelectableCard
                    expandable
                    className="h-full"
                    widget={{
                      widgetId: "social-keyword-performance",
                      title: "Keyword Performance",
                      type: "chart",
                      description: "Shows how effective each keyword is at surfacing illicit selling content, not just how much volume it generates. A keyword with a high hit rate is a valuable enforcement target even with fewer overall posts, and shifts in hit rate over time can reveal how sellers are changing their language or tactics.",
                    }}
                  >
                    <KeywordPerformanceCard bubbles={data.keywordBubbles} platform={selectedPlatform} categories={selectedIds} onlyAccountBasedData={data.onlyAccountBasedData ?? false} />
                  </SelectableCard>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

