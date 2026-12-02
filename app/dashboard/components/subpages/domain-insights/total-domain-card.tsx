"use client";

import { useMemo, useRef, useEffect } from "react";
import dynamic from "next/dynamic";
import Highcharts from "highcharts";

import type { Domain } from "../../types";
import { DashboardCard } from "../../ui/dashboard-card";
import { KeyTakeaway, KEY_TAKEAWAY_SUPPRESSED } from "../../ui/key-takeaway";
import { useWidgetData } from "../../copilot/copilot-context";
import { buildTotalDomainChart } from "./config";

const HighchartsReact = dynamic(() => import("highcharts-react-official"), {
  ssr: false,
  loading: () => <div className="h-full w-full animate-pulse bg-slate-50" />,
});

interface TotalDomainCardProps {
  domains: Domain[];
  baselineDomains: Domain[] | null;
  baselineLabel?: string;
  reportingPeriodId?: string;
  /** Admin-configured display name per internal reporting-period code (see
   *  lib/releases.ts `getReportPeriodDisplayMap`) — covers every period, not
   *  just the current one, so historical bars/tooltips are labeled too. */
  periodLabels?: Record<string, string>;
}

export function TotalDomainCard({ domains, baselineDomains, baselineLabel, reportingPeriodId, periodLabels = {} }: TotalDomainCardProps) {
  // Chart instance ref + ResizeObserver: highcharts-react-official only
  // sizes the chart once at mount time from the container's clientHeight,
  // which can be 0/stale if the flex/grid layout hasn't finished resolving
  // yet (especially right after the dynamic-imported component swaps in).
  // Explicitly reflowing on every container resize keeps the chart in sync
  // with its actual box size instead of getting stuck at Highcharts' default
  // fallback size.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chartCompRef = useRef<any>(null);
  const chartWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = chartWrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const chart = chartCompRef.current?.chart;
      if (!chart || !chart.container) return;
      try {
        chart.tooltip?.hide(0);
        chart.reflow();
      } catch {
        // Highcharts can throw internally if a resize races with an
        // in-flight tooltip animation (e.g. rapid container resize when
        // the card's expand modal opens/closes) — safe to ignore.
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Current rpt. period = the latest one actually present in the data —
  // derived from the release's own reportingPeriodId rather than a
  // hardcoded constant, so this automatically tracks whatever release is
  // published to the active channel.
  const currentRptPeriod = useMemo(() => {
    if (reportingPeriodId) return reportingPeriodId;
    const keys = [...new Set(domains.map((d) => d.reportingPeriodId))].sort();
    return keys[keys.length - 1] ?? "";
  }, [domains, reportingPeriodId]);

  const { count, pctChange, noPriorData, options } = useMemo(
    () => buildTotalDomainChart(domains, currentRptPeriod, periodLabels, baselineDomains, baselineLabel),
    [domains, currentRptPeriod, periodLabels, baselineDomains, baselineLabel],
  );

  useWidgetData(
    "domain-total",
    [
      { label: "Baseline domains (same filter)", value: baselineDomains?.length ?? "n/a" },
      { label: "Total Domains (current period)", value: count },
      { label: "Live", value: domains.filter((d) => d.isLive).length },
      {
        label: "Change vs configured baseline",
        value: pctChange !== null ? `${pctChange}%` : "n/a",
      },
    ],
    "Bar chart of total seller domains detected, one bar per reporting period (x-axis), with a second 'Live' bar series showing how many of those were still active. " +
      "Data source: the published data release's domain records, counted by reportingPeriodId after applying the page's category filter. " +
      "The % change compares the current release with the explicitly configured baseline under the same category filter; n/a means missing comparison data or a zero baseline count.",
  );

  const isUp = pctChange !== null && pctChange >= 0;
  const changeLabel =
    pctChange !== null ? `${isUp ? "▲" : "▼"} ${Math.abs(pctChange)}%` : "—%";
  const badgeClass =
    pctChange === null
      ? "text-slate-400 bg-slate-100"
      : isUp
        ? "text-emerald-600 bg-emerald-50"
        : "text-rose-600 bg-rose-50";

  return (
    <DashboardCard
      title="Total Domain"
      className="h-full overflow-hidden"
      note={
        noPriorData ? (
          <span className="text-[10px] text-slate-400"></span>
        ) : KEY_TAKEAWAY_SUPPRESSED ? undefined : (
          <KeyTakeaway>
            Domain count is growing faster than the takedown rate. (example data)
          </KeyTakeaway>
        )
      }
    >
      <div className="flex h-full flex-col">
        <div className="flex items-baseline gap-2 mb-0.5">
          <span className="text-3xl font-bold text-slate-800">{count}</span>
          <span className={`text-xs font-semibold px-1.5 py-0.5 rounded ${badgeClass}`}>
            {changeLabel}
          </span>
        </div>
        {noPriorData ? null : (
          <p className="text-xs text-slate-400 mb-2">vs baseline · {baselineLabel}</p>
        )}
        <div ref={chartWrapRef} className="-mx-4 min-h-0 flex-1 relative">
          <HighchartsReact
            ref={chartCompRef}
            highcharts={Highcharts}
            options={options}
            containerProps={{ style: { position: "absolute", inset: 0 } }}
          />
        </div>
      </div>
    </DashboardCard>
  );
}
