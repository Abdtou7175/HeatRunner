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
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-5 sm:px-8 sm:py-8 font-mono-tech"
      aria-label="True effort pace"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 border-b border-[var(--black-ink)] pb-3">
        <h2 className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[var(--black-ink)]">
          True effort {metricWord}
        </h2>
        <div className="text-[11px] sm:text-xs text-[var(--grey-dark)] tabular-nums">
          <strong className="text-[var(--black-ink)]">
            {simData.summary.mean_wbgt_c.toFixed(1)} °C
          </strong>{" "}
          perceived · {analysis.impactLabel}
        </div>
      </div>

      <div className="mt-4 sm:mt-5 grid grid-cols-2 gap-2.5 sm:gap-4 items-stretch">
        {/* Card 1: Current Route Pace / Speed */}
        <div className="border border-[var(--black-ink)] bg-[var(--grey-paper)]/55 p-3 sm:p-5 flex flex-col justify-between gap-2.5 sm:gap-4">
          <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-0.5 sm:gap-3">
            <span className="text-[11px] sm:text-xs text-[var(--grey-dark)]">
              Route {metricWord}
            </span>
            <span className="text-[10px] sm:text-[11px] text-[var(--grey-mid)] tabular-nums">
              {simData.summary.ta_mean_c.toFixed(0)}°C · {simData.summary.rh_mean_pct}% RH
            </span>
          </div>
          <div className="text-xl sm:text-3xl font-bold text-[var(--black-ink)] tabular-nums">
            {actualLabel}
          </div>
          <div className="pt-2 sm:pt-3 border-t border-dashed border-[var(--black-ink)]/25 text-[10px] sm:text-[11px] text-[var(--grey-dark)] tabular-nums">
            Airflow: {simData.summary.v_app_mean_ms.toFixed(1)} m/s
          </div>
        </div>

        {/* Card 2: Cool-Day Equivalent ("True Effort") */}
        <div className="border-[1.5px] border-[var(--black-ink)] bg-[var(--cream-tab)] p-3 sm:p-5 flex flex-col justify-between gap-2.5 sm:gap-4">
          <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-baseline sm:justify-between gap-0.5 sm:gap-x-3">
            <span className="text-[11px] sm:text-xs font-bold text-[var(--black-ink)]">
              Cool-day (12°C)
            </span>
            <span className="text-[10px] sm:text-xs font-bold text-[var(--orange-safety)] tabular-nums">
              {deltaDisplay}
            </span>
          </div>
          <div className="text-xl sm:text-3xl font-bold text-[var(--black-ink)] tabular-nums">
            {coolLabel}
          </div>
          <div className="pt-2 sm:pt-3 border-t border-dashed border-[var(--black-ink)]/25 text-[10px] sm:text-[11px] text-[var(--grey-dark)] leading-snug">
            <span className="sm:hidden">Crisp morning equivalent</span>
            <span className="hidden sm:inline">
              What this exact effort would clock on a crisp morning
            </span>
          </div>
        </div>
      </div>
    </section>
  );
};
