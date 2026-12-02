/**
 * Release / channel management for the PharmDash data-publishing pipeline.
 *
 * Storage layout (Supabase Storage, bucket = DATA_BUCKET):
 *
 *   releases/{reportPeriod}-v{n}/data.json.gz
 *   releases/{reportPeriod}-v{n}/manifest.json
 *   channels/preview.json
 *   channels/production.json
 *   audit/log.jsonl
 *
 * Design notes:
 * - Release payloads are immutable once written, so they are safe to cache
 *   indefinitely (keyed by releaseId) — via a plain in-process Map, NOT
 *   `unstable_cache`. Next's Data Cache rejects any entry over 2MB, and
 *   real release payloads (gzip decompressed) and even the per-post social
 *   index can easily exceed that at production scale, which made every
 *   request silently fail to cache and re-download/re-parse the full
 *   payload (10-20s+ per request, sometimes surfacing as a 500). A simple
 *   module-scoped Map has no such size limit and is exactly the semantics
 *   we want here: memoize immutable-per-releaseId data for the lifetime of
 *   the server process.
 * - Channel pointers (`channels/*.json`) are tiny (KB-scale) and change
 *   infrequently. They're read from Storage with a short (~2s) TTL cache
 *   that's explicitly invalidated on Promote/Rollback, so admin actions
 *   are reflected immediately while everyday request bursts don't each
 *   issue their own Storage/DB round-trip (see `readChannel` below — this
 *   also mitigates "Too many connections issued to the database" errors
 *   from Supabase Storage's own metadata DB under load).
 * - Promote and Rollback are the same operation: point a channel at a given
 *   releaseId, shifting the old `current` into `previous`.
 */

import "server-only";
import { gzip, ungzip } from "pako";

import { getSupabaseAdmin, DATA_BUCKET } from "@/lib/supabase-admin";
import {
  PharmDashReleaseDataSchema,
  type PharmDashReleaseData,
} from "@/lib/schemas/pharmdash";
import {
  buildSocialIndex,
  buildSocialAggregateTable,
  mapReleaseDomainsToListings,
  mapReleaseSocialToListings,
  convertReportPeriod,
  type SocialPostLite,
  type SocialAggregateTable,
} from "@/lib/release-mapping";
import type { Listing } from "@/app/dashboard/components/types";

// ---------------------------------------------------------------------------
// In-memory memoization (NOT Next's `unstable_cache` — see header comment:
// its Data Cache rejects entries over 2MB, which real release payloads and
// social indexes routinely exceed). Keyed by an arbitrary cache-name +
// releaseId; lives for the lifetime of the server process/instance, which
// is fine since every entry here is immutable per releaseId.
// ---------------------------------------------------------------------------

function memoizeByKey<T>(fn: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (key: string) => {
    let entry = cache.get(key);
    if (!entry) {
      entry = fn(key).catch((err) => {
        // Don't poison the cache with a rejected promise — allow retry on
        // the next call (e.g. transient Storage/network failure).
        cache.delete(key);
        throw err;
      });
      cache.set(key, entry);
    }
    return entry;
  };
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ChannelName = "dev" | "preview" | "production";

export interface ChannelRef {
  releaseId: string;
  reportPeriod: string;
  promotedAt: string;
}

export interface ChannelPointer {
  current: ChannelRef | null;
  previous: ChannelRef | null;
  baseline?: ChannelRef | null;
  baselineUnavailable?: boolean;
}

export interface ReleaseManifest {
  releaseId: string;
  reportPeriod: string;
  schemaVersion: string;
  generatedAt: string;
  recordCounts: {
    domains: number;
    socialMedia: number;
    socialMediaSummary: number;
  };
  /** Human-facing label shown to end users instead of the internal
   *  `reportPeriod` code (e.g. "2026-RPT-01"). Manually set by an admin via
   *  the Data Releases admin page (`setReleaseDisplayName`) — optional, so
   *  releases created before this field existed simply fall back to the
   *  formatted `reportPeriod` code wherever it's consumed. */
  displayName?: string;
}

export interface AuditLogEntry {
  time: string;
  actor: string;
  action: "set_baseline" | "clear_baseline" | "upload" | "publish_dev" | "publish_preview" | "promote_production" | "rollback";
  releaseId: string;
  channel?: ChannelName;
  details?: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Built-in mock release
// ---------------------------------------------------------------------------

/**
 * A fixed, always-available pseudo-release backed by the in-repo mock data
 * (app/dashboard/components/mock-data.ts) instead of a Storage payload.
 * It can be published to preview/production like any real release; data
 * routes detect it via `isMockRelease` and serve mock data directly.
 */
export const MOCK_RELEASE_ID = "mock-data";

export function isMockRelease(releaseId: string | null | undefined): boolean {
  return releaseId === MOCK_RELEASE_ID;
}

export const MOCK_RELEASE_MANIFEST: ReleaseManifest = {
  releaseId: MOCK_RELEASE_ID,
  reportPeriod: "mock-data",
  schemaVersion: "mock",
  generatedAt: "2020-01-01T00:00:00.000Z",
  recordCounts: { domains: 0, socialMedia: 0, socialMediaSummary: 0 },
};

// ---------------------------------------------------------------------------
// Low-level Storage helpers
// ---------------------------------------------------------------------------

/**
 * Supabase Storage is backed by its own Postgres metadata DB, which on
 * small/free-tier projects has a very small connection pool. A burst of
 * concurrent requests can transiently exhaust that pool, surfacing as
 * "Too many connections issued to the database" from the Storage API
 * rather than a 404 or auth error. Retry those with a short backoff
 * instead of failing the whole request.
 */
function isTransientConnectionError(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes("too many connections") ||
    (m.includes("connection") && m.includes("timeout")) ||
    m.includes("econnreset") ||
    m.includes("fetch failed")
  );
}

/**
 * Also retry HTTP 429 (rate limited) responses from the Storage API —
 * distinct from `isTransientConnectionError` above (which matches on error
 * *message* text for connection-pool exhaustion): this is a plain rate
 * limit rejected before ever touching the metadata DB, surfaced via the
 * error object's `statusCode`, same pattern already used for 404 below.
 * Just as transient and just as safe to retry with backoff.
 */
function isRateLimitedError(error: { statusCode?: unknown }): boolean {
  return String(error.statusCode) === "429";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function downloadJson<T>(path: string, attempt = 0): Promise<T | null> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from(DATA_BUCKET).download(path);

  if (error) {
    // "Object not found" is expected for a channel that hasn't been
    // published yet — treat as absent rather than throwing.
    if ("statusCode" in error && String((error as { statusCode?: unknown }).statusCode) === "404") {
      return null;
    }
    if (error.message?.toLowerCase().includes("not found")) {
      return null;
    }
    if (
      (isTransientConnectionError(error.message ?? "") || isRateLimitedError(error)) &&
      attempt < 3
    ) {
      await sleep(150 * 2 ** attempt + Math.random() * 100);
      return downloadJson<T>(path, attempt + 1);
    }
    throw new Error(`Failed to download ${path}: ${error.message}`);
  }

  const text = await data.text();
  return JSON.parse(text) as T;
}

async function uploadJson(path: string, value: unknown): Promise<void> {
  const supabase = getSupabaseAdmin();
  const body = JSON.stringify(value, null, 2);
  const { error } = await supabase.storage
    .from(DATA_BUCKET)
    .upload(path, new Blob([body], { type: "application/json" }), {
      upsert: true,
      contentType: "application/json",
    });

  if (error) {
    throw new Error(`Failed to upload ${path}: ${error.message}`);
  }
}

// ---------------------------------------------------------------------------
// Channel pointers (Preview / Production)
// ---------------------------------------------------------------------------

function channelPath(channel: ChannelName): string {
  return `channels/${channel}.json`;
}

// Channel pointers change infrequently (only on Promote/Rollback) but were
// previously read live from Storage on every single request, which under
// concurrent load could exhaust a small Supabase project's DB connection
// pool (surfacing as "Too many connections issued to the database").
// A very short TTL cache collapses request bursts into a single Storage
// call while still reflecting Promote/Rollback within a couple seconds —
// an imperceptible delay for an admin action, but a big reduction in load.
const CHANNEL_CACHE_TTL_MS = 2000;
const channelCache = new Map<ChannelName, { value: ChannelPointer; expiresAt: number }>();

export async function readChannel(channel: ChannelName): Promise<ChannelPointer> {
  const cached = channelCache.get(channel);
  const now = Date.now();
  if (cached && cached.expiresAt > now) {
    return cached.value;
  }

  const pointer = (await downloadJson<ChannelPointer>(channelPath(channel))) ?? {
    current: null,
    previous: null,
  };
  // Independent objects prevent concurrent publishing and baseline edits from
  // overwriting each other across server instances. Missing objects are valid.
  try {
    const stored = await downloadJson<{ baseline: ChannelRef | null }>(`channels/${channel}.baseline.json`);
    const baseline = stored?.baseline ?? null;
    if (baseline && (typeof baseline.releaseId !== "string" || !/^[a-zA-Z0-9-]+$/.test(baseline.releaseId) || typeof baseline.reportPeriod !== "string")) throw new Error("Invalid baseline pointer");
    pointer.baseline = baseline;
  } catch (error) {
    console.error("Baseline pointer unavailable", channel, error);
    pointer.baseline = null;
    pointer.baselineUnavailable = true;
  }
  channelCache.set(channel, { value: pointer, expiresAt: now + CHANNEL_CACHE_TTL_MS });
  return pointer;
}

/** Invalidates the short-lived channel cache; called after Promote/Rollback
 *  so the change is visible immediately rather than waiting out the TTL. */
export function clearChannelCache(channel: ChannelName): void {
  channelCache.delete(channel);
}

/**
 * Points `channel` at `releaseId`, shifting the previous `current` into
 * `previous`. Used for both Promote and Rollback — they are the same
 * operation, just choosing a different target releaseId.
 */
export async function setChannelRelease(
  channel: ChannelName,
  releaseId: string,
  actor: string,
): Promise<ChannelPointer> {
  const manifest = await getManifest(releaseId);
  if (!manifest) {
    throw new Error(`Cannot point ${channel} at unknown release "${releaseId}"`);
  }

  const existing = await readChannel(channel);
  const now = new Date().toISOString();

  const next: ChannelPointer = {
    current: {
      releaseId: manifest.releaseId,
      reportPeriod: manifest.reportPeriod,
      promotedAt: now,
    },
    previous: existing.current,
  };

  await uploadJson(channelPath(channel), next);
  clearChannelCache(channel);

  await appendAuditLog({
    time: now,
    actor,
    action: channel === "production" ? "promote_production" : channel === "dev" ? "publish_dev" : "publish_preview",
    releaseId,
    channel,
  });

  return readChannel(channel);
}

// ---------------------------------------------------------------------------
// Releases (immutable payload + manifest)
// ---------------------------------------------------------------------------

function releasePrefix(releaseId: string): string {
  return `releases/${releaseId}`;
}

// Manifests are effectively immutable per releaseId (the only mutation is
// the rare admin "set display name" action), yet `getManifest` was
// previously uncached and got called from many hot paths — including
// `listReleases`, which fetches one manifest *per release* on every call.
// Combined with `readChannel`/`resolveActiveRelease` also calling it on
// every request, this was a major contributor to exhausting Storage's
// small connection pool ("Too many connections issued to the database").
// Cache indefinitely per releaseId (like `fetchReleaseData` etc. below),
// invalidated explicitly wherever manifest.json is (re)written.
//
// IMPORTANT: a *found* manifest is cached forever (immutable), but a
// *not-found* (null) result is only cached briefly. `createRelease` writes
// data.json.gz / social-aggregates.json / manifest.json as separate,
// non-atomic Storage calls — if some other server instance calls
// `getManifest` for a brand-new releaseId in the short window before
// manifest.json exists, `downloadJson` resolves (not rejects) to `null` for
// the expected 404. Without a short TTL here, that `null` used to get
// memoized *indefinitely* on that instance, permanently 404-ing every
// subsequent request it handled for that release (e.g. Top Products'
// `fetchTopProductsListings` throwing "Failed to load manifest for release
// ...") until the instance happened to be recycled — even though the
// manifest existed in Storage the whole time. A short TTL lets it
// self-heal within seconds instead of requiring a redeploy/cold start.
const manifestCache = new Map<
  string,
  { promise: Promise<ReleaseManifest | null>; expiresAt: number | null }
>();
const MISSING_MANIFEST_CACHE_TTL_MS = 3000;

function invalidateManifestCache(releaseId: string): void {
  manifestCache.delete(releaseId);
}

export async function getManifest(releaseId: string): Promise<ReleaseManifest | null> {
  if (isMockRelease(releaseId)) return MOCK_RELEASE_MANIFEST;

  const now = Date.now();
  const entry = manifestCache.get(releaseId);
  if (entry && (entry.expiresAt === null || entry.expiresAt > now)) {
    return entry.promise;
  }

  const promise = downloadJson<ReleaseManifest>(`${releasePrefix(releaseId)}/manifest.json`).then(
    (result) => {
      // Found: safe to cache forever (manifests are immutable once written).
      // Not found: could be a genuinely unknown release, or `createRelease`
      // simply hasn't finished writing manifest.json yet — cache only
      // briefly so the next call re-checks Storage instead of being stuck.
      manifestCache.set(releaseId, {
        promise,
        expiresAt: result === null ? Date.now() + MISSING_MANIFEST_CACHE_TTL_MS : null,
      });
      return result;
    },
    (err) => {
      // Don't poison the cache with a rejected promise — allow retry on
      // the next call (e.g. transient Storage/network failure).
      manifestCache.delete(releaseId);
      throw err;
    },
  );
  manifestCache.set(releaseId, { promise, expiresAt: Date.now() + MISSING_MANIFEST_CACHE_TTL_MS });
  return promise;
}

// ---------------------------------------------------------------------------
// Shared "active release" resolution — every data API route (top-products,
// domains, social-media, keyword-count, ...) needs the same handful of
// facts about whatever release is currently published to a channel:
// whether it's the mock release, the internal reportingPeriodId code, and
// the admin-configured display name for that period. Centralizing this
// here means each route no longer has to hand-roll its own
// readChannel → getManifest → convertReportPeriod → fallback chain, and
// any future field added to that resolution (e.g. more manifest metadata)
// only needs to be threaded through once.
// ---------------------------------------------------------------------------

export interface ActiveReleaseContext {
  /** Raw channel pointer, in case a caller still needs `previous` etc. */
  pointer: ChannelPointer;
  /** True when no release is published, or the built-in mock release is —
   *  callers should serve mock data in either case. */
  isMock: boolean;
  /** Empty string when `isMock` is true. */
  releaseId: string;
  /** Internal reporting-period code, e.g. "2026-RPT-01". Empty string when
   *  `isMock` is true. Used for grouping/filtering data — never shown to
   *  end users directly. */
  reportingPeriodId: string;
  /** Admin-configured, end-user-facing label for `reportingPeriodId` (see
   *  `setReleaseDisplayName`) — falls back to a formatted version of the
   *  code itself when unset. Empty string when `isMock` is true. */
  reportingPeriodDisplayName: string;
  /** Full manifest for the active release, or null when `isMock` is true. */
  manifest: ReleaseManifest | null;
}

/** "2026-RPT-01" -> "2026 RPT-01" — same formatting used by the dashboard's
 *  `formatRptPeriodLabel` (app/dashboard/components/subpages/top-products/
 *  config.ts), duplicated here (server-only lib) to avoid a cross-boundary
 *  import; both must be kept in sync if the label format ever changes. */
function formatReportingPeriodId(id: string): string {
  return id.replace("-", " ");
}

/**
 * Resolves everything a data API route needs to know about the release
 * currently published to `channel`, in one call — see `ActiveReleaseContext`.
 */
export async function getActiveReleaseContext(channel: ChannelName): Promise<ActiveReleaseContext> {
  const pointer = await readChannel(channel);

  if (!pointer.current || isMockRelease(pointer.current.releaseId)) {
    return {
      pointer,
      isMock: true,
      releaseId: "",
      reportingPeriodId: "",
      reportingPeriodDisplayName: "",
      manifest: null,
    };
  }

  const reportingPeriodId = convertReportPeriod(pointer.current.reportPeriod);
  const manifest = await getManifest(pointer.current.releaseId);
  const reportingPeriodDisplayName =
    manifest?.displayName || formatReportingPeriodId(reportingPeriodId);

  return {
    pointer,
    isMock: false,
    releaseId: pointer.current.releaseId,
    reportingPeriodId,
    reportingPeriodDisplayName,
    manifest,
  };
}

/**
 * Builds a map of every known release's internal reportingPeriodId code to
 * its display name (admin-configured `displayName`, falling back to the
 * formatted code) — used wherever multiple reporting periods must be
 * labeled at once (e.g. a multi-period trend chart's axis/tooltip), unlike
 * `getActiveReleaseContext` which only resolves the single currently-active
 * one. When a reportPeriod has multiple release versions (v1, v2, ...), the
 * highest version number wins (see the version-parsing note inside).
 *
 * Cached for a short TTL (like `readChannel`) since this used to be the
 * single biggest source of Storage/DB load: every data API route calls it
 * on every request, and it used to download *every* release's manifest
 * just to build this map (an ever-growing amount of same-reportPeriod
 * history, most of which gets thrown away immediately after). Combined
 * with only fetching the latest version per reportPeriod (see below),
 * repeated calls within the TTL window cost nothing at all.
 */
const REPORT_PERIOD_DISPLAY_MAP_TTL_MS = 5000;
let reportPeriodDisplayMapCache: { value: Record<string, string>; expiresAt: number } | null = null;

export async function getReportPeriodDisplayMap(): Promise<Record<string, string>> {
  const now = Date.now();
  if (reportPeriodDisplayMapCache && reportPeriodDisplayMapCache.expiresAt > now) {
    return reportPeriodDisplayMapCache.value;
  }

  // Only the highest version number per reportPeriod can ever end up in
  // the map (see the loop below), so there's no need to download every
  // single version's manifest here — just to throw away all but the
  // latest one. `releaseId` already encodes `${reportPeriod}-v${n}`
  // (see `createRelease`), so the version number can be read straight off
  // the Storage folder name without touching any manifest at all. This
  // turns what used to be "one Storage download per release ever
  // uploaded" (a full history of a single reportPeriod could easily be
  // 10+ versions) into "one download per distinct reportPeriod" — the
  // actual fix for this hammering every version of the *same* rpt.
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from(DATA_BUCKET).list("releases");
  if (error || !data) return {};

  const latestVersionByReportPeriod = new Map<string, { releaseId: string; version: number }>();
  for (const entry of data) {
    const match = entry.name.match(/^(.*)-v(\d+)$/);
    if (!match) continue; // not a well-formed releaseId folder — skip
    const [, reportPeriod, versionStr] = match;
    const version = Number(versionStr);
    const existing = latestVersionByReportPeriod.get(reportPeriod);
    if (!existing || version > existing.version) {
      latestVersionByReportPeriod.set(reportPeriod, { releaseId: entry.name, version });
    }
  }

  const manifests = await Promise.all(
    [...latestVersionByReportPeriod.values()].map(({ releaseId }) => getManifest(releaseId)),
  );

  const map: Record<string, string> = {};
  for (const m of manifests) {
    if (!m) continue;
    const id = convertReportPeriod(m.reportPeriod);
    map[id] = m.displayName || formatReportingPeriodId(id);
  }

  reportPeriodDisplayMapCache = { value: map, expiresAt: now + REPORT_PERIOD_DISPLAY_MAP_TTL_MS };
  return map;
}

/** Invalidates the report-period display-name map cache; called wherever
 *  a manifest's displayName changes or a new release is created, so
 *  admin edits are reflected without waiting out the TTL. */
function invalidateReportPeriodDisplayMapCache(): void {
  reportPeriodDisplayMapCache = null;
}

/**
 * Sets (or clears, via `displayName: null`) the admin-configured, end-user-
 * facing display name for a release's reporting period — e.g. showing
 * "Q1 2026" instead of the internal "2026-RPT-01" code everywhere the
 * dashboard surfaces that release's reporting period label.
 */
export async function setReleaseDisplayName(
  releaseId: string,
  displayName: string | null,
): Promise<ReleaseManifest> {
  if (isMockRelease(releaseId)) {
    throw new Error("Cannot set a display name on the built-in mock release");
  }
  const manifest = await getManifest(releaseId);
  if (!manifest) {
    throw new Error(`Release "${releaseId}" not found`);
  }
  const next: ReleaseManifest = {
    ...manifest,
    displayName: displayName?.trim() ? displayName.trim() : undefined,
  };
  await uploadJson(`${releasePrefix(releaseId)}/manifest.json`, next);
  invalidateManifestCache(releaseId);
  invalidateReportPeriodDisplayMapCache();
  return next;
}

/**
 * Lists all known releases (newest first by generatedAt), by reading the
 * `releases/` prefix and fetching each manifest. Fine for the expected
 * scale (KB-sized payloads, a handful of releases per report period).
 */
export async function listReleases(): Promise<ReleaseManifest[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from(DATA_BUCKET).list("releases");

  if (error || !data) return [];

  // `list("releases")` returns one pseudo-folder entry per releaseId
  // (Supabase represents these with `id: null` since they aren't real
  // objects, just prefix groupings). Real files like manifest.json live
  // one level deeper and are fetched individually below, so we don't
  // need to filter here — any entry that isn't a valid release folder
  // will simply fail to resolve a manifest and get dropped afterwards.
  const manifests = await Promise.all(data.map((entry) => getManifest(entry.name)));

  const real = manifests
    .filter((m): m is ReleaseManifest => m !== null)
    .filter((m) => !isMockRelease(m.releaseId))
    .sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));

  // The built-in mock release is always listed (last), so it can be
  // published to preview/production from the admin UI at any time.
  return [...real, MOCK_RELEASE_MANIFEST];
}

/**
 * Uploads a new immutable release: gzip-compressed data payload + manifest.
 * Does NOT publish it to any channel — call `setChannelRelease` separately.
 */
export async function createRelease(params: {
  releaseId: string;
  reportPeriod: string;
  schemaVersion: string;
  data: PharmDashReleaseData;
  actor: string;
}): Promise<ReleaseManifest> {
  const { releaseId, reportPeriod, schemaVersion, data, actor } = params;

  const existing = await getManifest(releaseId);
  if (existing) {
    throw new Error(
      `Release "${releaseId}" already exists — releases are immutable. Use a new version suffix.`,
    );
  }

  const manifest: ReleaseManifest = {
    releaseId,
    reportPeriod,
    schemaVersion,
    generatedAt: new Date().toISOString(),
    recordCounts: {
      domains: data.domains.length,
      socialMedia: data.social_media.length,
      socialMediaSummary: data.keyword_stats.length,
    },
  };

  const supabase = getSupabaseAdmin();
  const json = JSON.stringify(data);
  const gzipped = gzip(json);

  const { error: dataError } = await supabase.storage
    .from(DATA_BUCKET)
    .upload(`${releasePrefix(releaseId)}/data.json.gz`, gzipped, {
      upsert: false,
      contentType: "application/gzip",
    });
  if (dataError) {
    throw new Error(`Failed to upload release data: ${dataError.message}`);
  }

  // Precompute the social-media aggregation table (every single-category x
  // single-platform combination) ONCE here at upload time, so the dashboard
  // never has to scan social_media rows on a live request — see
  // lib/release-mapping.ts `buildSocialAggregateTable` for what's covered
  // (and what falls back to on-demand filtering: multi-category selections).
  const socialIndex = buildSocialIndex(data.social_media);
  const aggregateTable = buildSocialAggregateTable(socialIndex, data.keyword_stats);
  await uploadJson(`${releasePrefix(releaseId)}/social-aggregates.json`, aggregateTable);

  await uploadJson(`${releasePrefix(releaseId)}/manifest.json`, manifest);
  // This instance may have already memoized a "not found" result for this
  // releaseId (e.g. the `getManifest` immutability check above, or a
  // concurrent request from another route). Clear it now that the real
  // manifest is written, so this instance doesn't have to wait out the
  // short missing-manifest TTL to see its own upload.
  invalidateManifestCache(releaseId);
  invalidateReportPeriodDisplayMapCache();

  await appendAuditLog({
    time: manifest.generatedAt,
    actor,
    action: "upload",
    releaseId,
    details: { recordCounts: manifest.recordCounts },
  });

  return manifest;
}

/**
 * Fetches and validates a release's data payload. Immutable per releaseId,
 * so memoized indefinitely (in-process) with no revalidation needed.
 */
export const fetchReleaseData = memoizeByKey(
  async (releaseId: string): Promise<PharmDashReleaseData> => {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(DATA_BUCKET)
      .download(`${releasePrefix(releaseId)}/data.json.gz`);

    if (error || !data) {
      throw new Error(
        `Failed to download release "${releaseId}": ${error?.message ?? "not found"}`,
      );
    }

    const bytes = new Uint8Array(await data.arrayBuffer());
    const json = new TextDecoder().decode(ungzip(bytes));
    const parsed = PharmDashReleaseDataSchema.parse(JSON.parse(json));
    return parsed;
  },
);

/**
 * Builds (and memoizes, per releaseId) the lightweight per-post social-media
 * index used by the aggregation and samples-listing API routes — everything
 * needed for filtering/sorting/counting EXCEPT each post's `text` field, so
 * neither route has to map or transfer the full text of every row (100k+ at
 * real-world release sizes) just to compute platform tabs, metrics, or
 * paginate a sample list. See lib/release-mapping.ts `buildSocialIndex`.
 */
export const fetchSocialIndex = memoizeByKey(
  async (releaseId: string): Promise<SocialPostLite[]> => {
    const release = await fetchReleaseData(releaseId);
    return buildSocialIndex(release.social_media);
  },
);

/**
 * Loads the release's precomputed social-media aggregate table (every
 * single-category x single-platform combination — see lib/release-mapping.ts
 * `buildSocialAggregateTable`), written to Storage once at upload time by
 * `createRelease`. Memoized indefinitely (in-process) per releaseId, same as
 * the release data itself.
 *
 * Falls back to computing it on demand for releases uploaded before this
 * precomputation existed (the file will simply be missing in Storage).
 */
export const fetchSocialAggregateTable = memoizeByKey(
  async (releaseId: string): Promise<SocialAggregateTable> => {
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase.storage
      .from(DATA_BUCKET)
      .download(`${releasePrefix(releaseId)}/social-aggregates.json`);

    if (!error && data) {
      const text = await data.text();
      return JSON.parse(text) as SocialAggregateTable;
    }

    // Pre-existing release without a precomputed table — build it once here
    // (still memoized per releaseId afterwards, just paid on first access
    // instead of at upload time).
    const [release, index] = await Promise.all([fetchReleaseData(releaseId), fetchSocialIndex(releaseId)]);
    return buildSocialAggregateTable(index, release.keyword_stats);
  },
);

/**
 * Builds (and memoizes, per releaseId) the combined Top Products listings:
 * one Listing per domain product (source: "online") plus one Listing per
 * social_media[] row/matched-category (source: "social") — so the Social vs
 * Online stats reflect actual social signal volume, not merely whether a
 * domain happens to have a linked social profile. See
 * lib/release-mapping.ts `mapReleaseDomainsToListings` / `mapReleaseSocialToListings`.
 */
export const fetchTopProductsListings = memoizeByKey(
  async (releaseId: string): Promise<Listing[]> => {
    const release = await fetchReleaseData(releaseId);
    // `getManifest` only caches a "not found" result briefly (see its
    // comment) precisely so this can self-heal: if `createRelease` is
    // still mid-upload on another instance (data.json.gz written before
    // manifest.json), retry a couple of times instead of hard-failing the
    // whole Top Products page for the life of this instance.
    let manifest = await getManifest(releaseId);
    for (let attempt = 0; !manifest && attempt < 3; attempt++) {
      await sleep(300 * 2 ** attempt);
      manifest = await getManifest(releaseId);
    }
    if (!manifest) {
      throw new Error(`Failed to load manifest for release "${releaseId}"`);
    }
    const reportPeriod = manifest.reportPeriod;
    return [
      ...mapReleaseDomainsToListings(release.domains, reportPeriod),
      ...mapReleaseSocialToListings(release.social_media, reportPeriod),
    ];
  },
);

// ---------------------------------------------------------------------------
// Audit log (append-only JSONL)
// ---------------------------------------------------------------------------

const AUDIT_LOG_PATH = "audit/log.jsonl";

export async function appendAuditLog(entry: AuditLogEntry): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { data: existing } = await supabase.storage.from(DATA_BUCKET).download(AUDIT_LOG_PATH);

  const existingText = existing ? await existing.text() : "";
  const nextText = existingText + JSON.stringify(entry) + "\n";

  const { error } = await supabase.storage
    .from(DATA_BUCKET)
    .upload(AUDIT_LOG_PATH, new Blob([nextText], { type: "application/x-ndjson" }), {
      upsert: true,
      contentType: "application/x-ndjson",
    });

  if (error) {
    // Audit logging failures should not silently disappear, but also
    // shouldn't block the primary operation that already succeeded.
    console.error("Failed to append audit log entry:", error.message);
  }
}

export async function readAuditLog(): Promise<AuditLogEntry[]> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.storage.from(DATA_BUCKET).download(AUDIT_LOG_PATH);
  if (error || !data) return [];

  const text = await data.text();
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as AuditLogEntry);
}
