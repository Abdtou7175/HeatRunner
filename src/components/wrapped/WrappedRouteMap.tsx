import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
  shadeHex,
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

export interface WrappedMapMarker {
  id: string;
  idx: number;
  label: string;
  value?: string;
  color: string;
  textColor?: string;
}

export type WrappedMapPadding =
  | number
  | { top: number; bottom: number; left: number; right: number };

export interface WrappedFocusCamera {
  /** Index range [start, end] to zoom gently into */
  range?: [number, number];
  /** Single index fallback */
  idx?: number;
  /** Fit the entire route (rolled or unrolled) */
  fitAll?: boolean;
  pitch?: number;
  bearing?: number;
  padding?: WrappedMapPadding;
  maxZoom?: number;
  duration?: number;
  /** Bump key to trigger re-ease even when values are identical */
  key?: string | number;
}

interface WrappedRouteMapProps {
  segments: DisplaySegment[];
  unrollSegments?: DisplaySegment[] | null;
  unrolled?: boolean;
  unrollSpanRatio?: number;
  isTrack?: boolean;
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  variant: "card" | "interactive";
  /** Omit ArcGIS raster tiles for pure floating 3D route sculptures */
  basemap?: "dark" | "none";
  /** Background color when basemap === "none" */
  bgHex?: string;
  /** Enable real 3D DEM mountain terrain & hillshading when basemap === "dark" */
  enableTerrain?: boolean;
  terrainExaggeration?: number;
  /** Ambient 3D camera choreography */
  cameraMotion?: "static" | "orbit" | "run3d";
  run3dDurationSec?: number;
  onRun3dProgress?: (frac: number) => void;
  initialPitch?: number;
  initialBearing?: number;
  fitPadding?: WrappedMapPadding;
  /** Optional segment spotlight mask (true = highlighted, false = dimmed) */
  highlightMask?: boolean[] | null;
  /** Optional glow color for highlighted segments */
  highlightColor?: string | null;
  /** Optional index for the pinned peak/defining marker on flat cards */
  pinIdx?: number | null;
  pinLabel?: string;
  /** Projected HTML callout markers on the live MapLibre map */
  markers?: WrappedMapMarker[];
  /** Smooth camera zoom/fly target */
  focusCamera?: WrappedFocusCamera | null;
  /** Live compass wind streamline overlay */
  windFlow?: { fromDeg: number; speedMs: number; tint?: string } | null;
  /** Replay draw trigger for flat card */
  replayKey?: string | number;
  /** Pause any ambient motion */
  paused?: boolean;
  className?: string;
}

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

function easeOutCubicLocal(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function computeSegBounds(
  coords: Array<[number, number]>,
  range?: [number, number],
  isTrack = false
): [[number, number], [number, number]] | null {
  if (coords.length === 0) return null;
  let wMinLon = Infinity;
  let wMaxLon = -Infinity;
  let wMinLat = Infinity;
  let wMaxLat = -Infinity;
  for (let i = 0; i < coords.length; i++) {
    const [lon, lat] = coords[i];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < wMinLon) wMinLon = lon;
    if (lon > wMaxLon) wMaxLon = lon;
    if (lat < wMinLat) wMinLat = lat;
    if (lat > wMaxLat) wMaxLat = lat;
  }
  if (!Number.isFinite(wMinLon) || !Number.isFinite(wMinLat)) return null;

  if (!range) {
    return [
      [wMinLon, wMinLat],
      [wMaxLon, wMaxLat],
    ];
  }

  const start = Math.max(0, Math.min(coords.length - 1, range[0]));
  const end = Math.max(start, Math.min(coords.length - 1, range[1]));
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (let i = start; i <= end; i++) {
    const [lon, lat] = coords[i];
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (!Number.isFinite(minLon) || !Number.isFinite(minLat)) {
    return [
      [wMinLon, wMinLat],
      [wMaxLon, wMaxLat],
    ];
  }

  // Keep generous surrounding route context so the camera never slams into giant bars
  const minFloor = isTrack ? 0.0014 : 0.0038;
  const wholeLonSpan = Math.max(isTrack ? 0.0008 : 0.002, wMaxLon - wMinLon);
  const wholeLatSpan = Math.max(isTrack ? 0.0008 : 0.002, wMaxLat - wMinLat);
  const targetMinLonSpan = Math.max(minFloor, wholeLonSpan * 0.5);
  const targetMinLatSpan = Math.max(minFloor, wholeLatSpan * 0.5);

  if (maxLon - minLon < targetMinLonSpan) {
    const mid = (minLon + maxLon) * 0.5;
    minLon = mid - targetMinLonSpan * 0.5;
    maxLon = mid + targetMinLonSpan * 0.5;
  }
  if (maxLat - minLat < targetMinLatSpan) {
    const mid = (minLat + maxLat) * 0.5;
    minLat = mid - targetMinLatSpan * 0.5;
    maxLat = mid + targetMinLatSpan * 0.5;
  }
  return [
    [minLon, minLat],
    [maxLon, maxLat],
  ];
}

function buildMapLibreData(
  segs: DisplaySegment[],
  metrics: WrappedSegmentMetrics,
  colorMode: WrappedColorMode,
  morphOverride: Array<[number, number]>,
  unrollFactor: number,
  isTrack: boolean,
  maxSegIdx?: number,
  options?: {
    unrollSpanRatio?: number;
    highlightMask?: boolean[] | null;
    highlightColor?: string | null;
  }
) {
  const n = segs.length;
  if (n < 2 || morphOverride.length !== n) {
    return {
      glowFC: { type: "FeatureCollection" as const, features: [] },
      lineFC: { type: "FeatureCollection" as const, features: [] },
      ribbonFC: { type: "FeatureCollection" as const, features: [] },
      startEndFC: { type: "FeatureCollection" as const, features: [] },
    };
  }
  const lastDrawIdx =
    maxSegIdx != null ? Math.max(1, Math.min(n - 1, Math.floor(maxSegIdx))) : n - 1;

  // Smooth extrusion height formula matching ThermalMapViewport.tsx
  const rawHeights = segs.map((seg, i) => {
    if (colorMode === "wind") {
      return Math.max(14, (6.5 - Math.min(6.0, seg.v_app_ms)) * 15);
    }
    const h = Math.max(0, Math.min(1, getWrappedSegmentHeightNorm(i, colorMode, metrics)));
    if (colorMode === "effort") return 12 + Math.pow(h, 1.55) * 102;
    return 16 + h * 78;
  });
  const smoothR = Math.min(6, Math.max(2, Math.floor(n / 28)));
  const smoothH = smoothSeries(rawHeights, smoothR, 2);

  // Proportional ribbon width & height when unrolled across the map (matching ThermalMapViewport.tsx)
  const ratio = Math.max(1, options?.unrollSpanRatio ?? 1);
  const baseRibbonOpacity = isTrack
    ? Math.min(0.94, Math.max(0, (unrollFactor - 0.15) * 1.15))
    : 0.94;
  const widthMul = 1 + unrollFactor * Math.min(1.5, Math.max(0.65, ratio * 0.45));
  const heightMul = isTrack
    ? 0.55 + unrollFactor * 0.95
    : 1 + unrollFactor * Math.min(1.35, Math.max(0.55, Math.sqrt(ratio) * 0.58));
  const baseHalfWidthDeg = (isTrack ? 0.000075 : 0.000125) * widthMul;

  const mask =
    options?.highlightMask && options.highlightMask.length === n ? options.highlightMask : null;
  const highlightColor = options?.highlightColor ?? null;

  const glowFeatures: GeoFeature[] = [];
  const lineFeatures: GeoFeature[] = [];
  const ribbonFeatures: GeoFeature[] = [];

  for (let i = 0; i < lastDrawIdx; i++) {
    const [aLon, aLat] = morphOverride[i];
    const [bLon, bLat] = morphOverride[i + 1];
    if (
      !Number.isFinite(aLon) ||
      !Number.isFinite(aLat) ||
      !Number.isFinite(bLon) ||
      !Number.isFinite(bLat)
    ) {
      continue;
    }

    const rawColor = getWrappedSegmentColor(segs[i], i, colorMode, metrics);
    const isHighlighted = mask ? Boolean(mask[i]) : null;
    const color = isHighlighted === false ? shadeHex(rawColor, 0.55) : rawColor;
    const lineOpacity = isHighlighted === true ? 0.98 : isHighlighted === false ? 0.26 : 0.96;
    const ribbonOpacity =
      isHighlighted === true
        ? Math.min(0.98, baseRibbonOpacity * 1.04)
        : isHighlighted === false
          ? baseRibbonOpacity * 0.16
          : baseRibbonOpacity;
    const baseHeightM = Math.max(8, (smoothH[i] ?? 26) * heightMul);
    const heightM =
      isHighlighted === true
        ? baseHeightM * 1.35
        : isHighlighted === false
          ? Math.max(6, baseHeightM * 0.42)
          : baseHeightM;
    const halfWidthDeg = isHighlighted === true ? baseHalfWidthDeg * 1.22 : baseHalfWidthDeg;

    if (isHighlighted === true) {
      glowFeatures.push({
        type: "Feature",
        properties: { color: highlightColor ?? rawColor, opacity: 0.58 },
        geometry: {
          type: "LineString",
          coordinates: [
            [aLon, aLat],
            [bLon, bLat],
          ],
        },
      });
    }

    lineFeatures.push({
      type: "Feature",
      properties: { color, opacity: lineOpacity },
      geometry: {
        type: "LineString",
        coordinates: [
          [aLon, aLat],
          [bLon, bLat],
        ],
      },
    });

    if (ribbonOpacity > 0.02) {
      const cosLat = Math.max(0.2, Math.cos((aLat * Math.PI) / 180));
      const dx = (bLon - aLon) * cosLat;
      const dy = bLat - aLat;
      const len = Math.hypot(dx, dy) || 1e-6;
      const nx = (-dy / len) * (halfWidthDeg / cosLat);
      const ny = (dx / len) * halfWidthDeg;

      ribbonFeatures.push({
        type: "Feature",
        properties: { color, baseM: 0, heightM, opacity: ribbonOpacity },
        geometry: {
          type: "Polygon",
          coordinates: [
            [
              [aLon - nx, aLat - ny],
              [aLon + nx, aLat + ny],
              [bLon + nx, bLat + ny],
              [bLon - nx, bLat - ny],
              [aLon - nx, aLat - ny],
            ],
          ],
        },
      });
    }
  }

  const startEndFeatures: GeoFeature[] = [
    {
      type: "Feature",
      properties: { kind: "start" },
      geometry: { type: "Point", coordinates: morphOverride[0] },
    },
    maxSegIdx != null && lastDrawIdx < n - 1
      ? {
          type: "Feature",
          properties: { kind: "runner" },
          geometry: { type: "Point", coordinates: morphOverride[lastDrawIdx] },
        }
      : {
          type: "Feature",
          properties: { kind: "end" },
          geometry: { type: "Point", coordinates: morphOverride[n - 1] },
        },
  ];

  return {
    glowFC: { type: "FeatureCollection" as const, features: glowFeatures },
    lineFC: { type: "FeatureCollection" as const, features: lineFeatures },
    ribbonFC: { type: "FeatureCollection" as const, features: ribbonFeatures },
    startEndFC: { type: "FeatureCollection" as const, features: startEndFeatures },
  };
}

/**
 * Crisp flat HeatRunner route SVG matching ShareableCardSection.tsx (used on Slides 1 & 8)
 * with a GPU stroke-draw reveal along the route path.
 */
const FlatRouteCard: React.FC<{
  segments: DisplaySegment[];
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  pinIdx?: number | null;
  pinLabel?: string;
  replayKey?: string | number;
  className?: string;
}> = ({
  segments,
  metrics,
  colorMode,
  pinIdx = null,
  pinLabel,
  replayKey,
  className = "",
}) => {
  const uid = useId().replace(/:/g, "");
  const maskId = `hrReveal_${uid}`;

  const prefersReduced =
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  const geom = useMemo(() => {
    const n = segments.length;
    if (n < 2) return null;
    const W = 520;
    const H = 360;
    const padX = 46;
    const padTop = 34;
    const padBottom = 68;

    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    let minEle = Infinity;
    let maxEle = -Infinity;
    let eleGain = 0;

    for (let i = 0; i < n; i++) {
      const s = segments[i];
      if (s.visLat < minLat) minLat = s.visLat;
      if (s.visLat > maxLat) maxLat = s.visLat;
      if (s.visLon < minLon) minLon = s.visLon;
      if (s.visLon > maxLon) maxLon = s.visLon;
      const e = s.ele ?? 0;
      if (e < minEle) minEle = e;
      if (e > maxEle) maxEle = e;
      if (i > 0 && e > (segments[i - 1].ele ?? e)) {
        eleGain += e - (segments[i - 1].ele ?? e);
      }
    }

    const midLat = (minLat + maxLat) * 0.5;
    const cosLat = Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
    const lonSpan = Math.max(1e-5, (maxLon - minLon) * cosLat);
    const latSpan = Math.max(1e-5, maxLat - minLat);
    const availW = W - padX * 2;
    const availH = H - padTop - padBottom;
    const scale = Math.min(availW / lonSpan, availH / latSpan);
    const offX = padX + (availW - lonSpan * scale) * 0.5;
    const offY = padTop + (availH - latSpan * scale) * 0.5;

    const pts = segments.map((s) => ({
      x: offX + (s.visLon - minLon) * cosLat * scale,
      y: offY + (maxLat - s.visLat) * scale,
    }));

    const fullPath = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");

    const coloredSegs = [];
    for (let i = 0; i < n - 1; i++) {
      coloredSegs.push({
        x1: pts[i].x,
        y1: pts[i].y,
        x2: pts[i + 1].x,
        y2: pts[i + 1].y,
        color: getWrappedSegmentColor(segments[i], i, colorMode, metrics),
      });
    }

    const eleSpan = Math.max(4, maxEle - minEle);
    const eleH = 38;
    const eleBottom = H - 10;
    const elePts = segments.map((s, i) => {
      const x = 16 + (i / Math.max(1, n - 1)) * (W - 32);
      const y = eleBottom - (((s.ele ?? minEle) - minEle) / eleSpan) * eleH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const eleArea = `M16,${eleBottom} L${elePts.join(" L")} L${W - 16},${eleBottom} Z`;

    const activePinIdx =
      pinIdx ??
      (colorMode === "hr" && metrics.hasHr
        ? metrics.peakHrIdx
        : colorMode === "pace"
          ? metrics.peakPaceIdx
          : metrics.peakEffortIdx);
    const pinPt = pts[Math.max(0, Math.min(n - 1, activePinIdx))];
    const pinColor =
      colorMode === "hr"
        ? "#fb7185"
        : colorMode === "pace"
          ? "#facc15"
          : colorMode === "wind"
            ? "#38bdf8"
            : "#f8521e";

    return {
      W,
      H,
      pts,
      fullPath,
      coloredSegs,
      eleArea,
      eleGain: Math.round(eleGain),
      pinPt,
      pinColor,
    };
  }, [segments, metrics, colorMode, pinIdx]);

  if (!geom) return null;

  return (
    <div className={`relative w-full h-full bg-[#0a0b0d] overflow-hidden ${className}`}>
      <svg
        key={String(replayKey ?? colorMode)}
        viewBox={`0 0 ${geom.W} ${geom.H}`}
        className="w-full h-full block"
      >
        <defs>
          <mask id={maskId}>
            <motion.path
              d={geom.fullPath}
              fill="none"
              stroke="#ffffff"
              strokeWidth="22"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: prefersReduced ? 1 : 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 1.05, ease: WRAPPED_EASE }}
            />
          </mask>
        </defs>

        {/* Subtle ghost route track */}
        <path
          d={geom.fullPath}
          fill="none"
          stroke="rgba(255,255,255,0.08)"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Animated stroke-draw colored route */}
        <g mask={`url(#${maskId})`}>
          <path d={geom.fullPath} fill="none" stroke="#040301" strokeWidth="12" strokeLinecap="round" strokeLinejoin="round" />
          {geom.coloredSegs.map((seg, i) => (
            <line
              key={i}
              x1={seg.x1}
              y1={seg.y1}
              x2={seg.x2}
              y2={seg.y2}
              stroke={seg.color}
              strokeWidth="5.5"
              strokeLinecap="round"
            />
          ))}
        </g>

        <circle cx={geom.pts[0].x} cy={geom.pts[0].y} r="5" fill="#f5f5f3" stroke="#040301" strokeWidth="2.2" />
        <motion.circle
          cx={geom.pts[geom.pts.length - 1].x}
          cy={geom.pts[geom.pts.length - 1].y}
          r="5"
          fill="#f8521e"
          stroke="#040301"
          strokeWidth="2.2"
          initial={{ opacity: prefersReduced ? 1 : 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.25, delay: prefersReduced ? 0 : 0.85 }}
        />
      </svg>

      {pinLabel && (
        <div className="pointer-events-none absolute top-3 left-3 px-2.5 py-1 bg-[#0a0b0d]/90 font-mono-tech text-[11px] font-bold text-white">
          {pinLabel}
        </div>
      )}
    </div>
  );
};

/**
 * Lightweight DPR-scaled animated wind streamline overlay flowing in the true compass wind direction.
 */
const WindFlowOverlay: React.FC<{
  fromDeg: number;
  speedMs: number;
  tint?: string;
  paused?: boolean;
}> = ({ fromDeg, speedMs, tint = "125,211,252", paused = false }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let width = 1;
    let height = 1;
    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      width = Math.max(1, parent.clientWidth);
      height = Math.max(1, parent.clientHeight);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const ro = new ResizeObserver(resize);
    if (canvas.parentElement) ro.observe(canvas.parentElement);

    const toRad = (((fromDeg + 180) % 360) * Math.PI) / 180;
    const vxUnit = Math.sin(toRad);
    const vyUnit = -Math.cos(toRad);
    const pxSpeed = Math.max(54, Math.min(220, 44 + speedMs * 24));
    const count = 48;
    const particles = Array.from({ length: count }, (_, i) => ({
      x: (((i * 97) % 1000) / 1000) * width,
      y: (((i * 53) % 1000) / 1000) * height,
      len: 28 + (i % 5) * 16,
      alpha: 0.24 + (i % 4) * 0.12,
      speedMul: 0.8 + (i % 5) * 0.15,
    }));

    let rafId = 0;
    let lastTs = performance.now();

    const draw = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      ctx.clearRect(0, 0, width, height);

      ctx.lineCap = "round";
      for (const p of particles) {
        if (!pausedRef.current && !prefersReduced) {
          p.x += vxUnit * pxSpeed * p.speedMul * dt;
          p.y += vyUnit * pxSpeed * p.speedMul * dt;
          const pad = p.len + 24;
          if (p.x < -pad) p.x += width + pad * 2;
          if (p.x > width + pad) p.x -= width + pad * 2;
          if (p.y < -pad) p.y += height + pad * 2;
          if (p.y > height + pad) p.y -= height + pad * 2;
        }
        const grad = ctx.createLinearGradient(
          p.x - vxUnit * p.len,
          p.y - vyUnit * p.len,
          p.x,
          p.y
        );
        grad.addColorStop(0, `rgba(${tint},0)`);
        grad.addColorStop(1, `rgba(${tint},${p.alpha.toFixed(2)})`);
        ctx.strokeStyle = grad;
        ctx.lineWidth = 1.9;
        ctx.beginPath();
        ctx.moveTo(p.x - vxUnit * p.len, p.y - vyUnit * p.len);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      if (!prefersReduced) {
        rafId = window.requestAnimationFrame(draw);
      }
    };
    rafId = window.requestAnimationFrame(draw);

    return () => {
      ro.disconnect();
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [fromDeg, speedMs, tint]);

  return (
    <canvas
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 z-10 w-full h-full"
      aria-hidden="true"
    />
  );
};

/**
 * Real MapLibre GL 3D dark route map with reliable Start -> Finish unroll morph,
 * context-preserving camera zooms, track-safe rendering, live wind streamlines,
 * and clamped projected callout pins.
 */
const LiveMapLibreRoute: React.FC<{
  segments: DisplaySegment[];
  unrollSegments?: DisplaySegment[] | null;
  unrolled?: boolean;
  unrollSpanRatio?: number;
  isTrack?: boolean;
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  basemap?: "dark" | "none";
  bgHex?: string;
  enableTerrain?: boolean;
  terrainExaggeration?: number;
  cameraMotion?: "static" | "orbit" | "run3d";
  run3dDurationSec?: number;
  onRun3dProgress?: (frac: number) => void;
  initialPitch?: number;
  initialBearing?: number;
  fitPadding?: WrappedMapPadding;
  highlightMask?: boolean[] | null;
  highlightColor?: string | null;
  markers?: WrappedMapMarker[];
  focusCamera?: WrappedFocusCamera | null;
  windFlow?: { fromDeg: number; speedMs: number; tint?: string } | null;
  paused?: boolean;
  className?: string;
}> = ({
  segments,
  unrollSegments = null,
  unrolled = false,
  unrollSpanRatio = 1,
  isTrack = false,
  metrics,
  colorMode,
  basemap = "dark",
  bgHex = "#0e1015",
  enableTerrain = false,
  terrainExaggeration = 1.35,
  cameraMotion = "static",
  run3dDurationSec = 4.8,
  onRun3dProgress,
  initialPitch,
  initialBearing = -14,
  fitPadding,
  highlightMask = null,
  highlightColor = null,
  markers = [],
  focusCamera = null,
  windFlow = null,
  paused = false,
  className = "",
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const [styleReady, setStyleReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [projectedMarkers, setProjectedMarkers] = useState<
    Array<WrappedMapMarker & { x: number; y: number; visible: boolean }>
  >([]);

  const rolledCoords = useMemo<Array<[number, number]>>(
    () => segments.map((s) => [s.visLon, s.visLat]),
    [segments]
  );
  const unrolledCoords = useMemo<Array<[number, number]>>(
    () =>
      unrollSegments && unrollSegments.length === segments.length
        ? unrollSegments.map((s) => [s.visLon, s.visLat])
        : rolledCoords,
    [unrollSegments, segments.length, rolledCoords]
  );

  const morphFactorRef = useRef(0);
  const morphCoordsRef = useRef<Array<[number, number]>>(rolledCoords);
  const markersRef = useRef(markers);
  markersRef.current = markers;
  const colorModeRef = useRef(colorMode);
  colorModeRef.current = colorMode;
  const isTrackRef = useRef(isTrack);
  isTrackRef.current = isTrack;
  const unrolledRef = useRef(unrolled);
  unrolledRef.current = unrolled;
  const onRun3dProgressRef = useRef(onRun3dProgress);
  onRun3dProgressRef.current = onRun3dProgress;
  const baseBearingRef = useRef(initialBearing);
  baseBearingRef.current = initialBearing;
  const fitPaddingRef = useRef(fitPadding);
  fitPaddingRef.current = fitPadding;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const unrollSpanRatioRef = useRef(unrollSpanRatio);
  unrollSpanRatioRef.current = unrollSpanRatio;
  const highlightMaskRef = useRef(highlightMask);
  highlightMaskRef.current = highlightMask;
  const highlightColorRef = useRef(highlightColor);
  highlightColorRef.current = highlightColor;

  const syncProjectedMarkers = useCallback(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    const list = markersRef.current;
    const coords = morphCoordsRef.current;
    if (!map || !el || list.length === 0 || coords.length === 0) {
      setProjectedMarkers((prev) => (prev.length === 0 ? prev : []));
      return;
    }
    const w = el.clientWidth || 1;
    const h = el.clientHeight || 1;
    const next = list.map((m) => {
      const idx = Math.max(0, Math.min(coords.length - 1, m.idx));
      const pt = coords[idx];
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        return { ...m, x: -999, y: -999, visible: false };
      }
      const px = map.project(pt);
      const inView = px.x >= -24 && px.x <= w + 24 && px.y >= 28 && px.y <= h - 72;
      if (!inView) {
        return { ...m, x: -999, y: -999, visible: false };
      }
      const clampedX = Math.max(76, Math.min(w - 76, px.x));
      const clampedY = Math.max(54, Math.min(h - 92, px.y));
      return { ...m, x: clampedX, y: clampedY, visible: true };
    });
    setProjectedMarkers(next);
  }, []);

  const pushSources = useCallback(
    (coords: Array<[number, number]>, factor: number, maxSegIdx?: number) => {
      const map = mapRef.current;
      if (!map) return;
      const lineSrc = map.getSource("w-line") as GeoJSONSource | undefined;
      if (!lineSrc) return;
      const data = buildMapLibreData(
        segments,
        metrics,
        colorModeRef.current,
        coords,
        factor,
        isTrackRef.current,
        maxSegIdx,
        {
          unrollSpanRatio: unrollSpanRatioRef.current,
          highlightMask: highlightMaskRef.current,
          highlightColor: highlightColorRef.current,
        }
      );
      try {
        (map.getSource("w-glow") as GeoJSONSource | undefined)?.setData(data.glowFC as GeoDataArg);
        (map.getSource("w-line") as GeoJSONSource | undefined)?.setData(data.lineFC as GeoDataArg);
        (map.getSource("w-ribbon") as GeoJSONSource | undefined)?.setData(data.ribbonFC as GeoDataArg);
        (map.getSource("w-se") as GeoJSONSource | undefined)?.setData(data.startEndFC as GeoDataArg);
      } catch {
        // ignore source update during unmount
      }
      syncProjectedMarkers();
    },
    [segments, metrics, syncProjectedMarkers]
  );

  // Create MapLibre instance once per route
  useEffect(() => {
    const el = containerRef.current;
    if (!el || rolledCoords.length < 2) return;

    morphFactorRef.current = 0;
    morphCoordsRef.current = rolledCoords.slice();
    setStyleReady(false);

    const initBounds = computeSegBounds(rolledCoords, undefined, isTrackRef.current);
    if (!initBounds) return;

    const initData = buildMapLibreData(
      segments,
      metrics,
      colorModeRef.current,
      rolledCoords,
      0,
      isTrackRef.current,
      cameraMotion === "run3d" ? Math.max(2, Math.floor(rolledCoords.length * 0.04)) : undefined,
      {
        unrollSpanRatio: unrollSpanRatioRef.current,
        highlightMask: highlightMaskRef.current,
        highlightColor: highlightColorRef.current,
      }
    );

    let map: MapLibreMap | null = null;
    try {
      const sources: StyleSpecification["sources"] = {
        "w-glow": { type: "geojson", data: initData.glowFC as GeoDataArg },
        "w-line": { type: "geojson", data: initData.lineFC as GeoDataArg },
        "w-ribbon": { type: "geojson", data: initData.ribbonFC as GeoDataArg },
        "w-se": { type: "geojson", data: initData.startEndFC as GeoDataArg },
      };
      const layers: StyleSpecification["layers"] =
        basemap === "none"
          ? []
          : [{ id: "bg", type: "background", paint: { "background-color": bgHex } }];
      if (basemap === "dark") {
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
        layers.push(
          { id: "esri-base", type: "raster", source: "esriDarkBase" },
          {
            id: "esri-ref",
            type: "raster",
            source: "esriDarkRef",
            paint: { "raster-opacity": 0.85 },
          }
        );
        if (enableTerrain) {
          sources.terrainDem = {
            type: "raster-dem",
            tiles: [
              "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png",
            ],
            tileSize: 256,
            encoding: "terrarium",
            maxzoom: 14,
          };
          layers.push({
            id: "terrain-hillshade",
            type: "hillshade",
            source: "terrainDem",
            paint: {
              "hillshade-exaggeration": 0.34,
              "hillshade-shadow-color": "#05070a",
              "hillshade-highlight-color": "#7b899c",
              "hillshade-accent-color": "#1e2430",
            },
          });
        }
      }
      layers.push(
        {
          id: "w-highlight-glow",
          type: "line",
          source: "w-glow",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": 24,
            "line-blur": 10,
            "line-opacity": ["get", "opacity"],
          },
        },
        {
          id: "w-shadow",
          type: "line",
          source: "w-line",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#040301",
            "line-width": 13,
            "line-opacity": ["*", ["get", "opacity"], basemap === "none" ? 0.82 : 0.9],
          },
        },
        {
          id: "w-core",
          type: "line",
          source: "w-line",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": 5.2,
            "line-opacity": ["get", "opacity"],
          },
        },
        {
          id: "w-extrude",
          type: "fill-extrusion",
          source: "w-ribbon",
          paint: {
            "fill-extrusion-color": ["get", "color"],
            "fill-extrusion-base": ["get", "baseM"],
            "fill-extrusion-height": ["get", "heightM"],
            "fill-extrusion-opacity": ["get", "opacity"],
            "fill-extrusion-vertical-gradient": true,
          },
        },
        {
          id: "w-se-pts",
          type: "circle",
          source: "w-se",
          paint: {
            "circle-radius": ["case", ["==", ["get", "kind"], "runner"], 7.5, 5],
            "circle-color": [
              "case",
              ["==", ["get", "kind"], "runner"],
              "#ffffff",
              ["==", ["get", "kind"], "end"],
              "#f8521e",
              "#f5f5f3",
            ],
            "circle-stroke-color": [
              "case",
              ["==", ["get", "kind"], "runner"],
              "#ff5a1f",
              "#040301",
            ],
            "circle-stroke-width": ["case", ["==", ["get", "kind"], "runner"], 3, 2],
          },
        }
      );

      const style: StyleSpecification = {
        version: 8,
        light: {
          anchor: "viewport",
          color: "#ffffff",
          intensity: 0.52,
          position: [1.25, 210, 42],
        },
        ...(basemap === "dark" && enableTerrain
          ? {
              terrain: {
                source: "terrainDem",
                exaggeration: terrainExaggeration,
              },
            }
          : {}),
        sources,
        layers,
      };

      const startPitch = initialPitch ?? (isTrackRef.current ? 38 : 50);
      map = new MapLibreMap({
        container: el,
        style,
        bounds: initBounds,
        fitBoundsOptions: {
          padding: fitPadding ?? { top: 64, bottom: 132, left: 48, right: 48 },
          pitch: startPitch,
          bearing: initialBearing,
          maxZoom: isTrackRef.current ? 17.6 : 15.6,
        },
        attributionControl: false,
        dragRotate: true,
        pitchWithRotate: true,
      });

      const markReady = () => {
        if (map && map.getSource("w-line")) {
          setStyleReady(true);
          syncProjectedMarkers();
        }
      };
      map.on("move", syncProjectedMarkers);
      map.on("resize", syncProjectedMarkers);
      map.on("styledata", markReady);
      map.on("load", markReady);
      map.on("error", () => {});

      mapRef.current = map;
    } catch {
      setWebglFailed(true);
    }

    return () => {
      mapRef.current = null;
      try {
        map?.remove();
      } catch {
        // ignore cleanup
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segments, enableTerrain]);

  // Re-push colors, highlights & pins whenever state updates (also allow updates once unrolled after run3d finishes)
  useEffect(() => {
    if (!styleReady || (cameraMotion === "run3d" && !unrolledRef.current)) return;
    pushSources(morphCoordsRef.current, morphFactorRef.current);
  }, [styleReady, colorMode, markers, isTrack, cameraMotion, unrolled, highlightMask, highlightColor, unrollSpanRatio, pushSources]);

  // Ambient 3D orbit & live progressive 3D Run chase-camera choreography
  useEffect(() => {
    const map = mapRef.current;
    if (!styleReady || !map || cameraMotion === "static") return;
    const coords = rolledCoords;
    if (coords.length < 2) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    if (cameraMotion === "orbit") {
      if (prefersReduced) return;
      let rafId = 0;
      let elapsed = 0;
      let lastTs = performance.now();
      const startBearing = baseBearingRef.current;
      const tick = (ts: number) => {
        const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
        lastTs = ts;
        if (!pausedRef.current) {
          elapsed += dt;
          try {
            map.setBearing((startBearing + elapsed * 10.5) % 360);
          } catch {
            return;
          }
        }
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
      return () => {
        if (rafId) window.cancelAnimationFrame(rafId);
      };
    }

    // cameraMotion === "run3d"
    const n = coords.length;
    if (prefersReduced) {
      pushSources(coords, 0);
      onRun3dProgressRef.current?.(1);
      return;
    }

    let rafId = 0;
    let elapsed = 0;
    let lastTs = performance.now();
    let smoothBearing = baseBearingRef.current;
    let finished = false;
    const duration = Math.max(2.0, run3dDurationSec);

    const shortestAngleDiff = (from: number, to: number) => {
      let d = ((to - from + 540) % 360) - 180;
      if (d < -180) d += 360;
      return d;
    };

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      if (pausedRef.current && !finished) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      elapsed = Math.min(duration, elapsed + dt);
      const frac = Math.max(0.03, Math.min(1, elapsed / duration));
      const tipIdx = Math.max(1, Math.min(n - 1, Math.floor(frac * (n - 1))));

      pushSources(coords, 0, tipIdx);
      onRun3dProgressRef.current?.(frac);

      if (frac < 0.995) {
        const prev = coords[Math.max(0, tipIdx - 3)];
        const tip = coords[tipIdx];
        const ahead = coords[Math.min(n - 1, tipIdx + 6)];
        const dLon = (ahead[0] - prev[0]) * Math.cos((tip[1] * Math.PI) / 180);
        const dLat = ahead[1] - prev[1];
        const targetBearing = (Math.atan2(dLon, dLat) * 180) / Math.PI;
        smoothBearing += shortestAngleDiff(smoothBearing, targetBearing) * Math.min(1, dt * 3.0);
        const center: [number, number] = [
          tip[0] * 0.72 + ahead[0] * 0.28,
          tip[1] * 0.72 + ahead[1] * 0.28,
        ];
        try {
          map.jumpTo({
            center,
            bearing: smoothBearing,
            pitch: isTrackRef.current ? 52 : 54,
            zoom: isTrackRef.current ? 16.3 : 14.1,
          });
        } catch {
          return;
        }
        rafId = window.requestAnimationFrame(tick);
      } else if (!finished) {
        finished = true;
        pushSources(coords, 0);
        onRun3dProgressRef.current?.(1);
        const fullBounds = computeSegBounds(coords, undefined, isTrackRef.current);
        if (fullBounds) {
          map.fitBounds(fullBounds, {
            padding: { top: 104, bottom: 215, left: 56, right: 56 },
            pitch: isTrackRef.current ? 38 : 44,
            bearing: -14,
            maxZoom: isTrackRef.current ? 16.6 : 14.3,
            duration: 1150,
          });
        }
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [styleReady, cameraMotion, rolledCoords, run3dDurationSec, pushSources]);

  // Smooth staggered Start -> Finish UNROLL morph animation (captures current coords to avoid mid-morph snap!)
  useEffect(() => {
    const map = mapRef.current;
    if (!styleReady || !map) return;
    if (unrolledCoords.length !== rolledCoords.length || rolledCoords.length < 2) return;

    const target = unrolled ? 1 : 0;
    const startVal = morphFactorRef.current;
    if (Math.abs(target - startVal) < 0.01) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const fromCoords = morphCoordsRef.current.slice();
    const destCoords = unrolled ? unrolledCoords : rolledCoords;

    const targetBounds = computeSegBounds(destCoords, undefined, isTrackRef.current);
    if (targetBounds) {
      map.fitBounds(targetBounds, {
        padding: fitPaddingRef.current ?? { top: 96, bottom: 225, left: 42, right: 42 },
        pitch: unrolled ? 50 : isTrackRef.current ? 38 : 50,
        bearing: unrolled ? 0 : baseBearingRef.current,
        maxZoom: unrolled ? 14.8 : isTrackRef.current ? 17.6 : 15.6,
        duration: prefersReduced ? 0 : 1200,
      });
    }

    const applyAt = (tGlobal: number) => {
      const n = destCoords.length;
      const next = new Array<[number, number]>(n);
      for (let i = 0; i < n; i++) {
        const order = unrolled ? i / Math.max(1, n - 1) : 1 - i / Math.max(1, n - 1);
        const localT = easeOutCubicLocal((tGlobal - order * 0.34) / 0.66);
        next[i] = [
          fromCoords[i][0] + (destCoords[i][0] - fromCoords[i][0]) * localT,
          fromCoords[i][1] + (destCoords[i][1] - fromCoords[i][1]) * localT,
        ];
      }
      morphCoordsRef.current = next;
      const factor = startVal + (target - startVal) * tGlobal;
      morphFactorRef.current = factor;
      pushSources(next, factor);
    };

    if (prefersReduced) {
      applyAt(1);
      morphFactorRef.current = target;
      return;
    }

    let rafId = 0;
    const startTs = performance.now();
    const durationMs = 1150;
    const step = (ts: number) => {
      const t = Math.min(1, (ts - startTs) / durationMs);
      applyAt(t);
      if (t < 1) rafId = window.requestAnimationFrame(step);
      else morphFactorRef.current = target;
    };
    rafId = window.requestAnimationFrame(step);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [styleReady, unrolled, unrolledCoords, rolledCoords, pushSources]);

  // Smooth camera zoom into focused stretch / peak (resolves against target unrolled/rolled geometry so it NEVER fights morph!)
  useEffect(() => {
    const map = mapRef.current;
    if (!styleReady || !map || !focusCamera) return;
    const coords = unrolledRef.current ? unrolledCoords : rolledCoords;
    if (coords.length < 2) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const duration = prefersReduced ? 0 : focusCamera.duration ?? 1100;
    const trackMode = isTrackRef.current && !unrolledRef.current;
    const defaultMaxZoom = trackMode ? 17.6 : 15.6;

    if (focusCamera.fitAll) {
      const b = computeSegBounds(coords, undefined, trackMode);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 64, bottom: 132, left: 46, right: 46 },
          pitch: focusCamera.pitch ?? (trackMode ? 38 : 50),
          bearing: focusCamera.bearing ?? (unrolledRef.current ? 0 : -14),
          maxZoom: focusCamera.maxZoom ?? defaultMaxZoom,
          duration,
        });
      }
      return;
    }

    if (focusCamera.range) {
      const b = computeSegBounds(coords, focusCamera.range, trackMode);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 76, bottom: 138, left: 56, right: 56 },
          pitch: focusCamera.pitch ?? (trackMode ? 42 : 54),
          bearing: focusCamera.bearing ?? -16,
          maxZoom: focusCamera.maxZoom ?? (trackMode ? 17.8 : 15.8),
          duration,
        });
      }
      return;
    }

    if (focusCamera.idx != null) {
      const i = Math.max(0, Math.min(coords.length - 1, focusCamera.idx));
      const pad = Math.max(5, Math.floor(coords.length * 0.1));
      const b = computeSegBounds(coords, [i - pad, i + pad], trackMode);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 76, bottom: 138, left: 56, right: 56 },
          pitch: focusCamera.pitch ?? (trackMode ? 42 : 54),
          bearing: focusCamera.bearing ?? -16,
          maxZoom: focusCamera.maxZoom ?? (trackMode ? 17.8 : 15.8),
          duration,
        });
      }
    }
  }, [styleReady, focusCamera, unrolledCoords, rolledCoords]);

  if (webglFailed) {
    return (
      <FlatRouteCard
        segments={segments}
        metrics={metrics}
        colorMode={colorMode}
        className={className}
      />
    );
  }

  return (
    <div
      className={`relative w-full h-full overflow-hidden ${className}`}
      style={{ backgroundColor: basemap === "none" ? "transparent" : bgHex }}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <div ref={containerRef} className="w-full h-full" />

      {windFlow && (
        <WindFlowOverlay
          fromDeg={windFlow.fromDeg}
          speedMs={windFlow.speedMs}
          tint={windFlow.tint}
          paused={paused}
        />
      )}

      {/* Crisp projected callout pins synced to the 3D map */}
      <div className="pointer-events-none absolute inset-0 z-20 overflow-hidden">
        {projectedMarkers.map((m) =>
          m.visible ? (
            <motion.div
              key={m.id}
              initial={{ opacity: 0, scale: 0.7 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.35, ease: WRAPPED_EASE }}
              className="absolute -translate-x-1/2 -translate-y-full will-change-transform flex flex-col items-center"
              style={{ left: `${m.x}px`, top: `${m.y - 6}px` }}
            >
              <div
                className="px-2.5 py-1 border border-black/70 shadow-xl whitespace-nowrap font-mono-tech text-[11px] font-extrabold uppercase tracking-[0.04em] flex items-center gap-1.5"
                style={{
                  backgroundColor: m.color,
                  color: m.textColor ?? "#090909",
                }}
              >
                <span>{m.label}</span>
                {m.value && <span className="opacity-85 tabular-nums">{m.value}</span>}
              </div>
              <span
                className="w-[2px] h-3"
                style={{ backgroundColor: m.color }}
                aria-hidden="true"
              />
              <span
                className="w-2.5 h-2.5 border-2 border-white"
                style={{ backgroundColor: m.color }}
                aria-hidden="true"
              />
            </motion.div>
          ) : null
        )}
      </div>
    </div>
  );
};

export const WrappedRouteMap: React.FC<WrappedRouteMapProps> = ({
  segments,
  unrollSegments = null,
  unrolled = false,
  unrollSpanRatio = 1,
  isTrack = false,
  metrics,
  colorMode,
  variant,
  basemap = "dark",
  bgHex = "#0e1015",
  enableTerrain = false,
  terrainExaggeration = 1.35,
  cameraMotion = "static",
  run3dDurationSec = 4.8,
  onRun3dProgress,
  initialPitch,
  initialBearing = -14,
  fitPadding,
  highlightMask = null,
  highlightColor = null,
  pinIdx = null,
  pinLabel,
  markers,
  focusCamera = null,
  windFlow = null,
  replayKey,
  paused = false,
  className = "",
}) => {
  if (variant === "interactive") {
    return (
      <LiveMapLibreRoute
        segments={segments}
        unrollSegments={unrollSegments}
        unrolled={unrolled}
        unrollSpanRatio={unrollSpanRatio}
        isTrack={isTrack}
        metrics={metrics}
        colorMode={colorMode}
        basemap={basemap}
        bgHex={bgHex}
        enableTerrain={enableTerrain}
        terrainExaggeration={terrainExaggeration}
        cameraMotion={cameraMotion}
        run3dDurationSec={run3dDurationSec}
        onRun3dProgress={onRun3dProgress}
        initialPitch={initialPitch}
        initialBearing={initialBearing}
        fitPadding={fitPadding}
        highlightMask={highlightMask}
        highlightColor={highlightColor}
        markers={markers}
        focusCamera={focusCamera}
        windFlow={windFlow}
        paused={paused}
        className={className}
      />
    );
  }

  return (
    <FlatRouteCard
      segments={segments}
      metrics={metrics}
      colorMode={colorMode}
      pinIdx={pinIdx}
      pinLabel={pinLabel}
      replayKey={replayKey}
      className={className}
    />
  );
};
