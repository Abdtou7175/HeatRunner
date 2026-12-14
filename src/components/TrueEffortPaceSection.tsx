import React, { useMemo } from "react";
import type { DisciplineMode, SimulateResponse } from "../types/telemetry";
import {
  computeHeatPaceAnalysis,
  formatPaceOrSpeedValue,
} from "../utils/heatInsights";

interface TrueEffortPaceSectionProps {
  simData: SimulateResponse | null;
  targetSpeedMs: number;
  mode: DisciplineMode;
}

export const TrueEffortPaceSection: React.FC<TrueEffortPaceSectionProps> = ({
  simData,
  targetSpeedMs,
  mode,
}) => {
  const analysis = useMemo(() => {
    if (!simData) return null;
    const effectiveSpeed = simData.summary.mean_speed_ms || targetSpeedMs;
    return computeHeatPaceAnalysis(simData.summary, effectiveSpeed, mode);
  }, [simData, targetSpeedMs, mode]);

  if (!simData || !analysis) {
    return null;
  }

  const metricWord = mode === "cycling" ? "speed" : "pace";
  const actualLabel = formatPaceOrSpeedValue(analysis.actualSpeedMs, mode);
  const coolLabel = formatPaceOrSpeedValue(analysis.coolEquivalentSpeedMs, mode);

  const deltaDisplay = analysis.isCoolConditions
    ? "Minimal heat penalty"
    : mode === "cycling"
      ? `+${analysis.deltaKmh.toFixed(1)} km/h effort`
      : `${analysis.deltaSecPerKm} sec/km faster feel`;

  return (
    <section
      id="sec-true-effort"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-6 py-7 sm:px-8 sm:py-8 font-mono-tech"
      aria-label="True effort pace"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-[var(--black-ink)] pb-3.5">
        <h2 className="font-display text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
          True effort {metricWord}
        </h2>
        <div className="text-xs text-[var(--grey-dark)] tabular-nums">
          Conditions:{" "}
          <strong className="text-[var(--black-ink)]">
            {simData.summary.mean_wbgt_c.toFixed(1)} °C
          </strong>{" "}
          perceived · {analysis.impactLabel}
        </div>
      </div>

      <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4 items-stretch">
        {/* Card 1: Current Route Pace / Speed */}
        <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/55 p-5 flex flex-col justify-between gap-4">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-xs text-[var(--grey-dark)]">
              Your route {metricWord}
            </span>
            <span className="text-[11px] text-[var(--grey-mid)] tabular-nums">
              {simData.summary.ta_mean_c.toFixed(0)}°C air · {simData.summary.rh_mean_pct}% RH
            </span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-[var(--black-ink)] tabular-nums">
            {actualLabel}
          </div>
          <div className="pt-3 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)] tabular-nums">
            Mean airflow: {simData.summary.v_app_mean_ms.toFixed(1)} m/s
          </div>
        </div>

        {/* Card 2: Cool-Day Equivalent ("True Effort") */}
        <div className="border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] p-5 flex flex-col justify-between gap-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <span className="text-xs font-bold text-[var(--black-ink)]">
              Cool-day equivalent (12 °C)
            </span>
            <span className="text-xs font-bold text-[var(--orange-safety)] tabular-nums">
              {deltaDisplay}
            </span>
          </div>
          <div className="text-2xl sm:text-3xl font-bold text-[var(--black-ink)] tabular-nums">
            {coolLabel}
          </div>
          <div className="pt-3 border-t border-dashed border-[var(--black-ink)]/25 text-[11px] text-[var(--grey-dark)]">
            What this exact effort would clock on a crisp morning
          </div>
        </div>
      </div>
    </section>
  );
};
