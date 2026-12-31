import React, { useEffect, useState } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatPaceOrSpeedValue } from "../../utils/heatInsights";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { useKineticNumber, WRAPPED_EASE } from "./WrappedUI";

interface SlideEffortProps {
  data: WrappedInsightsData;
  mode: DisciplineMode;
}

function formatSavedReadable(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} seconds faster`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (rem === 0) return `${m} min faster`;
  return `${m} min ${rem} sec faster`;
}

export const SlideEffort: React.FC<SlideEffortProps> = ({ data, mode }) => {
  const [revealStarted, setRevealStarted] = useState(false);
  const { effort } = data;
  const isCycling = mode === "cycling";
  const verb = isCycling ? "rode" : "ran";

  useEffect(() => {
    setRevealStarted(false);
    const t = window.setTimeout(() => setRevealStarted(true), 480);
    return () => window.clearTimeout(t);
  }, [effort.actualSpeedMs, effort.coolSpeedMs]);

  const animatedCoolSpeed = useKineticNumber(
    revealStarted ? effort.coolSpeedMs : effort.actualSpeedMs,
    1050,
    revealStarted,
    effort.actualSpeedMs
  );
  const displayPace =
    effort.isCoolConditions || !revealStarted
      ? effort.clockPaceLabel
      : formatPaceOrSpeedValue(animatedCoolSpeed, mode);

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.5rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-3xl mx-auto flex flex-col items-center text-center gap-5 sm:gap-7">
        {/* Quiet setup sentence */}
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: WRAPPED_EASE }}
          className="text-base sm:text-2xl font-medium text-white/75 max-w-xl leading-snug text-balance"
        >
          {effort.isCoolConditions ? (
            <>Ideal weather today — zero heat holding you back.</>
          ) : (
            <>
              You {verb}{" "}
              <span className="text-white font-bold tabular-nums">
                {effort.clockPaceLabel}
              </span>
              . In cool weather, that exact effort is
            </>
          )}
        </motion.p>

        {/* ONE giant hero kinetic reveal */}
        <motion.div
          initial={{ opacity: 0, scale: 0.94, y: 18 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{ duration: 0.55, delay: 0.14, ease: WRAPPED_EASE }}
          className="font-display font-extrabold text-[clamp(3.6rem,13vw,8.5rem)] leading-[0.88] tracking-[-0.045em] text-[#e4daad] tabular-nums"
        >
          {displayPace}
        </motion.div>

        {/* ONE memorable human punchline */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.55, ease: WRAPPED_EASE }}
          className="flex flex-col items-center gap-1.5"
        >
          {effort.isCoolConditions ? (
            <p className="font-mono-tech text-sm sm:text-base font-bold text-[#f8521e]">
              {data.airTempC}°C air · pure legs against the clock
            </p>
          ) : (
            <>
              <p className="font-display font-extrabold text-xl sm:text-3xl text-[#f8521e] tabular-nums">
                {effort.totalTimeSavedSec >= 10
                  ? formatSavedReadable(effort.totalTimeSavedSec)
                  : isCycling
                    ? `+${effort.heatDeltaKmh.toFixed(1)} km/h faster`
                    : `${effort.heatDeltaSecKm} s/km faster`}
              </p>
              <p className="text-sm sm:text-base font-medium text-white/60 max-w-md text-balance">
                That&apos;s how much {data.wbgtMeanC.toFixed(0)}°C heat left on the road over your{" "}
                {data.distanceLabel}.
              </p>
            </>
          )}
        </motion.div>
      </div>
    </div>
  );
};
