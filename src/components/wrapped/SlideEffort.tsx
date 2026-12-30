import React, { useEffect, useState } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import {
  stopsToCssGradient,
  WBGT_STOPS,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

interface SlideEffortProps {
  data: WrappedInsightsData;
  mode: DisciplineMode;
  paused: boolean;
  onInteractChange: (interacting: boolean) => void;
}

type BreakdownTab = "heat" | "wind" | "grade";

export const SlideEffort: React.FC<SlideEffortProps> = ({
  data,
  mode,
}) => {
  const [revealedCool, setRevealedCool] = useState(false);
  const [activeTab, setActiveTab] = useState<BreakdownTab>("heat");
  const { effort } = data;
  const isCycling = mode === "cycling";
  const metricWord = isCycling ? "speed" : "pace";

  useEffect(() => {
    const t = window.setTimeout(() => setRevealedCool(true), 450);
    return () => window.clearTimeout(t);
  }, []);

  const taxHeadline = effort.isCoolConditions
    ? `Great ${data.wbgtMeanC.toFixed(1)}°C running weather today`
    : isCycling
      ? `Heat slowed you down by ${effort.heatDeltaKmh.toFixed(1)} km/h`
      : `Heat cost you ${effort.heatDeltaSecKm} s/km today`;

  const tabContent: Record<
    BreakdownTab,
    { label: string; stat: string; detail: string }
  > = {
    heat: {
      label: "Heat",
      stat: effort.isCoolConditions ? "0%" : `-${effort.penaltyPct.toFixed(1)}%`,
      detail: effort.heatLine,
    },
    wind: {
      label: "Wind",
      stat: isCycling
        ? `${data.windMeanMs.toFixed(1)} m/s`
        : effort.windSecKm === 0
          ? "Calm"
          : effort.windSecKm > 0
            ? `+${effort.windSecKm} s/km`
            : `${effort.windSecKm} s/km`,
      detail: effort.windLine,
    },
    grade: {
      label: "Hills",
      stat: isCycling
        ? `+${data.eleGainM} m`
        : effort.gradeSecKm > 0
          ? `+${effort.gradeSecKm} s/km`
          : `+${data.eleGainM} m`,
      detail: effort.gradeLine,
    },
  };

  const currentDetail = tabContent[activeTab];

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))]">
      <div className="h-full w-full max-w-5xl mx-auto flex flex-col justify-between gap-3 sm:gap-6 min-h-0">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-1.5"
        >
          <p className="font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.14em] text-[#f59e0b]">
            {metricWord === "pace"
              ? "What the weather cost you"
              : "How weather affected your ride"}
          </p>
          <h2 className="font-display font-extrabold text-[clamp(1.7rem,5vw,3.4rem)] leading-[0.98] tracking-[-0.03em] text-white max-w-3xl text-balance">
            {taxHeadline}
          </h2>
        </motion.div>

        {/* Side-by-side comparison cards even on mobile so both read instantly in one glance */}
        <div className="flex-1 min-h-0 flex items-center">
          <div className="w-full grid grid-cols-2 gap-2.5 sm:gap-6 items-stretch">
            <motion.div
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.38, delay: 0.08, ease: WRAPPED_EASE }}
              className="border border-[#2f3033] bg-[#141519] p-3.5 sm:p-7 flex flex-col justify-between gap-3 sm:gap-5 min-h-[140px] sm:min-h-[200px]"
            >
              <span className="font-mono-tech text-[10px] sm:text-xs font-bold uppercase tracking-[0.08em] text-white/55">
                Your {metricWord}
              </span>
              <span className="font-display font-extrabold text-[clamp(1.75rem,6vw,4.3rem)] leading-none tracking-tight text-white tabular-nums">
                {effort.clockPaceLabel}
              </span>
              <span className="font-mono-tech text-[10px] sm:text-sm font-semibold text-white/60 tabular-nums leading-snug">
                {data.airTempC}°C air · feels {data.wbgtMeanC.toFixed(1)}°C
              </span>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 16, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: revealedCool ? 1 : 0.99 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.18 }}
              className="border-2 border-[#f8521e] bg-[#e4daad] text-[#090909] p-3.5 sm:p-7 flex flex-col justify-between gap-3 sm:gap-5 min-h-[140px] sm:min-h-[200px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-mono-tech text-[10px] sm:text-xs font-bold uppercase tracking-[0.08em] text-[#363636]">
                  Cool weather
                </span>
                {!effort.isCoolConditions && (
                  <span className="font-mono-tech text-[10px] sm:text-xs font-extrabold text-[#c23b08] tabular-nums">
                    {isCycling
                      ? `+${effort.heatDeltaKmh.toFixed(1)} km/h`
                      : `-${effort.heatDeltaSecKm} s/km`}
                  </span>
                )}
              </div>
              <motion.span
                key={revealedCool ? "cool" : "clock"}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.28, ease: WRAPPED_EASE }}
                className="font-display font-extrabold text-[clamp(1.75rem,6vw,4.3rem)] leading-none tracking-tight text-[#090909] tabular-nums"
              >
                {revealedCool ? effort.coolPaceLabel : effort.clockPaceLabel}
              </motion.span>
              <span className="font-mono-tech text-[10px] sm:text-sm font-bold text-[#363636] leading-snug line-clamp-2">
                {effort.impactLabel}
              </span>
            </motion.div>
          </div>
        </div>

        {/* Bottom breakdown selector + explanation + thermal scale */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.26, ease: WRAPPED_EASE }}
          className="shrink-0 border-t border-white/15 pt-3 flex flex-col gap-2.5 sm:gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div
              className="inline-flex border border-[#2f3033] bg-[#141519]"
              role="tablist"
              aria-label="Weather breakdown"
            >
              {(["heat", "wind", "grade"] as BreakdownTab[]).map((tab) => {
                const active = activeTab === tab;
                return (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveTab(tab);
                    }}
                    className={`min-h-[34px] px-3 sm:px-4 font-mono-tech text-[11px] sm:text-xs font-extrabold uppercase tracking-[0.06em] cursor-pointer transition-colors ${
                      active
                        ? "bg-[#f8521e] text-[#090909]"
                        : "text-white/75 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    {tabContent[tab].label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 font-mono-tech text-[10px] sm:text-[11px] text-white/55">
              <span>Cool</span>
              <div
                className="h-2 w-20 sm:w-36 border border-white/20"
                style={{ background: stopsToCssGradient(WBGT_STOPS) }}
              />
              <span>Hot</span>
            </div>
          </div>

          <div className="flex items-baseline justify-between gap-4">
            <p className="text-xs sm:text-base font-medium text-white/85 leading-snug max-w-2xl line-clamp-2">
              {currentDetail.detail}
            </p>
            <span className="font-mono-tech text-lg sm:text-2xl font-extrabold text-[#e4daad] tabular-nums shrink-0">
              {currentDetail.stat}
            </span>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
