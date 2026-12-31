import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatPaceOrSpeedValue } from "../../utils/heatInsights";
import { applyUnrollGeometry } from "../../utils/routeGeometry";
import type { WrappedColorMode, WrappedInsightsData } from "../../utils/wrappedInsights";
import {
  WrappedRouteMap,
  type WrappedFocusCamera,
  type WrappedMapMarker,
} from "./WrappedRouteMap";
import { WRAPPED_EASE } from "./WrappedUI";

export type MapShowcaseKind = "unroll" | "hr" | "wind";
type WindPhase = "headwind" | "still";

interface SlideMapShowcaseProps {
  kind: MapShowcaseKind;
  data: WrappedInsightsData;
  mode: DisciplineMode;
  paused: boolean;
}

const WIND_SPLIT_TOTAL_SEC = 9.2;
const WIND_HALF_SEC = WIND_SPLIT_TOTAL_SEC / 2;

const CONTEXT_MAP_PADDING = { top: 96, bottom: 176, left: 56, right: 56 };
const FULL_MAP_PADDING = { top: 84, bottom: 164, left: 44, right: 44 };

function kmAt(segs: WrappedInsightsData["geometry"]["segments"], idx: number): string {
  const s = segs[Math.max(0, Math.min(segs.length - 1, idx))];
  return `km ${(s?.cumDistM ? s.cumDistM / 1000 : 0).toFixed(1)}`;
}

function makeStretchRange(totalLen: number, centerIdx: number, frac = 0.12): [number, number] {
  const half = Math.max(3, Math.floor(totalLen * frac));
  const lo = Math.max(0, centerIdx - half);
  const hi = Math.min(Math.max(0, totalLen - 1), centerIdx + half);
  return [lo, hi];
}

function getHeadwindStory(params: {
  headWindMs: number;
  vAppMs: number;
  airTempC: number;
  kmLabel: string;
}): { title: string; sentence: string } {
  const { headWindMs, vAppMs, airTempC, kmLabel } = params;
  if (headWindMs < 0.9 && vAppMs < 2.2) {
    return {
      title: "Light breeze ahead",
      sentence: `A gentle ${vAppMs.toFixed(1)} m/s breeze met you around ${kmLabel}.`,
    };
  }
  if (airTempC >= 22) {
    return {
      title: "Refreshing headwind",
      sentence: `${vAppMs.toFixed(1)} m/s of airflow at ${kmLabel} took the edge off the heat.`,
    };
  }
  if (airTempC < 16) {
    return {
      title: "Chilly headwind",
      sentence: `${headWindMs.toFixed(1)} m/s pushed back into your stride at ${kmLabel}.`,
    };
  }
  return {
    title: "Steady headwind",
    sentence: `${Math.max(headWindMs, vAppMs).toFixed(1)} m/s pushed straight against you at ${kmLabel}.`,
  };
}

function getStillAirStory(params: {
  vAppMs: number;
  airTempC: number;
  isDeadzone: boolean;
  isTailwind: boolean;
  kmLabel: string;
}): { title: string; sentence: string } {
  const { vAppMs, airTempC, isDeadzone, isTailwind, kmLabel } = params;
  if (isDeadzone || vAppMs <= 1.2) {
    if (airTempC >= 24) {
      return {
        title: "Stagnant heat",
        sentence: `Airflow dropped to ${vAppMs.toFixed(1)} m/s at ${kmLabel} — nowhere to cool off.`,
      };
    }
    if (airTempC < 16) {
      return {
        title: "Sheltered calm",
        sentence: `Almost zero wind at ${kmLabel} — crisp, still air to cruise through.`,
      };
    }
    return {
      title: "Still pocket",
      sentence: isTailwind
        ? `Tailwind matched your speed at ${kmLabel} — barely a breath of breeze.`
        : `Airflow dipped to ${vAppMs.toFixed(1)} m/s at ${kmLabel} — the quietest spot on the route.`,
    };
  }
  if (airTempC >= 24) {
    return {
      title: "Warmest low-wind stretch",
      sentence: `Only ${vAppMs.toFixed(1)} m/s of breeze through ${kmLabel} in ${airTempC}°C air.`,
    };
  }
  return {
    title: isTailwind ? "Easy tailwind" : "Calmest stretch",
    sentence: isTailwind
      ? `A gentle tailwind gave your legs a lift around ${kmLabel}.`
      : `The calmest air of the day hit at ${kmLabel} (${vAppMs.toFixed(1)} m/s).`,
  };
}

export const SlideMapShowcase: React.FC<SlideMapShowcaseProps> = ({
  kind,
  data,
  mode,
  paused,
}) => {
  const { geometry, metrics, hr, effort, hotSpots } = data;
  const segs = geometry.segments;
  const n = segs.length;

  const layer: WrappedColorMode =
    kind === "hr"
      ? metrics.hasHr
        ? "hr"
        : "pace"
      : kind === "wind"
        ? "wind"
        : "effort";

  const [isUnrolled, setIsUnrolled] = useState(false);
  const [unrollZoomPeak, setUnrollZoomPeak] = useState(false);
  const [hrZoomPeak, setHrZoomPeak] = useState(false);
  const [windPhase, setWindPhase] = useState<WindPhase>("headwind");

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const windElapsedRef = useRef(0);

  useEffect(() => {
    setIsUnrolled(false);
    setUnrollZoomPeak(false);
    setHrZoomPeak(false);
    setWindPhase("headwind");
    windElapsedRef.current = 0;
  }, [kind]);

  const unrolledGeometry = useMemo(() => {
    if (kind !== "unroll") return null;
    try {
      return applyUnrollGeometry(geometry, true);
    } catch {
      return null;
    }
  }, [kind, geometry]);

  // Slide 3: watch the route unroll cleanly, then smoothly glide into the peak stretch
  useEffect(() => {
    if (kind !== "unroll" || !unrolledGeometry) return;
    const tUnroll = window.setTimeout(() => setIsUnrolled(true), 360);
    const tZoom = window.setTimeout(() => setUnrollZoomPeak(true), 2400);
    return () => {
      window.clearTimeout(tUnroll);
      window.clearTimeout(tZoom);
    };
  }, [kind, unrolledGeometry]);

  // Slide 4: brief overview so you recognize your route, then smooth glide to Peak HR / Pace
  useEffect(() => {
    if (kind !== "hr") return;
    const tZoom = window.setTimeout(() => setHrZoomPeak(true), 850);
    return () => window.clearTimeout(tZoom);
  }, [kind]);

  // Slide 5 (Wind): two calm equal beats (Headwind -> Still/Low airflow)
  useEffect(() => {
    if (kind !== "wind") return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) return;

    let rafId = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      if (!pausedRef.current) {
        const next = Math.min(WIND_SPLIT_TOTAL_SEC, windElapsedRef.current + dt);
        windElapsedRef.current = next;
        setWindPhase(next < WIND_HALF_SEC ? "headwind" : "still");
      }
      if (windElapsedRef.current < WIND_SPLIT_TOTAL_SEC) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [kind]);

  // Exact wind windows matching ThermalMapViewport
  const windInfo = useMemo(() => {
    const winSegs = Math.max(3, Math.min(n, Math.round(n * 0.12)));

    let bestHeadStart = -1;
    let bestHeadScore = -Infinity;
    for (let i = 0; i <= Math.max(0, n - winSegs); i++) {
      let sumHead = 0;
      let sumVapp = 0;
      for (let j = i; j < i + winSegs; j++) {
        const s = segs[j];
        if (!s.deadzone && s.windAlign < 0) {
          sumHead += -s.windAlign * s.wind_10m_ms;
        }
        sumVapp += s.v_app_ms;
      }
      const avgHead = sumHead / winSegs;
      const avgVapp = sumVapp / winSegs;
      const score = avgHead > 0.2 ? avgHead * 1.4 + avgVapp * 0.35 : avgVapp * 0.2;
      if (score > bestHeadScore) {
        bestHeadScore = score;
        bestHeadStart = i;
      }
    }

    const headRange: [number, number] =
      bestHeadStart >= 0
        ? [bestHeadStart, Math.min(n - 1, bestHeadStart + winSegs - 1)]
        : hotSpots
          ? [hotSpots.breeziest.startIdx, hotSpots.breeziest.endIdx]
          : [0, Math.min(n - 1, winSegs - 1)];
    const headIdx = Math.round((headRange[0] + headRange[1]) / 2);

    const stillRange: [number, number] = hotSpots
      ? [hotSpots.stillest.startIdx, hotSpots.stillest.endIdx]
      : makeStretchRange(n, (headIdx + Math.floor(n * 0.5)) % Math.max(1, n), 0.1);
    const stillIdx = Math.round((stillRange[0] + stillRange[1]) / 2);

    let headWindMsSum = 0;
    let headVappSum = 0;
    let headCount = 0;
    for (let j = headRange[0]; j <= headRange[1]; j++) {
      const s = segs[j];
      if (!s) continue;
      headWindMsSum += Math.max(0, -s.windAlign * s.wind_10m_ms);
      headVappSum += s.v_app_ms;
      headCount++;
    }

    let stillVappSum = 0;
    let stillDeadCount = 0;
    let stillTailCount = 0;
    let stillCount = 0;
    for (let j = stillRange[0]; j <= stillRange[1]; j++) {
      const s = segs[j];
      if (!s) continue;
      stillVappSum += s.v_app_ms;
      if (s.deadzone) stillDeadCount++;
      if (s.windAlign > 0.2) stillTailCount++;
      stillCount++;
    }

    const headSeg = segs[headIdx];
    const stillSeg = segs[stillIdx];
    return {
      headRange,
      headIdx,
      headWindMs: headCount > 0 ? headWindMsSum / headCount : 0,
      headVappMs: headCount > 0 ? headVappSum / headCount : headSeg?.v_app_ms ?? 0,
      headAirTempC: headSeg ? Math.round(headSeg.ta_c ?? data.airTempC) : data.airTempC,
      stillRange,
      stillIdx,
      stillVappMs: stillCount > 0 ? stillVappSum / stillCount : stillSeg?.v_app_ms ?? 0,
      stillIsDeadzone: stillCount > 0 && stillDeadCount / stillCount >= 0.35,
      stillIsTailwind: stillCount > 0 && stillTailCount / stillCount >= 0.4,
      stillAirTempC: stillSeg ? Math.round(stillSeg.ta_c ?? data.airTempC) : data.airTempC,
    };
  }, [segs, n, hotSpots, data.airTempC]);

  const peakEffortRange = useMemo(
    () => makeStretchRange(n, metrics.peakEffortIdx, 0.14),
    [n, metrics.peakEffortIdx]
  );
  const peakPaceRange = useMemo(
    () => makeStretchRange(n, metrics.peakPaceIdx, 0.13),
    [n, metrics.peakPaceIdx]
  );
  const peakHrRange = useMemo(
    () => makeStretchRange(n, metrics.peakHrIdx, 0.12),
    [n, metrics.peakHrIdx]
  );

  const peakPaceSpeed = segs[metrics.peakPaceIdx]?.v_seg_ms ?? 0;
  const peakPaceLabel =
    peakPaceSpeed > 0.4 ? formatPaceOrSpeedValue(peakPaceSpeed, mode) : effort.clockPaceLabel;
  const peakEffortSeg = segs[metrics.peakEffortIdx];
  const peakEffortPace =
    peakEffortSeg && peakEffortSeg.v_seg_ms > 0.4
      ? formatPaceOrSpeedValue(peakEffortSeg.v_seg_ms, mode)
      : effort.clockPaceLabel;

  const headStory = useMemo(
    () =>
      getHeadwindStory({
        headWindMs: windInfo.headWindMs,
        vAppMs: windInfo.headVappMs,
        airTempC: windInfo.headAirTempC,
        kmLabel: kmAt(segs, windInfo.headIdx),
      }),
    [windInfo.headWindMs, windInfo.headVappMs, windInfo.headAirTempC, windInfo.headIdx, segs]
  );
  const stillStory = useMemo(
    () =>
      getStillAirStory({
        vAppMs: windInfo.stillVappMs,
        airTempC: windInfo.stillAirTempC,
        isDeadzone: windInfo.stillIsDeadzone,
        isTailwind: windInfo.stillIsTailwind,
        kmLabel: kmAt(segs, windInfo.stillIdx),
      }),
    [
      windInfo.stillVappMs,
      windInfo.stillAirTempC,
      windInfo.stillIsDeadzone,
      windInfo.stillIsTailwind,
      windInfo.stillIdx,
      segs,
    ]
  );

  const focusCamera = useMemo<WrappedFocusCamera | null>(() => {
    if (kind === "unroll") {
      if (!isUnrolled || !unrollZoomPeak) return null;
      return {
        range: peakEffortRange,
        pitch: 54,
        bearing: 0,
        padding: CONTEXT_MAP_PADDING,
        maxZoom: 15.2,
        duration: 1150,
        key: "unroll-peak",
      };
    }
    if (kind === "hr") {
      if (!hrZoomPeak) {
        return {
          fitAll: true,
          pitch: data.isTrack ? 38 : 50,
          bearing: -14,
          padding: FULL_MAP_PADDING,
          maxZoom: data.isTrack ? 17.6 : 15.6,
          duration: 800,
          key: "hr-overview",
        };
      }
      return {
        range: metrics.hasHr ? peakHrRange : peakPaceRange,
        pitch: data.isTrack ? 42 : 52,
        bearing: -16,
        padding: CONTEXT_MAP_PADDING,
        maxZoom: data.isTrack ? 17.8 : 15.4,
        duration: 1150,
        key: "hr-peak",
      };
    }
    return {
      range: windPhase === "headwind" ? windInfo.headRange : windInfo.stillRange,
      pitch: data.isTrack ? 42 : 52,
      bearing: windPhase === "headwind" ? -14 : 14,
      padding: CONTEXT_MAP_PADDING,
      maxZoom: data.isTrack ? 17.8 : 15.4,
      duration: 1100,
      key: `wind-${windPhase}`,
    };
  }, [
    kind,
    isUnrolled,
    unrollZoomPeak,
    hrZoomPeak,
    peakEffortRange,
    metrics.hasHr,
    peakHrRange,
    peakPaceRange,
    windPhase,
    windInfo.headRange,
    windInfo.stillRange,
    data.isTrack,
  ]);

  const markers = useMemo<WrappedMapMarker[]>(() => {
    if (kind === "unroll") {
      if (!unrollZoomPeak) return [];
      return [
        {
          id: "unroll-peak",
          idx: metrics.peakEffortIdx,
          label: "Hardest stretch",
          value: kmAt(segs, metrics.peakEffortIdx),
          color: "#f8521e",
          textColor: "#090909",
        },
      ];
    }
    if (kind === "hr") {
      if (!hrZoomPeak) return [];
      if (metrics.hasHr && hr.maxHr != null) {
        return [
          {
            id: "hr-peak",
            idx: metrics.peakHrIdx,
            label: "Peak HR",
            value: `${hr.maxHr} bpm`,
            color: "#fb7185",
            textColor: "#090909",
          },
        ];
      }
      return [
        {
          id: "pace-peak",
          idx: metrics.peakPaceIdx,
          label: mode === "cycling" ? "Top speed" : "Fastest",
          value: peakPaceLabel,
          color: "#22d3ee",
          textColor: "#090909",
        },
      ];
    }
    if (windPhase === "headwind") {
      return [
        {
          id: "wind-head",
          idx: windInfo.headIdx,
          label: windInfo.headWindMs >= 1.0 ? "Headwind" : "Breeziest",
          value: `${windInfo.headVappMs.toFixed(1)} m/s`,
          color: "#38bdf8",
          textColor: "#090909",
        },
      ];
    }
    return [
      {
        id: "wind-still",
        idx: windInfo.stillIdx,
        label: windInfo.stillIsDeadzone
          ? windInfo.stillAirTempC >= 24
            ? "Still heat"
            : "Still air"
          : windInfo.stillIsTailwind
            ? "Tailwind"
            : "Calmest",
        value: `${windInfo.stillVappMs.toFixed(1)} m/s`,
        color: "#ef4444",
        textColor: "#ffffff",
      },
    ];
  }, [
    kind,
    unrollZoomPeak,
    hrZoomPeak,
    metrics.peakEffortIdx,
    metrics.hasHr,
    metrics.peakHrIdx,
    metrics.peakPaceIdx,
    segs,
    hr.maxHr,
    mode,
    peakPaceLabel,
    windPhase,
    windInfo,
  ]);

  // ONE clear, interesting story moment per slide
  const story = (() => {
    if (kind === "unroll") {
      const peakKm = kmAt(segs, metrics.peakEffortIdx);
      const feltTemp = peakEffortSeg ? Math.round(peakEffortSeg.wbgt_eff) : Math.round(data.wbgtPeakC);
      return {
        eyebrow: unrollZoomPeak ? `Your hardest stretch · ${peakKm}` : `Your ${data.distanceLabel}, unrolled`,
        eyebrowColor: "#f8521e",
        hero: unrollZoomPeak ? peakEffortPace : data.distanceLabel,
        sentence: unrollZoomPeak
          ? !effort.isCoolConditions
            ? `Your biggest push of the day — ${peakEffortPace} in ${feltTemp}°C heat.`
            : `Your biggest push of the entire ${data.distanceLabel} hit right at ${peakKm}.`
          : "Every ridge shows where you dug deepest.",
        key: `unroll-${unrollZoomPeak}`,
      };
    }

    if (kind === "hr") {
      if (metrics.hasHr && hr.maxHr != null) {
        const peakKm = kmAt(segs, metrics.peakHrIdx);
        const hrSentence =
          hr.hrDriftBpm != null && hr.hrDriftBpm >= 6
            ? `Your heart beat +${Math.round(hr.hrDriftBpm)} bpm higher in the second half as the heat stacked up.`
            : hr.avgHr != null
              ? `Peaked at ${peakKm} — you held a steady ${hr.avgHr} bpm average all the way.`
              : `Your highest heart rate hit right at ${peakKm}.`;
        return {
          eyebrow: `Peak heart rate · ${peakKm}`,
          eyebrowColor: "#fb7185",
          hero: `${hr.maxHr} bpm`,
          sentence: hrSentence,
          key: "hr-main",
        };
      }
      const peakKm = kmAt(segs, metrics.peakPaceIdx);
      const paceSentence =
        data.paceFadePct <= -2
          ? `You finished ${Math.abs(data.paceFadePct)}% faster than you started — peaking at ${peakKm}.`
          : Math.abs(data.paceFadePct) <= 2
            ? `Even pacing from start to finish — fastest split hit at ${peakKm}.`
            : `Your fastest stretch of the day came right at ${peakKm}.`;
      return {
        eyebrow: mode === "cycling" ? `Top speed · ${peakKm}` : `Fastest stretch · ${peakKm}`,
        eyebrowColor: "#22d3ee",
        hero: peakPaceLabel,
        sentence: paceSentence,
        key: "pace-main",
      };
    }

    if (windPhase === "headwind") {
      return {
        eyebrow: "Wind · 1 of 2",
        eyebrowColor: "#38bdf8",
        hero: headStory.title,
        sentence: headStory.sentence,
        key: "wind-head",
      };
    }
    return {
      eyebrow: "Wind · 2 of 2",
      eyebrowColor: "#ef4444",
      hero: stillStory.title,
      sentence: stillStory.sentence,
      key: "wind-still",
    };
  })();

  return (
    <div className="relative h-full w-full overflow-hidden">
      {/* FULL-BLEED 3D MAPLIBRE CANVAS — zero boxy chrome */}
      <WrappedRouteMap
        segments={segs}
        unrollSegments={unrolledGeometry?.segments ?? null}
        unrolled={kind === "unroll" && isUnrolled}
        isTrack={data.isTrack}
        metrics={metrics}
        colorMode={layer}
        variant="interactive"
        markers={markers}
        focusCamera={focusCamera}
        windFlow={
          kind === "wind"
            ? {
                fromDeg: data.windFromDeg,
                speedMs:
                  windPhase === "headwind"
                    ? Math.max(2.0, windInfo.headVappMs)
                    : Math.max(0.4, Math.min(1.5, windInfo.stillVappMs)),
                tint: windPhase === "headwind" ? "125,211,252" : "248,113,113",
              }
            : null
        }
        paused={paused}
        className="border-0"
      />

      {/* Soft top gradient so the thin story progress bar stays legible */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-[#090a0d]/80 to-transparent z-20"
        aria-hidden="true"
      />

      {/* ONE quiet, bold editorial moment anchored at bottom */}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-6 sm:px-12 lg:px-16 pt-16 pb-[calc(1.8rem+env(safe-area-inset-bottom,0px))] bg-gradient-to-t from-[#08090c] via-[#08090c]/80 to-transparent">
        <div className="max-w-5xl mx-auto">
          <AnimatePresence mode="wait">
            <motion.div
              key={story.key}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.34, ease: WRAPPED_EASE }}
              className="flex flex-col gap-1.5 max-w-2xl"
            >
              <p
                className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em]"
                style={{ color: story.eyebrowColor }}
              >
                {story.eyebrow}
              </p>
              <h2 className="font-display font-extrabold text-[clamp(2.4rem,7vw,4.5rem)] leading-[0.94] tracking-[-0.04em] text-white tabular-nums drop-shadow-[0_4px_20px_rgba(0,0,0,0.85)]">
                {story.hero}
              </h2>
              <p className="text-sm sm:text-lg font-medium text-white/80 leading-snug text-balance">
                {story.sentence}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
};
