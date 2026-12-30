import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  variant: "card" | "interactive";
  /** Range to outline brightly while dimming the rest of the route */
  focusRange?: [number, number] | null;
  /** Color of the bright focus outline halo */
  focusOutlineColor?: string;
  /** Optional index for the pinned peak/defining marker */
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
  range?: [number, number]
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

  // Keep generous surrounding route context so the camera NEVER slams into giant bars!
  const wholeLonSpan = Math.max(0.002, wMaxLon - wMinLon);
  const wholeLatSpan = Math.max(0.002, wMaxLat - wMinLat);
  const targetMinLonSpan = Math.max(0.0038, wholeLonSpan * 0.5);
  const targetMinLatSpan = Math.max(0.0038, wholeLatSpan * 0.5);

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
  focusRange: [number, number] | null,
  focusOutlineColor: string,
  morphOverride: Array<[number, number]>,
  unrollFactor: number
) {
  const n = segs.length;
  if (n < 2 || morphOverride.length !== n) {
    return {
      lineFC: { type: "FeatureCollection" as const, features: [] },
      ribbonFC: { type: "FeatureCollection" as const, features: [] },
      focusFC: { type: "FeatureCollection" as const, features: [] },
      startEndFC: { type: "FeatureCollection" as const, features: [] },
    };
  }

  // Exact extrusion height formula matching ThermalMapViewport.tsx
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

  // Boost ribbon width & height gracefully during unroll so 3D bars read clearly
  const widthMul = 1 + unrollFactor * 0.6;
  const heightMul = 1 + unrollFactor * 0.4;
  const halfWidthDeg = 0.000125 * widthMul;

  const lineFeatures: GeoFeature[] = [];
  const ribbonFeatures: GeoFeature[] = [];
  const focusCoords: number[][] = [];
  const hasFocus = Boolean(focusRange);

  for (let i = 0; i < n - 1; i++) {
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

    const inFocus = !hasFocus || (i >= focusRange![0] && i <= focusRange![1]);
    const color = getWrappedSegmentColor(segs[i], i, colorMode, metrics);
    const heightM = Math.max(12, (smoothH[i] ?? 26) * heightMul * (inFocus ? 1.15 : 0.45));
    const opacity = inFocus ? 0.96 : 0.24;

    lineFeatures.push({
      type: "Feature",
      properties: { color, opacity },
      geometry: {
        type: "LineString",
        coordinates: [
          [aLon, aLat],
          [bLon, bLat],
        ],
      },
    });

    const cosLat = Math.max(0.2, Math.cos((aLat * Math.PI) / 180));
    const dx = (bLon - aLon) * cosLat;
    const dy = bLat - aLat;
    const len = Math.hypot(dx, dy) || 1e-6;
    const nx = (-dy / len) * (halfWidthDeg / cosLat);
    const ny = (dx / len) * halfWidthDeg;

    ribbonFeatures.push({
      type: "Feature",
      properties: { color, baseM: 0, heightM, opacity },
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

    if (hasFocus && inFocus) {
      focusCoords.push([aLon, aLat]);
      if (i === focusRange![1] || i === n - 2) focusCoords.push([bLon, bLat]);
    }
  }

  const startEndFeatures: GeoFeature[] = [
    {
      type: "Feature",
      properties: { kind: "start" },
      geometry: { type: "Point", coordinates: morphOverride[0] },
    },
    {
      type: "Feature",
      properties: { kind: "end" },
      geometry: { type: "Point", coordinates: morphOverride[n - 1] },
    },
  ];

  return {
    lineFC: { type: "FeatureCollection" as const, features: lineFeatures },
    ribbonFC: { type: "FeatureCollection" as const, features: ribbonFeatures },
    focusFC: {
      type: "FeatureCollection" as const,
      features:
        focusCoords.length >= 2
          ? [
              {
                type: "Feature",
                properties: { color: focusOutlineColor },
                geometry: { type: "LineString", coordinates: focusCoords },
              },
            ]
          : [],
    },
    startEndFC: { type: "FeatureCollection" as const, features: startEndFeatures },
  };
}

/**
 * Crisp flat HeatRunner route SVG matching ShareableCardSection.tsx (used on Slides 1 & 8).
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

    const activePinIdx = pinIdx ?? metrics.peakEffortIdx;
    const pinPt = pts[Math.max(0, Math.min(n - 1, activePinIdx))];
    const pinColor = "#f8521e";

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
    <div className={`relative w-full h-full bg-[#0a0b0d] border border-white/15 overflow-hidden ${className}`}>
      <svg
        key={String(replayKey ?? colorMode)}
        viewBox={`0 0 ${geom.W} ${geom.H}`}
        className="w-full h-full block"
      >
        <defs>
          <pattern id="hrCardGridV2" width="44" height="44" patternUnits="userSpaceOnUse">
            <path d="M 44 0 L 0 0 0 44" fill="none" stroke="rgba(255,255,255,0.05)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={geom.W} height={geom.H} fill="url(#hrCardGridV2)" />

        <path d={geom.eleArea} fill="rgba(228,218,173,0.12)" stroke="rgba(228,218,173,0.28)" strokeWidth="1" />
        {geom.eleGain >= 10 && (
          <text
            x={geom.W - 18}
            y={geom.H - 16}
            textAnchor="end"
            className="fill-[#e4daad]/75 font-mono-tech text-[11px] font-bold"
          >
            ↑ {geom.eleGain} m
          </text>
        )}

        <path d={geom.fullPath} fill="none" stroke="#040301" strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" />
        <path d={geom.fullPath} fill="none" stroke="rgba(255,255,255,0.34)" strokeWidth="8.5" strokeLinecap="round" strokeLinejoin="round" />

        {geom.coloredSegs.map((seg, i) => (
          <line
            key={i}
            x1={seg.x1}
            y1={seg.y1}
            x2={seg.x2}
            y2={seg.y2}
            stroke={seg.color}
            strokeWidth="5.4"
            strokeLinecap="round"
          />
        ))}

        <circle cx={geom.pts[0].x} cy={geom.pts[0].y} r="5.5" fill="#f5f5f3" stroke="#040301" strokeWidth="2.4" />
        <circle
          cx={geom.pts[geom.pts.length - 1].x}
          cy={geom.pts[geom.pts.length - 1].y}
          r="5.5"
          fill="#f8521e"
          stroke="#040301"
          strokeWidth="2.4"
        />

        <motion.circle
          cx={geom.pinPt.x}
          cy={geom.pinPt.y}
          r="11"
          fill="none"
          stroke={geom.pinColor}
          strokeWidth="2"
          style={{ transformBox: "fill-box", transformOrigin: "center" }}
          animate={{ scale: [0.85, 1.55, 0.85], opacity: [0.9, 0.1, 0.9] }}
          transition={{ duration: 2.0, repeat: Infinity, ease: WRAPPED_EASE }}
        />
        <circle cx={geom.pinPt.x} cy={geom.pinPt.y} r="5.5" fill={geom.pinColor} stroke="#ffffff" strokeWidth="2.4" />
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
 * close cinematic camera zoom onto highlights, focus dimming/outlining, live wind
 * streamlines, and projected sharp callout pins.
 */
const LiveMapLibreRoute: React.FC<{
  segments: DisplaySegment[];
  unrollSegments?: DisplaySegment[] | null;
  unrolled?: boolean;
  metrics: WrappedSegmentMetrics;
  colorMode: WrappedColorMode;
  focusRange?: [number, number] | null;
  focusOutlineColor?: string;
  markers?: WrappedMapMarker[];
  focusCamera?: WrappedFocusCamera | null;
  windFlow?: { fromDeg: number; speedMs: number; tint?: string } | null;
  paused?: boolean;
  className?: string;
}> = ({
  segments,
  unrollSegments = null,
  unrolled = false,
  metrics,
  colorMode,
  focusRange = null,
  focusOutlineColor = "#ffffff",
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
  const focusRangeRef = useRef(focusRange);
  focusRangeRef.current = focusRange;
  const focusOutlineRef = useRef(focusOutlineColor);
  focusOutlineRef.current = focusOutlineColor;
  const colorModeRef = useRef(colorMode);
  colorModeRef.current = colorMode;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const syncProjectedMarkers = useCallback(() => {
    const map = mapRef.current;
    const list = markersRef.current;
    const coords = morphCoordsRef.current;
    if (!map || list.length === 0 || coords.length === 0) {
      setProjectedMarkers([]);
      return;
    }
    const next = list.map((m) => {
      const idx = Math.max(0, Math.min(coords.length - 1, m.idx));
      const pt = coords[idx];
      if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) {
        return { ...m, x: -999, y: -999, visible: false };
      }
      const px = map.project(pt);
      return { ...m, x: px.x, y: px.y, visible: true };
    });
    setProjectedMarkers(next);
  }, []);

  const pushSources = useCallback(
    (coords: Array<[number, number]>, factor: number) => {
      const map = mapRef.current;
      if (!map) return;
      const lineSrc = map.getSource("w-line") as GeoJSONSource | undefined;
      if (!lineSrc) return;
      const data = buildMapLibreData(
        segments,
        metrics,
        colorModeRef.current,
        focusRangeRef.current,
        focusOutlineRef.current,
        coords,
        factor
      );
      try {
        (map.getSource("w-line") as GeoJSONSource | undefined)?.setData(data.lineFC as GeoDataArg);
        (map.getSource("w-ribbon") as GeoJSONSource | undefined)?.setData(data.ribbonFC as GeoDataArg);
        (map.getSource("w-focus") as GeoJSONSource | undefined)?.setData(data.focusFC as GeoDataArg);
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

    const initBounds = computeSegBounds(rolledCoords);
    if (!initBounds) return;

    const initData = buildMapLibreData(
      segments,
      metrics,
      colorModeRef.current,
      focusRangeRef.current,
      focusOutlineRef.current,
      rolledCoords,
      0
    );

    let map: MapLibreMap | null = null;
    try {
      const style: StyleSpecification = {
        version: 8,
        light: {
          anchor: "viewport",
          color: "#ffffff",
          intensity: 0.48,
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
          "w-line": { type: "geojson", data: initData.lineFC as GeoDataArg },
          "w-ribbon": { type: "geojson", data: initData.ribbonFC as GeoDataArg },
          "w-focus": { type: "geojson", data: initData.focusFC as GeoDataArg },
          "w-se": { type: "geojson", data: initData.startEndFC as GeoDataArg },
        },
        layers: [
          { id: "bg", type: "background", paint: { "background-color": "#0e1015" } },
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
            paint: {
              "line-color": "#040301",
              "line-width": 13,
              "line-opacity": ["*", ["get", "opacity"], 0.9],
            },
          },
          {
            id: "w-core",
            type: "line",
            source: "w-line",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": ["get", "color"],
              "line-width": 5,
              "line-opacity": ["get", "opacity"],
            },
          },
          {
            id: "w-focus-glow",
            type: "line",
            source: "w-focus",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": ["get", "color"],
              "line-width": 22,
              "line-opacity": 0.62,
            },
          },
          {
            id: "w-focus-line",
            type: "line",
            source: "w-focus",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": "#ffffff",
              "line-width": 5,
              "line-opacity": 0.98,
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
        ],
      };

      map = new MapLibreMap({
        container: el,
        style,
        bounds: initBounds,
        fitBoundsOptions: {
          padding: { top: 64, bottom: 132, left: 48, right: 48 },
          pitch: 50,
          bearing: -14,
          maxZoom: 15.6,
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
  }, [segments]);

  // Re-push colors / focus highlights / pins whenever state updates
  useEffect(() => {
    if (!styleReady) return;
    pushSources(morphCoordsRef.current, morphFactorRef.current);
  }, [styleReady, colorMode, focusRange, focusOutlineColor, markers, pushSources]);

  // Smooth staggered Start -> Finish UNROLL morph animation (guaranteed to run after styleReady!)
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

    const targetBounds = computeSegBounds(unrolled ? unrolledCoords : rolledCoords);
    if (targetBounds) {
      map.fitBounds(targetBounds, {
        padding: unrolled
          ? { top: 68, bottom: 136, left: 36, right: 36 }
          : { top: 64, bottom: 132, left: 48, right: 48 },
        pitch: unrolled ? 54 : 50,
        bearing: unrolled ? 0 : -14,
        maxZoom: 15.6,
        duration: prefersReduced ? 0 : 1200,
      });
    }

    const applyAt = (tGlobal: number) => {
      const n = rolledCoords.length;
      const next = new Array<[number, number]>(n);
      for (let i = 0; i < n; i++) {
        const order = unrolled ? i / Math.max(1, n - 1) : 1 - i / Math.max(1, n - 1);
        const localT = easeOutCubicLocal((tGlobal - order * 0.36) / 0.64);
        const mix = unrolled ? localT : 1 - localT;
        next[i] = [
          rolledCoords[i][0] + (unrolledCoords[i][0] - rolledCoords[i][0]) * mix,
          rolledCoords[i][1] + (unrolledCoords[i][1] - rolledCoords[i][1]) * mix,
        ];
      }
      morphCoordsRef.current = next;
      const factor = startVal + (target - startVal) * tGlobal;
      morphFactorRef.current = factor;
      pushSources(next, factor);
    };

    if (prefersReduced) {
      applyAt(1);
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

  // Smooth dramatic camera zoom into focused stretch / peak
  useEffect(() => {
    const map = mapRef.current;
    if (!styleReady || !map || !focusCamera) return;
    const coords = morphCoordsRef.current;
    if (coords.length < 2) return;

    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const duration = prefersReduced ? 0 : focusCamera.duration ?? 1100;

    if (focusCamera.fitAll) {
      const b = computeSegBounds(coords);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 64, bottom: 132, left: 46, right: 46 },
          pitch: focusCamera.pitch ?? 50,
          bearing: focusCamera.bearing ?? 0,
          maxZoom: focusCamera.maxZoom ?? 15.6,
          duration,
        });
      }
      return;
    }

    if (focusCamera.range) {
      const b = computeSegBounds(coords, focusCamera.range);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 76, bottom: 138, left: 56, right: 56 },
          pitch: focusCamera.pitch ?? 54,
          bearing: focusCamera.bearing ?? -16,
          maxZoom: focusCamera.maxZoom ?? 15.8,
          duration,
        });
      }
      return;
    }

    if (focusCamera.idx != null) {
      const i = Math.max(0, Math.min(coords.length - 1, focusCamera.idx));
      const pad = Math.max(5, Math.floor(coords.length * 0.1));
      const b = computeSegBounds(coords, [i - pad, i + pad]);
      if (b) {
        map.fitBounds(b, {
          padding: focusCamera.padding ?? { top: 76, bottom: 138, left: 56, right: 56 },
          pitch: focusCamera.pitch ?? 54,
          bearing: focusCamera.bearing ?? -16,
          maxZoom: focusCamera.maxZoom ?? 15.8,
          duration,
        });
      }
    }
  }, [styleReady, focusCamera]);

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
      className={`relative w-full h-full bg-[#0e1015] border border-white/15 overflow-hidden ${className}`}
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
  metrics,
  colorMode,
  variant,
  focusRange = null,
  focusOutlineColor = "#ffffff",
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
        metrics={metrics}
        colorMode={colorMode}
        focusRange={focusRange}
        focusOutlineColor={focusOutlineColor}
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
