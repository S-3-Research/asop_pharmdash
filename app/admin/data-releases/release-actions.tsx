"use client";

import { useEffect, useRef } from "react";
import type { ChannelName, ChannelPointer } from "@/lib/releases";

export const CHANNELS: ChannelName[] = ["dev", "preview", "production"];
export const CHANNEL_LABELS = { dev: "Dev", preview: "Preview", production: "Production" };
export type Channels = Record<ChannelName, ChannelPointer>;
export type PointerAction = { kind: "publish" | "baseline" | "clear"; channel: ChannelName; releaseId: string; previous: string | null };
const colors = {
  dev: "border-sky-200 bg-sky-50 text-sky-800",
  preview: "border-violet-200 bg-violet-50 text-violet-800",
  production: "border-amber-200 bg-amber-50 text-amber-900",
};
const roles = { current: "Current", baseline: "Baseline", previous: "Previous" };
const descriptions = { current: "Current published dataset", baseline: "Dataset used for period comparison", previous: "Previous publication; not the comparison baseline" };

export function PointerTags({ releaseId, channels }: { releaseId: string; channels: Channels | null }) {
  return <div className="mt-2 flex max-w-sm flex-wrap gap-1.5 font-sans">
    {CHANNELS.flatMap((channel) => (Object.keys(roles) as (keyof typeof roles)[]).filter((role) => channels?.[channel][role]?.releaseId === releaseId).map((role) =>
      <span key={`${channel}-${role}`} title={`${CHANNEL_LABELS[channel]}: ${descriptions[role]}`}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-medium ${role === "previous" ? "border-slate-200 bg-slate-50 text-slate-500" : colors[channel]}`}>
        <span aria-hidden="true">🏷️</span>{CHANNEL_LABELS[channel]} · {roles[role]}
      </span>,
    ))}
  </div>;
}

export function ReleaseActions({ releaseId, channels, disabled, onPointerAction, onEdit, onDownload }: {
  releaseId: string; channels: Channels | null; disabled: boolean;
  onPointerAction: (action: PointerAction) => void; onEdit: () => void; onDownload: () => void;
}) {
  const isMock = releaseId === "mock-data";
  return <select aria-label={`Actions for ${releaseId}`} value="" disabled={disabled || !channels}
    className="w-28 cursor-pointer rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 focus:outline-2 focus:outline-sky-600 disabled:cursor-wait disabled:opacity-50"
    onChange={(event) => {
      const value = event.target.value;
      if (value === "edit") { onEdit(); return; }
      if (value === "download") { onDownload(); return; }
      const [kind, channel] = value.split(":") as [PointerAction["kind"], ChannelName];
      if (!CHANNELS.includes(channel) || !["publish", "baseline", "clear"].includes(kind)) return;
      onPointerAction({ kind, channel, releaseId, previous: channels?.[channel][kind === "publish" ? "current" : "baseline"]?.releaseId ?? null });
    }}>
    <option value="" disabled>Actions</option>
    {!isMock && <optgroup label="Dataset"><option value="edit">Edit display name</option><option value="download">Download JSON</option></optgroup>}
    <optgroup label="Publish">
      {CHANNELS.map((channel) => <option key={channel} value={`publish:${channel}`} disabled={channels?.[channel].current?.releaseId === releaseId}>
        {`Publish → ${CHANNEL_LABELS[channel]}${channels?.[channel].current?.releaseId === releaseId ? " · Already current" : ""}`}
      </option>)}
    </optgroup>
    {!isMock && <optgroup label="Comparison baseline">
      {CHANNELS.map((channel) => <option key={channel} value={`baseline:${channel}`} disabled={channels?.[channel].baseline?.releaseId === releaseId}>
        {`Set baseline → ${CHANNEL_LABELS[channel]}${channels?.[channel].baseline?.releaseId === releaseId ? " · Already baseline" : ""}`}
      </option>)}
    </optgroup>}
    {CHANNELS.some((channel) => channels?.[channel].baseline?.releaseId === releaseId) && <optgroup label="Clear baseline">
      {CHANNELS.filter((channel) => channels?.[channel].baseline?.releaseId === releaseId).map((channel) =>
        <option key={channel} value={`clear:${channel}`}>{`Clear ${CHANNEL_LABELS[channel]} baseline`}</option>,
      )}
    </optgroup>}
  </select>;
}

export function PointerConfirmation({ action, busy, error, onCancel, onConfirm }: {
  action: PointerAction; busy: boolean; error: string | null; onCancel: () => void; onConfirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const label = action.kind === "publish" ? "Publish dataset" : action.kind === "clear" ? "Clear baseline" : "Set baseline";
  return <dialog ref={dialog} aria-labelledby="pointer-confirm-title" aria-describedby="pointer-confirm-description"
    onCancel={(event) => { event.preventDefault(); if (!busy) onCancel(); }}
    className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 text-slate-900 shadow-2xl backdrop:bg-slate-950/40">
    <p className={`mb-3 inline-flex rounded-md border px-2 py-1 text-xs font-semibold ${colors[action.channel]}`}>{CHANNEL_LABELS[action.channel]}</p>
    <h2 id="pointer-confirm-title" className="text-lg font-semibold">{label}?</h2>
    <dl className="my-5 space-y-3 rounded-xl bg-slate-50 p-4 text-sm">
      <div><dt className="text-xs text-slate-500">From</dt><dd className="mt-1 break-all font-mono">{action.previous ?? "Not configured"}</dd></div>
      <div><dt className="text-xs text-slate-500">To</dt><dd className="mt-1 break-all font-mono">{action.kind === "clear" ? "Not configured" : action.releaseId}</dd></div>
    </dl>
    <p id="pointer-confirm-description" className="text-sm text-slate-600">{action.kind === "publish" ? "This replaces the current dataset. The comparison baseline stays unchanged." : action.kind === "clear" ? "Period comparisons will be unavailable until a baseline is selected. Current data stays unchanged." : "Period comparisons will use this dataset as their baseline. Current data stays unchanged."}</p>
    {action.channel === "production" && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm font-medium text-amber-900">This changes Production data shown to live users.</p>}
    {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
    <div className="mt-6 flex justify-end gap-3">
      <button type="button" autoFocus disabled={busy} onClick={onCancel} className="rounded-lg border border-slate-300 px-4 py-2 text-sm disabled:opacity-50">Cancel</button>
      <button type="button" disabled={busy} onClick={onConfirm} className={`rounded-lg px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${action.channel === "production" ? "bg-amber-700" : "bg-slate-900"}`}>{busy ? "Saving…" : "Confirm"}</button>
    </div>
  </dialog>;
}
