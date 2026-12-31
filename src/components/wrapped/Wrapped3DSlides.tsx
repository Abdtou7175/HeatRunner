import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { formatElapsedTime } from "../../utils/heatInsights";
import { applyUnrollGeometry } from "../../utils/routeGeometry";
import {
  EFFORT_STOPS,
  stopsToCssGradient,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
import {
  WrappedRouteMap,
  type WrappedFocusCamera,
  type WrappedMapMarker,
} from "./WrappedRouteMap";
import { RibbonScaleLegend, WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

const EMPTY_MARKERS: WrappedMapMarker[] = [];
const RUN3D_FIT_PADDING = { top: 104, bottom: 220, left: 56, right: 56 };
const UNROLL_FIT_PADDING = { top: 94, bottom: 230, left: 42, right: 42 };
const WIND_FIT_PADDING = { top: 96, bottom: 245, left: 56, right: 56 };
const EFFORT_GRADIENT = stopsToCssGradient(EFFORT_STOPS);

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
    <div className="relative h-full w-full overflow-hidden bg-[#0e1015]">
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={data.isTrack}
        metrics={data.metrics}
        colorMode="effort"
        variant="interactive"
        basemap="dark"
        bgHex="#0e1015"
        enableTerrain={data.elevation.isMountain}
        terrainExaggeration={1.45}
        cameraMotion="run3d"
        run3dDurationSec={6.8}
        onRun3dProgress={handleProgress}
        initialPitch={data.elevation.isMountain ? 60 : 54}
        initialBearing={-14}
        fitPadding={RUN3D_FIT_PADDING}
        markers={EMPTY_MARKERS}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(14,16,21,0.95) 28%, rgba(14,16,21,0.48) 68%, rgba(14,16,21,0) 100%)",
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

          <RibbonScaleLegend
            title="Effort"
            leftLabel="Easy"
            rightLabel="Hard"
            gradient={EFFORT_GRADIENT}
            tone="dark"
            className="mt-1.5"
          />
        </div>
      </div>
    </div>
  );
};

/* 2. 3D UNROLL — Real Dark Map (#0e1015) showing full Start -> Finish scale & context */
export const SlideUnroll: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const { geometry, metrics } = data;
  const segs = geometry.segments;

  const [isUnrolled, setIsUnrolled] = useState(false);
  const [showPeakPin, setShowPeakPin] = useState(false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const unrolledGeometry = useMemo(() => {
    try {
      return applyUnrollGeometry(geometry, true);
    } catch {
      return null;
    }
  }, [geometry]);

  // Pause-aware reveal: hold rolled loop briefly on the map, unroll 1:1, then reveal peak pin
  useEffect(() => {
    if (!unrolledGeometry) return;
    let elapsedMs = 0;
    let triggeredUnroll = false;
    let triggeredPin = false;
    let lastTs = performance.now();
    let rafId = 0;

    const tick = (ts: number) => {
      const dt = Math.min(80, Math.max(0, ts - lastTs));
      lastTs = ts;
      if (!pausedRef.current) {
        elapsedMs += dt;
        if (!triggeredUnroll && elapsedMs >= 550) {
          triggeredUnroll = true;
          setIsUnrolled(true);
        }
        if (!triggeredPin && elapsedMs >= 1650) {
          triggeredPin = true;
          setShowPeakPin(true);
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [unrolledGeometry]);

  const peakSeg = segs[metrics.peakEffortIdx];
  const peakKm = ((peakSeg?.cumDistM ?? 0) / 1000).toFixed(1);

  const avgEffortScore = useMemo(() => {
    if (metrics.effortScore.length === 0) return 50;
    const sum = metrics.effortScore.reduce((acc, v) => acc + v, 0);
    return Math.round(sum / metrics.effortScore.length);
  }, [metrics.effortScore]);

  const runType = useMemo(() => {
    const band = data.fitness?.stimulusBand;
    if (band === "high" || (!band && avgEffortScore >= 72)) {
      return { title: "Hard push", sub: "High effort from start to finish." };
    }
    if (band === "threshold" || (!band && avgEffortScore >= 56)) {
      return { title: "Threshold", sub: "Strong, controlled, right on the edge." };
    }
    if (band === "easy" || (!band && avgEffortScore < 38)) {
      return { title: "Easy miles", sub: "Light effort, keeping the legs moving." };
    }
    return { title: "Steady base", sub: "Solid aerobic work all the way." };
  }, [data.fitness?.stimulusBand, avgEffortScore]);

  const markers = useMemo<WrappedMapMarker[]>(() => {
    if (!showPeakPin) return EMPTY_MARKERS;
    return [
      {
        id: "unroll-peak",
        idx: metrics.peakEffortIdx,
        label: "Hardest push",
        value: `km ${peakKm}`,
        color: "#f15007",
        textColor: "#090909",
      },
    ];
  }, [showPeakPin, metrics.peakEffortIdx, peakKm]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#0e1015]">
      <WrappedRouteMap
        segments={segs}
        unrollSegments={unrolledGeometry?.segments ?? null}
        unrolled={isUnrolled}
        unrollSpanRatio={unrolledGeometry?.unrollSpanRatio ?? 1}
        isTrack={data.isTrack}
        metrics={metrics}
        colorMode="effort"
        variant="interactive"
        basemap="dark"
        bgHex="#0e1015"
        initialPitch={50}
        initialBearing={-12}
        fitPadding={UNROLL_FIT_PADDING}
        markers={markers}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.4rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(14,16,21,0.96) 30%, rgba(14,16,21,0.52) 68%, rgba(14,16,21,0) 100%)",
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
            className="font-display font-extrabold text-[clamp(3.2rem,14vw,7.4rem)] leading-[0.86] tracking-[-0.05em] text-[#e4daad]"
          >
            {runType.title}
          </motion.h2>

          <motion.p
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, delay: 0.2, ease: WRAPPED_EASE }}
            className="text-base sm:text-xl font-semibold text-white/85"
          >
            {runType.sub}
          </motion.p>

          <RibbonScaleLegend
            title="Effort"
            leftLabel="Easy"
            rightLabel="Hard"
            gradient={EFFORT_GRADIENT}
            tone="dark"
            className="mt-1.5"
          />
        </div>
      </div>
    </div>
  );
};

/* 3. 3D WIND REGIONS — Real Dark Map (#081124) with guided Headwind & Tailwind highlights */
type WindPhase = "overview" | "headwind" | "tailwind";

export const SlideWind3D: React.FC<{ data: WrappedInsightsData; paused: boolean }> = ({
  data,
  paused,
}) => {
  const { windRegions } = data;
  const bestHead = windRegions.bestHeadwind;
  const bestTail = windRegions.bestTailwind;

  const [autoPhase, setAutoPhase] = useState<WindPhase>("overview");
  const [manualPhase, setManualPhase] = useState<WindPhase | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const manualRef = useRef(manualPhase);
  manualRef.current = manualPhase;

  const phase: WindPhase = manualPhase ?? autoPhase;

  // Pause-aware 3-phase guided spotlight: Overview (0-1.8s) -> Cool headwind (1.8-6.2s) -> Warm tailwind (6.2s+)
  useEffect(() => {
    if (!bestHead && !bestTail) return;
    let elapsedMs = 0;
    let lastTs = performance.now();
    let currentAuto: WindPhase = "overview";
    let rafId = 0;

    const tick = (ts: number) => {
      const dt = Math.min(80, Math.max(0, ts - lastTs));
      lastTs = ts;
      if (!pausedRef.current && manualRef.current === null) {
        elapsedMs += dt;
        let next: WindPhase = "overview";
        if (bestHead && bestTail) {
          if (elapsedMs >= 6200) next = "tailwind";
          else if (elapsedMs >= 1800) next = "headwind";
        } else if (bestHead) {
          if (elapsedMs >= 1800) next = "headwind";
        } else if (bestTail) {
          if (elapsedMs >= 1800) next = "tailwind";
        }
        if (next !== currentAuto) {
          currentAuto = next;
          setAutoPhase(next);
        }
        if (elapsedMs >= 6400 || (!bestTail && elapsedMs >= 2000) || (!bestHead && elapsedMs >= 2000)) {
          return;
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [bestHead, bestTail]);

  const highlightMask = useMemo<boolean[] | null>(() => {
    if (phase === "headwind") return windRegions.headwindMask;
    if (phase === "tailwind") return windRegions.tailwindMask;
    return null;
  }, [phase, windRegions.headwindMask, windRegions.tailwindMask]);

  const highlightColor =
    phase === "headwind" ? "#38bdf8" : phase === "tailwind" ? "#ef4444" : null;

  const focusCamera = useMemo<WrappedFocusCamera | null>(() => {
    if (phase === "headwind" && bestHead) {
      return {
        range: [bestHead.startIdx, bestHead.endIdx],
        pitch: 54,
        bearing: -16,
        padding: WIND_FIT_PADDING,
        maxZoom: 15.1,
        duration: 1200,
        key: "wind-phase-headwind",
      };
    }
    if (phase === "tailwind" && bestTail) {
      return {
        range: [bestTail.startIdx, bestTail.endIdx],
        pitch: 54,
        bearing: -10,
        padding: WIND_FIT_PADDING,
        maxZoom: 15.1,
        duration: 1200,
        key: "wind-phase-tailwind",
      };
    }
    return {
      fitAll: true,
      pitch: 50,
      bearing: -16,
      padding: WIND_FIT_PADDING,
      maxZoom: 14.9,
      duration: 1000,
      key: "wind-phase-overview",
    };
  }, [phase, bestHead, bestTail]);

  const markers = useMemo<WrappedMapMarker[]>(() => {
    if (phase === "headwind" && bestHead) {
      return [
        {
          id: "wind-head",
          idx: bestHead.midIdx,
          label: "Cool headwind",
          value: `km ${bestHead.startKm.toFixed(1)}–${bestHead.endKm.toFixed(1)}`,
          color: "#38bdf8",
          textColor: "#090909",
        },
      ];
    }
    if (phase === "tailwind" && bestTail) {
      return [
        {
          id: "wind-tail",
          idx: bestTail.midIdx,
          label: "Warm tailwind",
          value: `km ${bestTail.startKm.toFixed(1)}–${bestTail.endKm.toFixed(1)}`,
          color: "#ef4444",
          textColor: "#ffffff",
        },
      ];
    }
    return EMPTY_MARKERS;
  }, [phase, bestHead, bestTail]);

  const windTint =
    phase === "headwind"
      ? "56,189,248"
      : phase === "tailwind"
        ? "251,146,60"
        : "148,197,255";

  const copy =
    phase === "headwind" && bestHead
      ? {
          eyebrow: "Cool breeze in your face",
          hero: "Headwind",
          heroClass: "text-[#38bdf8]",
          sub: `Coolest airflow along km ${bestHead.startKm.toFixed(1)} to ${bestHead.endKm.toFixed(1)}.`,
        }
      : phase === "tailwind" && bestTail
        ? {
            eyebrow: "Breeze at your back",
            hero: "Tailwind",
            heroClass: "text-[#ff5a1f]",
            sub: `Warmest, stillest air along km ${bestTail.startKm.toFixed(1)} to ${bestTail.endKm.toFixed(1)}.`,
          }
        : {
            eyebrow: "Wind along your route",
            hero: "Airflow",
            heroClass: "text-[#bae6fd]",
            sub: "Every turn changed where the breeze cooled you.",
          };

  const windFlow = useMemo(
    () => ({
      fromDeg: data.windFromDeg,
      speedMs: Math.max(1.8, data.windMeanMs),
      tint: windTint,
    }),
    [data.windFromDeg, data.windMeanMs, windTint]
  );

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#081124]">
      <WrappedRouteMap
        segments={data.geometry.segments}
        isTrack={data.isTrack}
        metrics={data.metrics}
        colorMode="wind"
        variant="interactive"
        basemap="dark"
        bgHex="#081124"
        enableTerrain={data.elevation.isMountain}
        terrainExaggeration={1.35}
        cameraMotion="static"
        initialPitch={50}
        initialBearing={-16}
        fitPadding={WIND_FIT_PADDING}
        highlightMask={highlightMask}
        highlightColor={highlightColor}
        focusCamera={focusCamera}
        markers={markers}
        windFlow={windFlow}
        paused={paused}
        className="border-0"
      />

      <div
        className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-7 sm:px-14 pt-24 pb-[calc(2.2rem+env(safe-area-inset-bottom,0px))]"
        style={{
          background:
            "linear-gradient(to top, rgba(8,17,36,0.96) 34%, rgba(8,17,36,0.58) 72%, rgba(8,17,36,0) 100%)",
        }}
      >
        <div className="max-w-4xl mx-auto flex flex-col gap-2">
          <AnimatePresence mode="wait">
            <motion.div
              key={phase}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.3, ease: WRAPPED_EASE }}
              className="flex flex-col gap-1"
            >
              <p className="text-base sm:text-xl font-semibold text-[#bae6fd]/75">
                {copy.eyebrow}
              </p>

              <h2
                className={`font-display font-extrabold text-[clamp(3.2rem,14vw,7.4rem)] leading-[0.86] tracking-[-0.05em] ${copy.heroClass}`}
              >
                {copy.hero}
              </h2>
            </motion.div>
          </AnimatePresence>

          {(bestHead || bestTail) && (
            <div className="pointer-events-auto flex flex-wrap items-center gap-2 pt-1.5">
              {bestHead && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setManualPhase("headwind");
                  }}
                  className={`min-h-[34px] px-3 inline-flex items-center gap-2 font-mono-tech text-[11px] font-bold uppercase tracking-[0.06em] border cursor-pointer transition-colors ${
                    phase === "headwind"
                      ? "bg-[#38bdf8] text-[#090909] border-[#38bdf8]"
                      : "bg-[#081124]/80 text-white/80 border-white/20 hover:border-[#38bdf8]/70 hover:text-white"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      phase === "headwind" ? "bg-[#090909]" : "bg-[#38bdf8]"
                    }`}
                    aria-hidden="true"
                  />
                  <span>Cool headwind</span>
                </button>
              )}

              {bestTail && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setManualPhase("tailwind");
                  }}
                  className={`min-h-[34px] px-3 inline-flex items-center gap-2 font-mono-tech text-[11px] font-bold uppercase tracking-[0.06em] border cursor-pointer transition-colors ${
                    phase === "tailwind"
                      ? "bg-[#ef4444] text-white border-[#ef4444]"
                      : "bg-[#081124]/80 text-white/80 border-white/20 hover:border-[#ef4444]/70 hover:text-white"
                  }`}
                >
                  <span
                    className={`w-2 h-2 rounded-full ${
                      phase === "tailwind" ? "bg-white" : "bg-[#ef4444]"
                    }`}
                    aria-hidden="true"
                  />
                  <span>Warm tailwind</span>
                </button>
              )}

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setManualPhase("overview");
                }}
                className={`min-h-[34px] px-3 inline-flex items-center font-mono-tech text-[11px] font-bold uppercase tracking-[0.06em] border cursor-pointer transition-colors ${
                  phase === "overview"
                    ? "bg-white text-[#090909] border-white"
                    : "bg-[#081124]/80 text-white/70 border-white/20 hover:border-white/50 hover:text-white"
                }`}
              >
                All
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
