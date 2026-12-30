import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  GripVertical,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import type { DisciplineMode, SimulateResponse } from "../types/telemetry";
import type { MapFitnessContext } from "./ThermalMapViewport";
import {
  computeHeatPaceAnalysis,
  detectRouteHotSpots,
  formatElapsedTime,
  formatPaceOrSpeedValue,
  getRouteSegmentColor,
} from "../utils/heatInsights";
import { analyzeRouteGeometry, type DisplaySegment } from "../utils/routeGeometry";

interface ShareableCardSectionProps {
  simData: SimulateResponse | null;
  routeName: string;
  dateIso: string;
  startHour: number;
  tzLabel: string;
  targetSpeedMs: number;
  mode: DisciplineMode;
  fitnessContext?: MapFitnessContext | null;
  requestedFormat?: { format: CardFormat; seq: number } | null;
}

type CardFormat = "square" | "story" | "wide";
type CardColorMode = "effort" | "pace" | "hr" | "wind" | "wbgt";
type MetricKey =
  | "distance"
  | "time"
  | "pace"
  | "effort"
  | "temp"
  | "hr"
  | "cadence"
  | "elev"
  | "fluid";

const DEFAULT_METRIC_ORDER: MetricKey[] = [
  "distance",
  "time",
  "pace",
  "effort",
  "temp",
  "hr",
  "cadence",
  "elev",
  "fluid",
];

const DEFAULT_ACTIVE_METRICS: MetricKey[] = [
  "distance",
  "time",
  "pace",
  "effort",
  "temp",
  "hr",
];

const EFFORT_STOPS: Array<[number, string]> = [
  [0.0, "#2563eb"],
  [0.22, "#22c55e"],
  [0.45, "#facc15"],
  [0.66, "#f97316"],
  [0.85, "#ef4444"],
  [1.0, "#991b1b"],
];

const PACE_STOPS: Array<[number, string]> = [
  [0.0, "#0e7490"],
  [0.24, "#22d3ee"],
  [0.46, "#fef9c3"],
  [0.68, "#facc15"],
  [0.86, "#f97316"],
  [1.0, "#c2410c"],
];

const HR_STOPS: Array<[number, string]> = [
  [0.0, "#64748b"],
  [0.25, "#fecdd3"],
  [0.48, "#fda4af"],
  [0.68, "#fb7185"],
  [0.85, "#e11d48"],
  [1.0, "#881337"],
];

const WIND_STOPS: Array<[number, string]> = [
  [0.0, "#b91c1c"],
  [0.22, "#f97316"],
  [0.44, "#f8fafc"],
  [0.74, "#2589e6"],
  [1.0, "#143bb8"],
];

const WBGT_STOPS: Array<[number, string]> = [
  [0.0, "#9ca3af"],
  [0.3, "#e4daad"],
  [0.62, "#f59e0b"],
  [0.84, "#f15007"],
  [1.0, "#8e1b00"],
];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toH = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function interpolateStops(value: number, stops: Array<[number, string]>): string {
  if (value <= stops[0][0]) return stops[0][1];
  const last = stops[stops.length - 1];
  if (value >= last[0]) return last[1];
  for (let i = 0; i < stops.length - 1; i++) {
    const [v0, c0] = stops[i];
    const [v1, c1] = stops[i + 1];
    if (value >= v0 && value <= v1) {
      const t = (value - v0) / Math.max(1e-6, v1 - v0);
      const [r0, g0, b0] = hexToRgb(c0);
      const [r1, g1, b1] = hexToRgb(c1);
      return rgbToHex(r0 + (r1 - r0) * t, g0 + (g1 - g0) * t, b0 + (b1 - b0) * t);
    }
  }
  return last[1];
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  const next = sorted[Math.min(sorted.length - 1, base + 1)];
  return sorted[base] + (next - sorted[base]) * rest;
}

function smoothSeries(vals: number[], radius = 1): number[] {
  const n = vals.length;
  if (n <= 2) return vals.slice();
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let cnt = 0;
    const lo = Math.max(0, i - radius);
    const hi = Math.min(n - 1, i + radius);
    for (let j = lo; j <= hi; j++) {
      if (Number.isFinite(vals[j])) {
        sum += vals[j];
        cnt++;
      }
    }
    out[i] = cnt > 0 ? sum / cnt : vals[i];
  }
  return out;
}

function smoothSeriesMulti(vals: number[], radius: number, passes = 2): number[] {
  let out = vals.slice();
  for (let p = 0; p < passes; p++) out = smoothSeries(out, radius);
  return out;
}

function normalizePercentile(
  vals: number[],
  lowQ = 0.06,
  highQ = 0.94,
  minSpread = 1e-4
): { norm: number[]; low: number; high: number } {
  const finite = vals.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (finite.length < 2) {
    return { norm: vals.map(() => 0.45), low: finite[0] ?? 0, high: finite[0] ?? 0 };
  }
  const low = quantile(finite, lowQ);
  const high = quantile(finite, highQ);
  const spread = high - low;
  if (spread < minSpread) {
    return { norm: vals.map(() => 0.45), low, high };
  }
  return {
    norm: vals.map((v) =>
      Number.isFinite(v) ? Math.max(0, Math.min(1, (v - low) / spread)) : 0.45
    ),
    low,
    high,
  };
}

interface CardSegmentMetrics {
  effortNorm: number[];
  paceNorm: number[];
  hrNorm: number[];
  peakEffortIdx: number;
  peakPaceIdx: number;
  peakHrIdx: number;
  paceLowSecKm: number;
  paceHighSecKm: number;
  speedLowKmh: number;
  speedHighKmh: number;
  hrLowBpm: number;
  hrHighBpm: number;
}

function computeCardMetrics(
  segs: DisplaySegment[],
  isTrack: boolean,
  mode: DisciplineMode,
  fitnessContext?: MapFitnessContext | null
): CardSegmentMetrics {
  const n = segs.length;
  if (n === 0) {
    return {
      effortNorm: [],
      paceNorm: [],
      hrNorm: [],
      peakEffortIdx: 0,
      peakPaceIdx: 0,
      peakHrIdx: 0,
      paceLowSecKm: 300,
      paceHighSecKm: 240,
      speedLowKmh: 10,
      speedHighKmh: 30,
      hrLowBpm: 130,
      hrHighBpm: 175,
    };
  }

  const rawGrade = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const prev = segs[Math.max(0, i - 1)];
    const next = segs[Math.min(n - 1, i + 1)];
    const dDist = Math.max(10, next.cumDistM - prev.cumDistM);
    rawGrade[i] = Math.max(-0.22, Math.min(0.22, (next.ele - prev.ele) / dDist));
  }
  const grade = isTrack ? smoothSeries(rawGrade, 1) : smoothSeriesMulti(rawGrade, 3, 2);

  const rawSpeed = segs.map((s) => Math.max(0.6, Math.min(18, s.v_seg_ms)));
  const speed = isTrack ? rawSpeed : smoothSeriesMulti(rawSpeed, 2, 2);
  const paceStats = normalizePercentile(speed, 0.08, 0.92, 0.08);

  const gapRaw = speed.map((v, i) => {
    const g = grade[i];
    const slopeFactor = g >= 0 ? 1 + g * 4.5 : Math.max(0.75, 1 + g * 1.8);
    return v * slopeFactor;
  });

  const aeroRaw = segs.map((s) => Math.max(0, s.p_aero_w));
  const aeroSmooth = isTrack ? aeroRaw : smoothSeriesMulti(aeroRaw, 2, 2);

  const validHrCount = segs.filter((s) => s.hr != null && s.hr >= 45 && s.hr <= 220).length;
  const hasHr = n >= 2 && validHrCount >= Math.max(2, Math.floor(n * 0.3));
  let hrNorm = new Array<number>(n).fill(0.45);
  let hrSmooth: number[] | null = null;
  let hrLowBpm = 130;
  let hrHighBpm = 175;
  let peakHrIdx = 0;

  if (hasHr) {
    const filledHr = new Array<number>(n).fill(NaN);
    let lastValid = NaN;
    for (let i = 0; i < n; i++) {
      const h = segs[i].hr;
      if (h != null && h >= 45 && h <= 220) {
        filledHr[i] = h;
        lastValid = h;
      } else if (Number.isFinite(lastValid)) {
        filledHr[i] = lastValid;
      }
    }
    const firstValid = filledHr.find((h) => Number.isFinite(h)) ?? 140;
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(filledHr[i])) filledHr[i] = firstValid;
    }
    hrSmooth = isTrack ? filledHr : smoothSeriesMulti(filledHr, 2, 2);
    const hrStats = normalizePercentile(hrSmooth, 0.06, 0.94, 3.0);
    hrNorm = hrStats.norm;
    hrLowBpm = Math.round(hrStats.low);
    hrHighBpm = Math.round(hrStats.high);
    let maxH = -Infinity;
    for (let i = 0; i < n; i++) {
      if (hrSmooth[i] > maxH) {
        maxH = hrSmooth[i];
        peakHrIdx = i;
      }
    }
  }

  const REST_HR_BPM = 55;
  let routePeakHr = 0;
  if (hasHr && hrSmooth) {
    for (let i = 0; i < n; i++) {
      if (hrSmooth[i] > routePeakHr) routePeakHr = hrSmooth[i];
    }
  }
  const effectiveHrMax = Math.max(fitnessContext?.estHrMaxBpm ?? 188, routePeakHr, 170);
  const refSpeedMs =
    mode === "cycling"
      ? (fitnessContext?.medianRideSpeedMs ?? 7.5)
      : (fitnessContext?.medianRunSpeedMs ?? 3.2);
  const aeroCeilingW = mode === "cycling" ? 260 : 65;

  const absBlended = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const gapRatio = gapRaw[i] / Math.max(1.2, refSpeedMs);
    const gapAbs = Math.max(0, Math.min(1, (gapRatio - 0.58) / 0.8));
    const aeroAbs = Math.max(0, Math.min(1, aeroSmooth[i] / aeroCeilingW));
    if (hasHr && hrSmooth) {
      const hrr = Math.max(
        0,
        Math.min(1.06, (hrSmooth[i] - REST_HR_BPM) / Math.max(90, effectiveHrMax - REST_HR_BPM))
      );
      const hrAbs = Math.max(0, Math.min(1, (hrr - 0.3) / 0.68));
      absBlended[i] = Math.max(0, Math.min(1, 0.22 * hrAbs + 0.64 * gapAbs + 0.14 * aeroAbs));
    } else {
      absBlended[i] = Math.max(0, Math.min(1, 0.86 * gapAbs + 0.14 * aeroAbs));
    }
  }

  const effortRaw = isTrack ? absBlended : smoothSeriesMulti(absBlended, 2, 2);
  const relStats = normalizePercentile(effortRaw, 0.05, 0.95, 0.04);
  const effortNorm = effortRaw.map((absV, i) =>
    Math.max(0, Math.min(1, 0.38 * absV + 0.62 * relStats.norm[i]))
  );

  let peakEffortIdx = 0;
  let maxE = -Infinity;
  let peakPaceIdx = 0;
  let maxS = -Infinity;
  for (let i = 0; i < n; i++) {
    if (effortRaw[i] > maxE) {
      maxE = effortRaw[i];
      peakEffortIdx = i;
    }
    if (speed[i] > maxS) {
      maxS = speed[i];
      peakPaceIdx = i;
    }
  }

  return {
    effortNorm,
    paceNorm: paceStats.norm,
    hrNorm,
    peakEffortIdx,
    peakPaceIdx,
    peakHrIdx,
    paceLowSecKm: Math.round(1000 / Math.max(0.6, paceStats.low)),
    paceHighSecKm: Math.round(1000 / Math.max(0.6, paceStats.high)),
    speedLowKmh: Number((paceStats.low * 3.6).toFixed(1)),
    speedHighKmh: Number((paceStats.high * 3.6).toFixed(1)),
    hrLowBpm,
    hrHighBpm,
  };
}

function formatPaceCompact(secKm: number): string {
  const s = Math.round(secKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function formatSmartDistance(distM: number): { main: string; lower: string; roundedKm: string } {
  const km = distM / 1000;
  const nearest = Math.round(km);
  // Preserve classic half/full marathon decimals like 21.1 km / 42.2 km
  if (Math.abs(km - 21.1) <= 0.15 && Math.abs(km - 21) > 0.05) {
    return { main: "21.1 km", lower: "21.1 km", roundedKm: "21.1" };
  }
  if (Math.abs(km - 42.2) <= 0.15 && Math.abs(km - 42) > 0.05) {
    return { main: "42.2 km", lower: "42.2 km", roundedKm: "42.2" };
  }
  // Automatically round near-whole distances like 9.8, 9.9, 10.0, 10.1 -> 10K
  if (nearest >= 1 && (nearest - km <= 0.25 && nearest - km >= 0 || km - nearest <= 0.15 && km - nearest > 0)) {
    return { main: `${nearest}K`, lower: `${nearest}K`, roundedKm: `${nearest}` };
  }
  const fixed = km.toFixed(1);
  return { main: `${fixed} km`, lower: `${fixed} km`, roundedKm: fixed };
}

function formatClock(hourFloat: number): string {
  const totalMin = Math.round(hourFloat * 60);
  const h24 = Math.floor(totalMin / 60) % 24;
  const mins = totalMin % 60;
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(mins).padStart(2, "0")} ${suffix}`;
}

function formatReadableDate(dateIso: string): string {
  const parts = dateIso.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return dateIso;
  const dt = new Date(parts[0], parts[1] - 1, parts[2]);
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

function slugifyRouteName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/\([^)]*\)/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 36) || "route"
  );
}

function truncateCanvasText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (maxWidth <= 20) return "";
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 3 && ctx.measureText(`${out}…`).width > maxWidth) {
    out = out.slice(0, -1);
  }
  return `${out}…`;
}

function reorderKeys(order: MetricKey[], fromKey: MetricKey, toKey: MetricKey): MetricKey[] {
  if (fromKey === toKey) return order;
  const fromIdx = order.indexOf(fromKey);
  const toIdx = order.indexOf(toKey);
  if (fromIdx === -1 || toIdx === -1) return order;
  const next = order.slice();
  const [moved] = next.splice(fromIdx, 1);
  next.splice(toIdx, 0, moved);
  return next;
}

interface StatRect {
  key: MetricKey;
  x: number;
  y: number;
  w: number;
  h: number;
}

export const ShareableCardSection: React.FC<ShareableCardSectionProps> = ({
  simData,
  routeName,
  dateIso,
  startHour,
  tzLabel,
  targetSpeedMs,
  mode,
  fitnessContext = null,
  requestedFormat = null,
}) => {
  const [format, setFormat] = useState<CardFormat>("square");

  useEffect(() => {
    if (!requestedFormat) return;
    setFormat(requestedFormat.format);
  }, [requestedFormat]);
  const [colorMode, setColorMode] = useState<CardColorMode>("effort");
  const [customTitle, setCustomTitle] = useState("");
  const [customSubtitle, setCustomSubtitle] = useState("");
  const [metricOrder, setMetricOrder] = useState<MetricKey[]>(DEFAULT_METRIC_ORDER);
  const [activeMetrics, setActiveMetrics] = useState<MetricKey[]>(DEFAULT_ACTIVE_METRICS);
  const [showCustomize, setShowCustomize] = useState(false);

  const [dragKey, setDragKey] = useState<MetricKey | null>(null);
  const [dragOverKey, setDragOverKey] = useState<MetricKey | null>(null);
  const [canvasHoverKey, setCanvasHoverKey] = useState<MetricKey | null>(null);

  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [fontsLoaded, setFontsLoaded] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const statRectsRef = useRef<StatRect[]>([]);
  const statAnimRef = useRef<Map<MetricKey, { x: number; y: number }>>(new Map());
  const metricOrderRef = useRef<MetricKey[]>(metricOrder);
  const animRafRef = useRef<number | null>(null);
  const lastAnimTsRef = useRef<number>(0);
  const renderRef = useRef<() => void>(() => {});
  const canvasDragStateRef = useRef<{
    key: MetricKey;
    offsetX: number;
    offsetY: number;
    pointerX: number;
    pointerY: number;
    w: number;
    h: number;
    scale: number;
    lastSwapTs: number;
  } | null>(null);

  useEffect(() => {
    metricOrderRef.current = metricOrder;
  }, [metricOrder]);

  // Reset animated positions cleanly when switching canvas aspect ratios
  useEffect(() => {
    statAnimRef.current.clear();
  }, [format]);

  useEffect(() => {
    return () => {
      if (animRafRef.current !== null) {
        cancelAnimationFrame(animRafRef.current);
        animRafRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (active) setFontsLoaded(true);
      });
    } else {
      setFontsLoaded(true);
    }
    return () => {
      active = false;
    };
  }, []);

  const isTrack = useMemo(() => {
    const segs = simData?.segments;
    if (!segs?.length) return false;
    const avgStep =
      segs.reduce((acc, s) => acc + (s.dist_m && s.dist_m > 0 ? s.dist_m : 50), 0) / segs.length;
    return avgStep < 15;
  }, [simData]);

  // Always split overlapping lanes for crisp legibility
  const geometry = useMemo(() => {
    if (!simData?.segments.length) return null;
    return analyzeRouteGeometry(simData.segments, true);
  }, [simData]);

  // Clear custom title & note whenever a different route is loaded
  const routeKey = `${routeName}::${geometry ? Math.round(geometry.totalDistM) : 0}`;
  const prevRouteKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (prevRouteKeyRef.current !== null && prevRouteKeyRef.current !== routeKey) {
      setCustomTitle("");
      setCustomSubtitle("");
    }
    prevRouteKeyRef.current = routeKey;
  }, [routeKey]);

  const hotSpots = useMemo(() => {
    if (!simData?.segments.length) return null;
    return detectRouteHotSpots(simData.segments);
  }, [simData]);

  const paceAnalysis = useMemo(() => {
    if (!simData) return null;
    const effSpeed = simData.summary.mean_speed_ms || targetSpeedMs;
    return computeHeatPaceAnalysis(simData.summary, effSpeed, mode);
  }, [simData, targetSpeedMs, mode]);

  const { hasHr, avgHr, maxHr, hasCadence, avgCadence, maxCadence, totalDurationSec } =
    useMemo(() => {
      if (!simData?.segments.length) {
        return {
          hasHr: false,
          avgHr: null as number | null,
          maxHr: null as number | null,
          hasCadence: false,
          avgCadence: null as number | null,
          maxCadence: null as number | null,
          totalDurationSec: 0,
        };
      }
      const n = simData.segments.length;
      const minSamples = Math.max(3, Math.floor(n * 0.25));

      const hrs = simData.segments
        .map((s) => s.hr)
        .filter((v): v is number => v != null && Number.isFinite(v) && v > 30);
      const hrOk = hrs.length >= minSamples;
      const meanHr = hrOk ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null;
      const peakHr = hrOk ? Math.round(Math.max(...hrs)) : null;

      const cads = simData.segments
        .map((s) => s.cadence)
        .filter((v): v is number => v != null && Number.isFinite(v) && v > 20);
      const cadOk = cads.length >= minSamples;
      const meanCad = cadOk ? Math.round(cads.reduce((a, b) => a + b, 0) / cads.length) : null;
      const peakCad = cadOk ? Math.round(Math.max(...cads)) : null;

      let durSec = 0;
      for (const s of simData.segments) {
        const stepM = s.dist_m && s.dist_m > 0 ? s.dist_m : 50;
        durSec += stepM / Math.max(0.5, s.v_seg_ms || targetSpeedMs || 3.0);
      }

      return {
        hasHr: hrOk,
        avgHr: meanHr,
        maxHr: peakHr,
        hasCadence: cadOk,
        avgCadence: meanCad,
        maxCadence: peakCad,
        totalDurationSec: Math.round(durSec),
      };
    }, [simData, targetSpeedMs]);

  useEffect(() => {
    if (!hasHr && colorMode === "hr") {
      setColorMode("effort");
    }
  }, [hasHr, colorMode]);

  const cardMetrics = useMemo(() => {
    if (!geometry?.segments.length) return null;
    return computeCardMetrics(geometry.segments, isTrack, mode, fitnessContext);
  }, [geometry, isTrack, mode, fitnessContext]);

  const routeMiniMaps = useMemo(() => {
    const segs = geometry?.segments;
    if (!segs || segs.length < 2 || !cardMetrics) return null;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (const s of segs) {
      if (s.visLat < minLat) minLat = s.visLat;
      if (s.visLat > maxLat) maxLat = s.visLat;
      if (s.visLon < minLon) minLon = s.visLon;
      if (s.visLon > maxLon) maxLon = s.visLon;
    }

    const W = 64;
    const H = 44;
    const padX = 7;
    const padY = 6;
    const midLat = (minLat + maxLat) * 0.5;
    const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const spanLon = Math.max(1e-5, (maxLon - minLon) * cosLat);
    const spanLat = Math.max(1e-5, maxLat - minLat);
    const scale = Math.min((W - padX * 2) / spanLon, (H - padY * 2) / spanLat);
    const ox = (W - spanLon * scale) * 0.5;
    const oy = (H - spanLat * scale) * 0.5;

    const project = (s: DisplaySegment) => ({
      x: ox + (s.visLon - minLon) * cosLat * scale,
      y: oy + (maxLat - s.visLat) * scale,
    });

    const maxSegs = 64;
    const step = Math.max(1, Math.floor((segs.length - 1) / maxSegs));
    const sampleIdx: number[] = [];
    for (let i = 0; i < segs.length - 1; i += step) sampleIdx.push(i);
    if (sampleIdx[sampleIdx.length - 1] !== segs.length - 1) {
      sampleIdx.push(segs.length - 1);
    }

    const pts = sampleIdx.map((i) => project(segs[i]));
    const outlinePath = pts
      .map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");

    type ColoredSeg = { x1: number; y1: number; x2: number; y2: number; color: string };
    const buildMode = (m: CardColorMode): ColoredSeg[] => {
      const out: ColoredSeg[] = [];
      for (let k = 0; k < sampleIdx.length - 1; k++) {
        const i = sampleIdx[k];
        const a = pts[k];
        const b = pts[k + 1];
        let color = "#ff5f1f";
        if (m === "effort") {
          color = interpolateStops(cardMetrics.effortNorm[i] ?? 0.45, EFFORT_STOPS);
        } else if (m === "pace") {
          color = interpolateStops(cardMetrics.paceNorm[i] ?? 0.45, PACE_STOPS);
        } else if (m === "hr") {
          color = hasHr ? interpolateStops(cardMetrics.hrNorm[i] ?? 0.45, HR_STOPS) : "#525252";
        } else {
          color = getRouteSegmentColor(segs[i], m);
        }
        out.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y, color });
      }
      return out;
    };

    return {
      width: W,
      height: H,
      outlinePath,
      byMode: {
        effort: buildMode("effort"),
        pace: buildMode("pace"),
        hr: buildMode("hr"),
        wind: buildMode("wind"),
        wbgt: buildMode("wbgt"),
      } as Record<CardColorMode, ColoredSeg[]>,
    };
  }, [geometry, cardMetrics, hasHr]);

  const effectiveColorMode: CardColorMode =
    colorMode === "hr" && !hasHr ? "effort" : colorMode;

  const toggleMetric = (key: MetricKey) => {
    setActiveMetrics((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleReset = () => {
    setFormat("square");
    setColorMode("effort");
    setCustomTitle("");
    setCustomSubtitle("");
    setMetricOrder(DEFAULT_METRIC_ORDER);
    setActiveMetrics(DEFAULT_ACTIVE_METRICS);
  };

  const metricLabel = useCallback(
    (key: MetricKey): string => {
      switch (key) {
        case "distance":
          return "Distance";
        case "time":
          return "Time";
        case "pace":
          return mode === "cycling" ? "Speed" : "Pace";
        case "effort":
          return "True Effort";
        case "temp":
          return "Temp";
        case "hr":
          return "Heart Rate";
        case "cadence":
          return "Cadence";
        case "elev":
          return "Elevation";
        case "fluid":
          return "Fluid Loss";
      }
    },
    [mode]
  );

  const isMetricAvailable = useCallback(
    (key: MetricKey): boolean => {
      if (key === "hr") return hasHr && avgHr != null;
      if (key === "cadence") return hasCadence && avgCadence != null;
      return true;
    },
    [hasHr, avgHr, hasCadence, avgCadence]
  );

  const dimensions = useMemo(() => {
    if (format === "story") return { w: 1080, h: 1920 };
    if (format === "wide") return { w: 1920, h: 1080 };
    return { w: 1080, h: 1080 };
  }, [format]);

  const renderCard = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !simData || !geometry || !paceAnalysis || !cardMetrics) return;

    const W = dimensions.w;
    const H = dimensions.h;
    canvas.width = W;
    canvas.height = H;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const isStory = format === "story";
    const isWide = format === "wide";
    const accentHex = "#f8521e";

    // Permanently locked Carbon Dark poster palette
    const palette = {
      bg: "#0f0f0f",
      panel: "#171719",
      border: "#2f3033",
      strongBorder: "#f5f5f3",
      ink: "#f5f5f3",
      muted: "#a1a4a9",
      highlightBg: "#e4daad",
      highlightInk: "#040301",
      highlightSub: "#363636",
    };

    // Locked dark map frame for consistent high-contrast route readability
    const mapBg = "#0a0a0b";
    const gridColor = "rgba(255,255,255,0.065)";

    const pad = isWide ? 72 : 64;
    const contentW = W - pad * 2;

    // Outer background + crisp poster frame
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = palette.strongBorder;
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 20, W - 40, H - 40);

    const smartDist = formatSmartDistance(geometry.totalDistM);
    const cadUnit = mode === "cycling" ? "rpm" : "spm";

    const metricDict: Record<
      MetricKey,
      { key: MetricKey; label: string; value: string; highlight?: boolean }
    > = {
      distance: {
        key: "distance",
        label: "Distance",
        value: smartDist.main,
      },
      time: {
        key: "time",
        label: "Time",
        value: formatElapsedTime(totalDurationSec),
      },
      pace: {
        key: "pace",
        label: mode === "cycling" ? "Route speed" : "Route pace",
        value: formatPaceOrSpeedValue(paceAnalysis.actualSpeedMs, mode),
      },
      effort: {
        key: "effort",
        label: "True effort (12°C)",
        value: formatPaceOrSpeedValue(paceAnalysis.coolEquivalentSpeedMs, mode),
        highlight: true,
      },
      temp: {
        key: "temp",
        label: "Air temp",
        value: `${simData.summary.ta_mean_c.toFixed(1)} °C`,
      },
      hr: {
        key: "hr",
        label: "Avg heart rate",
        value: avgHr != null ? `${avgHr} bpm` : "--",
      },
      cadence: {
        key: "cadence",
        label: "Avg cadence",
        value: avgCadence != null ? `${avgCadence} ${cadUnit}` : "--",
      },
      elev: {
        key: "elev",
        label: "Elevation gain",
        value: `${simData.summary.ele_gain_m} m`,
      },
      fluid: {
        key: "fluid",
        label: "Est. fluid loss",
        value: `${simData.summary.total_fluid_loss_l.toFixed(2)} L`,
      },
    };

    const selectedMetrics = metricOrder
      .filter((k) => activeMetrics.includes(k) && isMetricAvailable(k))
      .map((k) => metricDict[k]);

    // 1. Header Bar
    let y = pad + 4;
    ctx.fillStyle = accentHex;
    ctx.fillRect(pad, y + 2, 22, 22);

    ctx.fillStyle = palette.ink;
    ctx.font = "800 32px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText("HeatRunner", pad + 36, y + 24);

    ctx.fillStyle = palette.muted;
    ctx.font = "600 22px 'JetBrains Mono', monospace";
    ctx.textAlign = "right";
    const dateLine = `${formatReadableDate(dateIso)} · ${formatClock(startHour)} ${tzLabel}`;
    ctx.fillText(dateLine, W - pad, y + 22);

    y += 46;
    ctx.strokeStyle = palette.border;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(pad, y);
    ctx.lineTo(W - pad, y);
    ctx.stroke();

    // 2. Title & Optional Custom Note (leave note space blank unless user types one)
    const defaultTitle = routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim() || "Activity Route";
    const displayTitle = customTitle.trim() || defaultTitle;
    const displaySub = customSubtitle.trim();

    y += isWide ? 54 : 50;
    ctx.fillStyle = palette.ink;
    ctx.font = isStory
      ? "800 52px 'Plus Jakarta Sans', sans-serif"
      : isWide
        ? "800 48px 'Plus Jakarta Sans', sans-serif"
        : "800 42px 'Plus Jakarta Sans', sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(truncateCanvasText(ctx, displayTitle, contentW), pad, y);

    y += 34;
    if (displaySub) {
      ctx.fillStyle = palette.muted;
      ctx.font = "600 22px 'JetBrains Mono', monospace";
      ctx.fillText(truncateCanvasText(ctx, displaySub, contentW), pad, y);
    }

    // Helper: dark route map panel (grid + elevation ribbon + split route + markers + legend)
    const drawMapPanel = (mapX: number, mapY: number, mapW: number, mapH: number) => {
      ctx.fillStyle = mapBg;
      ctx.fillRect(mapX, mapY, mapW, mapH);
      ctx.strokeStyle = palette.border;
      ctx.lineWidth = 2;
      ctx.strokeRect(mapX, mapY, mapW, mapH);

      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      const gStep = isWide ? 64 : 56;
      ctx.beginPath();
      for (let gx = mapX + gStep; gx < mapX + mapW; gx += gStep) {
        ctx.moveTo(gx, mapY);
        ctx.lineTo(gx, mapY + mapH);
      }
      for (let gy = mapY + gStep; gy < mapY + mapH; gy += gStep) {
        ctx.moveTo(mapX, gy);
        ctx.lineTo(mapX + mapW, gy);
      }
      ctx.stroke();

      const segs = geometry.segments;
      if (segs.length < 2) return;

      const elevH = isStory ? 86 : isWide ? 82 : 62;
      const legendH = 44;

      // Subtle elevation ribbon
      const eles = segs.map((s) => s.ele);
      const minE = Math.min(...eles);
      const maxE = Math.max(...eles);
      const spanE = Math.max(8, maxE - minE);
      const epX = mapX + 20;
      const epW = mapW - 40;
      const epBot = mapY + mapH - legendH - 10;
      const epTop = epBot - elevH;

      ctx.save();
      ctx.beginPath();
      ctx.moveTo(epX, epBot);
      for (let i = 0; i < segs.length; i++) {
        const px = epX + (i / Math.max(1, segs.length - 1)) * epW;
        const py = epBot - ((segs[i].ele - minE) / spanE) * (elevH * 0.85) - 2;
        ctx.lineTo(px, py);
      }
      ctx.lineTo(epX + epW, epBot);
      ctx.closePath();
      ctx.fillStyle = "rgba(255,255,255,0.08)";
      ctx.fill();

      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const px = epX + (i / Math.max(1, segs.length - 1)) * epW;
        const py = epBot - ((segs[i].ele - minE) / spanE) * (elevH * 0.85) - 2;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = "rgba(255,255,255,0.42)";
      ctx.font = "600 13px 'JetBrains Mono', monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillText(`↑ ${Math.round(maxE)}m`, epX + epW, epTop);
      ctx.restore();

      // Project route into map panel
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const s of segs) {
        if (s.visLat < minLat) minLat = s.visLat;
        if (s.visLat > maxLat) maxLat = s.visLat;
        if (s.visLon < minLon) minLon = s.visLon;
        if (s.visLon > maxLon) maxLon = s.visLon;
      }
      const midLat = (minLat + maxLat) * 0.5;
      const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
      const spanLon = Math.max(1e-5, (maxLon - minLon) * cosLat);
      const spanLat = Math.max(1e-5, maxLat - minLat);

      const mPadX = 68;
      const mPadTop = 50;
      const mPadBot = 28 + elevH + legendH;
      const usableW = Math.max(80, mapW - mPadX * 2);
      const usableH = Math.max(80, mapH - mPadTop - mPadBot);
      const scale = Math.min(usableW / spanLon, usableH / spanLat);
      const drawnW = spanLon * scale;
      const drawnH = spanLat * scale;
      const ox = mapX + (mapW - drawnW) * 0.5;
      const oy = mapY + mPadTop + (usableH - drawnH) * 0.5;

      const pts = segs.map((s) => ({
        x: ox + (s.visLon - minLon) * cosLat * scale,
        y: oy + (maxLat - s.visLat) * scale,
      }));

      // Locked medium line weight
      const segStroke = isStory ? 10 : isWide ? 11 : 8.5;

      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Casing
      ctx.strokeStyle = "rgba(0,0,0,0.92)";
      ctx.lineWidth = segStroke + (isStory ? 8 : 6);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.stroke();

      // Colored route segments
      ctx.lineWidth = segStroke;
      for (let i = 0; i < segs.length - 1; i++) {
        let color = accentHex;
        if (effectiveColorMode === "effort") {
          color = interpolateStops(cardMetrics.effortNorm[i] ?? 0.45, EFFORT_STOPS);
        } else if (effectiveColorMode === "pace") {
          color = interpolateStops(cardMetrics.paceNorm[i] ?? 0.45, PACE_STOPS);
        } else if (effectiveColorMode === "hr") {
          color = interpolateStops(cardMetrics.hrNorm[i] ?? 0.45, HR_STOPS);
        } else {
          color = getRouteSegmentColor(segs[i], effectiveColorMode);
        }
        ctx.strokeStyle = color;
        ctx.beginPath();
        ctx.moveTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
        ctx.stroke();
      }

      // Peak marker matched to active map layer
      let markerIdx = hotSpots?.hottest.midIdx ?? 0;
      let markerColor = accentHex;
      if (effectiveColorMode === "effort") {
        markerIdx = cardMetrics.peakEffortIdx;
        markerColor = "#dc2626";
      } else if (effectiveColorMode === "pace") {
        markerIdx = cardMetrics.peakPaceIdx;
        markerColor = "#f97316";
      } else if (effectiveColorMode === "hr") {
        markerIdx = cardMetrics.peakHrIdx;
        markerColor = "#e11d48";
      } else if (effectiveColorMode === "wind" && hotSpots) {
        markerIdx = hotSpots.breeziest.midIdx;
        markerColor = "#2589e6";
      }

      const hp = pts[markerIdx];
      if (hp) {
        const [mr, mg, mb] = hexToRgb(markerColor);
        ctx.fillStyle = `rgba(${mr}, ${mg}, ${mb}, 0.28)`;
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 20, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = markerColor;
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(hp.x, hp.y, 8.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }

      // Color ramp legend bar
      const legX = mapX + 22;
      const legY = mapY + mapH - 36;
      const legW = Math.min(230, mapW * 0.34);
      const legH = 12;
      const grad = ctx.createLinearGradient(legX, 0, legX + legW, 0);

      let stops = EFFORT_STOPS;
      let legLabel = "Low effort  →  All-out";
      if (effectiveColorMode === "pace") {
        stops = PACE_STOPS;
        legLabel =
          mode === "cycling"
            ? `${cardMetrics.speedLowKmh}  →  ${cardMetrics.speedHighKmh} km/h`
            : `${formatPaceCompact(cardMetrics.paceLowSecKm)}  →  ${formatPaceCompact(cardMetrics.paceHighSecKm)} /km`;
      } else if (effectiveColorMode === "hr") {
        stops = HR_STOPS;
        legLabel = `${cardMetrics.hrLowBpm}  →  ${cardMetrics.hrHighBpm} bpm`;
      } else if (effectiveColorMode === "wind") {
        stops = WIND_STOPS;
        legLabel = "Still air  →  Cool headwind";
      } else if (effectiveColorMode === "wbgt") {
        stops = WBGT_STOPS;
        legLabel = "Cooler  →  Peak heat";
      }
      for (const [pos, col] of stops) grad.addColorStop(pos, col);

      ctx.fillStyle = grad;
      ctx.fillRect(legX, legY, legW, legH);
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1;
      ctx.strokeRect(legX, legY, legW, legH);

      ctx.fillStyle = "#d7d8d8";
      ctx.font = "600 16px 'JetBrains Mono', monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(
        truncateCanvasText(ctx, legLabel, mapW - legW - 60),
        legX + legW + 14,
        legY + 6
      );

      ctx.restore();
    };

    // Helper: clean metric tiles (label + bold value only, zero crumbs) with live iOS-style slide/lift animation
    const rects: StatRect[] = [];
    let needsMoreAnim = false;

    const drawSingleTile = (
      m: { key: MetricKey; label: string; value: string; highlight?: boolean },
      cx: number,
      cy: number,
      cardW: number,
      cardH: number,
      labelSize: number,
      valueSize: number,
      opts?: { lifted?: boolean; scale?: number; chipDrop?: boolean }
    ) => {
      const lifted = opts?.lifted ?? false;
      const scale = opts?.scale ?? 1;
      const chipDrop = opts?.chipDrop ?? false;

      ctx.save();
      if (lifted || scale !== 1) {
        const midX = cx + cardW * 0.5;
        const midY = cy + cardH * 0.5;
        ctx.translate(midX, midY);
        ctx.scale(scale, scale);
        ctx.translate(-midX, -midY);
      }

      if (lifted) {
        ctx.shadowColor = "rgba(0, 0, 0, 0.42)";
        ctx.shadowBlur = 34;
        ctx.shadowOffsetX = 0;
        ctx.shadowOffsetY = 16;
      }

      ctx.fillStyle = m.highlight ? palette.highlightBg : palette.panel;
      ctx.fillRect(cx, cy, cardW, cardH);

      // Clear shadow before border & text so they stay razor sharp
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;

      ctx.strokeStyle = lifted || chipDrop
        ? accentHex
        : m.highlight
          ? accentHex
          : palette.border;
      ctx.lineWidth = lifted || chipDrop ? 4 : m.highlight ? 3 : 2;
      if (chipDrop) {
        ctx.setLineDash([10, 6]);
      }
      ctx.strokeRect(cx, cy, cardW, cardH);
      ctx.setLineDash([]);

      const textMain = m.highlight ? palette.highlightInk : palette.ink;
      const textSub = m.highlight ? palette.highlightSub : palette.muted;

      ctx.fillStyle = textSub;
      ctx.font = `600 ${labelSize}px 'JetBrains Mono', monospace`;
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText(
        truncateCanvasText(ctx, m.label, cardW - 40),
        cx + 22,
        cy + Math.round(cardH * 0.36)
      );

      ctx.fillStyle = textMain;
      ctx.font = `800 ${valueSize}px 'JetBrains Mono', monospace`;
      ctx.fillText(
        truncateCanvasText(ctx, m.value, cardW - 40),
        cx + 22,
        cy + Math.round(cardH * 0.72)
      );

      ctx.restore();
    };

    const drawMetricsGrid = (
      gx: number,
      gy: number,
      gw: number,
      gh: number,
      preferCols: number
    ) => {
      const count = selectedMetrics.length;
      if (count === 0) return;

      const cols = Math.min(preferCols, count);
      const rows = Math.ceil(count / cols);
      const gap = isWide ? 22 : 18;
      const cardW = (gw - gap * (cols - 1)) / cols;
      const cardH = (gh - gap * (rows - 1)) / rows;

      const labelSize = Math.round(Math.max(16, Math.min(23, cardH * 0.14)));
      const valueSize = Math.round(Math.max(30, Math.min(54, cardH * 0.32)));

      const activeDrag = canvasDragStateRef.current;
      const animMap = statAnimRef.current;
      const now = performance.now();
      const dt = lastAnimTsRef.current > 0 ? Math.min(0.05, (now - lastAnimTsRef.current) / 1000) : 0.016;
      const lerpAlpha = 1 - Math.exp(-20 * dt);

      // Compute canonical slot rects first
      const targetByKey = new Map<MetricKey, { x: number; y: number }>();
      selectedMetrics.forEach((m, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const tx = gx + col * (cardW + gap);
        const ty = gy + row * (cardH + gap);
        rects.push({ key: m.key, x: tx, y: ty, w: cardW, h: cardH });
        targetByKey.set(m.key, { x: tx, y: ty });
      });

      // Prune hidden keys
      for (const k of Array.from(animMap.keys())) {
        if (!targetByKey.has(k)) animMap.delete(k);
      }

      // Draw dashed empty slot outline where the dragged tile will snap on release
      if (activeDrag) {
        const slot = targetByKey.get(activeDrag.key);
        if (slot) {
          ctx.save();
          ctx.fillStyle = "rgba(255,255,255,0.04)";
          ctx.fillRect(slot.x, slot.y, cardW, cardH);
          ctx.strokeStyle = accentHex;
          ctx.globalAlpha = 0.55;
          ctx.lineWidth = 3;
          ctx.setLineDash([12, 8]);
          ctx.strokeRect(slot.x + 2, slot.y + 2, cardW - 4, cardH - 4);
          ctx.setLineDash([]);
          ctx.restore();
        }
      }

      // Draw all non-dragged tiles smoothly gliding to their target slots
      let draggedMetric: (typeof selectedMetrics)[number] | null = null;
      for (const m of selectedMetrics) {
        if (activeDrag && activeDrag.key === m.key) {
          draggedMetric = m;
          continue;
        }
        const target = targetByKey.get(m.key)!;
        let cur = animMap.get(m.key);
        if (!cur) {
          cur = { x: target.x, y: target.y };
          animMap.set(m.key, cur);
        } else {
          const dx = target.x - cur.x;
          const dy = target.y - cur.y;
          if (Math.hypot(dx, dy) > 0.5) {
            cur.x += dx * lerpAlpha;
            cur.y += dy * lerpAlpha;
            needsMoreAnim = true;
          } else {
            cur.x = target.x;
            cur.y = target.y;
          }
        }
        const chipDrop = !activeDrag && dragOverKey === m.key && dragKey !== null && dragKey !== m.key;
        drawSingleTile(m, cur.x, cur.y, cardW, cardH, labelSize, valueSize, { chipDrop });
      }

      // Draw dragged tile LAST on top with lifted scale + elevation shadow following pointer live
      if (activeDrag && draggedMetric) {
        const dx = activeDrag.pointerX - activeDrag.offsetX;
        const dy = activeDrag.pointerY - activeDrag.offsetY;
        activeDrag.scale += (1.06 - activeDrag.scale) * (1 - Math.exp(-22 * dt));
        if (Math.abs(1.06 - activeDrag.scale) > 0.002) {
          needsMoreAnim = true;
        }
        // Keep its animated origin synced to drop location so release glides cleanly
        animMap.set(draggedMetric.key, { x: dx, y: dy });
        drawSingleTile(draggedMetric, dx, dy, cardW, cardH, labelSize, valueSize, {
          lifted: true,
          scale: activeDrag.scale,
        });
      }
    };

    // Layout cleanly fills full card height (no toughest stretch banner)
    const bodyTop = y + (isWide ? 34 : 28);
    const bodyBottom = H - pad;
    const bodyH = Math.max(200, bodyBottom - bodyTop);

    if (isWide) {
      if (selectedMetrics.length === 0) {
        drawMapPanel(pad, bodyTop, contentW, bodyH);
      } else {
        const gapX = 36;
        const mapW = Math.round(contentW * 0.58);
        const gridW = contentW - mapW - gapX;
        drawMapPanel(pad, bodyTop, mapW, bodyH);
        const wideCols = selectedMetrics.length <= 3 ? 1 : 2;
        drawMetricsGrid(pad + mapW + gapX, bodyTop, gridW, bodyH, wideCols);
      }
    } else if (isStory) {
      if (selectedMetrics.length === 0) {
        drawMapPanel(pad, bodyTop, contentW, bodyH);
      } else {
        const rows = Math.ceil(selectedMetrics.length / 2);
        const mapShare = rows >= 4 ? 0.44 : rows === 3 ? 0.54 : rows === 2 ? 0.66 : 0.78;
        const mapH = Math.round(bodyH * mapShare);
        const gridTop = bodyTop + mapH + 36;
        drawMapPanel(pad, bodyTop, contentW, mapH);
        drawMetricsGrid(pad, gridTop, contentW, bodyBottom - gridTop, 2);
      }
    } else {
      if (selectedMetrics.length === 0) {
        drawMapPanel(pad, bodyTop, contentW, bodyH);
      } else {
        const rows = Math.ceil(selectedMetrics.length / 3);
        const mapShare = rows >= 3 ? 0.44 : rows === 2 ? 0.56 : 0.72;
        const mapH = Math.round(bodyH * mapShare);
        const gridTop = bodyTop + mapH + 26;
        drawMapPanel(pad, bodyTop, contentW, mapH);
        drawMetricsGrid(pad, gridTop, contentW, bodyBottom - gridTop, 3);
      }
    }

    statRectsRef.current = rects;
    lastAnimTsRef.current = performance.now();

    if (needsMoreAnim || canvasDragStateRef.current !== null) {
      if (animRafRef.current === null) {
        animRafRef.current = requestAnimationFrame(() => {
          animRafRef.current = null;
          renderRef.current();
        });
      }
    }
  }, [
    simData,
    geometry,
    paceAnalysis,
    cardMetrics,
    hotSpots,
    dimensions,
    format,
    effectiveColorMode,
    customTitle,
    customSubtitle,
    metricOrder,
    activeMetrics,
    isMetricAvailable,
    dragKey,
    dragOverKey,
    avgHr,
    avgCadence,
    totalDurationSec,
    routeName,
    dateIso,
    startHour,
    tzLabel,
    mode,
  ]);

  renderRef.current = renderCard;

  useEffect(() => {
    renderCard();
  }, [renderCard, fontsLoaded]);

  const kickoffAnim = () => {
    if (animRafRef.current === null) {
      lastAnimTsRef.current = performance.now();
      animRafRef.current = requestAnimationFrame(() => {
        animRafRef.current = null;
        renderRef.current();
      });
    }
  };

  // Convert client coordinates into internal canvas coordinate space
  const clientToCanvas = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((clientX - rect.left) / rect.width) * canvas.width,
      y: ((clientY - rect.top) / rect.height) * canvas.height,
    };
  };

  const hitTestStat = (clientX: number, clientY: number): StatRect | null => {
    const pt = clientToCanvas(clientX, clientY);
    if (!pt) return null;
    for (const r of statRectsRef.current) {
      if (pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) {
        return r;
      }
    }
    return null;
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = clientToCanvas(e.clientX, e.clientY);
    const hit = hitTestStat(e.clientX, e.clientY);
    if (!pt || !hit) return;

    const animPos = statAnimRef.current.get(hit.key) ?? { x: hit.x, y: hit.y };
    canvasDragStateRef.current = {
      key: hit.key,
      offsetX: pt.x - animPos.x,
      offsetY: pt.y - animPos.y,
      pointerX: pt.x,
      pointerY: pt.y,
      w: hit.w,
      h: hit.h,
      scale: 1,
      lastSwapTs: 0,
    };
    setDragKey(hit.key);
    setDragOverKey(hit.key);
    e.currentTarget.setPointerCapture(e.pointerId);
    kickoffAnim();
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activeDrag = canvasDragStateRef.current;
    if (activeDrag) {
      const pt = clientToCanvas(e.clientX, e.clientY);
      if (!pt) return;
      activeDrag.pointerX = pt.x;
      activeDrag.pointerY = pt.y;

      // Live swap as soon as dragged tile's center crosses into another tile's slot
      const centerX = pt.x - activeDrag.offsetX + activeDrag.w * 0.5;
      const centerY = pt.y - activeDrag.offsetY + activeDrag.h * 0.5;
      const now = performance.now();
      if (now - activeDrag.lastSwapTs >= 110) {
        for (const r of statRectsRef.current) {
          if (r.key === activeDrag.key) continue;
          const padX = r.w * 0.08;
          const padY = r.h * 0.08;
          if (
            centerX >= r.x + padX &&
            centerX <= r.x + r.w - padX &&
            centerY >= r.y + padY &&
            centerY <= r.y + r.h - padY
          ) {
            activeDrag.lastSwapTs = now;
            setMetricOrder((prev) => reorderKeys(prev, activeDrag.key, r.key));
            break;
          }
        }
      }
      kickoffAnim();
      return;
    }

    const hit = hitTestStat(e.clientX, e.clientY);
    const hitKey = hit?.key ?? null;
    if (hitKey !== canvasHoverKey) {
      setCanvasHoverKey(hitKey);
    }
  };

  const handleCanvasPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const activeDrag = canvasDragStateRef.current;
    if (!activeDrag) return;
    canvasDragStateRef.current = null;
    setDragKey(null);
    setDragOverKey(null);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    kickoffAnim();
  };

  if (!simData || !geometry || !paceAnalysis) {
    return null;
  }

  const handleDownloadPng = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Snap tiles cleanly into their exact final slots with no drag overlay before export
    canvasDragStateRef.current = null;
    for (const r of statRectsRef.current) {
      statAnimRef.current.set(r.key, { x: r.x, y: r.y });
    }
    setDragKey(null);
    setDragOverKey(null);
    renderCard();
    canvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `heatrunner-${slugifyRouteName(customTitle.trim() || routeName)}-${format}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      setDownloadStatus("Saved PNG");
      window.setTimeout(() => setDownloadStatus(null), 2200);
    }, "image/png");
  };

  const handleCopyPng = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard?.write ||
        typeof ClipboardItem === "undefined"
      ) {
        setCopyStatus("Use Download PNG in this browser");
        window.setTimeout(() => setCopyStatus(null), 3000);
        return;
      }
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!blob) throw new Error("Canvas export failed");
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      setCopyStatus("Image copied!");
      window.setTimeout(() => setCopyStatus(null), 2400);
    } catch {
      setCopyStatus("Clipboard blocked. Use Download PNG.");
      window.setTimeout(() => setCopyStatus(null), 3000);
    }
  };

  const btnClass = (active: boolean) =>
    `min-h-[42px] sm:min-h-[34px] px-2.5 text-xs sm:text-[11px] font-bold cursor-pointer whitespace-nowrap transition-colors ${
      active
        ? "bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)] shadow-[inset_0_-2px_0_var(--orange-vivid)]"
        : "text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
    }`;

  const colorOptions: Array<{ id: CardColorMode; label: string; disabled?: boolean }> = [
    { id: "effort", label: "Effort" },
    { id: "pace", label: mode === "cycling" ? "Speed" : "Pace" },
    { id: "hr", label: "HR", disabled: !hasHr },
    { id: "wind", label: "Wind" },
    { id: "wbgt", label: "Heat" },
  ];

  const orderedAvailableMetrics = metricOrder.filter((k) => isMetricAvailable(k));

  return (
    <section
      id="sec-share-card"
      className="col-span-12 scroll-mt-12 bg-[var(--white)] text-[var(--black-ink)] px-4 py-6 sm:px-8 sm:py-7 font-mono-tech"
      aria-label="Shareable summary card"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 border-b border-[var(--black-ink)]/15 pb-3">
        <h2 className="font-display text-xl font-extrabold tracking-tight text-[var(--black-ink)]">
          Shareable summary card
        </h2>
        {showCustomize && (
          <button
            type="button"
            onClick={handleReset}
            className="min-h-[36px] sm:min-h-0 inline-flex items-center gap-1.5 text-xs sm:text-[11px] font-bold text-[var(--grey-mid)] hover:text-[var(--black-ink)] cursor-pointer transition-colors"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Reset</span>
          </button>
        )}
      </div>

      <div className="mt-5 sm:mt-6 grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Live Canvas Preview — stat cards can also be dragged directly on the preview */}
        <div className="lg:col-span-7 flex flex-col items-center justify-center bg-[var(--cream-tab)]/45 border border-[var(--black-ink)]/20 p-5 sm:p-8 lg:sticky lg:top-6">
          <canvas
            ref={canvasRef}
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerCancel={handleCanvasPointerUp}
            onPointerLeave={() => {
              if (!canvasDragStateRef.current) setCanvasHoverKey(null);
            }}
            className={`block border border-[var(--black-ink)]/20 shadow-lg h-auto touch-none select-none ${
              dragKey
                ? "cursor-grabbing"
                : canvasHoverKey
                  ? "cursor-grab"
                  : "cursor-default"
            } ${
              format === "story"
                ? "w-full max-w-[240px] sm:max-w-[300px]"
                : format === "wide"
                  ? "w-full max-w-[560px]"
                  : "w-full max-w-[340px] sm:max-w-[460px]"
            }`}
            aria-label="Preview of shareable HeatRunner summary image. Drag stat cards to rearrange them."
          />
        </div>

        {/* Customization & Export Controls */}
        <div className="lg:col-span-5 flex flex-col gap-3.5 sm:gap-3">
          {/* Collapsible Customize Toggle */}
          <button
            type="button"
            onClick={() => setShowCustomize((prev) => !prev)}
            aria-expanded={showCustomize}
            className={`w-full min-h-[46px] sm:min-h-[40px] inline-flex items-center justify-between gap-2 border px-3.5 text-sm sm:text-xs font-bold cursor-pointer transition-colors ${
              showCustomize
                ? "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)]"
                : "border-[var(--input-border)] bg-[var(--surface-sub)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)]"
            }`}
          >
            <span className="inline-flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2.2} />
              <span>Customize</span>
            </span>
            {showCustomize ? (
              <ChevronUp className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2.2} />
            ) : (
              <ChevronDown className="w-4 h-4 sm:w-3.5 sm:h-3.5" strokeWidth={2.2} />
            )}
          </button>

          {showCustomize && (
            <div className="flex flex-col gap-4 border border-[var(--black-ink)]/15 bg-[var(--surface-sub)]/60 p-3.5 sm:p-4">
              {/* Format */}
              <div className="flex flex-col gap-1.5 sm:gap-1">
                <span className="text-xs sm:text-[11px] text-[var(--grey-mid)]">Format</span>
                <div className="grid grid-cols-3 border border-[var(--input-border)] divide-x divide-[var(--panel-border)] bg-[var(--white)]">
                  <button
                    type="button"
                    onClick={() => setFormat("square")}
                    className={btnClass(format === "square")}
                  >
                    <span className="sm:hidden">1:1</span>
                    <span className="hidden sm:inline">Square 1:1</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormat("story")}
                    className={btnClass(format === "story")}
                  >
                    <span className="sm:hidden">9:16</span>
                    <span className="hidden sm:inline">Story 9:16</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormat("wide")}
                    className={btnClass(format === "wide")}
                  >
                    <span className="sm:hidden">16:9</span>
                    <span className="hidden sm:inline">Wide 16:9</span>
                  </button>
                </div>
              </div>

              {/* Route Color Map Layer with Mini Colored Route Previews */}
              <div className="flex flex-col gap-1.5 sm:gap-1">
                <span className="text-xs sm:text-[11px] text-[var(--grey-mid)]">Route map</span>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                  {colorOptions.map((opt) => {
                    const active = effectiveColorMode === opt.id;
                    const miniSegs = routeMiniMaps?.byMode[opt.id] ?? [];
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={opt.disabled}
                        onClick={() => setColorMode(opt.id)}
                        aria-pressed={active}
                        className={`flex flex-col items-stretch overflow-hidden border cursor-pointer transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
                          active
                            ? "border-[var(--orange-vivid)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)] shadow-[inset_0_-2px_0_var(--orange-vivid)]"
                            : "border-[var(--input-border)] bg-[var(--white)] text-[var(--black-ink)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/50"
                        }`}
                      >
                        <div className="w-full bg-[#0b0b0b] border-b border-black/40 p-1">
                          {routeMiniMaps ? (
                            <svg
                              viewBox={`0 0 ${routeMiniMaps.width} ${routeMiniMaps.height}`}
                              className="w-full h-auto block"
                              aria-hidden="true"
                            >
                              <path
                                d={routeMiniMaps.outlinePath}
                                fill="none"
                                stroke="#000000"
                                strokeWidth={4.2}
                                strokeLinecap="round"
                                strokeLinejoin="round"
                              />
                              {miniSegs.map((seg, idx) => (
                                <line
                                  key={idx}
                                  x1={seg.x1}
                                  y1={seg.y1}
                                  x2={seg.x2}
                                  y2={seg.y2}
                                  stroke={seg.color}
                                  strokeWidth={2.5}
                                  strokeLinecap="round"
                                />
                              ))}
                            </svg>
                          ) : (
                            <div className="w-full aspect-[64/44] bg-[#161616]" />
                          )}
                        </div>
                        <span className="py-1.5 px-1 text-[11px] sm:text-[10px] font-bold text-center whitespace-nowrap">
                          {opt.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Draggable & Toggleable Stat Chips */}
              <div className="flex flex-col gap-2 sm:gap-1.5 pt-2 sm:pt-1 border-t border-[var(--black-ink)]/10">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs sm:text-[11px] text-[var(--grey-mid)]">Stats shown</span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {orderedAvailableMetrics.map((key) => {
                    const active = activeMetrics.includes(key);
                    const isDragging = dragKey === key;
                    const isDropTarget = dragOverKey === key && dragKey !== null && dragKey !== key;
                    return (
                      <button
                        key={key}
                        type="button"
                        draggable
                        onDragStart={(e) => {
                          setDragKey(key);
                          setDragOverKey(key);
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", key);
                        }}
                        onDragOver={(e) => {
                          e.preventDefault();
                          e.dataTransfer.dropEffect = "move";
                          if (dragOverKey !== key) setDragOverKey(key);
                        }}
                        onDrop={(e) => {
                          e.preventDefault();
                          const fromKey = (dragKey || e.dataTransfer.getData("text/plain")) as MetricKey;
                          if (fromKey && fromKey !== key) {
                            setMetricOrder((prev) => reorderKeys(prev, fromKey, key));
                          }
                          setDragKey(null);
                          setDragOverKey(null);
                        }}
                        onDragEnd={() => {
                          setDragKey(null);
                          setDragOverKey(null);
                        }}
                        onClick={() => toggleMetric(key)}
                        aria-pressed={active}
                        className={`min-h-[40px] sm:min-h-[32px] px-3 sm:pl-1.5 sm:pr-2.5 inline-flex items-center gap-1 text-xs sm:text-[11px] font-bold border cursor-grab active:cursor-grabbing whitespace-nowrap transition-all ${
                          active
                            ? "border-[var(--ctrl-active-border)] bg-[var(--ctrl-active-bg)] text-[var(--ctrl-active-text)]"
                            : "border-[var(--panel-border)] bg-[var(--white)] text-[var(--grey-dark)] hover:border-[var(--input-border)] hover:text-[var(--black-ink)]"
                        } ${isDragging ? "opacity-45 scale-95" : ""} ${
                          isDropTarget ? "ring-2 ring-[var(--orange-safety)] ring-offset-1" : ""
                        }`}
                      >
                        <GripVertical
                          className={`hidden sm:block w-3 h-3 shrink-0 ${active ? "text-white/60" : "text-[var(--grey-mid)]"}`}
                        />
                        <span>{metricLabel(key)}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional Custom Title & Subtitle */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-2.5 pt-2 sm:pt-1 border-t border-[var(--black-ink)]/10">
                <label className="flex flex-col gap-1">
                  <span className="text-xs sm:text-[11px] text-[var(--grey-mid)]">Custom title</span>
                  <input
                    type="text"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder={routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim() || "Route name"}
                    maxLength={48}
                    className="min-h-[44px] sm:min-h-[34px] px-3 sm:px-2.5 text-[16px] sm:text-xs bg-[var(--white)] border border-[var(--input-border)] text-[var(--black-ink)] placeholder:text-[var(--grey-mid)]/70 focus:outline-none focus:border-[var(--orange-safety)]"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs sm:text-[11px] text-[var(--grey-mid)]">Custom note</span>
                  <input
                    type="text"
                    value={customSubtitle}
                    onChange={(e) => setCustomSubtitle(e.target.value)}
                    placeholder="Optional note"
                    maxLength={56}
                    className="min-h-[44px] sm:min-h-[34px] px-3 sm:px-2.5 text-[16px] sm:text-xs bg-[var(--white)] border border-[var(--input-border)] text-[var(--black-ink)] placeholder:text-[var(--grey-mid)]/70 focus:outline-none focus:border-[var(--orange-safety)]"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Export Actions */}
          <div className="pt-3 border-t border-[var(--panel-border)] flex flex-col gap-2.5 sm:gap-2">
            <button
              type="button"
              onClick={handleDownloadPng}
              className="w-full min-h-[48px] sm:min-h-[44px] inline-flex items-center justify-center gap-2 border border-[var(--panel-border)] bg-[var(--orange-safety)] hover:bg-[var(--orange-vivid)] text-[var(--fixed-black)] px-4 py-2.5 text-[15px] sm:text-sm font-bold cursor-pointer whitespace-nowrap transition-colors"
            >
              {downloadStatus ? (
                <>
                  <Check className="w-4 h-4" strokeWidth={2.5} />
                  <span>{downloadStatus}</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" strokeWidth={2.25} />
                  <span>
                    Download PNG ({dimensions.w}×{dimensions.h})
                  </span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleCopyPng}
              className="w-full min-h-[44px] sm:min-h-[40px] inline-flex items-center justify-center gap-2 border border-[var(--black-ink)]/25 bg-[var(--white)] hover:bg-[var(--cream-tab)] hover:border-[var(--black-ink)]/60 text-[var(--black-ink)] px-4 py-2 text-sm sm:text-xs font-bold cursor-pointer whitespace-nowrap transition-colors"
            >
              {copyStatus === "Image copied!" ? (
                <Check className="w-4 h-4 text-[#15803d]" strokeWidth={2.5} />
              ) : (
                <Copy className="w-4 h-4" strokeWidth={2.2} />
              )}
              <span>{copyStatus ?? "Copy Image to Clipboard"}</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
