import type Highcharts from "highcharts";

export type SubPageKey =
  | "top-products"
  | "domain-insights"
  | "social-media-insights";

export type TrendDirection = "up" | "down" | "flat";

export type ListingSource = "online" | "social";

export interface Listing {
  id: string;
  detectedAt: Date;
  source: ListingSource;
  primaryCategory: string; // e.g., "GLP-1", "Cancer Med", "CNS Med", "Pain Med"
  secondaryCategory: string; // e.g., "Ozempic", "Olaparib"
  reportingPeriodId: string; // e.g., "2026-RPT-01" — Reporting Period (rolling 3-month window)
}

export interface ListingAggregation {
  totalListings: number;
  bySource: Record<ListingSource, number>;
  byPrimaryCategory: Record<string, number>;
  bySecondaryCategory: Record<string, number>;
  byPrimaryCategoryAndSource: Record<string, Record<ListingSource, number>>;
}

export interface PieChartNodeData {
  id: string;
  name: string;
  value: number;
  percentage: number;
  color?: string;
  isLeaf?: boolean;
  children?: PieChartNodeData[];
}

export interface SubPageNavItem {
  key: SubPageKey;
  label: string;
  description: string;
  /** Icon shown in the sidebar's collapsed (icon-only) state — a
   *  lucide-react component reference, e.g. `LayoutDashboard`. */
  icon: import("lucide-react").LucideIcon;
}

export interface CategoryOption {
  id: string;
  name: string;
  isTop?: boolean;
  color?: string;
}

export interface MetricCardData {
  id: string;
  label: string;
  value: string;
  /** null = no prior period available */
  change: string | null;
  direction: TrendDirection | null;
  /** Replaces the 'vs prior rpt. period' footer label when set */
  changeLabel?: string;
}

export interface ChartCardData {
  id: string;
  title: string;
  subtitle?: string;
  options: Highcharts.Options;
}

export interface RankedItem {
  id: string;
  name: string;
  value: string;
  /** null = no prior period available */
  change: string | null;
  direction: TrendDirection | null;
}

/** Listing shape returned by the API (detectedAt omitted — not needed by UI) */
export type ApiListing = Omit<Listing, "detectedAt">;

// ── Domain types ──────────────────────────────────────────────────────────────

export type DomainType =
  | "rogue-pharmacy"
  | "social-media"
  | "counterfeit"
  | "unregistered";

export type DomainPlatform =
  | "Google"
  | "Bing"
  | "DuckDuckGo"
  | "Social"
  | "Manual Insert";

export interface SeoClickHistoryPoint {
  /** Month label as reported upstream, e.g. "Aug '24" */
  date: string;
  organicClicks: number;
  paidClicks: number;
}

export interface DomainWhois {
  registrar: string;         // e.g. "GoDaddy", "Namecheap"
  createdDate: string;       // yyyy-mm-dd
  expiryDate: string;        // yyyy-mm-dd
  registrant?: string;       // nullable
}

export interface DomainSem {
  keywords?: string[];
  adSpend?: number;
  impressions?: number;
}

export interface DomainGeoLocation {
  city: string;
  state?: string;
  country: string;
  lat: number;
  lng: number;
  /** Whether city/state/country/zip above came from WHOIS registrant data
   *  or were scraped from the domain's website — null when the release
   *  doesn't report it (older releases predate this field). */
  addressSource?: "whois" | "web" | null;
}

export interface DomainPaymentInfo {
  /** Raw payment type as reported upstream, e.g. "Credit Card", "Crypto Token",
   *  "Digital Wallets" — kept as-is (not collapsed into a fixed 3-value set)
   *  so the payment treemap can render the real two-level type -> option
   *  hierarchy straight from the schema. */
  type: string;
  /** Specific payment option/brand, e.g. "Visa", "Bitcoin" — null when the
   *  release data didn't report one (never falls back to a raw account
   *  string, to avoid leaking PII like wallet addresses into charts). */
  provider: string | null;
}

export interface DomainSocialProfile {
  /** Social media platform, e.g. "facebook", "instagram", "reddit" */
  platform: string;
  url: string;
}

export interface DomainCategoryPair {
  primary: string;
  secondary: string;
}

export interface Domain {
  domain: string;
  /** True when the release flagged this domain as a curated "example" —
   *  used to build the Domain Samples list on the Domain Insights page,
   *  instead of sampling from every domain in the release. */
  isExample: boolean;
  /** NABP verification status (e.g. "not recommend"), null when the release
   *  doesn't report it for this domain. */
  nabpStatus: string | null;
  platforms: DomainPlatform[];
  resource: string;
  createDate: string;          // yyyy-mm-dd
  isLive: boolean;
  createTimestamp: number;     // 10-digit unix timestamp
  whois: DomainWhois;
  sem: DomainSem;
  /** Monthly click history (organic/paid) reported upstream via seo_info.history_click_us */
  seoClickHistory: SeoClickHistoryPoint[];
  /** Full set of primary/secondary category pairs across all of this domain's
   *  products/listings — strictly product-level (derived from product_info),
   *  used for product/Listing-detail displays (Domain Status, Domain Samples'
   *  expanded product chips) rather than for "what category is this domain"
   *  filter matching. */
  categories: DomainCategoryPair[];
  /** Total count of this domain's own product_info items — the denominator
   *  for "% unapproved products" alongside unapprovedListingCount. */
  totalListingCount: number;
  /** Count of this domain's own product_info items reported with
   *  approval_status === "unapproved" (2026-09-08 schema). Domains from
   *  releases predating this field, or with no unapproved products, report
   *  0 — this is a count, not a flag, so it can be summed directly across
   *  domains for a page-level "unapproved listings" total. */
  unapprovedListingCount: number;
  /** Deduplicated, normalized list of this domain's own product_label tags —
   *  the single source of truth for "what category is this domain" (filter
   *  matching/options, map point coloring, Domain Samples pill labels,
   *  dual-selling stats), independent from `categories`'s product-level
   *  detail. Empty when the release reported no product_label for this
   *  domain. */
  primaryCategories: string[];
  domainType: DomainType;
  paymentInfo: DomainPaymentInfo[];
  /** Social media presence for this domain, per whatever the release
   *  reports in social_media_profile_info — distinct from `platforms`,
   *  which is the search-engine platform the domain was discovered on. */
  socialProfiles: DomainSocialProfile[];
  geoLocation: DomainGeoLocation;
  associatedBusinessName: string | null;
  keyword: (string | null)[];
  products: Record<string, unknown>;
  reportingPeriodId: string;               // e.g. "2026-RPT-01"
}

/** Domain enriched with a per-filter category-intersection count, used to
 *  drive consistent "has any selected category" counting/weighting across
 *  all Domain Insights cards (see domain-insights-subpage.tsx). */
export type DomainWithMatch = Domain & { matchCount: number };

export interface DomainApiPayload {
  baseline?: import("@/lib/comparison").BaselineData<Domain[]>;
  domains: Domain[];
  /** Dynamically derived from the underlying release data's product categories */
  categoryOptions?: CategoryOption[];
  /** Reporting-period id taken from the published release's name (channel pointer),
   *  e.g. "2026-RPT-02". Empty when serving mock data. */
  reportingPeriodId?: string;
  /** Admin-configured, end-user-facing label for reportingPeriodId (see
   *  lib/releases.ts `setReleaseDisplayName`). Empty when serving mock data. */
  reportingPeriodDisplayName?: string;
  /** Display-name map covering every known reporting period (internal code
   *  -> display name), for charts/details that show multiple periods. */
  reportingPeriodLabels?: Record<string, string>;
}

// ── Social Media types ────────────────────────────────────────────────────────

export interface SocialMediaPost {
  id: string;
  link: string;
  platform: string;
  text: string;
  /** External apps / services mentioned inside the post text (e.g. WhatsApp, Venmo) */
  mentions: string[];
  username: string;
  userlink: string;
  timestamp: string | null;      // ISO-8601, null when the release row has no date info
  status: "active" | "inactive";
  keywords: string[] | null;
  /** One or more drug-category associations. A post can match multiple drug classes. */
  categories: Array<{ primaryCategory: string; secondaryCategory: string }>;
  /** Model confidence (0–1) that this row is a genuine pharma signal. Drives Signal Samples' default sort order (highest first). */
  confidenceScore: number;
  /** Number of comments on this post/comment row, 0 when not reported. */
  numComments: number;
  /** Number of likes/reactions on this post/comment row, 0 when not reported. */
  numLikes: number;
}

export interface SocialPlatformTab {
  platform: string;
  count: number;
}

export interface SocialMetrics {
  totalPosts: number;
  uniqueAccounts: number;
  activeKeywords: number;
  activeCount: number;
  /** Sum of keyword_stats[].raw_num across the current category/platform
   *  filter selection — total raw search-hit volume collected, regardless
   *  of whether each hit was ultimately flagged as a selling signal. */
  totalRawCount: number;
  /** Sum of numComments + numLikes across the current category/platform
   *  filter selection's flagged selling posts/comments — total user
   *  interaction volume on detected illicit content. */
  numInteractions: number;
  /** Count of matching selling posts/comments with at least one
   *  product_list[] item flagged approval_status === "unapproved"
   *  (2026-09-08 schema). 0 for releases predating the field. Denominator
   *  for "% unapproved" is `totalPosts` above — both are counted in the
   *  same unit (selling posts/comments), not individual products. */
  unapprovedCount: number;
}

export interface SocialProductSignalCount {
  /** Secondary category / product name (e.g. "Tirzepatide") */
  name: string;
  /** Selling posts/comments count for this product name */
  count: number;
}

export interface SocialKeywordRanking {
  keyword: string;
  /** Total occurrences in the filtered dataset's keywords[] arrays */
  signalCount: number;
  growthRate: number | null;
  color: string;
}

export interface SocialMentionByApp {
  app: string;
  count: number;
}

export interface SocialKeywordBubble {
  keyword: string;
  /** Total occurrences in filtered dataset's keywords[] — drives Y-axis and bubble size */
  signalCount: number;
  color: string;
}

export interface SocialMediaPayload {
  baseline?: import("@/lib/comparison").BaselineData<Partial<SocialMetrics>>;
  unavailableMetrics?: (keyof SocialMetrics)[];
  reportingPeriodId?: string;
  reportingPeriodDisplayName?: string;
  platformTabs: SocialPlatformTab[];
  metrics: SocialMetrics;
  keywordRankings: SocialKeywordRanking[];
  mentionsByApp: SocialMentionByApp[];
  keywordBubbles: SocialKeywordBubble[];
  /** Selling posts/comments grouped by product name (secondaryCategory),
   *  sorted descending — powers the Row 2 "By Product" bar chart. */
  productSignalCounts: SocialProductSignalCount[];
  /** Dynamically derived from the underlying release data's product categories
   *  (same taxonomy as Domain Insights / Top Products — built via
   *  buildCategoryRegistry(domains), since social posts carry no category
   *  field of their own). Falls back to a fixed list for the built-in mock
   *  release, which has no product_info-derived category registry. */
  categoryOptions?: CategoryOption[];
  /** True when the current category/platform filter has keyword_stats rows
   *  available (so `activeKeywords`/`totalRawCount` above are non-zero), but
   *  every one of those rows is a matched user-handle or community-name row
   *  (keyword_type "user"/"community") rather than a genuine search keyword
   *  — meaning keywordRankings/keywordBubbles are legitimately empty not
   *  because there's no data at all, but because only account-based search
   *  results were reported for this filter. Cards should show a distinct
   *  "data not available because of account-based search" message in this
   *  case rather than a generic "no data" message. Always false for the
   *  built-in mock release (no keyword_type field there). */
  onlyAccountBasedData?: boolean;
}

export interface SocialSamplesPayload {
  samples: SocialMediaPost[];
  total: number;
  page: number;
  pageSize: number;
}

export interface SocialKeywordCountPayload {
  platform: string;
  /** Reporting-period id (e.g. "2026-RPT-02"); empty when the source has no release metadata */
  reportingPeriod: string;
  /** rawCount = search-result count for each keyword in the reporting period */
  results: { keyword: string; rawCount: number }[];
}

export interface SubPageData {
  key: SubPageKey;
  title: string;
  summary: string;
  metrics: MetricCardData[];
  charts: ChartCardData[];
  rankedItems: RankedItem[];
  categories?: CategoryOption[];
  drillablePieData?: PieChartNodeData[];
  listings?: Listing[];
}
