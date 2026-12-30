import React, { useState } from "react";
import { motion } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import {
  EFFORT_STOPS,
  HR_STOPS,
  PACE_STOPS,
  stopsToCssGradient,
  WIND_STOPS,
  type WrappedColorMode,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideRouteMomentProps {
  data: WrappedInsightsData;
  mode: DisciplineMode;
  paused: boolean;
  onInteractChange: (interacting: boolean) => void;
}

const LAYER_RAMPS: Record<
  WrappedColorMode,
  { low: string; high: string; gradient: string }
> = {
  effort: { low: "Easy", high: "Max", gradient: stopsToCssGradient(EFFORT_STOPS) },
  pace: { low: "Steady", high: "Fast", gradient: stopsToCssGradient(PACE_STOPS) },
  hr: { low: "Low HR", high: "Peak HR", gradient: stopsToCssGradient(HR_STOPS) },
  wind: { low: "Tailwind", high: "Headwind", gradient: stopsToCssGradient(WIND_STOPS) },
  wbgt: { low: "Cool", high: "Hot", gradient: stopsToCssGradient(EFFORT_STOPS) },
};

export const SlideRouteMoment: React.FC<SlideRouteMomentProps> = ({
  data,
  mode,
  paused,
  onInteractChange,
}) => {
  const [layer, setLayer] = useState<WrappedColorMode>("effort");
  const { definingStretch, metrics } = data;

  const layers: Array<{
    id: WrappedColorMode;
    label: string;
    disabled?: boolean;
  }> = [
    { id: "effort", label: "Effort" },
    { id: "pace", label: mode === "cycling" ? "Speed" : "Pace" },
    { id: "hr", label: "HR", disabled: !metrics.hasHr },
    { id: "wind", label: "Wind" },
  ];

  const activeRamp = LAYER_RAMPS[layer];

  return (
    <div className="h-full w-full overflow-hidden flex flex-col gap-2 sm:gap-3 px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.9rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto">
      {/* Header + layer switcher */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: WRAPPED_EASE }}
        className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 shrink-0"
      >
        <div>
          <p className="font-mono-tech text-[11px] font-bold uppercase tracking-[0.14em] text-[#f8521e]">
            Your route in 3D
          </p>
          <h2 className="mt-0.5 font-display font-extrabold text-[clamp(1.35rem,3.8vw,2.45rem)] leading-[1.0] tracking-[-0.03em] text-white">
            {definingStretch.title} · {definingStretch.kmRange}
          </h2>
        </div>

        <div
          className="inline-flex border border-[#2f3033] bg-[#141519] self-start sm:self-auto"
          role="radiogroup"
          aria-label="Map color layer"
        >
          {layers.map((opt) => {
            const active = layer === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={opt.disabled}
                onClick={(e) => {
                  e.stopPropagation();
                  setLayer(opt.id);
                }}
                className={`min-h-[34px] px-3 sm:px-3.5 font-mono-tech text-[11px] sm:text-xs font-bold cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed transition-colors ${
                  active
                    ? "bg-[#f8521e] text-[#090909]"
                    : "text-white/75 hover:text-white hover:bg-white/10"
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </motion.div>

      {/* Real MapLibre GL 3D dark map */}
      <motion.div
        initial={{ opacity: 0, scale: 0.985 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.45, delay: 0.08, ease: WRAPPED_EASE }}
        className="relative flex-1 min-h-0 w-full"
      >
        <WrappedRouteMap
          segments={data.geometry.segments}
          metrics={metrics}
          colorMode={layer}
          variant="interactive"
          highlightRange={[definingStretch.startIdx, definingStretch.endIdx]}
          pinIdx={definingStretch.midIdx}
          paused={paused}
        />
      </motion.div>

      {/* Bottom defining stat bar + exact HeatRunner color ramp */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, delay: 0.14, ease: WRAPPED_EASE }}
        className="shrink-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-white/15 pt-2.5"
      >
        <div className="truncate">
          <span className="font-display font-extrabold text-lg sm:text-2xl text-white tabular-nums leading-none">
            {definingStretch.stat}
          </span>
          <span className="ml-2.5 font-mono-tech text-[11px] sm:text-xs text-white/65">
            {definingStretch.subtitle}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-white/55">
            {activeRamp.low}
          </span>
          <div
            className="h-2 w-24 sm:w-36 border border-white/20"
            style={{ background: activeRamp.gradient }}
          />
          <span className="font-mono-tech text-[10px] uppercase tracking-[0.08em] text-white/55">
            {activeRamp.high}
          </span>
        </div>
      </motion.div>
    </div>
  );
};
