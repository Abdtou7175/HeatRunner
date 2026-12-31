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

  const sourceLabel =
    report.source === "strava"
      ? `2Y Strava · ${report.runCount2y} runs`
      : report.source === "sample"
        ? "2Y Sample history"
        : "Current route";

  return (
    <section
      id="sec-race-predictions"
      className="col-span-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-6 sm:px-8 sm:py-7 font-mono-tech"
      aria-label="Predicted race times"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-2xl sm:text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          Predicted race times
        </h2>
        <span className="text-xs text-[var(--grey-mid)] tabular-nums">
          {sourceLabel} · Cool flat course
        </span>
      </div>

      <div className="pt-5 grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 items-stretch">
        {report.items.map((item) => (
          <div
            key={item.key}
            className="border border-[var(--black-ink)]/15 bg-[var(--white)] p-4 sm:p-5 flex flex-col justify-between gap-3"
          >
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[13px] sm:text-xs font-bold text-[var(--black-ink)]">
                {item.label}
              </span>
              <span className="text-[11px] text-[var(--grey-mid)] tabular-nums">
                {item.distanceLabel}
              </span>
            </div>

            <div className="font-display text-[30px] sm:text-[36px] font-extrabold tracking-tight text-[var(--black-ink)] tabular-nums leading-none">
              {item.formattedTime}
            </div>

            <div className="pt-2 border-t border-[var(--black-ink)]/10 flex items-baseline justify-between gap-2 text-xs text-[var(--grey-dark)] tabular-nums">
              <span>Target pace</span>
              <strong className="font-bold text-[var(--black-ink)]">
                {item.pacePerKmLabel}
              </strong>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
};
