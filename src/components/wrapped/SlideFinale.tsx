import React from "react";
import { motion } from "motion/react";
import { ArrowRight, RotateCcw, Share2 } from "lucide-react";
import { formatHourClock } from "../../utils/timezone";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

interface SlideFinaleProps {
  data: WrappedInsightsData;
  dateLabel: string;
  skipAuto: boolean;
  paused: boolean;
  onToggleSkipAuto: () => void;
  onShareCard: () => void;
  onOpenDashboard: () => void;
  onReplay: () => void;
}

export const SlideFinale: React.FC<SlideFinaleProps> = ({
  data,
  dateLabel,
  skipAuto,
  onToggleSkipAuto,
  onShareCard,
  onOpenDashboard,
  onReplay,
}) => {
  const accent = "#f8521e";
  const ctlDeltaStr = data.fitness
    ? Math.abs(data.fitness.ctlDelta) < 0.05
      ? "Steady"
      : `${data.fitness.ctlDelta >= 0 ? "+" : ""}${data.fitness.ctlDelta.toFixed(1)}`
    : null;

  const heroStats: Array<{ label: string; value: string }> = [
    { label: "Distance", value: data.distanceLabel },
    { label: "Felt like", value: data.effort.coolPaceLabel },
    {
      label: data.hr.hasHr ? "Avg HR" : "Heat load",
      value: data.hr.hasHr
        ? `${data.hr.avgHr} bpm`
        : `${data.wbgtMeanC.toFixed(1)}°C`,
    },
    {
      label: data.fitness ? "Fitness change" : "VO2 max",
      value:
        ctlDeltaStr ??
        (data.vo2.current != null
          ? data.vo2.current.toFixed(1)
          : `${data.wbgtPeakC.toFixed(0)}°C pk`),
    },
  ];

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.9rem+env(safe-area-inset-bottom,0px))]">
      <div className="h-full w-full max-w-5xl mx-auto flex flex-col justify-between gap-2.5 sm:gap-4 min-h-0">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0"
        >
          <p className="font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
            Run summary
          </p>
          <h2 className="mt-0.5 font-display font-extrabold text-[clamp(1.7rem,4.8vw,3.3rem)] leading-[0.95] tracking-[-0.03em] text-white uppercase text-balance">
            {data.archetype.title}
          </h2>
        </motion.div>

        {/* Poster Card matching ShareableCardSection design — flex-1 bounded cleanly */}
        <motion.div
          initial={{ opacity: 0, y: 16, scale: 0.985 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="flex-1 min-h-0 max-h-[410px] md:max-h-[340px] flex flex-col md:grid md:grid-cols-12 border-2 border-[#f5f5f3] bg-[#0f1013] overflow-hidden"
        >
          <div className="flex-1 min-h-[120px] md:col-span-5 md:h-full p-2.5 sm:p-3 bg-[#0a0b0d]">
            <WrappedRouteMap
              segments={data.geometry.segments}
              metrics={data.metrics}
              colorMode="effort"
              variant="card"
              replayKey="finale"
              className="border-white/10"
            />
          </div>

          <div className="shrink-0 md:col-span-7 p-3.5 sm:p-5 flex flex-col justify-between gap-2.5 sm:gap-4 border-t md:border-t-0 md:border-l border-white/15">
            <div className="flex items-center justify-between gap-3 font-mono-tech text-[10px] sm:text-[11px] font-bold text-white/55">
              <span className="truncate">{data.cleanTitle}</span>
              <span className="shrink-0">{dateLabel}</span>
            </div>

            <div className="grid grid-cols-2 gap-x-3 sm:gap-x-4 gap-y-2.5 sm:gap-y-4">
              {heroStats.map((st, idx) => (
                <div
                  key={st.label}
                  className={
                    idx === 1
                      ? "bg-[#e4daad] text-[#0a0b0d] px-2.5 py-2 sm:p-3 -m-0.5 sm:-m-1"
                      : ""
                  }
                >
                  <span
                    className={`block font-mono-tech text-[9px] sm:text-[10px] font-bold uppercase tracking-[0.08em] ${
                      idx === 1 ? "text-[#363636]" : "text-white/55"
                    }`}
                  >
                    {st.label}
                  </span>
                  <span
                    className={`mt-0.5 block font-display font-extrabold text-xl sm:text-3xl tabular-nums leading-none ${
                      idx === 1 ? "text-[#0a0b0d]" : "text-white"
                    }`}
                  >
                    {st.value}
                  </span>
                </div>
              ))}
            </div>

            {data.nextWindow && (
              <div className="pt-2 border-t border-white/15 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 font-mono-tech">
                <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.08em] text-white/55">
                  Next window
                </span>
                <span className="text-[11px] sm:text-sm font-extrabold text-white tabular-nums">
                  {data.nextWindow.daypart} {formatHourClock(data.nextWindow.hour)} ·{" "}
                  <span style={{ color: accent }}>{data.nextWindow.headline}</span>
                </span>
              </div>
            )}
          </div>
        </motion.div>

        {/* Compact CTAs */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.18, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-2"
        >
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onShareCard();
              }}
              className="min-h-[42px] sm:min-h-[46px] px-4 bg-[#f8521e] text-[#090909] font-display text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer hover:bg-[#ff6a38] transition-colors"
            >
              <Share2 className="w-4 h-4 shrink-0" strokeWidth={2.4} />
              <span>Share card</span>
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDashboard();
              }}
              className="min-h-[42px] sm:min-h-[46px] px-4 bg-[#f5f5f3] text-[#090909] font-display text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 cursor-pointer hover:bg-white transition-colors"
            >
              <span>Dashboard</span>
              <ArrowRight className="w-4 h-4 shrink-0" strokeWidth={2.4} />
            </button>

            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onReplay();
              }}
              className="col-span-2 sm:col-span-1 min-h-[38px] sm:min-h-[46px] px-4 border border-white/25 text-white font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.06em] inline-flex items-center justify-center gap-1.5 cursor-pointer hover:bg-white/10 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5 shrink-0" strokeWidth={2.4} />
              <span>Watch again</span>
            </button>
          </div>

          <label className="inline-flex items-center gap-2 self-center sm:self-end font-mono-tech text-[10px] sm:text-[11px] font-semibold text-white/55 hover:text-white/85 cursor-pointer">
            <input
              type="checkbox"
              checked={skipAuto}
              onChange={(e) => {
                e.stopPropagation();
                onToggleSkipAuto();
              }}
              className="accent-[#f8521e] w-3.5 h-3.5 cursor-pointer"
            />
            <span>Skip auto-play on load</span>
          </label>
        </motion.div>
      </div>
    </div>
  );
};
