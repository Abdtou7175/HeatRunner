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
import type { EnrichResponse, SimulateResponse } from "../types/telemetry";
import {
  analyzeRouteGeometry,
  type DisplaySegment,
  type RouteGeometryAnalysis,
} from "../utils/routeGeometry";

// Fix Vite pre-bundling breaking MapLibre's relative worker URL resolution
setWorkerUrl(maplibreWorkerUrl);

interface ThermalMapViewportProps {
  simData: SimulateResponse | null;
  enrichData: EnrichResponse | null;
  isLoading: boolean;
}

type BasemapChoice = "esri-dark" | "esri-satellite" | "osm-street" | "schematic";
type MapColorMode = "wbgt" | "s_net" | "wind";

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

function segmentColorHex(seg: DisplaySegment, colorMode: MapColorMode): string {
  if (colorMode === "s_net") {
    return interpolateStops(seg.s_net_w, [
      [-60, "#22d3ee"],
      [60, "#d7d8d8"],
      [150, "#e4daad"],
      [250, "#f59e0b"],
      [350, "#f15007"],
      [470, "#991b1b"],
    ]);
  }
  if (colorMode === "wind") {
    if (seg.deadzone || seg.v_app_ms <= 0.65) return "#b91c1c";
    if (seg.windRelation === "TAILWIND") {
      return interpolateStops(seg.v_app_ms, [
        [0.4, "#b91c1c"],
        [1.5, "#f15007"],
        [3.0, "#f59e0b"],
      ]);
    }
    if (seg.windRelation === "HEADWIND") {
      return interpolateStops(seg.v_app_ms, [
        [2.0, "#e4daad"],
        [4.5, "#38bdf8"],
        [7.5, "#06b6d4"],
      ]);
    }
    return interpolateStops(seg.v_app_ms, [
      [1.0, "#f59e0b"],
      [3.5, "#e4daad"],
      [6.0, "#38bdf8"],
    ]);
  }
  // Continuous WBGT ramp so even 1-2C tailwind vs headwind differences stand out cleanly
  return interpolateStops(seg.wbgt_eff, [
    [17.5, "#9ca3af"],
    [21.5, "#e4daad"],
    [25.5, "#f59e0b"],
    [29.0, "#f15007"],
    [33.0, "#8e1b00"],
  ]);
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
  splitActive: boolean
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
    const metricHeight =
      colorMode === "s_net"
        ? Math.max(4, (a.s_net_w + 40) * 0.14)
        : colorMode === "wind"
          ? Math.max(4, (6.5 - Math.min(6.0, a.v_app_ms)) * 9)
          : Math.max(4, (a.wbgt_eff - 16) * 3.8);
    const heightM = baseM + 10 + metricHeight;
    const color = segmentColorHex(a, colorMode);

    const props = {
      idx: a.idx,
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

    if (a.deadzone) {
      deadzoneFeatures.push({
        type: "Feature",
        properties: { idx: a.idx },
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

  const startFinishClose = Math.hypot(pEnd.x - pStart.x, pEnd.y - pStart.y) < 58;
  drawCanvasTag(
    ctx,
    pStart.x,
    pStart.y - (startFinishClose ? 20 : 14),
    "START",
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
      "FINISH",
      "#f8521e",
      "rgba(4,3,1,0.92)",
      "#e4daad",
      width,
      height
    );
  }

  // Turnaround + Outbound / Return midpoint directional wind callouts
  if (analysis.isOutAndBack && analysis.turnaroundIdx !== null) {
    const tIdx = analysis.turnaroundIdx;
    const pTurn = projected[tIdx];
    if (pTurn) {
      drawDot(pTurn, "#f8521e", "#ffffff");
      drawCanvasTag(
        ctx,
        pTurn.x,
        pTurn.y - 16,
        `180° TURN · ${analysis.turnaroundKm ?? "?"} KM`,
        "#f8521e",
        "rgba(4,3,1,0.95)",
        "#f8521e",
        width,
        height
      );
    }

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
      drawCanvasTag(
        ctx,
        lx,
        ly,
        `${prefix} · ${windLabel}`,
        accent,
        "rgba(4,3,1,0.9)",
        accent,
        width,
        height
      );
    };

    if (analysis.outboundStats) {
      drawLegCallout(outMidIdx, "▶ GOING", analysis.outboundStats.dominantWind);
    }
    if (analysis.returnStats) {
      drawLegCallout(retMidIdx, "▶ BACK", analysis.returnStats.dominantWind);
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

export const ThermalMapViewport: React.FC<ThermalMapViewportProps> = ({
  simData,
  enrichData,
  isLoading,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const schematicCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);

  const [basemap, setBasemap] = useState<BasemapChoice>("esri-dark");
  const [colorMode, setColorMode] = useState<MapColorMode>("wbgt");
  const [splitLanes, setSplitLanes] = useState<boolean>(true);
  const [mapBearing, setMapBearing] = useState<number>(-15);
  const [hoveredSeg, setHoveredSeg] = useState<{
    seg: DisplaySegment;
    x: number;
    y: number;
  } | null>(null);

  const rawSegments = simData?.segments ?? [];
  const analysis = useMemo(
    () => analyzeRouteGeometry(rawSegments, splitLanes),
    [rawSegments, splitLanes]
  );

  const analysisRef = useRef<RouteGeometryAnalysis>(analysis);
  analysisRef.current = analysis;
  const colorModeRef = useRef<MapColorMode>(colorMode);
  colorModeRef.current = colorMode;
  const splitLanesRef = useRef<boolean>(splitLanes);
  splitLanesRef.current = splitLanes;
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
    } = buildRouteGeoJson(curAnalysis, colorModeRef.current, splitLanesRef.current);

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
        ctx.strokeStyle = segmentColorHex(segs[i], colorModeRef.current);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
      }
    }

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
      splitLanesRef.current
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

      map.on("mousemove", (e: MapLayerMouseEvent) => {
        const activeLayers = ["thermal-ribbon-3d", "thermal-line-core"].filter((id) =>
          Boolean(map.getLayer(id))
        );
        const feats = activeLayers.length
          ? map.queryRenderedFeatures(e.point, { layers: activeLayers })
          : [];
        const feat = feats[0];
        if (feat && feat.properties) {
          const idx = Number(feat.properties.idx);
          const matched = analysisRef.current.segments[idx];
          if (matched) {
            setHoveredSeg({ seg: matched, x: e.point.x, y: e.point.y });
            return;
          }
        }

        // Screen-space nearest-segment fallback picking on visually separated lanes
        const segs = analysisRef.current.segments;
        if (segs.length >= 2) {
          let best: DisplaySegment | null = null;
          let bestD2 = 360; // ~19px radius
          for (const s of segs) {
            const pt = map.project([s.visLon, s.visLat]);
            const d2 = (pt.x - e.point.x) ** 2 + (pt.y - e.point.y) ** 2;
            if (d2 < bestD2) {
              bestD2 = d2;
              best = s;
            }
          }
          if (best) {
            setHoveredSeg({ seg: best, x: e.point.x, y: e.point.y });
            return;
          }
        }
        setHoveredSeg(null);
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

    // Adjust line width subtly when toggling split mode
    const isSplit = splitLanes && analysis.hasOverlap;
    if (map.getLayer("thermal-line-core")) {
      map.setPaintProperty("thermal-line-core", "line-width", isSplit ? 4.2 : 5.0);
      map.setPaintProperty("thermal-outline-halo", "line-width", isSplit ? 6.2 : 7.5);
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
      ctx.strokeStyle = segmentColorHex(a, colorMode);
      ctx.lineWidth = splitLanes && analysis.hasOverlap ? 5.5 : 7;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }

    drawRouteAnnotations(ctx, rect.width, rect.height, project2D, analysis, hoveredSeg?.seg ?? null, true);
  }, [analysis, basemap, colorMode, splitLanes, hoveredSeg]);

  // Trigger map overlay repaint when hover changes in MapLibre mode
  useEffect(() => {
    if (basemap !== "schematic" && mapRef.current) {
      drawProjectedOverlay(mapRef.current);
    }
  }, [hoveredSeg, basemap]);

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

  const summary = simData?.summary;
  const distKm = ((rawSegments.length * 50) / 1000).toFixed(1);

  return (
    <section
      id="sec-viewport"
      className="col-span-12 bg-[var(--black-carbon)] text-[var(--grey-paper)] flex flex-col min-h-[540px]"
      aria-label="3D Thermal Ribbon Visualization"
    >
      <div className="px-5 py-3 border-b border-[var(--grey-dark)] flex flex-wrap justify-between items-center gap-2 font-mono-tech text-xs">
        <span className="font-bold uppercase">Route Thermal Map</span>
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              ["esri-dark", "Dark Map"],
              ["esri-satellite", "Satellite"],
              ["osm-street", "OSM Street"],
              ["schematic", "2D Grid"],
            ] as Array<[BasemapChoice, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setBasemap(id)}
              className={`border px-2 py-1 text-[11px] uppercase cursor-pointer whitespace-nowrap shrink-0 ${
                basemap === id
                  ? "border-[var(--orange-safety)] bg-[var(--orange-safety)] text-[var(--black-ink)] font-bold"
                  : "border-[var(--grey-mid)] text-[var(--grey-paper)] hover:bg-[var(--grey-dark)]"
              }`}
            >
              {label}
            </button>
          ))}
          <span className="text-[var(--orange-safety)] font-bold whitespace-nowrap ml-2 tabular-nums">
            {rawSegments.length} × 50M ({distKm} KM)
          </span>
        </div>
      </div>

      {/* Sub-toolbar: Map Layer Coloring & Out-and-Back Lane Separation */}
      <div className="px-5 py-2 border-b border-[var(--grey-dark)] bg-[#141414] flex flex-wrap justify-between items-center gap-2 font-mono-tech text-[11px]">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[var(--grey-mid)] mr-1">LAYER:</span>
          {(
            [
              ["wbgt", "WBGT (°C)"],
              ["s_net", "Heat Storage (S)"],
              ["wind", "Wind Relief (v_app)"],
            ] as Array<[MapColorMode, string]>
          ).map(([modeId, label]) => (
            <button
              key={modeId}
              type="button"
              onClick={() => setColorMode(modeId)}
              className={`border px-2 py-0.5 text-[11px] cursor-pointer whitespace-nowrap shrink-0 ${
                colorMode === modeId
                  ? "border-[var(--white)] bg-[var(--white)] text-[var(--black-ink)] font-bold"
                  : "border-[var(--grey-dark)] text-[var(--grey-paper)] hover:border-[var(--grey-mid)]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {analysis.isOutAndBack && (
            <span className="text-[var(--cream-tab)] whitespace-nowrap">
              Out &amp; Back · Turnaround {analysis.turnaroundKm} km
            </span>
          )}
          <button
            type="button"
            onClick={() => setSplitLanes((v) => !v)}
            title="Offset overlapping going and coming-back tracks into parallel lanes"
            className={`border px-2.5 py-0.5 text-[11px] uppercase cursor-pointer whitespace-nowrap shrink-0 ${
              splitLanes && analysis.hasOverlap
                ? "border-[var(--orange-vivid)] bg-[var(--orange-vivid)] text-[var(--black-ink)] font-bold"
                : splitLanes
                  ? "border-[var(--grey-mid)] bg-[#1e1e1e] text-[var(--grey-paper)]"
                  : "border-[var(--grey-dark)] text-[var(--grey-mid)] hover:text-[var(--white)]"
            }`}
          >
            {analysis.hasOverlap
              ? splitLanes
                ? `Split Lanes (${Math.round(analysis.laneOffsetM * 2)}m)`
                : "Exact GPS"
              : splitLanes
                ? "Split Lanes"
                : "Exact GPS"}
          </button>
        </div>
      </div>

      <div className="relative flex-1 h-[440px] min-h-[440px] bg-[#181b20] overflow-hidden cursor-crosshair">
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

        <div className="absolute top-3 left-3.5 right-3.5 flex flex-wrap justify-between gap-2 pointer-events-none z-10 font-mono-tech text-[11px]">
          <div className="bg-[#0f0f0f]/90 border border-[var(--grey-mid)] px-2.5 py-1 tabular-nums">
            AIR: <strong className="text-[var(--orange-safety)]">{summary ? `${summary.ta_mean_c}°C` : "--"}</strong>
            {" · "}
            RH: <strong className="text-[var(--orange-safety)]">{summary ? `${summary.rh_mean_pct}%` : "--"}</strong>
            {" · "}
            DEW: <strong className="text-[var(--orange-safety)]">{summary ? `${summary.td_mean_c}°C` : "--"}</strong>
          </div>
          <div className="bg-[#0f0f0f]/90 border border-[var(--grey-mid)] px-2.5 py-1 flex items-center gap-2 tabular-nums">
            {summary && (
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                className="shrink-0"
                style={{
                  transform: `rotate(${
                    ((summary.wind_from_mean_deg + 180 - (basemap === "schematic" ? 0 : mapBearing)) % 360 +
                      360) %
                    360
                  }deg)`,
                }}
                aria-label={`Wind blowing toward ${Math.round((summary.wind_from_mean_deg + 180) % 360)} degrees`}
              >
                <path
                  d="M12 2L17 11H13.5V22H10.5V11H7L12 2Z"
                  fill="#f8521e"
                />
              </svg>
            )}
            <span>
              WIND FROM{" "}
              <strong className="text-[var(--orange-safety)]">
                {summary ? `${summary.wind_from_mean_deg}°` : "--"}
              </strong>{" "}
              →{" "}
              <strong className="text-[var(--white)]">
                {summary ? `${Math.round((summary.wind_from_mean_deg + 180) % 360)}°` : "--"}
              </strong>
              {" · "}
              DZ: <strong className="text-[var(--orange-safety)]">{summary?.deadzone_count ?? 0} SEGS</strong>
            </span>
          </div>
        </div>

        {hoveredSeg && (
          <div
            className="absolute z-20 pointer-events-none bg-[#040301]/95 text-[var(--white)] border border-[var(--orange-safety)] px-3 py-2 font-mono-tech text-[11px] leading-relaxed min-w-[285px] tabular-nums"
            style={{
              left: `${Math.min(hoveredSeg.x + 14, 410)}px`,
              top: `${Math.max(hoveredSeg.y - 62, 12)}px`,
            }}
          >
            <div className="font-bold text-[var(--orange-vivid)] flex justify-between gap-2">
              <span>
                SEG #{hoveredSeg.seg.idx} ({(hoveredSeg.seg.cumDistM / 1000).toFixed(2)} KM)
              </span>
              <span>
                {hoveredSeg.seg.leg === "outbound"
                  ? "GOING (OUT)"
                  : hoveredSeg.seg.leg === "return"
                    ? "COMING BACK"
                    : "LOOP"}{" "}
                · {hoveredSeg.seg.windRelation}
              </span>
            </div>
            <div>
              {hoveredSeg.seg.surface.toUpperCase()} · HDG {Math.round(hoveredSeg.seg.bearing)}° · ALB{" "}
              {hoveredSeg.seg.albedo}
            </div>
            <div>
              Pace: <strong>{(() => {
                const v = hoveredSeg.seg.v_seg_ms;
                const spk = Math.round(1000 / Math.max(0.5, v));
                return `${Math.floor(spk / 60)}:${String(spk % 60).padStart(2, "0")}/km`;
              })()}</strong> ({hoveredSeg.seg.v_seg_ms} m/s)
              {hoveredSeg.seg.hr != null && <> · HR: <strong>{Math.round(hoveredSeg.seg.hr)} bpm</strong></>}
              {hoveredSeg.seg.cadence != null && <> · Cad: <strong>{Math.round(hoveredSeg.seg.cadence)}</strong></>}
            </div>
            <div>
              T_a: <strong>{hoveredSeg.seg.ta_c}°C</strong> · RH: <strong>{hoveredSeg.seg.rh_pct}%</strong> · T_d:{" "}
              <strong>{hoveredSeg.seg.td_c}°C</strong>
            </div>
            <div>
              WBGT: <strong className="text-[var(--orange-safety)]">{hoveredSeg.seg.wbgt_eff}°C</strong> · T_nw:{" "}
              {hoveredSeg.seg.tnw_c}°C · T_g: {hoveredSeg.seg.tg_c}°C
            </div>
            <div>
              Wind From {hoveredSeg.seg.wind_from_deg}° ({hoveredSeg.seg.wind_10m_ms} m/s) · v_app:{" "}
              <strong>{hoveredSeg.seg.v_app_ms} m/s</strong>{" "}
              {hoveredSeg.seg.deadzone && (
                <span className="text-[var(--orange-vivid)] font-bold">[DEAD-ZONE]</span>
              )}
            </div>
            <div>
              M-W: {hoveredSeg.seg.h_prod_w}W · S_net:{" "}
              <strong className="text-[var(--orange-safety)]">{hoveredSeg.seg.s_net_w}W</strong> · Sweat:{" "}
              {hoveredSeg.seg.sweat_l_hr} L/hr
            </div>
          </div>
        )}

        {isLoading && (
          <div className="absolute inset-0 bg-[#040301]/65 z-20 flex items-center justify-center font-mono-tech text-xs text-[var(--orange-vivid)]">
            CALCULATING HEAT STRAIN...
          </div>
        )}
      </div>

      {/* Outbound vs Return Wind & Heat Comparison Strip when Out-and-Back detected */}
      {analysis.isOutAndBack && analysis.outboundStats && analysis.returnStats && (
        <div className="border-t border-[var(--grey-dark)] bg-[#141414] grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-[var(--grey-dark)] font-mono-tech text-[11px] tabular-nums">
          <div className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-[var(--orange-vivid)]">
                ▶ GOING ({analysis.outboundStats.kmRange})
              </span>
              <span className="text-[var(--grey-mid)] ml-2">{analysis.outboundStats.dominantWind}</span>
            </div>
            <div className="text-[var(--grey-paper)]">
              v_app <strong>{analysis.outboundStats.meanVAppMs} m/s</strong> · WBGT{" "}
              <strong>{analysis.outboundStats.meanWbgtC}°C</strong> · S_net{" "}
              <strong className="text-[var(--orange-safety)]">
                {analysis.outboundStats.meanSNetW > 0
                  ? `+${analysis.outboundStats.meanSNetW}W`
                  : `${analysis.outboundStats.meanSNetW}W`}
              </strong>
            </div>
          </div>

          <div className="px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold text-[#22d3ee]">
                ▶ COMING BACK ({analysis.returnStats.kmRange})
              </span>
              <span className="text-[var(--grey-mid)] ml-2">{analysis.returnStats.dominantWind}</span>
            </div>
            <div className="text-[var(--grey-paper)]">
              v_app <strong>{analysis.returnStats.meanVAppMs} m/s</strong> · WBGT{" "}
              <strong>{analysis.returnStats.meanWbgtC}°C</strong> · S_net{" "}
              <strong className="text-[#22d3ee]">
                {analysis.returnStats.meanSNetW > 0
                  ? `+${analysis.returnStats.meanSNetW}W`
                  : `${analysis.returnStats.meanSNetW}W`}
              </strong>
            </div>
          </div>
        </div>
      )}

      <div className="flex flex-wrap justify-between items-center gap-3 border-t border-[var(--grey-dark)] px-5 py-2.5 bg-[#0a0a0a] font-mono-tech text-[11px]">
        {colorMode === "wbgt" && (
          <div className="flex items-center gap-2">
            <span>WBGT_eff:</span>
            <span>18°C</span>
            <div
              className="w-[140px] h-2.5 border border-[var(--grey-mid)]"
              style={{
                background: "linear-gradient(90deg, #9ca3af 0%, #e4daad 30%, #f59e0b 58%, #f15007 80%, #8e1b00 100%)",
              }}
            />
            <span>33°C+</span>
          </div>
        )}
        {colorMode === "s_net" && (
          <div className="flex items-center gap-2">
            <span>Net Heat (S_net):</span>
            <span>≤0W</span>
            <div
              className="w-[140px] h-2.5 border border-[var(--grey-mid)]"
              style={{
                background: "linear-gradient(90deg, #22d3ee 0%, #e4daad 38%, #f59e0b 65%, #f15007 85%, #991b1b 100%)",
              }}
            />
            <span>470W+</span>
          </div>
        )}
        {colorMode === "wind" && (
          <div className="flex flex-wrap items-center gap-3">
            <span>Airflow:</span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 bg-[#06b6d4] inline-block border border-[var(--grey-mid)]" /> Headwind Cooling
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 bg-[#e4daad] inline-block border border-[var(--grey-mid)]" /> Crosswind
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 bg-[#f15007] inline-block border border-[var(--grey-mid)]" /> Tailwind Trap
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="w-2.5 h-2.5 bg-[#b91c1c] inline-block border border-[var(--grey-mid)]" /> Dead-Zone
            </span>
          </div>
        )}
      </div>
    </section>
  );
};
