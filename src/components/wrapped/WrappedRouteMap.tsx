import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Map as MapLibreMap,
  setWorkerUrl,
  type GeoJSONSource,
  type StyleSpecification,
} from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import { motion } from "motion/react";
import type { DisplaySegment } from "../../utils/routeGeometry";
import {
  EFFORT_STOPS,
  HR_STOPS,
  PACE_STOPS,
  WBGT_STOPS,
  WIND_STOPS,
  getWrappedSegmentColor,
  getWrappedSegmentHeightNorm,
  type WrappedColorMode,
  type WrappedSegmentMetrics,
} from "../../utils/wrappedInsights";
import { WRAPPED_EASE } from "./WrappedUI";

// Keep Vite worker URL resolution synced with ThermalMapViewport
setWorkerUrl(maplibreWorkerUrl);

type GeoDataArg = Parameters<GeoJSONSource["setData"]>[0];
type GeoFeature = {
  type: "Feature";
  properties: Record<string, unknown>;
  geometry:
    | { type: "LineString"; coordinates: number[][] }
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "Point"; coordinates: number[] };
};

interface WrappedRouteMapProps {
  segments: DisplaySegment[];
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  variant: "card" | "interactive";
  /** Optional index range [start, end] to highlight with a luminous beacon */
  highlightRange?: [number, number] | null;
  /** Optional index for the pinned peak/defining marker */
  pinIdx?: number | null;
  pinLabel?: string;
  /** Replay draw trigger */
  replayKey?: string | number;
  /** Pause any subtle motion */
  paused?: boolean;
  /** Notify parent while user drags/zooms the real MapLibre camera */
  onInteractChange?: (interacting: boolean) => void;
  className?: string;
}

const MODE_MARKER_COLOR: Record<WrappedColorMode, string> = {
  effort: "#ef4444",
  pace: "#f97316",
  hr: "#e11d48",
  wind: "#38bdf8",
  wbgt: "#f8521e",
};

export const MODE_RAMP_STOPS: Record<WrappedColorMode, Array<[number, string]>> = {
  effort: EFFORT_STOPS,
  pace: PACE_STOPS,
  hr: HR_STOPS,
  wind: WIND_STOPS,
  wbgt: WBGT_STOPS,
};

function smoothSeries(vals: number[], radius = 5, passes = 2): number[] {
  let out = vals.slice();
  const n = out.length;
  if (n <= 2) return out;
  for (let p = 0; p < passes; p++) {
    const next = new Array<number>(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let cnt = 0;
      const lo = Math.max(0, i - radius);
      const hi = Math.min(n - 1, i + radius);
      for (let j = lo; j <= hi; j++) {
        if (Number.isFinite(out[j])) {
          sum += out[j];
          cnt++;
        }
      }
      next[i] = cnt > 0 ? sum / cnt : out[i];
    }
    out = next;
  }
  return out;
}

function buildMapLibreData(
  segs: DisplaySegment[],
  metrics: WrappedSegmentMetrics,
  colorMode: WrappedColorMode,
  pinIdx: number | null,
  highlightRange: [number, number] | null
) {
  const n = segs.length;
  if (n < 2) {
    return {
      lineFC: { type: "FeatureCollection" as const, features: [] },
      ribbonFC: { type: "FeatureCollection" as const, features: [] },
      hlFC: { type: "FeatureCollection" as const, features: [] },
      pinFC: { type: "FeatureCollection" as const, features: [] },
      startEndFC: { type: "FeatureCollection" as const, features: [] },
    };
  }

  const rawHeights = segs.map((_, i) => {
    const h = getWrappedSegmentHeightNorm(i, colorMode, metrics);
    if (colorMode === "effort") return 10 + Math.pow(Math.max(0, Math.min(1, h)), 1.5) * 90;
    return 14 + Math.max(0, Math.min(1, h)) * 72;
  });
  const smoothR = Math.min(9, Math.max(4, Math.floor(n / 18)));
  const smoothH = smoothSeries(rawHeights, smoothR, 2);

  const halfWidthDeg = 0.000135;
  const lineFeatures: GeoFeature[] = [];
  const ribbonFeatures: GeoFeature[] = [];
  const hlCoords: number[][] = [];

  for (let i = 0; i < n - 1; i++) {
    const a = segs[i];
    const b = segs[i + 1];
    if (
      !Number.isFinite(a.visLon) ||
      !Number.isFinite(a.visLat) ||
      !Number.isFinite(b.visLon) ||
      !Number.isFinite(b.visLat)
    ) {
      continue;
    }
    const color = getWrappedSegmentColor(a, i, colorMode, metrics);
    const heightM = Math.max(10, smoothH[i] ?? 24);

    lineFeatures.push({
      type: "Feature",
      properties: { color },
      geometry: {
        type: "LineString",
        coordinates: [
          [a.visLon, a.visLat],
          [b.visLon, b.visLat],
        ],
      },
    });

    const cosLat = Math.max(0.2, Math.cos((a.visLat * Math.PI) / 180));
    const dx = (b.visLon - a.visLon) * cosLat;
    const dy = b.visLat - a.visLat;
    const len = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / len) * (halfWidthDeg / cosLat);
    const ny = (dx / len) * halfWidthDeg;

    ribbonFeatures.push({
      type: "Feature",
      properties: { color, baseM: 0, heightM },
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

    if (highlightRange && i >= highlightRange[0] && i <= highlightRange[1]) {
      hlCoords.push([a.visLon, a.visLat]);
    }
  }

  const start = segs[0];
  const end = segs[n - 1];
  const startEndFeatures: GeoFeature[] = [];
  if (Number.isFinite(start.visLon) && Number.isFinite(start.visLat)) {
    startEndFeatures.push({
      type: "Feature",
      properties: { kind: "start" },
      geometry: { type: "Point", coordinates: [start.visLon, start.visLat] },
    });
  }
  if (Number.isFinite(end.visLon) && Number.isFinite(end.visLat)) {
    startEndFeatures.push({
      type: "Feature",
      properties: { kind: "end" },
      geometry: { type: "Point", coordinates: [end.visLon, end.visLat] },
    });
  }

  const pinFeatures: GeoFeature[] = [];
  if (pinIdx != null && segs[pinIdx]) {
    const p = segs[pinIdx];
    if (Number.isFinite(p.visLon) && Number.isFinite(p.visLat)) {
      pinFeatures.push({
        type: "Feature",
        properties: { color: MODE_MARKER_COLOR[colorMode] },
        geometry: { type: "Point", coordinates: [p.visLon, p.visLat] },
      });
    }
  }

  return {
    lineFC: { type: "FeatureCollection" as const, features: lineFeatures },
    ribbonFC: { type: "FeatureCollection" as const, features: ribbonFeatures },
    hlFC: {
      type: "FeatureCollection" as const,
      features:
        hlCoords.length >= 2
          ? [
              {
                type: "Feature" as const,
                properties: {},
                geometry: { type: "LineString" as const, coordinates: hlCoords },
              },
            ]
          : [],
    },
    pinFC: { type: "FeatureCollection" as const, features: pinFeatures },
    startEndFC: { type: "FeatureCollection" as const, features: startEndFeatures },
  };
}

/**
 * Crisp flat HeatRunner route SVG matching ShareableCardSection.tsx exactly:
 * dark carbon frame, subtle grid, elevation profile silhouette, casing + colored route, peak marker.
 */
const FlatRouteCard: React.FC<{
  segments: DisplaySegment[];
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  highlightRange?: [number, number] | null;
  pinIdx?: number | null;
  pinLabel?: string;
  replayKey?: string | number;
  className?: string;
}> = ({
  segments,
  metrics,
  colorMode,
  highlightRange = null,
  pinIdx = null,
  pinLabel,
  replayKey,
  className = "",
}) => {
  const geom = useMemo(() => {
    if (segments.length < 2) return null;
    const W = 520;
    const H = 360;
    const padX = 42;
    const padTop = 34;
    const elevH = 54;
    const padBot = 24 + elevH;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minEle = Infinity;
    let maxEle = -Infinity;
    for (const s of segments) {
      if (!Number.isFinite(s.visLat) || !Number.isFinite(s.visLon)) continue;
      if (s.visLat < minLat) minLat = s.visLat;
      if (s.visLat > maxLat) maxLat = s.visLat;
      if (s.visLon < minLon) minLon = s.visLon;
      if (s.visLon > maxLon) maxLon = s.visLon;
      if (Number.isFinite(s.ele)) {
        if (s.ele < minEle) minEle = s.ele;
        if (s.ele > maxEle) maxEle = s.ele;
      }
    }
    if (!Number.isFinite(minLat) || !Number.isFinite(minLon)) return null;

    const midLat = (minLat + maxLat) * 0.5;
    const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const spanLon = Math.max(1e-5, (maxLon - minLon) * cosLat);
    const spanLat = Math.max(1e-5, maxLat - minLat);
    const usableW = W - padX * 2;
    const usableH = H - padTop - padBot;
    const scale = Math.min(usableW / spanLon, usableH / spanLat);
    const ox = (W - spanLon * scale) * 0.5;
    const oy = padTop + (usableH - spanLat * scale) * 0.5;

    const maxPts = 140;
    const step = Math.max(1, Math.floor((segments.length - 1) / maxPts));
    const idxs: number[] = [];
    for (let i = 0; i < segments.length - 1; i += step) idxs.push(i);
    if (idxs[idxs.length - 1] !== segments.length - 1) idxs.push(segments.length - 1);

    const pts = idxs.map((origIdx) => {
      const s = segments[origIdx];
      return {
        origIdx,
        x: ox + (s.visLon - minLon) * cosLat * scale,
        y: oy + (maxLat - s.visLat) * scale,
        color: getWrappedSegmentColor(s, origIdx, colorMode, metrics),
      };
    });

    const outlineD = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");

    const coloredSegs = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const isHl =
        highlightRange != null &&
        a.origIdx >= highlightRange[0] &&
        a.origIdx <= highlightRange[1];
      coloredSegs.push({
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        color: a.color,
        isHl,
      });
    }

    // Subtle elevation silhouette ribbon at bottom
    const eleSpan = Math.max(8, (Number.isFinite(maxEle) ? maxEle : 0) - (Number.isFinite(minEle) ? minEle : 0));
    const eBaseY = H - 14;
    const eLeft = 20;
    const eRight = W - 20;
    const eleCoords = idxs.map((origIdx, k) => {
      const s = segments[origIdx];
      const ex = eLeft + (k / Math.max(1, idxs.length - 1)) * (eRight - eLeft);
      const ey =
        eBaseY -
        ((Number.isFinite(s.ele) ? s.ele - minEle : 0) / eleSpan) * (elevH - 12) -
        2;
      return { x: ex, y: ey };
    });
    const eleLineD = eleCoords
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const eleAreaD = `${eleLineD} L${eRight},${eBaseY} L${eLeft},${eBaseY} Z`;

    const effectivePin =
      pinIdx != null
        ? pinIdx
        : colorMode === "pace"
          ? metrics.peakPaceIdx
          : colorMode === "hr" && metrics.hasHr
            ? metrics.peakHrIdx
            : metrics.peakEffortIdx;
    const pinSeg = segments[Math.max(0, Math.min(segments.length - 1, effectivePin))];
    const pinPt = {
      x: ox + (pinSeg.visLon - minLon) * cosLat * scale,
      y: oy + (maxLat - pinSeg.visLat) * scale,
    };
    const startPt = pts[0];
    const endPt = pts[pts.length - 1];

    return {
      W,
      H,
      outlineD,
      coloredSegs,
      eleLineD,
      eleAreaD,
      pinPt,
      startPt,
      endPt,
      maxEle: Number.isFinite(maxEle) ? Math.round(maxEle) : null,
      markerColor: MODE_MARKER_COLOR[colorMode],
    };
  }, [segments, metrics, colorMode, highlightRange, pinIdx]);

  if (!geom) return null;

  return (
    <div
      key={String(replayKey ?? colorMode)}
      className={`relative w-full h-full bg-[#0a0b0d] border border-[#2a2c32] overflow-hidden ${className}`}
    >
      <svg
        viewBox={`0 0 ${geom.W} ${geom.H}`}
        className="w-full h-full block"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="Route map colored by effort"
      >
        <defs>
          <pattern
            id="wrappedCardGrid"
            width="44"
            height="44"
            patternUnits="userSpaceOnUse"
          >
            <path
              d="M 44 0 L 0 0 0 44"
              fill="none"
              stroke="rgba(255,255,255,0.055)"
              strokeWidth="1"
            />
          </pattern>
        </defs>

        <rect width={geom.W} height={geom.H} fill="url(#wrappedCardGrid)" />

        {/* Subtle elevation profile ribbon (matches ShareableCardSection) */}
        <path d={geom.eleAreaD} fill="rgba(255,255,255,0.07)" />
        <path d={geom.eleLineD} fill="none" stroke="rgba(255,255,255,0.26)" strokeWidth="1.6" />
        {geom.maxEle != null && geom.maxEle > 0 && (
          <text
            x={geom.W - 22}
            y={geom.H - 64}
            textAnchor="end"
            className="fill-white/40 font-mono-tech text-[11px] font-semibold"
          >
            ↑ {geom.maxEle}m
          </text>
        )}

        {/* Black casing matching real HeatRunner map */}
        <path
          d={geom.outlineD}
          fill="none"
          stroke="rgba(0,0,0,0.9)"
          strokeWidth="11"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Subtle white halo */}
        <path
          d={geom.outlineD}
          fill="none"
          stroke="rgba(255,255,255,0.28)"
          strokeWidth="7.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Smoothly revealed colored route segments */}
        <motion.g
          initial={{ opacity: 0.15 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.65, ease: WRAPPED_EASE }}
        >
          {geom.coloredSegs.map((seg, i) => (
            <line
              key={i}
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke={seg.color}
              strokeWidth={seg.isHl ? 7.5 : 5.4}
              strokeLinecap="round"
            />
          ))}
        </motion.g>

        {/* Start dot */}
        <circle
          cx={geom.startPt.x}
          cy={geom.startPt.y}
          r="5"
          fill="#f5f5f3"
          stroke="#0a0b0d"
          strokeWidth="2.2"
        />

        {/* End dot */}
        <circle
          cx={geom.endPt.x}
          cy={geom.endPt.y}
          r="4.5"
          fill="#f8521e"
          stroke="#0a0b0d"
          strokeWidth="2"
        />

        {/* Glowing peak / defining moment marker */}
        <motion.circle
          cx={geom.pinPt.x}
          cy={geom.pinPt.y}
          r="14"
          fill={geom.markerColor}
          style={{ transformBox: "fill-box", transformOrigin: "center" }}
          animate={{ scale: [0.75, 1.35, 0.75], opacity: [0.35, 0.08, 0.35] }}
          transition={{ duration: 2.1, repeat: Infinity, ease: "easeOut" }}
        />
        <circle
          cx={geom.pinPt.x}
          cy={geom.pinPt.y}
          r="6.2"
          fill={geom.markerColor}
          stroke="#ffffff"
          strokeWidth="2.4"
        />
      </svg>

      {pinLabel && (
        <div className="pointer-events-none absolute top-3 left-3 px-2.5 py-1 bg-[#0a0b0d]/90 border border-white/20 font-mono-tech text-[11px] font-bold text-white">
          {pinLabel}
        </div>
      )}
    </div>
  );
};

/**
 * Real MapLibre GL 3D route map using the exact same esri-dark basemap and smooth
 * fill-extrusion route layers as ThermalMapViewport.tsx, with graceful SVG fallback.
 */
const LiveMapLibreRoute: React.FC<{
  segments: DisplaySegment[];
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  highlightRange?: [number, number] | null;
  pinIdx?: number | null;
  onInteractChange?: (interacting: boolean) => void;
  className?: string;
}> = ({
  segments,
  metrics,
  colorMode,
  highlightRange = null,
  pinIdx = null,
  onInteractChange,
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  const geoData = useMemo(
    () => buildMapLibreData(segments, metrics, colorMode, pinIdx, highlightRange),
    [segments, metrics, colorMode, pinIdx, highlightRange]
  );

  const bounds = useMemo(() => {
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const s of segments) {
      if (!Number.isFinite(s.visLon) || !Number.isFinite(s.visLat)) continue;
      if (s.visLon < minLon) minLon = s.visLon;
      if (s.visLon > maxLon) maxLon = s.visLon;
      if (s.visLat < minLat) minLat = s.visLat;
      if (s.visLat > maxLat) maxLat = s.visLat;
    }
    if (!Number.isFinite(minLon) || !Number.isFinite(minLat)) return null;
    return [
      [minLon, minLat],
      [maxLon, maxLat],
    ] as [[number, number], [number, number]];
  }, [segments]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !bounds || segments.length < 2) return;

    let map: MapLibreMap | null = null;
    try {
      const style: StyleSpecification = {
        version: 8,
        light: {
          anchor: "viewport",
          color: "#ffffff",
          intensity: 0.45,
          position: [1.25, 210, 42],
        },
        sources: {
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
          "w-line": { type: "geojson", data: geoData.lineFC as GeoDataArg },
          "w-ribbon": { type: "geojson", data: geoData.ribbonFC as GeoDataArg },
          "w-hl": { type: "geojson", data: geoData.hlFC as GeoDataArg },
          "w-pin": { type: "geojson", data: geoData.pinFC as GeoDataArg },
          "w-se": { type: "geojson", data: geoData.startEndFC as GeoDataArg },
        },
        layers: [
          {
            id: "bg",
            type: "background",
            paint: { "background-color": "#111318" },
          },
          { id: "esri-base", type: "raster", source: "esriDarkBase" },
          {
            id: "esri-ref",
            type: "raster",
            source: "esriDarkRef",
            paint: { "raster-opacity": 0.85 },
          },
          {
            id: "w-shadow",
            type: "line",
            source: "w-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#040301", "line-width": 12, "line-opacity": 0.9 },
          },
          {
            id: "w-halo",
            type: "line",
            source: "w-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#ffffff", "line-width": 7, "line-opacity": 0.42 },
          },
          {
            id: "w-core",
            type: "line",
            source: "w-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": ["get", "color"], "line-width": 4.8 },
          },
          {
            id: "w-hl-line",
            type: "line",
            source: "w-hl",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: { "line-color": "#ffffff", "line-width": 9, "line-opacity": 0.55 },
          },
          {
            id: "w-extrude",
            type: "fill-extrusion",
            source: "w-ribbon",
            paint: {
              "fill-extrusion-color": ["get", "color"],
              "fill-extrusion-base": ["get", "baseM"],
              "fill-extrusion-height": ["get", "heightM"],
              "fill-extrusion-opacity": 0.93,
              "fill-extrusion-vertical-gradient": true,
            },
          },
          {
            id: "w-se-pts",
            type: "circle",
            source: "w-se",
            paint: {
              "circle-radius": 5,
              "circle-color": [
                "case",
                ["==", ["get", "kind"], "end"],
                "#f8521e",
                "#f5f5f3",
              ],
              "circle-stroke-color": "#040301",
              "circle-stroke-width": 2,
            },
          },
          {
            id: "w-pin-halo",
            type: "circle",
            source: "w-pin",
            paint: {
              "circle-radius": 14,
              "circle-color": ["get", "color"],
              "circle-opacity": 0.28,
            },
          },
          {
            id: "w-pin-dot",
            type: "circle",
            source: "w-pin",
            paint: {
              "circle-radius": 6.5,
              "circle-color": ["get", "color"],
              "circle-stroke-color": "#ffffff",
              "circle-stroke-width": 2.4,
            },
          },
        ],
      };

      map = new MapLibreMap({
        container: el,
        style,
        bounds,
        fitBoundsOptions: { padding: 48, pitch: 48, bearing: -14, maxZoom: 16 },
        attributionControl: false,
        dragRotate: true,
        pitchWithRotate: true,
      });

      map.on("dragstart", () => onInteractChange?.(true));
      map.on("dragend", () => onInteractChange?.(false));
      map.on("zoomstart", () => onInteractChange?.(true));
      map.on("zoomend", () => onInteractChange?.(false));
      map.on("rotatestart", () => onInteractChange?.(true));
      map.on("rotateend", () => onInteractChange?.(false));
      map.on("error", () => {
        // Keep map alive on minor tile glitches; only fall back if WebGL itself died
      });

      mapRef.current = map;
    } catch {
      setWebglFailed(true);
    }

    return () => {
      mapRef.current = null;
      try {
        map?.remove();
      } catch {
        // ignore cleanup error
      }
    };
  }, [bounds]);

  // Update GeoJSON sources smoothly when user switches Effort / Pace / HR / Wind layer
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      try {
        (map.getSource("w-line") as GeoJSONSource | undefined)?.setData(geoData.lineFC);
        (map.getSource("w-ribbon") as GeoJSONSource | undefined)?.setData(geoData.ribbonFC);
        (map.getSource("w-hl") as GeoJSONSource | undefined)?.setData(geoData.hlFC);
        (map.getSource("w-pin") as GeoJSONSource | undefined)?.setData(geoData.pinFC);
        (map.getSource("w-se") as GeoJSONSource | undefined)?.setData(geoData.startEndFC);
      } catch {
        // ignore source update before style ready
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once("load", apply);
  }, [geoData]);

  if (webglFailed) {
    return (
      <FlatRouteCard
        segments={segments}
        metrics={metrics}
        colorMode={colorMode}
        highlightRange={highlightRange}
        pinIdx={pinIdx}
        className={className}
      />
    );
  }

  return (
    <div
      className={`relative w-full h-full bg-[#111318] border border-[#2f3033] overflow-hidden ${className}`}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <div ref={containerRef} className="w-full h-full" />
    </div>
  );
};

export const WrappedRouteMap: React.FC<WrappedRouteMapProps> = ({
  segments,
  metrics,
  colorMode,
  variant,
  highlightRange = null,
  pinIdx = null,
  pinLabel,
  replayKey,
  onInteractChange,
  className = "",
}) => {
  if (variant === "interactive") {
    return (
      <LiveMapLibreRoute
        segments={segments}
        metrics={metrics}
        colorMode={colorMode}
        highlightRange={highlightRange}
        pinIdx={pinIdx}
        onInteractChange={onInteractChange}
        className={className}
      />
    );
  }

  return (
    <FlatRouteCard
      segments={segments}
      metrics={metrics}
      colorMode={colorMode}
      highlightRange={highlightRange}
      pinIdx={pinIdx}
      pinLabel={pinLabel}
      replayKey={replayKey}
      className={className}
    />
  );
};
