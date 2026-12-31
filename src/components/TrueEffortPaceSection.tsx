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
    ? "No heat penalty"
    : mode === "cycling"
      ? `+${analysis.deltaKmh.toFixed(1)} km/h`
      : `${analysis.deltaSecPerKm} s/km faster`;

  return (
    <section
      id="sec-true-effort"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-5 sm:px-8 sm:py-6 font-mono-tech"
      aria-label="True effort pace"
    >
      <div className="flex items-baseline justify-between gap-4 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          True effort {metricWord}
        </h2>
        <span className="text-xs font-bold text-[var(--orange-safety)] tabular-nums whitespace-nowrap">
          {deltaDisplay}
        </span>
      </div>

      <div className="pt-4 sm:pt-5 grid grid-cols-2 divide-x divide-[var(--black-ink)]/12">
        {/* Column 1: Current Route Pace / Speed */}
        <div className="pr-4 sm:pr-8 flex flex-col justify-between gap-1.5">
          <span className="text-xs font-bold text-[var(--grey-mid)]">
            Route {metricWord}
          </span>
          <div className="font-display text-[28px] sm:text-[40px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none whitespace-nowrap">
            {actualLabel}
          </div>
        </div>

        {/* Column 2: Cool-Day Equivalent ("True Effort") */}
        <div className="pl-4 sm:pl-8 flex flex-col justify-between gap-1.5">
          <span className="text-xs font-bold text-[var(--black-ink)]">
            Cool equivalent
          </span>
          <div className="font-display text-[28px] sm:text-[40px] font-extrabold tracking-tight text-[var(--orange-safety)] tabular-nums leading-none whitespace-nowrap">
            {coolLabel}
          </div>
        </div>
      </div>
    </section>
  );
};
