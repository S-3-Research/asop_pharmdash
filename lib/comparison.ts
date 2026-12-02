/** Shared comparison contract. Missing data is never treated as zero. */
export interface ComparisonMeta {
  status: "available" | "not_configured" | "unavailable";
  releaseId?: string;
  reportingPeriodId?: string;
  label?: string;
}
export interface BaselineData<T> extends ComparisonMeta { data: T | null }

export function comparisonMeta(value?: ComparisonMeta): ComparisonMeta | undefined {
  if (!value) return undefined;
  const { status, releaseId, reportingPeriodId, label } = value;
  return { status, releaseId, reportingPeriodId, label };
}
export function filterListings<T extends { primaryCategory: string }>(rows: T[], category: string | null): T[] {
  return category ? rows.filter((row) => row.primaryCategory === category) : rows;
}
export function filterDomains<T extends { primaryCategories: string[] }>(rows: T[], categories: string[]): T[] {
  return categories.length ? rows.filter((row) => row.primaryCategories.some((category) => categories.includes(category))) : rows;
}
export function productRanks(rows: { secondaryCategory: string }[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.secondaryCategory, (counts.get(row.secondaryCategory) ?? 0) + 1);
  let rank = 0, previous: number | undefined;
  return new Map([...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).map(([name, count], index) => {
    if (count !== previous) rank = index + 1;
    previous = count;
    return [name, rank];
  }));
}
export function percentChange(current: number, baseline: number | null | undefined): number | null {
  if (baseline == null || baseline <= 0 || !Number.isFinite(baseline) || !Number.isFinite(current)) return null;
  return Math.round(((current - baseline) / baseline) * 1000) / 10;
}
export function comparisonLabel(meta?: ComparisonMeta): string {
  if (meta?.status === "available") return `vs baseline · ${meta.label ?? meta.reportingPeriodId}`;
  return meta?.status === "unavailable" ? "Comparison data temporarily unavailable" : "No comparison data configured";
}
export function metricChange(current: number, baseline: number | null | undefined, meta?: ComparisonMeta) {
  const value = percentChange(current, baseline);
  return {
    change: value === null ? null : `${Math.abs(value)}%`,
    direction: value === null ? null : value > 0 ? "up" as const : value < 0 ? "down" as const : "flat" as const,
    changeLabel: comparisonLabel(meta) + (value === null && meta?.status === "available" ? " · percentage unavailable" : ""),
  };
}
