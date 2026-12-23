import React, { useEffect, useMemo, useRef, useState } from "react";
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

interface ThermalMapViewportProps {
  simData: SimulateResponse | null;
  enrichData: EnrichResponse | null;
  mode?: DisciplineMode;
  isLoading: boolean;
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
      v_app_mean_ms: Number(lerp(sa.v_app_mean_ms, sb.v_app_mean_ms, t).toFixed(2)),
      mean_wbgt_c: Number(lerp(sa.mean_wbgt_c, sb.mean_wbgt_c, t).toFixed(2)),
      peak_wbgt_c: Number(lerp(sa.peak_wbgt_c, sb.peak_wbgt_c, t).toFixed(2)),
      deadzone_count: Math.round(lerp(sa.deadzone_count, sb.deadzone_count, t)),
    },
    segments,
  };
}

type BasemapChoice = "esri-dark" | "esri-satellite" | "osm-street" | "schematic";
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
  [0.0, "#1d4ed8"],
  [0.24, "#60a5fa"],
  [0.46, "#f8fafc"],
  [0.68, "#fb923c"],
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
  effortScore: number[];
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

function computeMapMetrics(segs: DisplaySegment[]): MapSegmentMetrics {
  const n = segs.length;
  if (n === 0) {
    return {
      hasHr: false,
      hasEffortVariation: false,
      hasPaceVariation: false,
      effortNorm: [],
      effortScore: [],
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
  const grade = smoothSeries(rawGrade, 1);
  const gradePct = grade.map((g) => Number((g * 100).toFixed(1)));

  // Speed & grade-adjusted metabolic cost (uphill adds significant effort even as speed drops)
  const rawSpeed = segs.map((s) => Math.max(0.6, Math.min(18, s.v_seg_ms)));
  const speed = smoothSeries(rawSpeed, 1);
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
  const aeroStats = normalizePercentile(smoothSeries(aeroRaw, 1), 0.08, 0.92, 3.0);

  // Heart rate channel (requires >=30% valid coverage)
  const validHrCount = segs.filter((s) => s.hr != null && s.hr >= 45 && s.hr <= 220).length;
  const hasHr = n >= 2 && validHrCount >= Math.max(2, Math.floor(n * 0.3));
  let hrNorm = new Array<number>(n).fill(0.45);
  let hrLowBpm = 130;
  let hrHighBpm = 175;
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
    const hrSmooth = smoothSeries(filledHr, 1);
    const hrStats = normalizePercentile(hrSmooth, 0.06, 0.94, 3.0);
    hrNorm = hrStats.norm;
    hrLowBpm = Math.round(hrStats.low);
    hrHighBpm = Math.round(hrStats.high);
    meanHrBpm = cntHr > 0 ? Math.round(sumHr / cntHr) : null;
  }

  // Combined Effort signal: HR (50%) + Grade-adjusted pace (35%) + Aero load (15%), or GAP (80%) + Aero (20%)
  const effortBlended = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    if (hasHr) {
      effortBlended[i] =
        0.5 * hrNorm[i] +
        0.35 * gapStats.norm[i] +
        0.15 * (aeroStats.hasVariation ? aeroStats.norm[i] : 0.45);
    } else {
      effortBlended[i] =
        0.8 * gapStats.norm[i] +
        0.2 * (aeroStats.hasVariation ? aeroStats.norm[i] : 0.45);
    }
  }
  const effortStats = normalizePercentile(smoothSeries(effortBlended, 1), 0.05, 0.95, 0.05);
  const effortNorm = effortStats.norm;
  const effortScore = effortNorm.map((v) => Math.round(10 + v * 88));

  return {
    hasHr,
    hasEffortVariation: effortStats.hasVariation,
    hasPaceVariation: paceStats.hasVariation,
    effortNorm,
    effortScore,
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

function buildRouteGeoJson(
  analysis: RouteGeometryAnalysis,
  colorMode: MapColorMode,
  splitActive: boolean,
  metrics: MapSegmentMetrics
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

  const minEle = Math.min(...segs.map((s) => s.ele));
  const ribbonFeatures: Array<GeoFeature<{ type: "Polygon"; coordinates: number[][][] }>> = [];
  const lineFeatures: Array<GeoFeature<{ type: "LineString"; coordinates: number[][] }>> = [];
  const deadzoneFeatures: Array<GeoFeature<{ type: "Point"; coordinates: number[] }>> = [];

  const isSplit = splitActive && analysis.hasOverlap;
  const halfWidthDeg = isSplit ? 0.000065 : 0.00012;

  const centerlineCoords = segs.map((s) => [s.lon, s.lat]);
  const arrowCoords = segs.map((s) => [s.visLon, s.visLat]);

  for (let i = 0; i < segs.length - 1; i++) {
    const a = segs[i];
    const b = segs[i + 1];
    const cosLat = Math.max(0.2, Math.cos((a.visLat * Math.PI) / 180));
    const dx = (b.visLon - a.visLon) * cosLat;
    const dy = b.visLat - a.visLat;
    const len = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / len) * (halfWidthDeg / cosLat);
    const ny = (dx / len) * halfWidthDeg;

    const baseM = Math.max(2, (a.ele - minEle) * 2.4 + 3);
    const normVal =
      colorMode === "effort"
        ? metrics.effortNorm[i] ?? 0.45
        : colorMode === "pace"
          ? metrics.paceNorm[i] ?? 0.45
          : colorMode === "hr"
            ? metrics.hrNorm[i] ?? 0.45
            : 0;
    const metricHeight =
      colorMode === "wind"
        ? Math.max(4, (6.5 - Math.min(6.0, a.v_app_ms)) * 9)
        : 4 + normVal * 38;
    const heightM = baseM + 10 + metricHeight;
    const color = segmentColorHex(a, colorMode, metrics, i);

    const props = {
      idx: i,
      color,
      baseM,
      heightM,
    };

    ribbonFeatures.push({
      type: "Feature",
      properties: props,
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [a.visLon - nx, a.visLat - ny],
            [a.visLon + nx, a.visLat + ny],
            [b.visLon + nx, b.visLat + ny],
            [b.visLon - nx, b.visLat - ny],
            [a.visLon - nx, a.visLat - ny],
          ],
        ],
      },
    });

    lineFeatures.push({
      type: "Feature",
      properties: props,
      geometry: {
        type: "LineString",
        coordinates: [
          [a.visLon, a.visLat],
          [b.visLon, b.visLat],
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
  }

  return {
    centerlineCollection: isSplit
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
    arrowCollection: {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          properties: {},
          geometry: { type: "LineString" as const, coordinates: arrowCoords },
        },
      ],
    },
    deadzoneCollection: { type: "FeatureCollection" as const, features: deadzoneFeatures },
  };
}

function buildInlineStyle(
  choice: Exclude<BasemapChoice, "schematic">,
  initialData: ReturnType<typeof buildRouteGeoJson>,
  isSplit: boolean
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
      paint: { "background-color": choice === "osm-street" ? "#e8e8e4" : "#181b20" },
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
  } else if (choice === "esri-satellite") {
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
  } else {
    sources.osmRaster = {
      type: "raster",
      tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
      tileSize: 256,
      maxzoom: 19,
    };
    baseLayers.push({
      id: "osm-raster-layer",
      type: "raster",
      source: "osmRaster",
      paint: {
        "raster-saturation": -0.35,
        "raster-contrast": 0.1,
      },
    });
  }

  baseLayers.push(
    {
      id: "thermal-centerline",
      type: "line",
      source: "thermal-centerline-src",
      paint: {
        "line-color": choice === "osm-street" ? "rgba(15, 15, 15, 0.45)" : "rgba(255, 255, 255, 0.35)",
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
        "line-width": isSplit ? 8.5 : 11.5,
        "line-opacity": 0.88,
      },
    },
    {
      id: "thermal-outline-halo",
      type: "line",
      source: "thermal-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": isSplit ? 6.2 : 7.5,
        "line-opacity": 0.45,
      },
    },
    {
      id: "thermal-line-core",
      type: "line",
      source: "thermal-line-src",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": isSplit ? 4.2 : 5.0,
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
        "fill-extrusion-opacity": 0.88,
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
    sources,
    layers: baseLayers,
  };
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
  drawCanvasArrows: boolean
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
  drawDot(pEnd, "#040301", "#ffffff");

  const showCalloutBoxes = typeof window === "undefined" || window.innerWidth >= 768;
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

    if (showCalloutBoxes) {
      const outMidIdx = Math.max(1, Math.min(tIdx - 1, Math.floor(tIdx * 0.45)));
      const retMidIdx = Math.max(
        tIdx + 1,
        Math.min(segs.length - 2, tIdx + Math.floor((segs.length - 1 - tIdx) * 0.55))
      );

      const drawLegCallout = (idx: number, prefix: string, windLabel: string) => {
        const a = projected[Math.max(0, idx - 1)];
        const b = projected[Math.min(projected.length - 1, idx + 1)];
        const p = projected[idx];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1;
        // Screen-space right-hand perpendicular shifts outward away from opposing lane
        const nx = -dy / len;
        const ny = dx / len;
        const lx = p.x + nx * 24;
        const ly = p.y + ny * 24;
        const isHotWind = windLabel === "TAILWIND";
        const accent = isHotWind ? "#f8521e" : windLabel === "HEADWIND" ? "#22d3ee" : "#e4daad";
        const displayWind =
          windLabel === "TAILWIND" ? "Tailwind" : windLabel === "HEADWIND" ? "Headwind" : "Crosswind";
        drawCanvasTag(
          ctx,
          lx,
          ly,
          `${prefix} · ${displayWind}`,
          accent,
          "rgba(4,3,1,0.9)",
          accent,
          width,
          height
        );
      };

      if (analysis.outboundStats) {
        drawLegCallout(outMidIdx, "▶ Going", analysis.outboundStats.dominantWind);
      }
      if (analysis.returnStats) {
        drawLegCallout(retMidIdx, "▶ Back", analysis.returnStats.dominantWind);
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
  const [colorMode, setColorMode] = useState<MapColorMode>("effort");
  const [splitLanes, setSplitLanes] = useState<boolean>(true);
  const [showWindFlow, setShowWindFlow] = useState<boolean>(false);
  const [mapBearing, setMapBearing] = useState<number>(-15);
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

  const applyMapHaloPulse = (map: MapLibreMap | null, pulse: RoutePulseState | null) => {
    if (!map || !map.getLayer("thermal-outline-halo")) return;
    const isSplit = splitLanesRef.current && analysisRef.current.hasOverlap;
    const baseW = isSplit ? 6.2 : 7.5;
    if (!pulse || pulse.intensity <= 0.01) {
      map.setPaintProperty("thermal-outline-halo", "line-width", baseW);
      map.setPaintProperty("thermal-outline-halo", "line-opacity", 0.45);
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
  const analysis = useMemo(
    () => analyzeRouteGeometry(rawSegments, splitLanes),
    [rawSegments, splitLanes]
  );
  const mapMetrics = useMemo(() => computeMapMetrics(analysis.segments), [analysis.segments]);

  // Fall back gracefully if a newly loaded route lacks HR data while viewing the HR layer
  useEffect(() => {
    if (colorMode === "hr" && !mapMetrics.hasHr) {
      setColorMode("effort");
    }
  }, [colorMode, mapMetrics.hasHr]);

  const analysisRef = useRef<RouteGeometryAnalysis>(analysis);
  analysisRef.current = analysis;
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

  const pushSegmentsToSources = (map: MapLibreMap) => {
    const curAnalysis = analysisRef.current;
    if (curAnalysis.segments.length < 2) return;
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
      mapMetricsRef.current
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

    if (!hasNativeLines) {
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
      ctx.lineWidth = curAnalysis.hasOverlap && splitLanesRef.current ? 7.5 : 9.5;
      ctx.beginPath();
      for (let i = 0; i < segs.length; i++) {
        const pt = map.project([segs[i].visLon, segs[i].visLat]);
        if (i === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      }
      ctx.stroke();

      // Color-graded route core
      ctx.lineWidth = curAnalysis.hasOverlap && splitLanesRef.current ? 3.8 : 4.6;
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

    drawRouteAnnotations(
      ctx,
      rect.width,
      rect.height,
      (lon, lat) => map.project([lon, lat]),
      curAnalysis,
      hoveredSegRef.current,
      !hasNativeArrows
    );
  };

  // Initialize MapLibre or switch inline styles
  useEffect(() => {
    if (basemap === "schematic") {
      if (mapRef.current) {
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
    const inlineStyle = buildInlineStyle(basemap, initialGeo, isSplit);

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
        pitch: 46,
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

      map.on("rotate", () => {
        setMapBearing(map.getBearing());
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
    const routeKey = `${segs.length}:${segs[0].lat.toFixed(4)}:${segs[segs.length - 1].lat.toFixed(4)}`;

    const map = mapRef.current;
    pushSegmentsToSources(map);

    // Adjust line width subtly when toggling split mode (preserve active pulse highlight if morphing)
    const isSplit = splitLanes && analysis.hasOverlap;
    if (map.getLayer("thermal-line-core")) {
      map.setPaintProperty("thermal-line-core", "line-width", isSplit ? 4.2 : 5.0);
      if (!transitionPulseRef.current) {
        map.setPaintProperty("thermal-outline-halo", "line-width", isSplit ? 6.2 : 7.5);
      }
      map.setPaintProperty("thermal-ground-shadow", "line-width", isSplit ? 8.5 : 11.5);
    }

    if (lastRouteKeyRef.current !== routeKey) {
      lastRouteKeyRef.current = routeKey;
      map.fitBounds(
        [
          [minLon, minLat],
          [maxLon, maxLat],
        ],
        { padding: 60, pitch: 46, bearing: -15, duration: 500, maxZoom: 15.5 }
      );
    }
    drawProjectedOverlay(map);
  }, [analysis, basemap, colorMode, splitLanes]);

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

          const { fromDeg, speedMs } = windMetaRef.current;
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
          const isLightMap = basemapRef.current === "osm-street";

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

          // Animated route progression pulse (START -> FINISH)
          const segs = analysisRef.current.segments;
          if (segs.length >= 2) {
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
      <div className="w-full max-w-[1080px] bg-[var(--black-carbon)] text-[var(--grey-paper)] flex flex-col min-h-0 sm:min-h-[540px]">
      <div className="px-3 py-2.5 sm:px-5 sm:py-3 border-b border-[var(--grey-dark)] flex items-center justify-between gap-2 font-mono-tech text-xs">
        <span className="font-bold whitespace-nowrap shrink-0">
          <span className="sm:hidden">Map</span>
          <span className="hidden sm:inline">Route Map</span>
        </span>
        <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar">
          {(
            [
              ["esri-dark", "Dark"],
              ["esri-satellite", "Satellite"],
              ["osm-street", "Street"],
              ["schematic", "2D Grid"],
            ] as Array<[BasemapChoice, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setBasemap(id)}
              className={`border px-2 py-1 text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
                basemap === id
                  ? "border-[var(--orange-safety)] bg-[var(--orange-safety)] text-[var(--black-ink)] font-bold"
                  : "border-[var(--grey-mid)] text-[var(--grey-paper)] hover:bg-[var(--grey-dark)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Sub-toolbar: Map Layer Coloring & Out-and-Back Lane Separation */}
      <div className="px-3.5 py-2 sm:px-5 border-b border-[var(--grey-dark)] bg-[#141414] flex items-center justify-between gap-2 overflow-x-auto no-scrollbar font-mono-tech text-[11px]">
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="hidden sm:inline text-[var(--grey-mid)] mr-1">Layer:</span>
          {(
            [
              ["effort", "Effort", "Effort"],
              ["pace", mode === "cycling" ? "Speed" : "Pace", mode === "cycling" ? "Speed (km/h)" : "Pace (/km)"],
              ...(mapMetrics.hasHr ? ([["hr", "HR", "Heart Rate (bpm)"]] as Array<[MapColorMode, string, string]>) : []),
              ["wind", "Wind", "Wind Relief (m/s)"],
            ] as Array<[MapColorMode, string, string]>
          ).map(([modeId, shortLabel, fullLabel]) => (
            <button
              key={modeId}
              type="button"
              onClick={() => {
                setColorMode(modeId);
                if (modeId === "wind") {
                  setShowWindFlow(true);
                }
              }}
              className={`border px-2 py-1 sm:py-0.5 text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
                colorMode === modeId
                  ? "border-[var(--white)] bg-[var(--white)] text-[var(--black-ink)] font-bold"
                  : "border-[var(--grey-dark)] text-[var(--grey-paper)] hover:border-[var(--grey-mid)]"
              }`}
            >
              <span className="sm:hidden">{shortLabel}</span>
              <span className="hidden sm:inline">{fullLabel}</span>
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => setShowWindFlow((v) => !v)}
            title="Toggle live directional wind streamlines on the map"
            className={`border px-2 sm:px-2.5 py-1 sm:py-0.5 text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
              showWindFlow
                ? "border-[#06b6d4] bg-[#06b6d4] text-[var(--black-ink)] font-bold"
                : "border-[var(--grey-dark)] text-[var(--grey-mid)] hover:text-[var(--white)]"
            }`}
          >
            <span className="sm:hidden">{showWindFlow ? "Flow On" : "Flow Off"}</span>
            <span className="hidden sm:inline">{showWindFlow ? "Wind Flow: On" : "Wind Flow: Off"}</span>
          </button>
          <button
            type="button"
            onClick={() => setSplitLanes((v) => !v)}
            title="Offset overlapping going and coming-back tracks into parallel lanes"
            className={`border px-2 sm:px-2.5 py-1 sm:py-0.5 text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
              splitLanes
                ? "border-[var(--orange-vivid)] bg-[var(--orange-vivid)] text-[var(--black-ink)] font-bold"
                : "border-[var(--grey-dark)] text-[var(--grey-mid)] hover:text-[var(--white)]"
            }`}
          >
            <span className="sm:hidden">{splitLanes ? "Split On" : "Split Off"}</span>
            <span className="hidden sm:inline">{splitLanes ? "Split Lanes: On" : "Split Lanes: Off"}</span>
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
            RH <strong className="text-[var(--orange-safety)]">{summary ? `${summary.rh_mean_pct}%` : "--"}</strong>
            <span className="hidden sm:inline">
              {" · "}
              Dew <strong className="text-[var(--orange-safety)]">{summary ? `${summary.td_mean_c}°C` : "--"}</strong>
            </span>
          </div>
          {colorMode === "wind" ? (
            <div className="bg-[#0f0f0f]/90 border border-[var(--grey-mid)] px-2 py-1 sm:px-2.5 flex items-center gap-1.5 sm:gap-2 tabular-nums">
              {summary && (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  className="shrink-0 sm:w-4 sm:h-4"
                  style={{
                    transform: `rotate(${
                      ((summary.wind_from_mean_deg + 180 - (basemap === "schematic" ? 0 : mapBearing)) % 360 +
                        360) %
                      360
                    }deg)`,
                  }}
                  aria-label={`Wind blowing toward ${Math.round((summary.wind_from_mean_deg + 180) % 360)} degrees`}
                >
                  <path d="M12 2L17 11H13.5V22H10.5V11H7L12 2Z" fill="#f8521e" />
                </svg>
              )}
              <span>
                <span className="hidden sm:inline">Wind from </span>
                <strong className="text-[var(--orange-safety)]">
                  {summary ? `${summary.wind_from_mean_deg}°` : "--"}
                </strong>{" "}
                →{" "}
                <strong className="text-[var(--white)]">
                  {summary ? `${Math.round((summary.wind_from_mean_deg + 180) % 360)}°` : "--"}
                </strong>
                <span className="hidden sm:inline">
                  {" · "}
                  Dead-zones: <strong className="text-[var(--orange-safety)]">{summary?.deadzone_count ?? 0} segs</strong>
                </span>
              </span>
            </div>
          ) : (
            <div className="bg-[#0f0f0f]/90 border border-[var(--grey-mid)] px-2 py-1 sm:px-2.5 tabular-nums">
              {mode === "cycling" ? "Avg " : "Pace "}
              <strong className="text-[var(--orange-safety)]">
                {mapMetrics.meanSpeedMs > 0
                  ? mode === "cycling"
                    ? `${(mapMetrics.meanSpeedMs * 3.6).toFixed(1)} km/h`
                    : `${formatPaceSec(1000 / mapMetrics.meanSpeedMs)}/km`
                  : "--"}
              </strong>
              {mapMetrics.meanHrBpm != null && (
                <>
                  {" · "}
                  HR <strong className="text-[var(--white)]">{mapMetrics.meanHrBpm} bpm</strong>
                </>
              )}
              {summary && summary.ele_gain_m > 0 && (
                <span className="hidden sm:inline">
                  {" · "}
                  Gain <strong className="text-[var(--white)]">+{Math.round(summary.ele_gain_m)} m</strong>
                </span>
              )}
            </div>
          )}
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
          const legLabel =
            seg.leg === "outbound"
              ? "Going"
              : seg.leg === "return"
                ? "Returning"
                : null;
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
              className="absolute z-20 pointer-events-none bg-[#040301]/95 text-[var(--white)] border px-3 py-2.5 sm:px-4 sm:py-3 min-w-[184px] sm:min-w-[232px] shadow-[4px_4px_0_rgba(4,3,1,0.7)] tabular-nums"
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
            className={`hidden sm:block absolute bottom-3.5 left-1/2 -translate-x-1/2 z-20 bg-[#040301]/95 border px-4 py-2.5 font-mono-tech text-xs text-[var(--white)] shadow-[4px_4px_0_rgba(4,3,1,0.75)] tabular-nums max-w-[calc(100%-24px)] ${
              colorMode === "wind" ? "border-[#38bdf8]" : "border-[var(--cream-tab)]"
            }`}
          >
            {previewPending ? (
              <div className="flex items-center gap-3 whitespace-nowrap">
                <span className="text-[#c9cac8]">
                  Showing <strong className="text-[var(--white)]">{formatHourClock(previewPending.fromHour)}</strong>
                  {summary
                    ? colorMode === "wind"
                      ? ` (${summary.v_app_mean_ms.toFixed(1)} m/s · ${summary.mean_wbgt_c.toFixed(1)} °C)`
                      : ` (${summary.mean_wbgt_c.toFixed(1)} °C)`
                    : ""}
                </span>
                <span className={colorMode === "wind" ? "text-[#38bdf8] font-bold" : "text-[var(--orange-vivid)] font-bold"}>
                  →
                </span>
                <span className={colorMode === "wind" ? "text-[#bae6fd] font-bold" : "text-[var(--cream-tab)] font-bold"}>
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
                  <span className={`font-bold ${colorMode === "wind" ? "text-[#bae6fd]" : "text-[var(--cream-tab)]"}`}>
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
                          className="ml-1 border border-[var(--grey-mid)] px-2 py-0.5 text-[11px] text-[var(--white)] hover:bg-[var(--white)] hover:text-[var(--black-ink)] cursor-pointer transition-colors"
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
          className={`sm:hidden border-t bg-[#0a0a0a] px-3 py-2 font-mono-tech text-[11px] text-[var(--white)] tabular-nums ${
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
                <strong className={colorMode === "wind" ? "text-[#bae6fd]" : "text-[var(--cream-tab)]"}>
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
                    <strong className={colorMode === "wind" ? "text-[#bae6fd]" : "text-[var(--cream-tab)]"}>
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
                        className="border border-[var(--grey-mid)] px-2.5 py-1 text-[11px] font-bold text-[var(--white)] hover:bg-[var(--white)] hover:text-[var(--black-ink)] cursor-pointer transition-colors"
                      >
                        Revert
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setBannerState(null)}
                      aria-label="Dismiss comparison"
                      className="border border-[var(--grey-dark)] px-2 py-1 text-[11px] text-[var(--grey-mid)] hover:text-[var(--white)] cursor-pointer"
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

      <div className="flex flex-wrap justify-between items-center gap-2 sm:gap-3 border-t border-[var(--grey-dark)] px-3.5 sm:px-5 py-2 sm:py-2.5 bg-[#0a0a0a] font-mono-tech text-[10px] sm:text-[11px]">
        {colorMode === "effort" && (
          <div className="flex items-center justify-between w-full gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="hidden sm:inline">Effort:</span>
              <span>Easy</span>
              <div
                className="w-[110px] sm:w-[170px] h-2.5 border border-[var(--grey-mid)]"
                style={{ background: stopsToCssGradient(EFFORT_STOPS) }}
              />
              <span>Peak</span>
            </div>
            <span className="hidden sm:inline text-[var(--grey-mid)]">
              {mapMetrics.hasHr ? "HR + grade-adjusted pace + wind" : "Grade-adjusted pace + wind"}
            </span>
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
            <span className="hidden sm:inline text-[var(--grey-mid)]">
              {mode === "cycling" ? "Slower → Faster" : "Slower → Faster (relative to run)"}
            </span>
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
            <span className="hidden sm:inline text-[var(--grey-mid)]">
              Low → Peak HR on this route
            </span>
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
