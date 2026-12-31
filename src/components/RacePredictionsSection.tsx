import React, { useMemo } from "react";
import type {
  DisciplineMode,
  HeatAcclimatizationReport,
  RouteSegment,
  SimulateResponse,
} from "../types/telemetry";
import { computeRacePredictions } from "../utils/racePredictions";

interface RacePredictionsSectionProps {
  acclimReport: HeatAcclimatizationReport | null;
  mode: DisciplineMode;
  simData: SimulateResponse | null;
  segments: RouteSegment[];
  dateIso: string;
  targetSpeedMs: number;
  activeStravaActivityId: string | null;
}

export const RacePredictionsSection: React.FC<RacePredictionsSectionProps> = ({
  acclimReport,
  mode,
  simData,
  segments,
  dateIso,
  targetSpeedMs,
  activeStravaActivityId,
}) => {
  const report = useMemo(() => {
    if (mode !== "running") return null;

    let distanceM = 0;
    for (const s of segments) {
      distanceM += s.dist_m || 0;
    }
    const effectiveSpeed = simData?.summary.mean_speed_ms || targetSpeedMs || 3.0;
    const durationSec =
      simData?.summary.est_duration_min && simData.summary.est_duration_min > 0
        ? simData.summary.est_duration_min * 60
        : distanceM / Math.max(0.5, effectiveSpeed);

    return computeRacePredictions({
      acclimReport,
      mode,
      scope: "dashboard",
      activeRun: simData
        ? {
            simData,
            distanceM,
            durationSec,
            avgHr: simData.summary.hr_mean_bpm ?? null,
            dateIso,
            targetSpeedMs,
            activeStravaActivityId,
          }
        : null,
    });
  }, [acclimReport, mode, simData, segments, dateIso, targetSpeedMs, activeStravaActivityId]);

  if (!report || mode !== "running") return null;

  return (
    <section
      id="sec-race-predictions"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-5 sm:px-8 sm:py-6 font-mono-tech"
      aria-label="Predicted race times"
    >
      <div className="flex items-baseline justify-between gap-4 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          Predicted race times
        </h2>
        <span className="hidden sm:inline text-xs text-[var(--grey-mid)]">
          Cool flat course
        </span>
      </div>

      {/* Mobile: clean 4-row ledger (zero wrapped labels) · Desktop: unboxed 4-column strip */}
      <div className="divide-y divide-[var(--black-ink)]/12 md:divide-y-0 md:divide-x md:grid md:grid-cols-4 md:pt-5">
        {report.items.map((item, idx) => (
          <div
            key={item.key}
            className={`py-3.5 md:py-0 flex items-center justify-between gap-4 md:flex-col md:items-start md:justify-between md:gap-2.5 ${
              idx > 0 ? "md:pl-6" : ""
            } ${idx < report.items.length - 1 ? "md:pr-6" : ""}`}
          >
            <div className="flex flex-col md:gap-0.5 min-w-0">
              <span className="font-display text-base sm:text-sm font-extrabold tracking-tight text-[var(--black-ink)] whitespace-nowrap">
                {item.label}
              </span>
              <span className="text-xs text-[var(--grey-mid)] tabular-nums whitespace-nowrap md:hidden">
                {item.pacePerKmLabel}
              </span>
            </div>

            <div className="font-display text-[28px] sm:text-[34px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none whitespace-nowrap">
              {item.formattedTime}
            </div>

            <span className="hidden md:inline text-xs text-[var(--grey-mid)] tabular-nums whitespace-nowrap">
              {item.pacePerKmLabel}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
};
