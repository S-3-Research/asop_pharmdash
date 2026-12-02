import { loadBaseline } from "@/lib/baseline";
import { percentChange } from "@/lib/comparison";
import { loadSocialSnapshot } from "@/lib/social-snapshot";
import { NextRequest, NextResponse } from "next/server";

import { authError, requireAuthenticatedActor } from "@/app/api/admin/_auth";
import { mockSocialPosts } from "@/app/dashboard/components/mock-data";
import type {
  SocialKeywordBubble,
  SocialKeywordRanking,
  SocialMediaPayload,
  SocialProductSignalCount,
} from "@/app/dashboard/components/types";
import { getActiveChannel } from "@/lib/channel";
import { getActiveReleaseContext } from "@/lib/releases";
import { getCategoryColor } from "@/lib/category-color";

const KEYWORD_COLORS = [
  "#ef4444", "#3b82f6", "#8b5cf6", "#f59e0b", "#10b981",
  "#ec4899", "#f97316", "#06b6d4", "#84cc16", "#6366f1",
];

export async function GET(request: NextRequest) {
  const auth = await requireAuthenticatedActor();
  if (!auth.ok) {
    return authError(auth);
  }

  const { searchParams } = request.nextUrl;
  const categoriesParam = searchParams.get("categories");
  const platformParam   = searchParams.get("platform");

  const selectedCategories = categoriesParam
    ? categoriesParam.split(",").filter(Boolean)
    : [];

  // ── Source data: real published release, or built-in mock ────────────────
  const channel = getActiveChannel();
  const ctx = await getActiveReleaseContext(channel);

  let platformTabs: SocialMediaPayload["platformTabs"];
  let metrics: SocialMediaPayload["metrics"];
  let mentionsByApp: SocialMediaPayload["mentionsByApp"];
  let keywordRankings: SocialKeywordRanking[];
  let keywordBubbles: SocialKeywordBubble[];
  let categoryOptions: SocialMediaPayload["categoryOptions"];
  let productSignalCounts: SocialProductSignalCount[];
  let onlyAccountBasedData = false;
  let unavailableMetrics: (keyof SocialMediaPayload["metrics"])[] = [];
  let unavailableKeywords: string[] = [];

  if (ctx.isMock) {
    // ── Mock data path (unchanged) ──────────────────────────────────────────
    const catFiltered =
      selectedCategories.length > 0
        ? mockSocialPosts.filter((p) =>
            p.categories.some((c) => selectedCategories.includes(c.primaryCategory)),
          )
        : mockSocialPosts;

    const platformCountMap = new Map<string, number>();
    for (const post of catFiltered) {
      platformCountMap.set(post.platform, (platformCountMap.get(post.platform) ?? 0) + 1);
    }
    platformTabs = [...platformCountMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([platform, count]) => ({ platform, count }));

    const filtered =
      platformParam && platformParam !== "all"
        ? catFiltered.filter((p) => p.platform === platformParam)
        : catFiltered;

    const uniqueAccounts = new Set(filtered.map((p) => p.username)).size;
    const allKeywords    = filtered.flatMap((p) => p.keywords ?? []);
    const uniqueKeywords = new Set(allKeywords).size;
    const activeCount    = filtered.filter((p) => p.status === "active").length;
    const numInteractions = filtered.reduce((sum, p) => sum + (p.numComments ?? 0) + (p.numLikes ?? 0), 0);
    // Mock posts predate the 2026-09-08 approval_status field, so there's
    // no unapproved-listing signal to sum — leave at 0.
    metrics = { totalPosts: filtered.length, uniqueAccounts, activeKeywords: uniqueKeywords, activeCount, totalRawCount: 0, numInteractions, unapprovedCount: 0 };

    const kwCountMap = new Map<string, number>();
    for (const kw of allKeywords) {
      kwCountMap.set(kw, (kwCountMap.get(kw) ?? 0) + 1);
    }
    keywordRankings = [...kwCountMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([keyword, signalCount], i) => ({
        keyword,
        signalCount,
        growthRate: null,
        color: KEYWORD_COLORS[i % KEYWORD_COLORS.length],
      }));
    keywordBubbles = [...kwCountMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 15)
      .map(([keyword, signalCount], i) => ({
        keyword,
        signalCount,
        color: KEYWORD_COLORS[i % KEYWORD_COLORS.length],
      }));

    const mentionMap = new Map<string, number>();
    for (const post of filtered) {
      for (const app of post.mentions) {
        mentionMap.set(app, (mentionMap.get(app) ?? 0) + 1);
      }
    }
    mentionsByApp = [...mentionMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([app, count]) => ({ app, count }));

    // Mock posts already carry {primaryCategory, secondaryCategory} pairs
    // (same shape as the real-release path) — group selling posts/comments
    // by product name (secondaryCategory), respecting the category filter.
    const productCountMap = new Map<string, number>();
    for (const post of filtered) {
      for (const pair of post.categories) {
        if (selectedCategories.length > 0 && !selectedCategories.includes(pair.primaryCategory)) continue;
        if (pair.secondaryCategory === "Unknown") continue;
        productCountMap.set(pair.secondaryCategory, (productCountMap.get(pair.secondaryCategory) ?? 0) + 1);
      }
    }
    productSignalCounts = [...productCountMap.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));
    // No keyword_stats[] on the built-in mock release, so there's no raw
    // search-hit volume to sum — leave at 0 (declared above).

    // Mock release has no product_info-derived category registry — derive
    // options straight from mockSocialPosts' own {primaryCategory} values
    // (same principle as buildDomainCategoryRegistry in lib/release-mapping.ts)
    // instead of a hardcoded list, so this never drifts out of sync with
    // whatever category names the mock data actually uses.
    const mockCategoryCounts = new Map<string, number>();
    for (const post of mockSocialPosts) {
      for (const pair of post.categories) {
        mockCategoryCounts.set(pair.primaryCategory, (mockCategoryCounts.get(pair.primaryCategory) ?? 0) + 1);
      }
    }
    let mockTopName: string | null = null;
    for (const [name, count] of mockCategoryCounts) {
      if (mockTopName === null || count > (mockCategoryCounts.get(mockTopName) ?? 0)) mockTopName = name;
    }
    categoryOptions = Array.from(mockCategoryCounts.keys())
      .sort()
      .map((name) => ({ id: name, name, color: getCategoryColor(name), isTop: name === mockTopName }));
  } else {
    ({ unavailableMetrics, unavailableKeywords, platformTabs, metrics, keywordRankings, keywordBubbles, mentionsByApp, productSignalCounts, categoryOptions, onlyAccountBasedData } = await loadSocialSnapshot(ctx.releaseId, selectedCategories, platformParam));
  }

  const baselineSnapshot = await loadBaseline(ctx, (id) => loadSocialSnapshot(id, selectedCategories, platformParam, true));
  const baselineMetrics: Partial<SocialMediaPayload["metrics"]> | null = baselineSnapshot.data ? { ...baselineSnapshot.data.metrics } : null;
  for (const key of baselineSnapshot.data?.unavailableMetrics ?? []) { if (baselineMetrics) delete baselineMetrics[key]; }
  const baseline = { ...baselineSnapshot, data: baselineMetrics };
  const baselineKeywords = new Map(baselineSnapshot.data?.keywordRankings.map((row) => [row.keyword, row.signalCount]));
  keywordRankings = keywordRankings.map((row) => ({ ...row, growthRate: unavailableKeywords.includes(row.keyword) || baselineSnapshot.data?.unavailableKeywords.includes(row.keyword) ? null : percentChange(row.signalCount, baselineKeywords.get(row.keyword)) }));

  const payload: SocialMediaPayload = {
    baseline,
    unavailableMetrics,
    reportingPeriodId: ctx.reportingPeriodId,
    reportingPeriodDisplayName: ctx.reportingPeriodDisplayName,
    platformTabs,
    metrics,
    keywordRankings,
    mentionsByApp,
    keywordBubbles,
    productSignalCounts,
    categoryOptions,
    onlyAccountBasedData,
  };

  return NextResponse.json(payload);
}
