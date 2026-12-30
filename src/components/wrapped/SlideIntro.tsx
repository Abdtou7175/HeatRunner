import React from "react";
import { motion } from "motion/react";
import { ArrowRight } from "lucide-react";
import { formatElapsedTime } from "../../utils/heatInsights";
import {
  EFFORT_STOPS,
  stopsToCssGradient,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

interface SlideIntroProps {
  data: WrappedInsightsData;
  dateLabel: string;
  paused: boolean;
  onStart: () => void;
}

export const SlideIntro: React.FC<SlideIntroProps> = ({
  data,
  dateLabel,
  onStart,
}) => {
  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.9rem+env(safe-area-inset-bottom,0px))]">
      <div className="h-full w-full max-w-6xl mx-auto flex flex-col justify-between gap-2.5 sm:gap-4 min-h-0">
        {/* Top meta line */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] sm:text-xs font-mono-tech font-bold text-white/65"
        >
          <span>{dateLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate max-w-[230px] sm:max-w-md text-white/85">
            {data.cleanTitle}
          </span>
        </motion.div>

        {/* Responsive one-screen grid: fills available height with zero scrolling */}
        <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-12 gap-3 sm:gap-6 lg:gap-10 lg:items-center">
          {/* Headline + distance */}
          <div className="shrink-0 lg:col-span-6 flex flex-col gap-1.5 sm:gap-3">
            <motion.p
              initial={{ opacity: 0, x: -10 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.35, delay: 0.04, ease: WRAPPED_EASE }}
              className="font-mono-tech text-[11px] sm:text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]"
            >
              Run recap
            </motion.p>

            <motion.h1
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.08, ease: WRAPPED_EASE }}
              className="font-display font-extrabold text-[clamp(2rem,6.5vw,4.75rem)] leading-[0.92] tracking-[-0.04em] text-white uppercase text-balance"
            >
              {data.archetype.title}
            </motion.h1>

            <motion.p
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, delay: 0.16, ease: WRAPPED_EASE }}
              className="text-sm sm:text-base lg:text-lg font-medium text-white/80 max-w-md leading-snug line-clamp-2"
            >
              {data.archetype.tagline}
            </motion.p>

            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.22 }}
              className="mt-1 pt-2.5 sm:pt-3.5 border-t border-white/15 flex flex-wrap items-baseline gap-x-4 sm:gap-x-6 gap-y-1"
            >
              <span className="font-display font-extrabold text-3xl sm:text-5xl tracking-tight text-white tabular-nums leading-none">
                {data.distanceLabel}
              </span>
              <span className="font-mono-tech text-base sm:text-xl font-bold text-white/85 tabular-nums">
                {formatElapsedTime(data.durationSec)}
              </span>
              {data.eleGainM >= 15 && (
                <span className="font-mono-tech text-xs sm:text-base font-semibold text-white/60 tabular-nums">
                  +{data.eleGainM} m
                </span>
              )}
            </motion.div>
          </div>

          {/* Framed HeatRunner route card — flex-1 fills leftover height cleanly */}
          <motion.div
            initial={{ opacity: 0, y: 14, scale: 0.985 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.45, delay: 0.12, ease: WRAPPED_EASE }}
            className="flex-1 min-h-[120px] max-h-[340px] lg:max-h-[390px] lg:h-[min(56vh,390px)] lg:col-span-6 flex flex-col gap-1.5"
          >
            <div className="flex-1 min-h-0 w-full">
              <WrappedRouteMap
                segments={data.geometry.segments}
                metrics={data.metrics}
                colorMode="effort"
                variant="card"
                replayKey={data.cleanTitle}
              />
            </div>
            <div className="shrink-0 flex items-center justify-between gap-3 font-mono-tech text-[10px] sm:text-[11px] text-white/55">
              <span>Easy</span>
              <div
                className="h-1.5 flex-1 max-w-[160px]"
                style={{ background: stopsToCssGradient(EFFORT_STOPS) }}
              />
              <span>Hard</span>
            </div>
          </motion.div>
        </div>

        {/* Compact bottom weather strip + CTA */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.28, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 sm:gap-4 border-t border-white/15 pt-2.5 sm:pt-3.5"
        >
          <div className="flex items-center justify-between sm:justify-start gap-x-4 sm:gap-x-7 font-mono-tech text-white">
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                Air
              </span>
              <strong className="text-base sm:text-xl font-extrabold tabular-nums">
                {data.airTempC}°C
              </strong>
            </div>
            <div className="w-px h-6 bg-white/15" aria-hidden="true" />
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                Humidity
              </span>
              <strong className="text-base sm:text-xl font-extrabold tabular-nums">
                {data.rhPct}%
              </strong>
            </div>
            <div className="w-px h-6 bg-white/15" aria-hidden="true" />
            <div>
              <span className="block text-[10px] font-bold uppercase tracking-[0.08em] text-white/50">
                Wind
              </span>
              <strong className="text-base sm:text-xl font-extrabold tabular-nums">
                {data.windMeanMs.toFixed(1)} m/s {data.windCardinal}
              </strong>
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onStart();
            }}
            className="w-full sm:w-auto min-h-[42px] px-5 bg-[#f8521e] text-[#0a0b0d] font-display text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-[#ff6a38] transition-colors shrink-0"
          >
            <span>See your run</span>
            <ArrowRight className="w-4 h-4" strokeWidth={2.5} />
          </button>
        </motion.div>
      </div>
    </div>
  );
};
