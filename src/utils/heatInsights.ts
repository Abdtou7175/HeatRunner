import type { DisciplineMode, SimulateResponse, SimulatedSegment } from "../types/telemetry";

export interface HeatPaceAnalysis {
  /** Percentage slowdown caused by heat + airflow deficit vs cool 12°C baseline */
  penaltyPct: number;
  /** Actual or target speed in m/s */
  actualSpeedMs: number;
  /** Equivalent speed on a cool 12°C morning for the same physiological effort */
  coolEquivalentSpeedMs: number;
  /** Recommended hot-day speed to keep effort equal to a normal cool-day run/ride */
  recommendedHotSpeedMs: number;
  /** Seconds per km difference (running) */
  deltaSecPerKm: number;
  /** Speed difference in km/h (cycling) */
  deltaKmh: number;
  /** Plain-English heat impact rating */
  impactLabel: "Optimal cool" | "Mild heat tax" | "Noticeable heat tax" | "Heavy heat tax";
  /** Plain-English 1-sentence explanation for casual athletes */
  headlineSummary: string;
  /** Whether conditions are cool enough that no slowdown is needed */
  isCoolConditions: boolean;
}

export type HotSpotKind = "heat" | "wind" | "still";

export interface RouteHotSpot {
  kind: HotSpotKind;
  title: string;
  startIdx: number;
  endIdx: number;
  midIdx: number;
  startKm: number;
  endKm: number;
  primaryStat: string;
  detailLine: string;
}

export interface RouteHotSpotsResult {
  windowMeters: number;
  hottest: RouteHotSpot;
  breeziest: RouteHotSpot;
  stillest: RouteHotSpot;
}

export interface ReplayHighlightRange {
  startIdx: number;
  endIdx: number;
  kind: HotSpotKind;
}

export function formatPaceOrSpeedValue(speedMs: number, mode: DisciplineMode): string {
  const safeSpeed = Math.max(0.5, speedMs);
  if (mode === "cycling") {
    return `${(safeSpeed * 3.6).toFixed(1)} km/h`;
  }
  const secPerKm = Math.round(1000 / safeSpeed);
  const mins = Math.floor(secPerKm / 60);
  const secs = secPerKm % 60;
  return `${mins}:${String(secs).padStart(2, "0")} /km`;
}

export function formatElapsedTime(totalSec: number): string {
  const safe = Math.max(0, Math.round(totalSec));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/**
 * Estimates heat-adjusted pace/speed equivalents relative to a cool 12°C perceived baseline.
 * Grounded in endurance thermal slowdown curves (Ely et al. marathon/endurance heat curves),
 * scaled cleanly for running and cycling with airflow deficit adjustment.
 */
export function computeHeatPaceAnalysis(
  summary: SimulateResponse["summary"],
  actualSpeedMs: number,
  mode: DisciplineMode
): HeatPaceAnalysis {
  const safeActual = Math.max(0.8, Math.min(18.0, actualSpeedMs));
  const wbgt = summary.mean_wbgt_c;
  const baselineC = 12.0;
  const excessC = Math.max(0, wbgt - baselineC);

  // Cycling carries stronger self-generated airflow so thermal slowdown per °C is slightly softer
  const baseRate = mode === "cycling" ? 0.0034 : 0.0046;
  const quadRate = mode === "cycling" ? 0.00011 : 0.00018;

  // Humidity & still-air penalty when convective cooling drops below running speed
  const dewBonus = summary.td_mean_c > 18 ? (summary.td_mean_c - 18) * 0.0014 : 0;
  const airflowRatio = summary.v_app_mean_ms / Math.max(1.2, safeActual);
  const stillAirBonus =
    excessC > 3 && airflowRatio < 0.85 ? (0.85 - airflowRatio) * 0.018 : 0;

  const rawPenalty =
    excessC <= 1.0
      ? 0
      : Math.min(0.24, excessC * baseRate + excessC * excessC * quadRate + dewBonus + stillAirBonus);

  const penaltyPct = Number((rawPenalty * 100).toFixed(1));
  const isCoolConditions = penaltyPct < 0.8;

  // Equivalent cool-day speed (faster for the same effort) & recommended hot-day speed (slower to keep effort steady)
  const coolEquivalentSpeedMs = Number(
    Math.min(18.0, safeActual * (1 + rawPenalty)).toFixed(3)
  );
  const recommendedHotSpeedMs = Number(
    Math.max(0.8, safeActual / (1 + rawPenalty)).toFixed(3)
  );

  const actualSecPerKm = 1000 / safeActual;
  const coolSecPerKm = 1000 / coolEquivalentSpeedMs;
  const deltaSecPerKm = Math.max(0, Math.round(actualSecPerKm - coolSecPerKm));
  const deltaKmh = Number(((coolEquivalentSpeedMs - safeActual) * 3.6).toFixed(1));

  let impactLabel: HeatPaceAnalysis["impactLabel"] = "Optimal cool";
  if (penaltyPct >= 8.0) impactLabel = "Heavy heat tax";
  else if (penaltyPct >= 3.5) impactLabel = "Noticeable heat tax";
  else if (penaltyPct >= 0.8) impactLabel = "Mild heat tax";

  let headlineSummary: string;
  if (isCoolConditions) {
    headlineSummary = `At ${wbgt.toFixed(1)} °C perceived, conditions are near ideal cool weather with minimal heat slowdown.`;
  } else if (mode === "cycling") {
    headlineSummary = `Holding ${(safeActual * 3.6).toFixed(1)} km/h in ${wbgt.toFixed(1)} °C perceived feels like ${(coolEquivalentSpeedMs * 3.6).toFixed(1)} km/h (+${deltaKmh.toFixed(1)} km/h effort) on a cool 12 °C morning.`;
  } else {
    headlineSummary = `Running ${formatPaceOrSpeedValue(safeActual, "running")} in ${wbgt.toFixed(1)} °C perceived equals a ${formatPaceOrSpeedValue(coolEquivalentSpeedMs, "running")} effort (${deltaSecPerKm} sec/km faster) on a cool 12 °C day.`;
  }

  return {
    penaltyPct,
    actualSpeedMs: safeActual,
    coolEquivalentSpeedMs,
    recommendedHotSpeedMs,
    deltaSecPerKm,
    deltaKmh,
    impactLabel,
    headlineSummary,
    isCoolConditions,
  };
}

/**
 * Scans simulated 50m route segments using a rolling 500m window (adapting smoothly on short routes)
 * to identify the hottest stretch, best wind-relief stretch, and calmest still-air trap.
 */
export function detectRouteHotSpots(
  segments: SimulatedSegment[]
): RouteHotSpotsResult | null {
  const n = segments.length;
  if (n < 4) return null;

  const segStepM =
    segments.reduce((acc, s) => acc + (s.dist_m && s.dist_m > 0 ? s.dist_m : 50), 0) / n;
  const totalDistM = segStepM * n;
  const targetWindowM = Math.min(500, Math.max(100, totalDistM * 0.2));
  const windowSegs = Math.min(n, Math.max(2, Math.round(targetWindowM / Math.max(1, segStepM))));
  const windowMeters = Math.round(windowSegs * segStepM);

  let hottestStart = 0;
  let hottestAvg = -Infinity;

  let breeziestStart = 0;
  let breeziestAvg = -Infinity;

  let stillestStart = 0;
  let stillestAvg = Infinity;

  for (let i = 0; i <= n - windowSegs; i++) {
    let sumWbgt = 0;
    let sumVapp = 0;
    for (let j = i; j < i + windowSegs; j++) {
      sumWbgt += segments[j].wbgt_eff;
      sumVapp += segments[j].v_app_ms;
    }
    const avgWbgt = sumWbgt / windowSegs;
    const avgVapp = sumVapp / windowSegs;

    if (avgWbgt > hottestAvg) {
      hottestAvg = avgWbgt;
      hottestStart = i;
    }
    if (avgVapp > breeziestAvg) {
      breeziestAvg = avgVapp;
      breeziestStart = i;
    }
    if (avgVapp < stillestAvg) {
      stillestAvg = avgVapp;
      stillestStart = i;
    }
  }

  const makeSpot = (
    kind: HotSpotKind,
    title: string,
    startIdx: number,
    primaryStat: string,
    detailLine: string
  ): RouteHotSpot => {
    const endIdx = Math.min(n - 1, startIdx + windowSegs - 1);
    const midIdx = Math.round((startIdx + endIdx) / 2);
    return {
      kind,
      title,
      startIdx,
      endIdx,
      midIdx,
      startKm: Number(((startIdx * segStepM) / 1000).toFixed(2)),
      endKm: Number((((endIdx + 1) * segStepM) / 1000).toFixed(2)),
      primaryStat,
      detailLine,
    };
  };

  const hotMid = segments[Math.min(n - 1, hottestStart + Math.floor(windowSegs / 2))];
  const breezeMid = segments[Math.min(n - 1, breeziestStart + Math.floor(windowSegs / 2))];
  const stillMid = segments[Math.min(n - 1, stillestStart + Math.floor(windowSegs / 2))];

  const hottest = makeSpot(
    "heat",
    "Toughest heat stretch",
    hottestStart,
    `${hottestAvg.toFixed(1)} °C perceived`,
    `${hotMid.ta_c.toFixed(0)}°C air · ${hotMid.v_app_ms.toFixed(1)} m/s airflow`
  );

  const breeziest = makeSpot(
    "wind",
    "Best wind-relief stretch",
    breeziestStart,
    `${breeziestAvg.toFixed(1)} m/s airflow`,
    `${breezeMid.wbgt_eff.toFixed(1)} °C perceived · strongest cooling breeze`
  );

  const stillest = makeSpot(
    "still",
    "Lowest airflow stretch",
    stillestStart,
    `${stillestAvg.toFixed(1)} m/s airflow`,
    stillestAvg < 1.1
      ? `${stillMid.wbgt_eff.toFixed(1)} °C perceived · tailwind matches pace`
      : `${stillMid.wbgt_eff.toFixed(1)} °C perceived · mildest breeze on route`
  );

  return { windowMeters, hottest, breeziest, stillest };
}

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

/**
 * Shared Wind Relief & Perceived Temp color mapper matching ThermalMapViewport.tsx
 * so Replay Track and Shareable PNG Cards stay 100% visually consistent with the main map.
 */
export function getRouteSegmentColor(
  seg: {
    deadzone: boolean;
    v_app_ms: number;
    v_seg_ms: number;
    wind_10m_ms: number;
    wbgt_eff: number;
    windAlign: number;
  },
  colorMode: "wind" | "wbgt"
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
  return interpolateStops(seg.wbgt_eff, [
    [17.5, "#9ca3af"],
    [21.5, "#e4daad"],
    [25.5, "#f59e0b"],
    [29.0, "#f15007"],
    [33.0, "#8e1b00"],
  ]);
}
