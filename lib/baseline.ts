import "server-only";
import type { BaselineData } from "./comparison";
import { getSupabaseAdmin, DATA_BUCKET } from "./supabase-admin";
import { readChannel, getManifest, fetchReleaseData, isMockRelease, appendAuditLog, clearChannelCache, type ChannelName, type ChannelRef, type ActiveReleaseContext } from "./releases";
import { convertReportPeriod } from "./release-mapping";

export async function setBaseline(channel: ChannelName, releaseId: string | null, actor: string) {
  let baseline: ChannelRef | null = null;
  if (releaseId !== null) {
    if (!/^[a-zA-Z0-9-]+$/.test(releaseId) || isMockRelease(releaseId)) throw new Error("Choose a real data release");
    const manifest = await getManifest(releaseId);
    if (!manifest) throw new Error("Release not found");
    await fetchReleaseData(releaseId); // Validate payload availability before changing the pointer.
    baseline = { releaseId, reportPeriod: manifest.reportPeriod, promotedAt: new Date().toISOString() };
  }
  const { error } = await getSupabaseAdmin().storage.from(DATA_BUCKET).upload(
    `channels/${channel}.baseline.json`,
    new Blob([JSON.stringify({ baseline })], { type: "application/json" }),
    { upsert: true, contentType: "application/json" },
  );
  if (error) throw new Error(error.message);
  clearChannelCache(channel);
  await appendAuditLog({ time: new Date().toISOString(), actor, action: baseline ? "set_baseline" : "clear_baseline", releaseId: releaseId ?? "", channel });
  return readChannel(channel);
}

export async function loadBaseline<T>(ctx: ActiveReleaseContext, load: (id: string, reportPeriod: string) => Promise<T>): Promise<BaselineData<T>> {
  const ref = ctx.pointer.baseline;
  if (ctx.pointer.baselineUnavailable) return { status: "unavailable", data: null };
  if (!ref) return { status: "not_configured", data: null };
  const meta = { releaseId: ref.releaseId, reportingPeriodId: convertReportPeriod(ref.reportPeriod) };
  if (ctx.isMock || isMockRelease(ref.releaseId)) return { ...meta, status: "unavailable", data: null };
  try {
    const manifest = await getManifest(ref.releaseId);
    if (!manifest) throw new Error("Baseline manifest missing");
    const data = await load(ref.releaseId, manifest.reportPeriod);
    return { ...meta, status: "available", label: manifest.displayName || meta.reportingPeriodId.replace("-", " "), data };
  } catch (error) {
    console.error("Baseline data unavailable", ref.releaseId, error);
    return { ...meta, status: "unavailable", data: null };
  }
}
