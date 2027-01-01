import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Map as MapLibreMap,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { DisciplineMode } from "../../types/telemetry";
import {
  applyUnrollGeometry,
  type DisplaySegment,
  type RouteGeometryAnalysis,
} from "../../utils/routeGeometry";
import {
  EFFORT_STOPS,
  HR_STOPS,
  PACE_STOPS,
  WIND_STOPS,
  interpolateStops,
  type WrappedSegmentMetrics,
} from "../../utils/wrappedInsights";

setWorkerUrl(maplibreWorkerUrl);

export type ReplayLayerMode = "effort" | "pace" | "hr" | "wind";

interface GeoFeature<G> {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry: G;
}

type GeoDataArg = Parameters<GeoJSONSource["setData"]>[0];

const EMPTY_FC = {
  type: "FeatureCollection" as const,
  features: [] as Array<GeoFeature<{ type: "Point"; coordinates: number[] }>>,
};

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function shortestAngleDiffDeg(fromDeg: number, toDeg: number): number {
  return ((((toDeg - fromDeg) % 360) + 540) % 360) - 180;
}

function lerpAngleDeg(fromDeg: number, toDeg: number, t: number): number {
  return fromDeg + shortestAngleDiffDeg(fromDeg, toDeg) * t;
}

function smoothSeries(vals: number[], radius = 2): number[] {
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
  return maxEle - minEle >= 45 || cumGain >= 85;
}

function formatPaceSec(secKm: number): string {
  const s = Math.round(secKm);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function segmentColorHex(
  seg: DisplaySegment,
  colorMode: ReplayLayerMode,
  metrics: WrappedSegmentMetrics,
  posIdx: number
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
    return interpolateStops(reliefNorm, WIND_STOPS);
  }

  let norm = 0.45;
  let stops = EFFORT_STOPS;
  if (colorMode === "effort") {
    norm = metrics.effortNorm[posIdx] ?? 0.45;
    stops = EFFORT_STOPS;
  } else if (colorMode === "pace") {
    norm = metrics.paceNorm[posIdx] ?? 0.45;
    stops = PACE_STOPS;
  } else if (colorMode === "hr") {
    norm = metrics.hrNorm[posIdx] ?? 0.45;
    stops = HR_STOPS;
  }
  return interpolateStops(norm, stops);
}

function computeMetricHeightForMode(
  seg: DisplaySegment,
  colorMode: ReplayLayerMode,
  metrics: WrappedSegmentMetrics,
  idx: number
): number {
  if (colorMode === "wind") {
    return Math.max(14, (6.5 - Math.min(6.0, seg.v_app_ms)) * 15);
  }
  if (colorMode === "effort") {
    const e = Math.max(0, Math.min(1, metrics.effortNorm[idx] ?? 0.45));
    return 12 + Math.pow(e, 1.55) * 102;
  }
  const normVal =
    colorMode === "pace" ? metrics.paceNorm[idx] ?? 0.45 : metrics.hrNorm[idx] ?? 0.45;
  return 16 + normVal * 78;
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
  colorMode: ReplayLayerMode,
  metrics: WrappedSegmentMetrics,
  replayProgressIdx?: number | null
) {
  const segs = analysis.segments;
  if (segs.length < 2) {
    return {
      centerlineCollection: EMPTY_FC,
      ribbonCollection: EMPTY_FC,
      lineCollection: EMPTY_FC,
      arrowCollection: EMPTY_FC,
    };
  }

  const ribbonFeatures: Array<GeoFeature<{ type: "Polygon"; coordinates: number[][][] }>> = [];
  const lineFeatures: Array<GeoFeature<{ type: "LineString"; coordinates: number[][] }>> = [];

  const isUnrolled = Boolean(analysis.isUnrolled);
  const unrollRatio = analysis.unrollSpanRatio ?? 1;
  const isSplit = !isUnrolled && analysis.hasOverlap;
  const halfWidthDeg = isUnrolled
    ? 0.000148 * Math.min(2.2, Math.max(1.0, unrollRatio * 0.55))
    : !isSplit
      ? 0.000148
      : analysis.maxPassCount >= 4
        ? 0.000042
        : analysis.maxPassCount >= 3
          ? 0.00005
          : 0.000066;

  const replayIdx =
    replayProgressIdx != null
      ? Math.max(0, Math.min(segs.length - 1, replayProgressIdx))
      : null;
  const maxSegIdx =
    replayIdx != null ? Math.min(segs.length - 2, Math.floor(replayIdx)) : segs.length - 2;
  const tipFrac = replayIdx != null ? replayIdx - Math.floor(replayIdx) : 1;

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

  // Exact Dashboard multi-pass ribbon height smoothing for sculptural 3D walls
  const heightSmoothRadius = Math.min(9, Math.max(5, Math.floor(segs.length / 16)));
  const rawMetricHeights = segs.map((s, idx) =>
    computeMetricHeightForMode(s, colorMode, metrics, idx)
  );
  const smoothedMetricHeights = smoothSeriesMulti(rawMetricHeights, heightSmoothRadius, 2);

  const emitCount =
    replayIdx != null ? Math.min(segs.length - 2, Math.floor(replayIdx)) : segs.length - 2;
  const includePartialTip =
    replayIdx != null && emitCount < segs.length - 1 && tipFrac > 0.02;

  const pushSeg = (i: number, bLon: number, bLat: number) => {
    const a = segs[i];
    const cosLat = Math.max(0.2, Math.cos((a.visLat * Math.PI) / 180));
    const dx = (bLon - a.visLon) * cosLat;
    const dy = bLat - a.visLat;
    const len = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / len) * (halfWidthDeg / cosLat);
    const ny = (dx / len) * halfWidthDeg;

    const overlapW = isSplit ? Math.max(0, Math.min(1, a.overlapWeight)) : 0;
    const splitHeightMul = 1 - 0.18 * overlapW;
    const basePad = lerp(18, 13, overlapW);
    const metricHeight =
      smoothedMetricHeights[i] ?? computeMetricHeightForMode(a, colorMode, metrics, i);
    const color = segmentColorHex(a, colorMode, metrics, i);
    const unrollHeightMul = isUnrolled
      ? Math.min(2.1, Math.max(1.0, Math.sqrt(unrollRatio) * 0.85))
      : 1.0;
    const heightM = (basePad + metricHeight) * splitHeightMul * unrollHeightMul;

    const props = { idx: i, color, baseM: 0, heightM };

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
  };
}

function buildDashboardDarkStyle(
  initialData: ReturnType<typeof buildRouteGeoJson>,
  isSplit: boolean,
  enableTerrain: boolean
): StyleSpecification {
  const sources: StyleSpecification["sources"] = {
    esriDarkBase: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    },
    esriDarkRef: {
      type: "raster",
      tiles: [
        "https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}",
      ],
      tileSize: 256,
      maxzoom: 16,
    },
    terrainDem: {
      type: "raster-dem",
      tiles: ["https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"],
      tileSize: 256,
      encoding: "terrarium",
      maxzoom: 12,
    },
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
  };

  const layers: StyleSpecification["layers"] = [
    {
      id: "canvas-bg",
      type: "background",
      paint: { "background-color": "#181b20" },
    },
    { id: "esri-dark-base", type: "raster", source: "esriDarkBase" },
    {
      id: "esri-dark-ref",
      type: "raster",
      source: "esriDarkRef",
      paint: { "raster-opacity": 0.9 },
    },
    {
      id: "terrain-hillshade",
      type: "hillshade",
      source: "terrainDem",
      layout: { visibility: enableTerrain ? "visible" : "none" },
      paint: {
        "hillshade-exaggeration": 0.26,
        "hillshade-shadow-color": "#05070a",
        "hillshade-highlight-color": "#606c7d",
        "hillshade-accent-color": "#1e2430",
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
  ];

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
    layers,
  };
}

interface ReplayHighlight {
  id: string;
  idx: number;
  mapTitle: string;
  mapSub: string;
  layer: ReplayLayerMode;
  pauseMs: number;
  accent: string;
}

function buildRecapHighlights(
  analysis: RouteGeometryAnalysis,
  metrics: WrappedSegmentMetrics,
  mode: DisciplineMode,
  eleGainM: number,
  windMeanMs: number
): ReplayHighlight[] {
  const segs = analysis.segments;
  const n = segs.length;
  if (n < 4) return [];

  const fmtPace = (vMs: number) =>
    mode === "cycling"
      ? `${(vMs * 3.6).toFixed(1)} km/h`
      : `${formatPaceSec(1000 / Math.max(0.5, vMs))}/km`;

  const totalKm = (analysis.totalDistM / 1000).toFixed(1);
  const meanV =
    segs.reduce((acc, s) => acc + (s.v_seg_ms || 3), 0) / Math.max(1, n);

  const highlights: ReplayHighlight[] = [
    {
      id: "start",
      idx: 0,
      mapTitle: `START · ${totalKm} km`,
      mapSub: `Avg ${fmtPace(meanV)}`,
      layer: "effort",
      pauseMs: 850,
      accent: "#f8521e",
    },
  ];

  const minGap = Math.max(4, Math.floor(n * 0.14));
  const usedIndices: number[] = [0];
  const canPlace = (idx: number) =>
    idx > 1 && idx < n - 2 && usedIndices.every((u) => Math.abs(u - idx) >= minGap);

  // Peak Effort (always top priority)
  const peakEffIdx = metrics.peakEffortIdx;
  if (peakEffIdx > 1 && peakEffIdx < n - 2) {
    const s = segs[peakEffIdx];
    const km = (s.cumDistM / 1000).toFixed(1);
    const score = metrics.effortScore[peakEffIdx] ?? 95;
    highlights.push({
      id: "peak-effort",
      idx: peakEffIdx,
      mapTitle: `PEAK EFFORT · ${score}/100`,
      mapSub: `km ${km} · ${fmtPace(s.v_seg_ms)}${s.hr != null ? ` · ${Math.round(s.hr)} bpm` : ""}`,
      layer: "effort",
      pauseMs: 1550,
      accent: "#ef4444",
    });
    usedIndices.push(peakEffIdx);
  }

  // Peak Pace / Top Speed (if spaced from peak effort)
  const peakPaceIdx = metrics.peakPaceIdx;
  if (canPlace(peakPaceIdx)) {
    const s = segs[peakPaceIdx];
    const km = (s.cumDistM / 1000).toFixed(1);
    highlights.push({
      id: "fastest",
      idx: peakPaceIdx,
      mapTitle: `${mode === "cycling" ? "TOP SPEED" : "PEAK PACE"} · ${fmtPace(s.v_seg_ms)}`,
      mapSub: `km ${km}${s.hr != null ? ` · ${Math.round(s.hr)} bpm` : ""}`,
      layer: "pace",
      pauseMs: 1450,
      accent: "#f97316",
    });
    usedIndices.push(peakPaceIdx);
  }

  // Peak HR (if HR available & spaced)
  if (metrics.hasHr && metrics.peakHrBpm != null && canPlace(metrics.peakHrIdx)) {
    const s = segs[metrics.peakHrIdx];
    const km = (s.cumDistM / 1000).toFixed(1);
    highlights.push({
      id: "peak-hr",
      idx: metrics.peakHrIdx,
      mapTitle: `PEAK HR · ${metrics.peakHrBpm} bpm`,
      mapSub: `km ${km} · ${fmtPace(s.v_seg_ms)}`,
      layer: "hr",
      pauseMs: 1450,
      accent: "#fb7185",
    });
    usedIndices.push(metrics.peakHrIdx);
  }

  // Turnaround (if out-and-back and spaced)
  if (
    analysis.isOutAndBack &&
    analysis.turnaroundIdx != null &&
    canPlace(analysis.turnaroundIdx)
  ) {
    const tIdx = analysis.turnaroundIdx;
    const km = (segs[tIdx].cumDistM / 1000).toFixed(1);
    const useWind = windMeanMs >= 1.8;
    highlights.push({
      id: "turnaround",
      idx: tIdx,
      mapTitle: `180° TURN · km ${km}`,
      mapSub: useWind ? "Wind direction flip" : "Halfway turnaround",
      layer: useWind ? "wind" : "effort",
      pauseMs: 1400,
      accent: useWind ? "#38bdf8" : "#f8521e",
    });
    usedIndices.push(tIdx);
  }

  // Keep max 2 mid-run pauses so the recap feels snappy while keeping full POI list for unroll showcase
  const mids = highlights.slice(1).sort((a, b) => a.idx - b.idx);
  const activeMids = mids.slice(0, 2);

  const isMountainFinish = eleGainM >= 120;
  const finishHl: ReplayHighlight = {
    id: "finish",
    idx: n - 1,
    mapTitle: `FINISH · ${totalKm} km`,
    mapSub: eleGainM > 0 ? `+${Math.round(eleGainM)} m elevation` : "Run complete",
    layer: "effort",
    pauseMs: isMountainFinish ? 1650 : 1200,
    accent: "#f8521e",
  };

  return [highlights[0], ...activeMids, finishHl];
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
  const pStart = project(segs[0].visLon, segs[0].visLat);
  ctx.beginPath();
  ctx.arc(pStart.x, pStart.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = "#040301";
  ctx.stroke();

  const curLon = lerp(segs[i0].visLon, segs[i1].visLon, frac);
  const curLat = lerp(segs[i0].visLat, segs[i1].visLat, frac);
  const curPt = project(curLon, curLat);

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

  const enterT = easeOutCubic(Math.min(1, progress / 0.18));
  const exitT = progress > 0.86 ? Math.max(0, 1 - (progress - 0.86) / 0.14) : 1;
  const alpha = enterT * exitT;
  if (alpha <= 0.02) return;

  ctx.save();
  ctx.globalAlpha = alpha;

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

  ctx.font = '700 11px "JetBrains Mono", ui-monospace, monospace';
  const titleW = ctx.measureText(hl.mapTitle).width;
  ctx.font = '500 10px "JetBrains Mono", ui-monospace, monospace';
  const subW = ctx.measureText(hl.mapSub).width;
  const padX = 10;
  const cardW = Math.ceil(Math.max(titleW, subW) + padX * 2);
  const cardH = 38;

  const stemLen = 46 * enterT;
  let cardX = pt.x - cardW * 0.5;
  let cardY = pt.y - stemLen - cardH;
  cardX = Math.max(12, Math.min(width - cardW - 12, cardX));
  cardY = Math.max(76, Math.min(height - cardH - 195, cardY));

  const stemEndX = Math.max(cardX + 10, Math.min(cardX + cardW - 10, pt.x));
  const stemEndY = cardY + cardH;

  ctx.beginPath();
  ctx.moveTo(pt.x, pt.y);
  ctx.lineTo(stemEndX, stemEndY);
  ctx.strokeStyle = hl.accent;
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = hl.accent;
  ctx.fill();
  ctx.lineWidth = 1.8;
  ctx.strokeStyle = "#ffffff";
  ctx.stroke();

  ctx.fillStyle = "rgba(4, 3, 1, 0.72)";
  ctx.fillRect(cardX + 3, cardY + 3, cardW, cardH);

  ctx.fillStyle = "rgba(8, 8, 9, 0.94)";
  ctx.fillRect(cardX, cardY, cardW, cardH);
  ctx.strokeStyle = hl.accent;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(cardX + 0.5, cardY + 0.5, cardW - 1, cardH - 1);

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

export interface Dashboard3DRunReplayProps {
  geometry: RouteGeometryAnalysis;
  metrics: WrappedSegmentMetrics;
  mode: DisciplineMode;
  eleGainM: number;
  windMeanMs: number;
  paused: boolean;
  onProgress?: (frac: number) => void;
  onUnrollChange?: (unrolled: boolean) => void;
  onLayerChange?: (layer: ReplayLayerMode) => void;
}

/**
 * Exact 1:1 port of the Dashboard 3D Run replay engine from ThermalMapViewport.tsx:
 * 3/4 side-profile tracking camera (68 deg offset, 65 deg pitch), smooth fractional
 * partial-tip 3D extrusion ribbon, dashed ghost centerline, 60fps pulsing runner beacon,
 * mountain terrain occlusion avoidance, radar-ring POI highlights, and smooth staggered
 * Start -> Finish unroll morph with spaced POI cards at the end.
 */
export const Dashboard3DRunReplay: React.FC<Dashboard3DRunReplayProps> = ({
  geometry,
  metrics,
  mode,
  eleGainM,
  windMeanMs,
  paused,
  onProgress,
  onUnrollChange,
  onLayerChange,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [styleReady, setStyleReady] = useState(false);

  const unrolledGeometry = useMemo(() => {
    try {
      return applyUnrollGeometry(geometry, true);
    } catch {
      return null;
    }
  }, [geometry]);

  const highlights = useMemo(
    () => buildRecapHighlights(geometry, metrics, mode, eleGainM, windMeanMs),
    [geometry, metrics, mode, eleGainM, windMeanMs]
  );

  // Build full candidate pool for unrolled showcase cards (Peak Effort, Peak Pace, Peak HR, Turnaround)
  const showcasePois = useMemo(() => {
    const segCount = geometry.segments.length;
    const priority = ["peak-effort", "fastest", "peak-hr", "turnaround"];
    const candidates = highlights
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
      if (selected.length >= 3) break;
      if (h.idx < minEdgeGap || h.idx > segCount - 1 - minEdgeGap) continue;
      if (selected.some((s) => Math.abs(s.idx - h.idx) < minPoiGap)) continue;
      selected.push(h);
    }
    selected.sort((a, b) => a.idx - b.idx);
    return selected;
  }, [geometry.segments.length, highlights]);

  const analysisRef = useRef<RouteGeometryAnalysis>(geometry);
  const colorModeRef = useRef<ReplayLayerMode>("effort");
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const onProgressRef = useRef(onProgress);
  onProgressRef.current = onProgress;
  const onUnrollChangeRef = useRef(onUnrollChange);
  onUnrollChangeRef.current = onUnrollChange;
  const onLayerChangeRef = useRef(onLayerChange);
  onLayerChangeRef.current = onLayerChange;

  const replayRef = useRef({
    active: true,
    progressIdx: 0,
    activeHighlightIdx: -1,
    pauseElapsedMs: 0,
    triggeredIds: new Set<string>(),
    camLon: 0,
    camLat: 0,
    camBearing: -15,
    orbitStartBearing: -15,
    camInitialized: false,
    lastGeoPushTs: 0,
    isProgrammaticMove: false,
    userFreeLook: false,
    userInteracting: false,
    userFreeLookUntilMs: 0,
  });

  const showcaseRef = useRef<{
    startTs: number;
    pois: ReplayHighlight[];
    rafId: number;
  } | null>(null);

  const unrollMorphRafRef = useRef<number>(0);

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
        const score = blockedPenalty + prefDist * 0.8 + curDist * 1.15;
        if (score < bestScore) {
          bestScore = score;
          bestBearing = cand;
          bestOcc = occ;
        }
      }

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

  const pushSources = useCallback(
    (map: MapLibreMap) => {
      const replayIdx = replayRef.current.active ? replayRef.current.progressIdx : null;
      const geo = buildRouteGeoJson(analysisRef.current, colorModeRef.current, metrics, replayIdx);
      try {
        (map.getSource("thermal-centerline-src") as GeoJSONSource | undefined)?.setData(
          geo.centerlineCollection as GeoDataArg
        );
        (map.getSource("thermal-line-src") as GeoJSONSource | undefined)?.setData(
          geo.lineCollection as GeoDataArg
        );
        (map.getSource("thermal-ribbon-src") as GeoJSONSource | undefined)?.setData(
          geo.ribbonCollection as GeoDataArg
        );
        (map.getSource("thermal-arrow-src") as GeoJSONSource | undefined)?.setData(
          geo.arrowCollection as GeoDataArg
        );
      } catch {
        // ignore updates during unmount
      }
    },
    [metrics]
  );

  const drawProjectedOverlay = useCallback(
    (map: MapLibreMap) => {
      const canvas = overlayCanvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dpr = Math.min(2, window.devicePixelRatio || 1);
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

      const curAnalysis = analysisRef.current;
      const project = (lon: number, lat: number) => map.project([lon, lat]);
      const nowMs = performance.now();

      if (replayRef.current.active) {
        drawReplayProgressOverlay(ctx, project, curAnalysis, replayRef.current.progressIdx, nowMs);
        const activeHl =
          replayRef.current.activeHighlightIdx >= 0
            ? highlights[replayRef.current.activeHighlightIdx] ?? null
            : null;
        if (activeHl) {
          const hlProgress = Math.min(
            1,
            replayRef.current.pauseElapsedMs / Math.max(1, activeHl.pauseMs)
          );
          drawReplayPoiCallout(
            ctx,
            rect.width,
            rect.height,
            project,
            curAnalysis,
            activeHl,
            hlProgress,
            nowMs
          );
        }
        return;
      }

      // Post-unroll spaced POI showcase cards (identical to ThermalMapViewport.tsx)
      const activeShowcase = showcaseRef.current;
      if (activeShowcase && activeShowcase.pois.length > 0) {
        const elapsed = nowMs - activeShowcase.startTs;
        const fadeIn = Math.min(1, Math.max(0, (elapsed - 720) / 380));
        if (fadeIn > 0.01) {
          const alpha = fadeIn * fadeIn * (3 - 2 * fadeIn);
          const risePx = (1 - fadeIn) * 8;
          const placedRects: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
          const pad = 12;

          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.textBaseline = "top";

          for (let k = 0; k < activeShowcase.pois.length; k++) {
            const hl = activeShowcase.pois[k];
            const seg = curAnalysis.segments[hl.idx];
            if (!seg) continue;
            const pt = project(seg.visLon, seg.visLat);
            if (pt.x < -30 || pt.x > rect.width + 30 || pt.y < -30 || pt.y > rect.height + 30) {
              continue;
            }

            ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
            const titleW = ctx.measureText(hl.mapTitle).width;
            ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
            const subW = hl.mapSub ? ctx.measureText(hl.mapSub).width : 0;
            const cardW = Math.max(titleW, subW) + 20;
            const cardH = hl.mapSub ? 34 : 22;

            const preferAbove = k % 2 === 0;
            const sides = preferAbove ? [-1, 1] : [1, -1];
            const stemLen = 34;

            let chosenRect: { x1: number; y1: number; x2: number; y2: number; dir: number } | null =
              null;
            for (const dir of sides) {
              const cx = Math.max(
                pad + cardW * 0.5,
                Math.min(rect.width - pad - cardW * 0.5, pt.x)
              );
              const y1 =
                dir < 0 ? pt.y - stemLen - cardH + risePx : pt.y + stemLen - risePx;
              const y2 = y1 + cardH;
              if (y1 < 68 || y2 > rect.height - 205) continue;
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

            ctx.strokeStyle = "rgba(255, 255, 255, 0.55)";
            ctx.lineWidth = 1.25;
            ctx.beginPath();
            ctx.moveTo(pt.x, pt.y);
            ctx.lineTo(pt.x, stemAnchorY);
            ctx.stroke();

            ctx.fillStyle = hl.accent;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = "#0a0a0c";
            ctx.lineWidth = 1.5;
            ctx.stroke();

            ctx.fillStyle = "rgba(10, 10, 12, 0.92)";
            ctx.fillRect(cardX, cardY, cardW, cardH);
            ctx.strokeStyle = "rgba(255, 255, 255, 0.24)";
            ctx.lineWidth = 1;
            ctx.strokeRect(cardX, cardY, cardW, cardH);

            ctx.fillStyle = hl.accent;
            ctx.fillRect(cardX, cardY, 2.5, cardH);

            ctx.fillStyle = "#f5f5f5";
            ctx.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
            ctx.fillText(hl.mapTitle, cardX + 9, cardY + 6);
            if (hl.mapSub) {
              ctx.fillStyle = "#b0b4ba";
              ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
              ctx.fillText(hl.mapSub, cardX + 9, cardY + 20);
            }
          }
          ctx.restore();
        }
      }
    },
    [highlights]
  );

  // Initialize MapLibre instance with exact Dashboard 3D style & maxPitch: 78
  useEffect(() => {
    const container = containerRef.current;
    if (!container || geometry.segments.length < 2) return;

    analysisRef.current = geometry;
    colorModeRef.current = "effort";
    setStyleReady(false);

    const segs = geometry.segments;
    const isSplit = geometry.hasOverlap;
    const enableTerrain = !geometry.isTrack && hasSignificantElevation(segs);
    const initialGeo = buildRouteGeoJson(geometry, "effort", metrics, 0);
    const style = buildDashboardDarkStyle(initialGeo, isSplit, enableTerrain);

    const lats = segs.map((s) => s.visLat);
    const lons = segs.map((s) => s.visLon);

    const map = new MapLibreMap({
      container,
      style,
      bounds: [
        [Math.min(...lons), Math.min(...lats)],
        [Math.max(...lons), Math.max(...lats)],
      ],
      fitBoundsOptions: {
        padding: { top: 96, bottom: 220, left: 52, right: 52 },
        pitch: geometry.isTrack ? 24 : 54,
        bearing: -15,
        maxZoom: geometry.isTrack ? 17.6 : 15.4,
      },
      maxPitch: 78,
      attributionControl: false,
      dragRotate: true,
      pitchWithRotate: true,
    });

    const onReady = () => {
      ensureArrowImage(map);
      pushSources(map);
      drawProjectedOverlay(map);
      setStyleReady(true);
    };

    map.on("load", onReady);
    map.on("style.load", onReady);
    map.on("render", () => drawProjectedOverlay(map));
    map.on("error", () => {});

    // Allow user to freely drag/orbit/zoom without pausing playback
    const onUserStart = () => {
      if (replayRef.current.isProgrammaticMove) return;
      replayRef.current.userInteracting = true;
      replayRef.current.userFreeLook = true;
    };
    const onUserEnd = () => {
      if (replayRef.current.isProgrammaticMove) return;
      replayRef.current.userInteracting = false;
      replayRef.current.userFreeLookUntilMs = performance.now() + 2600;
    };
    map.on("dragstart", onUserStart);
    map.on("rotatestart", onUserStart);
    map.on("pitchstart", onUserStart);
    map.on("dragend", onUserEnd);
    map.on("rotateend", onUserEnd);
    map.on("pitchend", onUserEnd);

    const ro = new ResizeObserver(() => {
      try {
        map.resize();
        drawProjectedOverlay(map);
      } catch {
        // ignore during teardown
      }
    });
    ro.observe(container);

    mapRef.current = map;

    return () => {
      ro.disconnect();
      if (unrollMorphRafRef.current) cancelAnimationFrame(unrollMorphRafRef.current);
      if (showcaseRef.current) {
        cancelAnimationFrame(showcaseRef.current.rafId);
        showcaseRef.current = null;
      }
      mapRef.current = null;
      try {
        map.remove();
      } catch {
        // ignore cleanup
      }
    };
  }, [geometry, metrics, pushSources, drawProjectedOverlay]);

  // Trigger smooth staggered Start -> Finish unroll morph (exact Dashboard quartic ease)
  const triggerEndUnroll = useCallback(
    (map: MapLibreMap) => {
      if (!unrolledGeometry || unrolledGeometry.segments.length !== geometry.segments.length) {
        return;
      }
      onUnrollChangeRef.current?.(true);
      colorModeRef.current = "effort";
      onLayerChangeRef.current?.("effort");

      const toSegs = unrolledGeometry.segments;
      const lats = toSegs.map((s) => s.visLat);
      const lons = toSegs.map((s) => s.visLon);
      map.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        {
          padding: { top: 96, bottom: 235, left: 48, right: 48 },
          pitch: 58,
          bearing: -6,
          duration: 1150,
          maxZoom: 15.2,
        }
      );

      // Start POI showcase fade-in loop right alongside the morph
      if (showcaseRef.current) cancelAnimationFrame(showcaseRef.current.rafId);
      const showcaseStart = performance.now();
      const tickShowcase = () => {
        if (!showcaseRef.current || !mapRef.current) return;
        drawProjectedOverlay(mapRef.current);
        showcaseRef.current.rafId = requestAnimationFrame(tickShowcase);
      };
      showcaseRef.current = {
        startTs: showcaseStart,
        pois: showcasePois,
        rafId: requestAnimationFrame(tickShowcase),
      };

      const reducedMotion =
        typeof window !== "undefined" &&
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (reducedMotion) {
        analysisRef.current = unrolledGeometry;
        pushSources(map);
        drawProjectedOverlay(map);
        return;
      }

      const fromSegs = geometry.segments;
      const fromSpanRatio = geometry.unrollSpanRatio ?? 1;
      const toSpanRatio = unrolledGeometry.unrollSpanRatio ?? 1;
      const startTs = performance.now();
      const durationMs = 1100;
      const stagger = 0.24;
      const windowFrac = 1 - stagger;
      const denom = Math.max(1, toSegs.length - 1);
      let lastPush = 0;

      const smoothEase = (x: number): number =>
        x < 0.5 ? 8 * x * x * x * x : 1 - Math.pow(-2 * x + 2, 4) / 2;

      const step = (now: number) => {
        const curMap = mapRef.current;
        const raw = Math.min(1, Math.max(0, (now - startTs) / durationMs));
        if (raw >= 1 || !curMap) {
          unrollMorphRafRef.current = 0;
          analysisRef.current = unrolledGeometry;
          if (curMap) {
            pushSources(curMap);
            drawProjectedOverlay(curMap);
          }
          return;
        }
        const globalT = smoothEase(raw);
        const morphedSegs: DisplaySegment[] = toSegs.map((target, i) => {
          const from = fromSegs[i];
          const order = i / denom;
          const localRaw = Math.min(1, Math.max(0, (raw - order * stagger) / windowFrac));
          const t = smoothEase(localRaw);
          return {
            ...target,
            visLon: lerp(from.visLon, target.visLon, t),
            visLat: lerp(from.visLat, target.visLat, t),
          };
        });
        analysisRef.current = {
          ...unrolledGeometry,
          segments: morphedSegs,
          isUnrolled: globalT > 0.02,
          unrollSpanRatio: lerp(fromSpanRatio, toSpanRatio, globalT),
        };
        if (now - lastPush >= 32) {
          lastPush = now;
          pushSources(curMap);
        }
        drawProjectedOverlay(curMap);
        unrollMorphRafRef.current = requestAnimationFrame(step);
      };
      unrollMorphRafRef.current = requestAnimationFrame(step);
    },
    [geometry, unrolledGeometry, showcasePois, pushSources, drawProjectedOverlay]
  );

  // Main Dashboard 3D Run replay loop (exact 3/4 side-profile chase camera + highlights + finish unroll)
  useEffect(() => {
    const map = mapRef.current;
    if (!styleReady || !map) return;
    const segs = geometry.segments;
    if (segs.length < 4) return;

    const r = replayRef.current;
    r.active = true;
    r.progressIdx = 0;
    r.activeHighlightIdx = highlights[0]?.idx === 0 ? 0 : -1;
    r.pauseElapsedMs = 0;
    r.triggeredIds = new Set(highlights[0]?.idx === 0 ? [highlights[0].id] : []);
    r.camInitialized = false;
    r.lastGeoPushTs = 0;
    r.userFreeLook = false;
    r.userInteracting = false;
    r.userFreeLookUntilMs = 0;
    analysisRef.current = geometry;
    colorModeRef.current = "effort";
    onLayerChangeRef.current?.("effort");
    onUnrollChangeRef.current?.(false);

    const reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) {
      r.active = false;
      onProgressRef.current?.(1);
      pushSources(map);
      triggerEndUnroll(map);
      return;
    }

    const TRAVEL_DURATION_SEC = 9.5;
    const computeBaseChaseZoom = (distM: number) => {
      if (distM <= 5500) return 15.9;
      if (distM <= 12500) return 15.4;
      if (distM <= 25000) return 14.9;
      return 14.3;
    };

    const fitFinishOverview = (curMap: MapLibreMap) => {
      const lats = segs.map((s) => s.visLat);
      const lons = segs.map((s) => s.visLon);
      const isMtn = !geometry.isTrack && hasSignificantElevation(segs);
      if (isMtn) {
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
        const sideCandidates = [
          (climbBearing + 90) % 360,
          (climbBearing + 270) % 360,
          (climbBearing + 65) % 360,
          (climbBearing + 295) % 360,
        ];
        const probeDistM = Math.max(900, Math.min(4800, climbSpanM * 1.15));
        let bestBearing = sideCandidates[0];
        let bestPitch = 72;
        let bestOcc = Infinity;
        for (const pitchTry of [72, 66, 60, 54]) {
          for (const cand of sideCandidates) {
            const occ = sampleTerrainOcclusion(
              curMap,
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
        curMap.fitBounds(
          [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ],
          {
            padding: { top: 96, bottom: 225, left: 48, right: 48 },
            pitch: bestPitch,
            bearing: bestBearing,
            duration: 1200,
            maxZoom: 15.2,
          }
        );
        return;
      }

      curMap.fitBounds(
        [
          [Math.min(...lons), Math.min(...lats)],
          [Math.max(...lons), Math.max(...lats)],
        ],
        {
          padding: { top: 96, bottom: 225, left: 52, right: 52 },
          pitch: geometry.isTrack ? 28 : 54,
          bearing: -15,
          duration: 1000,
          maxZoom: geometry.isTrack ? 17.2 : 15.4,
        }
      );
    };

    let rafId = 0;
    let prevTs = performance.now();
    const maxIdx = segs.length - 1;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));
      prevTs = now;

      const curMap = mapRef.current;
      if (!r.active || !curMap) return;

      let activeHl: ReplayHighlight | null =
        r.activeHighlightIdx >= 0 ? highlights[r.activeHighlightIdx] ?? null : null;
      let hlProgress = 0;
      let trackAdvanced = false;

      if (!pausedRef.current) {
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
              r.active = false;
              onProgressRef.current?.(1);
              pushSources(curMap);
              triggerEndUnroll(curMap);
              return;
            }
            if (colorModeRef.current !== "effort") {
              colorModeRef.current = "effort";
              onLayerChangeRef.current?.("effort");
              pushSources(curMap);
            }
          }
        } else {
          const prevIdx = r.progressIdx;
          const speedIdxPerSec = maxIdx / TRAVEL_DURATION_SEC;
          const nextIdx = Math.min(maxIdx, prevIdx + speedIdxPerSec * dt);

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
              colorModeRef.current = hl.layer;
              onLayerChangeRef.current?.(hl.layer);
            }
            if (hl.id === "finish") {
              fitFinishOverview(curMap);
            }
          } else {
            r.progressIdx = nextIdx;
            trackAdvanced = nextIdx !== prevIdx;
          }
        }
      } else if (activeHl) {
        hlProgress = Math.min(1, r.pauseElapsedMs / activeHl.pauseMs);
      }

      onProgressRef.current?.(Math.max(0, Math.min(1, r.progressIdx / Math.max(1, maxIdx))));

      // ~28fps throttled GeoJSON pushes for buttery WebGL ribbon lay-down
      if (trackAdvanced && (now - r.lastGeoPushTs >= 34 || activeHl !== null)) {
        r.lastGeoPushTs = now;
        pushSources(curMap);
      }

      // Auto-release free-look after user stops dragging
      if (r.userFreeLook && !r.userInteracting && now >= r.userFreeLookUntilMs) {
        r.userFreeLook = false;
        const c = curMap.getCenter();
        r.camLon = c.lng;
        r.camLat = c.lat;
        r.camBearing = curMap.getBearing();
      }

      // Exact Dashboard 3/4 side-profile tracking camera (68 deg off travel heading, 65 deg pitch)
      const cameraFree = r.userFreeLook || r.userInteracting;
      if (!pausedRef.current && !cameraFree && (!activeHl || activeHl.id !== "finish")) {
        const i0 = Math.floor(r.progressIdx);
        const i1 = Math.min(maxIdx, i0 + 1);
        const frac = r.progressIdx - i0;
        const runnerLon = lerp(segs[i0].visLon, segs[i1].visLon, frac);
        const runnerLat = lerp(segs[i0].visLat, segs[i1].visLat, frac);
        const cosLat = Math.max(0.2, Math.cos((runnerLat * Math.PI) / 180));

        const backLo = Math.max(0, i0 - 5);
        const aheadHi = Math.min(maxIdx, i0 + 8);
        const dxBack = (segs[i0].visLon - segs[backLo].visLon) * cosLat;
        const dyBack = segs[i0].visLat - segs[backLo].visLat;
        const dxAhead = (segs[aheadHi].visLon - segs[i0].visLon) * cosLat;
        const dyAhead = segs[aheadHi].visLat - segs[i0].visLat;
        const magB = Math.hypot(dxBack, dyBack);
        const magA = Math.hypot(dxAhead, dyAhead);
        let turnFactor = 0;
        if (magB > 1e-6 && magA > 1e-6) {
          const dot = (dxBack * dxAhead + dyBack * dyAhead) / (magB * magA);
          turnFactor = Math.max(0, Math.min(1, (1 - dot) * 0.85));
        }

        const SIDE_OFFSET_DEG = 68;
        const headingDeg =
          magA > 1e-6
            ? ((Math.atan2(dxAhead, dyAhead) * 180) / Math.PI + 360) % 360
            : (r.camBearing - SIDE_OFFSET_DEG + 360) % 360;
        const sideBearing = (headingDeg + SIDE_OFFSET_DEG) % 360;

        const leadIdx = Math.min(maxIdx, i0 + (activeHl ? 0 : 2));
        const targetLon = activeHl ? runnerLon : lerp(runnerLon, segs[leadIdx].visLon, 0.25);
        const targetLat = activeHl ? runnerLat : lerp(runnerLat, segs[leadIdx].visLat, 0.25);

        const overlapW = geometry.hasOverlap ? segs[i0].overlapWeight ?? 0 : 0;
        const baseZoom = geometry.isTrack
          ? 17.1
          : computeBaseChaseZoom(geometry.totalDistM);
        const targetZoom = activeHl
          ? Math.max(11.5, Math.min(17.5, baseZoom + 0.45 - overlapW * 0.1))
          : Math.max(11.5, Math.min(17.5, baseZoom - turnFactor * 0.35));
        const targetPitch = geometry.isTrack
          ? 44
          : activeHl
            ? lerp(64, 60, overlapW)
            : lerp(65, 60, overlapW) - turnFactor * 2.5;

        const rawDesiredBearing =
          activeHl && activeHl.id !== "start"
            ? r.orbitStartBearing + Math.sin(hlProgress * Math.PI) * 16
            : sideBearing;

        const isMountainActive = !geometry.isTrack && hasSignificantElevation(segs);
        let desiredBearing = rawDesiredBearing;
        let finalTargetPitch = targetPitch;
        let finalTargetZoom = targetZoom;
        if (isMountainActive) {
          const solved = chooseClearMountainCamera(
            curMap,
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
            curMap.easeTo({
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
          // Let initial easeTo dive-in settle cleanly
        } else {
          const posAlpha = 1 - Math.exp(-dt * (activeHl ? 3.8 : 4.6));
          const rotAlpha = 1 - Math.exp(-dt * (activeHl ? 2.6 : 1.15));
          r.camLon = lerp(r.camLon, targetLon, posAlpha);
          r.camLat = lerp(r.camLat, targetLat, posAlpha);
          r.camBearing = lerpAngleDeg(r.camBearing, desiredBearing, rotAlpha);
          r.isProgrammaticMove = true;
          try {
            curMap.jumpTo({
              center: [r.camLon, r.camLat],
              zoom: lerp(curMap.getZoom(), finalTargetZoom, 1 - Math.exp(-dt * 2.1)),
              pitch: lerp(curMap.getPitch(), finalTargetPitch, 1 - Math.exp(-dt * 2.1)),
              bearing: r.camBearing,
            });
          } finally {
            r.isProgrammaticMove = false;
          }
        }
      }

      drawProjectedOverlay(curMap);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [
    styleReady,
    geometry,
    highlights,
    pushSources,
    drawProjectedOverlay,
    chooseClearMountainCamera,
    sampleTerrainOcclusion,
    triggerEndUnroll,
  ]);

  return (
    <div
      className="relative w-full h-full overflow-hidden bg-[#181b20]"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <div ref={containerRef} className="w-full h-full" />
      <canvas
        ref={overlayCanvasRef}
        className="pointer-events-none absolute inset-0 z-10 w-full h-full"
        aria-hidden="true"
      />
    </div>
  );
};
