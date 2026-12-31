import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { formatElapsedTime } from "../../utils/heatInsights";
import { applyUnrollGeometry } from "../../utils/routeGeometry";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WrappedRouteMap, type WrappedFocusCamera } from "./WrappedRouteMap";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

const EMPTY_MARKERS: never[] = [];

const CARDINAL_WORDS: Record<string, string> = {
  N: "north",
  NE: "northeast",
  E: "east",
  SE: "southeast",
  S: "south",
  SW: "southwest",
  W: "west",
  NW: "northwest",
};

/* 1. LIVE 3D RUN FLYTHROUGH — Deep Ink #090909 */
export const Slide3DRun: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const timeRef = useRef<HTMLHeadingElement | null>(null);
  const totalSec = data.durationSec;

  const handleProgress = useCallback(
    (frac: number) => {
      if (!timeRef.current) return;
      timeRef.current.textContent = formatElapsedTime(Math.round(totalSec * frac));
    },
    [totalSec]
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#090909]">
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={data.isTrack}
        metrics={data.metrics}
        colorMode="effort"
        variant="interactive"
        basemap="none"
        bgHex="#090909"
        cameraMotion="run3d"
        run3dDurationSec={4.6}
        onRun3dProgress={handleProgress}
        initialPitch={60}
        initialBearing={-14}
        fitPadding={{ top: 96, bottom: 205, left: 44, right: 44 }}
        markers={EMPTY_MARKERS}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(9,9,9,0.96) 28%, rgba(9,9,9,0.5) 68%, rgba(9,9,9,0) 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-1.5">
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/70"
          >
            Your route in 3D
          </motion.p>

          <h2
            ref={timeRef}
            className="font-display font-extrabold text-[clamp(3.8rem,17vw,9rem)] leading-[0.84] tracking-[-0.05em] text-[#ff5a1f] tabular-nums"
          >
            {formatElapsedTime(0)}
          </h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.2, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/85"
          >
            Every turn and surge.
          </motion.p>
        </div>
      </div>
    </div>
  );
};

/* 2. 3D UNROLL — Carbon #0a0b0e */
export const SlideUnroll: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const { geometry, metrics } = data;
  const segs = geometry.segments;
  const n = segs.length;

  const [isUnrolled, setIsUnrolled] = useState(false);
  const [zoomPeak, setZoomPeak] = useState(false);

  const unrolledGeometry = useMemo(() => {
    try {
      return applyUnrollGeometry(geometry, true);
    } catch {
      return null;
    }
  }, [geometry]);

  useEffect(() => {
    if (!unrolledGeometry) return;
    const t1 = window.setTimeout(() => setIsUnrolled(true), 420);
    const t2 = window.setTimeout(() => setZoomPeak(true), 2100);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [unrolledGeometry]);

  const peakRange = useMemo<[number, number]>(() => {
    const half = Math.max(4, Math.floor(n * 0.16));
    const lo = Math.max(0, metrics.peakEffortIdx - half);
    const hi = Math.min(Math.max(0, n - 1), metrics.peakEffortIdx + half);
    return [lo, hi];
  }, [n, metrics.peakEffortIdx]);

  const focusCamera = useMemo<WrappedFocusCamera | null>(() => {
    if (!isUnrolled || !zoomPeak) return null;
    return {
      range: peakRange,
      pitch: 56,
      bearing: 0,
      padding: { top: 100, bottom: 205, left: 48, right: 48 },
      maxZoom: 15.2,
      duration: 1100,
      key: "unroll-peak-focus",
    };
  }, [isUnrolled, zoomPeak, peakRange]);

  const peakSeg = segs[metrics.peakEffortIdx];
  const peakKm = ((peakSeg?.cumDistM ?? 0) / 1000).toFixed(1);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0a0b0e]">
      <WrappedRouteMap
        segments={segs}
        unrollSegments={unrolledGeometry?.segments ?? null}
        unrolled={isUnrolled}
        isTrack={data.isTrack}
        metrics={metrics}
        colorMode="effort"
        variant="interactive"
        basemap="none"
        bgHex="#0a0b0e"
        initialPitch={50}
        initialBearing={-12}
        fitPadding={{ top: 96, bottom: 205, left: 40, right: 40 }}
        markers={EMPTY_MARKERS}
        focusCamera={focusCamera}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(10,11,14,0.96) 28%, rgba(10,11,14,0.5) 68%, rgba(10,11,14,0) 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-1.5">
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/70"
          >
            Your route, unrolled
          </motion.p>

          <motion.h2
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
            className="font-display font-extrabold text-[clamp(3.6rem,16vw,8.5rem)] leading-[0.84] tracking-[-0.05em] text-[#e4daad] tabular-nums"
          >
            km {peakKm}
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.2, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/85"
          >
            Where you pushed the hardest.
          </motion.p>
        </div>
      </div>
    </div>
  );
};

/* 3. 3D WIND RIBBON + ORBIT + LIVE STREAKS — Deep Navy #081124 */
export const SlideWind3D: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const dirWord = CARDINAL_WORDS[data.windCardinal] ?? data.windCardinal.toLowerCase();

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#081124]">
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={data.isTrack}
        metrics={data.metrics}
        colorMode="wind"
        variant="interactive"
        basemap="none"
        bgHex="#081124"
        cameraMotion="orbit"
        initialPitch={50}
        initialBearing={-16}
        fitPadding={{ top: 104, bottom: 215, left: 48, right: 48 }}
        markers={EMPTY_MARKERS}
        windFlow={{
          fromDeg: data.windFromDeg,
          speedMs: Math.max(1.8, data.windMeanMs),
          tint: "125,211,252",
        }}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(8,17,36,0.96) 28%, rgba(8,17,36,0.5) 68%, rgba(8,17,36,0) 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-1.5">
          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-[#bae6fd]/75"
          >
            Wind
          </motion.p>

          <motion.h2
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
            className="font-display font-extrabold text-[clamp(3.6rem,16vw,8.5rem)] leading-[0.84] tracking-[-0.05em] text-[#38bdf8] tabular-nums"
          >
            {data.windMeanMs.toFixed(1)}{" "}
            <span className="text-2xl sm:text-4xl font-extrabold text-[#bae6fd]/75">m/s</span>
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.2, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/85"
          >
            {`From the ${dirWord}.`}
          </motion.p>
        </div>
      </div>
    </div>
  );
};
