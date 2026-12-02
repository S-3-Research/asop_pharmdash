import "server-only";
import type {
  SocialKeywordBubble,
  SocialKeywordRanking,
  SocialMediaPayload,
  SocialProductSignalCount,
} from "@/app/dashboard/components/types";
import { fetchSocialIndex, fetchSocialAggregateTable, fetchReleaseData } from "@/lib/releases";
import { buildSocialAggregates, buildKeywordRankingsFromStats, buildKeywordBubblesFromStats, hasOnlyAccountBasedKeywordData, filterKeywordStats } from "@/lib/release-mapping";
import { getCategoryColor } from "@/lib/category-color";

const CATEGORY_ALL_KEY = "__all__";
const PLATFORM_ALL_KEY = "all";
const KEYWORD_COLORS = [
  "#ef4444", "#3b82f6", "#8b5cf6", "#f59e0b", "#10b981",
  "#ec4899", "#f97316", "#06b6d4", "#84cc16", "#6366f1",
];

export async function loadSocialSnapshot(releaseId: string, selectedCategories: string[], platformParam: string | null, fullRankings = false) {
  // ── Real release path ─────────────────────────────────────────────────
  // Fast path (0 or 1 selected category): every combination was
  // precomputed at release-upload time. Comparison field-availability checks
  // below also inspect the cached index to distinguish missing values from zero.
  //
  // Slow-ish fallback (2+ selected categories): categories are a
  // multi-select OR filter, and precomputing every subset (2^N) isn't
  // practical, so this rare case filters the cached text-free index
  // on demand instead (still no `text`/`link` fields touched).

  const table = await fetchSocialAggregateTable(releaseId);
  const platformKey = platformParam && platformParam !== PLATFORM_ALL_KEY ? platformParam : PLATFORM_ALL_KEY;

  let aggregates: { platformTabs: SocialMediaPayload["platformTabs"]; metrics: { totalPosts: number; uniqueAccounts: number; activeCount: number; numInteractions: number; unapprovedCount: number }; mentionsByApp: SocialMediaPayload["mentionsByApp"]; productSignalCounts: SocialProductSignalCount[] };

  if (selectedCategories.length <= 1) {
    const categoryKey = selectedCategories.length === 0 ? CATEGORY_ALL_KEY : selectedCategories[0];
    const precomputed = table.byCategory[categoryKey]?.[platformKey];
    aggregates = precomputed ?? buildSocialAggregates(await fetchSocialIndex(releaseId), selectedCategories, platformParam);
  } else {
    const index = await fetchSocialIndex(releaseId);
    aggregates = buildSocialAggregates(index, selectedCategories, platformParam);
  }

  if (aggregates.metrics.numInteractions == null || aggregates.metrics.unapprovedCount == null || !aggregates.productSignalCounts) {
    aggregates = buildSocialAggregates(await fetchSocialIndex(releaseId), selectedCategories, platformParam);
  }
  const platformTabs = aggregates.platformTabs;
  const mentionsByApp = aggregates.mentionsByApp;
  // Same backward-compat concern as totalRawCount above — older
  // precomputed aggregate tables predate this field.
  const productSignalCounts = aggregates.productSignalCounts ?? [];

  // Keyword rankings/bubbles: as of the 2026-08-12 schema, KeywordStat
  // carries `product_category` directly, so these now respect the same
  // category filter as everything else — single-category (or none)
  // selections hit the precomputed table below; 2+ selected categories
  // (rare multi-select case) fall back to filtering keyword_stats on
  // demand, mirroring the platformTabs/metrics fallback above.
  let keywordAgg: { uniqueKeywordCount: number; keywordRankings: SocialKeywordRanking[]; keywordBubbles: SocialKeywordBubble[]; totalRawCount: number; onlyAccountBasedData: boolean };
  const categoryKey = selectedCategories.length === 0 ? CATEGORY_ALL_KEY : selectedCategories[0];
  const cachedKeywords = selectedCategories.length <= 1 && !fullRankings ? table.byCategoryKeywords[categoryKey]?.[platformKey] : undefined;
  if (cachedKeywords && cachedKeywords.totalRawCount != null) {
    keywordAgg = cachedKeywords;
  } else {
    const release = await fetchReleaseData(releaseId);
    const relevantStats = filterKeywordStats(release.keyword_stats, selectedCategories, platformParam);
    keywordAgg = {
      uniqueKeywordCount: new Set(relevantStats.map((s) => s.keyword)).size,
      keywordRankings: buildKeywordRankingsFromStats(release.keyword_stats, selectedCategories, platformParam, fullRankings ? Infinity : 25, KEYWORD_COLORS),
      keywordBubbles: buildKeywordBubblesFromStats(release.keyword_stats, selectedCategories, platformParam, 15, KEYWORD_COLORS),
      totalRawCount: relevantStats.reduce((sum, s) => sum + (s.raw_num ?? 0), 0),
      onlyAccountBasedData: hasOnlyAccountBasedKeywordData(release.keyword_stats, selectedCategories, platformParam),
    };
  }

  const metrics = {
    totalPosts: aggregates.metrics.totalPosts,
    uniqueAccounts: aggregates.metrics.uniqueAccounts,
    activeKeywords: keywordAgg.uniqueKeywordCount,
    activeCount: aggregates.metrics.activeCount,
    // `totalRawCount` was added after some releases' aggregate tables were
    // precomputed and persisted to Storage (see buildSocialAggregateTable
    // in lib/release-mapping.ts) — older cached tables won't have this
    // field, so fall back to 0 instead of crashing StatsRow's
    // `.toLocaleString()` call.
    totalRawCount: keywordAgg.totalRawCount ?? 0,
    // Same backward-compat concern: older cached aggregate tables predate
    // `numInteractions` (added with the 2026-08-25 schema's num_comments/
    // num_likes fields).
    numInteractions: aggregates.metrics.numInteractions ?? 0,
    // Same backward-compat concern: older cached aggregate tables predate
    // `unapprovedCount` (added with the 2026-09-08 schema's approval_status
    // field).
    unapprovedCount: aggregates.metrics.unapprovedCount ?? 0,
  };
  const keywordRankings = keywordAgg.keywordRankings;
  const keywordBubbles = keywordAgg.keywordBubbles;
  // `categoryOptions` themselves (id/name/isTop) are safe to trust as
  // precomputed/persisted (see buildSocialAggregateTable in
  // lib/release-mapping.ts), but `color` is NOT — it was baked in at
  // upload time from whatever getCategoryColor()/FIXED_CATEGORY_COLORS
  // looked like on that day. Every release uploaded before a category
  // rename or palette tweak has a `social-aggregates.json` in Storage
  // that permanently freezes the OLD colors, unlike Domain Insights'
  // categoryOptions (buildDomainCategoryRegistry), which is computed
  // live per-request from data.domains and therefore always reflects
  // the current code. Re-deriving color here (not persisted fields)
  // keeps the two pages' dropdowns in sync without needing to re-upload
  // every historical release whenever the palette changes.
  const categoryOptions = table.categoryOptions.map((c) => ({ ...c, color: getCategoryColor(c.name) }));
  const onlyAccountBasedData = keywordAgg.onlyAccountBasedData ?? false;
  // Preserve missing-vs-zero for comparison, even where legacy current-value
  // cards continue displaying their historical zero fallback.
  const release = await fetchReleaseData(releaseId);
  const relevantStats = filterKeywordStats(release.keyword_stats, selectedCategories, platformParam);
  const unavailableMetrics: (keyof SocialMediaPayload["metrics"])[] = [];
  if (!relevantStats.length || relevantStats.some((row) => row.raw_num == null)) unavailableMetrics.push("totalRawCount");
  const index = await fetchSocialIndex(releaseId);
  const selectedPosts = index.filter((post) =>
    (!platformParam || platformParam === "all" || post.platform === platformParam) &&
    (!selectedCategories.length || post.categories.some((category) => selectedCategories.includes(category.primaryCategory))),
  );
  if (selectedPosts.some((post) => {
    const row = release.social_media[post.originalIndex];
    return row.num_comments == null || row.num_likes == null;
  })) unavailableMetrics.push("numInteractions");
  const unavailableKeywords = [...new Set(relevantStats.filter((row) => row.signal_num == null).map((row) => row.keyword))];
  return { unavailableMetrics, unavailableKeywords, platformTabs, metrics, keywordRankings, keywordBubbles, mentionsByApp, productSignalCounts, categoryOptions, onlyAccountBasedData };
}
