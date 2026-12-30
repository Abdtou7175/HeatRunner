import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { RotateCcw } from "lucide-react";
import type { FitnessStimulusBand } from "../../types/telemetry";
import type { FitnessHistoryPoint, WrappedInsightsData } from "../../utils/wrappedInsights";
import { useKineticNumber, WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

interface SlideFitnessProps {
  data: WrappedInsightsData;
  paused?: boolean;
  onInteractChange?: (interacting: boolean) => void;
}

const BANDS: Array<{ id: FitnessStimulusBand; label: string; color: string }> = [
  { id: "easy", label: "Easy", color: "#60a5fa" },
  { id: "base", label: "Base", color: "#4ade80" },
  { id: "threshold", label: "Threshold", color: "#facc15" },
  { id: "high", label: "High", color: "#f8521e" },
];

function formatShortDate(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatHonestDelta(v: number): string {
  if (Math.abs(v) < 0.05) return "Steady";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

function formatSigned(v: number): string {
  if (Math.abs(v) < 0.05) return "0.0";
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}

function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

function easeOutBack(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

interface FitnessTimelineChartProps {
  history: FitnessHistoryPoint[];
  ctlDelta: number;
  isNewPeak: boolean;
  paused: boolean;
  onInteractChange?: (interacting: boolean) => void;
}

const FitnessTimelineChart: React.FC<FitnessTimelineChartProps> = ({
  history,
  ctlDelta,
  isNewPeak,
  paused,
  onInteractChange,
}) => {
  const [replayKey, setReplayKey] = useState(0);
  // Timeline phases in seconds:
  // 0.00 -> 1.05 : Draw days 0 .. n-2 (the 29-day baseline build)
  // 1.05 -> 1.28 : Brief anticipation pause before today's run lands
  // 1.28 -> 1.78 : Surge segment from day n-2 -> n-1 ("this run's effect")
  // 1.78 -> 2.65 : Expanding shockwave rings + delta callout settle
  const [elapsed, setElapsed] = useState(0);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const isPositive = ctlDelta >= -0.049;
  const surgeColor = isPositive ? "#f8521e" : "#38bdf8";

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      elapsedRef.current = 3.0;
      setElapsed(3.0);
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
        elapsedRef.current = Math.min(3.0, elapsedRef.current + dt);
        setElapsed(elapsedRef.current);
      }
      if (elapsedRef.current < 2.85) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [replayKey, history.length]);

  const geom = useMemo(() => {
    if (history.length < 2) return null;
    const W = 720;
    const H = 228;
    const padL = 40;
    const padR = 22;
    const padT = 34;
    const padB = 34;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const ctls = history.map((d) => d.ctl);
    const minRaw = Math.min(...ctls);
    const maxRaw = Math.max(...ctls);
    const span = Math.max(1.2, maxRaw - minRaw);
    const yMin = Math.max(0, minRaw - span * 0.28);
    const yMax = maxRaw + span * 0.28;
    const ySpan = Math.max(1, yMax - yMin);

    const maxLoad = Math.max(30, ...history.map((d) => d.dailyLoad));
    const n = history.length;

    const xOf = (i: number) => padL + (i / Math.max(1, n - 1)) * plotW;
    const yOf = (v: number) => padT + (1 - (v - yMin) / ySpan) * plotH;

    const pts = history.map((d, i) => ({
      ...d,
      idx: i,
      x: xOf(i),
      y: yOf(d.ctl),
      barH: Math.max(0, (d.dailyLoad / maxLoad) * (plotH * 0.34)),
    }));

    const ticks = [yMin, (yMin + yMax) / 2, yMax].map((v) => ({
      v,
      y: yOf(v),
    }));

    return { W, H, padL, padR, padT, padB, plotW, plotH, pts, ticks };
  }, [history]);

  const handlePointerScrub = useCallback(
    (clientX: number) => {
      if (!geom || !svgRef.current) return;
      const rect = svgRef.current.getBoundingClientRect();
      if (rect.width <= 0) return;
      const svgX = ((clientX - rect.left) / rect.width) * geom.W;
      const ratio = Math.max(0, Math.min(1, (svgX - geom.padL) / Math.max(1, geom.plotW)));
      const idx = Math.round(ratio * (geom.pts.length - 1));
      setHoveredIdx(idx);
    },
    [geom]
  );

  if (!geom || geom.pts.length < 2) {
    return null;
  }

  const baseCount = Math.max(2, geom.pts.length - 1);
  const basePts = geom.pts.slice(0, baseCount);
  const prevPt = geom.pts[geom.pts.length - 2];
  const lastPt = geom.pts[geom.pts.length - 1];

  // Phase 1: progressive build across basePts (0 -> 1.05s)
  const buildT = easeOutCubic(elapsed / 1.05);
  const exactBaseIdx = buildT * (basePts.length - 1);
  const fullCount = Math.floor(exactBaseIdx);
  const frac = exactBaseIdx - fullCount;

  const drawnBase: Array<{ x: number; y: number }> = basePts.slice(0, fullCount + 1);
  if (fullCount < basePts.length - 1) {
    const a = basePts[fullCount];
    const b = basePts[fullCount + 1];
    drawnBase.push({
      x: a.x + (b.x - a.x) * frac,
      y: a.y + (b.y - a.y) * frac,
    });
  }

  const basePathD = drawnBase
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");
  const lastDrawnBase = drawnBase[drawnBase.length - 1];
  const baseAreaD =
    drawnBase.length >= 2
      ? `${basePathD} L${lastDrawnBase.x.toFixed(1)},${(geom.padT + geom.plotH).toFixed(1)} L${drawnBase[0].x.toFixed(1)},${(geom.padT + geom.plotH).toFixed(1)} Z`
      : "";

  // Phase 2: dramatic surge from day 29 -> day 30 (1.28 -> 1.78s)
  const surgeRaw = Math.max(0, Math.min(1, (elapsed - 1.28) / 0.48));
  const surgeT = easeOutCubic(surgeRaw);
  const surgeX = prevPt.x + (lastPt.x - prevPt.x) * surgeT;
  const surgeY = prevPt.y + (lastPt.y - prevPt.y) * surgeT;
  const surgeAreaD =
    surgeRaw > 0
      ? `M${prevPt.x.toFixed(1)},${prevPt.y.toFixed(1)} L${surgeX.toFixed(1)},${surgeY.toFixed(1)} L${surgeX.toFixed(1)},${(geom.padT + geom.plotH).toFixed(1)} L${prevPt.x.toFixed(1)},${(geom.padT + geom.plotH).toFixed(1)} Z`
      : "";

  // Phase 3: burst rings + callout badge (1.68s -> 2.75s)
  const burst1 = Math.max(0, Math.min(1, (elapsed - 1.66) / 0.85));
  const burst2 = Math.max(0, Math.min(1, (elapsed - 1.84) / 0.85));
  const badgePop = Math.max(0, Math.min(1, (elapsed - 1.62) / 0.42));
  const badgeScale = badgePop > 0 ? easeOutBack(badgePop) : 0;

  const activePt = hoveredIdx != null ? geom.pts[hoveredIdx] : lastPt;
  const deltaBadgeText = isNewPeak
    ? `PB ${formatHonestDelta(ctlDelta)}`
    : formatHonestDelta(ctlDelta);
  const midIdx = Math.floor(geom.pts.length / 2);

  // Place callout cleanly inside the SVG viewBox to the left of the final point
  const badgeW = deltaBadgeText.length > 6 ? 104 : 84;
  const badgeH = 26;
  const badgeX = Math.max(geom.padL + 4, lastPt.x - badgeW - 12);
  const badgeY = Math.max(6, Math.min(geom.padT + geom.plotH - badgeH - 10, lastPt.y - badgeH - 10));

  return (
    <div
      className="h-full bg-[#111318] border border-[#2f3033] p-3 sm:p-4 flex flex-col gap-2 min-h-0"
      onPointerLeave={() => setHoveredIdx(null)}
    >
      {/* Chart header */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
          <span className="font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.12em] text-white/60">
            Last 30 days
          </span>
          <span className="font-mono-tech text-[11px] sm:text-xs font-bold text-white tabular-nums">
            {formatShortDate(activePt.dateIso)}
            <span className="text-white/40 mx-1.5">·</span>
            <span className={activePt.isThisRun ? "text-[#f8521e]" : "text-[#e4daad]"}>
              {activePt.ctl.toFixed(1)}
            </span>
            {activePt.isThisRun && (
              <span className="ml-1.5 text-[10px] sm:text-[11px] text-[#f8521e]">This run</span>
            )}
          </span>
        </div>

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setHoveredIdx(null);
            setReplayKey((k) => k + 1);
          }}
          className="inline-flex items-center gap-1 min-h-[26px] px-2 border border-white/15 bg-white/[0.04] hover:bg-white/[0.1] font-mono-tech text-[10px] font-bold text-white/80 cursor-pointer transition-colors"
        >
          <RotateCcw className="w-3 h-3" />
          <span>Replay</span>
        </button>
      </div>

      {/* SVG 30-day building curve + surge highlight */}
      <svg
        ref={svgRef}
        viewBox={`0 0 ${geom.W} ${geom.H}`}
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
          <linearGradient id="fitBaseArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#e4daad" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#e4daad" stopOpacity="0.01" />
          </linearGradient>
          <linearGradient id="fitSurgeArea" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={surgeColor} stopOpacity="0.48" />
            <stop offset="100%" stopColor={surgeColor} stopOpacity="0.04" />
          </linearGradient>
          <filter id="fitSurgeGlow" x="-40%" y="-40%" width="180%" height="180%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Horizontal subtle grid lines */}
        {geom.ticks.map((t, idx) => (
          <g key={idx}>
            <line
              x1={geom.padL}
              x2={geom.W - geom.padR}
              y1={t.y}
              y2={t.y}
              stroke="rgba(255,255,255,0.09)"
              strokeDasharray="3 5"
            />
            <text
              x={geom.padL - 8}
              y={t.y + 4}
              textAnchor="end"
              className="fill-white/45 font-mono-tech text-[11px] font-bold tabular-nums"
            >
              {t.v.toFixed(0)}
            </text>
          </g>
        ))}

        {/* Daily run load bars along baseline (appear as the curve reaches them) */}
        {geom.pts.map((pt) => {
          if (pt.dailyLoad <= 1) return null;
          const isFinal = pt.idx === geom.pts.length - 1;
          const visible = isFinal ? surgeRaw > 0.15 : pt.idx <= exactBaseIdx + 0.05;
          if (!visible) return null;
          return (
            <rect
              key={pt.dateIso}
              x={pt.x - 4}
              y={geom.padT + geom.plotH - pt.barH}
              width={8}
              height={pt.barH}
              rx={1}
              fill={isFinal ? surgeColor : "rgba(228,218,173,0.18)"}
              fillOpacity={isFinal ? 0.55 : 1}
            />
          );
        })}

        {/* Vertical highlight beam on today's run */}
        {surgeRaw > 0 && (
          <line
            x1={lastPt.x}
            x2={lastPt.x}
            y1={geom.padT}
            y2={geom.padT + geom.plotH}
            stroke={surgeColor}
            strokeOpacity={0.35 * surgeRaw}
            strokeWidth={1.5}
            strokeDasharray="3 4"
          />
        )}

        {/* Hover hairline */}
        {hoveredIdx != null && (
          <line
            x1={activePt.x}
            x2={activePt.x}
            y1={geom.padT}
            y2={geom.padT + geom.plotH}
            stroke="rgba(255,255,255,0.4)"
            strokeWidth={1}
          />
        )}

        {/* Phase 1: Baseline 29-day area + line */}
        {baseAreaD && <path d={baseAreaD} fill="url(#fitBaseArea)" />}
        {basePathD && (
          <path
            d={basePathD}
            fill="none"
            stroke="#e4daad"
            strokeWidth={2.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}

        {/* Traveling build-head dot during Phase 1 */}
        {elapsed < 1.28 && lastDrawnBase && (
          <circle
            cx={lastDrawnBase.x}
            cy={lastDrawnBase.y}
            r={4.5}
            fill="#e4daad"
            stroke="#111318"
            strokeWidth={2}
          />
        )}

        {/* Anchor dot at day 29 before surge fires */}
        {elapsed >= 1.0 && (
          <circle
            cx={prevPt.x}
            cy={prevPt.y}
            r={4}
            fill="#e4daad"
            stroke="#111318"
            strokeWidth={2}
          />
        )}

        {/* Phase 2: Special glowing surge segment showing this run's impact */}
        {surgeRaw > 0 && (
          <>
            <path d={surgeAreaD} fill="url(#fitSurgeArea)" />
            <line
              x1={prevPt.x}
              y1={prevPt.y}
              x2={surgeX}
              y2={surgeY}
              stroke={surgeColor}
              strokeWidth={4.5}
              strokeLinecap="round"
              filter="url(#fitSurgeGlow)"
            />
          </>
        )}

        {/* Dual expanding shockwave rings (GPU scale+opacity only, never animating r) */}
        {burst1 > 0 && burst1 < 1 && (
          <circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={24}
            fill="none"
            stroke={surgeColor}
            strokeWidth={2.4}
            style={{
              transformBox: "fill-box",
              transformOrigin: "center",
              transform: `scale(${0.22 + burst1 * 1.1})`,
              opacity: (1 - burst1) * 0.9,
            }}
          />
        )}
        {burst2 > 0 && burst2 < 1 && (
          <circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={24}
            fill="none"
            stroke="#ffffff"
            strokeWidth={1.6}
            style={{
              transformBox: "fill-box",
              transformOrigin: "center",
              transform: `scale(${0.18 + burst2 * 0.92})`,
              opacity: (1 - burst2) * 0.65,
            }}
          />
        )}

        {/* Subtle resting pulse ring on today's endpoint */}
        {elapsed >= 1.78 && (
          <motion.circle
            cx={lastPt.x}
            cy={lastPt.y}
            r={12}
            fill="none"
            stroke={surgeColor}
            strokeWidth={1.8}
            style={{ transformBox: "fill-box", transformOrigin: "center" }}
            animate={{ scale: [0.65, 1.55, 0.65], opacity: [0.85, 0.1, 0.85] }}
            transition={{ duration: 2.2, repeat: Infinity, ease: "easeOut" }}
          />
        )}

        {/* Moving surge dot -> final endpoint dot */}
        {surgeRaw > 0 && (
          <circle
            cx={surgeX}
            cy={surgeY}
            r={5.8}
            fill={surgeColor}
            stroke="#ffffff"
            strokeWidth={2}
          />
        )}

        {/* Popping spring delta badge */}
        {badgePop > 0 && (
          <g
            style={{
              transformBox: "fill-box",
              transformOrigin: "right bottom",
              transform: `scale(${badgeScale})`,
              opacity: Math.min(1, badgePop * 1.4),
            }}
          >
            <rect
              x={badgeX}
              y={badgeY}
              width={badgeW}
              height={badgeH}
              rx={2}
              fill={surgeColor}
            />
            <text
              x={badgeX + badgeW / 2}
              y={badgeY + badgeH / 2 + 4}
              textAnchor="middle"
              className="fill-[#0a0a0a] font-mono-tech text-[12px] font-extrabold tabular-nums"
            >
              {deltaBadgeText}
            </text>
          </g>
        )}

        {/* Hover active dot */}
        {hoveredIdx != null && (
          <circle
            cx={activePt.x}
            cy={activePt.y}
            r={5}
            fill="#ffffff"
            stroke="#0a0b0d"
            strokeWidth={2}
          />
        )}

        {/* Date axis ticks */}
        <text
          x={geom.padL}
          y={geom.H - 8}
          className="fill-white/45 font-mono-tech text-[11px] font-bold"
        >
          {formatShortDate(geom.pts[0].dateIso)}
        </text>
        <text
          x={geom.pts[midIdx].x}
          y={geom.H - 8}
          textAnchor="middle"
          className="fill-white/35 font-mono-tech text-[11px] font-bold"
        >
          {formatShortDate(geom.pts[midIdx].dateIso)}
        </text>
        <text
          x={geom.W - geom.padR}
          y={geom.H - 8}
          textAnchor="end"
          className="fill-[#f8521e] font-mono-tech text-[11px] font-extrabold"
        >
          {formatShortDate(lastPt.dateIso)}
        </text>
      </svg>
    </div>
  );
};

export const SlideFitness: React.FC<SlideFitnessProps> = ({
  data,
  paused = false,
  onInteractChange,
}) => {
  const fit = data.fitness;
  const animNewCtl = useKineticNumber(fit?.newCtl ?? 0, 950, !!fit, fit?.prevCtl ?? 0);
  const animNewAtl = useKineticNumber(fit?.newAtl ?? 0, 950, !!fit, fit?.prevAtl ?? 0);

  if (!fit) {
    return (
      <div className="h-full w-full overflow-hidden px-5 sm:px-10 md:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))] flex flex-col justify-center max-w-4xl mx-auto select-none">
        <p className="font-mono-tech text-xs font-bold uppercase tracking-[0.14em] text-[#f8521e]">
          Your fitness
        </p>
        <h2 className="mt-3 font-display font-extrabold text-3xl sm:text-5xl leading-[0.98] text-white text-balance">
          Connect Strava to see how every run builds your fitness.
        </h2>
        <p className="mt-4 text-sm sm:text-base text-white/70 max-w-lg">
          Once your history loads, this card tracks your 30-day trend and how today moved your fitness, fatigue, and freshness.
        </p>
      </div>
    );
  }

  const activeBandIdx = BANDS.findIndex((b) => b.id === fit.stimulusBand);
  const markerLeftPct = Math.max(8, Math.min(92, ((activeBandIdx + 0.5) / BANDS.length) * 100));

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.95rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto select-none">
      <div className="h-full flex flex-col justify-between gap-2.5 sm:gap-4 min-h-0">
        {/* Header */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-1"
        >
          <div className="flex flex-wrap items-center gap-x-2 font-mono-tech text-[11px] font-bold uppercase tracking-[0.14em] text-white/60">
            <span className="text-[#f8521e]">Your fitness</span>
            <span aria-hidden="true">·</span>
            <span>{data.distanceLabel}</span>
            {fit.isDemo && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#e4daad]">Demo history</span>
              </>
            )}
          </div>
          <h2 className="font-display font-extrabold text-[clamp(1.45rem,4vw,2.85rem)] leading-[0.98] tracking-[-0.03em] text-white text-balance max-w-3xl">
            {fit.takeawayTitle}
          </h2>
          <p className="text-xs sm:text-sm font-medium text-white/75 max-w-2xl leading-snug line-clamp-1 sm:line-clamp-2">
            {fit.takeawayLine}
          </p>
        </motion.div>

        {/* Animated 30-day Fitness-over-time graph — flex-1 fills leftover height cleanly */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, delay: 0.06, ease: WRAPPED_EASE }}
          className="flex-1 min-h-[135px] max-h-[290px]"
        >
          <FitnessTimelineChart
            history={fit.history30d}
            ctlDelta={fit.ctlDelta}
            isNewPeak={fit.isNewPeak}
            paused={paused}
            onInteractChange={onInteractChange}
          />
        </motion.div>

        {/* Summary Cards — sleek 3-column grid on BOTH mobile and desktop to fit in one glance */}
        <div className="shrink-0 grid grid-cols-3 gap-2 sm:gap-3.5">
          {/* Fitness */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.12 }}
            className="bg-[#e4daad] text-[#0a0a0a] p-2.5 sm:p-4 flex flex-col justify-between gap-1.5 sm:gap-2 border border-[#e4daad]"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono-tech text-[9px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/65 truncate">
                Fitness
              </span>
              <span
                className={`font-mono-tech text-[10px] sm:text-xs font-extrabold tabular-nums shrink-0 ${
                  fit.ctlDelta >= -0.049 ? "text-[#b83709]" : "text-[#0369a1]"
                }`}
              >
                {formatHonestDelta(fit.ctlDelta)}
              </span>
            </div>
            <div className="flex items-baseline gap-1 sm:gap-2 flex-wrap">
              <span className="hidden sm:inline font-mono-tech text-sm font-semibold text-[#0a0a0a]/45 line-through tabular-nums">
                {fit.prevCtl.toFixed(1)}
              </span>
              <span className="hidden sm:inline text-[#0a0a0a]/40 font-bold" aria-hidden="true">
                →
              </span>
              <span className="font-display font-extrabold text-xl sm:text-3xl leading-none tracking-tight text-[#0a0a0a] tabular-nums">
                {animNewCtl.toFixed(1)}
              </span>
            </div>
            <span className="font-mono-tech text-[9px] sm:text-[11px] font-bold text-[#0a0a0a]/75 truncate">
              {fit.isNewPeak
                ? "New best"
                : `${formatSigned(fit.delta7dCtl)} / 7d`}
            </span>
          </motion.div>

          {/* Fatigue */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.18 }}
            className="bg-[#141519] border border-[#2f3033] text-white p-2.5 sm:p-4 flex flex-col justify-between gap-1.5 sm:gap-2"
          >
            <div className="flex items-center justify-between gap-1">
              <span className="font-mono-tech text-[9px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-white/60 truncate">
                Fatigue
              </span>
              <span className="font-mono-tech text-[10px] sm:text-xs font-extrabold text-[#f59e0b] tabular-nums shrink-0">
                {formatSigned(fit.atlDelta)}
              </span>
            </div>
            <div className="flex items-baseline gap-1 sm:gap-2 flex-wrap">
              <span className="hidden sm:inline font-mono-tech text-sm font-semibold text-white/40 line-through tabular-nums">
                {fit.prevAtl.toFixed(1)}
              </span>
              <span className="hidden sm:inline text-white/35 font-bold" aria-hidden="true">
                →
              </span>
              <span className="font-display font-extrabold text-xl sm:text-3xl leading-none tracking-tight text-white tabular-nums">
                {animNewAtl.toFixed(1)}
              </span>
            </div>
            <span className="font-mono-tech text-[9px] sm:text-[11px] font-semibold text-white/60 tabular-nums truncate">
              Load {fit.sessionLoad}
            </span>
          </motion.div>

          {/* Freshness */}
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...WRAPPED_SPRING, delay: 0.24 }}
            className="bg-[#141519] border border-[#2f3033] text-white p-2.5 sm:p-4 flex flex-col justify-between gap-1.5 sm:gap-2"
          >
            <span className="font-mono-tech text-[9px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-white/60 truncate">
              Freshness
            </span>
            <span className="font-display font-extrabold text-lg sm:text-3xl leading-none tracking-tight text-white truncate">
              {fit.conditionLabel}
            </span>
            <span className="font-mono-tech text-[9px] sm:text-[11px] font-semibold text-white/60 truncate">
              {fit.newTsb < fit.prevTsb ? "Slightly tired" : "Legs ready"}
            </span>
          </motion.div>
        </div>

        {/* Bottom 4-band effort bar */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, delay: 0.28, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col gap-1.5 max-w-2xl"
        >
          <div className="flex items-baseline justify-between font-mono-tech text-[10px] sm:text-xs font-bold text-white/75">
            <span className="uppercase tracking-[0.1em]">How hard today felt</span>
            <span className="text-[#f8521e] capitalize">{fit.stimulusBand}</span>
          </div>

          <div className="relative pt-2.5">
            <motion.div
              initial={{ left: "6%" }}
              animate={{ left: `${markerLeftPct}%` }}
              transition={{ ...WRAPPED_SPRING, delay: 0.38 }}
              className="absolute top-0 -translate-x-1/2 flex flex-col items-center"
            >
              <span className="w-0 h-0 border-x-[5px] border-t-[7px] border-x-transparent border-t-white" />
            </motion.div>

            <div className="grid grid-cols-4 h-2.5 gap-1">
              {BANDS.map((band) => {
                const active = band.id === fit.stimulusBand;
                return (
                  <div
                    key={band.id}
                    className={`h-full transition-opacity ${active ? "opacity-100" : "opacity-25"}`}
                    style={{ backgroundColor: band.color }}
                  />
                );
              })}
            </div>

            <div className="mt-1 grid grid-cols-4 font-mono-tech text-[10px] sm:text-[11px] font-bold text-white/65">
              {BANDS.map((band) => (
                <span
                  key={band.id}
                  className={band.id === fit.stimulusBand ? "text-white" : "opacity-60"}
                >
                  {band.label}
                </span>
              ))}
            </div>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
