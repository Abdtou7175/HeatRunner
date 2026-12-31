import React from "react";
import { motion } from "motion/react";
import { formatElapsedTime } from "../../utils/heatInsights";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap } from "./WrappedRouteMap";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideIntroProps {
  data: WrappedInsightsData;
  dateLabel: string;
}

export const SlideIntro: React.FC<SlideIntroProps> = ({ data, dateLabel }) => {
  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 lg:px-16 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.2rem+env(safe-area-inset-bottom,0px))]">
      <div className="h-full w-full max-w-5xl mx-auto flex flex-col lg:grid lg:grid-cols-12 items-center justify-center gap-6 sm:gap-10 min-h-0">
        {/* Clean, frameless route trace drawing itself */}
        <motion.div
          initial={{ opacity: 0, scale: 0.96 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.6, ease: WRAPPED_EASE }}
          className="w-full max-w-[340px] sm:max-w-[440px] lg:max-w-none lg:col-span-6 h-[34vh] sm:h-[42vh] lg:h-[52vh] min-h-[160px]"
        >
          <WrappedRouteMap
            segments={data.geometry.segments}
            metrics={data.metrics}
            colorMode="effort"
            variant="card"
            replayKey={data.cleanTitle}
            className="bg-transparent"
          />
        </motion.div>

        {/* ONE iconic focal point: your run, your distance, one human line */}
        <div className="lg:col-span-6 flex flex-col items-center lg:items-start text-center lg:text-left gap-3 sm:gap-4">
          <motion.p
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="font-mono-tech text-xs font-semibold text-white/55 tracking-wide"
          >
            {dateLabel} · {data.cleanTitle}
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1, ease: WRAPPED_EASE }}
            className="flex flex-col items-center lg:items-start"
          >
            <h1 className="font-display font-extrabold text-[clamp(3.6rem,11vw,7.5rem)] leading-[0.88] tracking-[-0.045em] text-white tabular-nums">
              {data.distanceLabel}
            </h1>
            <p className="mt-2 font-mono-tech text-base sm:text-xl font-bold text-[#f8521e] tabular-nums">
              {formatElapsedTime(data.durationSec)} · {data.archetype.title}
            </p>
          </motion.div>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.22, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-medium text-white/75 max-w-md leading-relaxed text-balance"
          >
            {data.archetype.tagline}
          </motion.p>
        </div>
      </div>
    </div>
  );
};
