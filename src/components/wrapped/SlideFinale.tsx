import React from "react";
import { motion } from "motion/react";
import { ArrowRight, RotateCcw, Share2 } from "lucide-react";
import type { DisciplineMode } from "../../types/telemetry";
import {
  EFFORT_STOPS,
  stopsToCssGradient,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { RibbonScaleLegend, WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

const EFFORT_GRADIENT = stopsToCssGradient(EFFORT_STOPS);

interface SlideFinaleProps {
  data: WrappedInsightsData;
  mode: DisciplineMode;
  dateLabel: string;
  skipAuto: boolean;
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
  const thirdRow =
    data.routeHistory && !data.routeHistory.isRouteDebut
      ? { label: "This route", value: `${data.routeHistory.timesRunTotal}×` }
      : data.hr.hasHr && data.hr.maxHr != null
        ? { label: "Peak heart", value: `${data.hr.maxHr}` }
        : { label: "Outside", value: `${Math.round(data.airTempC)}°` };

  return (
    <div className="h-full w-full overflow-hidden px-7 sm:px-14 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2rem+env(safe-area-inset-bottom,0px))] flex flex-col items-center justify-center gap-6 sm:gap-8">
      {/* Minimal Spotify-Wrapped-style keepsake receipt — frameless, airy, 3 crisp rows */}
      <motion.div
        initial={{ opacity: 0, y: 20, scale: 0.96 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ ...WRAPPED_SPRING }}
        className="w-full max-w-sm flex flex-col items-center gap-5"
      >
        <div className="w-full h-[24vh] sm:h-[26vh] min-h-[155px] max-h-[210px]">
          <WrappedRouteMap
            segments={data.geometry.segments}
            isTrack={data.isTrack}
            metrics={data.metrics}
            colorMode="effort"
            variant="interactive"
            basemap="none"
            bgHex="#090909"
            cameraMotion="orbit"
            initialPitch={48}
            initialBearing={-16}
            fitPadding={{ top: 20, bottom: 20, left: 26, right: 26 }}
            className="border-0"
          />
        </div>

        <RibbonScaleLegend
          title="Effort"
          leftLabel="Easy"
          rightLabel="Hard"
          gradient={EFFORT_GRADIENT}
          tone="dark"
        />

        <div className="text-center">
          <p className="font-mono-tech text-[11px] font-bold uppercase tracking-[0.1em] text-white/45">
            {dateLabel}
          </p>
          <h2 className="mt-1 font-display font-extrabold text-3xl sm:text-4xl leading-none tracking-[-0.04em] text-white">
            {data.cleanTitle}
          </h2>
        </div>

        <div className="w-full flex flex-col gap-3 pt-4 border-t border-white/15">
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-sm font-medium text-white/55">Distance</span>
            <strong className="font-display text-2xl font-extrabold text-white tabular-nums leading-none">
              {data.distanceLabel}
            </strong>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-sm font-medium text-white/55">Cool-day pace</span>
            <strong className="font-display text-2xl font-extrabold text-[#d8ff4a] tabular-nums leading-none whitespace-nowrap">
              {data.effort.coolPaceLabel}
            </strong>
          </div>
          <div className="flex items-baseline justify-between gap-4">
            <span className="text-sm font-medium text-white/55">{thirdRow.label}</span>
            <strong className="font-display text-2xl font-extrabold text-[#ff5a1f] tabular-nums leading-none">
              {thirdRow.value}
            </strong>
          </div>
        </div>
      </motion.div>

      {/* Clean minimal actions */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4, delay: 0.16, ease: WRAPPED_EASE }}
        className="w-full max-w-sm flex flex-col gap-2.5"
      >
        <div className="grid grid-cols-2 gap-2.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShareCard();
            }}
            className="min-h-[46px] px-4 bg-[#f15007] text-[#090909] font-display text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-[#ff6521] transition-colors"
          >
            <Share2 className="w-4 h-4" strokeWidth={2.4} />
            <span>Share</span>
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenDashboard();
            }}
            className="min-h-[46px] px-4 bg-[#f5f2eb] text-[#090909] font-display text-sm font-extrabold inline-flex items-center justify-center gap-2 cursor-pointer hover:bg-white transition-colors"
          >
            <span>Dashboard</span>
            <ArrowRight className="w-4 h-4" strokeWidth={2.4} />
          </button>
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onReplay();
            }}
            className="min-h-[36px] text-white/55 hover:text-white font-mono-tech text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={2.2} />
            <span>Watch again</span>
          </button>

          <label
            onClick={(e) => e.stopPropagation()}
            className="inline-flex items-center gap-1.5 font-mono-tech text-[11px] text-white/45 hover:text-white/75 cursor-pointer select-none"
          >
            <input
              type="checkbox"
              checked={skipAuto}
              onChange={onToggleSkipAuto}
              className="accent-[#f15007] cursor-pointer"
            />
            <span>Don&apos;t auto-open</span>
          </label>
        </div>
      </motion.div>
    </div>
  );
};
