import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { RotateCcw } from "lucide-react";
import type { FitnessStimulusBand } from "../../types/telemetry";
import type { FitnessHistoryPoint, WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideFitnessProps {
  data: WrappedInsightsData;
  paused?: boolean;
  onInteractChange?: (interacting: boolean) => void;
}

const BAND_META: Array<{ id: FitnessStimulusBand; label: string; color: string }> = [
  { id: "easy", label: "Easy", color: "#6a6c6f" },
  { id: "base", label: "Base", color: "#c87b16" },
  { id: "threshold", label: "Threshold", color: "#f15007" },
  { id: "high", label: "High", color: "#8e1b00" },
];

const BAND_COLOR_MAP: Record<FitnessStimulusBand, string> = {
  easy: "#6a6c6f",
  base: "#c87b16",
  threshold: "#f15007",
  high: "#8e1b00",
};

const BAND_POINTER_PCT: Record<FitnessStimulusBand, number> = {
  easy: 12.5,
  base: 37.5,
  threshold: 62.5,
  high: 87.5,
};

const DASHBOARD_SCALE_BG =
  "linear-gradient(90deg, #5d6068 0%, #83868e 26%, #b8b2a2 52%, #d9915d 78%, #dc5829 100%)";

const DASHBOARD_FITNESS_SCALE_BG =
  "linear-gradient(90deg, #5d6068 0%, #83868e 35%, #b8b2a2 62%, #d9915d 84%, #dc5829 100%)";

function formatShortDate(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatRunDelta(v: number): string {
  if (Math.abs(v) < 0.05) return "Steady";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const c = clamp01(t);
  return 1 - Math.pow(1 - c, 3);
}

function easeInOutCubic(t: number): number {
  const c = clamp01(t);
  return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
}

function easeOutBack(t: number): number {
  const c = clamp01(t);
  const c1 = 1.95;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

interface AnimatedLeverScaleProps {
  background: string;
  pct: number;
  prevPct: number;
  showTravel: boolean;
  ticks?: number[];
  highlightTick?: number;
  labels: React.ReactNode;
  glow?: boolean;
}

/**
 * Lively animated dashboard lever with spring overshoot, ghost "before" marker,
 * and glowing sweep trail showing exactly how far today's run moved the needle!
 */
const AnimatedLeverScale: React.FC<AnimatedLeverScaleProps> = ({
  background,
  pct,
  prevPct,
  showTravel,
  ticks = [],
  highlightTick,
  labels,
  glow = false,
}) => {
  const clamped = Math.max(2, Math.min(98, pct));
  const clampedPrev = Math.max(2, Math.min(98, prevPct));
  const travelLeft = Math.min(clamped, clampedPrev);
  const travelWidth = Math.abs(clamped - clampedPrev);

  return (
    <div className="pt-0.5 select-none">
      {/* Pointer arrow with energetic bounce & glow */}
      <div className="relative h-3.5 w-full" aria-hidden="true">
        {showTravel && travelWidth > 1.2 && (
          <div
            className="absolute top-1 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-white/50"
            style={{ left: `${clampedPrev}%` }}
          />
        )}
        <div
          className="absolute top-0 -translate-x-1/2 flex flex-col items-center will-change-transform"
          style={{ left: `${clamped}%` }}
        >
          <span
            className="w-0 h-0 border-x-[6px] border-t-[8px] border-x-transparent transition-colors duration-200"
            style={{
              borderTopColor: glow ? "#f8521e" : "#ffffff",
              filter: glow ? "drop-shadow(0 0 8px rgba(248,82,30,0.9))" : undefined,
            }}
          />
        </div>
      </div>

      {/* Gradient track with animated travel highlight bridge */}
      <div className="relative h-3 sm:h-2.5 w-full overflow-hidden" style={{ background }}>
        {ticks.map((tick) => (
          <span
            key={tick}
            className="absolute top-0 bottom-0 w-px bg-white/55"
            style={{ left: `${tick}%` }}
            aria-hidden="true"
          />
        ))}
        {highlightTick != null && (
          <span
            className="absolute top-0 bottom-0 w-[1.5px] -translate-x-1/2 bg-white/95"
            style={{ left: `${highlightTick}%` }}
            aria-hidden="true"
          />
        )}
        <span
          className="absolute top-0 bottom-0 right-0 bg-[#0c0f16]/50"
          style={{ left: `${clamped}%` }}
          aria-hidden="true"
        />
        {showTravel && travelWidth > 0.6 && (
          <span
            className="absolute top-0 bottom-0"
            style={{
              left: `${travelLeft}%`,
              width: `${travelWidth}%`,
              backgroundColor: "rgba(255,255,255,0.42)",
              boxShadow: glow ? "0 0 14px rgba(248,82,30,0.9)" : undefined,
            }}
            aria-hidden="true"
          />
        )}
        {showTravel && (
          <span
            className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-white/65"
            style={{ left: `${clampedPrev}%` }}
            aria-hidden="true"
          />
        )}
        <span
          className="absolute top-0 bottom-0 w-[3.5px] -translate-x-1/2"
          style={{
            left: `${clamped}%`,
            backgroundColor: glow ? "#f8521e" : "#ffffff",
            boxShadow: glow ? "0 0 14px rgba(248,82,30,0.95)" : undefined,
          }}
        />
      </div>

      {labels}
    </div>
  );
};

interface ChartProps {
  history: FitnessHistoryPoint[];
  priorPeakCtl: number;
  ctlDelta: number;
  isNewPeak: boolean;
  elapsed: number;
  onScrubIdx: (idx: number | null) => void;
  hoveredIdx: number | null;
}

const ZoomingFitnessChart: React.FC<ChartProps> = ({
  history,
  priorPeakCtl,
  ctlDelta,
  isNewPeak,
  elapsed,
  onScrubIdx,
  hoveredIdx,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);

  const bounds = useMemo(() => {
    const n = history.length;
    if (n < 2) return null;

    const zoomStartIdx = Math.max(0, n - 7);
    const tail7 = history.slice(zoomStartIdx);
    const allCtls = history.map((d) => d.ctl);
    const tailCtls = tail7.map((d) => d.ctl);

    const tMinRaw = Math.min(...tailCtls);
    const tMaxRaw = Math.max(...tailCtls);
    const tSpan = Math.max(0.6, tMaxRaw - tMinRaw);
    const yMin7 = Math.max(0, tMinRaw - tSpan * 0.35);
    const yMax7 = tMaxRaw + tSpan * 0.52;

    const fMinRaw = Math.min(...allCtls);
    const fMaxRaw = Math.max(...allCtls, priorPeakCtl > 0 ? priorPeakCtl : 0);
    const fSpan = Math.max(2.0, fMaxRaw - fMinRaw);
    const yMin30 = Math.max(0, fMinRaw - fSpan * 0.22);
    const yMax30 = fMaxRaw + fSpan * 0.2;

    const maxLoad = Math.max(30, ...history.map((d) => d.dailyLoad));
    return { n, zoomStartIdx, yMin7, yMax7, yMin30, yMax30, maxLoad };
  }, [history, priorPeakCtl]);

  const zoomOutT = easeInOutCubic((elapsed - 2.05) / 1.05);

  const viewWindow = useMemo(() => {
    if (!bounds) return null;
    const W = 720;
    const H = 224;
    const padL = 40;
    const padR = 20;
    const padT = 32;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const startIdxF = lerp(bounds.zoomStartIdx, 0, zoomOutT);
    const endIdxF = bounds.n - 1;
    const spanIdx = Math.max(1, endIdxF - startIdxF);

    const yMin = lerp(bounds.yMin7, bounds.yMin30, zoomOutT);
    const yMax = lerp(bounds.yMax7, bounds.yMax30, zoomOutT);
    const ySpan = Math.max(0.35, yMax - yMin);

    const xOf = (i: number) => padL + ((i - startIdxF) / spanIdx) * plotW;
    const yOf = (v: number) => padT + (1 - (v - yMin) / ySpan) * plotH;

    return { W, H, padL, padR, padT, plotW, plotH, startIdxF, spanIdx, yMin, yMax, xOf, yOf };
  }, [bounds, zoomOutT]);

  const handlePointerScrub = useCallback(
    (clientX: number) => {
      if (!viewWindow || !bounds || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * viewWindow.W;
      const ratio = clamp01((svgX - viewWindow.padL) / Math.max(1, viewWindow.plotW));
      const idx = Math.round(viewWindow.startIdxF + ratio * viewWindow.spanIdx);
      onScrubIdx(Math.max(0, Math.min(bounds.n - 1, idx)));
    },
    [viewWindow, bounds, onScrubIdx]
  );

  if (!bounds || !viewWindow) return null;

  const { W, H, padL, padR, padT, plotW, plotH, xOf, yOf, yMin, yMax } = viewWindow;
  const baseY = padT + plotH;

  const pts = history.map((d, i) => ({
    ...d,
    idx: i,
    x: xOf(i),
    y: yOf(d.ctl),
    targetBarH: d.dailyLoad > 1 ? Math.max(4, (d.dailyLoad / bounds.maxLoad) * (plotH * 0.42)) : 0,
    color: BAND_COLOR_MAP[d.band] ?? "#6a6c6f",
  }));

  const prevPt = pts[pts.length - 2];
  const lastPt = pts[pts.length - 1];

  const buildT = easeOutCubic(elapsed / 0.98);
  const startDraw = bounds.zoomStartIdx;
  const endDraw = pts.length - 2;
  const drawHeadF = lerp(startDraw, endDraw, buildT);
  const basePts = pts.slice(0, endDraw + 1);

  const visibleBase: Array<{ x: number; y: number }> = [];
  for (let i = 0; i <= endDraw; i++) {
    if (i <= Math.floor(drawHeadF)) {
      visibleBase.push({ x: basePts[i].x, y: basePts[i].y });
    }
  }
  if (Math.floor(drawHeadF) < endDraw) {
    const aIdx = Math.floor(drawHeadF);
    const frac = drawHeadF - aIdx;
    const a = basePts[aIdx];
    const b = basePts[aIdx + 1];
    visibleBase.push({ x: lerp(a.x, b.x, frac), y: lerp(a.y, b.y, frac) });
  }

  const basePathD = visibleBase
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const baseAreaD =
    visibleBase.length >= 2
      ? `${basePathD} L${visibleBase[visibleBase.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${visibleBase[0].x.toFixed(1)},${baseY.toFixed(1)} Z`
      : "";

  const surgeRaw = clamp01((elapsed - 1.1) / 0.56);
  const surgeT = easeOutBack(surgeRaw);
  const surgeLineT = clamp01(surgeT);
  const surgeX = lerp(prevPt.x, lastPt.x, surgeLineT);
  const surgeY = lerp(prevPt.y, lastPt.y, surgeT);
  const isUpOrFlat = ctlDelta >= -0.049;
  const surgeColor = isUpOrFlat ? "#f8521e" : "#38bdf8";

  const surgeAreaD =
    surgeRaw > 0
      ? `M${prevPt.x.toFixed(1)},${prevPt.y.toFixed(1)} L${surgeX.toFixed(1)},${surgeY.toFixed(1)} L${surgeX.toFixed(1)},${baseY.toFixed(1)} L${prevPt.x.toFixed(1)},${baseY.toFixed(1)} Z`
      : "";

  const burst1 = clamp01((elapsed - 1.54) / 0.85);
  const burst2 = clamp01((elapsed - 1.72) / 0.85);
  const badgePop = clamp01((elapsed - 1.48) / 0.42);
  const badgeScale = badgePop > 0 ? easeOutBack(badgePop) : 0;

  const badgeText = isNewPeak
    ? `New peak ${formatRunDelta(ctlDelta)}`
    : `${formatRunDelta(ctlDelta)} fitness`;
  const badgeW = badgeText.length > 12 ? 128 : 108;
  const badgeH = 26;
  const badgeX = Math.max(padL + 6, lastPt.x - badgeW - 14);
  const badgeY = Math.max(6, Math.min(baseY - badgeH - 8, lastPt.y - badgeH - 12));

  const ticks = [yMin, (yMin + yMax) / 2, yMax].map((v) => ({ v, y: yOf(v) }));
  const showBestLine = priorPeakCtl > yMin && priorPeakCtl < yMax + 0.5 && zoomOutT > 0.2;
  const bestY = yOf(Math.min(yMax, priorPeakCtl));
  const firstVisIdx = Math.max(0, Math.round(viewWindow.startIdxF));
  const midVisIdx = Math.round((firstVisIdx + pts.length - 1) / 2);
  const activePt = hoveredIdx != null ? pts[hoveredIdx] : lastPt;
  const barW = Math.max(5, Math.min(18, (plotW / Math.max(6, viewWindow.spanIdx + 1)) * 0.62));

  return (
    <svg
      ref={svgRef}
      viewBox={`0 0 ${W} ${H}`}
      className="w-full flex-1 min-h-0 block touch-none"
      onPointerMove={(e) => {
        e.stopPropagation();
        handlePointerScrub(e.clientX);
      }}
      onPointerDown={(e) => {
        e.stopPropagation();
        handlePointerScrub(e.clientX);
      }}
      onPointerUp={(e) => e.stopPropagation()}
    >
      <defs>
        <clipPath id="fitPlotClipV2">
          <rect x={padL - 4} y={0} width={plotW + 10} height={H} />
        </clipPath>
        <linearGradient id="dashFitBaseAreaZ2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#e4daad" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#e4daad" stopOpacity="0.01" />
        </linearGradient>
        <linearGradient id="dashFitSurgeAreaZ2" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={surgeColor} stopOpacity="0.58" />
          <stop offset="100%" stopColor={surgeColor} stopOpacity="0.06" />
        </linearGradient>
        <filter id="dashFitGlowZ2" x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="3.6" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {ticks.map((t, idx) => (
        <g key={idx}>
          <line
            x1={padL}
            x2={W - padR}
            y1={t.y}
            y2={t.y}
            stroke="rgba(255,255,255,0.08)"
            strokeDasharray="3 5"
          />
          <text
            x={padL - 8}
            y={t.y + 4}
            textAnchor="end"
            className="fill-white/45 font-mono-tech text-[11px] font-bold tabular-nums"
          >
            {zoomOutT < 0.5 ? t.v.toFixed(1) : Math.round(t.v)}
          </text>
        </g>
      ))}

      <text
        x={padL + 4}
        y={16}
        className="fill-white/45 font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em]"
      >
        {zoomOutT < 0.35 ? "Last 7 days (zoomed)" : "30-day context"}
      </text>

      <g clipPath="url(#fitPlotClipV2)">
        {showBestLine && (
          <g opacity={clamp01((zoomOutT - 0.2) / 0.6)}>
            <line
              x1={padL}
              x2={W - padR}
              y1={bestY}
              y2={bestY}
              stroke="rgba(248,82,30,0.45)"
              strokeWidth={1.1}
              strokeDasharray="4 4"
            />
            <text
              x={W - padR - 2}
              y={Math.max(12, bestY - 5)}
              textAnchor="end"
              className="fill-[#f8521e]/90 font-mono-tech text-[10px] font-bold"
            >
              Best
            </text>
          </g>
        )}

        {pts.map((pt) => {
          if (pt.targetBarH <= 0) return null;
          const isFinal = pt.idx === pts.length - 1;
          const localT = isFinal
            ? clamp01((elapsed - 1.1) / 0.44)
            : pt.idx < startDraw
              ? zoomOutT
              : clamp01((drawHeadF - pt.idx + 0.85) / 1.2);
          if (localT <= 0) return null;
          const grow = isFinal ? easeOutBack(localT) : easeOutCubic(localT);
          const barH = Math.max(0, pt.targetBarH * grow);
          return (
            <rect
              key={pt.dateIso}
              x={pt.x - barW / 2}
              y={baseY - barH}
              width={barW}
              height={barH}
              rx={1}
              fill={isFinal ? surgeColor : pt.color}
              fillOpacity={isFinal ? 0.96 : 0.62}
              stroke={isFinal ? "#ffffff" : "none"}
              strokeOpacity={isFinal ? 0.75 : 0}
              strokeWidth={isFinal ? 1 : 0}
            />
          );
        })}

        {baseAreaD && <path d={baseAreaD} fill="url(#dashFitBaseAreaZ2)" />}
        {basePathD && (
          <path
            d={basePathD}
            fill="none"
            stroke="#e4daad"
            strokeWidth={zoomOutT < 0.5 ? 3.2 : 2.6}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {hoveredIdx != null && (
          <line
            x1={activePt.x}
            x2={activePt.x}
            y1={padT}
            y2={baseY}
            stroke="rgba(255,255,255,0.45)"
            strokeWidth={1}
          />
        )}

        {elapsed >= 0.9 && (
          <circle
            cx={prevPt.x}
            cy={prevPt.y}
            r={4.2}
            fill="#e4daad"
            stroke="#0f1014"
            strokeWidth={2}
          />
        )}

        {surgeRaw > 0 && (
          <>
            <path d={surgeAreaD} fill="url(#dashFitSurgeAreaZ2)" />
            <line
              x1={prevPt.x}
              y1={prevPt.y}
              x2={surgeX}
              y2={surgeY}
              stroke={surgeColor}
              strokeWidth={zoomOutT < 0.5 ? 6 : 4.6}
              strokeLinecap="round"
              filter="url(#dashFitGlowZ2)"
            />
          </>
        )}

        {burst1 > 0 && burst1 < 1 && (
          <circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={28}
            fill="none"
            stroke={surgeColor}
            strokeWidth={2.6}
            style={{
              transformBox: "fill-box",
              transformOrigin: "center",
              transform: `scale(${0.2 + burst1 * 1.35})`,
              opacity: (1 - burst1) * 0.94,
            }}
          />
        )}
        {burst2 > 0 && burst2 < 1 && (
          <circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={28}
            fill="none"
            stroke="#ffffff"
            strokeWidth={1.6}
            style={{
              transformBox: "fill-box",
              transformOrigin: "center",
              transform: `scale(${0.18 + burst2 * 1.05})`,
              opacity: (1 - burst2) * 0.7,
            }}
          />
        )}

        {elapsed >= 1.72 && (
          <motion.circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={12}
            fill="none"
            stroke={surgeColor}
            strokeWidth={2}
            style={{ transformBox: "fill-box", transformOrigin: "center" }}
            animate={{ scale: [0.65, 1.65, 0.65], opacity: [0.9, 0.1, 0.9] }}
            transition={{ duration: 2.0, repeat: Infinity, ease: "easeOut" }}
          />
        )}

        {surgeRaw > 0 && (
          <circle
            cx={surgeX}
            cy={surgeY}
            r={6.2}
            fill={surgeColor}
            stroke="#ffffff"
            strokeWidth={2.2}
          />
        )}

        {hoveredIdx != null && (
          <circle
            cx={activePt.x}
            cy={activePt.y}
            r={5}
            fill="#ffffff"
            stroke="#0f1014"
            strokeWidth={2}
          />
        )}
      </g>

      {badgePop > 0 && (
        <g
          style={{
            transformBox: "fill-box",
            transformOrigin: "right bottom",
            transform: `scale(${badgeScale})`,
            opacity: Math.min(1, badgePop * 1.4),
          }}
        >
          <rect x={badgeX} y={badgeY} width={badgeW} height={badgeH} rx={2} fill={surgeColor} />
          <text
            x={badgeX + badgeW / 2}
            y={badgeY + badgeH / 2 + 4}
            textAnchor="middle"
            className="fill-[#0a0a0a] font-mono-tech text-[11px] font-extrabold tabular-nums"
          >
            {badgeText}
          </text>
        </g>
      )}

      <text x={padL} y={H - 6} className="fill-white/45 font-mono-tech text-[11px] font-bold">
        {formatShortDate(pts[firstVisIdx].dateIso)}
      </text>
      <text
        x={padL + plotW * 0.5}
        y={H - 6}
        textAnchor="middle"
        className="fill-white/35 font-mono-tech text-[11px] font-bold"
      >
        {formatShortDate(pts[midVisIdx].dateIso)}
      </text>
      <text
        x={W - padR}
        y={H - 6}
        textAnchor="end"
        className="fill-[#f8521e] font-mono-tech text-[11px] font-extrabold"
      >
        {formatShortDate(lastPt.dateIso)}
      </text>
    </svg>
  );
};

export const SlideFitness: React.FC<SlideFitnessProps> = ({
  data,
  paused = false,
}) => {
  const fit = data.fitness;
  const [replayKey, setReplayKey] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    if (!fit) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      elapsedRef.current = 3.3;
      setElapsed(3.3);
      return;
    }

    elapsedRef.current = 0;
    setElapsed(0);
    let rafId = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      if (!pausedRef.current) {
        elapsedRef.current = Math.min(3.3, elapsedRef.current + dt);
        setElapsed(elapsedRef.current);
      }
      if (elapsedRef.current < 3.25) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [replayKey, fit]);

  if (!fit) {
    return (
      <div className="h-full w-full overflow-hidden px-5 sm:px-10 md:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))] flex flex-col justify-center max-w-4xl mx-auto select-none">
        <p className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
          Fitness over time
        </p>
        <h2 className="mt-3 font-display font-extrabold text-3xl sm:text-5xl leading-[0.98] text-white text-balance">
          Connect Strava to see your fitness trend.
        </h2>
      </div>
    );
  }

  // Dramatic spring-overshoot lever animations synced directly to today's impact!
  const introT = easeOutCubic(elapsed / 0.85);
  const shiftRaw = clamp01((elapsed - 1.1) / 0.68);
  const shiftT = shiftRaw > 0 ? easeOutBack(shiftRaw) : 0;
  const landed = elapsed >= 1.18;
  const hitGlow = elapsed >= 1.1 && elapsed <= 2.55;

  const fitnessPct =
    fit.prevFitnessScalePct * introT +
    (fit.fitnessScalePct - fit.prevFitnessScalePct) * shiftT;
  const condPct =
    fit.prevConditionScalePct * introT +
    (fit.conditionScalePct - fit.prevConditionScalePct) * shiftT;

  const displayFitnessLabel = landed ? fit.fitnessPeakLabel : fit.prevFitnessPeakLabel;
  const displayCondLabel = landed ? fit.conditionLabel : fit.prevConditionLabel;
  const animFitnessVal = lerp(fit.prevCtl, fit.newCtl, clamp01(shiftT));

  const activePt =
    hoveredIdx != null && fit.history30d[hoveredIdx]
      ? fit.history30d[hoveredIdx]
      : fit.history30d[fit.history30d.length - 1];

  const bandTargetPct = BAND_POINTER_PCT[fit.stimulusBand];
  const bandPct = bandTargetPct * easeOutBack((elapsed - 0.15) / 0.92);
  const deltaBadgePop = clamp01((elapsed - 1.16) / 0.4);
  const deltaBadgeScale = deltaBadgePop > 0 ? easeOutBack(deltaBadgePop) : 0;
  const deltaPositive = fit.ctlDelta >= -0.049;

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.9rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto select-none">
      <div className="h-full flex flex-col justify-between gap-2.5 sm:gap-3.5 min-h-0">
        {/* Header with LOUD fitness change callout badge */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-wrap items-end justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 font-mono-tech text-[11px] font-bold uppercase tracking-[0.14em] text-white/60">
              <span className="text-[#f8521e]">Fitness over time</span>
              <span aria-hidden="true">·</span>
              <span>{data.distanceLabel}</span>
              {fit.isDemo && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#e4daad]">Demo</span>
                </>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <h2 className="font-display font-extrabold text-[clamp(1.35rem,3.6vw,2.5rem)] leading-[0.98] tracking-[-0.03em] text-white">
                {fit.takeawayTitle}
              </h2>
              <div
                className="px-2.5 py-1 font-mono-tech text-xs sm:text-sm font-extrabold uppercase tracking-[0.04em] tabular-nums shrink-0"
                style={{
                  backgroundColor: deltaPositive ? "#f8521e" : "#38bdf8",
                  color: "#090909",
                  transform: `scale(${deltaBadgeScale})`,
                  opacity: deltaBadgePop > 0 ? 1 : 0,
                  transformOrigin: "left center",
                }}
              >
                {fit.isNewPeak ? `New peak ${formatRunDelta(fit.ctlDelta)}` : `${formatRunDelta(fit.ctlDelta)} today`}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setHoveredIdx(null);
              setReplayKey((k) => k + 1);
            }}
            className="inline-flex items-center gap-1.5 min-h-[30px] px-2.5 border border-white/15 bg-white/[0.05] hover:bg-white/[0.12] font-mono-tech text-[11px] font-bold text-white/80 cursor-pointer transition-colors shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Replay</span>
          </button>
        </motion.div>

        {/* 2 BOLD HERO LEVERS: Fitness | Condition (with ghost before-markers & numeric jump!) */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, delay: 0.05, ease: WRAPPED_EASE }}
          className="shrink-0 grid grid-cols-2 gap-4 sm:gap-0 pb-3 sm:pb-3.5 border-b border-white/15"
        >
          {/* Fitness */}
          <div className="sm:pr-8 flex flex-col justify-between gap-1.5 min-w-0">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-xs sm:text-sm font-bold text-white/60 leading-none">
                  Fitness
                </span>
                <span className="font-mono-tech text-[11px] sm:text-xs font-extrabold tabular-nums text-[#f8521e]">
                  {fit.prevCtl.toFixed(1)} → {animFitnessVal.toFixed(1)}
                </span>
              </div>
              <motion.span
                key={displayFitnessLabel}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.24, ease: WRAPPED_EASE }}
                className={`font-display text-xl sm:text-3xl font-extrabold tracking-tight leading-none truncate ${
                  landed && fit.isNewPeak ? "text-[#f8521e]" : "text-white"
                }`}
              >
                {displayFitnessLabel}
              </motion.span>
            </div>

            <AnimatedLeverScale
              background={DASHBOARD_FITNESS_SCALE_BG}
              pct={fitnessPct}
              prevPct={fit.prevFitnessScalePct}
              showTravel={shiftRaw > 0.05}
              highlightTick={84}
              glow={hitGlow}
              labels={
                <div className="mt-1 relative h-3.5 text-[9px] sm:text-[10px] font-mono-tech text-white/55 tabular-nums">
                  <span className="absolute -translate-x-1/2" style={{ left: "84%" }}>
                    Best
                  </span>
                </div>
              }
            />
          </div>

          {/* Condition */}
          <div className="border-l border-white/12 pl-4 sm:pl-8 flex flex-col justify-between gap-1.5 min-w-0">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-baseline justify-between gap-2">
                <span className="font-display text-xs sm:text-sm font-bold text-white/60 leading-none">
                  Condition
                </span>
                {fit.conditionLabel !== fit.prevConditionLabel && landed && (
                  <span className="font-mono-tech text-[10px] sm:text-xs font-extrabold text-[#e4daad] truncate">
                    from {fit.prevConditionLabel}
                  </span>
                )}
              </div>
              <motion.span
                key={displayCondLabel}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.24, ease: WRAPPED_EASE }}
                className={`font-display text-xl sm:text-3xl font-extrabold tracking-tight leading-none truncate ${
                  landed && fit.conditionLabel === "Fully ready"
                    ? "text-[#f8521e]"
                    : "text-white"
                }`}
              >
                {displayCondLabel}
              </motion.span>
            </div>

            <AnimatedLeverScale
              background={DASHBOARD_SCALE_BG}
              pct={condPct}
              prevPct={fit.prevConditionScalePct}
              showTravel={shiftRaw > 0.05}
              ticks={[22, 42, 64, 82]}
              glow={hitGlow && fit.conditionLabel !== fit.prevConditionLabel}
              labels={
                <div className="mt-1 flex justify-between text-[9px] sm:text-[10px] font-mono-tech text-white/55 tabular-nums">
                  <span>Tired</span>
                  <span className="hidden sm:inline">Steady</span>
                  <span className="hidden sm:inline">Fresh</span>
                  <span>Ready</span>
                </div>
              }
            />
          </div>
        </motion.div>

        {/* RESTORED: "How hard today felt" 4-band effort bar with lively bouncing lever */}
        <motion.div
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.08, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-1.5"
        >
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-display text-xs sm:text-sm font-bold text-white/80">
              How hard today felt
            </span>
            <span
              className="font-mono-tech text-xs sm:text-sm font-extrabold uppercase tracking-[0.04em]"
              style={{ color: BAND_COLOR_MAP[fit.stimulusBand] }}
            >
              {fit.stimulusBand}
            </span>
          </div>

          <div className="relative pt-2.5">
            <div
              className="absolute top-0 -translate-x-1/2 will-change-transform"
              style={{ left: `${Math.max(4, Math.min(96, bandPct))}%` }}
              aria-hidden="true"
            >
              <span
                className="block w-0 h-0 border-x-[6px] border-t-[7px] border-x-transparent border-t-white"
                style={{
                  filter: `drop-shadow(0 0 6px ${BAND_COLOR_MAP[fit.stimulusBand]})`,
                }}
              />
            </div>
            <div className="grid grid-cols-4 h-3 sm:h-2.5 gap-[2px]">
              {BAND_META.map((band) => {
                const active = band.id === fit.stimulusBand;
                return (
                  <div
                    key={band.id}
                    className="h-full transition-opacity duration-300"
                    style={{
                      backgroundColor: band.color,
                      opacity: active ? 1 : 0.28,
                      boxShadow: active ? `0 0 14px ${band.color}aa` : undefined,
                    }}
                  />
                );
              })}
            </div>
            <div className="mt-1 grid grid-cols-4 text-[9px] sm:text-[10px] font-mono-tech uppercase tracking-[0.04em] text-white/50">
              {BAND_META.map((band) => (
                <span
                  key={band.id}
                  className={band.id === fit.stimulusBand ? "text-white font-bold" : undefined}
                >
                  {band.label}
                </span>
              ))}
            </div>
          </div>
        </motion.div>

        {/* ANIMATED ZOOM-IN → ZOOM-OUT FITNESS GRAPH */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.12, ease: WRAPPED_EASE }}
          className="flex-1 min-h-[150px] bg-[#111318] border border-[#2f3033] p-3 sm:p-4 flex flex-col gap-1 min-w-0"
          onPointerLeave={() => setHoveredIdx(null)}
        >
          <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 text-[11px] sm:text-xs font-mono-tech tabular-nums">
            <div className="flex items-center gap-2 min-w-0">
              <strong className="text-white shrink-0">
                {formatShortDate(activePt.dateIso)}
              </strong>
              <span className="text-[#f8521e] font-bold shrink-0">
                {activePt.ctl.toFixed(1)} fitness
              </span>
              {activePt.activityName && (
                <span className="hidden sm:inline text-white/55 truncate">
                  {activePt.activityName}
                </span>
              )}
              {activePt.isThisRun && (
                <span className="text-[#e4daad] font-bold shrink-0">· This run</span>
              )}
            </div>
            <span className="text-white/50 shrink-0 hidden sm:inline">
              {fit.takeawayLine}
            </span>
          </div>

          <ZoomingFitnessChart
            history={fit.history30d}
            priorPeakCtl={fit.priorPeakCtl}
            ctlDelta={fit.ctlDelta}
            isNewPeak={fit.isNewPeak}
            elapsed={elapsed}
            hoveredIdx={hoveredIdx}
            onScrubIdx={setHoveredIdx}
          />
        </motion.div>
      </div>
    </div>
  );
};
