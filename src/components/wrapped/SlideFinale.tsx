import React from "react";
import { motion } from "motion/react";
import { ArrowRight, RotateCcw, Share2 } from "lucide-react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatElapsedTime } from "../../utils/heatInsights";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

interface SlideFinaleProps {
  data: WrappedInsightsData;
  mode: DisciplineMode;
  dateLabel: string;
  onShareCard: () => void;
  onOpenDashboard: () => void;
  onReplay: () => void;
}

export const SlideFinale: React.FC<SlideFinaleProps> = ({
  data,
  dateLabel,
  onShareCard,
  onOpenDashboard,
  onReplay,
}) => {
  const ctlDeltaStr = data.fitness
    ? Math.abs(data.fitness.ctlDelta) < 0.05
      ? "Steady"
      : `${data.fitness.ctlDelta >= 0 ? "+" : ""}${data.fitness.ctlDelta.toFixed(1)}`
    : null;

  const thirdStat = data.hr.hasHr && data.hr.maxHr != null
    ? { label: "Peak HR", value: `${data.hr.maxHr} bpm` }
    : ctlDeltaStr
      ? { label: "Fitness", value: ctlDeltaStr }
      : { label: "Time", value: formatElapsedTime(data.durationSec) };

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 pt-[calc(5rem+env(safe-area-inset-top,0px))] pb-[calc(1.6rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-4xl mx-auto flex flex-col items-center gap-5 sm:gap-7 min-h-0">
        {/* Clean keepsake poster card */}
        <motion.div
          initial={{ opacity: 0, y: 18, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING }}
          className="w-full flex flex-col md:grid md:grid-cols-12 border border-white/20 bg-[#0f1014] overflow-hidden"
        >
          <div className="h-[22vh] sm:h-[26vh] md:h-auto md:min-h-[280px] md:col-span-5 p-3 bg-[#0a0b0d]">
            <WrappedRouteMap
              segments={data.geometry.segments}
              metrics={data.metrics}
              colorMode="effort"
              variant="card"
              replayKey="finale"
            />
          </div>

          <div className="md:col-span-7 p-5 sm:p-8 flex flex-col justify-between gap-5 sm:gap-7 border-t md:border-t-0 md:border-l border-white/15">
            <div>
              <p className="font-mono-tech text-[11px] font-semibold text-white/50">
                {dateLabel} · {data.cleanTitle}
              </p>
              <h2 className="mt-1 font-display font-extrabold text-[clamp(1.85rem,4.5vw,3rem)] leading-[0.94] tracking-[-0.035em] text-white uppercase text-balance">
                {data.archetype.title}
              </h2>
            </div>

            <div className="grid grid-cols-3 gap-4 sm:gap-6 pt-4 border-t border-white/15">
              <div>
                <span className="block font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                  Distance
                </span>
                <strong className="mt-1 block font-display font-extrabold text-xl sm:text-3xl text-white tabular-nums leading-none">
                  {data.distanceLabel}
                </strong>
              </div>

              <div>
                <span className="block font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                  Cool pace
                </span>
                <strong className="mt-1 block font-display font-extrabold text-xl sm:text-3xl text-[#e4daad] tabular-nums leading-none">
                  {data.effort.coolPaceLabel}
                </strong>
              </div>

              <div>
                <span className="block font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                  {thirdStat.label}
                </span>
                <strong className="mt-1 block font-display font-extrabold text-xl sm:text-3xl text-[#f8521e] tabular-nums leading-none">
                  {thirdStat.value}
                </strong>
              </div>
            </div>
          </div>
        </motion.div>

        {/* Minimal finale actions */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.14, ease: WRAPPED_EASE }}
          className="w-full flex flex-col sm:flex-row items-center justify-center gap-3"
        >
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShareCard();
            }}
            className="w-full sm:w-auto min-h-[44px] px-6 bg-[#f8521e] text-[#090909] font-display text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-[#ff6a38] transition-colors"
          >
            <Share2 className="w-4 h-4" strokeWidth={2.4} />
            <span>Share card</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDashboard();
            }}
            className="w-full sm:w-auto min-h-[44px] px-6 bg-[#f5f5f3] text-[#090909] font-display text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-white transition-colors"
          >
            <span>Back to Dashboard</span>
            <ArrowRight className="w-4 h-4" strokeWidth={2.4} />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReplay();
            }}
            className="min-h-[40px] px-3 text-white/60 hover:text-white font-mono-tech text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={2.2} />
            <span>Watch again</span>
          </button>
        </motion.div>
      </div>
    </div>
  );
};
