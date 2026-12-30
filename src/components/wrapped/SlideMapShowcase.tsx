import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { Maximize2, Minimize2, ZoomIn, ZoomOut } from "lucide-react";
import type { DisciplineMode } from "../../types/telemetry";
import { formatPaceOrSpeedValue } from "../../utils/heatInsights";
import { applyUnrollGeometry } from "../../utils/routeGeometry";
import {
  EFFORT_STOPS,
  HR_STOPS,
  PACE_STOPS,
  stopsToCssGradient,
  WIND_STOPS,
  type WrappedColorMode,
  type WrappedInsightsData,
} from "../../utils/wrappedInsights";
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

const WIND_SPLIT_TOTAL_SEC = 9.5;
const WIND_HALF_SEC = WIND_SPLIT_TOTAL_SEC / 2;

const LAYER_RAMPS: Record<
  WrappedColorMode,
  { low: string; high: string; gradient: string }
> = {
  effort: { low: "Easy", high: "Peak", gradient: stopsToCssGradient(EFFORT_STOPS) },
  pace: { low: "Steady", high: "Fast", gradient: stopsToCssGradient(PACE_STOPS) },
  hr: { low: "Low HR", high: "Peak HR", gradient: stopsToCssGradient(HR_STOPS) },
  // Exact match to ThermalMapViewport.tsx wind relief ramp:
  // Red = Deadzone / low airflow, Blue = Strong headwind / cooling airflow
  wind: { low: "Low airflow", high: "Headwind", gradient: stopsToCssGradient(WIND_STOPS) },
  wbgt: { low: "Cool", high: "Hot", gradient: stopsToCssGradient(EFFORT_STOPS) },
};

const CONTEXT_MAP_PADDING = { top: 76, bottom: 138, left: 52, right: 52 };
const FULL_MAP_PADDING = { top: 64, bottom: 132, left: 42, right: 42 };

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

function getHeadwindCopy(params: {
  headWindMs: number;
  vAppMs: number;
  airTempC: number;
  windCardinal: string;
}): { headline: string; feeling: string; impact: string } {
  const { headWindMs, vAppMs, airTempC, windCardinal } = params;
  if (headWindMs < 0.9 && vAppMs < 2.2) {
    return {
      headline: "Light breeze ahead",
      feeling: "Soft air",
      impact: `${vAppMs.toFixed(1)} m/s airflow barely slowed you`,
    };
  }
  if (airTempC >= 22) {
    return {
      headline: "Refreshing headwind",
      feeling: "Cooling breeze",
      impact: `Took the edge off the heat · ${vAppMs.toFixed(1)} m/s airflow`,
    };
  }
  if (airTempC < 16) {
    return {
      headline: "Chilly headwind",
      feeling: "Cold pushback",
      impact: `${headWindMs.toFixed(1)} m/s ${windCardinal} cut into your pace`,
    };
  }
  return {
    headline: "Steady headwind",
    feeling: "Brisk pushback",
    impact: `${Math.max(headWindMs, vAppMs).toFixed(1)} m/s air pushed against your stride`,
  };
}

function getStillAirCopy(params: {
  vAppMs: number;
  airTempC: number;
  isDeadzone: boolean;
  isTailwind: boolean;
}): { headline: string; feeling: string; impact: string } {
  const { vAppMs, airTempC, isDeadzone, isTailwind } = params;
  if (isDeadzone || vAppMs <= 1.2) {
    if (airTempC >= 24) {
      return {
        headline: "Stagnant heat",
        feeling: "Still, heavy air",
        impact: "Airflow dropped right down and trapped warmth",
      };
    }
    if (airTempC < 16) {
      return {
        headline: "Sheltered calm air",
        feeling: "Still & crisp",
        impact: "Almost no wind fighting your stride here",
      };
    }
    return {
      headline: "Calm, still pocket",
      feeling: "Quiet air",
      impact: isTailwind
        ? "Tailwind matched your pace — barely any breeze"
        : "Least airflow anywhere on the route",
    };
  }
  if (airTempC >= 24) {
    return {
      headline: "Warmest low-wind stretch",
      feeling: "Lighter airflow",
      impact: `Only ${vAppMs.toFixed(1)} m/s breeze through this section`,
    };
  }
  return {
    headline: "Calmest stretch",
    feeling: "Mild breeze",
    impact: isTailwind
      ? `Easy tailwind push · ${vAppMs.toFixed(1)} m/s airflow`
      : `Calmest spot at ${vAppMs.toFixed(1)} m/s airflow`,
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
  const isCycling = mode === "cycling";

  const defaultLayer: WrappedColorMode =
    kind === "hr"
      ? metrics.hasHr
        ? "hr"
        : "pace"
      : kind === "wind"
        ? "wind"
        : "effort";

  const [layer, setLayer] = useState<WrappedColorMode>(defaultLayer);
  const [isUnrolled, setIsUnrolled] = useState(false);
  const [unrollZoomPeak, setUnrollZoomPeak] = useState(false);
  const [windPhase, setWindPhase] = useState<WindPhase>("headwind");
  const [windElapsed, setWindElapsed] = useState(0);
  const [manualWindSelected, setManualWindSelected] = useState(false);

  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const windElapsedRef = useRef(0);

  useEffect(() => {
    setLayer(defaultLayer);
    setIsUnrolled(false);
    setUnrollZoomPeak(false);
    setWindPhase("headwind");
    setWindElapsed(0);
    setManualWindSelected(false);
    windElapsedRef.current = 0;
  }, [kind, defaultLayer]);

  const unrolledGeometry = useMemo(() => {
    if (kind !== "unroll") return null;
    try {
      return applyUnrollGeometry(geometry, true);
    } catch {
      return null;
    }
  }, [kind, geometry]);

  // Slide 3: watch the entire route unroll first, then gently frame the peak effort with full context
  useEffect(() => {
    if (kind !== "unroll" || !unrolledGeometry) return;
    const tUnroll = window.setTimeout(() => setIsUnrolled(true), 360);
    const tZoom = window.setTimeout(() => setUnrollZoomPeak(true), 2100);
    return () => {
      window.clearTimeout(tUnroll);
      window.clearTimeout(tZoom);
    };
  }, [kind, unrolledGeometry]);

  // Slide 5 (Wind): split time cleanly in half (0-50% Blue Headwind, 50-100% Red/Orange Still/Low airflow)
  useEffect(() => {
    if (kind !== "wind") return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setWindElapsed(WIND_SPLIT_TOTAL_SEC);
      return;
    }

    let rafId = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      if (!pausedRef.current && !manualWindSelected) {
        const next = Math.min(WIND_SPLIT_TOTAL_SEC, windElapsedRef.current + dt);
        windElapsedRef.current = next;
        setWindElapsed(next);
        setWindPhase(next < WIND_HALF_SEC ? "headwind" : "still");
      }
      if (windElapsedRef.current < WIND_SPLIT_TOTAL_SEC && !manualWindSelected) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [kind, manualWindSelected]);

  // Exact wind relief windows matching ThermalMapViewport.tsx colors & detectRouteHotSpots!
  const windInfo = useMemo(() => {
    const winSegs = Math.max(3, Math.min(n, Math.round(n * 0.12)));

    // 1. BLUE window: strongest true rolling-window headwind cooling airflow (windAlign < 0)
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

    // 2. RED/ORANGE window: exact ThermalMapViewport lowest-airflow / deadzone stretch (hotSpots.stillest)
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

  const headCopy = useMemo(
    () =>
      getHeadwindCopy({
        headWindMs: windInfo.headWindMs,
        vAppMs: windInfo.headVappMs,
        airTempC: windInfo.headAirTempC,
        windCardinal: data.windCardinal,
      }),
    [windInfo.headWindMs, windInfo.headVappMs, windInfo.headAirTempC, data.windCardinal]
  );
  const stillCopy = useMemo(
    () =>
      getStillAirCopy({
        vAppMs: windInfo.stillVappMs,
        airTempC: windInfo.stillAirTempC,
        isDeadzone: windInfo.stillIsDeadzone,
        isTailwind: windInfo.stillIsTailwind,
      }),
    [windInfo.stillVappMs, windInfo.stillAirTempC, windInfo.stillIsDeadzone, windInfo.stillIsTailwind]
  );

  // Active focus outline — colors match the ACTUAL map colors 1:1!
  const focusRange = useMemo<[number, number] | null>(() => {
    if (kind === "unroll") {
      if (!unrollZoomPeak) return null;
      return layer === "pace" ? peakPaceRange : peakEffortRange;
    }
    if (kind === "hr") {
      return metrics.hasHr ? peakHrRange : peakPaceRange;
    }
    return windPhase === "headwind" ? windInfo.headRange : windInfo.stillRange;
  }, [
    kind,
    unrollZoomPeak,
    layer,
    peakPaceRange,
    peakEffortRange,
    peakHrRange,
    metrics.hasHr,
    windPhase,
    windInfo.headRange,
    windInfo.stillRange,
  ]);

  const focusOutlineColor =
    kind === "hr"
      ? metrics.hasHr
        ? "#fb7185"
        : "#22d3ee"
      : kind === "wind"
        ? windPhase === "headwind"
          ? "#38bdf8" // BLUE matches dashboard headwind/cooling airflow!
          : "#ef4444" // RED matches dashboard deadzone/low airflow!
        : layer === "pace"
          ? "#facc15"
          : "#f8521e";

  // Context-preserving camera zooms (NEVER slams right into giant blurry bars!)
  const focusCamera = useMemo<WrappedFocusCamera | null>(() => {
    if (kind === "unroll") {
      if (!isUnrolled) return null;
      if (unrollZoomPeak) {
        return {
          range: layer === "pace" ? peakPaceRange : peakEffortRange,
          pitch: 54,
          bearing: 0,
          padding: CONTEXT_MAP_PADDING,
          maxZoom: 15.2,
          duration: 1100,
          key: `unroll-peak-${layer}`,
        };
      }
      return {
        fitAll: true,
        pitch: 52,
        bearing: 0,
        padding: FULL_MAP_PADDING,
        maxZoom: 15.4,
        duration: 1000,
        key: "unroll-all",
      };
    }
    if (kind === "hr") {
      return {
        range: metrics.hasHr ? peakHrRange : peakPaceRange,
        pitch: 52,
        bearing: -16,
        padding: CONTEXT_MAP_PADDING,
        maxZoom: 15.4,
        duration: 1150,
        key: "hr-peak",
      };
    }
    return {
      range: windPhase === "headwind" ? windInfo.headRange : windInfo.stillRange,
      pitch: 52,
      bearing: windPhase === "headwind" ? -14 : 14,
      padding: CONTEXT_MAP_PADDING,
      maxZoom: 15.4,
      duration: 1100,
      key: `wind-${windPhase}`,
    };
  }, [
    kind,
    isUnrolled,
    unrollZoomPeak,
    layer,
    peakPaceRange,
    peakEffortRange,
    metrics.hasHr,
    peakHrRange,
    windPhase,
    windInfo.headRange,
    windInfo.stillRange,
  ]);

  const markers = useMemo<WrappedMapMarker[]>(() => {
    if (kind === "unroll") {
      const idx = layer === "pace" ? metrics.peakPaceIdx : metrics.peakEffortIdx;
      return [
        {
          id: "unroll-peak",
          idx,
          label: layer === "pace" ? (isCycling ? "Top speed" : "Fastest") : "Peak effort",
          value: kmAt(segs, idx),
          color: layer === "pace" ? "#facc15" : "#f8521e",
          textColor: "#090909",
        },
      ];
    }
    if (kind === "hr") {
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
          label: isCycling ? "Top speed" : "Fastest",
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
          : "Low airflow",
        value: `${windInfo.stillVappMs.toFixed(1)} m/s`,
        color: "#ef4444",
        textColor: "#ffffff",
      },
    ];
  }, [
    kind,
    layer,
    metrics.peakPaceIdx,
    metrics.peakEffortIdx,
    metrics.hasHr,
    metrics.peakHrIdx,
    segs,
    isCycling,
    hr.maxHr,
    peakPaceLabel,
    windPhase,
    windInfo,
  ]);

  const accent =
    kind === "hr"
      ? metrics.hasHr
        ? "#fb7185"
        : "#22d3ee"
      : kind === "wind"
        ? windPhase === "headwind"
          ? "#38bdf8"
          : "#ef4444"
        : "#f8521e";

  const activeRamp = LAYER_RAMPS[layer];

  const handleSelectWindPhase = (phase: WindPhase) => {
    setManualWindSelected(true);
    setWindPhase(phase);
    windElapsedRef.current = phase === "headwind" ? 0 : WIND_HALF_SEC;
    setWindElapsed(windElapsedRef.current);
  };

  const heroOverlay = (() => {
    if (kind === "unroll") {
      return {
        tag: unrollZoomPeak
          ? `Peak ${layer} · ${kmAt(segs, layer === "pace" ? metrics.peakPaceIdx : metrics.peakEffortIdx)}`
          : `Full ${data.distanceLabel}`,
        bigValue: layer === "pace" ? peakPaceLabel : peakEffortPace,
        subLabel:
          layer === "pace"
            ? isCycling
              ? "fastest section"
              : "fastest stretch"
            : !effort.isCoolConditions
              ? `Heat cost ${isCycling ? `${effort.heatDeltaKmh.toFixed(1)} km/h` : `${effort.heatDeltaSecKm} s/km`}`
              : `+${data.eleGainM} m climb`,
        rightStatLabel: "Distance",
        rightStatValue: data.distanceLabel,
        badgeBg: layer === "pace" ? "#facc15" : "#f8521e",
        badgeText: "#090909",
      };
    }
    if (kind === "hr") {
      if (metrics.hasHr && hr.maxHr != null) {
        return {
          tag: `Peak HR · ${kmAt(segs, metrics.peakHrIdx)}`,
          bigValue: `${hr.maxHr} bpm`,
          subLabel: hr.avgHr != null ? `Avg ${hr.avgHr} bpm · ${hr.verdict}` : hr.verdict,
          rightStatLabel: hr.cadenceMean != null ? "Cadence" : "Avg HR",
          rightStatValue:
            hr.cadenceMean != null ? `${hr.cadenceMean} ${hr.cadenceUnit}` : `${hr.avgHr ?? "--"} bpm`,
          badgeBg: "#fb7185",
          badgeText: "#090909",
        };
      }
      return {
        tag: `Fastest · ${kmAt(segs, metrics.peakPaceIdx)}`,
        bigValue: peakPaceLabel,
        subLabel:
          Math.abs(data.paceFadePct) <= 2
            ? "Even pacing start to finish"
            : data.paceFadePct < 0
              ? `Finished ${Math.abs(data.paceFadePct)}% faster`
              : `Avg ${effort.clockPaceLabel}`,
        rightStatLabel: "Avg",
        rightStatValue: effort.clockPaceLabel,
        badgeBg: "#22d3ee",
        badgeText: "#090909",
      };
    }
    if (windPhase === "headwind") {
      return {
        tag: `Part 1 · ${kmAt(segs, windInfo.headIdx)}`,
        bigValue: headCopy.feeling,
        subLabel: headCopy.impact,
        rightStatLabel: "Airflow",
        rightStatValue: `${windInfo.headVappMs.toFixed(1)} m/s`,
        badgeBg: "#38bdf8",
        badgeText: "#090909",
      };
    }
    return {
      tag: `Part 2 · ${kmAt(segs, windInfo.stillIdx)}`,
      bigValue: stillCopy.feeling,
      subLabel: stillCopy.impact,
      rightStatLabel: "Airflow",
      rightStatValue: `${windInfo.stillVappMs.toFixed(1)} m/s`,
      badgeBg: "#ef4444",
      badgeText: "#ffffff",
    };
  })();

  const headlineText =
    kind === "unroll"
      ? isUnrolled
        ? unrollZoomPeak
          ? "Your hardest stretch"
          : `Unrolled ${data.distanceLabel}`
        : "Watch the route unroll"
      : kind === "hr"
        ? metrics.hasHr && hr.maxHr != null
          ? "Where your heart worked hardest"
          : "Where you moved fastest"
        : windPhase === "headwind"
          ? headCopy.headline
          : stillCopy.headline;

  const eyebrowText =
    kind === "unroll"
      ? "Unrolled effort"
      : kind === "hr"
        ? metrics.hasHr
          ? "Peak heart rate"
          : "Peak pace"
        : windPhase === "headwind"
          ? "Wind · Cooling airflow"
          : "Wind · Lowest airflow";

  const windPhaseProgress =
    windPhase === "headwind"
      ? Math.max(0, Math.min(1, windElapsed / WIND_HALF_SEC))
      : Math.max(0, Math.min(1, (windElapsed - WIND_HALF_SEC) / WIND_HALF_SEC));

  return (
    <div className="h-full w-full overflow-hidden px-3.5 sm:px-8 lg:px-14 pt-[calc(4.35rem+env(safe-area-inset-top,0px))] pb-[calc(0.9rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto select-none">
      <div className="h-full flex flex-col gap-2.5 min-h-0">
        {/* Bold Expressive Header */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.3, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2"
        >
          <div className="min-w-0">
            <p
              className="font-mono-tech text-[10px] sm:text-[11px] font-extrabold uppercase tracking-[0.14em]"
              style={{ color: accent }}
            >
              {eyebrowText}
            </p>
            <AnimatePresence mode="wait">
              <motion.h2
                key={headlineText}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={{ duration: 0.24, ease: WRAPPED_EASE }}
                className="mt-0.5 font-display font-extrabold text-[clamp(1.35rem,3.8vw,2.35rem)] leading-[1.02] tracking-[-0.03em] text-white truncate"
              >
                {headlineText}
              </motion.h2>
            </AnimatePresence>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            {kind === "unroll" && (
              <>
                {unrolledGeometry && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsUnrolled((u) => {
                        const next = !u;
                        if (!next) setUnrollZoomPeak(false);
                        return next;
                      });
                    }}
                    className="min-h-[32px] px-3 inline-flex items-center gap-1.5 border border-[#f8521e] bg-[#f8521e] text-[#090909] font-mono-tech text-[11px] font-extrabold uppercase tracking-[0.04em] cursor-pointer hover:bg-[#ff6a38] transition-colors"
                  >
                    {isUnrolled ? (
                      <>
                        <Minimize2 className="w-3.5 h-3.5" />
                        <span>Roll</span>
                      </>
                    ) : (
                      <>
                        <Maximize2 className="w-3.5 h-3.5" />
                        <span>Unroll</span>
                      </>
                    )}
                  </button>
                )}

                {isUnrolled && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setUnrollZoomPeak((z) => !z);
                    }}
                    className="min-h-[32px] px-2.5 inline-flex items-center gap-1.5 border border-white/25 bg-[#141519] text-white font-mono-tech text-[11px] font-bold cursor-pointer hover:bg-white/10 transition-colors"
                  >
                    {unrollZoomPeak ? (
                      <>
                        <ZoomOut className="w-3.5 h-3.5" />
                        <span>Whole route</span>
                      </>
                    ) : (
                      <>
                        <ZoomIn className="w-3.5 h-3.5" />
                        <span>Focus peak</span>
                      </>
                    )}
                  </button>
                )}

                <div
                  className="inline-flex border border-[#2f3033] bg-[#141519]"
                  role="radiogroup"
                  aria-label="Map layer"
                >
                  {(
                    [
                      { id: "effort" as WrappedColorMode, label: "Effort" },
                      { id: "pace" as WrappedColorMode, label: isCycling ? "Speed" : "Pace" },
                    ]
                  ).map((opt) => {
                    const active = layer === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={(e) => {
                          e.stopPropagation();
                          setLayer(opt.id);
                        }}
                        className={`min-h-[32px] px-2.5 sm:px-3 font-mono-tech text-[11px] font-bold cursor-pointer transition-colors ${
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
              </>
            )}

            {kind === "wind" && (
              <div
                className="inline-flex border border-white/20 bg-[#12151c]"
                role="tablist"
                aria-label="Wind highlight"
              >
                {(
                  [
                    { id: "headwind" as WindPhase, label: "Headwind", color: "#38bdf8", activeText: "#090909" },
                    { id: "still" as WindPhase, label: "Still air", color: "#ef4444", activeText: "#ffffff" },
                  ]
                ).map((tab) => {
                  const active = windPhase === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectWindPhase(tab.id);
                      }}
                      className="relative min-h-[32px] px-3 font-mono-tech text-[11px] font-extrabold uppercase tracking-[0.04em] cursor-pointer transition-colors overflow-hidden"
                      style={{
                        backgroundColor: active ? tab.color : "transparent",
                        color: active ? tab.activeText : "rgba(255,255,255,0.7)",
                      }}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </motion.div>

        {/* FULL-HERO 3D MAPLIBRE MAP */}
        <motion.div
          initial={{ opacity: 0, scale: 0.99 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ duration: 0.4, delay: 0.04, ease: WRAPPED_EASE }}
          className="relative flex-1 min-h-0 w-full"
        >
          <WrappedRouteMap
            segments={segs}
            unrollSegments={unrolledGeometry?.segments ?? null}
            unrolled={kind === "unroll" && isUnrolled}
            metrics={metrics}
            colorMode={layer}
            variant="interactive"
            focusRange={focusRange}
            focusOutlineColor={focusOutlineColor}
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
          />

          {/* Compact ramp legend top-right */}
          <div className="pointer-events-none absolute top-3 right-3 z-20 hidden sm:flex items-center gap-2 px-2.5 py-1.5 bg-[#090b10]/85 border border-white/15">
            <span className="font-mono-tech text-[9px] font-bold uppercase tracking-[0.06em] text-white/60">
              {activeRamp.low}
            </span>
            <div className="h-1.5 w-16" style={{ background: activeRamp.gradient }} />
            <span className="font-mono-tech text-[9px] font-bold uppercase tracking-[0.06em] text-white/75">
              {activeRamp.high}
            </span>
          </div>

          {/* 2-Phase Wind Split Progress Bar matching real map colors */}
          {kind === "wind" && (
            <div className="pointer-events-none absolute top-3 left-3 z-20 flex items-center gap-1.5 bg-[#090b10]/85 border border-white/15 px-2.5 py-1.5">
              <div className="w-12 h-1.5 bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-[#38bdf8]"
                  style={{
                    transformOrigin: "left center",
                    transform: `scaleX(${windPhase === "headwind" ? windPhaseProgress : 1})`,
                  }}
                />
              </div>
              <div className="w-12 h-1.5 bg-white/15 overflow-hidden">
                <div
                  className="h-full bg-[#ef4444]"
                  style={{
                    transformOrigin: "left center",
                    transform: `scaleX(${windPhase === "still" ? windPhaseProgress : 0})`,
                  }}
                />
              </div>
            </div>
          )}

          {/* Loud, Expressive Bottom Callout Overlay */}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 p-3 sm:p-5 bg-gradient-to-t from-[#08090c]/95 via-[#08090c]/65 to-transparent">
            <AnimatePresence mode="wait">
              <motion.div
                key={`${kind}-${windPhase}-${unrollZoomPeak}-${layer}`}
                initial={{ opacity: 0, y: 14, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.98 }}
                transition={{ duration: 0.28, ease: WRAPPED_EASE }}
                className="flex items-end justify-between gap-4"
              >
                <div className="min-w-0">
                  <span
                    className="inline-block px-2 py-0.5 font-mono-tech text-[10px] sm:text-[11px] font-extrabold uppercase tracking-[0.06em]"
                    style={{
                      backgroundColor: heroOverlay.badgeBg,
                      color: heroOverlay.badgeText,
                    }}
                  >
                    {heroOverlay.tag}
                  </span>
                  <div className="mt-1 font-display font-extrabold text-[clamp(1.9rem,5.5vw,3.6rem)] leading-[0.95] tracking-[-0.035em] text-white tabular-nums drop-shadow-[0_4px_18px_rgba(0,0,0,0.85)]">
                    {heroOverlay.bigValue}
                  </div>
                  <p className="mt-1 text-xs sm:text-sm font-semibold text-white/85 max-w-md line-clamp-1">
                    {heroOverlay.subLabel}
                  </p>
                </div>

                <div className="hidden sm:block text-right shrink-0 pb-0.5">
                  <span className="block font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em] text-white/55">
                    {heroOverlay.rightStatLabel}
                  </span>
                  <strong
                    className="block font-display font-extrabold text-2xl sm:text-3xl leading-none tabular-nums mt-0.5"
                    style={{ color: accent }}
                  >
                    {heroOverlay.rightStatValue}
                  </strong>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
