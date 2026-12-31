import type {
  DisciplineMode,
  FitnessActivityPoint,
  FitnessStimulusBand,
  HeatAcclimatizationReport,
  HourlyWeatherPoint,
  MatrixRow,
  RouteSegment,
  SimulateResponse,
} from "../types/telemetry";
import {
  computeHeatPaceAnalysis,
  detectRouteHotSpots,
  formatPaceOrSpeedValue,
  getRouteSegmentColor,
  type HeatPaceAnalysis,
  type RouteHotSpot,
} from "./heatInsights";
import { analyzeRouteGeometry, type DisplaySegment } from "./routeGeometry";
import { getConditionMeta, getFitnessPeakMeta } from "./readiness";
import { classifyVo2Category } from "./vo2max";
import {
  computeRouteHistory,
  computeRunDiscoveries,
  type RouteHistoryInsight,
  type RunDiscoveryCard,
} from "./wrappedHistory";
import {
  computeRacePredictions,
  type RacePredictionsReport,
} from "./racePredictions";
import {
  computeElevationInsights,
  computeTrackWorkoutSummary,
  type ElevationInsightsSummary,
  type TrackWorkoutSummary,
} from "./wrappedAdaptive";

export type WrappedColorMode = "effort" | "pace" | "hr" | "wind" | "wbgt";

/**
 * Matches ShareableCardSection.tsx smart distance rounding:
 * preserves 21.1 km / 42.2 km, and rounds near-whole distances like 9.8, 9.9, 10.0, 10.1 -> 10K.
 */
export function formatSmartDistance(distM: number): {
  main: string;
  numberText: string;
  unit: string;
  isRoundedWhole: boolean;
} {
  const km = Math.max(0, distM) / 1000;
  const nearest = Math.round(km);
  if (Math.abs(km - 21.1) <= 0.15 && Math.abs(km - 21) > 0.05) {
    return { main: "21.1 km", numberText: "21.1", unit: "km", isRoundedWhole: false };
  }
  if (Math.abs(km - 42.2) <= 0.15 && Math.abs(km - 42) > 0.05) {
    return { main: "42.2 km", numberText: "42.2", unit: "km", isRoundedWhole: false };
  }
  if (
    nearest >= 1 &&
    ((nearest - km <= 0.25 && nearest - km >= 0) ||
      (km - nearest <= 0.15 && km - nearest > 0))
  ) {
    return {
      main: `${nearest}K`,
      numberText: `${nearest}`,
      unit: "K",
      isRoundedWhole: true,
    };
  }
  const fixed = km.toFixed(1);
  return { main: `${fixed} km`, numberText: fixed, unit: "km", isRoundedWhole: false };
}

export const WRAPPED_SKIP_AUTO_KEY = "heatrunner_wrapped_skip_auto";

export function getSkipWrappedAuto(): boolean {
  try {
    return window.localStorage.getItem(WRAPPED_SKIP_AUTO_KEY) === "1";
  } catch {
    return false;
  }
}

export function setSkipWrappedAuto(skip: boolean): void {
  try {
    if (skip) window.localStorage.setItem(WRAPPED_SKIP_AUTO_KEY, "1");
    else window.localStorage.removeItem(WRAPPED_SKIP_AUTO_KEY);
  } catch {
    // ignore storage errors
  }
}

// Exact HeatRunner 3D Route Map Color Ramps (matching ThermalMapViewport.tsx)
export const EFFORT_STOPS: Array<[number, string]> = [
  [0.0, "#2563eb"],
  [0.22, "#22c55e"],
  [0.45, "#facc15"],
  [0.66, "#f97316"],
  [0.85, "#ef4444"],
  [1.0, "#991b1b"],
];

export const PACE_STOPS: Array<[number, string]> = [
  [0.0, "#0e7490"],
  [0.24, "#22d3ee"],
  [0.46, "#fef9c3"],
  [0.68, "#facc15"],
  [0.86, "#f97316"],
  [1.0, "#c2410c"],
];

export const HR_STOPS: Array<[number, string]> = [
  [0.0, "#64748b"],
  [0.25, "#fecdd3"],
  [0.48, "#fda4af"],
  [0.68, "#fb7185"],
  [0.85, "#e11d48"],
  [1.0, "#881337"],
];

export const WIND_STOPS: Array<[number, string]> = [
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
];

export const WBGT_STOPS: Array<[number, string]> = [
  [0.0, "#9ca3af"],
  [0.3, "#e4daad"],
  [0.62, "#f59e0b"],
  [0.84, "#f15007"],
  [1.0, "#8e1b00"],
];

export function stopsToCssGradient(stops: Array<[number, string]>): string {
  return `linear-gradient(90deg, ${stops
    .map(([v, c]) => `${c} ${Math.round(v * 100)}%`)
    .join(", ")})`;
}

export function hexToRgb(hex: string): [number, number, number] {
  if (typeof hex !== "string") return [241, 80, 7];
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return [241, 80, 7];
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return [241, 80, 7];
  }
  return [r, g, b];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const toH = (v: number) =>
    Math.max(0, Math.min(255, Math.round(v)))
      .toString(16)
      .padStart(2, "0");
  return `#${toH(r)}${toH(g)}${toH(b)}`;
}

export function shadeHex(hex: string, factor: number): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * factor, g * factor, b * factor);
}

export function interpolateStops(value: number, stops: Array<[number, string]>): string {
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
): number[] {
  const finite = vals.filter((v) => Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (finite.length < 2) return vals.map(() => 0.45);
  const low = quantile(finite, lowQ);
  const high = quantile(finite, highQ);
  const spread = high - low;
  if (spread < minSpread) return vals.map(() => 0.45);
  return vals.map((v) =>
    Number.isFinite(v) ? Math.max(0, Math.min(1, (v - low) / spread)) : 0.45
  );
}

function minettiFactor(grade: number): number {
  const g = Math.min(0.45, Math.max(-0.45, grade));
  const g2 = g * g;
  const g3 = g2 * g;
  const g4 = g3 * g;
  const g5 = g4 * g;
  const cr = 155.4 * g5 - 30.4 * g4 - 43.3 * g3 + 46.3 * g2 + 19.5 * g + 3.6;
  return Math.max(0.5, cr / 3.6);
}

export function degToCardinal(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const idx = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return dirs[idx];
}

export interface WrappedSegmentMetrics {
  effortNorm: number[];
  effortScore: number[];
  paceNorm: number[];
  hrNorm: number[];
  hrSmooth: number[] | null;
  windNorm: number[];
  wbgtNorm: number[];
  hasHr: boolean;
  peakEffortIdx: number;
  peakPaceIdx: number;
  peakHrIdx: number;
  peakHrBpm: number | null;
}

export function computeWrappedSegmentMetrics(
  segs: DisplaySegment[],
  isTrack: boolean,
  mode: DisciplineMode,
  _rawSegments?: RouteSegment[],
  fitnessContext?: {
    estHrMaxBpm?: number;
    medianRunSpeedMs?: number;
    medianRideSpeedMs?: number;
  }
): WrappedSegmentMetrics {
  const n = segs.length;
  if (n === 0) {
    return {
      effortNorm: [],
      effortScore: [],
      paceNorm: [],
      hrNorm: [],
      hrSmooth: null,
      windNorm: [],
      wbgtNorm: [],
      hasHr: false,
      peakEffortIdx: 0,
      peakPaceIdx: 0,
      peakHrIdx: 0,
      peakHrBpm: null,
    };
  }

  // Exact match to ThermalMapViewport.tsx computeMapSegmentMetrics
  const rawGrade = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    const prev = segs[Math.max(0, i - 1)];
    const next = segs[Math.min(n - 1, i + 1)];
    const dDist = Math.max(10, next.cumDistM - prev.cumDistM);
    const dEle = (next.ele ?? 0) - (prev.ele ?? 0);
    rawGrade[i] = Math.max(-0.22, Math.min(0.22, dEle / dDist));
  }
  const grade = isTrack ? smoothSeries(rawGrade, 1) : smoothSeriesMulti(rawGrade, 3, 2);

  const rawSpeed = segs.map((s) => Math.max(0.6, Math.min(18, s.v_seg_ms || 3.0)));
  const speed = isTrack ? rawSpeed : smoothSeriesMulti(rawSpeed, 2, 2);
  const paceNorm = normalizePercentile(speed, 0.08, 0.92, 0.08);

  const gapRaw = speed.map((v, i) => {
    const g = grade[i];
    const slopeFactor = g >= 0 ? 1 + g * 4.5 : Math.max(0.75, 1 + g * 1.8);
    return v * slopeFactor;
  });

  const aeroRaw = segs.map((s) => Math.max(0, s.p_aero_w ?? 0));
  const aeroSmooth = isTrack ? aeroRaw : smoothSeriesMulti(aeroRaw, 2, 2);

  // Heart rate channel: exact ThermalMapViewport rules (>=45 && <=220, >=30% coverage, forward/back fill)
  const validHrCount = segs.filter((s) => s.hr != null && s.hr >= 45 && s.hr <= 220).length;
  const hasHr = n >= 2 && validHrCount >= Math.max(2, Math.floor(n * 0.3));
  let hrNorm = new Array<number>(n).fill(0.45);
  let hrSmooth: number[] | null = null;
  let routePeakHr = 0;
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
    hrNorm = normalizePercentile(hrSmooth, 0.06, 0.94, 3.0);

    for (let i = 0; i < n; i++) {
      if (hrSmooth[i] > routePeakHr) {
        routePeakHr = hrSmooth[i];
        peakHrIdx = i;
      }
    }
  }

  // Physiologically anchored Effort matching ThermalMapViewport.tsx
  const REST_HR_BPM = 55;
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
  const effortScore = effortRaw.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 100));
  const relEffort = normalizePercentile(effortRaw, 0.05, 0.95, 0.04);
  const effortNorm = effortRaw.map((absV, i) =>
    Math.max(0, Math.min(1, 0.38 * absV + 0.62 * relEffort[i]))
  );

  // Wind height norm matching ThermalMapViewport.tsx: lower v_app (deadzone/still) = TALLER red barrier!
  const windNorm = segs.map((s) =>
    Math.max(0, Math.min(1, (6.5 - Math.min(6.0, s.v_app_ms)) / 6.5))
  );

  const wbgtNorm = normalizePercentile(
    segs.map((s) => s.wbgt_eff),
    0.05,
    0.95,
    0.8
  );

  let peakEffortIdx = 0;
  let peakPaceIdx = 0;
  for (let i = 1; i < n; i++) {
    if (effortRaw[i] > effortRaw[peakEffortIdx]) peakEffortIdx = i;
    if (speed[i] > speed[peakPaceIdx]) peakPaceIdx = i;
  }

  return {
    effortNorm,
    effortScore,
    paceNorm,
    hrNorm,
    hrSmooth,
    windNorm,
    wbgtNorm,
    hasHr,
    peakEffortIdx,
    peakPaceIdx,
    peakHrIdx,
    peakHrBpm: hasHr && routePeakHr > 0 ? Math.round(routePeakHr) : null,
  };
}

export function getWrappedSegmentColor(
  seg: DisplaySegment,
  idx: number,
  colorMode: WrappedColorMode,
  metrics: WrappedSegmentMetrics
): string {
  if (colorMode === "effort") {
    return interpolateStops(metrics.effortNorm[idx] ?? 0.45, EFFORT_STOPS);
  }
  if (colorMode === "pace") {
    return interpolateStops(metrics.paceNorm[idx] ?? 0.45, PACE_STOPS);
  }
  if (colorMode === "hr") {
    return interpolateStops(metrics.hrNorm[idx] ?? 0.45, HR_STOPS);
  }
  return getRouteSegmentColor(seg, colorMode);
}

export function getWrappedSegmentHeightNorm(
  idx: number,
  colorMode: WrappedColorMode,
  metrics: WrappedSegmentMetrics
): number {
  if (colorMode === "effort") return metrics.effortNorm[idx] ?? 0.45;
  if (colorMode === "pace") return metrics.paceNorm[idx] ?? 0.45;
  if (colorMode === "hr") return metrics.hrNorm[idx] ?? 0.45;
  if (colorMode === "wind") return metrics.windNorm[idx] ?? 0.45;
  return metrics.wbgtNorm[idx] ?? 0.45;
}

export interface RunArchetype {
  title: string;
  tagline: string;
  accentHex: string;
  isExtremeHeat: boolean;
}

export interface EffortBreakdown {
  actualSpeedMs: number;
  coolSpeedMs: number;
  totalTimeSavedSec: number;
  clockPaceLabel: string;
  coolPaceLabel: string;
  heatDeltaSecKm: number;
  heatDeltaKmh: number;
  windSecKm: number;
  gradeSecKm: number;
  heatLine: string;
  windLine: string;
  gradeLine: string;
  penaltyPct: number;
  impactLabel: HeatPaceAnalysis["impactLabel"];
  isCoolConditions: boolean;
  dominantWindLabel: string;
}

export interface HeartRateSummary {
  hasHr: boolean;
  avgHr: number | null;
  minHr: number | null;
  maxHr: number | null;
  peakHrKm: number | null;
  hrDriftBpm: number | null;
  cadenceMean: number | null;
  cadenceUnit: "spm" | "rpm";
  beatPeriodMs: number;
  verdict: string;
  curvePoints: Array<{ km: number; hr: number; norm: number }>;
}

export interface DefiningStretchInfo {
  title: string;
  subtitle: string;
  stat: string;
  startIdx: number;
  endIdx: number;
  midIdx: number;
  kmRange: string;
  colorMode: WrappedColorMode;
  accentHex: string;
}

export interface FitnessHistoryPoint {
  dateIso: string;
  ctl: number;
  atl: number;
  tsb: number;
  dailyLoad: number;
  band: FitnessStimulusBand;
  isThisRun: boolean;
  activityName?: string;
}

export interface FitnessDeltaSummary {
  isDemo: boolean;
  isExactMatch: boolean;
  matchedDateIso: string;
  matchedActivityName: string;
  prevCtl: number;
  newCtl: number;
  ctlDelta: number;
  prevAtl: number;
  newAtl: number;
  atlDelta: number;
  prevTsb: number;
  newTsb: number;
  delta7dCtl: number;
  conditionLabel: string;
  prevConditionLabel: string;
  conditionScalePct: number;
  prevConditionScalePct: number;
  fitnessPeakLabel: string;
  prevFitnessPeakLabel: string;
  fitnessScalePct: number;
  prevFitnessScalePct: number;
  sessionLoad: number;
  stimulusBand: FitnessStimulusBand;
  takeawayTitle: string;
  takeawayLine: string;
  priorPeakCtl: number;
  isNewPeak: boolean;
  history30d: FitnessHistoryPoint[];
}

export interface Vo2TrendSummary {
  isDemo: boolean;
  current: number | null;
  category: string;
  peak: number | null;
  delta30d: number | null;
  delta6m: number | null;
  currentRunVo2: number | null;
  currentRunDateIso: string | null;
  acclimPct: number | null;
  plasmaExpansionPct: number | null;
  acclimStatus: string | null;
  delta7dAcclimPct: number | null;
}

export interface NextWindowSuggestion {
  hour: number;
  daypart: string;
  wbgtC: number;
  deltaC: number;
  airTempC: number | null;
  windMs: number | null;
  headline: string;
}

export interface WindRegionStretch {
  kind: "headwind" | "tailwind";
  startIdx: number;
  endIdx: number;
  midIdx: number;
  startKm: number;
  endKm: number;
  lengthM: number;
}

export interface WindRegionsSummary {
  headwindMask: boolean[];
  tailwindMask: boolean[];
  bestHeadwind: WindRegionStretch | null;
  bestTailwind: WindRegionStretch | null;
  headwindPct: number;
  tailwindPct: number;
}

export interface WrappedInsightsData {
  cleanTitle: string;
  distanceKm: number;
  distanceM: number;
  distanceLabel: string;
  distanceNumberText: string;
  distanceUnit: string;
  durationSec: number;
  eleGainM: number;
  isTrack: boolean;
  hasOverlap: boolean;
  archetype: RunArchetype;
  geometry: ReturnType<typeof analyzeRouteGeometry>;
  metrics: WrappedSegmentMetrics;
  effort: EffortBreakdown;
  hr: HeartRateSummary;
  definingStretch: DefiningStretchInfo;
  hotSpots: {
    hottest: RouteHotSpot;
    breeziest: RouteHotSpot;
    stillest: RouteHotSpot;
  } | null;
  fitness: FitnessDeltaSummary | null;
  vo2: Vo2TrendSummary;
  racePredictions: RacePredictionsReport | null;
  routeHistory: RouteHistoryInsight | null;
  discoveries: RunDiscoveryCard[];
  nextWindow: NextWindowSuggestion | null;
  windMeanMs: number;
  windFromDeg: number;
  windCardinal: string;
  airTempC: number;
  rhPct: number;
  wbgtMeanC: number;
  wbgtPeakC: number;
  deadzonePct: number;
  paceFadePct: number;
  fluidLossL: number;
  waterBottles: number;
  hourlyWbgt24: number[];
  windRegions: WindRegionsSummary;
  trackAnalysis: TrackWorkoutSummary | null;
  elevation: ElevationInsightsSummary;
}

function detectWindRegions(segments: DisplaySegment[]): WindRegionsSummary {
  const n = segments.length;
  const empty: WindRegionsSummary = {
    headwindMask: new Array<boolean>(n).fill(false),
    tailwindMask: new Array<boolean>(n).fill(false),
    bestHeadwind: null,
    bestTailwind: null,
    headwindPct: 0,
    tailwindPct: 0,
  };
  if (n < 4) return empty;

  const isHead = segments.map((s) => s.windAlign <= -0.22);
  const isTail = segments.map((s) => s.windAlign >= 0.22 || s.deadzone);

  // Bridge short 1-2 segment gaps (corners / brief GPS jitters)
  const bridgeGaps = (flags: boolean[]) => {
    const out = flags.slice();
    for (let i = 1; i < n - 1; i++) {
      if (!out[i] && out[i - 1] && out[i + 1]) {
        out[i] = true;
      } else if (
        i < n - 2 &&
        !out[i] &&
        !out[i + 1] &&
        out[i - 1] &&
        out[i + 2]
      ) {
        out[i] = true;
        out[i + 1] = true;
      }
    }
    return out;
  };

  const headBridged = bridgeGaps(isHead);
  const tailBridged = bridgeGaps(isTail);

  const extractRuns = (
    flags: boolean[],
    kind: "headwind" | "tailwind"
  ): Array<WindRegionStretch & { score: number }> => {
    const runs: Array<WindRegionStretch & { score: number }> = [];
    let i = 0;
    while (i < n) {
      if (!flags[i]) {
        i++;
        continue;
      }
      let j = i;
      let lengthM = 0;
      let sumVapp = 0;
      let sumDz = 0;
      while (j < n && flags[j]) {
        const seg = segments[j];
        lengthM += seg.dist_m && seg.dist_m > 0 ? seg.dist_m : 50;
        sumVapp += seg.v_app_ms;
        sumDz += seg.deadzone ? 1 : 0;
        j++;
      }
      const endIdx = j - 1;
      const segCount = endIdx - i + 1;
      if (segCount >= 3 || lengthM >= 120) {
        const meanVapp = sumVapp / segCount;
        const startKm = Number((segments[i].cumDistM / 1000).toFixed(1));
        const endSeg = segments[endIdx];
        const endKm = Number(
          ((endSeg.cumDistM + (endSeg.dist_m && endSeg.dist_m > 0 ? endSeg.dist_m : 50)) / 1000).toFixed(1)
        );
        const midIdx = Math.round((i + endIdx) / 2);
        const score =
          kind === "headwind"
            ? lengthM * Math.max(0.5, meanVapp)
            : lengthM * (Math.max(0.4, 5.5 - Math.min(5.0, meanVapp)) + (sumDz / segCount) * 2.5);
        runs.push({
          kind,
          startIdx: i,
          endIdx,
          midIdx,
          startKm,
          endKm,
          lengthM: Math.round(lengthM),
          score,
        });
      }
      i = j;
    }
    return runs;
  };

  const headRuns = extractRuns(headBridged, "headwind");
  const tailRuns = extractRuns(tailBridged, "tailwind");

  const headwindMask = new Array<boolean>(n).fill(false);
  const tailwindMask = new Array<boolean>(n).fill(false);

  for (const r of headRuns) {
    for (let k = r.startIdx; k <= r.endIdx; k++) headwindMask[k] = true;
  }
  for (const r of tailRuns) {
    for (let k = r.startIdx; k <= r.endIdx; k++) tailwindMask[k] = true;
  }

  let bestHeadwind: WindRegionStretch | null =
    headRuns.length > 0
      ? (() => {
          const { score: _s, ...rest } = headRuns.reduce((a, b) => (b.score > a.score ? b : a));
          return rest;
        })()
      : null;
  let bestTailwind: WindRegionStretch | null =
    tailRuns.length > 0
      ? (() => {
          const { score: _s, ...rest } = tailRuns.reduce((a, b) => (b.score > a.score ? b : a));
          return rest;
        })()
      : null;

  // Fallback when route wind is mixed/crosswind but airflow clearly varies
  let minVapp = Infinity;
  let maxVapp = -Infinity;
  let minVIdx = 0;
  let maxVIdx = 0;
  for (let i = 0; i < n; i++) {
    const v = segments[i].v_app_ms;
    if (v < minVapp) {
      minVapp = v;
      minVIdx = i;
    }
    if (v > maxVapp) {
      maxVapp = v;
      maxVIdx = i;
    }
  }
  const hasAirflowSpread = maxVapp - minVapp >= 0.8;
  const winHalf = Math.max(2, Math.floor(n * 0.1));

  if (!bestHeadwind && hasAirflowSpread) {
    const startIdx = Math.max(0, maxVIdx - winHalf);
    const endIdx = Math.min(n - 1, maxVIdx + winHalf);
    let lengthM = 0;
    for (let k = startIdx; k <= endIdx; k++) {
      headwindMask[k] = true;
      const dm = segments[k].dist_m ?? 0;
      lengthM += dm > 0 ? dm : 50;
    }
    const endSeg = segments[endIdx];
    bestHeadwind = {
      kind: "headwind",
      startIdx,
      endIdx,
      midIdx: Math.round((startIdx + endIdx) / 2),
      startKm: Number((segments[startIdx].cumDistM / 1000).toFixed(1)),
      endKm: Number(
        ((endSeg.cumDistM + (endSeg.dist_m && endSeg.dist_m > 0 ? endSeg.dist_m : 50)) / 1000).toFixed(1)
      ),
      lengthM: Math.round(lengthM),
    };
  }

  if (!bestTailwind && hasAirflowSpread) {
    const startIdx = Math.max(0, minVIdx - winHalf);
    const endIdx = Math.min(n - 1, minVIdx + winHalf);
    const overlapsBestHead =
      bestHeadwind != null &&
      !(endIdx < bestHeadwind.startIdx || startIdx > bestHeadwind.endIdx);
    if (!overlapsBestHead) {
      let lengthM = 0;
      for (let k = startIdx; k <= endIdx; k++) {
        tailwindMask[k] = true;
        const dm = segments[k].dist_m ?? 0;
        lengthM += dm > 0 ? dm : 50;
      }
      const endSeg = segments[endIdx];
      bestTailwind = {
        kind: "tailwind",
        startIdx,
        endIdx,
        midIdx: Math.round((startIdx + endIdx) / 2),
        startKm: Number((segments[startIdx].cumDistM / 1000).toFixed(1)),
        endKm: Number(
          ((endSeg.cumDistM + (endSeg.dist_m && endSeg.dist_m > 0 ? endSeg.dist_m : 50)) / 1000).toFixed(1)
        ),
        lengthM: Math.round(lengthM),
      };
    }
  }

  const headwindPct = Math.round((headwindMask.filter(Boolean).length / n) * 100);
  const tailwindPct = Math.round((tailwindMask.filter(Boolean).length / n) * 100);

  return {
    headwindMask,
    tailwindMask,
    bestHeadwind,
    bestTailwind,
    headwindPct,
    tailwindPct,
  };
}

function interpolateHourly(arr: number[], hourFloat: number): number {
  if (arr.length === 0) return 0;
  const clamped = Math.max(0, Math.min(arr.length - 1, hourFloat));
  const lo = Math.floor(clamped);
  const hi = Math.min(arr.length - 1, lo + 1);
  return arr[lo] + (clamped - lo) * (arr[hi] - arr[lo]);
}

function computeNextWindow(
  rows: MatrixRow[],
  hourlyWeather: HourlyWeatherPoint[],
  startHour: number,
  targetSpeedMs: number
): NextWindowSuggestion | null {
  if (rows.length === 0) return null;
  let matchedRow = rows[0];
  let bestDiff = Math.abs(rows[0].speed_ms - targetSpeedMs);
  for (let i = 1; i < rows.length; i++) {
    const diff = Math.abs(rows[i].speed_ms - targetSpeedMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      matchedRow = rows[i];
    }
  }
  const wbgtByHour = matchedRow.wbgt_by_hour;
  const baseline = Number(interpolateHourly(wbgtByHour, startHour).toFixed(1));
  // Exact parity with BetterStartTimes.tsx: early morning [5, 6] and waking evening [16..21]
  const candidates = [5, 6, 16, 17, 18, 19, 20, 21];
  let bestHour = 6;
  let bestVal = Infinity;
  for (const h of candidates) {
    if (Math.abs(h - startHour) < 1.25) continue;
    const val = wbgtByHour[h];
    if (val != null && Number.isFinite(val) && val < bestVal) {
      bestVal = val;
      bestHour = h;
    }
  }
  if (!Number.isFinite(bestVal)) return null;
  const bestRounded = Number(bestVal.toFixed(1));
  const hw = hourlyWeather[bestHour];
  const deltaC = Number((bestRounded - baseline).toFixed(1));
  const daypart = bestHour < 10 ? "Early morning" : bestHour < 18 ? "Late afternoon" : "Evening";
  const coolerText =
    deltaC <= -0.2
      ? `${Math.abs(deltaC).toFixed(1)}°C cooler`
      : deltaC >= 0.2
        ? `+${deltaC.toFixed(1)}°C warmer`
        : "Similar thermal load";
  return {
    hour: bestHour,
    daypart,
    wbgtC: bestRounded,
    deltaC,
    airTempC: hw ? Math.round(hw.ta_c) : null,
    windMs: hw ? Number(hw.wind_speed_10m.toFixed(1)) : null,
    headline: coolerText,
  };
}

function classifySingleSessionBand(load: number, medianLoad: number): FitnessStimulusBand {
  const ref = Math.max(25, medianLoad);
  const r = load / ref;
  if (r >= 1.55) return "high";
  if (r >= 1.15) return "threshold";
  if (r >= 0.72) return "base";
  return "easy";
}

function buildFitnessDelta(
  acclimReport: HeatAcclimatizationReport | null,
  dateIso: string,
  distanceKm: number,
  durationSec: number,
  avgHr: number | null,
  cleanTitle: string,
  activeStravaId: string | null
): FitnessDeltaSummary | null {
  const fit = acclimReport?.fitness;
  if (!fit || fit.timeline.length < 2) return null;

  const tl = fit.timeline;
  const isDemo = acclimReport.source === "sample";

  // Match exact Strava activity id first, otherwise dateIso, otherwise latest activity day
  let matchIdx = -1;
  let matchedAct: FitnessActivityPoint | null = null;

  if (activeStravaId) {
    for (let i = tl.length - 1; i >= 0; i--) {
      const hit = tl[i].activities.find((a) => String(a.id) === String(activeStravaId));
      if (hit) {
        matchIdx = i;
        matchedAct = hit;
        break;
      }
    }
  }
  if (matchIdx === -1) {
    for (let i = tl.length - 1; i >= 0; i--) {
      if (tl[i].dateIso === dateIso && tl[i].activities.length > 0) {
        matchIdx = i;
        matchedAct = tl[i].activities.reduce((a, b) => (b.fitnessLoad > a.fitnessLoad ? b : a));
        break;
      }
    }
  }

  // Fallback for brand-new GPX or demo route: simulate the session's Banister delta on top of current fitness
  const allLoads = tl
    .flatMap((d) => d.activities.map((a) => a.fitnessLoad))
    .filter((v) => v > 5)
    .sort((a, b) => a - b);
  const medianLoad = allLoads.length > 0 ? allLoads[Math.floor(allLoads.length / 2)] : 55;

  let prevCtl: number;
  let newCtl: number;
  let prevAtl: number;
  let newAtl: number;
  let prevTsb: number;
  let newTsb: number;
  let sessionLoad: number;
  let stimulusBand: FitnessStimulusBand;
  let matchedDateIso: string;
  let matchedActivityName: string;

  if (matchIdx >= 0 && matchedAct) {
    const curDay = tl[matchIdx];
    const prevDay = tl[Math.max(0, matchIdx - 1)];
    prevCtl = Number(prevDay.ctl.toFixed(2));
    newCtl = Number(curDay.ctl.toFixed(2));
    prevAtl = Number(prevDay.atl.toFixed(2));
    newAtl = Number(curDay.atl.toFixed(2));
    prevTsb = Number(prevDay.tsb.toFixed(1));
    newTsb = Number(curDay.tsb.toFixed(1));
    sessionLoad = Math.round(matchedAct.fitnessLoad);
    stimulusBand = matchedAct.stimulusBand;
    matchedDateIso = curDay.dateIso;
    matchedActivityName = matchedAct.name || cleanTitle;
  } else {
    const cur = fit.current;
    const durMin = Math.max(5, durationSec / 60);
    const hrMax = fit.model.estHrMaxBpm || 190;
    const intensity =
      avgHr != null && avgHr > 90
        ? Math.max(0.45, Math.min(1.05, (avgHr - 55) / Math.max(60, hrMax - 55)))
        : 0.72;
    const rawEstLoad = durMin * intensity * (0.9 + Math.min(0.6, intensity * 0.65));
    sessionLoad = Math.round(Math.max(12, Math.min(240, rawEstLoad)));

    const kCtl = 1 / Math.max(1, fit.model.ctlTauDays || 42);
    const kAtl = 1 / Math.max(1, fit.model.atlTauDays || 7);
    prevCtl = Number(cur.ctl.toFixed(2));
    prevAtl = Number(cur.atl.toFixed(2));
    prevTsb = Number(cur.tsb.toFixed(1));
    newCtl = Number((prevCtl + (sessionLoad - prevCtl) * kCtl).toFixed(2));
    newAtl = Number((prevAtl + (sessionLoad - prevAtl) * kAtl).toFixed(2));
    newTsb = Number((newCtl - newAtl).toFixed(1));
    stimulusBand = classifySingleSessionBand(sessionLoad, medianLoad);
    matchedDateIso = dateIso;
    matchedActivityName = cleanTitle;
  }

  // Build exact 30-day history slice ending on this run's day (matching dashboard daily load bands)
  const isExactMatch = matchIdx >= 0 && matchedAct !== null;
  const pickDayBand = (d: { dailyLoad: number; activities: FitnessActivityPoint[] }): FitnessStimulusBand => {
    if (d.activities.length > 0) {
      const top = d.activities.reduce((a, b) => (b.fitnessLoad > a.fitnessLoad ? b : a));
      return top.stimulusBand;
    }
    return classifySingleSessionBand(d.dailyLoad, medianLoad);
  };

  let history30d: FitnessHistoryPoint[];
  if (isExactMatch) {
    const startI = Math.max(0, matchIdx - 29);
    history30d = tl.slice(startI, matchIdx + 1).map((d, k, arr) => ({
      dateIso: d.dateIso,
      ctl: Number(d.ctl.toFixed(2)),
      atl: Number(d.atl.toFixed(2)),
      tsb: Number(d.tsb.toFixed(1)),
      dailyLoad: Math.round(d.dailyLoad),
      band: pickDayBand(d),
      isThisRun: k === arr.length - 1,
      activityName:
        k === arr.length - 1
          ? matchedActivityName
          : d.activities[0]?.name,
    }));
  } else {
    const tail = tl.slice(-29);
    history30d = tail.map((d) => ({
      dateIso: d.dateIso,
      ctl: Number(d.ctl.toFixed(2)),
      atl: Number(d.atl.toFixed(2)),
      tsb: Number(d.tsb.toFixed(1)),
      dailyLoad: Math.round(d.dailyLoad),
      band: pickDayBand(d),
      isThisRun: false,
      activityName: d.activities[0]?.name,
    }));
    history30d.push({
      dateIso,
      ctl: newCtl,
      atl: newAtl,
      tsb: newTsb,
      dailyLoad: sessionLoad,
      band: stimulusBand,
      isThisRun: true,
      activityName: cleanTitle,
    });
  }

  const refIdx = matchIdx >= 0 ? matchIdx : tl.length - 1;
  let priorPeakCtl = 0;
  for (let i = 0; i < Math.max(0, refIdx - 7); i++) {
    if (tl[i].ctl > priorPeakCtl) priorPeakCtl = tl[i].ctl;
  }
  const day7Back = history30d[Math.max(0, history30d.length - 8)];
  const delta7dCtl = Number((newCtl - (day7Back?.ctl ?? newCtl)).toFixed(1));
  const prevDelta7dCtl = Number((prevCtl - (day7Back?.ctl ?? prevCtl)).toFixed(1));

  const prevPeakMeta = getFitnessPeakMeta({
    ctl: prevCtl,
    priorPeakCtl,
    delta7dCtl: prevDelta7dCtl,
  });
  const peakMeta = getFitnessPeakMeta({
    ctl: newCtl,
    priorPeakCtl,
    delta7dCtl,
  });
  const prevCondMeta = getConditionMeta({
    ctl: prevCtl,
    atl: prevAtl,
    tsb: prevTsb,
    restStreakDays: 1,
    lastRunLoad: null,
    daysSinceLastRun: 1,
  });
  const condMeta = getConditionMeta({
    ctl: newCtl,
    atl: newAtl,
    tsb: newTsb,
    restStreakDays: 0,
    lastRunLoad: sessionLoad,
    daysSinceLastRun: 0,
  });

  const ctlDelta = Number((newCtl - prevCtl).toFixed(2));
  const atlDelta = Number((newAtl - prevAtl).toFixed(1));
  const smartDistStr = formatSmartDistance(distanceKm * 1000).main;
  const ctlDeltaText =
    Math.abs(ctlDelta) < 0.05
      ? "held steady"
      : ctlDelta > 0
        ? `bumped up +${ctlDelta.toFixed(1)}`
        : `eased ${ctlDelta.toFixed(1)}`;

  let takeawayTitle = "Base miles logged";
  let takeawayLine = `This ${smartDistStr} moved your 42-day fitness ${ctlDeltaText}.`;
  if (stimulusBand === "high") {
    takeawayTitle = "Heavy training load";
    takeawayLine = `Big ${smartDistStr} stimulus (+${ctlDelta.toFixed(1)} fitness). Keep tomorrow easy.`;
  } else if (stimulusBand === "threshold") {
    takeawayTitle = "Solid fitness push";
    takeawayLine = `Threshold-level ${smartDistStr} (${ctlDelta >= 0 ? "+" : ""}${ctlDelta.toFixed(1)} fitness) without wrecking recovery.`;
  } else if (stimulusBand === "easy") {
    takeawayTitle = "Easy recovery miles";
    takeawayLine = `Light ${smartDistStr}. Maintains momentum while letting fatigue drop.`;
  }

  return {
    isDemo,
    isExactMatch,
    matchedDateIso,
    matchedActivityName,
    prevCtl,
    newCtl,
    ctlDelta,
    prevAtl,
    newAtl,
    atlDelta,
    prevTsb,
    newTsb,
    delta7dCtl,
    conditionLabel: condMeta.label,
    prevConditionLabel: prevCondMeta.label,
    conditionScalePct: condMeta.scalePct,
    prevConditionScalePct: prevCondMeta.scalePct,
    fitnessPeakLabel: peakMeta.label,
    prevFitnessPeakLabel: prevPeakMeta.label,
    fitnessScalePct: peakMeta.scalePct,
    prevFitnessScalePct: prevPeakMeta.scalePct,
    sessionLoad,
    stimulusBand,
    takeawayTitle,
    takeawayLine,
    priorPeakCtl: Number(priorPeakCtl.toFixed(1)),
    isNewPeak: peakMeta.isNewPeak,
    history30d,
  };
}

function buildVo2Summary(
  acclimReport: HeatAcclimatizationReport | null,
  activeStravaId: string | null,
  dateIso: string
): Vo2TrendSummary {
  const fit = acclimReport?.fitness;
  const tl = fit?.timeline ?? [];
  const vo2Current = fit?.vo2?.current ?? null;
  const vo2Peak = fit?.vo2?.peak ?? null;
  const category = vo2Current != null ? classifyVo2Category(vo2Current).category : "--";

  const deltaOverDays = (daysBack: number): number | null => {
    if (vo2Current == null || tl.length < 10) return null;
    const idx = Math.max(0, tl.length - 1 - daysBack);
    const past = tl[idx]?.vo2Max;
    if (past == null || !Number.isFinite(past)) return null;
    return Number((vo2Current - past).toFixed(1));
  };

  let currentRunVo2: number | null = null;
  let currentRunDateIso: string | null = null;

  if (activeStravaId) {
    for (let i = tl.length - 1; i >= 0; i--) {
      const hit = tl[i].activities.find((a) => String(a.id) === String(activeStravaId));
      if (hit && hit.runVo2Est != null) {
        currentRunVo2 = Number(hit.runVo2Est.toFixed(1));
        currentRunDateIso = tl[i].dateIso;
        break;
      }
    }
  }
  if (currentRunVo2 == null) {
    for (let i = tl.length - 1; i >= 0; i--) {
      if (tl[i].dateIso === dateIso) {
        const hit = tl[i].activities.find((a) => a.runVo2Est != null);
        if (hit && hit.runVo2Est != null) {
          currentRunVo2 = Number(hit.runVo2Est.toFixed(1));
          currentRunDateIso = tl[i].dateIso;
          break;
        }
      }
    }
  }
  if (currentRunVo2 == null) {
    for (let i = tl.length - 1; i >= 0; i--) {
      const hit = tl[i].activities.find((a) => a.runVo2Est != null);
      if (hit && hit.runVo2Est != null) {
        currentRunVo2 = Number(hit.runVo2Est.toFixed(1));
        currentRunDateIso = tl[i].dateIso;
        break;
      }
    }
  }

  return {
    isDemo: acclimReport ? acclimReport.source === "sample" : true,
    current: vo2Current != null ? Number(vo2Current.toFixed(1)) : null,
    category,
    peak: vo2Peak != null ? Number(vo2Peak.toFixed(1)) : null,
    delta30d: deltaOverDays(30),
    delta6m: deltaOverDays(180),
    currentRunVo2,
    currentRunDateIso,
    acclimPct: acclimReport ? Math.round(acclimReport.current.acclimPct) : null,
    plasmaExpansionPct: acclimReport
      ? Number(acclimReport.current.plasmaExpansionPct.toFixed(1))
      : null,
    acclimStatus: acclimReport?.current.status ?? null,
    delta7dAcclimPct: acclimReport ? Math.round(acclimReport.current.delta7dPct) : null,
  };
}

export function computeWrappedInsights(params: {
  routeName: string;
  rawSegments: RouteSegment[];
  simData: SimulateResponse;
  hourlyWeather: HourlyWeatherPoint[];
  dateIso: string;
  startHour: number;
  targetSpeedMs: number;
  mode: DisciplineMode;
  acclimReport: HeatAcclimatizationReport | null;
  activeStravaActivityId: string | null;
}): WrappedInsightsData {
  const {
    routeName,
    rawSegments,
    simData,
    hourlyWeather,
    dateIso,
    startHour,
    targetSpeedMs,
    mode,
    acclimReport,
    activeStravaActivityId,
  } = params;

  const cleanTitle =
    routeName.replace(/\s*\([^)]*km\)\s*$/i, "").trim() || "Today's Effort";
  const segs = simData.segments;
  const n = segs.length;

  const geometry = analyzeRouteGeometry(segs, true);
  const isTrack = Boolean(geometry.isTrack);
  let fitnessContext:
    | {
        estHrMaxBpm?: number;
        medianRunSpeedMs?: number;
        medianRideSpeedMs?: number;
      }
    | undefined;
  if (acclimReport?.fitness) {
    const runSpeeds: number[] = [];
    const rideSpeeds: number[] = [];
    for (const day of acclimReport.fitness.timeline) {
      for (const act of day.activities) {
        if (act.distanceKm > 0.4 && act.durationMin > 2) {
          const spd = (act.distanceKm * 1000) / (act.durationMin * 60);
          if (act.sport === "running" && spd >= 1.5 && spd <= 7.0) {
            runSpeeds.push(spd);
          } else if (act.sport === "cycling" && spd >= 3.0 && spd <= 18.0) {
            rideSpeeds.push(spd);
          }
        }
      }
    }
    const medianOf = (arr: number[]): number | undefined => {
      if (arr.length < 3) return undefined;
      const s = arr.slice().sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) * 0.5;
    };
    fitnessContext = {
      estHrMaxBpm: acclimReport.fitness.model.estHrMaxBpm,
      medianRunSpeedMs: medianOf(runSpeeds),
      medianRideSpeedMs: medianOf(rideSpeeds),
    };
  }
  const metrics = computeWrappedSegmentMetrics(
    geometry.segments,
    isTrack,
    mode,
    rawSegments,
    fitnessContext
  );
  const hotSpots = detectRouteHotSpots(segs);

  const distanceM = geometry.totalDistM;
  const smartDist = formatSmartDistance(distanceM);
  const distanceKm = Number((distanceM / 1000).toFixed(1));
  let durationSec = 0;
  for (const s of segs) {
    const stepM = s.dist_m && s.dist_m > 0 ? s.dist_m : 50;
    durationSec += stepM / Math.max(0.5, s.v_seg_ms || targetSpeedMs || 3.0);
  }
  durationSec = Math.round(durationSec);

  const sum = simData.summary;
  const effSpeed = sum.mean_speed_ms || targetSpeedMs;
  const paceAnalysis = computeHeatPaceAnalysis(sum, effSpeed, mode);

  // Wind & Grade breakdown relative to clock pace
  let headwindSegs = 0;
  let tailwindSegs = 0;
  let sumAlign = 0;
  for (const s of geometry.segments) {
    sumAlign += s.windAlign;
    if (s.windRelation === "HEADWIND") headwindSegs++;
    else if (s.windRelation === "TAILWIND") tailwindSegs++;
  }
  const meanAlign = geometry.segments.length > 0 ? sumAlign / geometry.segments.length : 0;
  const windMs = sum.wind_10m_mean_ms;
  const headShare = geometry.segments.length > 0 ? headwindSegs / geometry.segments.length : 0;
  const tailShare = geometry.segments.length > 0 ? tailwindSegs / geometry.segments.length : 0;
  // Approximate aerodynamic pace cost (s/km) from net wind resistance
  const windSecKm = Math.round(
    mode === "cycling"
      ? 0
      : Math.max(-14, Math.min(26, -meanAlign * windMs * (windMs * 0.42 + 1.1)))
  );
  const avgGrade =
    rawSegments.length > 0
      ? rawSegments.reduce((acc, r) => acc + (r.grade || 0), 0) / rawSegments.length
      : 0;
  const gradeCostRatio = mode === "running" ? minettiFactor(avgGrade) - 1 : 0;
  const baseSecKm = 1000 / Math.max(0.8, effSpeed);
  const gradeSecKm = Math.round(Math.max(-25, Math.min(45, gradeCostRatio * baseSecKm)));

  const dominantWindLabel =
    headShare > 0.45
      ? "Mostly headwind"
      : tailShare > 0.45
        ? "Mostly tailwind"
        : "Crosswind / mixed";

  const actualTimeSec = distanceM / Math.max(0.5, paceAnalysis.actualSpeedMs);
  const coolTimeSec = distanceM / Math.max(0.5, paceAnalysis.coolEquivalentSpeedMs);
  const totalTimeSavedSec = paceAnalysis.isCoolConditions
    ? 0
    : Math.max(0, Math.round(actualTimeSec - coolTimeSec));

  const effort: EffortBreakdown = {
    actualSpeedMs: paceAnalysis.actualSpeedMs,
    coolSpeedMs: paceAnalysis.coolEquivalentSpeedMs,
    totalTimeSavedSec,
    clockPaceLabel: formatPaceOrSpeedValue(paceAnalysis.actualSpeedMs, mode),
    coolPaceLabel: formatPaceOrSpeedValue(paceAnalysis.coolEquivalentSpeedMs, mode),
    heatDeltaSecKm: paceAnalysis.deltaSecPerKm,
    heatDeltaKmh: paceAnalysis.deltaKmh,
    windSecKm,
    gradeSecKm,
    heatLine: paceAnalysis.isCoolConditions
      ? `Cool air (${sum.ta_mean_c.toFixed(0)}°C) meant the weather wasn't slowing you down today.`
      : `The heat slowed you down by about ${
          mode === "cycling"
            ? `${paceAnalysis.deltaKmh.toFixed(1)} km/h`
            : `${paceAnalysis.deltaSecPerKm} seconds every km`
        }. In cool weather, that same effort is way faster.`,
    windLine:
      windMs < 1.5
        ? `Barely any breeze (${windMs.toFixed(1)} m/s), so there wasn't much air cooling you down.`
        : headShare > 0.45
          ? `You ran straight into a ${windMs.toFixed(1)} m/s headwind for most of the route.`
          : tailShare > 0.45
            ? `A ${windMs.toFixed(1)} m/s tailwind gave you a nice push from behind.`
            : `Shifting crosswinds around ${windMs.toFixed(1)} m/s kept things interesting.`,
    gradeLine:
      sum.ele_gain_m >= 60
        ? `You climbed ${Math.round(sum.ele_gain_m)} m. Hills always make pace feel tougher.`
        : `Mostly flat course with ${Math.round(sum.ele_gain_m)} m of climbing.`,
    penaltyPct: paceAnalysis.penaltyPct,
    impactLabel: paceAnalysis.impactLabel,
    isCoolConditions: paceAnalysis.isCoolConditions,
    dominantWindLabel,
  };

  // Heart rate & pacing fade
  const half = Math.max(1, Math.floor(n / 2));
  let firstV = 0;
  let secondV = 0;
  for (let i = 0; i < n; i++) {
    if (i < half) firstV += segs[i].v_seg_ms;
    else secondV += segs[i].v_seg_ms;
  }
  const v1 = firstV / half;
  const v2 = secondV / Math.max(1, n - half);
  const paceFadePct = Number((((v1 - v2) / Math.max(0.1, v1)) * 100).toFixed(1));

  const hrPairs: Array<{ km: number; hr: number }> = [];
  let hr1Sum = 0;
  let hr1Cnt = 0;
  let hr2Sum = 0;
  let hr2Cnt = 0;
  let hrMin = Infinity;
  let hrMax = -Infinity;
  let peakHrKm = 0;
  for (let i = 0; i < geometry.segments.length; i++) {
    const s = geometry.segments[i];
    if (s.hr == null || !Number.isFinite(s.hr) || s.hr < 35) continue;
    const km = s.cumDistM / 1000;
    hrPairs.push({ km, hr: s.hr });
    if (s.hr < hrMin) hrMin = s.hr;
    if (s.hr > hrMax) {
      hrMax = s.hr;
      peakHrKm = km;
    }
    if (i < half) {
      hr1Sum += s.hr;
      hr1Cnt++;
    } else {
      hr2Sum += s.hr;
      hr2Cnt++;
    }
  }
  const hasHr = metrics.hasHr;
  const avgHr =
    hasHr && hrPairs.length > 0
      ? Math.round(hrPairs.reduce((acc, p) => acc + p.hr, 0) / hrPairs.length)
      : null;
  // Use the exact same smoothed HR peak index as the dashboard map
  if (hasHr && metrics.hrSmooth && metrics.hrSmooth[metrics.peakHrIdx] != null) {
    peakHrKm = (geometry.segments[metrics.peakHrIdx]?.cumDistM ?? 0) / 1000;
  }
  const hrDriftBpm =
    hasHr && hr1Cnt > 0 && hr2Cnt > 0
      ? Number((hr2Sum / hr2Cnt - hr1Sum / hr1Cnt).toFixed(1))
      : null;

  // Downsample curve points to ~64 smooth samples
  let curvePoints: HeartRateSummary["curvePoints"] = [];
  if (hasHr) {
    const targetPts = 64;
    const step = Math.max(1, Math.floor(hrPairs.length / targetPts));
    const span = Math.max(10, hrMax - hrMin);
    const sampled: Array<{ km: number; hr: number }> = [];
    for (let i = 0; i < hrPairs.length; i += step) sampled.push(hrPairs[i]);
    if (sampled[sampled.length - 1] !== hrPairs[hrPairs.length - 1]) {
      sampled.push(hrPairs[hrPairs.length - 1]);
    }
    const smoothVals = smoothSeriesMulti(
      sampled.map((p) => p.hr),
      1,
      2
    );
    curvePoints = sampled.map((p, idx) => ({
      km: Number(p.km.toFixed(2)),
      hr: Math.round(smoothVals[idx]),
      norm: Math.max(0.05, Math.min(0.95, (smoothVals[idx] - hrMin) / span)),
    }));
  }

  let verdict = "You kept your heart rate nice and steady the whole way.";
  if (!hasHr) {
    verdict = "No heart rate strap on this one, just pure pace, hills, and weather.";
  } else if (hrDriftBpm != null && hrDriftBpm >= 8) {
    verdict = `Your heart worked +${hrDriftBpm.toFixed(0)} bpm harder in the second half. Classic heat creep.`;
  } else if (avgHr != null && avgHr >= 168) {
    verdict = `You went deep today, holding an average of ${avgHr} bpm.`;
  } else if (avgHr != null && avgHr <= 142) {
    verdict = "Super relaxed effort. You stayed comfortable from start to finish.";
  }

  const hr: HeartRateSummary = {
    hasHr,
    avgHr,
    minHr: hasHr ? Math.round(hrMin) : null,
    maxHr: hasHr ? (metrics.peakHrBpm ?? Math.round(hrMax)) : null,
    peakHrKm: hasHr ? Number(peakHrKm.toFixed(1)) : null,
    hrDriftBpm,
    cadenceMean: sum.cadence_mean != null ? Math.round(sum.cadence_mean) : null,
    cadenceUnit: mode === "cycling" ? "rpm" : "spm",
    beatPeriodMs: avgHr ? Math.round(60000 / Math.max(45, Math.min(210, avgHr))) : 420,
    verdict,
    curvePoints,
  };

  // Defining stretch
  const deadzonePct = n > 0 ? Math.round((sum.deadzone_count / n) * 100) : 0;
  let definingStretch: DefiningStretchInfo;
  if (hotSpots && sum.peak_wbgt_c >= 24) {
    definingStretch = {
      title: "The hottest stretch",
      subtitle: hotSpots.hottest.detailLine,
      stat: hotSpots.hottest.primaryStat,
      startIdx: hotSpots.hottest.startIdx,
      endIdx: hotSpots.hottest.endIdx,
      midIdx: hotSpots.hottest.midIdx,
      kmRange: `${hotSpots.hottest.startKm.toFixed(1)}–${hotSpots.hottest.endKm.toFixed(1)} km`,
      colorMode: "effort",
      accentHex: "#ef4444",
    };
  } else {
    const pIdx = metrics.peakEffortIdx;
    const lo = Math.max(0, pIdx - Math.max(2, Math.floor(n * 0.06)));
    const hi = Math.min(n - 1, pIdx + Math.max(2, Math.floor(n * 0.06)));
    const segP = geometry.segments[pIdx];
    const startKm = (geometry.segments[lo]?.cumDistM ?? 0) / 1000;
    const endKm = (geometry.segments[hi]?.cumDistM ?? 0) / 1000;
    definingStretch = {
      title: "The hardest stretch",
      subtitle: segP
        ? `${formatPaceOrSpeedValue(segP.v_seg_ms, mode)} · felt like ${segP.wbgt_eff.toFixed(0)}°C`
        : "Your biggest push of the day",
      stat: segP ? formatPaceOrSpeedValue(segP.v_seg_ms, mode) : "Fastest split",
      startIdx: lo,
      endIdx: hi,
      midIdx: pIdx,
      kmRange: `${startKm.toFixed(1)}–${endKm.toFixed(1)} km`,
      colorMode: "effort",
      accentHex: "#f97316",
    };
  }

  // Deterministic Run Archetype (grounded runner voice, explicit air vs perceived temp)
  const isExtremeHeat = sum.mean_wbgt_c >= 26 || sum.peak_wbgt_c >= 29;
  let archetype: RunArchetype;
  if (isTrack) {
    archetype = {
      title: "Track Session",
      tagline: `Laps on the 400m oval, ${sum.ta_mean_c.toFixed(0)}°C air, ${sum.peak_wbgt_c.toFixed(1)}°C peak perceived.`,
      accentHex: "#f15007",
      isExtremeHeat,
    };
  } else if (isExtremeHeat && sum.mean_wbgt_c >= 27.5) {
    archetype = {
      title: "Heat Grind",
      tagline: `${sum.ta_mean_c.toFixed(0)}°C air, peaking at ${sum.peak_wbgt_c.toFixed(1)}°C perceived heat.`,
      accentHex: "#f15007",
      isExtremeHeat: true,
    };
  } else if (headShare >= 0.45 && windMs >= 4.0) {
    archetype = {
      title: "Headwind Tax",
      tagline: `Pushed into ${windMs.toFixed(1)} m/s headwind across most of the route.`,
      accentHex: "#38bdf8",
      isExtremeHeat,
    };
  } else if (tailShare >= 0.48 && windMs >= 3.5) {
    archetype = {
      title: "Tailwind Assist",
      tagline: `${windMs.toFixed(1)} m/s breeze at your back for most of the distance.`,
      accentHex: "#22d3ee",
      isExtremeHeat,
    };
  } else if (startHour <= 7.5) {
    archetype = {
      title: "Dawn Window",
      tagline: `Started early at ${sum.ta_mean_c.toFixed(0)}°C air before solar heat peaked.`,
      accentHex: "#c8f53b",
      isExtremeHeat: false,
    };
  } else if (sum.ele_gain_m >= 180) {
    archetype = {
      title: "Vertical Work",
      tagline: `${Math.round(sum.ele_gain_m)} m climbed across ${smartDist.main}.`,
      accentHex: "#facc15",
      isExtremeHeat,
    };
  } else if (paceFadePct <= -2.5) {
    archetype = {
      title: "Negative Split",
      tagline: `Closed faster than you opened in ${sum.ta_mean_c.toFixed(0)}°C air.`,
      accentHex: "#4ade80",
      isExtremeHeat,
    };
  } else if (sum.mean_wbgt_c >= 22) {
    archetype = {
      title: "Warm Effort",
      tagline: `${sum.ta_mean_c.toFixed(0)}°C air (${sum.mean_wbgt_c.toFixed(1)}°C mean perceived).`,
      accentHex: "#f15007",
      isExtremeHeat,
    };
  } else if (startHour >= 17.5) {
    archetype = {
      title: "Evening Miles",
      tagline: `Low sun, ${sum.ta_mean_c.toFixed(0)}°C air, clean finish.`,
      accentHex: "#fb923c",
      isExtremeHeat: false,
    };
  } else {
    archetype = {
      title: "Clean Conditions",
      tagline: `${sum.ta_mean_c.toFixed(0)}°C air and low thermal load.`,
      accentHex: "#f15007",
      isExtremeHeat: false,
    };
  }

  const fitness = buildFitnessDelta(
    acclimReport,
    dateIso,
    distanceKm,
    durationSec,
    avgHr,
    cleanTitle,
    activeStravaActivityId
  );
  const vo2 = buildVo2Summary(acclimReport, activeStravaActivityId, dateIso);
  const racePredictions = computeRacePredictions({
    acclimReport,
    mode,
    scope: "wrapped",
    activeRun: {
      simData,
      distanceM,
      durationSec,
      avgHr,
      dateIso,
      targetSpeedMs,
      activeStravaActivityId,
    },
  });
  const firstSeg = rawSegments[0] ?? segs[0];
  const routeHistory = computeRouteHistory({
    startLat: firstSeg?.lat ?? null,
    startLon: firstSeg?.lon ?? null,
    distanceKm,
    routeName: cleanTitle,
    dateIso,
    durationSec,
    clockSpeedMs: paceAnalysis.actualSpeedMs,
    coolSpeedMs: paceAnalysis.coolEquivalentSpeedMs,
    avgHr,
    wbgtC: sum.mean_wbgt_c,
    startHour,
    mode,
    acclimReport,
    activeStravaActivityId,
  });
  const discoveries = computeRunDiscoveries({
    simData,
    rawSegments,
    mode,
    isTrack,
    startHour,
    acclimReport,
    routeHistory,
    hrDriftBpm,
    paceFadePct,
  });
  const nextWindow = computeNextWindow(
    simData.matrix.rows,
    hourlyWeather,
    startHour,
    targetSpeedMs
  );

  const fluidLossL = Number(Math.max(0, sum.total_fluid_loss_l || 0).toFixed(1));
  const waterBottles = Number((fluidLossL / 0.5).toFixed(1));

  // Extract the exact 24-hour WBGT curve matching the active target speed row
  let hourlyWbgt24: number[] = [];
  if (simData.matrix.rows.length > 0) {
    let matchedRow = simData.matrix.rows[0];
    let bestDiff = Math.abs(matchedRow.speed_ms - targetSpeedMs);
    for (let i = 1; i < simData.matrix.rows.length; i++) {
      const diff = Math.abs(simData.matrix.rows[i].speed_ms - targetSpeedMs);
      if (diff < bestDiff) {
        bestDiff = diff;
        matchedRow = simData.matrix.rows[i];
      }
    }
    hourlyWbgt24 = matchedRow.wbgt_by_hour.slice(0, 24);
  }

  return {
    cleanTitle,
    distanceKm,
    distanceM,
    distanceLabel: smartDist.main,
    distanceNumberText: smartDist.numberText,
    distanceUnit: smartDist.unit,
    durationSec,
    eleGainM: Math.round(sum.ele_gain_m),
    isTrack,
    hasOverlap: geometry.hasOverlap,
    archetype,
    geometry,
    metrics,
    effort,
    hr,
    definingStretch,
    hotSpots,
    fitness,
    vo2,
    racePredictions,
    routeHistory,
    discoveries,
    nextWindow,
    windMeanMs: Number(sum.wind_10m_mean_ms.toFixed(1)),
    windFromDeg: Math.round(sum.wind_from_mean_deg),
    windCardinal: degToCardinal(sum.wind_from_mean_deg),
    airTempC: Number(sum.ta_mean_c.toFixed(0)),
    rhPct: Math.round(sum.rh_mean_pct),
    wbgtMeanC: Number(sum.mean_wbgt_c.toFixed(1)),
    wbgtPeakC: Number(sum.peak_wbgt_c.toFixed(1)),
    deadzonePct,
    paceFadePct,
    fluidLossL,
    waterBottles,
    hourlyWbgt24,
    windRegions: detectWindRegions(geometry.segments),
    trackAnalysis: computeTrackWorkoutSummary(geometry.segments, isTrack, distanceM, mode),
    elevation: computeElevationInsights(
      geometry.segments,
      sum.ele_gain_m,
      distanceM,
      durationSec,
      mode
    ),
  };
}
