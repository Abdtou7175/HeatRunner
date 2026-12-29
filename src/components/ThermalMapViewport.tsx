import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pause, Play, SkipForward, X } from "lucide-react";
import {
  Map as MapLibreMap,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { DisciplineMode, EnrichResponse, SimulateResponse } from "../types/telemetry";
import {
  analyzeRouteGeometry,
  applyUnrollGeometry,
  type DisplaySegment,
  type RouteGeometryAnalysis,
} from "../utils/routeGeometry";
import { formatHourClock } from "../utils/timezone";

// Fix Vite pre-bundling breaking MapLibre's relative worker URL resolution
setWorkerUrl(maplibreWorkerUrl);

export interface MapPreviewPending {
  fromHour: number;
  toHour: number;
}

export interface MapPreviewTransition {
  id: number;
  fromHour: number;
  toHour: number;
  fromSim: SimulateResponse;
  toSim: SimulateResponse;
}

export interface MapFitnessContext {
  ctl?: number;
  estHrMaxBpm?: number;
  medianRunSpeedMs?: number | null;
  medianRideSpeedMs?: number | null;
}

interface ThermalMapViewportProps {
  simData: SimulateResponse | null;
  enrichData: EnrichResponse | null;
  mode?: DisciplineMode;
  isLoading: boolean;
  fitnessContext?: MapFitnessContext | null;
  previewPending?: MapPreviewPending | null;
  previewTransition?: MapPreviewTransition | null;
  onRevertPreview?: (hour: number) => void;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngleDeg(a: number, b: number, t: number): number {
  const diff = ((((b - a) % 360) + 540) % 360) - 180;
  return (((a + diff * t) % 360) + 360) % 360;
}

function degToCardinal(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

function interpolateSimData(
  fromSim: SimulateResponse,
  toSim: SimulateResponse,
  t: number
): SimulateResponse {
  if (fromSim.segments.length !== toSim.segments.length) {
    return t < 0.5 ? fromSim : toSim;
  }
  const n = toSim.segments.length;
  const segments = new Array(n);
  for (let i = 0; i < n; i++) {
    const a = fromSim.segments[i];
    const b = toSim.segments[i];
    segments[i] = {
      ...b,
      ta_c: Number(lerp(a.ta_c, b.ta_c, t).toFixed(1)),
      td_c: Number(lerp(a.td_c, b.td_c, t).toFixed(1)),
      rh_pct: Number(lerp(a.rh_pct, b.rh_pct, t).toFixed(1)),
      wind_10m_ms: Number(lerp(a.wind_10m_ms, b.wind_10m_ms, t).toFixed(1)),
      wind_from_deg: Math.round(lerpAngleDeg(a.wind_from_deg, b.wind_from_deg, t)),
      wbgt_eff: Number(lerp(a.wbgt_eff, b.wbgt_eff, t).toFixed(2)),
      v_app_ms: Number(lerp(a.v_app_ms, b.v_app_ms, t).toFixed(2)),
      deadzone: t < 0.5 ? a.deadzone : b.deadzone,
    };
  }
  const sa = fromSim.summary;
  const sb = toSim.summary;
  return {
    ...toSim,
    summary: {
      ...sb,
      ta_mean_c: Number(lerp(sa.ta_mean_c, sb.ta_mean_c, t).toFixed(1)),
      td_mean_c: Number(lerp(sa.td_mean_c, sb.td_mean_c, t).toFixed(1)),
      rh_mean_pct: Number(lerp(sa.rh_mean_pct, sb.rh_mean_pct, t).toFixed(1)),
      wind_10m_mean_ms: Number(lerp(sa.wind_10m_mean_ms, sb.wind_10m_mean_ms, t).toFixed(1)),
      wind_from_mean_deg: Math.round(lerpAngleDeg(sa.wind_from_mean_deg, sb.wind_from_mean_deg, t)),
      wind_from_start_deg:
        sa.wind_from_start_deg != null && sb.wind_from_start_deg != null
          ? Math.round(lerpAngleDeg(sa.wind_from_start_deg, sb.wind_from_start_deg, t))
          : sb.wind_from_start_deg,
      wind_from_end_deg:
        sa.wind_from_end_deg != null && sb.wind_from_end_deg != null
          ? Math.round(lerpAngleDeg(sa.wind_from_end_deg, sb.wind_from_end_deg, t))
          : sb.wind_from_end_deg,
      wind_shift_deg:
        sa.wind_shift_deg != null && sb.wind_shift_deg != null
          ? Math.round(lerp(sa.wind_shift_deg, sb.wind_shift_deg, t))
          : sb.wind_shift_deg,
      wind_speed_start_ms:
        sa.wind_speed_start_ms != null && sb.wind_speed_start_ms != null
          ? Number(lerp(sa.wind_speed_start_ms, sb.wind_speed_start_ms, t).toFixed(1))
          : sb.wind_speed_start_ms,
      wind_speed_end_ms:
        sa.wind_speed_end_ms != null && sb.wind_speed_end_ms != null
          ? Number(lerp(sa.wind_speed_end_ms, sb.wind_speed_end_ms, t).toFixed(1))
          : sb.wind_speed_end_ms,
      v_app_mean_ms: Number(lerp(sa.v_app_mean_ms, sb.v_app_mean_ms, t).toFixed(2)),
      mean_wbgt_c: Number(lerp(sa.mean_wbgt_c, sb.mean_wbgt_c, t).toFixed(2)),
      peak_wbgt_c: Number(lerp(sa.peak_wbgt_c, sb.peak_wbgt_c, t).toFixed(2)),
      deadzone_count: Math.round(lerp(sa.deadzone_count, sb.deadzone_count, t)),
    },
    segments,
  };
}

type BasemapChoice = "esri-dark" | "esri-satellite" | "schematic";
type MapColorMode = "effort" | "pace" | "hr" | "wind";

interface GeoFeature<G> {
  type: "Feature";
  properties: Record<string, string | number | boolean>;
  geometry: G;
}

const EMPTY_FC = {
  type: "FeatureCollection" as const,
  features: [],
};

type GeoDataArg = Parameters<GeoJSONSource["setData"]>[0];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toH = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

function lerpHexColor(a: string, b: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  if (clamped <= 0) return a;
  if (clamped >= 1) return b;
  const [r0, g0, b0] = hexToRgb(a);
  const [r1, g1, b1] = hexToRgb(b);
  return rgbToHex(r0 + (r1 - r0) * clamped, g0 + (g1 - g0) * clamped, b0 + (b1 - b0) * clamped);
}

function easeOutCubic(t: number): number {
  const inv = 1 - Math.max(0, Math.min(1, t));
  return 1 - inv * inv * inv;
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

// Distinct color ramps per map layer so Effort, Pace, HR, and Wind never look alike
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

function stopsToCssGradient(stops: Array<[number, string]>): string {
  return `linear-gradient(90deg, ${stops
    .map(([v, c]) => `${c} ${Math.round(v * 100)}%`)
    .join(", ")})`;
}

interface MapSegmentMetrics {
  hasHr: boolean;
  hasEffortVariation: boolean;
  hasPaceVariation: boolean;
  effortNorm: number[];
  effortRaw: number[];
  effortPeakTie: number[];
  effortScore: number[];
  effortMinScore: number;
  effortMaxScore: number;
  paceNorm: number[];
  hrNorm: number[];
  gradePct: number[];
  paceLowSecKm: number;
  paceHighSecKm: number;
  speedLowKmh: number;
  speedHighKmh: number;
  hrLowBpm: number;
  hrHighBpm: number;
  meanHrBpm: number | null;
  meanSpeedMs: number;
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
  for (let p = 0; p < passes; p++) {
    out = smoothSeries(out, radius);
  }
  return out;
}

/**
 * Only enable 3D DEM terrain & hillshading when the route actually climbs significant hills or
 * mountains; flat/rolling runs stay crisp and flat with zero DEM noise.
 */
function hasSignificantElevation(segs: DisplaySegment[]): boolean {
  if (segs.length < 4) return false;
  const eles = smoothSeriesMulti(
    segs.map((s) => s.ele),
    3,
    2
  );
  let minEle = Infinity;
  let maxEle = -Infinity;
  let cumGain = 0;
  for (let i = 0; i < eles.length; i++) {
    if (eles[i] < minEle) minEle = eles[i];
    if (eles[i] > maxEle) maxEle = eles[i];
    if (i > 0) {
      const d = eles[i] - eles[i - 1];
      if (d > 0) cumGain += d;
    }
  }
  const eleSpan = maxEle - minEle;
  return eleSpan >= 45 || cumGain >= 85;
}

function normalizePercentile(
  vals: number[],
  lowQ = 0.06,
  highQ = 0.94,
  minSpread = 1e-4
): { norm: number[]; low: number; high: number; hasVariation: boolean } {
  const finite = vals.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (finite.length < 2) {
    return { norm: vals.map(() => 0.45), low: finite[0] ?? 0, high: finite[0] ?? 0, hasVariation: false };
  }
  const low = quantile(finite, lowQ);
  const high = quantile(finite, highQ);
  const spread = high - low;
  if (spread < minSpread) {
    return { norm: vals.map(() => 0.45), low, high, hasVariation: false };
  }
  return {
    norm: vals.map((v) =>
      Number.isFinite(v) ? Math.max(0, Math.min(1, (v - low) / spread)) : 0.45
    ),
    low,
    high,
    hasVariation: true,
  };
}

function computeMapMetrics(
  segs: DisplaySegment[],
  isTrack = false,
  mode: DisciplineMode = "running",
  fitnessContext?: MapFitnessContext | null
): MapSegmentMetrics {
  const n = segs.length;
  if (n === 0) {
    return {
      hasHr: false,
      hasEffortVariation: false,
      hasPaceVariation: false,
      effortNorm: [],
      effortRaw: [],
      effortPeakTie: [],
      effortScore: [],
      effortMinScore: 0,
      effortMaxScore: 0,
      paceNorm: [],
      hrNorm: [],
      gradePct: [],
      paceLowSecKm: 300,
      paceHighSecKm: 240,
      speedLowKmh: 10,
      speedHighKmh: 30,
      hrLowBpm: 130,
      hrHighBpm: 175,
      meanHrBpm: null,
      meanSpeedMs: 0,
    };
  }

  // Segment-to-segment grade from elevation delta and cumulative distance
  const rawGrade = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const prev = segs[Math.max(0, i - 1)];
    const next = segs[Math.min(n - 1, i + 1)];
    const dDist = Math.max(10, next.cumDistM - prev.cumDistM);
    const dEle = next.ele - prev.ele;
    rawGrade[i] = Math.max(-0.22, Math.min(0.22, dEle / dDist));
  }
  const grade = isTrack ? smoothSeries(rawGrade, 1) : smoothSeriesMulti(rawGrade, 3, 2);
  const gradePct = grade.map((g) => Number((g * 100).toFixed(1)));

  // Speed & grade-adjusted metabolic cost (uphill adds significant effort even as speed drops)
  // Track intervals keep raw high-resolution speed so short surges/recoveries never smear together.
  const rawSpeed = segs.map((s) => Math.max(0.6, Math.min(18, s.v_seg_ms)));
  const speed = isTrack ? rawSpeed : smoothSeriesMulti(rawSpeed, 2, 2);
  const meanSpeedMs = speed.reduce((a, b) => a + b, 0) / n;

  const paceStats = normalizePercentile(speed, 0.08, 0.92, 0.08);
  const speedLowKmh = Number((paceStats.low * 3.6).toFixed(1));
  const speedHighKmh = Number((paceStats.high * 3.6).toFixed(1));
  const paceLowSecKm = Math.round(1000 / Math.max(0.6, paceStats.low));
  const paceHighSecKm = Math.round(1000 / Math.max(0.6, paceStats.high));

  // Grade-adjusted speed factor (Minetti-inspired linear slope for visual clarity)
  const gapRaw = speed.map((v, i) => {
    const g = grade[i];
    const slopeFactor = g >= 0 ? 1 + g * 4.5 : Math.max(0.75, 1 + g * 1.8);
    return v * slopeFactor;
  });
  const gapStats = normalizePercentile(gapRaw, 0.06, 0.94, 0.06);

  // Aero / headwind power proxy
  const aeroRaw = segs.map((s) => Math.max(0, s.p_aero_w));
  const aeroSmooth = isTrack ? aeroRaw : smoothSeriesMulti(aeroRaw, 2, 2);
  const aeroStats = normalizePercentile(aeroSmooth, 0.08, 0.92, 3.0);

  // Heart rate channel (requires >=30% valid coverage)
  const validHrCount = segs.filter((s) => s.hr != null && s.hr >= 45 && s.hr <= 220).length;
  const hasHr = n >= 2 && validHrCount >= Math.max(2, Math.floor(n * 0.3));
  let hrNorm = new Array<number>(n).fill(0.45);
  let hrSmooth: number[] | null = null;
  let hrLowBpm = 130;
  let hrHighBpm = 175;
  let hrRawLow = 130;
  let hrRawHigh = 175;
  let meanHrBpm: number | null = null;

  if (hasHr) {
    const filledHr = new Array<number>(n).fill(NaN);
    let sumHr = 0;
    let cntHr = 0;
    let lastValid = NaN;
    for (let i = 0; i < n; i++) {
      const h = segs[i].hr;
      if (h != null && h >= 45 && h <= 220) {
        filledHr[i] = h;
        lastValid = h;
        sumHr += h;
        cntHr++;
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
    hrRawLow = hrStats.low;
    hrRawHigh = hrStats.high;
    hrLowBpm = Math.round(hrStats.low);
    hrHighBpm = Math.round(hrStats.high);
    meanHrBpm = cntHr > 0 ? Math.round(sumHr / cntHr) : null;
  }

  // Physiologically anchored Effort (0..100) using athlete HRmax & Strava median pace:
  // Easy runs stay genuinely low-to-moderate (e.g. 25–55/100) while max intervals/races reach 100/100.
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
  const tieBlended = new Array<number>(n);

  for (let i = 0; i < n; i++) {
    const gapRatio = gapRaw[i] / Math.max(1.2, refSpeedMs);
    const gapAbs = Math.max(0, Math.min(1, (gapRatio - 0.58) / 0.8));
    const aeroAbs = Math.max(0, Math.min(1, aeroSmooth[i] / aeroCeilingW));
    const gapUnclipped = Math.max(0, (gapRatio - 0.58) / 0.8);
    const aeroUnclipped = Math.max(0, aeroSmooth[i] / aeroCeilingW);

    if (hasHr && hrSmooth) {
      const hrr = Math.max(0, Math.min(1.06, (hrSmooth[i] - REST_HR_BPM) / Math.max(90, effectiveHrMax - REST_HR_BPM)));
      const hrAbs = Math.max(0, Math.min(1, (hrr - 0.3) / 0.68));
      const hrUnclipped = Math.max(0, (hrr - 0.3) / 0.68);
      // Pace/grade (64%) + headwind/aero (14%) lead so surges & hills stand out instead of cardiac drift;
      // HR stays a light supporting signal (22%).
      absBlended[i] = Math.max(0, Math.min(1, 0.22 * hrAbs + 0.64 * gapAbs + 0.14 * aeroAbs));
      tieBlended[i] = 0.22 * hrUnclipped + 0.64 * gapUnclipped + 0.14 * aeroUnclipped;
    } else {
      absBlended[i] = Math.max(0, Math.min(1, 0.86 * gapAbs + 0.14 * aeroAbs));
      tieBlended[i] = 0.86 * gapUnclipped + 0.14 * aeroUnclipped;
    }
  }

  const effortRaw = isTrack ? absBlended : smoothSeriesMulti(absBlended, 2, 2);
  const effortPeakTie = isTrack ? tieBlended : smoothSeriesMulti(tieBlended, 2, 2);
  const effortScore = effortRaw.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 100));

  let effortMinScore = 100;
  let effortMaxScore = 0;
  for (let i = 0; i < n; i++) {
    if (effortScore[i] < effortMinScore) effortMinScore = effortScore[i];
    if (effortScore[i] > effortMaxScore) effortMaxScore = effortScore[i];
  }
  if (effortMinScore > effortMaxScore) {
    effortMinScore = 0;
    effortMaxScore = 0;
  }

  // Blend 38% absolute fitness-anchored intensity with 62% within-run relative contrast so
  // easy vs hard parts of any run span clearly contrasting hues while true 0–100 scores stay calibrated.
  const relStats = normalizePercentile(effortRaw, 0.05, 0.95, 0.04);
  const effortNorm = effortRaw.map((absV, i) =>
    Math.max(0, Math.min(1, 0.38 * absV + 0.62 * relStats.norm[i]))
  );

  return {
    hasHr,
    hasEffortVariation: relStats.hasVariation || effortMaxScore - effortMinScore >= 4,
    hasPaceVariation: paceStats.hasVariation,
    effortNorm,
    effortRaw,
    effortPeakTie,
    effortScore,
    effortMinScore,
    effortMaxScore,
    paceNorm: paceStats.norm,
    hrNorm,
    gradePct,
    paceLowSecKm,
    paceHighSecKm,
    speedLowKmh,
    speedHighKmh,
    hrLowBpm,
    hrHighBpm,
    meanHrBpm,
    meanSpeedMs,
  };
}

function formatPaceSec(secKm: number): string {
  const s = Math.round(secKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function segmentColorHex(
  seg: DisplaySegment,
  colorMode: MapColorMode,
  metrics?: MapSegmentMetrics,
  posIdx?: number
): string {
  if (colorMode === "wind") {
    let reliefNorm = 0;
    if (!seg.deadzone && seg.v_app_ms > 0.65) {
      if (seg.windAlign < 0) {
        const headwindMs = Math.max(0, -seg.windAlign * seg.wind_10m_ms);
        const headFrac = Math.min(1, Math.pow(headwindMs / 7.5, 0.72));
        reliefNorm = 0.44 + 0.56 * headFrac;
      } else {
        const crossVApp = Math.hypot(seg.v_seg_ms, seg.wind_10m_ms);
        const tailFrac = Math.max(
          0,
          Math.min(1, (seg.v_app_ms - 0.65) / Math.max(0.8, crossVApp - 0.65))
        );
        reliefNorm = 0.44 * tailFrac;
      }
    }
    return interpolateStops(reliefNorm, [
      [0.0, "#b91c1c"],
      [0.11, "#ef4444"],
      [0.22, "#f97316"],
      [0.33, "#facc15"],
      [0.44, "#f8fafc"],
      [0.53, "#bae6fd"],
      [0.63, "#60a5fa"],
      [0.74, "#2589e6"],
      [0.86, "#1d4ed8"],
      [1.0, "#143bb8"],
    ]);
  }

  const i = posIdx ?? seg.idx;
  let norm = 0.45;
  let stops = EFFORT_STOPS;
  if (colorMode === "effort") {
    norm = metrics?.effortNorm[i] ?? 0.45;
    stops = EFFORT_STOPS;
  } else if (colorMode === "pace") {
    norm = metrics?.paceNorm[i] ?? 0.45;
    stops = PACE_STOPS;
  } else if (colorMode === "hr") {
    norm = metrics?.hrNorm[i] ?? 0.45;
    stops = HR_STOPS;
  }
  return interpolateStops(norm, stops);
}

function createArrowImageData(): { width: number; height: number; data: Uint8Array } {
  const size = 26;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return { width: size, height: size, data: new Uint8Array(size * size * 4) };
  }
  ctx.clearRect(0, 0, size, size);
  // MapLibre symbol-placement: line aligns +X (rightward arrow) with forward line bearing
  ctx.beginPath();
  ctx.moveTo(6, 5);
  ctx.lineTo(21, 13);
  ctx.lineTo(6, 21);
  ctx.lineTo(10.5, 13);
  ctx.closePath();

  ctx.lineJoin = "round";
  ctx.lineWidth = 3.2;
  ctx.strokeStyle = "#040301";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.fill();

  const img = ctx.getImageData(0, 0, size, size);
  return { width: size, height: size, data: new Uint8Array(img.data.buffer) };
}

function ensureArrowImage(map: MapLibreMap) {
  if (typeof document === "undefined") return;
  if (!map.hasImage("route-arrow")) {
    map.addImage("route-arrow", createArrowImageData(), { pixelRatio: 2 });
  }
}

interface LayerMorphState {
  fromMode: MapColorMode;
  toMode: MapColorMode;
  t: number; // 0..1 eased progress
}

interface BuildGeoOptions {
  replayProgressIdx?: number | null;
  layerMorph?: LayerMorphState | null;
}

function computeMetricHeightForMode(
  seg: DisplaySegment,
  colorMode: MapColorMode,
  metrics: MapSegmentMetrics,
  idx: number
): number {
  if (colorMode === "wind") {
    return Math.max(14, (6.5 - Math.min(6.0, seg.v_app_ms)) * 15);
  }
  if (colorMode === "effort") {
    const e = Math.max(0, Math.min(1, metrics.effortNorm[idx] ?? 0.45));
    // Sculptural rise on hard efforts without towering walls that overwhelm the route
    return 12 + Math.pow(e, 1.55) * 102;
  }
  const normVal =
    colorMode === "pace"
      ? metrics.paceNorm[idx] ?? 0.45
      : metrics.hrNorm[idx] ?? 0.45;
  return 16 + normVal * 78;
}

function buildRouteGeoJson(
  analysis: RouteGeometryAnalysis,
  colorMode: MapColorMode,
  splitActive: boolean,
  metrics: MapSegmentMetrics,
  options?: BuildGeoOptions
) {
  const segs = analysis.segments;
  if (segs.length < 2) {
    return {
      centerlineCollection: EMPTY_FC,
      ribbonCollection: EMPTY_FC,
      lineCollection: EMPTY_FC,
      arrowCollection: EMPTY_FC,
      deadzoneCollection: EMPTY_FC,
    };
  }

  const ribbonFeatures: Array<GeoFeature<{ type: "Polygon"; coordinates: number[][][] }>> = [];
  const lineFeatures: Array<GeoFeature<{ type: "LineString"; coordinates: number[][] }>> = [];
  const deadzoneFeatures: Array<GeoFeature<{ type: "Point"; coordinates: number[] }>> = [];

  const isUnrolled = Boolean(analysis.isUnrolled);
  const unrollRatio = analysis.unrollSpanRatio ?? 1;
  const isSplit = !isUnrolled && splitActive && analysis.hasOverlap;
  // Scale ribbon width cleanly for 3–4+ parallel loops, or boost proportionally when unrolled across the map
  const halfWidthDeg = isUnrolled
    ? 0.000148 * Math.min(2.2, Math.max(1.0, unrollRatio * 0.55))
    : !isSplit
      ? 0.000148
      : analysis.maxPassCount >= 4
        ? 0.000042
        : analysis.maxPassCount >= 3
          ? 0.000050
          : 0.000066;

  const replayIdx =
    options?.replayProgressIdx != null
      ? Math.max(0, Math.min(segs.length - 1, options.replayProgressIdx))
      : null;
  const maxSegIdx = replayIdx != null ? Math.min(segs.length - 2, Math.floor(replayIdx)) : segs.length - 2;
  const tipFrac = replayIdx != null ? replayIdx - Math.floor(replayIdx) : 1;
  const layerMorph = options?.layerMorph ?? null;

  const centerlineCoords = isUnrolled
    ? []
    : replayIdx != null
      ? segs.map((s) => [s.visLon, s.visLat])
      : segs.map((s) => [s.lon, s.lat]);

  const arrowCoords: number[][] = [];
  if (replayIdx != null) {
    const endI = Math.min(segs.length - 1, Math.floor(replayIdx));
    for (let i = 0; i <= endI; i++) {
      arrowCoords.push([segs[i].visLon, segs[i].visLat]);
    }
    if (endI < segs.length - 1 && tipFrac > 0.05) {
      arrowCoords.push([
        lerp(segs[endI].visLon, segs[endI + 1].visLon, tipFrac),
        lerp(segs[endI].visLat, segs[endI + 1].visLat, tipFrac),
      ]);
    }
  } else {
    for (const s of segs) arrowCoords.push([s.visLon, s.visLat]);
  }

  // Strongly smooth the 3D ribbon wall heights so small segment-to-segment bumps disappear
  // while keeping each segment's exact color key untouched.
  const heightSmoothRadius = Math.min(9, Math.max(5, Math.floor(segs.length / 16)));
  const rawMetricHeights = segs.map((s, idx) => {
    if (layerMorph && layerMorph.fromMode !== layerMorph.toMode) {
      const hFrom = computeMetricHeightForMode(s, layerMorph.fromMode, metrics, idx);
      const hTo = computeMetricHeightForMode(s, layerMorph.toMode, metrics, idx);
      return lerp(hFrom, hTo, layerMorph.t);
    }
    return computeMetricHeightForMode(s, colorMode, metrics, idx);
  });
  const smoothedMetricHeights = smoothSeriesMulti(rawMetricHeights, heightSmoothRadius, 2);

  // Smooth neighborhood overlap weight so split-lane height reduction has no jarring cliffs
  const emitCount = replayIdx != null ? Math.min(segs.length - 2, Math.floor(replayIdx)) : segs.length - 2;
  const includePartialTip = replayIdx != null && emitCount < segs.length - 1 && tipFrac > 0.02;

  const pushSeg = (i: number, bLon: number, bLat: number) => {
    const a = segs[i];
    const cosLat = Math.max(0.2, Math.cos((a.visLat * Math.PI) / 180));
    const dx = (bLon - a.visLon) * cosLat;
    const dy = bLat - a.visLat;
    const len = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / len) * (halfWidthDeg / cosLat);
    const ny = (dx / len) * halfWidthDeg;

    // Keep split lanes bold and sculptural while gently curbing extreme peaks for corridor readability
    const overlapW = isSplit ? Math.max(0, Math.min(1, a.overlapWeight)) : 0;
    const splitHeightMul = 1 - 0.18 * overlapW;
    const basePad = lerp(18, 13, overlapW);

    // Anchor the extrusion base directly onto the map/terrain surface (baseM = 0) so climbing
    // hills never detaches the wall from the road or produces floating stair-steps.
    const baseM = 0;

    const metricHeight = smoothedMetricHeights[i] ?? computeMetricHeightForMode(a, colorMode, metrics, i);
    const color =
      layerMorph && layerMorph.fromMode !== layerMorph.toMode
        ? lerpHexColor(
            segmentColorHex(a, layerMorph.fromMode, metrics, i),
            segmentColorHex(a, layerMorph.toMode, metrics, i),
            layerMorph.t
          )
        : segmentColorHex(a, colorMode, metrics, i);

    // Always emit full height immediately during track lay-down so vertical-gradient shading
    // never darkens or alters the segment's exact key color.
    // Boost height gently when unrolled so tall 3D effort blocks remain dramatic at wider zoom.
    const unrollHeightMul = isUnrolled ? Math.min(2.1, Math.max(1.0, Math.sqrt(unrollRatio) * 0.85)) : 1.0;
    const heightM = (basePad + metricHeight) * splitHeightMul * unrollHeightMul;

    const props = {
      idx: i,
      color,
      baseM,
      heightM,
    };

    if (!analysis.isTrack) {
      ribbonFeatures.push({
        type: "Feature",
        properties: props,
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [a.visLon - nx, a.visLat - ny],
              [a.visLon + nx, a.visLat + ny],
              [bLon + nx, bLat + ny],
              [bLon - nx, bLat - ny],
              [a.visLon - nx, a.visLat - ny],
            ],
          ],
        },
      });
    }

    lineFeatures.push({
      type: "Feature",
      properties: props,
      geometry: {
        type: "LineString",
        coordinates: [
          [a.visLon, a.visLat],
          [bLon, bLat],
        ],
      },
    });

    if (colorMode === "wind" && a.deadzone) {
      deadzoneFeatures.push({
        type: "Feature",
        properties: { idx: i },
        geometry: {
          type: "Point",
          coordinates: [a.visLon, a.visLat],
        },
      });
    }
  };

  for (let i = 0; i <= maxSegIdx; i++) {
    if (replayIdx != null && i === emitCount && includePartialTip) {
      const bLon = lerp(segs[i].visLon, segs[i + 1].visLon, tipFrac);
      const bLat = lerp(segs[i].visLat, segs[i + 1].visLat, tipFrac);
      pushSeg(i, bLon, bLat);
    } else if (replayIdx != null && i >= emitCount) {
      break;
    } else {
      pushSeg(i, segs[i + 1].visLon, segs[i + 1].visLat);
    }
  }

  return {
    centerlineCollection:
      isSplit || replayIdx != null
        ? {
            type: "FeatureCollection" as const,
            features: [
              {
                type: "Feature" as const,
                properties: {},
                geometry: { type: "LineString" as const, coordinates: centerlineCoords },
              },
            ],
          }
        : EMPTY_FC,
    ribbonCollection: { type: "FeatureCollection" as const, features: ribbonFeatures },
    lineCollection: { type: "FeatureCollection" as const, features: lineFeatures },
    arrowCollection:
      arrowCoords.length >= 2
        ? {
            type: "FeatureCollection" as const,
            features: [
              {
                type: "Feature" as const,
                properties: {},
                geometry: { type: "LineString" as const, coordinates: arrowCoords },
              },
            ],
          }
        : EMPTY_FC,
    deadzoneCollection: { type: "FeatureCollection" as const, features: deadzoneFeatures },
  };
}

function buildInlineStyle(
  choice: Exclude<BasemapChoice, "schematic">,
  initialData: ReturnType<typeof buildRouteGeoJson>,
  isSplit: boolean,
  enableTerrain: boolean
): StyleSpecification {
  const sources: StyleSpecification["sources"] = {
    "thermal-centerline-src": {
      type: "geojson",
      data: initialData.centerlineCollection as GeoDataArg,
    },
    "thermal-line-src": {
      type: "geojson",
      data: initialData.lineCollection as GeoDataArg,
    },
    "thermal-ribbon-src": {
      type: "geojson",
      data: initialData.ribbonCollection as GeoDataArg,
    },
    "thermal-arrow-src": {
      type: "geojson",
      data: initialData.arrowCollection as GeoDataArg,
    },
    "thermal-dz-src": {
      type: "geojson",
      data: initialData.deadzoneCollection as GeoDataArg,
    },
  };

  const baseLayers: StyleSpecification["layers"] = [
    {
      id: "canvas-bg",
      type: "background",
      paint: { "background-color": "#181b20" },
    },
  ];

  if (choice === "esri-dark") {
    sources.esriDarkBase = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    };
    sources.esriDarkRef = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    };
    baseLayers.push(
      { id: "esri-dark-base", type: "raster", source: "esriDarkBase" },
      { id: "esri-dark-ref", type: "raster", source: "esriDarkRef", paint: { "raster-opacity": 0.9 } }
    );
  } else {
    sources.esriWorldImagery = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 18,
    };
    sources.esriLabels = {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    };
    baseLayers.push(
      { id: "esri-imagery", type: "raster", source: "esriWorldImagery" },
      { id: "esri-labels", type: "raster", source: "esriLabels", paint: { "raster-opacity": 0.85 } }
    );
  }

  sources.terrainDem = {
    type: "raster-dem",
    tiles: [
      "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
    ],
    tileSize: 256,
    encoding: "terrarium",
    // Cap at z12 so MapLibre interpolates broad mountain/hill contours instead of noisy small bumps
    maxzoom: 12,
  };

  baseLayers.push(
    {
      id: "terrain-hillshade",
      type: "hillshade",
      source: "terrainDem",
      layout: {
        visibility: enableTerrain ? "visible" : "none",
      },
      paint: {
        "hillshade-exaggeration": choice === "esri-dark" ? 0.26 : 0.15,
        "hillshade-shadow-color": choice === "esri-dark" ? "#05070a" : "#111318",
        "hillshade-highlight-color": choice === "esri-dark" ? "#606c7d" : "#ffffff",
        "hillshade-accent-color": choice === "esri-dark" ? "#1e2430" : "#1a1f28",
      },
    },
    {
      id: "thermal-centerline",
      type: "line",
      source: "thermal-centerline-src",
      paint: {
        "line-color": "rgba(255, 255, 255, 0.35)",
        "line-width": 1.6,
        "line-dasharray": [2.5, 2.5],
      },
    },
    {
      id: "thermal-ground-shadow",
      type: "line",
      source: "thermal-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#040301",
        "line-width": isSplit ? 8 : 13,
        "line-opacity": isSplit ? 0.72 : 0.9,
      },
    },
    {
      id: "thermal-outline-halo",
      type: "line",
      source: "thermal-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": isSplit ? 5.6 : 7.5,
        "line-opacity": isSplit ? 0.45 : 0.45,
      },
    },
    {
      id: "thermal-line-core",
      type: "line",
      source: "thermal-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": isSplit ? 3.8 : 5.0,
        "line-opacity": 1.0,
      },
    },
    {
      id: "thermal-ribbon-3d",
      type: "fill-extrusion",
      source: "thermal-ribbon-src",
      paint: {
        "fill-extrusion-color": ["get", "color"],
        "fill-extrusion-base": ["get", "baseM"],
        "fill-extrusion-height": ["get", "heightM"],
        "fill-extrusion-opacity": isSplit ? 0.9 : 0.94,
        "fill-extrusion-vertical-gradient": true,
      },
    },
    {
      id: "thermal-direction-arrows",
      type: "symbol",
      source: "thermal-arrow-src",
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 68,
        "icon-image": "route-arrow",
        "icon-size": 0.72,
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
        "icon-rotation-alignment": "map",
      },
    },
    {
      id: "thermal-deadzone-pts",
      type: "circle",
      source: "thermal-dz-src",
      paint: {
        "circle-radius": 3.8,
        "circle-color": "#f8521e",
        "circle-stroke-color": "#ffffff",
        "circle-stroke-width": 1.2,
      },
    }
  );

  return {
    version: 8,
    ...(enableTerrain
      ? {
          terrain: {
            source: "terrainDem",
            exaggeration: 1.0,
          },
        }
      : {}),
    light: {
      anchor: "viewport",
      color: "#ffffff",
      intensity: 0.48,
      position: [1.25, 210, 42],
    },
    sources,
    layers: baseLayers,
  };
}

interface ReplayHighlight {
  id: string;
  idx: number;
  label: string;
  detail: string;
  mapTitle: string;
  mapSub: string;
  layer: MapColorMode;
  pauseMs: number;
  accent: string;
}

function buildReplayHighlights(
  analysis: RouteGeometryAnalysis,
  metrics: MapSegmentMetrics,
  mode: DisciplineMode,
  summary: SimulateResponse["summary"] | undefined
): ReplayHighlight[] {
  const segs = analysis.segments;
  const n = segs.length;
  if (n < 4) return [];

  const minGap = Math.max(4, Math.floor(n * 0.14));
  const usedIndices: number[] = [];
  const highlights: ReplayHighlight[] = [];

  const canPlace = (idx: number, allowClose = false) =>
    allowClose || usedIndices.every((u) => Math.abs(u - idx) >= minGap);

  const fmtPace = (vMs: number) =>
    mode === "cycling"
      ? `${(vMs * 3.6).toFixed(1)} km/h`
      : `${formatPaceSec(1000 / Math.max(0.5, vMs))}/km`;

  // 1. Start frame (always Effort base layer)
  const totalKm = (analysis.totalDistM / 1000).toFixed(1);
  highlights.push({
    id: "start",
    idx: 0,
    label: "Start",
    detail: `${totalKm} km · avg ${fmtPace(metrics.meanSpeedMs || segs[0].v_seg_ms)}${
      metrics.meanHrBpm != null ? ` · ${metrics.meanHrBpm} bpm` : ""
    }`,
    mapTitle: `START · ${totalKm} km`,
    mapSub: `Avg ${fmtPace(metrics.meanSpeedMs || segs[0].v_seg_ms)}`,
    layer: "effort",
    pauseMs: 1250,
    accent: "#f8521e",
  });
  usedIndices.push(0);

  const tightGap = Math.max(2, Math.floor(n * 0.04));

  // 2. Peak Heart Rate (ALWAYS locate the true max valid HR on the route; never silently move it)
  if (metrics.hasHr) {
    let bestHrI = -1;
    let bestHr = -1;
    let bestHrNorm = -1;
    for (let i = 1; i < n; i++) {
      const h = segs[i].hr;
      if (h == null || !Number.isFinite(h) || h < 45 || h > 220) continue;
      const hNorm = metrics.hrNorm[i] ?? 0;
      if (h > bestHr || (h === bestHr && hNorm > bestHrNorm)) {
        bestHr = h;
        bestHrNorm = hNorm;
        bestHrI = i;
      }
    }
    if (bestHrI !== -1 && bestHr > 0) {
      const s = segs[bestHrI];
      const km = (s.cumDistM / 1000).toFixed(1);
      highlights.push({
        id: "peak-hr",
        idx: bestHrI,
        label: "Peak HR",
        detail: `${Math.round(bestHr)} bpm · ${fmtPace(s.v_seg_ms)}`,
        mapTitle: `PEAK HR · ${Math.round(bestHr)} bpm`,
        mapSub: `km ${km} · ${fmtPace(s.v_seg_ms)}`,
        layer: "hr",
        pauseMs: 2250,
        accent: "#fb7185",
      });
      usedIndices.push(bestHrI);
    }
  }

  // 3. Highest Elevation (only added when route has significant hills/mountains)
  if (hasSignificantElevation(segs)) {
    const smoothEles = smoothSeriesMulti(
      segs.map((s) => s.ele),
      3,
      2
    );
    let minEle = Infinity;
    let bestEleI = -1;
    let bestEleSmooth = -Infinity;
    for (let i = 0; i < n; i++) {
      if (smoothEles[i] < minEle) minEle = smoothEles[i];
      if (i > 0 && i < n - 1 && smoothEles[i] > bestEleSmooth) {
        bestEleSmooth = smoothEles[i];
        bestEleI = i;
      }
    }
    if (bestEleI !== -1 && Math.abs(bestEleI - (n - 1)) >= tightGap && Math.abs(bestEleI) >= tightGap) {
      const s = segs[bestEleI];
      const km = (s.cumDistM / 1000).toFixed(1);
      const climbM = Math.max(0, Math.round(s.ele - minEle));
      highlights.push({
        id: "highest-elevation",
        idx: bestEleI,
        label: "Highest Point",
        detail: `${Math.round(s.ele)} m${climbM > 0 ? ` · +${climbM} m climb` : ""} · ${fmtPace(s.v_seg_ms)}`,
        mapTitle: `HIGHEST · ${Math.round(s.ele)} m`,
        mapSub: `km ${km}${climbM > 0 ? ` · +${climbM} m climb` : ""}`,
        layer: "effort",
        pauseMs: 2300,
        accent: "#eab308",
      });
      usedIndices.push(bestEleI);
    }
  }

  // 3b. True Fastest Split / Peak Pace (search actual unclipped speeds across the route, never
  // clipped to the 92nd-percentile paceNorm cap and never skipped behind canPlace)
  if (metrics.hasPaceVariation) {
    let bestSpeedI = -1;
    let bestSpeedMs = -1;
    let bestSmoothMs = -1;
    const rawSpeeds = segs.map((s) => s.v_seg_ms);
    const localSmooth = smoothSeries(rawSpeeds, 1);

    for (let i = 1; i < n; i++) {
      const v = rawSpeeds[i];
      if (!Number.isFinite(v) || v < 0.8 || v > (mode === "cycling" ? 28 : 11.5)) continue;
      // Reject isolated single-sample GPS jump spikes by comparing to immediate neighbors
      const prevV = rawSpeeds[i - 1] ?? v;
      const nextV = rawSpeeds[Math.min(n - 1, i + 1)] ?? v;
      const neighborRef = Math.max(prevV, nextV);
      if (neighborRef > 0.8 && v > neighborRef * 1.45) continue;

      const sV = localSmooth[i] ?? v;
      if (v > bestSpeedMs || (v === bestSpeedMs && sV > bestSmoothMs)) {
        bestSpeedMs = v;
        bestSmoothMs = sV;
        bestSpeedI = i;
      }
    }

    if (bestSpeedI !== -1 && bestSpeedMs > 0) {
      const s = segs[bestSpeedI];
      const km = (s.cumDistM / 1000).toFixed(1);
      highlights.push({
        id: "fastest",
        idx: bestSpeedI,
        label: mode === "cycling" ? "Top Speed" : "Peak Pace",
        detail: `${fmtPace(s.v_seg_ms)}${s.hr != null ? ` · ${Math.round(s.hr)} bpm` : ""}`,
        mapTitle: `${mode === "cycling" ? "TOP SPEED" : "PEAK PACE"} · ${fmtPace(s.v_seg_ms)}`,
        mapSub: `km ${km}${s.hr != null ? ` · ${Math.round(s.hr)} bpm` : ""}`,
        layer: "pace",
        pauseMs: 2250,
        accent: "#f97316",
      });
      usedIndices.push(bestSpeedI);
    }
  }

  // 4. Peak Effort (ALWAYS locate the true max unclipped effort on the route, even if close to other highlights)
  if (metrics.hasEffortVariation) {
    let bestI = -1;
    let bestV = -1;
    let bestTie = -1;
    for (let i = 1; i < n; i++) {
      const v = metrics.effortRaw[i];
      if (!Number.isFinite(v)) continue;
      const tie = metrics.effortPeakTie[i] ?? v;
      if (v > bestV + 1e-6 || (Math.abs(v - bestV) <= 1e-6 && tie > bestTie)) {
        bestV = v;
        bestTie = tie;
        bestI = i;
      }
    }
    if (bestI !== -1) {
      const s = segs[bestI];
      const g = metrics.gradePct[bestI] ?? 0;
      const km = (s.cumDistM / 1000).toFixed(1);
      highlights.push({
        id: "peak-effort",
        idx: bestI,
        label: "Peak Effort",
        detail: `${metrics.effortScore[bestI]}/100 · ${fmtPace(s.v_seg_ms)}${
          Math.abs(g) >= 0.8 ? ` · ${g > 0 ? "+" : ""}${g.toFixed(1)}%` : ""
        }${s.hr != null ? ` · ${Math.round(s.hr)} bpm` : ""}`,
        mapTitle: `PEAK EFFORT · ${metrics.effortScore[bestI]}/100`,
        mapSub: `km ${km} · ${fmtPace(s.v_seg_ms)}${Math.abs(g) >= 0.8 ? ` · ${g > 0 ? "+" : ""}${g.toFixed(1)}%` : ""}`,
        layer: "effort",
        pauseMs: 2450,
        accent: "#ef4444",
      });
      usedIndices.push(bestI);
    }
  }

  // 6. Turnaround apex (switches to Wind only if meaningful breeze)
  if (analysis.isOutAndBack && analysis.turnaroundIdx !== null && canPlace(analysis.turnaroundIdx)) {
    const tIdx = analysis.turnaroundIdx;
    const outW = analysis.outboundStats?.dominantWind;
    const retW = analysis.returnStats?.dominantWind;
    const km = (segs[tIdx].cumDistM / 1000).toFixed(2);
    const windHint =
      outW && retW
        ? `${outW === "HEADWIND" ? "Headwind" : outW === "TAILWIND" ? "Tailwind" : "Crosswind"} → ${
            retW === "HEADWIND" ? "Headwind" : retW === "TAILWIND" ? "Tailwind" : "Crosswind"
          }`
        : `180° turn at ${km} km`;
    const useWind = Boolean(summary && summary.wind_10m_mean_ms >= 1.8);
    highlights.push({
      id: "turnaround",
      idx: tIdx,
      label: "Turnaround",
      detail: windHint,
      mapTitle: `180° TURN · km ${km}`,
      mapSub: windHint,
      layer: useWind ? "wind" : "effort",
      pauseMs: 2250,
      accent: useWind ? "#38bdf8" : "#f8521e",
    });
    usedIndices.push(tIdx);
  }

  highlights.sort((a, b) => a.idx - b.idx);

  const isMountainFinish = Boolean(summary && summary.ele_gain_m >= 120);
  highlights.push({
    id: "finish",
    idx: n - 1,
    label: "Finish",
    detail: `${totalKm} km complete${
      summary && summary.ele_gain_m > 0 ? ` · +${Math.round(summary.ele_gain_m)} m gain` : ""
    }`,
    mapTitle: `FINISH · ${totalKm} km`,
    mapSub: summary && summary.ele_gain_m > 0 ? `+${Math.round(summary.ele_gain_m)} m elevation` : "Run complete",
    layer: "effort",
    pauseMs: isMountainFinish ? 3600 : 1900,
    accent: "#f8521e",
  });

  return highlights;
}

function drawReplayProgressOverlay(
  ctx: CanvasRenderingContext2D,
  project: (lon: number, lat: number) => { x: number; y: number },
  analysis: RouteGeometryAnalysis,
  progressFloatIdx: number,
  nowMs: number
) {
  const segs = analysis.segments;
  if (segs.length < 2) return;
  const maxIdx = segs.length - 1;
  const clamped = Math.max(0, Math.min(maxIdx, progressFloatIdx));
  const i0 = Math.floor(clamped);
  const i1 = Math.min(maxIdx, i0 + 1);
  const frac = clamped - i0;

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  const curLon = lerp(segs[i0].visLon, segs[i1].visLon, frac);
  const curLat = lerp(segs[i0].visLat, segs[i1].visLat, frac);
  const curPt = project(curLon, curLat);

  // Pulsing runner beacon only (no white trail painted over the ribbon, so color key stays exact)
  const pulseR = 12 + Math.sin(nowMs * 0.0085) * 4;
  ctx.beginPath();
  ctx.arc(curPt.x, curPt.y, pulseR, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(248, 82, 30, 0.28)";
  ctx.fill();

  ctx.beginPath();
  ctx.arc(curPt.x, curPt.y, 6.2, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 2.8;
  ctx.strokeStyle = "#f8521e";
  ctx.stroke();
  ctx.restore();
}

function drawReplayPoiCallout(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: (lon: number, lat: number) => { x: number; y: number },
  analysis: RouteGeometryAnalysis,
  hl: ReplayHighlight,
  progress: number,
  nowMs: number
) {
  const seg = analysis.segments[hl.idx];
  if (!seg) return;
  const pt = project(seg.visLon, seg.visLat);
  if (pt.x < -80 || pt.x > width + 80 || pt.y < -80 || pt.y > height + 80) return;

  // Crisp enter / hold / gentle exit envelope
  const enterT = easeOutCubic(Math.min(1, progress / 0.18));
  const exitT = progress > 0.86 ? Math.max(0, 1 - (progress - 0.86) / 0.14) : 1;
  const alpha = enterT * exitT;
  if (alpha <= 0.02) return;

  ctx.save();
  ctx.globalAlpha = alpha;

  // Dual expanding radar rings emanating from exact POI coordinate
  const ringCycle1 = (nowMs * 0.0014) % 1;
  const ringCycle2 = (nowMs * 0.0014 + 0.5) % 1;
  for (const c of [ringCycle1, ringCycle2]) {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 7 + c * 32, 0, Math.PI * 2);
    ctx.strokeStyle = hl.accent;
    ctx.lineWidth = Math.max(0.8, 2.6 * (1 - c));
    ctx.globalAlpha = alpha * (1 - c) * 0.72;
    ctx.stroke();
  }
  ctx.globalAlpha = alpha;

  // Measure concise callout card
  ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
  const titleW = ctx.measureText(hl.mapTitle).width;
  ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
  const subW = ctx.measureText(hl.mapSub).width;
  const padX = 10;
  const cardW = Math.ceil(Math.max(titleW, subW) + padX * 2);
  const cardH = 38;

  // Animated vertical stem drawing upward from the ribbon
  const stemFullLen = 46;
  const stemLen = stemFullLen * enterT;
  const rawAnchorX = pt.x;
  const rawAnchorY = pt.y - stemLen;

  // Clamp card strictly inside map bounds so it never clips
  let cardX = rawAnchorX - cardW * 0.5;
  let cardY = rawAnchorY - cardH;
  cardX = Math.max(10, Math.min(width - cardW - 10, cardX));
  cardY = Math.max(46, Math.min(height - cardH - 12, cardY));

  const stemEndX = Math.max(cardX + 10, Math.min(cardX + cardW - 10, pt.x));
  const stemEndY = cardY + cardH;

  // Anchor line
  ctx.beginPath();
  ctx.moveTo(pt.x, pt.y);
  ctx.lineTo(stemEndX, stemEndY);
  ctx.strokeStyle = hl.accent;
  ctx.lineWidth = 2;
  ctx.stroke();

  // Anchor dot on track
  ctx.beginPath();
  ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = hl.accent;
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  // Callout drop shadow + sharp dark card
  ctx.fillStyle = "rgba(4, 3, 1, 0.72)";
  ctx.fillRect(cardX + 3, cardY + 3, cardW, cardH);

  ctx.fillStyle = "rgba(8, 8, 9, 0.94)";
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.strokeStyle = hl.accent;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

  // Thin top accent bar
  ctx.fillStyle = hl.accent;
  ctx.fillRect(cardX, cardY, cardW, 2.5);

  ctx.textBaseline = "top";
  ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = "#ffffff";
  ctx.fillText(hl.mapTitle, cardX + padX, cardY + 7);

  ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
  ctx.fillStyle = "#c9cac8";
  ctx.fillText(hl.mapSub, cardX + padX, cardY + 21);

  ctx.restore();
}

function drawChevronArrow(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angleRad: number,
  scale = 1
) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angleRad);
  ctx.beginPath();
  ctx.moveTo(-4.5 * scale, -4.5 * scale);
  ctx.lineTo(5.5 * scale, 0);
  ctx.lineTo(-4.5 * scale, 4.5 * scale);
  ctx.lineTo(-1.8 * scale, 0);
  ctx.closePath();
  ctx.lineWidth = 2.4;
  ctx.lineJoin = "round";
  ctx.strokeStyle = "#040301";
  ctx.stroke();
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.restore();
}

function drawCanvasTag(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  borderColor: string,
  bgColor: string,
  textColor: string,
  maxWidth: number,
  maxHeight: number
) {
  ctx.save();
  ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
  const metrics = ctx.measureText(text);
  const padX = 6;
  const w = Math.ceil(metrics.width + padX * 2);
  const h = 18;
  const rx = Math.max(8, Math.min(maxWidth - w - 8, x - w * 0.5));
  const ry = Math.max(38, Math.min(maxHeight - h - 38, y - h * 0.5));

  ctx.fillStyle = bgColor;
  ctx.fillRect(rx, ry, w, h);
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 1.25;
  ctx.strokeRect(rx + 0.5, ry + 0.5, w - 1, h - 1);

  ctx.fillStyle = textColor;
  ctx.textBaseline = "middle";
  ctx.fillText(text, rx + padX, ry + h * 0.5 + 0.5);
  ctx.restore();
}

function drawRouteAnnotations(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  project: (lon: number, lat: number) => { x: number; y: number },
  analysis: RouteGeometryAnalysis,
  hovered: DisplaySegment | null,
  drawCanvasArrows: boolean,
  suppressStaticCallouts = false
) {
  const segs = analysis.segments;
  if (segs.length < 2) return;

  const projected = segs.map((s) => project(s.visLon, s.visLat));

  // Directional chevrons along the polyline (always drawn in 2D Grid or if native MapLibre symbols haven't painted yet)
  if (drawCanvasArrows) {
    let distSinceArrow = 28;
    for (let i = 0; i < projected.length - 1; i++) {
      const p0 = projected[i];
      const p1 = projected[i + 1];
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const stepPx = Math.hypot(dx, dy);
      if (stepPx < 0.5) continue;
      distSinceArrow += stepPx;
      if (distSinceArrow >= 58) {
        drawChevronArrow(ctx, (p0.x + p1.x) * 0.5, (p0.y + p1.y) * 0.5, Math.atan2(dy, dx), 0.95);
        distSinceArrow = 0;
      }
    }
  }

  // Waypoint dots (Start, Turnaround, Finish)
  const pStart = projected[0];
  const pEnd = projected[projected.length - 1];

  const drawDot = (pt: { x: number; y: number }, fill: string, stroke: string) => {
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = 1.8;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  };

  drawDot(pStart, "#ffffff", "#040301");
  if (!suppressStaticCallouts) {
    drawDot(pEnd, "#040301", "#ffffff");
  }

  const showCalloutBoxes =
    !suppressStaticCallouts && (typeof window === "undefined" || window.innerWidth >= 768);
  const startFinishClose = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 58;
  if (showCalloutBoxes) {
    drawCanvasTag(
      ctx,
      pStart.x,
      pStart.y - (startFinishClose ? 20 : 14),
      "Start",
      "#d7d8d8",
      "rgba(4,3,1,0.92)",
      "#ffffff",
      width,
      height
    );

    if (!startFinishClose || analysis.isOutAndBack) {
      drawCanvasTag(
        ctx,
        pEnd.x,
        pEnd.y + (startFinishClose ? 20 : 14),
        "Finish",
        "#f8521e",
        "rgba(4,3,1,0.92)",
        "#e4daad",
        width,
        height
      );
    }
  }

  // Turnaround + Outbound / Return midpoint directional wind callouts
  if (analysis.isOutAndBack && analysis.turnaroundIdx !== null) {
    const tIdx = analysis.turnaroundIdx;
    const pTurn = projected[tIdx];
    if (pTurn) {
      drawDot(pTurn, "#f8521e", "#ffffff");
      if (showCalloutBoxes) {
        drawCanvasTag(
          ctx,
          pTurn.x,
          pTurn.y - 16,
          `180° Turn · ${analysis.turnaroundKm ?? "?"} km`,
          "#f8521e",
          "rgba(4,3,1,0.95)",
          "#f8521e",
          width,
          height
        );
      }
    }
  }

  // Highlight currently hovered segment
  if (hovered) {
    const pt = project(hovered.visLon, hovered.visLat);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, 7, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(248, 82, 30, 0.35)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ffffff";
    ctx.stroke();
  }
}

interface RoutePulseState {
  progress: number;
  intensity: number;
  isCooling: boolean;
  colorMode: MapColorMode;
}

function drawRouteHighlightPulse(
  ctx: CanvasRenderingContext2D,
  project: (lon: number, lat: number) => { x: number; y: number },
  analysis: RouteGeometryAnalysis,
  pulse: RoutePulseState | null
) {
  if (!pulse || pulse.intensity <= 0.01) return;
  const segs = analysis.segments;
  if (segs.length < 2) return;

  const projected = segs.map((s) => project(s.visLon, s.visLat));
  const glowRgb =
    pulse.colorMode === "wind"
      ? "186, 230, 253"
      : pulse.isCooling
        ? "254, 243, 199"
        : "255, 220, 185";
  const coreRgb =
    pulse.colorMode === "wind"
      ? "224, 242, 254"
      : pulse.isCooling
        ? "255, 251, 235"
        : "255, 237, 213";

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // 1. Soft breathing aura along the full route polyline
  ctx.beginPath();
  for (let i = 0; i < projected.length; i++) {
    const pt = projected[i];
    if (i === 0) ctx.moveTo(pt.x, pt.y);
    else ctx.lineTo(pt.x, pt.y);
  }
  ctx.strokeStyle = `rgba(${glowRgb}, ${(0.22 * pulse.intensity).toFixed(3)})`;
  ctx.lineWidth = 14 + pulse.intensity * 10;
  ctx.stroke();

  ctx.strokeStyle = `rgba(${coreRgb}, ${(0.34 * pulse.intensity).toFixed(3)})`;
  ctx.lineWidth = 6.5 + pulse.intensity * 4.5;
  ctx.stroke();

  // 2. Smooth luminous highlight wave gliding along the route polyline (Start -> Finish)
  const totalIdx = projected.length - 1;
  const centerIdx = pulse.progress * totalIdx;
  const halfSpan = Math.max(8, totalIdx * 0.16);
  const startI = Math.max(0, Math.floor(centerIdx - halfSpan));
  const endI = Math.min(totalIdx - 1, Math.ceil(centerIdx + halfSpan));

  for (let i = startI; i <= endI; i++) {
    const dist = Math.abs(i + 0.5 - centerIdx) / halfSpan;
    if (dist >= 1) continue;
    const bell = Math.cos(dist * Math.PI * 0.5);
    const localAlpha = bell * bell * pulse.intensity;
    if (localAlpha <= 0.02) continue;

    const a = projected[i];
    const b = projected[i + 1];
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.58 * localAlpha).toFixed(3)})`;
    ctx.lineWidth = 5.5 + 5 * localAlpha;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  ctx.restore();
}

export const ThermalMapViewport: React.FC<ThermalMapViewportProps> = ({
  simData,
  enrichData,
  mode = "running",
  isLoading,
  fitnessContext,
  previewPending = null,
  previewTransition = null,
  onRevertPreview,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const windCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const schematicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);

  const [basemap, setBasemap] = useState<BasemapChoice>("esri-dark");
  const [unrollLanes, setUnrollLanes] = useState<boolean>(false);
  const [colorMode, setColorMode] = useState<MapColorMode>("effort");
  const [splitLanes, setSplitLanes] = useState<boolean>(true);
  const [showWindFlow, setShowWindFlow] = useState<boolean>(false);
  const windFlowAutoEnabledRef = useRef<boolean>(false);
  const [hoveredSeg, setHoveredSeg] = useState<{
    seg: DisplaySegment;
    x: number;
    y: number;
  } | null>(null);
  const [morphedState, setMorphedState] = useState<{
    id: number;
    sim: SimulateResponse;
  } | null>(null);
  const [completedTransitionId, setCompletedTransitionId] = useState<number | null>(null);
  const [morphProgress, setMorphProgress] = useState<number | null>(null);
  const [bannerState, setBannerState] = useState<{
    id: number;
    fromHour: number;
    toHour: number;
    fromWbgt: number;
    toWbgt: number;
    fromWindMs: number;
    toWindMs: number;
    phase: "morphing" | "done";
  } | null>(null);
  const transitionPulseRef = useRef<RoutePulseState | null>(null);

  // Guided 3D Run Replay state & refs
  const [replayState, setReplayState] = useState<{
    active: boolean;
    paused: boolean;
    freeLook: boolean;
    progressIdx: number;
    highlight: ReplayHighlight | null;
    highlightProgress: number;
  }>({
    active: false,
    paused: false,
    freeLook: false,
    progressIdx: 0,
    highlight: null,
    highlightProgress: 0,
  });
  const replayRef = useRef({
    active: false,
    paused: false,
    progressIdx: 0,
    activeHighlightIdx: -1,
    pauseElapsedMs: 0,
    triggeredIds: new Set<string>(),
    camLon: 0,
    camLat: 0,
    camBearing: -15,
    camInitialized: false,
    prevColorMode: "effort" as MapColorMode,
    prevWindFlow: false,
    lastGeoPushTs: 0,
    orbitStartBearing: -15,
    userFreeLook: false,
    userInteracting: false,
    userFreeLookUntilMs: 0,
    userZoomOffset: 0,
    userZoomingUntilMs: 0,
    isProgrammaticMove: false,
  });
  const pendingReplayStartRef = useRef(false);
  const idlePanPausedUntilRef = useRef(0);
  const idlePanInteractingRef = useRef(false);

  // Smooth animated layer transition state (morphs 3D heights + colors between layers)
  const layerMorphRef = useRef<{
    fromMode: MapColorMode;
    toMode: MapColorMode;
    startTs: number;
    durationMs: number;
    rafId: number;
  } | null>(null);
  const prevColorModeForMorphRef = useRef<MapColorMode>("effort");

  // Smooth animated unroll morph state (bends route coordinates between rolled & unrolled wave)
  const unrollMorphRef = useRef<{
    fromSegs: DisplaySegment[];
    toSegs: DisplaySegment[];
    fromSpanRatio: number;
    toSpanRatio: number;
    unrolling: boolean;
    startTs: number;
    durationMs: number;
    rafId: number;
  } | null>(null);
  const prevUnrollSnapshotRef = useRef<{
    routeId: string;
    unroll: boolean;
    analysis: RouteGeometryAnalysis;
  } | null>(null);

  // Automatic post-run unroll finale: unrolls route, displays well-spaced POI markers for ~4s, then rolls back up
  const showcaseRef = useRef<{
    startTs: number;
    holdMs: number;
    totalMs: number;
    pois: ReplayHighlight[];
    rafId: number;
    timeoutId: number;
  } | null>(null);

  const applyMapHaloPulse = (map: MapLibreMap | null, pulse: RoutePulseState | null) => {
    if (!map || !map.getLayer("thermal-outline-halo")) return;
    const isSplit = splitLanesRef.current && analysisRef.current.hasOverlap;
    const baseW = isSplit ? 4.8 : 7.5;
    if (!pulse || pulse.intensity <= 0.01) {
      map.setPaintProperty("thermal-outline-halo", "line-width", baseW);
      map.setPaintProperty("thermal-outline-halo", "line-opacity", isSplit ? 0.5 : 0.45);
      map.setPaintProperty("thermal-outline-halo", "line-color", "#ffffff");
      return;
    }
    map.setPaintProperty(
      "thermal-outline-halo",
      "line-width",
      baseW + pulse.intensity * 9.5
    );
    map.setPaintProperty(
      "thermal-outline-halo",
      "line-opacity",
      Math.min(0.95, 0.45 + pulse.intensity * 0.48)
    );
    map.setPaintProperty(
      "thermal-outline-halo",
      "line-color",
      pulse.colorMode === "wind" ? "#bae6fd" : pulse.isCooling ? "#fef3c7" : "#ffedd5"
    );
  };

  // Clear previous completion banner when a new start-time preview begins (preserving user's active map layer)
  useEffect(() => {
    if (previewPending) {
      setBannerState(null);
    }
  }, [previewPending]);

  // Animate map colors, 3D heights, wind vectors, pulsing route highlight, and HUD smoothly from old -> new
  // Works seamlessly on whichever layer is active: Wind Relief (m/s) OR Perceived Temperature (°C)
  useEffect(() => {
    if (!previewTransition) return;

    const { id, fromHour, toHour, fromSim, toSim } = previewTransition;
    const fromWbgt = fromSim.summary.mean_wbgt_c;
    const toWbgt = toSim.summary.mean_wbgt_c;
    const fromWindMs = fromSim.summary.v_app_mean_ms;
    const toWindMs = toSim.summary.v_app_mean_ms;
    const isCooling = toWbgt <= fromWbgt;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (reducedMotion || fromSim.segments.length !== toSim.segments.length) {
      transitionPulseRef.current = null;
      applyMapHaloPulse(mapRef.current, null);
      setCompletedTransitionId(id);
      setMorphedState(null);
      setMorphProgress(null);
      setBannerState({
        id,
        fromHour,
        toHour,
        fromWbgt,
        toWbgt,
        fromWindMs,
        toWindMs,
        phase: "done",
      });
      return;
    }

    let rafId = 0;
    const durationMs = 1250;
    const startTs = performance.now();
    let lastMorphEmitTs = startTs;

    setMorphedState({ id, sim: fromSim });
    setMorphProgress(0);
    setBannerState({
      id,
      fromHour,
      toHour,
      fromWbgt,
      toWbgt,
      fromWindMs,
      toWindMs,
      phase: "morphing",
    });

    const step = (now: number) => {
      const rawT = Math.min(1, Math.max(0, (now - startTs) / durationMs));
      const eased = easeInOutCubic(rawT);

      if (rawT >= 1) {
        transitionPulseRef.current = null;
        applyMapHaloPulse(mapRef.current, null);
        if (mapRef.current && basemapRef.current !== "schematic") {
          drawProjectedOverlay(mapRef.current);
        }
        setCompletedTransitionId(id);
        setMorphedState(null);
        setMorphProgress(null);
        setBannerState({
          id,
          fromHour,
          toHour,
          fromWbgt,
          toWbgt,
          fromWindMs,
          toWindMs,
          phase: "done",
        });
        return;
      }

      // Smooth 60fps breathing highlight envelope (0 -> peak -> 0) with gentle pulsing wave
      const envelope = Math.sin(rawT * Math.PI);
      const breath = 0.68 + 0.32 * Math.sin(rawT * Math.PI * 3);
      const pulse: RoutePulseState = {
        progress: eased,
        intensity: envelope * breath,
        isCooling,
        colorMode: colorModeRef.current,
      };
      transitionPulseRef.current = pulse;

      if (mapRef.current && basemapRef.current !== "schematic") {
        applyMapHaloPulse(mapRef.current, pulse);
        drawProjectedOverlay(mapRef.current);
      }

      // Throttle GeoJSON ribbon/color rebuilds to ~36fps so WebGL updates smoothly with zero backlog
      if (now - lastMorphEmitTs >= 28) {
        lastMorphEmitTs = now;
        setMorphedState({ id, sim: interpolateSimData(fromSim, toSim, eased) });
        setMorphProgress(eased);
      }
      rafId = requestAnimationFrame(step);
    };

    rafId = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(rafId);
      transitionPulseRef.current = null;
      applyMapHaloPulse(mapRef.current, null);
    };
  }, [previewTransition]);

  // Auto-dismiss the completed comparison banner after 7 seconds
  useEffect(() => {
    if (!bannerState || bannerState.phase !== "done") return;
    const timer = window.setTimeout(() => {
      setBannerState((cur) => (cur && cur.id === bannerState.id ? null : cur));
    }, 7000);
    return () => window.clearTimeout(timer);
  }, [bannerState]);

  // Synchronously lock to fromSim on render frame 0 before useEffect fires so there is ZERO 1-frame flash
  const hasActiveMorph =
    previewTransition != null && completedTransitionId !== previewTransition.id;
  const effectiveSimData =
    hasActiveMorph && morphedState?.id === previewTransition.id
      ? morphedState.sim
      : hasActiveMorph
        ? previewTransition.fromSim
        : simData;

  const rawSegments = effectiveSimData?.segments ?? [];
  const analysis = useMemo(() => {
    const base = analyzeRouteGeometry(rawSegments, splitLanes && !unrollLanes);
    return applyUnrollGeometry(base, unrollLanes);
  }, [rawSegments, splitLanes, unrollLanes]);
  const mapMetrics = useMemo(
    () => computeMapMetrics(analysis.segments, Boolean(analysis.isTrack), mode, fitnessContext),
    [analysis.segments, analysis.isTrack, mode, fitnessContext]
  );

  // Automatically turn off Unroll when switching to a different activity or route
  // (but keep it intact when tweaking start time, date, or pace on the same route).
  const baseRouteIdentity = useMemo(() => {
    const segs = simData?.segments ?? [];
    if (segs.length < 2) return "";
    return `${segs.length}:${segs[0].lat.toFixed(4)}:${segs[0].lon.toFixed(4)}:${segs[segs.length - 1].lat.toFixed(4)}:${segs[segs.length - 1].lon.toFixed(4)}`;
  }, [simData?.segments]);
  const prevBaseRouteIdentityRef = useRef<string>("");
  useEffect(() => {
    if (
      prevBaseRouteIdentityRef.current &&
      baseRouteIdentity &&
      prevBaseRouteIdentityRef.current !== baseRouteIdentity
    ) {
      if (showcaseRef.current) {
        cancelAnimationFrame(showcaseRef.current.rafId);
        window.clearTimeout(showcaseRef.current.timeoutId);
        showcaseRef.current = null;
      }
      setUnrollLanes(false);
      setHoveredSeg(null);
    }
    if (baseRouteIdentity) {
      prevBaseRouteIdentityRef.current = baseRouteIdentity;
    }
  }, [baseRouteIdentity]);

  // Fall back gracefully if a newly loaded route lacks HR data while viewing the HR layer
  useEffect(() => {
    if (colorMode === "hr" && !mapMetrics.hasHr) {
      setColorMode("effort");
    }
  }, [colorMode, mapMetrics.hasHr]);

  const analysisRef = useRef<RouteGeometryAnalysis>(analysis);
  if (!unrollMorphRef.current) {
    analysisRef.current = analysis;
  }
  const mapMetricsRef = useRef<MapSegmentMetrics>(mapMetrics);
  mapMetricsRef.current = mapMetrics;
  const colorModeRef = useRef<MapColorMode>(colorMode);
  colorModeRef.current = colorMode;
  const splitLanesRef = useRef<boolean>(splitLanes);
  splitLanesRef.current = splitLanes;
  const showWindFlowRef = useRef<boolean>(showWindFlow);
  showWindFlowRef.current = showWindFlow;
  const basemapRef = useRef<BasemapChoice>(basemap);
  basemapRef.current = basemap;
  const windMetaRef = useRef<{ fromDeg: number; speedMs: number }>({
    fromDeg: effectiveSimData?.summary.wind_from_mean_deg ?? 45,
    speedMs: effectiveSimData?.summary.wind_10m_mean_ms ?? 3.5,
  });
  windMetaRef.current = {
    fromDeg: effectiveSimData?.summary.wind_from_mean_deg ?? 45,
    speedMs: effectiveSimData?.summary.wind_10m_mean_ms ?? 3.5,
  };
  const hoveredSegRef = useRef<DisplaySegment | null>(hoveredSeg?.seg ?? null);
  hoveredSegRef.current = hoveredSeg?.seg ?? null;

  const getActiveLayerMorph = (): LayerMorphState | null => {
    const m = layerMorphRef.current;
    if (!m) return null;
    const raw = (performance.now() - m.startTs) / m.durationMs;
    if (raw >= 1) return null;
    return {
      fromMode: m.fromMode,
      toMode: m.toMode,
      t: easeInOutCubic(Math.max(0, raw)),
    };
  };

  const pushSegmentsToSources = (map: MapLibreMap, morphOverride?: LayerMorphState | null) => {
    const curAnalysis = analysisRef.current;
    if (curAnalysis.segments.length < 2) return;
    const replayIdx = replayRef.current.active ? replayRef.current.progressIdx : null;
    const activeMorph = morphOverride !== undefined ? morphOverride : getActiveLayerMorph();
    const {
      centerlineCollection,
      ribbonCollection,
      lineCollection,
      arrowCollection,
      deadzoneCollection,
    } = buildRouteGeoJson(
      curAnalysis,
      colorModeRef.current,
      splitLanesRef.current,
      mapMetricsRef.current,
      {
        replayProgressIdx: replayIdx,
        layerMorph: activeMorph,
      }
    );

    (map.getSource("thermal-centerline-src") as GeoJSONSource | undefined)?.setData(
      centerlineCollection as GeoDataArg
    );
    (map.getSource("thermal-ribbon-src") as GeoJSONSource | undefined)?.setData(
      ribbonCollection as GeoDataArg
    );
    (map.getSource("thermal-line-src") as GeoJSONSource | undefined)?.setData(
      lineCollection as GeoDataArg
    );
    (map.getSource("thermal-arrow-src") as GeoJSONSource | undefined)?.setData(
      arrowCollection as GeoDataArg
    );
    (map.getSource("thermal-dz-src") as GeoJSONSource | undefined)?.setData(
      deadzoneCollection as GeoDataArg
    );
  };

  // Synchronized projected 2D overlay on MapLibre canvas for Start / Turnaround / Finish / Leg callouts
  // plus fallback polyline + arrows if WebGL geojson worker tiles are delayed.
  const drawProjectedOverlay = (map: MapLibreMap) => {
    const canvas = overlayCanvasRef.current;
    const curAnalysis = analysisRef.current;
    const segs = curAnalysis.segments;
    if (!canvas || segs.length < 2) return;
    const rect = canvas.parentElement?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return;

    const dpr = window.devicePixelRatio || 1;
    const targetW = Math.round(rect.width * dpr);
    const targetH = Math.round(rect.height * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    const hasNativeLines =
      Boolean(map.getLayer("thermal-line-core")) &&
      map.queryRenderedFeatures({ layers: ["thermal-line-core"] }).length > 0;

    const hasNativeArrows =
      Boolean(map.getLayer("thermal-direction-arrows")) &&
      map.hasImage("route-arrow") &&
      hasNativeLines;

    if (!hasNativeLines && !replayRef.current.active) {
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Dashed GPS centerline if split
      if (splitLanesRef.current && curAnalysis.hasOverlap) {
        ctx.save();
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        for (let i = 0; i < segs.length; i++) {
          const pt = map.project([segs[i].lon, segs[i].lat]);
          if (i === 0) ctx.moveTo(pt.x, pt.y);
          else ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // Ground dark casing
      ctx.strokeStyle = "rgba(4, 3, 1, 0.85)";
      const isMultiLoopSplit = curAnalysis.hasOverlap && splitLanesRef.current;
      ctx.lineWidth = !isMultiLoopSplit ? 9.5 : curAnalysis.maxPassCount >= 3 ? 4.4 : 5.5;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const pt = map.project([segs[i].visLon, segs[i].visLat]);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Color-graded route core
      ctx.lineWidth = !isMultiLoopSplit ? 4.6 : curAnalysis.maxPassCount >= 3 ? 2.4 : 3.0;
      for (let i = 0; i < segs.length - 1; i++) {
        const a = map.project([segs[i].visLon, segs[i].visLat]);
        const b = map.project([segs[i + 1].visLon, segs[i + 1].visLat]);
        ctx.strokeStyle = segmentColorHex(segs[i], colorModeRef.current, mapMetricsRef.current, i);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

    drawRouteHighlightPulse(
      ctx,
      (lon, lat) => map.project([lon, lat]),
      curAnalysis,
      transitionPulseRef.current
    );

    const nowMs = performance.now();
    if (replayRef.current.active) {
      drawReplayProgressOverlay(
        ctx,
        (lon, lat) => map.project([lon, lat]),
        curAnalysis,
        replayRef.current.progressIdx,
        nowMs
      );
      const activeHl =
        replayRef.current.activeHighlightIdx >= 0
          ? replayHighlightsRef.current[replayRef.current.activeHighlightIdx] ?? null
          : null;
      if (activeHl) {
        const hlProgress = Math.min(1, replayRef.current.pauseElapsedMs / Math.max(1, activeHl.pauseMs));
        drawReplayPoiCallout(
          ctx,
          rect.width,
          rect.height,
          (lon, lat) => map.project([lon, lat]),
          curAnalysis,
          activeHl,
          hlProgress,
          nowMs
        );
      }
    }

    drawRouteAnnotations(
      ctx,
      rect.width,
      rect.height,
      (lon, lat) => map.project([lon, lat]),
      curAnalysis,
      replayRef.current.active || showcaseRef.current ? null : hoveredSegRef.current,
      !hasNativeArrows && !replayRef.current.active,
      replayRef.current.active
    );

    const activeShowcase = showcaseRef.current;
    if (activeShowcase && activeShowcase.pois.length > 0 && !replayRef.current.active) {
      const elapsed = nowMs - activeShowcase.startTs;
      const fadeIn = Math.min(1, Math.max(0, (elapsed - 720) / 380));
      const fadeOut = Math.min(1, Math.max(0, (activeShowcase.totalMs - elapsed) / 420));
      const rawAlpha = Math.min(fadeIn, fadeOut);
      if (rawAlpha > 0.01) {
        const alpha = rawAlpha * rawAlpha * (3 - 2 * rawAlpha);
        const risePx = (1 - fadeIn) * 8;
        const placedRects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
        const pad = 10;

        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.textBaseline = "top";

        for (let k = 0; k < activeShowcase.pois.length; k++) {
          const hl = activeShowcase.pois[k];
          const seg = curAnalysis.segments[hl.idx];
          if (!seg) continue;
          const pt = map.project([seg.visLon, seg.visLat]);
          if (pt.x < -30 || pt.x > rect.width + 30 || pt.y < -30 || pt.y > rect.height + 30) {
            continue;
          }

          ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          const titleW = ctx.measureText(hl.mapTitle).width;
          ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
          const subW = hl.mapSub ? ctx.measureText(hl.mapSub).width : 0;
          const cardW = Math.max(titleW, subW) + 20;
          const cardH = hl.mapSub ? 34 : 22;

          const preferAbove = k % 2 === 0;
          const sides = preferAbove ? [-1, 1] : [1, -1];
          const stemLen = 34;

          let chosenRect: { x1: number; y1: number; x2: number; y2: number; dir: number } | null = null;
          for (const dir of sides) {
            const rawCx = pt.x;
            const cx = Math.max(pad + cardW * 0.5, Math.min(rect.width - pad - cardW * 0.5, rawCx));
            const y1 =
              dir < 0
                ? pt.y - stemLen - cardH + risePx
                : pt.y + stemLen - risePx;
            const y2 = y1 + cardH;
            if (y1 < 50 || y2 > rect.height - 44) continue;
            const rectCand = { x1: cx - cardW * 0.5, y1, x2: cx + cardW * 0.5, y2 };
            const collides = placedRects.some(
              (r) =>
                !(
                  rectCand.x2 + 12 < r.x1 ||
                  rectCand.x1 - 12 > r.x2 ||
                  rectCand.y2 + 8 < r.y1 ||
                  rectCand.y1 - 8 > r.y2
                )
            );
            if (!collides) {
              chosenRect = { ...rectCand, dir };
              break;
            }
          }
          if (!chosenRect) continue;
          placedRects.push(chosenRect);

          const cardX = chosenRect.x1;
          const cardY = chosenRect.y1;
          const stemAnchorY = chosenRect.dir < 0 ? cardY + cardH : cardY;

          // Stem line
          ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          ctx.moveTo(pt.x, pt.y);
          ctx.lineTo(pt.x, stemAnchorY);
          ctx.stroke();

          // Glowing pin dot on the ribbon
          ctx.fillStyle = hl.accent;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "#0a0a0c";
          ctx.lineWidth = 1.5;
          ctx.stroke();

          // Crisp obsidian telemetry card
          ctx.fillStyle = "rgba(10, 10, 12, 0.92)";
          ctx.fillRect(cardX, cardY, cardW, cardH);
          ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
          ctx.lineWidth = 1;
          ctx.strokeRect(cardX, cardY, cardW, cardH);

          // Left accent bar
          ctx.fillStyle = hl.accent;
          ctx.fillRect(cardX, cardY, 2.5, cardH);

          // Title & subtitle
          ctx.fillStyle = "#f5f5f5";
          ctx.font = "700 10px ui-monospace, SFMono-Regular, Menlo, monospace";
          ctx.fillText(hl.mapTitle, cardX + 9, cardY + 6);
          if (hl.mapSub) {
            ctx.fillStyle = "#b0b4ba";
            ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
            ctx.fillText(hl.mapSub, cardX + 9, cardY + 20);
          }
        }
        ctx.restore();
      }
    }
  };

  // Initialize MapLibre or switch inline styles
  useEffect(() => {
    if (basemap === "schematic") {
      if (mapRef.current) {
        const ro = (mapRef.current as unknown as { __ro?: ResizeObserver }).__ro;
        ro?.disconnect();
        mapRef.current.remove();
        mapRef.current = null;
      }
      lastRouteKeyRef.current = "";
      setHoveredSeg(null);
      return;
    }

    const container = mapContainerRef.current;
    if (!container) return;

    const initialGeo = buildRouteGeoJson(
      analysisRef.current,
      colorModeRef.current,
      splitLanesRef.current,
      mapMetricsRef.current
    );
    const isSplit = splitLanesRef.current && analysisRef.current.hasOverlap;
    const enableTerrain = hasSignificantElevation(analysisRef.current.segments);
    const inlineStyle = buildInlineStyle(basemap, initialGeo, isSplit, enableTerrain);

    if (mapRef.current) {
      mapRef.current.setStyle(inlineStyle);
      return;
    }

    try {
      const map = new MapLibreMap({
        container,
        style: inlineStyle,
        center: [58.472, 23.614],
        zoom: 12.6,
        pitch: 54,
        maxPitch: 78,
        bearing: -15,
        attributionControl: false,
      });

      map.addControl(new NavigationControl({ visualizePitch: true }), "bottom-right");

      map.on("load", () => {
        map.resize();
        ensureArrowImage(map);
        pushSegmentsToSources(map);
        drawProjectedOverlay(map);
      });

      map.on("style.load", () => {
        ensureArrowImage(map);
        pushSegmentsToSources(map);
        drawProjectedOverlay(map);
      });

      map.on("render", () => {
        drawProjectedOverlay(map);
      });

      const pickSegmentAtPoint = (pt: { x: number; y: number }): DisplaySegment | null => {
        const activeLayers = ["thermal-ribbon-3d", "thermal-line-core"].filter((id) =>
          Boolean(map.getLayer(id))
        );
        const feats = activeLayers.length
          ? map.queryRenderedFeatures([pt.x, pt.y], { layers: activeLayers })
          : [];
        const feat = feats[0];
        if (feat && feat.properties) {
          const idx = Number(feat.properties.idx);
          const matched = analysisRef.current.segments[idx];
          if (matched) return matched;
        }
        const segs = analysisRef.current.segments;
        if (segs.length >= 2) {
          let best: DisplaySegment | null = null;
          let bestD2 = 484; // ~22px touch/mouse radius
          for (const s of segs) {
            const p = map.project([s.visLon, s.visLat]);
            const d2 = (p.x - pt.x) ** 2 + (p.y - pt.y) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = s;
            }
          }
          return best;
        }
        return null;
      };

      map.on("mousemove", (e: MapLayerMouseEvent) => {
        const matched = pickSegmentAtPoint(e.point);
        if (matched) {
          setHoveredSeg({ seg: matched, x: e.point.x, y: e.point.y });
        } else {
          setHoveredSeg(null);
        }
      });

      map.on("click", (e: MapLayerMouseEvent) => {
        const matched = pickSegmentAtPoint(e.point);
        if (matched) {
          setHoveredSeg({ seg: matched, x: e.point.x, y: e.point.y });
        } else {
          setHoveredSeg(null);
        }
      });

      map.on("mouseout", () => setHoveredSeg(null));
      map.getCanvas().addEventListener("webglcontextlost", () => setBasemap("schematic"));
      map.on("error", (ev) => {
        if (ev?.error && !String(ev.error.message || "").includes("Failed to fetch")) {
          console.warn("MapLibre warning:", ev.error);
        }
      });

      const ro = new ResizeObserver(() => {
        map.resize();
        drawProjectedOverlay(map);
      });
      ro.observe(container);
      (map as unknown as { __ro?: ResizeObserver }).__ro = ro;

      mapRef.current = map;
    } catch {
      setBasemap("schematic");
    }
  }, [basemap]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (mapRef.current) {
        const ro = (mapRef.current as unknown as { __ro?: ResizeObserver }).__ro;
        ro?.disconnect();
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, []);

  // Smooth animated layer morph whenever colorMode changes (colors + 3D heights morph together)
  const triggerLayerMorph = useCallback(
    (fromMode: MapColorMode, toMode: MapColorMode) => {
      if (fromMode === toMode) return;
      if (layerMorphRef.current) {
        cancelAnimationFrame(layerMorphRef.current.rafId);
        layerMorphRef.current = null;
      }

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const map = mapRef.current;
      if (reducedMotion || basemapRef.current === "schematic" || !map) {
        if (map) pushSegmentsToSources(map, null);
        return;
      }

      const startTs = performance.now();
      const durationMs = 520;
      let lastPush = 0;

      const step = (now: number) => {
        const raw = Math.min(1, Math.max(0, (now - startTs) / durationMs));
        const eased = easeInOutCubic(raw);
        if (raw >= 1) {
          layerMorphRef.current = null;
          if (mapRef.current) pushSegmentsToSources(mapRef.current, null);
          return;
        }
        if (mapRef.current && now - lastPush >= 26) {
          lastPush = now;
          pushSegmentsToSources(mapRef.current, { fromMode, toMode, t: eased });
        }
        const nextRaf = requestAnimationFrame(step);
        if (layerMorphRef.current) {
          layerMorphRef.current.rafId = nextRaf;
        }
      };

      layerMorphRef.current = {
        fromMode,
        toMode,
        startTs,
        durationMs,
        rafId: requestAnimationFrame(step),
      };
    },
    []
  );

  // Smooth staggered bending animation when toggling Unroll (peels Start→Finish or rolls back Finish→Start)
  const triggerUnrollMorph = useCallback(
    (fromAnalysis: RouteGeometryAnalysis, toAnalysis: RouteGeometryAnalysis, unrolling: boolean) => {
      const startAnalysis = unrollMorphRef.current ? analysisRef.current : fromAnalysis;
      if (unrollMorphRef.current) {
        cancelAnimationFrame(unrollMorphRef.current.rafId);
        unrollMorphRef.current = null;
      }

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const map = mapRef.current;
      const fromSegs = startAnalysis.segments;
      const toSegs = toAnalysis.segments;
      if (
        reducedMotion ||
        basemapRef.current === "schematic" ||
        !map ||
        fromSegs.length < 2 ||
        fromSegs.length !== toSegs.length
      ) {
        analysisRef.current = toAnalysis;
        if (map) {
          pushSegmentsToSources(map);
          drawProjectedOverlay(map);
        }
        return;
      }

      const fromSpanRatio = startAnalysis.unrollSpanRatio ?? 1;
      const toSpanRatio = toAnalysis.unrollSpanRatio ?? 1;
      const startTs = performance.now();
      const durationMs = 1100;
      const stagger = 0.24;
      const windowFrac = 1 - stagger;
      const n = toSegs.length;
      const denom = Math.max(1, n - 1);
      let lastPush = 0;

      // Immediately hold the starting shape so there is zero 1-frame snap before frame 1
      analysisRef.current = startAnalysis;
      pushSegmentsToSources(map);
      drawProjectedOverlay(map);

      // Quartic ease-in-out gives a silkier launch & soft cushioned settle than cubic
      const smoothEase = (x: number): number =>
        x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;

      const step = (now: number) => {
        const curMap = mapRef.current;
        const raw = Math.min(1, Math.max(0, (now - startTs) / durationMs));
        if (raw >= 1 || !curMap) {
          unrollMorphRef.current = null;
          analysisRef.current = toAnalysis;
          if (curMap) {
            pushSegmentsToSources(curMap);
            drawProjectedOverlay(curMap);
          }
          return;
        }

        const globalT = smoothEase(raw);
        const morphedSegs: DisplaySegment[] = toSegs.map((target, i) => {
          const from = fromSegs[i];
          const order = unrolling ? i / denom : 1 - i / denom;
          const localRaw = Math.min(1, Math.max(0, (raw - order * stagger) / windowFrac));
          const t = smoothEase(localRaw);
          return {
            ...target,
            visLon: lerp(from.visLon, target.visLon, t),
            visLat: lerp(from.visLat, target.visLat, t),
          };
        });

        analysisRef.current = {
          ...toAnalysis,
          segments: morphedSegs,
          isUnrolled: unrolling ? globalT > 0.02 : globalT < 0.98,
          unrollSpanRatio: lerp(fromSpanRatio, toSpanRatio, globalT),
        };

        // Keep WebGL GeoJSON worker silky at ~30fps while 2D overlay glides at full 60fps
        if (now - lastPush >= 32) {
          lastPush = now;
          pushSegmentsToSources(curMap);
        }
        drawProjectedOverlay(curMap);

        const nextRaf = requestAnimationFrame(step);
        if (unrollMorphRef.current) {
          unrollMorphRef.current.rafId = nextRaf;
        }
      };

      unrollMorphRef.current = {
        fromSegs,
        toSegs,
        fromSpanRatio,
        toSpanRatio,
        unrolling,
        startTs,
        durationMs,
        rafId: requestAnimationFrame(step),
      };
    },
    []
  );

  // Re-push MapLibre GeoJSON geometry/colors when segments, colorMode, or splitLanes change
  const lastRouteKeyRef = useRef<string>("");
  useEffect(() => {
    const segs = analysis.segments;
    if (segs.length < 2 || basemap === "schematic" || !mapRef.current) return;

    const lats = segs.map((s) => s.visLat);
    const lons = segs.map((s) => s.visLon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const routeKey = `${segs.length}:${segs[0].lat.toFixed(4)}:${segs[segs.length - 1].lat.toFixed(4)}:u${unrollLanes ? 1 : 0}`;

    const map = mapRef.current;

    const prevSnap = prevUnrollSnapshotRef.current;
    const isUnrollToggle =
      !pendingReplayStartRef.current &&
      prevSnap != null &&
      prevSnap.routeId === baseRouteIdentity &&
      prevSnap.unroll !== unrollLanes &&
      prevSnap.analysis.segments.length === segs.length;
    prevUnrollSnapshotRef.current = {
      routeId: baseRouteIdentity,
      unroll: unrollLanes,
      analysis,
    };

    // Animate color + 3D height transition when switching layers
    const prevMode = prevColorModeForMorphRef.current;
    prevColorModeForMorphRef.current = colorMode;

    if (isUnrollToggle && prevSnap) {
      setHoveredSeg(null);
      triggerUnrollMorph(prevSnap.analysis, analysis, unrollLanes);
    } else {
      if (unrollMorphRef.current) {
        cancelAnimationFrame(unrollMorphRef.current.rafId);
        unrollMorphRef.current = null;
      }
      analysisRef.current = analysis;
      if (prevMode !== colorMode) {
        triggerLayerMorph(prevMode, colorMode);
      } else {
        pushSegmentsToSources(map);
      }
    }

    // Keep twin split lanes punchy and distinct without flattening the 3D effect;
    // on detected 400m track loops, render crisp flat colored lines with zero chunky boxes.
    const isTrack = Boolean(analysis.isTrack);
    const isSplit = !unrollLanes && splitLanes && analysis.hasOverlap;
    if (map.getLayer("thermal-line-core")) {
      map.setPaintProperty(
        "thermal-line-core",
        "line-width",
        isTrack ? (isSplit ? 2.8 : 4.2) : isSplit ? 3.8 : 5.0
      );
      if (!transitionPulseRef.current) {
        map.setPaintProperty(
          "thermal-outline-halo",
          "line-width",
          isTrack ? (isSplit ? 4.4 : 6.0) : isSplit ? 5.6 : 7.5
        );
        map.setPaintProperty("thermal-outline-halo", "line-opacity", isTrack ? 0.35 : 0.45);
      }
      map.setPaintProperty(
        "thermal-ground-shadow",
        "line-width",
        isTrack ? (isSplit ? 5.5 : 7.5) : isSplit ? 8 : 13
      );
      map.setPaintProperty("thermal-ground-shadow", "line-opacity", isTrack ? 0.65 : isSplit ? 0.72 : 0.9);
    }
    if (map.getLayer("thermal-ribbon-3d")) {
      map.setPaintProperty(
        "thermal-ribbon-3d",
        "fill-extrusion-opacity",
        isTrack ? 0 : isSplit ? 0.9 : 0.94
      );
    }

    if (lastRouteKeyRef.current !== routeKey) {
      lastRouteKeyRef.current = routeKey;
      const enableTerrain = !unrollLanes && !isTrack && hasSignificantElevation(segs);
      if (map.getSource("terrainDem")) {
        map.setTerrain(enableTerrain ? { source: "terrainDem", exaggeration: 1.0 } : null);
      }
      if (map.getLayer("terrain-hillshade")) {
        map.setLayoutProperty("terrain-hillshade", "visibility", enableTerrain ? "visible" : "none");
      }
      idlePanPausedUntilRef.current = performance.now() + (isUnrollToggle ? 1250 : 900);
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        {
          padding: unrollLanes ? 64 : isTrack ? 48 : 56,
          pitch: isTrack ? 18 : unrollLanes ? 58 : 54,
          bearing: unrollLanes ? -6 : -15,
          duration: isUnrollToggle ? 1100 : 550,
          ...(isUnrollToggle
            ? {
                easing: (x: number) =>
                  x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2,
              }
            : {}),
          maxZoom: isTrack && !unrollLanes ? 18.2 : 15.5,
        }
      );
    }
    if (!isUnrollToggle) {
      drawProjectedOverlay(map);
    }
  }, [analysis, basemap, baseRouteIdentity, colorMode, splitLanes, unrollLanes, triggerLayerMorph, triggerUnrollMorph]);

  useEffect(() => {
    return () => {
      if (layerMorphRef.current) {
        cancelAnimationFrame(layerMorphRef.current.rafId);
        layerMorphRef.current = null;
      }
      if (unrollMorphRef.current) {
        cancelAnimationFrame(unrollMorphRef.current.rafId);
        unrollMorphRef.current = null;
      }
      if (showcaseRef.current) {
        cancelAnimationFrame(showcaseRef.current.rafId);
        window.clearTimeout(showcaseRef.current.timeoutId);
        showcaseRef.current = null;
      }
    };
  }, []);

  const replayHighlights = useMemo(
    () => buildReplayHighlights(analysis, mapMetrics, mode, effectiveSimData?.summary),
    [analysis, mapMetrics, mode, effectiveSimData?.summary]
  );
  const replayHighlightsRef = useRef<ReplayHighlight[]>(replayHighlights);
  replayHighlightsRef.current = replayHighlights;

  const sampleTerrainOcclusion = useCallback(
    (
      map: MapLibreMap,
      targetLon: number,
      targetLat: number,
      targetEle: number,
      bearingDeg: number,
      camDistM: number,
      pitchDeg: number
    ): number => {
      if (typeof map.queryTerrainElevation !== "function") return -999;
      const cosLat = Math.max(0.2, Math.cos((targetLat * Math.PI) / 180));
      // Camera sits opposite the viewing bearing (behind the viewer looking toward target)
      const camFromTargetRad = (((bearingDeg + 180) % 360) * Math.PI) / 180;
      const dirX = Math.sin(camFromTargetRad);
      const dirY = Math.cos(camFromTargetRad);
      const elevAngleRad = Math.max(0.12, ((90 - pitchDeg) * Math.PI) / 180);
      const slope = Math.tan(elevAngleRad);

      let maxOcclusion = -Infinity;
      const samples = [0.22, 0.4, 0.58, 0.76, 0.94, 1.08];
      for (let s = 0; s < samples.length; s++) {
        const dM = camDistM * samples[s];
        const sLon = targetLon + (dirX * dM) / (111320 * cosLat);
        const sLat = targetLat + (dirY * dM) / 111320;
        const terrEle = map.queryTerrainElevation([sLon, sLat]);
        if (terrEle == null || !Number.isFinite(terrEle)) continue;
        // Require a clean comfort margin above terrain so ridges never graze the runner
        const rayEle = targetEle + dM * slope;
        const deficit = terrEle - (rayEle - 18);
        if (deficit > maxOcclusion) maxOcclusion = deficit;
      }
      return maxOcclusion === -Infinity ? -999 : maxOcclusion;
    },
    []
  );

  const chooseClearMountainCamera = useCallback(
    (
      map: MapLibreMap,
      runnerLon: number,
      runnerLat: number,
      runnerEleRaw: number,
      preferredBearingDeg: number,
      currentBearingDeg: number,
      targetZoom: number,
      basePitchDeg: number
    ): { bearing: number; pitch: number; zoomAdjust: number } => {
      const cosLat = Math.max(0.2, Math.cos((runnerLat * Math.PI) / 180));
      const queriedRunner =
        typeof map.queryTerrainElevation === "function"
          ? map.queryTerrainElevation([runnerLon, runnerLat])
          : null;
      const runnerEle =
        queriedRunner != null && Number.isFinite(queriedRunner)
          ? Math.max(queriedRunner, runnerEleRaw)
          : runnerEleRaw;

      const mPerPx = (156543.03392 * cosLat) / Math.pow(2, targetZoom);
      const baseCamDistM = Math.max(
        260,
        Math.min(2600, 420 * mPerPx * Math.sin((basePitchDeg * Math.PI) / 180))
      );

      // Evaluate 12 bearings around the runner; start with preferred side angle and opposite valley side
      const offsets = [0, 180, 45, -45, 90, -90, 135, -135, 22, -22, 68, -68];
      let bestBearing = preferredBearingDeg;
      let bestScore = Infinity;
      let bestOcc = Infinity;

      for (let i = 0; i < offsets.length; i++) {
        const cand = (((preferredBearingDeg + offsets[i]) % 360) + 360) % 360;
        const occ = sampleTerrainOcclusion(
          map,
          runnerLon,
          runnerLat,
          runnerEle,
          cand,
          baseCamDistM,
          basePitchDeg
        );
        const blockedPenalty = occ > 0 ? occ * 8.0 + 420 : occ * 0.25;
        const prefDist = Math.abs(shortestAngleDiffDeg(preferredBearingDeg, cand));
        const curDist = Math.abs(shortestAngleDiffDeg(currentBearingDeg, cand));
        // Favor smooth camera motion and side-profile framing when multiple angles are unobstructed
        const score = blockedPenalty + prefDist * 0.8 + curDist * 1.15;
        if (score < bestScore) {
          bestScore = score;
          bestBearing = cand;
          bestOcc = occ;
        }
      }

      // If steep surrounding walls still encroach on the best angle, raise camera pitch higher
      let finalPitch = basePitchDeg;
      let zoomAdjust = 0;
      if (bestOcc > 0) {
        const pitchCandidates = [56, 49, 43, 38];
        for (let p = 0; p < pitchCandidates.length; p++) {
          const pDeg = pitchCandidates[p];
          const pOcc = sampleTerrainOcclusion(
            map,
            runnerLon,
            runnerLat,
            runnerEle,
            bestBearing,
            baseCamDistM * 0.92,
            pDeg
          );
          finalPitch = pDeg;
          zoomAdjust = p >= 2 ? -0.35 : -0.15;
          if (pOcc <= 0) break;
        }
      }

      return { bearing: bestBearing, pitch: finalPitch, zoomAdjust };
    },
    [sampleTerrainOcclusion]
  );

  const fitFullRoute3D = useCallback((duration = 900) => {
    const map = mapRef.current;
    const segs = analysisRef.current.segments;
    if (!map || segs.length < 2) return;
    idlePanPausedUntilRef.current = performance.now() + duration + 350;
    const lats = segs.map((s) => s.visLat);
    const lons = segs.map((s) => s.visLon);
    map.fitBounds(
      [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      { padding: 56, pitch: 54, bearing: -15, duration, maxZoom: 15.5 }
    );
  }, []);

  /**
   * Dramatic ground-level panoramic finish shot on mountain routes: looks cleanly across
   * the climb axis from the unobstructed valley side so the full vertical gain reads clearly.
   */
  const fitMountainFinishView = useCallback(
    (duration = 1450) => {
      const map = mapRef.current;
      const segs = analysisRef.current.segments;
      if (!map || segs.length < 2) return;
      idlePanPausedUntilRef.current = performance.now() + duration + 400;

      let lowIdx = 0;
      let highIdx = 0;
      for (let i = 1; i < segs.length; i++) {
        if (segs[i].ele < segs[lowIdx].ele) lowIdx = i;
        if (segs[i].ele > segs[highIdx].ele) highIdx = i;
      }
      const low = segs[lowIdx];
      const high = segs[highIdx];
      const midLon = (low.visLon + high.visLon) * 0.5;
      const midLat = (low.visLat + high.visLat) * 0.5;
      const midEle = (low.ele + high.ele) * 0.5;
      const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
      const dx = (high.visLon - low.visLon) * 111320 * cosLat;
      const dy = (high.visLat - low.visLat) * 111320;
      const climbSpanM = Math.max(400, Math.hypot(dx, dy));
      const climbBearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;

      // Test both broadside profile bearings plus diagonal low-angle alternatives
      const sideCandidates = [
        (climbBearing + 90) % 360,
        (climbBearing + 270) % 360,
        (climbBearing + 65) % 360,
        (climbBearing + 295) % 360,
        (climbBearing + 120) % 360,
        (climbBearing + 240) % 360,
      ];
      const probeDistM = Math.max(900, Math.min(4800, climbSpanM * 1.15));

      let bestBearing = sideCandidates[0];
      let bestPitch = 74;
      let bestOcc = Infinity;

      for (const pitchTry of [74, 69, 63, 56]) {
        for (const cand of sideCandidates) {
          const occ = sampleTerrainOcclusion(
            map,
            midLon,
            midLat,
            midEle,
            cand,
            probeDistM,
            pitchTry
          );
          if (occ < bestOcc) {
            bestOcc = occ;
            bestBearing = cand;
            bestPitch = pitchTry;
          }
        }
        if (bestOcc <= 0) break;
      }

      const lats = segs.map((s) => s.visLat);
      const lons = segs.map((s) => s.visLon);
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        {
          padding: { top: 84, bottom: 48, left: 48, right: 48 },
          pitch: bestPitch,
          bearing: bestBearing,
          duration,
          maxZoom: 15.2,
        }
      );
    },
    [sampleTerrainOcclusion]
  );

  const stopReplay = useCallback(
    (restoreOverview = true) => {
      const r = replayRef.current;
      if (!r.active) return;
      r.active = false;
      r.paused = false;
      r.activeHighlightIdx = -1;
      r.pauseElapsedMs = 0;
      r.triggeredIds.clear();
      r.camInitialized = false;
      r.lastGeoPushTs = 0;
      r.userFreeLook = false;
      r.userInteracting = false;
      r.userFreeLookUntilMs = 0;
      r.userZoomOffset = 0;
      r.userZoomingUntilMs = 0;
      setReplayState({
        active: false,
        paused: false,
        freeLook: false,
        progressIdx: 0,
        highlight: null,
        highlightProgress: 0,
      });
      setColorMode(r.prevColorMode);
      setShowWindFlow(r.prevWindFlow);
      if (mapRef.current) {
        pushSegmentsToSources(mapRef.current);
        drawProjectedOverlay(mapRef.current);
      }
      if (restoreOverview) {
        fitFullRoute3D(850);
      }
    },
    [fitFullRoute3D]
  );

  const startReplay = useCallback(() => {
    if (analysisRef.current.segments.length < 4) return;
    if (basemapRef.current === "schematic" || analysisRef.current.isUnrolled) {
      pendingReplayStartRef.current = true;
      if (analysisRef.current.isUnrolled) {
        setUnrollLanes(false);
      }
      if (basemapRef.current === "schematic") {
        setBasemap("esri-dark");
      }
      return;
    }
    const r = replayRef.current;
    r.prevColorMode = colorModeRef.current;
    r.prevWindFlow = showWindFlowRef.current;
    r.active = true;
    r.paused = false;
    r.progressIdx = 0;
    r.activeHighlightIdx = -1;
    r.pauseElapsedMs = 0;
    r.triggeredIds.clear();
    r.camInitialized = false;
    r.lastGeoPushTs = 0;
    r.userFreeLook = false;
    r.userInteracting = false;
    r.userFreeLookUntilMs = 0;
    r.userZoomOffset = 0;
    r.userZoomingUntilMs = 0;
    setHoveredSeg(null);

    // Always lock directly to Effort base layer when starting 3D Run (no spurious morph flash)
    if (layerMorphRef.current) {
      cancelAnimationFrame(layerMorphRef.current.rafId);
      layerMorphRef.current = null;
    }
    if (unrollMorphRef.current) {
      cancelAnimationFrame(unrollMorphRef.current.rafId);
      unrollMorphRef.current = null;
    }
    if (showcaseRef.current) {
      cancelAnimationFrame(showcaseRef.current.rafId);
      window.clearTimeout(showcaseRef.current.timeoutId);
      showcaseRef.current = null;
    }
    prevColorModeForMorphRef.current = "effort";
    colorModeRef.current = "effort";
    setColorMode("effort");
    setShowWindFlow(false);

    const firstHl = replayHighlightsRef.current[0] ?? null;
    if (firstHl && firstHl.idx === 0) {
      r.triggeredIds.add(firstHl.id);
      r.activeHighlightIdx = 0;
    }

    if (mapRef.current) {
      pushSegmentsToSources(mapRef.current);
      drawProjectedOverlay(mapRef.current);
    }

    setReplayState({
      active: true,
      paused: false,
      freeLook: false,
      progressIdx: 0,
      highlight: firstHl && firstHl.idx === 0 ? firstHl : null,
      highlightProgress: 0,
    });
  }, []);

  // Auto-start replay once back on a real 3D map and unroll mode is disabled
  useEffect(() => {
    if (basemap !== "schematic" && !unrollLanes && pendingReplayStartRef.current) {
      pendingReplayStartRef.current = false;
      const t = window.setTimeout(() => startReplay(), 300);
      return () => window.clearTimeout(t);
    }
  }, [basemap, unrollLanes, startReplay]);

  // Stop replay cleanly when switching to a different route or 2D Grid
  useEffect(() => {
    if (replayRef.current.active && (basemap === "schematic" || analysis.segments.length < 4)) {
      stopReplay(false);
    }
  }, [basemap, analysis.segments.length, stopReplay]);

  // Let users freely drag, orbit, pitch, and zoom during 3D Run without pausing or breaking playback.
  // Strictly ignore programmatic camera moves (easeTo/jumpTo) so follow cam never locks itself out.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    let autoReturnTimerId: number | null = null;

    const clearAutoReturn = () => {
      if (autoReturnTimerId !== null) {
        window.clearTimeout(autoReturnTimerId);
        autoReturnTimerId = null;
      }
    };

    const getRouteBounds = () => {
      const segs = analysisRef.current.segments;
      if (segs.length < 2) return null;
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
      return { segs, minLat, maxLat, minLon, maxLon };
    };

    const isMovedAwayFromRoute = (m: typeof map, boundsInfo: NonNullable<ReturnType<typeof getRouteBounds>>) => {
      const { segs, minLat, maxLat, minLon, maxLon } = boundsInfo;
      const vb = m.getBounds();
      const west = vb.getWest();
      const east = vb.getEast();
      const south = vb.getSouth();
      const north = vb.getNorth();

      // Quick full-outside check
      if (maxLon < west || minLon > east || maxLat < south || minLat > north) {
        return true;
      }

      // Check fraction of route points visible inside current viewport
      const sampleCount = Math.min(segs.length, 60);
      const step = Math.max(1, segs.length / sampleCount);
      let visibleCount = 0;
      let totalSampled = 0;
      for (let i = 0; i < segs.length; i += step) {
        const s = segs[Math.floor(i)];
        totalSampled++;
        if (s.visLon >= west && s.visLon <= east && s.visLat >= south && s.visLat <= north) {
          visibleCount++;
        }
      }
      if (totalSampled > 0 && visibleCount / totalSampled < 0.2) {
        return true;
      }

      // Check if user zoomed way out so the route is barely visible (< 4% of viewport span)
      const viewSpanLon = Math.max(1e-6, east - west);
      const viewSpanLat = Math.max(1e-6, north - south);
      const routeSpanLon = Math.max(0, maxLon - minLon);
      const routeSpanLat = Math.max(0, maxLat - minLat);
      if (Math.max(routeSpanLon / viewSpanLon, routeSpanLat / viewSpanLat) < 0.04) {
        return true;
      }

      return false;
    };

    const scheduleAutoReturn = () => {
      clearAutoReturn();
      if (replayRef.current.active || showcaseRef.current) return;
      autoReturnTimerId = window.setTimeout(() => {
        autoReturnTimerId = null;
        if (
          replayRef.current.active ||
          showcaseRef.current ||
          idlePanInteractingRef.current ||
          unrollMorphRef.current
        ) {
          return;
        }
        const boundsInfo = getRouteBounds();
        if (!boundsInfo || !isMovedAwayFromRoute(map, boundsInfo)) return;
        const avgStep = analysisRef.current.totalDistM / Math.max(1, boundsInfo.segs.length);
        const trackMode = avgStep < 15;
        idlePanPausedUntilRef.current = performance.now() + 1250;
        map.fitBounds(
          [
            [boundsInfo.minLon, boundsInfo.minLat],
            [boundsInfo.maxLon, boundsInfo.maxLat],
          ],
          {
            padding: trackMode ? 48 : 56,
            pitch: trackMode ? 18 : 54,
            bearing: -15,
            duration: 900,
            maxZoom: trackMode ? 18.2 : 15.5,
          }
        );
      }, 4000);
    };

    const enterFreeLook = (ev?: { originalEvent?: Event }) => {
      if (ev?.originalEvent) {
        idlePanInteractingRef.current = true;
        idlePanPausedUntilRef.current = performance.now() + 6500;
        clearAutoReturn();
      }
      const r = replayRef.current;
      if (!r.active || r.isProgrammaticMove || !ev?.originalEvent) return;
      r.userInteracting = true;
      r.userFreeLook = true;
      r.userFreeLookUntilMs = performance.now() + 4000;
      setReplayState((prev) => (prev.freeLook ? prev : { ...prev, freeLook: true }));
    };

    const endFreeLookGesture = (ev?: { originalEvent?: Event }) => {
      if (!ev || ev.originalEvent) {
        idlePanInteractingRef.current = false;
        idlePanPausedUntilRef.current = performance.now() + 6500;
        scheduleAutoReturn();
      }
      const r = replayRef.current;
      if (!r.active) return;
      if (ev && !ev.originalEvent) return;
      r.userInteracting = false;
      r.userFreeLookUntilMs = performance.now() + 4000;
    };

    const releasePointerSafety = () => {
      if (idlePanInteractingRef.current) {
        idlePanInteractingRef.current = false;
        scheduleAutoReturn();
      }
      const r = replayRef.current;
      if (!r.active || !r.userInteracting) return;
      r.userInteracting = false;
      r.userFreeLookUntilMs = performance.now() + 4000;
    };

    const onWheel = () => {
      idlePanPausedUntilRef.current = performance.now() + 5000;
      scheduleAutoReturn();
      const r = replayRef.current;
      if (!r.active) return;
      // Preserve the animation AND keep side-following while honoring the user's chosen zoom
      r.userZoomingUntilMs = performance.now() + 300;
    };

    const onZoomStart = (ev?: { originalEvent?: Event }) => {
      if (ev?.originalEvent) {
        idlePanPausedUntilRef.current = performance.now() + 5000;
        clearAutoReturn();
      }
      const r = replayRef.current;
      if (!r.active || r.isProgrammaticMove || !ev?.originalEvent) return;
      r.userZoomingUntilMs = performance.now() + 450;
    };

    const onZoomEnd = (ev?: { originalEvent?: Event }) => {
      if (!ev || ev.originalEvent) {
        scheduleAutoReturn();
      }
      const r = replayRef.current;
      if (!r.active || r.isProgrammaticMove || !ev?.originalEvent) return;
      r.userInteracting = false;
      r.userZoomingUntilMs = performance.now() + 180;
      const distM = analysisRef.current.totalDistM;
      const baseZ = distM <= 5500 ? 15.9 : distM <= 12500 ? 15.4 : distM <= 25000 ? 14.9 : 14.3;
      r.userZoomOffset = Math.max(-3.5, Math.min(2.2, map.getZoom() - baseZ));
    };

    map.on("dragstart", enterFreeLook);
    map.on("rotatestart", enterFreeLook);
    map.on("pitchstart", enterFreeLook);
    map.on("dragend", endFreeLookGesture);
    map.on("rotateend", endFreeLookGesture);
    map.on("pitchend", endFreeLookGesture);
    map.on("wheel", onWheel);
    map.on("zoomstart", onZoomStart);
    map.on("zoomend", onZoomEnd);
    window.addEventListener("pointerup", releasePointerSafety);
    window.addEventListener("touchend", releasePointerSafety);
    window.addEventListener("touchcancel", releasePointerSafety);

    return () => {
      clearAutoReturn();
      map.off("dragstart", enterFreeLook);
      map.off("rotatestart", enterFreeLook);
      map.off("pitchstart", enterFreeLook);
      map.off("dragend", endFreeLookGesture);
      map.off("rotateend", endFreeLookGesture);
      map.off("pitchend", endFreeLookGesture);
      map.off("wheel", onWheel);
      map.off("zoomstart", onZoomStart);
      map.off("zoomend", onZoomEnd);
      window.removeEventListener("pointerup", releasePointerSafety);
      window.removeEventListener("touchend", releasePointerSafety);
      window.removeEventListener("touchcancel", releasePointerSafety);
    };
  }, [basemap]);

  // Gentle ambient 3D bearing orbit while viewing the overview so terrain & wall depth pop
  useEffect(() => {
    if (replayState.active || basemap === "schematic") return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    let rafId = 0;
    let prevTs = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.08, Math.max(0.001, (now - prevTs) / 1000));
      prevTs = now;
      const map = mapRef.current;
      if (
        map &&
        !replayRef.current.active &&
        !idlePanInteractingRef.current &&
        now >= idlePanPausedUntilRef.current &&
        !document.hidden &&
        analysisRef.current.segments.length >= 2
      ) {
        map.setBearing((map.getBearing() + dt * 3.2) % 360);
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [replayState.active, basemap]);

  // Guided 3D Run replay loop: progressive 3D track lay-down, smart curvature/split-aware panning,
  // effort-base layer switching with morph transitions, and animated on-map POI callouts.
  useEffect(() => {
    if (!replayState.active || basemap === "schematic") return;
    let rafId = 0;
    let prevTs = performance.now();
    let lastEmitTs = prevTs;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const TRAVEL_DURATION_SEC = 18.0;

    const computeBaseChaseZoom = (distM: number) => {
      if (distM <= 5500) return 15.9;
      if (distM <= 12500) return 15.4;
      if (distM <= 25000) return 14.9;
      return 14.3;
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));
      prevTs = now;

      const r = replayRef.current;
      const map = mapRef.current;
      const curAnalysis = analysisRef.current;
      const segs = curAnalysis.segments;
      const highlights = replayHighlightsRef.current;

      if (!r.active || !map || segs.length < 4) return;

      const maxIdx = segs.length - 1;
      let activeHl: ReplayHighlight | null =
        r.activeHighlightIdx >= 0 ? highlights[r.activeHighlightIdx] ?? null : null;
      let hlProgress = 0;
      let trackAdvanced = false;

      if (!r.paused) {
        if (activeHl) {
          r.pauseElapsedMs += dt * 1000;
          hlProgress = Math.min(1, r.pauseElapsedMs / activeHl.pauseMs);
          if (r.pauseElapsedMs >= activeHl.pauseMs) {
            const finishedId = activeHl.id;
            r.activeHighlightIdx = -1;
            r.pauseElapsedMs = 0;
            activeHl = null;
            hlProgress = 0;
            if (finishedId === "finish") {
              stopReplay(false);
              // Automatically unroll into a 1:1 ribbon with spaced POI markers for ~4s, then roll back up
              if (basemapRef.current !== "schematic" && mapRef.current) {
                const segCount = analysisRef.current.segments.length;
                const priority = ["peak-effort", "fastest", "peak-hr", "highest-elevation", "turnaround"];
                const candidates = replayHighlightsRef.current
                  .filter((h) => h.id !== "start" && h.id !== "finish")
                  .sort((a, b) => {
                    const pa = priority.indexOf(a.id);
                    const pb = priority.indexOf(b.id);
                    return (pa === -1 ? 99 : pa) - (pb === -1 ? 99 : pb);
                  });
                const minEdgeGap = Math.max(3, Math.floor(segCount * 0.08));
                const minPoiGap = Math.max(4, Math.floor(segCount * 0.16));
                const selected: ReplayHighlight[] = [];
                for (const h of candidates) {
                  if (selected.length >= 4) break;
                  if (h.idx < minEdgeGap || h.idx > segCount - 1 - minEdgeGap) continue;
                  if (selected.some((s) => Math.abs(s.idx - h.idx) < minPoiGap)) continue;
                  selected.push(h);
                }
                selected.sort((a, b) => a.idx - b.idx);

                if (showcaseRef.current) {
                  cancelAnimationFrame(showcaseRef.current.rafId);
                  window.clearTimeout(showcaseRef.current.timeoutId);
                  showcaseRef.current = null;
                }

                const startTs = performance.now();
                const holdMs = 4000;
                const totalMs = 1100 + holdMs;

                const tickShowcase = () => {
                  const sc = showcaseRef.current;
                  if (!sc || !mapRef.current) return;
                  drawProjectedOverlay(mapRef.current);
                  if (performance.now() - sc.startTs < sc.totalMs + 250) {
                    sc.rafId = requestAnimationFrame(tickShowcase);
                  }
                };

                const timeoutId = window.setTimeout(() => {
                  if (showcaseRef.current) {
                    cancelAnimationFrame(showcaseRef.current.rafId);
                    showcaseRef.current = null;
                  }
                  setUnrollLanes(false);
                }, totalMs);

                showcaseRef.current = {
                  startTs,
                  holdMs,
                  totalMs,
                  pois: selected,
                  rafId: requestAnimationFrame(tickShowcase),
                  timeoutId,
                };

                setColorMode("effort");
                setShowWindFlow(false);
                setUnrollLanes(true);
              }
              return;
            }
            // Return smoothly to Effort base layer after showcasing a stat highlight
            if (colorModeRef.current !== "effort") {
              setColorMode("effort");
            }
            setShowWindFlow(false);
          }
        } else {
          const prevIdx = r.progressIdx;
          const speedIdxPerSec = maxIdx / TRAVEL_DURATION_SEC;
          const nextIdx = Math.min(maxIdx, prevIdx + speedIdxPerSec * dt);

          // Check if crossing a key moment highlight
          let hitHlIdx = -1;
          for (let h = 0; h < highlights.length; h++) {
            const hl = highlights[h];
            if (r.triggeredIds.has(hl.id)) continue;
            if (hl.idx >= prevIdx && hl.idx <= nextIdx) {
              hitHlIdx = h;
              break;
            }
          }

          if (hitHlIdx !== -1) {
            const hl = highlights[hitHlIdx];
            r.progressIdx = hl.idx;
            r.triggeredIds.add(hl.id);
            r.activeHighlightIdx = hitHlIdx;
            r.pauseElapsedMs = 0;
            r.orbitStartBearing = r.camBearing;
            activeHl = hl;
            hlProgress = 0;
            trackAdvanced = true;

            if (colorModeRef.current !== hl.layer) {
              setColorMode(hl.layer);
            }
            setShowWindFlow(hl.layer === "wind");

            if (hl.id === "finish") {
              const curSegs = analysisRef.current.segments;
              const isMtn =
                !analysisRef.current.isTrack &&
                !analysisRef.current.isUnrolled &&
                hasSignificantElevation(curSegs);
              if (isMtn) {
                fitMountainFinishView(1450);
              } else {
                fitFullRoute3D(1100);
              }
            }
          } else {
            r.progressIdx = nextIdx;
            trackAdvanced = nextIdx !== prevIdx;
          }
        }
      } else if (activeHl) {
        hlProgress = Math.min(1, r.pauseElapsedMs / activeHl.pauseMs);
      }

      // Lay down 3D ribbon geometry progressively behind the runner (~28fps throttle for buttery WebGL)
      if (trackAdvanced && (now - r.lastGeoPushTs >= 34 || activeHl !== null)) {
        r.lastGeoPushTs = now;
        pushSegmentsToSources(map);
      }

      // Auto-release free-look back to smooth side-profile follow after user has been idle
      if (r.userFreeLook && !r.userInteracting && now >= r.userFreeLookUntilMs) {
        r.userFreeLook = false;
        const c = map.getCenter();
        r.camLon = c.lng;
        r.camLat = c.lat;
        r.camBearing = map.getBearing();
      }

      // Side-profile 3D tracking camera: yields cleanly when user drags/zooms without pausing playback
      const cameraFree = r.userFreeLook || r.userInteracting;
      if (!r.paused && !cameraFree && (!activeHl || activeHl.id !== "finish") && !reducedMotion) {
        const i0 = Math.floor(r.progressIdx);
        const i1 = Math.min(maxIdx, i0 + 1);
        const frac = r.progressIdx - i0;
        const runnerLon = lerp(segs[i0].visLon, segs[i1].visLon, frac);
        const runnerLat = lerp(segs[i0].visLat, segs[i1].visLat, frac);
        const cosLat = Math.max(0.2, Math.cos((runnerLat * Math.PI) / 180));

        // Heading behind vs ahead to measure upcoming curvature
        const backLo = Math.max(0, i0 - 5);
        const aheadHi = Math.min(maxIdx, i0 + 8);
        const dxBack = (segs[i0].visLon - segs[backLo].visLon) * cosLat;
        const dyBack = segs[i0].visLat - segs[backLo].visLat;
        const dxAhead = (segs[aheadHi].visLon - segs[i0].visLon) * cosLat;
        const dyAhead = segs[aheadHi].visLat - segs[i0].visLat;
        const magB = Math.hypot(dxBack, dyBack);
        const magA = Math.hypot(dxAhead, dyAhead);
        let turnFactor = 0; // 0 = straight, 1 = sharp bend
        if (magB > 1e-6 && magA > 1e-6) {
          const dot = (dxBack * dxAhead + dyBack * dyAhead) / (magB * magA);
          turnFactor = Math.max(0, Math.min(1, (1 - dot) * 0.85));
        }

        // Three-quarter side profile (~68 deg off travel heading) showcases the full vertical column height
        const SIDE_OFFSET_DEG = 68;
        const headingDeg =
          magA > 1e-6
            ? ((Math.atan2(dxAhead, dyAhead) * 180) / Math.PI + 360) % 360
            : (r.camBearing - SIDE_OFFSET_DEG + 360) % 360;
        const sideBearing = (headingDeg + SIDE_OFFSET_DEG) % 360;

        // Keep target tightly anchored near the runner so the tall column frames the center
        const leadIdx = Math.min(maxIdx, i0 + (activeHl ? 0 : 2));
        const targetLon = activeHl ? runnerLon : lerp(runnerLon, segs[leadIdx].visLon, 0.25);
        const targetLat = activeHl ? runnerLat : lerp(runnerLat, segs[leadIdx].visLat, 0.25);

        const overlapW =
          splitLanesRef.current && curAnalysis.hasOverlap
            ? segs[i0].overlapWeight ?? 0
            : 0;
        const baseZoom = computeBaseChaseZoom(curAnalysis.totalDistM) + r.userZoomOffset;
        const targetZoom = activeHl
          ? Math.max(11.5, Math.min(17.5, baseZoom + 0.45 - overlapW * 0.1))
          : Math.max(11.5, Math.min(17.5, baseZoom - turnFactor * 0.35));
        const targetPitch = activeHl
          ? lerp(64, 60, overlapW)
          : lerp(65, 60, overlapW) - turnFactor * 2.5;

        // Gentle parallax sweep around the side angle while paused at a key moment POI
        const rawDesiredBearing =
          activeHl && activeHl.id !== "start"
            ? r.orbitStartBearing + Math.sin(hlProgress * Math.PI) * 16
            : sideBearing;

        // On mountain routes with 3D DEM terrain, raycast the terrain between the camera and
        // runner so ridges never block visibility during playback; smoothly pick the open valley
        // side and raise the camera pitch if steep canyon walls surround the runner.
        const isMountainActive =
          !curAnalysis.isTrack &&
          !curAnalysis.isUnrolled &&
          hasSignificantElevation(segs);
        let desiredBearing = rawDesiredBearing;
        let finalTargetPitch = targetPitch;
        let finalTargetZoom = targetZoom;
        if (isMountainActive) {
          const solved = chooseClearMountainCamera(
            map,
            runnerLon,
            runnerLat,
            lerp(segs[i0].ele, segs[i1].ele, frac),
            rawDesiredBearing,
            r.camInitialized ? r.camBearing : rawDesiredBearing,
            targetZoom,
            targetPitch
          );
          desiredBearing = solved.bearing;
          finalTargetPitch = solved.pitch;
          finalTargetZoom = Math.max(11.2, Math.min(17.5, targetZoom + solved.zoomAdjust));
        }

        if (!r.camInitialized) {
          r.camLon = targetLon;
          r.camLat = targetLat;
          r.camBearing = desiredBearing;
          r.camInitialized = true;
          r.isProgrammaticMove = true;
          try {
            map.easeTo({
              center: [targetLon, targetLat],
              zoom: finalTargetZoom,
              pitch: finalTargetPitch,
              bearing: desiredBearing,
              duration: 680,
            });
          } finally {
            r.isProgrammaticMove = false;
          }
        } else if (activeHl?.id === "start" && r.pauseElapsedMs < 680) {
          // Allow initial easeTo to settle cleanly
        } else {
          const posAlpha = 1 - Math.exp(-dt * (activeHl ? 3.8 : 4.6));
          const rotAlpha = 1 - Math.exp(-dt * (activeHl ? 2.6 : 1.15));
          r.camLon = lerp(r.camLon, targetLon, posAlpha);
          r.camLat = lerp(r.camLat, targetLat, posAlpha);
          r.camBearing = lerpAngleDeg(r.camBearing, desiredBearing, rotAlpha);
          const preserveActiveZoom = now < r.userZoomingUntilMs;
          r.isProgrammaticMove = true;
          try {
            map.jumpTo({
              center: [r.camLon, r.camLat],
              zoom: preserveActiveZoom
                ? map.getZoom()
                : lerp(map.getZoom(), finalTargetZoom, 1 - Math.exp(-dt * 2.1)),
              pitch: lerp(map.getPitch(), finalTargetPitch, 1 - Math.exp(-dt * 2.1)),
              bearing: r.camBearing,
            });
          } finally {
            r.isProgrammaticMove = false;
          }
        }
      }

      drawProjectedOverlay(map);

      if (now - lastEmitTs >= 45 || activeHl !== null) {
        lastEmitTs = now;
        setReplayState({
          active: true,
          paused: r.paused,
          freeLook: r.userFreeLook,
          progressIdx: r.progressIdx,
          highlight: activeHl,
          highlightProgress: hlProgress,
        });
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [replayState.active, basemap, fitFullRoute3D, fitMountainFinishView, chooseClearMountainCamera, stopReplay]);

  const handleRecenterReplay = () => {
    const r = replayRef.current;
    if (!r.active) return;
    r.userFreeLook = false;
    r.userInteracting = false;
    r.userFreeLookUntilMs = 0;
    r.userZoomOffset = 0;
    r.userZoomingUntilMs = 0;
    const map = mapRef.current;
    if (map) {
      const c = map.getCenter();
      r.camLon = c.lng;
      r.camLat = c.lat;
      r.camBearing = map.getBearing();
    }
    setReplayState((prev) => ({ ...prev, freeLook: false }));
  };

  const handleToggleReplayPause = () => {
    const r = replayRef.current;
    if (!r.active) return;
    r.paused = !r.paused;
    if (!r.paused && mapRef.current) {
      // Seed camera cleanly from wherever the user left it so resume never snaps
      const c = mapRef.current.getCenter();
      r.camLon = c.lng;
      r.camLat = c.lat;
      r.camBearing = mapRef.current.getBearing();
      r.userFreeLook = false;
      r.userInteracting = false;
    }
    setReplayState((prev) => ({ ...prev, paused: r.paused, freeLook: r.userFreeLook }));
  };

  const handleSkipHighlight = () => {
    const r = replayRef.current;
    if (!r.active || r.activeHighlightIdx < 0) return;
    const hl = replayHighlightsRef.current[r.activeHighlightIdx];
    r.activeHighlightIdx = -1;
    r.pauseElapsedMs = 0;
    if (hl?.id === "finish") {
      stopReplay(true);
      return;
    }
    // Always return to Effort base layer when skipping a highlight
    if (colorModeRef.current !== "effort") {
      setColorMode("effort");
    }
    setShowWindFlow(false);
    setReplayState((prev) => ({ ...prev, highlight: null, highlightProgress: 0 }));
  };

  const handleScrubReplay = (frac: number) => {
    const maxIdx = Math.max(1, analysisRef.current.segments.length - 1);
    const clamped = Math.max(0, Math.min(1, frac));
    const r = replayRef.current;
    r.progressIdx = clamped * maxIdx;
    r.activeHighlightIdx = -1;
    r.pauseElapsedMs = 0;
    r.triggeredIds.clear();
    for (const hl of replayHighlightsRef.current) {
      if (hl.idx < r.progressIdx) r.triggeredIds.add(hl.id);
    }
    r.camInitialized = false;
    if (colorModeRef.current !== "effort") {
      setColorMode("effort");
    }
    setShowWindFlow(false);
    if (mapRef.current) {
      pushSegmentsToSources(mapRef.current);
      drawProjectedOverlay(mapRef.current);
    }
    setReplayState((prev) => ({
      ...prev,
      progressIdx: r.progressIdx,
      highlight: null,
      highlightProgress: 0,
    }));
  };

  // Draw 2D Grid schematic canvas (re-renders smoothly on hover too)
  useEffect(() => {
    const segs = analysis.segments;
    if (segs.length < 2 || basemap !== "schematic" || !schematicCanvasRef.current) return;

    const canvas = schematicCanvasRef.current;
    const rect = canvas.parentElement?.getBoundingClientRect();
    if (!rect) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr;
    canvas.height = rect.height * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);

    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (let x = 0; x < rect.width; x += 32) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, rect.height);
      ctx.stroke();
    }
    for (let y = 0; y < rect.height; y += 32) {
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(rect.width, y);
      ctx.stroke();
    }

    const lats = segs.map((s) => s.visLat);
    const lons = segs.map((s) => s.visLon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);

    const midLatRad = ((minLat + maxLat) * 0.5 * Math.PI) / 180;
    const cosLat = Math.max(0.2, Math.cos(midLatRad));
    const pad = 60;
    const w = Math.max(10, rect.width - pad * 2);
    const h = Math.max(10, rect.height - pad * 2);
    const spanX = Math.max((maxLon - minLon) * cosLat, 1e-6);
    const spanY = Math.max(maxLat - minLat, 1e-6);
    const scale = Math.min(w / spanX, h / spanY);
    const offsetX = pad + (w - spanX * scale) * 0.5;
    const offsetY = pad + (h - spanY * scale) * 0.5;

    const project2D = (lon: number, lat: number) => ({
      x: offsetX + (lon - minLon) * cosLat * scale,
      y: offsetY + (maxLat - lat) * scale,
    });

    if (splitLanes && analysis.hasOverlap) {
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const p = project2D(segs[i].lon, segs[i].lat);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.stroke();
      ctx.restore();
    }

    ctx.lineCap = "round";
    for (let i = 0; i < segs.length - 1; i++) {
      const a = segs[i];
      const b = segs[i + 1];
      const p1 = project2D(a.visLon, a.visLat);
      const p2 = project2D(b.visLon, b.visLat);
      ctx.strokeStyle = segmentColorHex(a, colorMode, mapMetrics, i);
      ctx.lineWidth = splitLanes && analysis.hasOverlap ? 5.5 : 7;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    drawRouteHighlightPulse(ctx, project2D, analysis, transitionPulseRef.current);
    drawRouteAnnotations(ctx, rect.width, rect.height, project2D, analysis, hoveredSeg?.seg ?? null, true);
  }, [analysis, basemap, colorMode, splitLanes, hoveredSeg, mapMetrics]);

  // Trigger map overlay repaint when hover changes in MapLibre mode
  useEffect(() => {
    if (basemap !== "schematic" && mapRef.current) {
      drawProjectedOverlay(mapRef.current);
    }
  }, [hoveredSeg, basemap]);

  // Continuous directional wind streamline + route pulse animation across MapLibre & 2D Grid
  useEffect(() => {
    const canvas = windCanvasRef.current;
    if (!canvas) return;

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    if (!showWindFlow || reducedMotion) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    interface WindStreak {
      x: number;
      y: number;
      age: number;
      maxAge: number;
      speedMul: number;
      lengthMul: number;
      showTip: boolean;
    }

    const PARTICLE_COUNT = 84;
    let particles: WindStreak[] = [];
    let lastW = 0;
    let lastH = 0;

    const spawnParticle = (w: number, h: number, randomAge: boolean): WindStreak => {
      const maxAge = 1.6 + Math.random() * 1.8;
      return {
        x: Math.random() * (w + 80) - 40,
        y: Math.random() * (h + 80) - 40,
        age: randomAge ? Math.random() * maxAge : 0,
        maxAge,
        speedMul: 0.78 + Math.random() * 0.48,
        lengthMul: 0.75 + Math.random() * 0.65,
        showTip: Math.random() < 0.24,
      };
    };

    let rafId = 0;
    let prevTs = performance.now();
    let curFromDeg = windMetaRef.current.fromDeg;
    let curSpeedMs = windMetaRef.current.speedMs;

    const frame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));
      prevTs = now;

      const rect = canvas.parentElement?.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.height > 0) {
        const dpr = window.devicePixelRatio || 1;
        const targetW = Math.round(rect.width * dpr);
        const targetH = Math.round(rect.height * dpr);
        if (canvas.width !== targetW || canvas.height !== targetH) {
          canvas.width = targetW;
          canvas.height = targetH;
        }

        if (particles.length === 0 || Math.abs(lastW - rect.width) > 40 || Math.abs(lastH - rect.height) > 40) {
          lastW = rect.width;
          lastH = rect.height;
          particles = Array.from({ length: PARTICLE_COUNT }, () =>
            spawnParticle(rect.width, rect.height, true)
          );
        }

        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, rect.width, rect.height);

          // Dynamically track the hovered segment or active 3D replay segment's wind vector
          // so shifting wind direction during a long run rotates streamlines in real time.
          let targetFromDeg = windMetaRef.current.fromDeg;
          let targetSpeedMs = windMetaRef.current.speedMs;
          const hovered = hoveredSegRef.current;
          if (hovered) {
            targetFromDeg = hovered.wind_from_deg;
            targetSpeedMs = hovered.wind_10m_ms;
          } else if (replayRef.current.active) {
            const segs = analysisRef.current.segments;
            if (segs.length > 0) {
              const rIdx = Math.max(0, Math.min(segs.length - 1, Math.round(replayRef.current.progressIdx)));
              targetFromDeg = segs[rIdx].wind_from_deg;
              targetSpeedMs = segs[rIdx].wind_10m_ms;
            }
          }
          const smoothK = Math.min(1, dt * 6.5);
          curFromDeg = (curFromDeg + shortestAngleDiffDeg(curFromDeg, targetFromDeg) * smoothK + 360) % 360;
          curSpeedMs = lerp(curSpeedMs, targetSpeedMs, smoothK);

          const fromDeg = curFromDeg;
          const speedMs = curSpeedMs;
          const towardRad = (((fromDeg + 180) % 360) * Math.PI) / 180;
          let ux = Math.sin(towardRad);
          let uy = -Math.cos(towardRad);

          const map = mapRef.current;
          if (basemapRef.current !== "schematic" && map) {
            try {
              const c = map.getCenter();
              const cosLat = Math.max(0.2, Math.cos((c.lat * Math.PI) / 180));
              const dM = 450;
              const dLat = (Math.cos(towardRad) * dM) / 111320;
              const dLon = (Math.sin(towardRad) * dM) / (111320 * cosLat);
              const p0 = map.project(c);
              const p1 = map.project([c.lng + dLon, c.lat + dLat]);
              const dx = p1.x - p0.x;
              const dy = p1.y - p0.y;
              const mag = Math.hypot(dx, dy);
              if (mag > 0.5) {
                ux = dx / mag;
                uy = dy / mag;
              }
            } catch {
              // Fallback to unrotated screen wind vector
            }
          }

          const basePxPerSec = 44 + Math.min(11, Math.max(0.5, speedMs)) * 13.5;
          const baseLen = (18 + Math.min(10, speedMs) * 3.0);
          const isLightMap = false;

          ctx.lineCap = "round";
          ctx.lineJoin = "round";

          for (let i = 0; i < particles.length; i++) {
            const p = particles[i];
            p.age += dt;
            if (p.age >= p.maxAge || p.x < -70 || p.x > rect.width + 70 || p.y < -70 || p.y > rect.height + 70) {
              particles[i] = spawnParticle(rect.width, rect.height, false);
              continue;
            }

            const step = basePxPerSec * p.speedMul * dt;
            p.x += ux * step;
            p.y += uy * step;

            const lifeFrac = p.age / p.maxAge;
            const envelope = Math.sin(lifeFrac * Math.PI);
            const alpha = (isLightMap ? 0.52 : 0.44) * envelope;
            if (alpha <= 0.02) continue;

            const len = baseLen * p.lengthMul;
            const tailX = p.x - ux * len;
            const tailY = p.y - uy * len;

            const grad = ctx.createLinearGradient(tailX, tailY, p.x, p.y);
            if (isLightMap) {
              grad.addColorStop(0, "rgba(2, 132, 199, 0)");
              grad.addColorStop(0.65, `rgba(2, 132, 199, ${(alpha * 0.65).toFixed(3)})`);
              grad.addColorStop(1, `rgba(14, 116, 144, ${alpha.toFixed(3)})`);
            } else {
              grad.addColorStop(0, "rgba(56, 189, 248, 0)");
              grad.addColorStop(0.6, `rgba(56, 189, 248, ${(alpha * 0.65).toFixed(3)})`);
              grad.addColorStop(1, `rgba(224, 242, 254, ${alpha.toFixed(3)})`);
            }

            ctx.strokeStyle = grad;
            ctx.lineWidth = p.showTip ? 1.85 : 1.35;
            ctx.beginPath();
            ctx.moveTo(tailX, tailY);
            ctx.lineTo(p.x, p.y);
            ctx.stroke();

            if (p.showTip) {
              const ang = Math.atan2(uy, ux);
              const headSize = 4.2;
              ctx.fillStyle = isLightMap
                ? `rgba(14, 116, 144, ${(alpha * 1.15).toFixed(3)})`
                : `rgba(224, 242, 254, ${(alpha * 1.15).toFixed(3)})`;
              ctx.beginPath();
              ctx.moveTo(p.x + ux * 2, p.y + uy * 2);
              ctx.lineTo(
                p.x - Math.cos(ang - 0.52) * headSize,
                p.y - Math.sin(ang - 0.52) * headSize
              );
              ctx.lineTo(
                p.x - Math.cos(ang + 0.52) * headSize,
                p.y - Math.sin(ang + 0.52) * headSize
              );
              ctx.closePath();
              ctx.fill();
            }
          }

          // Animated route progression pulse (hidden during guided 3D Run Replay)
          const segs = analysisRef.current.segments;
          if (!replayRef.current.active && segs.length >= 2) {
            let projectPt: ((lon: number, lat: number) => { x: number; y: number }) | null = null;
            if (basemapRef.current !== "schematic" && map) {
              projectPt = (lon, lat) => map.project([lon, lat]);
            } else if (basemapRef.current === "schematic") {
              const lats = segs.map((s) => s.visLat);
              const lons = segs.map((s) => s.visLon);
              const minLat = Math.min(...lats);
              const maxLat = Math.max(...lats);
              const minLon = Math.min(...lons);
              const maxLon = Math.max(...lons);
              const midLatRad = ((minLat + maxLat) * 0.5 * Math.PI) / 180;
              const cosLat = Math.max(0.2, Math.cos(midLatRad));
              const pad = 60;
              const w = Math.max(10, rect.width - pad * 2);
              const h = Math.max(10, rect.height - pad * 2);
              const spanX = Math.max((maxLon - minLon) * cosLat, 1e-6);
              const spanY = Math.max(maxLat - minLat, 1e-6);
              const scale = Math.min(w / spanX, h / spanY);
              const offsetX = pad + (w - spanX * scale) * 0.5;
              const offsetY = pad + (h - spanY * scale) * 0.5;
              projectPt = (lon, lat) => ({
                x: offsetX + (lon - minLon) * cosLat * scale,
                y: offsetY + (maxLat - lat) * scale,
              });
            }

            if (projectPt) {
              const tRoute = ((now / 6000) % 1) * (segs.length - 1);
              const idx0 = Math.floor(tRoute);
              const idx1 = Math.min(segs.length - 1, idx0 + 1);
              const frac = tRoute - idx0;
              const lon = segs[idx0].visLon + (segs[idx1].visLon - segs[idx0].visLon) * frac;
              const lat = segs[idx0].visLat + (segs[idx1].visLat - segs[idx0].visLat) * frac;
              const p = projectPt(lon, lat);

              const ringR = 5 + Math.sin(now * 0.008) * 2;
              ctx.beginPath();
              ctx.arc(p.x, p.y, ringR + 3, 0, Math.PI * 2);
              ctx.fillStyle = "rgba(248, 82, 30, 0.22)";
              ctx.fill();

              ctx.beginPath();
              ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
              ctx.fillStyle = "#ffffff";
              ctx.fill();
              ctx.lineWidth = 1.8;
              ctx.strokeStyle = "#f8521e";
              ctx.stroke();
            }
          }
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [showWindFlow, basemap]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const segs = analysis.segments;
    if (!schematicCanvasRef.current || segs.length < 2) return;
    const rect = schematicCanvasRef.current.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    const lats = segs.map((s) => s.visLat);
    const lons = segs.map((s) => s.visLon);
    const minLat = Math.min(...lats);
    const maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const maxLon = Math.max(...lons);
    const midLatRad = ((minLat + maxLat) * 0.5 * Math.PI) / 180;
    const cosLat = Math.max(0.2, Math.cos(midLatRad));
    const pad = 60;
    const w = Math.max(10, rect.width - pad * 2);
    const h = Math.max(10, rect.height - pad * 2);
    const spanX = Math.max((maxLon - minLon) * cosLat, 1e-6);
    const spanY = Math.max(maxLat - minLat, 1e-6);
    const scale = Math.min(w / spanX, h / spanY);
    const offsetX = pad + (w - spanX * scale) * 0.5;
    const offsetY = pad + (h - spanY * scale) * 0.5;

    let bestSeg: DisplaySegment | null = null;
    let bestD2 = 400;
    for (const s of segs) {
      const sx = offsetX + (s.visLon - minLon) * cosLat * scale;
      const sy = offsetY + (maxLat - s.visLat) * scale;
      const d2 = (sx - mx) ** 2 + (sy - my) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestSeg = s;
      }
    }
    if (bestSeg) {
      setHoveredSeg({ seg: bestSeg, x: mx, y: my });
    } else {
      setHoveredSeg(null);
    }
  };

  const summary = effectiveSimData?.summary;

  return (
    <section
      id="sec-viewport"
      className="col-span-12 relative z-[1] -my-[1px] bg-[var(--grey-paper)] flex justify-center md:scroll-mt-14"
      aria-label="3D Thermal Ribbon Visualization"
    >
      <div className="w-full max-w-[1080px] bg-[var(--black-carbon)] text-[var(--fixed-paper)] flex flex-col min-h-0 sm:min-h-[540px]">
      {/* Top bar: Route Map on left, subtle Dark/Satellite and single flat 3D RUN CTA on right */}
      <div className="px-4 py-3 sm:px-5 sm:py-3.5 border-b border-[#333438] flex flex-wrap items-center justify-between gap-3 font-mono-tech">
        <span className="font-display text-base sm:text-lg font-extrabold tracking-tight text-[var(--fixed-white)] whitespace-nowrap shrink-0">
          Route Map
        </span>

        <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
          <div
            role="group"
            aria-label="Map background style"
            className="inline-flex border border-white/18 bg-[#141414] shrink-0"
          >
            {(
              [
                ["esri-dark", "Dark"],
                ["esri-satellite", "Satellite"],
              ] as Array<[BasemapChoice, string]>
            ).map(([id, label], idx) => (
              <button
                key={id}
                type="button"
                aria-pressed={basemap === id}
                onClick={() => setBasemap(id)}
                className={`min-h-[38px] px-3 sm:px-3.5 py-1.5 text-xs sm:text-[13px] cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)] ${
                  idx > 0 ? "border-l border-white/15" : ""
                } ${
                  basemap === id
                    ? "bg-[#2a2a2a] text-[var(--fixed-white)] font-semibold"
                    : "text-[#9ea2a8] font-medium hover:bg-white/[0.06] hover:text-[var(--fixed-white)]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => (replayState.active ? stopReplay(true) : startReplay())}
            disabled={analysis.segments.length < 4}
            className="inline-flex items-center justify-center gap-2 min-h-[38px] px-4 sm:px-5 py-2 border border-[var(--orange-vivid)] bg-[var(--orange-vivid)] text-[var(--fixed-black)] text-xs sm:text-[13px] font-black uppercase tracking-[0.05em] cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 hover:bg-[#ff6a38] hover:border-[#ff6a38] transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)]"
          >
            {replayState.active ? (
              <X className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" strokeWidth={3} />
            ) : (
              <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0 fill-current" />
            )}
            <span>{replayState.active ? "Stop Run" : "3D Run"}</span>
          </button>
        </div>
      </div>

      {/* Bottom bar: Layer radio group (white active) on left, quiet dot-indicator toggles on right */}
      <div className="px-4 py-2.5 sm:px-5 border-b border-[#333438] bg-[#141414] flex flex-wrap items-center justify-between gap-2.5 sm:gap-3 font-mono-tech text-xs">
        <div
          role="radiogroup"
          aria-label="Map layer"
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              ["effort", "Effort", "Effort"],
              ["pace", mode === "cycling" ? "Speed" : "Pace", mode === "cycling" ? "Speed (km/h)" : "Pace (/km)"],
              ...(mapMetrics.hasHr ? ([["hr", "Heart Rate", "Heart Rate (bpm)"]] as Array<[MapColorMode, string, string]>) : []),
              ["wind", "Wind", "Wind Relief (m/s)"],
            ] as Array<[MapColorMode, string, string]>
          ).map(([modeId, label, tooltip]) => (
            <button
              key={modeId}
              type="button"
              role="radio"
              aria-checked={colorMode === modeId}
              title={tooltip}
              onClick={() => {
                setColorMode(modeId);
                if (modeId === "wind") {
                  if (!showWindFlow) {
                    windFlowAutoEnabledRef.current = true;
                    setShowWindFlow(true);
                  }
                } else if (windFlowAutoEnabledRef.current || colorMode === "wind") {
                  windFlowAutoEnabledRef.current = false;
                  setShowWindFlow(false);
                }
              }}
              className={`min-h-[34px] border px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)] ${
                colorMode === modeId
                  ? "border-[var(--fixed-white)] bg-[var(--fixed-white)] text-[var(--fixed-black)] font-bold"
                  : "border-[#3a3b40] bg-transparent text-[#c5c7ca] font-medium hover:border-[var(--grey-mid)] hover:text-[var(--fixed-white)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 sm:ml-auto sm:pl-3 sm:border-l sm:border-white/12">
          <button
            type="button"
            aria-pressed={showWindFlow}
            onClick={() => {
              windFlowAutoEnabledRef.current = false;
              setShowWindFlow((v) => !v);
            }}
            title="Toggle live directional wind streamlines on the map"
            className={`min-h-[34px] inline-flex items-center gap-2 border px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)] ${
              showWindFlow
                ? "border-white/35 bg-white/[0.08] text-[var(--fixed-white)] font-semibold"
                : "border-white/15 bg-transparent text-[#aeb2b8] font-medium hover:border-white/30 hover:text-[var(--fixed-white)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                showWindFlow ? "bg-[#06b6d4]" : "bg-white/25"
              }`}
            />
            <span>Wind Flow</span>
          </button>

          <button
            type="button"
            aria-pressed={!unrollLanes && splitLanes}
            onClick={() => {
              if (showcaseRef.current) {
                cancelAnimationFrame(showcaseRef.current.rafId);
                window.clearTimeout(showcaseRef.current.timeoutId);
                showcaseRef.current = null;
              }
              setUnrollLanes(false);
              setSplitLanes((v) => !v);
            }}
            title="Offset overlapping going and coming-back tracks into parallel lanes"
            className={`min-h-[34px] inline-flex items-center gap-2 border px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)] ${
              !unrollLanes && splitLanes
                ? "border-white/35 bg-white/[0.08] text-[var(--fixed-white)] font-semibold"
                : "border-white/15 bg-transparent text-[#aeb2b8] font-medium hover:border-white/30 hover:text-[var(--fixed-white)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                !unrollLanes && splitLanes ? "bg-[var(--orange-vivid)]" : "bg-white/25"
              }`}
            />
            <span>Split Lanes</span>
          </button>

          <button
            type="button"
            aria-pressed={unrollLanes}
            onClick={() => {
              if (showcaseRef.current) {
                cancelAnimationFrame(showcaseRef.current.rafId);
                window.clearTimeout(showcaseRef.current.timeoutId);
                showcaseRef.current = null;
              }
              setHoveredSeg(null);
              setUnrollLanes((v) => !v);
            }}
            title="Stretch overlapping loops into one continuous non-overlapping 3D line on the map"
            className={`min-h-[34px] inline-flex items-center gap-2 border px-3 py-1.5 text-xs cursor-pointer whitespace-nowrap shrink-0 transition-colors focus-visible:outline-2 focus-visible:outline-[var(--fixed-white)] ${
              unrollLanes
                ? "border-white/35 bg-white/[0.08] text-[var(--fixed-white)] font-semibold"
                : "border-white/15 bg-transparent text-[#aeb2b8] font-medium hover:border-white/30 hover:text-[var(--fixed-white)]"
            }`}
          >
            <span
              aria-hidden="true"
              className={`w-1.5 h-1.5 rounded-full shrink-0 transition-colors ${
                unrollLanes ? "bg-[#e4daad]" : "bg-white/25"
              }`}
            />
            <span>Unroll</span>
          </button>
        </div>
      </div>

      <div className="relative flex-1 h-[320px] min-h-[320px] sm:h-[440px] sm:min-h-[440px] bg-[#181b20] overflow-hidden cursor-crosshair">
        {basemap !== "schematic" && (
          <>
            <div ref={mapContainerRef} className="absolute inset-0 w-full h-full" />
            <canvas
              ref={overlayCanvasRef}
              className="absolute inset-0 w-full h-full pointer-events-none z-[5]"
            />
          </>
        )}
        {basemap === "schematic" && (
          <canvas
            ref={schematicCanvasRef}
            onMouseMove={handleCanvasMouseMove}
            onMouseLeave={() => setHoveredSeg(null)}
            className="absolute inset-0 w-full h-full block"
          />
        )}
        <canvas
          ref={windCanvasRef}
          className="absolute inset-0 w-full h-full pointer-events-none z-[4]"
          aria-hidden="true"
        />

        <div className="absolute top-2.5 left-2.5 right-2.5 sm:top-3 sm:left-3.5 sm:right-3.5 flex flex-wrap justify-between gap-1.5 sm:gap-2 pointer-events-none z-10 font-mono-tech text-[10px] sm:text-[11px]">
          <div className="bg-[#0f0f0f]/90 border border-[var(--grey-mid)] px-2 py-1 sm:px-2.5 tabular-nums">
            Air <strong className="text-[var(--orange-safety)]">{summary ? `${summary.ta_mean_c}°C` : "--"}</strong>
            {" · "}
            Humidity <strong className="text-[var(--orange-safety)]">{summary ? `${summary.rh_mean_pct}%` : "--"}</strong>
            <span className="hidden sm:inline">
              {" · "}
              Dew <strong className="text-[var(--orange-safety)]">{summary ? `${summary.td_mean_c}°C` : "--"}</strong>
            </span>
            {analysis.isTrack && (
              <>
                {" · "}
                <strong className="text-[var(--cream-tab)]">Track · Flat</strong>
              </>
            )}
          </div>
        </div>

        {hoveredSeg && (() => {
          const seg = hoveredSeg.seg;
          const containerW =
            mapContainerRef.current?.clientWidth ??
            schematicCanvasRef.current?.clientWidth ??
            700;
          const containerH =
            mapContainerRef.current?.clientHeight ??
            schematicCanvasRef.current?.clientHeight ??
            360;
          const cardW = containerW < 500 ? 196 : 244;
          const tooltipLeft = Math.max(8, Math.min(hoveredSeg.x + 12, containerW - cardW - 8));
          const tooltipTop = Math.max(44, Math.min(hoveredSeg.y - 44, containerH - 130));
          const windLabel =
            seg.windRelation === "HEADWIND"
              ? "Headwind"
              : seg.windRelation === "TAILWIND"
                ? "Tailwind"
                : "Crosswind";
          const legBase =
            seg.leg === "outbound"
              ? "Going"
              : seg.leg === "return"
                ? "Returning"
                : null;
          const lapText =
            seg.passCount >= 2 ? `Lap ${seg.passIndex + 1}` : null;
          const legLabel =
            legBase && lapText
              ? `${legBase} · ${lapText}`
              : lapText ?? legBase;
          const paceOrSpeedLabel = mode === "cycling" ? "Speed" : "Pace";
          const paceOrSpeedVal =
            mode === "cycling"
              ? `${(seg.v_seg_ms * 3.6).toFixed(1)} km/h`
              : (() => {
                  const spk = Math.round(1000 / Math.max(0.5, seg.v_seg_ms));
                  return `${Math.floor(spk / 60)}:${String(spk % 60).padStart(2, "0")} /km`;
                })();
          const segPos = Math.max(0, Math.min(analysis.segments.length - 1, seg.idx));
          const exactSegColor = segmentColorHex(seg, colorMode, mapMetrics, segPos);
          const effortVal = mapMetrics.effortScore[segPos] ?? 50;
          const gradeVal = mapMetrics.gradePct[segPos] ?? 0;

          return (
            <div
              className="absolute z-20 pointer-events-none bg-[#040301]/95 text-[var(--fixed-white)] border px-3 py-2.5 sm:px-4 sm:py-3 min-w-[184px] sm:min-w-[232px] shadow-[4px_4px_0_rgba(4,3,1,0.7)] tabular-nums"
              style={{
                left: `${tooltipLeft}px`,
                top: `${tooltipTop}px`,
                borderColor: exactSegColor,
              }}
            >
              <div className="flex items-center justify-between gap-4 border-b border-white/15 pb-1.5 mb-2 text-xs font-semibold text-[#c9cac8]">
                <span>{(seg.cumDistM / 1000).toFixed(2)} km</span>
                <span style={{ color: exactSegColor }}>
                  {colorMode === "wind"
                    ? legLabel
                      ? `${legLabel} · ${windLabel}`
                      : windLabel
                    : legLabel
                      ? `${legLabel}${Math.abs(gradeVal) >= 0.5 ? ` · ${gradeVal > 0 ? "+" : ""}${gradeVal.toFixed(1)}%` : ""}`
                      : Math.abs(gradeVal) >= 0.5
                        ? `${gradeVal > 0 ? "+" : ""}${gradeVal.toFixed(1)}% grade`
                        : colorMode === "effort"
                          ? "Effort"
                          : colorMode === "pace"
                            ? paceOrSpeedLabel
                            : "Heart Rate"}
                </span>
              </div>

              <div className="space-y-1.5 text-[13px]">
                {colorMode === "wind" ? (
                  <div className="flex items-baseline justify-between gap-6">
                    <span className="text-[#b4b6b8] font-medium">Wind Speed</span>
                    <strong className="text-[15px] font-bold" style={{ color: exactSegColor }}>
                      {seg.v_app_ms.toFixed(1)} m/s
                    </strong>
                  </div>
                ) : (
                  <div className="flex items-baseline justify-between gap-6">
                    <span className="text-[#b4b6b8] font-medium">Effort</span>
                    <strong
                      className="text-[15px] font-bold"
                      style={{ color: colorMode === "effort" ? exactSegColor : "#f5f5f3" }}
                    >
                      {effortVal} / 100
                    </strong>
                  </div>
                )}

                <div className="flex items-baseline justify-between gap-6">
                  <span className="text-[#b4b6b8] font-medium">{paceOrSpeedLabel}</span>
                  <strong
                    className="text-[15px] font-bold"
                    style={{ color: colorMode === "pace" ? exactSegColor : "#f5f5f3" }}
                  >
                    {paceOrSpeedVal}
                  </strong>
                </div>

                {seg.hr != null && (
                  <div className="flex items-baseline justify-between gap-6">
                    <span className="text-[#b4b6b8] font-medium">Heart Rate</span>
                    <strong
                      className="text-[15px] font-bold"
                      style={{ color: colorMode === "hr" ? exactSegColor : "#f5f5f3" }}
                    >
                      {Math.round(seg.hr)} bpm
                    </strong>
                  </div>
                )}
              </div>
            </div>
          );
        })()}

        {/* Desktop floating preview transition comparison bar */}
        {(previewPending || bannerState) && (
          <div
            className={`hidden sm:block absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 bg-[#040301]/95 border px-4 py-2.5 font-mono-tech text-xs text-[var(--fixed-white)] shadow-[4px_4px_0_rgba(4,3,1,0.75)] tabular-nums max-w-[calc(100%-24px)] ${
              colorMode === "wind" ? "border-[#38bdf8]" : "border-[#e4daad]"
            }`}
          >
            {previewPending ? (
              <div className="flex items-center gap-3 whitespace-nowrap">
                <span className="text-[#c9cac8]">
                  Showing <strong className="text-[var(--fixed-white)]">{formatHourClock(previewPending.fromHour)}</strong>
                  {summary
                    ? colorMode === "wind"
                      ? ` (${summary.v_app_mean_ms.toFixed(1)} m/s · ${summary.mean_wbgt_c.toFixed(1)} °C)`
                      : ` (${summary.mean_wbgt_c.toFixed(1)} °C)`
                    : ""}
                </span>
                <span className={colorMode === "wind" ? "text-[#38bdf8] font-bold" : "text-[var(--orange-vivid)] font-bold"}>
                  →
                </span>
                <span className={colorMode === "wind" ? "text-[#bae6fd] font-bold" : "text-[#e4daad] font-bold"}>
                  Transitioning to {formatHourClock(previewPending.toHour)}...
                </span>
              </div>
            ) : bannerState ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-[#c9cac8]">
                    {formatHourClock(bannerState.fromHour)}{" "}
                    {colorMode === "wind"
                      ? `(${bannerState.fromWindMs.toFixed(1)} m/s · ${bannerState.fromWbgt.toFixed(1)} °C)`
                      : `(${bannerState.fromWbgt.toFixed(1)} °C)`}
                  </span>
                  <span className={colorMode === "wind" ? "text-[#38bdf8] font-bold" : "text-[var(--orange-vivid)] font-bold"}>
                    →
                  </span>
                  <span className={`font-bold ${colorMode === "wind" ? "text-[#bae6fd]" : "text-[#e4daad]"}`}>
                    {formatHourClock(bannerState.toHour)}{" "}
                    {colorMode === "wind"
                      ? `(${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWindMs, bannerState.toWindMs, morphProgress).toFixed(1)
                            : bannerState.toWindMs.toFixed(1)
                        } m/s · ${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWbgt, bannerState.toWbgt, morphProgress).toFixed(1)
                            : bannerState.toWbgt.toFixed(1)
                        } °C)`
                      : `(${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWbgt, bannerState.toWbgt, morphProgress).toFixed(1)
                            : bannerState.toWbgt.toFixed(1)
                        } °C)`}
                  </span>
                  {bannerState.phase === "done" && (
                    <>
                      {colorMode === "wind" ? (
                        <span className="text-[#38bdf8] font-bold">
                          {bannerState.toWindMs - bannerState.fromWindMs >= 0.1
                            ? `+${(bannerState.toWindMs - bannerState.fromWindMs).toFixed(1)} m/s airflow`
                            : bannerState.toWindMs - bannerState.fromWindMs <= -0.1
                              ? `${(bannerState.toWindMs - bannerState.fromWindMs).toFixed(1)} m/s airflow`
                              : "Similar airflow"}
                        </span>
                      ) : (
                        <span className="text-[var(--orange-vivid)] font-bold">
                          {bannerState.toWbgt - bannerState.fromWbgt <= -0.1
                            ? `${Math.abs(bannerState.toWbgt - bannerState.fromWbgt).toFixed(1)} °C cooler`
                            : bannerState.toWbgt - bannerState.fromWbgt >= 0.1
                              ? `+${(bannerState.toWbgt - bannerState.fromWbgt).toFixed(1)} °C warmer`
                              : "Similar temp"}
                        </span>
                      )}
                      {onRevertPreview && (
                        <button
                          type="button"
                          onClick={() => {
                            const revertHr = bannerState.fromHour;
                            setBannerState(null);
                            onRevertPreview(revertHr);
                          }}
                          className="ml-1 border border-[var(--grey-mid)] px-2 py-0.5 text-[11px] text-[var(--fixed-white)] hover:bg-[var(--fixed-white)] hover:text-[var(--fixed-black)] cursor-pointer transition-colors"
                        >
                          Revert
                        </button>
                      )}
                    </>
                  )}
                </div>
                {bannerState.phase === "morphing" && morphProgress !== null && (
                  <div className="w-full h-1 bg-[var(--grey-dark)] overflow-hidden">
                    <div
                      className={colorMode === "wind" ? "h-full bg-[#38bdf8]" : "h-full bg-[var(--orange-vivid)]"}
                      style={{ width: `${Math.round(morphProgress * 100)}%` }}
                    />
                  </div>
                )}
              </div>
            ) : null}
          </div>
        )}

        {isLoading && !previewPending && (
          <div className="absolute inset-0 bg-[#040301]/65 z-20 flex items-center justify-center font-mono-tech text-xs text-[var(--orange-vivid)]">
            Analyzing route...
          </div>
        )}
      </div>

      {/* Mobile docked preview comparison bar (zero map occlusion) */}
      {(previewPending || bannerState) && (
        <div
          className={`sm:hidden border-t bg-[#0a0a0a] px-3 py-2 font-mono-tech text-[11px] text-[var(--fixed-white)] tabular-nums ${
            colorMode === "wind" ? "border-[#38bdf8]/70" : "border-[var(--orange-safety)]/70"
          }`}
        >
          {previewPending ? (
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#c9cac8] truncate">
                {formatHourClock(previewPending.fromHour)}{" "}
                <span className={colorMode === "wind" ? "text-[#38bdf8] font-bold" : "text-[var(--orange-vivid)] font-bold"}>
                  →
                </span>{" "}
                <strong className={colorMode === "wind" ? "text-[#bae6fd]" : "text-[#e4daad]"}>
                  {formatHourClock(previewPending.toHour)}
                </strong>
              </span>
              <span className="shrink-0 text-[10px] text-[var(--grey-mid)]">Updating...</span>
            </div>
          ) : bannerState ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex-1 leading-snug">
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <span className="text-[#c9cac8]">{formatHourClock(bannerState.fromHour)}</span>
                    <span className={colorMode === "wind" ? "text-[#38bdf8] font-bold" : "text-[var(--orange-vivid)] font-bold"}>
                      →
                    </span>
                    <strong className={colorMode === "wind" ? "text-[#bae6fd]" : "text-[#e4daad]"}>
                      {formatHourClock(bannerState.toHour)}
                    </strong>
                    {bannerState.phase === "done" && (
                      <span
                        className={`ml-1 font-bold ${
                          colorMode === "wind" ? "text-[#38bdf8]" : "text-[var(--orange-vivid)]"
                        }`}
                      >
                        {colorMode === "wind"
                          ? bannerState.toWindMs - bannerState.fromWindMs >= 0.1
                            ? `+${(bannerState.toWindMs - bannerState.fromWindMs).toFixed(1)} m/s`
                            : bannerState.toWindMs - bannerState.fromWindMs <= -0.1
                              ? `${(bannerState.toWindMs - bannerState.fromWindMs).toFixed(1)} m/s`
                              : "Same wind"
                          : bannerState.toWbgt - bannerState.fromWbgt <= -0.1
                            ? `${Math.abs(bannerState.toWbgt - bannerState.fromWbgt).toFixed(1)}°C cooler`
                            : bannerState.toWbgt - bannerState.fromWbgt >= 0.1
                              ? `+${(bannerState.toWbgt - bannerState.fromWbgt).toFixed(1)}°C`
                              : "Same temp"}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[#a7a8a7] whitespace-nowrap">
                    {colorMode === "wind"
                      ? `${bannerState.fromWindMs.toFixed(1)} → ${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWindMs, bannerState.toWindMs, morphProgress).toFixed(1)
                            : bannerState.toWindMs.toFixed(1)
                        } m/s · ${bannerState.fromWbgt.toFixed(1)} → ${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWbgt, bannerState.toWbgt, morphProgress).toFixed(1)
                            : bannerState.toWbgt.toFixed(1)
                        }°C`
                      : `${bannerState.fromWbgt.toFixed(1)}°C → ${
                          bannerState.phase === "morphing" && morphProgress !== null
                            ? lerp(bannerState.fromWbgt, bannerState.toWbgt, morphProgress).toFixed(1)
                            : bannerState.toWbgt.toFixed(1)
                        }°C perceived`}
                  </div>
                </div>

                {bannerState.phase === "done" && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    {onRevertPreview && (
                      <button
                        type="button"
                        onClick={() => {
                          const revertHr = bannerState.fromHour;
                          setBannerState(null);
                          onRevertPreview(revertHr);
                        }}
                        className="border border-[var(--grey-mid)] px-2.5 py-1 text-[11px] font-bold text-[var(--fixed-white)] hover:bg-[var(--fixed-white)] hover:text-[var(--fixed-black)] cursor-pointer transition-colors"
                      >
                        Revert
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setBannerState(null)}
                      aria-label="Dismiss comparison"
                      className="border border-[#3a3b40] px-2 py-1 text-[11px] text-[var(--grey-mid)] hover:text-[var(--fixed-white)] cursor-pointer"
                    >
                      ×
                    </button>
                  </div>
                )}
              </div>

              {bannerState.phase === "morphing" && morphProgress !== null && (
                <div className="w-full h-1 bg-[var(--grey-dark)] overflow-hidden">
                  <div
                    className={colorMode === "wind" ? "h-full bg-[#38bdf8]" : "h-full bg-[var(--orange-vivid)]"}
                    style={{ width: `${Math.round(morphProgress * 100)}%` }}
                  />
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Guided 3D Run Replay Controls & Highlight Callout */}
      {replayState.active && (() => {
        const segs = analysis.segments;
        const maxIdx = Math.max(1, segs.length - 1);
        const curIdx = Math.max(0, Math.min(maxIdx, Math.round(replayState.progressIdx)));
        const curSeg = segs[curIdx];
        const fracPct = Math.max(0, Math.min(100, (replayState.progressIdx / maxIdx) * 100));
        const hl = replayState.highlight;
        const livePace = curSeg
          ? mode === "cycling"
            ? `${(curSeg.v_seg_ms * 3.6).toFixed(1)} km/h`
            : `${formatPaceSec(1000 / Math.max(0.5, curSeg.v_seg_ms))}/km`
          : "--";
        const curKm = curSeg ? (curSeg.cumDistM / 1000).toFixed(2) : "0.00";
        const layerBadge =
          colorMode === "effort"
            ? "Effort"
            : colorMode === "pace"
              ? mode === "cycling"
                ? "Speed"
                : "Pace"
              : colorMode === "hr"
                ? "HR"
                : "Wind";

        return (
          <div className="border-t border-[var(--orange-safety)]/80 bg-[#0b0b0b] px-3.5 sm:px-5 py-2.5 font-mono-tech text-[11px] sm:text-xs text-[var(--fixed-white)] tabular-nums space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
                {hl ? (
                  <>
                    <span
                      className="px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#040301] shrink-0"
                      style={{ backgroundColor: hl.accent }}
                    >
                      {hl.label}
                    </span>
                    <span className="font-bold text-[var(--fixed-white)]">{curKm} km</span>
                    <span className="text-[#c9cac8]">{hl.detail}</span>
                  </>
                ) : (
                  <>
                    <span className="border border-[var(--grey-mid)] px-1.5 py-0.5 text-[10px] font-bold text-[#c9cac8] uppercase shrink-0">
                      {layerBadge}
                    </span>
                    <span className="font-bold text-[var(--orange-vivid)]">{curKm} km</span>
                    <span className="text-[var(--fixed-white)] font-semibold">{livePace}</span>
                    {curSeg && colorMode === "wind" && (
                      <span className="text-[#38bdf8]">
                        {degToCardinal(curSeg.wind_from_deg)} {curSeg.wind_from_deg}°
                      </span>
                    )}
                    {curSeg?.hr != null && (
                      <span className="text-[#c9cac8]">{Math.round(curSeg.hr)} bpm</span>
                    )}
                  </>
                )}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {replayState.freeLook && !replayState.paused && (
                  <button
                    type="button"
                    onClick={handleRecenterReplay}
                    className="inline-flex items-center gap-1 border border-[var(--orange-safety)] px-2 py-1 text-[10px] font-bold text-[var(--orange-vivid)] hover:bg-[var(--orange-safety)] hover:text-[var(--fixed-black)] cursor-pointer"
                  >
                    Follow
                  </button>
                )}
                {hl && hl.id !== "finish" && (
                  <button
                    type="button"
                    onClick={handleSkipHighlight}
                    className="inline-flex items-center gap-1 border border-[var(--grey-mid)] px-2 py-1 text-[10px] font-bold text-[var(--fixed-white)] hover:bg-[var(--fixed-white)] hover:text-[var(--fixed-black)] cursor-pointer"
                  >
                    <SkipForward className="w-3 h-3" />
                    <span>Next</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleToggleReplayPause}
                  className="inline-flex items-center gap-1 border border-[var(--grey-mid)] px-2 py-1 text-[10px] font-bold text-[var(--fixed-white)] hover:bg-[var(--fixed-white)] hover:text-[var(--fixed-black)] cursor-pointer"
                >
                  {replayState.paused ? (
                    <Play className="w-3 h-3 fill-current" />
                  ) : (
                    <Pause className="w-3 h-3" />
                  )}
                  <span>{replayState.paused ? "Resume" : "Pause"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => stopReplay(true)}
                  aria-label="Exit 3D Run replay"
                  className="border border-[#3a3b40] px-2 py-1 text-[10px] text-[var(--grey-mid)] hover:text-[var(--fixed-white)] cursor-pointer"
                >
                  Exit
                </button>
              </div>
            </div>

            {/* Interactive scrub progress bar */}
            <div
              role="slider"
              aria-label="3D Run replay progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(fracPct)}
              tabIndex={0}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width > 0) {
                  handleScrubReplay((e.clientX - rect.left) / rect.width);
                }
              }}
              className="relative h-2 w-full bg-[var(--grey-dark)] cursor-pointer overflow-hidden"
            >
              <div
                className="h-full transition-[width] duration-75"
                style={{
                  width: `${fracPct}%`,
                  backgroundColor: hl ? hl.accent : "#f8521e",
                }}
              />
              {replayHighlights.map((m) => {
                const leftPct = (m.idx / maxIdx) * 100;
                if (m.id === "start" || m.id === "finish") return null;
                return (
                  <span
                    key={m.id}
                    className="absolute top-0 bottom-0 w-[2px] bg-white/80 pointer-events-none"
                    style={{ left: `${leftPct}%` }}
                    title={`${m.label} (${(segs[m.idx]?.cumDistM / 1000).toFixed(1)} km)`}
                  />
                );
              })}
            </div>
          </div>
        );
      })()}

      <div className="flex flex-wrap justify-between items-center gap-2 sm:gap-3 border-t border-[#333438] px-3.5 sm:px-5 py-2 sm:py-2.5 bg-[#0a0a0a] font-mono-tech text-[10px] sm:text-[11px]">
        {colorMode === "effort" && (
          <div className="flex items-center justify-between w-full gap-2 tabular-nums">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hidden sm:inline">Effort:</span>
              <span>Easy</span>
              <div
                className="w-[110px] sm:w-[170px] h-2.5 border border-[var(--grey-mid)]"
                style={{ background: stopsToCssGradient(EFFORT_STOPS) }}
              />
              <span>Max</span>
            </div>
            {mapMetrics.effortScore.length > 0 && (
              <span className="text-[#a1a4a9]">
                This {mode === "cycling" ? "ride" : "run"}:{" "}
                <strong className="text-[var(--fixed-white)]">
                  {mapMetrics.effortMinScore}–{mapMetrics.effortMaxScore}/100
                </strong>
              </span>
            )}
          </div>
        )}
        {colorMode === "pace" && (
          <div className="flex items-center justify-between w-full gap-2 tabular-nums">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hidden sm:inline">{mode === "cycling" ? "Speed:" : "Pace:"}</span>
              <span>
                {mode === "cycling"
                  ? `${mapMetrics.speedLowKmh} km/h`
                  : `${formatPaceSec(mapMetrics.paceLowSecKm)}/km`}
              </span>
              <div
                className="w-[110px] sm:w-[170px] h-2.5 border border-[var(--grey-mid)]"
                style={{ background: stopsToCssGradient(PACE_STOPS) }}
              />
              <span>
                {mode === "cycling"
                  ? `${mapMetrics.speedHighKmh} km/h`
                  : `${formatPaceSec(mapMetrics.paceHighSecKm)}/km`}
              </span>
            </div>
          </div>
        )}
        {colorMode === "hr" && (
          <div className="flex items-center justify-between w-full gap-2 tabular-nums">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hidden sm:inline">Heart Rate:</span>
              <span>{mapMetrics.hrLowBpm} bpm</span>
              <div
                className="w-[110px] sm:w-[170px] h-2.5 border border-[var(--grey-mid)]"
                style={{ background: stopsToCssGradient(HR_STOPS) }}
              />
              <span>{mapMetrics.hrHighBpm} bpm</span>
            </div>
          </div>
        )}
        {colorMode === "wind" && (
          <div className="flex items-center gap-1.5 sm:gap-2">
            <span className="hidden sm:inline">Wind Relief:</span>
            <span>Tailwind</span>
            <div
              className="w-[96px] sm:w-[170px] h-2.5 border border-[var(--grey-mid)]"
              style={{
                background:
                  "linear-gradient(90deg, #b91c1c 0%, #ef4444 11%, #f97316 22%, #facc15 33%, #f8fafc 44%, #bae6fd 53%, #60a5fa 63%, #2589e6 74%, #1d4ed8 86%, #143bb8 100%)",
              }}
            />
            <span>Headwind</span>
          </div>
        )}
      </div>
      </div>
    </section>
  );
};
