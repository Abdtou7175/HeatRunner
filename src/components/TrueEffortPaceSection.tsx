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
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-6 sm:px-8 sm:py-7 font-mono-tech"
      aria-label="True effort pace"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          True effort {metricWord}
        </h2>
        <span className="text-xs text-[var(--grey-mid)] tabular-nums">
          <strong className="text-[var(--black-ink)]">
            {simData.summary.mean_wbgt_c.toFixed(1)}°C
          </strong>{" "}
          perceived · {analysis.impactLabel}
        </span>
      </div>

      <div className="pt-5 grid grid-cols-1 sm:grid-cols-2 gap-4 sm:gap-6 items-stretch">
        {/* Column 1: Current Route Pace / Speed */}
        <div className="border border-[var(--black-ink)]/15 bg-[var(--white)] p-5 flex flex-col justify-between gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="text-[13px] sm:text-xs font-bold text-[var(--grey-dark)]">
              Route {metricWord}
            </span>
            <span className="text-xs sm:text-[11px] text-[var(--grey-mid)] tabular-nums">
              {simData.summary.ta_mean_c.toFixed(0)}°C · {simData.summary.rh_mean_pct}% RH
            </span>
          </div>
          <div className="font-display text-[40px] sm:text-[42px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
            {actualLabel}
          </div>
          <span className="hidden sm:inline text-[11px] text-[var(--grey-mid)] tabular-nums">
            Airflow {simData.summary.v_app_mean_ms.toFixed(1)} m/s
          </span>
        </div>

        {/* Column 2: Cool-Day Equivalent ("True Effort") */}
        <div className="border border-[var(--black-ink)]/20 bg-[var(--cream-tab)]/75 p-5 flex flex-col justify-between gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
            <span className="text-[13px] sm:text-xs font-bold text-[var(--black-ink)]">
              Cool-day equivalent (12°C)
            </span>
            <span className="text-xs font-bold text-[var(--orange-safety)] tabular-nums">
              {deltaDisplay}
            </span>
          </div>
          <div className="font-display text-[40px] sm:text-[42px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
            {coolLabel}
          </div>
          <span className="hidden sm:inline text-[11px] text-[var(--grey-dark)]/80 leading-snug">
            What this exact effort would clock on a crisp morning
          </span>
        </div>
      </div>
    </section>
  );
};
