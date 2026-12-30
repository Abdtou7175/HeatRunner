import React, { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import { RotateCcw } from "lucide-react";
import type { HeatAcclimatizationReport } from "../../types/telemetry";
import { computeVo2Axis } from "../../utils/vo2max";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideVo2TrendsProps {
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
  paused?: boolean;
  onInteractChange: (interacting: boolean) => void;
}

type Vo2Window = "90" | "180" | "365" | "730";

const WINDOW_OPTIONS: Array<{ id: Vo2Window; label: string }> = [
  { id: "90", label: "90D" },
  { id: "180", label: "6M" },
  { id: "365", label: "1Y" },
  { id: "730", label: "2Y" },
];

const VO2_SCALE_BG =
  "linear-gradient(90deg, #525965 0%, #737b87 28%, #a6a8a2 52%, #c99d6e 76%, #f8521e 100%)";

const ACCLIM_SCALE_BG =
  "linear-gradient(90deg, #9ca3af 0%, #e4daad 38%, #f59e0b 72%, #f8521e 100%)";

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

function computeVo2Pct(v: number): number {
  return Math.max(2, Math.min(98, ((v - 30) / 40) * 100));
}

const Vo2LeverBar: React.FC<{
  background: string;
  pct: number;
  prevPct?: number | null;
  showTravel?: boolean;
  ticks?: number[];
  glow?: boolean;
  labels: React.ReactNode;
}> = ({ background, pct, prevPct = null, showTravel = false, ticks = [], glow = false, labels }) => {
  const clamped = Math.max(2, Math.min(98, pct));
  const clampedPrev = prevPct != null ? Math.max(2, Math.min(98, prevPct)) : null;
  const hasTravel = showTravel && clampedPrev != null && Math.abs(clamped - clampedPrev) > 0.6;
  return (
    <div className="pt-0.5 select-none">
      <div className="relative h-3 w-full" aria-hidden="true">
        {hasTravel && clampedPrev != null && (
          <div
            className="absolute top-1 -translate-x-1/2 w-1.5 h-1.5 rounded-full bg-[#0a0a0a]/40"
            style={{ left: `${clampedPrev}%` }}
          />
        )}
        <div
          className="absolute top-0 -translate-x-1/2 will-change-transform"
          style={{ left: `${clamped}%` }}
        >
          <span
            className="block w-0 h-0 border-x-[6px] border-t-[7.5px] border-x-transparent"
            style={{
              borderTopColor: glow ? "#f8521e" : "#0a0a0a",
              filter: glow ? "drop-shadow(0 0 6px rgba(248,82,30,0.65))" : undefined,
            }}
          />
        </div>
      </div>

      <div className="relative h-3 sm:h-2.5 w-full overflow-hidden border border-[#0a0a0a]/15" style={{ background }}>
        {ticks.map((t) => (
          <span
            key={t}
            className="absolute top-0 bottom-0 w-px bg-[#0a0a0a]/30"
            style={{ left: `${t}%` }}
            aria-hidden="true"
          />
        ))}
        <span
          className="absolute top-0 bottom-0 right-0 bg-[#f7f5f0]/62"
          style={{ left: `${clamped}%` }}
          aria-hidden="true"
        />
        {hasTravel && clampedPrev != null && (
          <span
            className="absolute top-0 bottom-0"
            style={{
              left: `${Math.min(clamped, clampedPrev)}%`,
              width: `${Math.abs(clamped - clampedPrev)}%`,
              backgroundColor: "rgba(248,82,30,0.38)",
            }}
            aria-hidden="true"
          />
        )}
        {hasTravel && clampedPrev != null && (
          <span
            className="absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-[#0a0a0a]/55"
            style={{ left: `${clampedPrev}%` }}
            aria-hidden="true"
          />
        )}
        <span
          className="absolute top-0 bottom-0 w-[3.5px] -translate-x-1/2"
          style={{
            left: `${clamped}%`,
            backgroundColor: glow ? "#f8521e" : "#0a0a0a",
          }}
        />
      </div>
      {labels}
    </div>
  );
};

export const SlideVo2Trends: React.FC<SlideVo2TrendsProps> = ({
  data,
  acclimReport,
  paused = false,
}) => {
  const [win, setWin] = useState<Vo2Window>("180");
  const [replayKey, setReplayKey] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  const { vo2 } = data;

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      elapsedRef.current = 3.2;
      setElapsed(3.2);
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
        elapsedRef.current = Math.min(3.2, elapsedRef.current + dt);
        setElapsed(elapsedRef.current);
      }
      if (elapsedRef.current < 3.15) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [replayKey, win]);

  // Extract raw VO2 series for dynamic zoom-in → surge → zoom-out framing
  const series = useMemo(() => {
    const tl = acclimReport?.fitness?.timeline ?? [];
    if (tl.length === 0) return null;
    const daysCount = Number(win);
    const slice = tl.slice(-daysCount);

    const linePts: Array<{ idx: number; val: number; dateIso: string }> = [];
    const dots: Array<{ idx: number; val: number; isCurrent: boolean }> = [];
    const allVals: number[] = [];

    for (let i = 0; i < slice.length; i++) {
      const d = slice[i];
      if (d.vo2Max != null && Number.isFinite(d.vo2Max)) {
        linePts.push({ idx: i, val: d.vo2Max, dateIso: d.dateIso });
        allVals.push(d.vo2Max);
      }
      for (const act of d.activities) {
        if (act.runVo2Est != null && Number.isFinite(act.runVo2Est)) {
          const isCurrent =
            vo2.currentRunDateIso != null &&
            d.dateIso === vo2.currentRunDateIso &&
            vo2.currentRunVo2 != null &&
            Math.abs(act.runVo2Est - vo2.currentRunVo2) < 0.25;
          dots.push({ idx: i, val: act.runVo2Est, isCurrent });
          allVals.push(act.runVo2Est);
        }
      }
    }

    if (linePts.length < 2) return null;

    // Tight zoomed-in window around recent ~22% of points to emphasize the latest shift
    const zoomCount = Math.max(4, Math.floor(slice.length * 0.26));
    const zoomStartIdx = Math.max(0, slice.length - zoomCount);
    const recentVals = linePts.filter((p) => p.idx >= zoomStartIdx).map((p) => p.val);
    const zMinRaw = recentVals.length > 0 ? Math.min(...recentVals) : Math.min(...allVals);
    const zMaxRaw = recentVals.length > 0 ? Math.max(...recentVals) : Math.max(...allVals);
    const zSpan = Math.max(0.8, zMaxRaw - zMinRaw);
    const zMin = zMinRaw - zSpan * 0.35;
    const zMax = zMaxRaw + zSpan * 0.45;

    const fullAxis = computeVo2Axis(Math.min(...allVals), Math.max(...allVals));

    return {
      slice,
      linePts,
      dots,
      zoomStartIdx,
      zMin,
      zMax,
      fMin: fullAxis.min,
      fMax: fullAxis.max,
      fullTicks: fullAxis.ticks,
    };
  }, [acclimReport, win, vo2.currentRunDateIso, vo2.currentRunVo2]);

  const zoomOutT = easeInOutCubic((elapsed - 1.95) / 1.05);

  // Lever animations synchronized with the chart surge
  const introT = easeOutCubic(elapsed / 0.85);
  const shiftRaw = clamp01((elapsed - 1.08) / 0.68);
  const shiftT = shiftRaw > 0 ? easeOutBack(shiftRaw) : 0;
  const landed = elapsed >= 1.15;
  const hitGlow = elapsed >= 1.08 && elapsed <= 2.55;

  const prevVo2Val =
    vo2.current != null && vo2.delta30d != null ? vo2.current - vo2.delta30d : vo2.current;
  const vo2PrevPct = prevVo2Val != null ? computeVo2Pct(prevVo2Val) : 0;
  const vo2TargetPct = vo2.current != null ? computeVo2Pct(vo2.current) : 0;
  const vo2AnimPct = vo2PrevPct * introT + (vo2TargetPct - vo2PrevPct) * shiftT;
  const vo2DisplayNum =
    vo2.current != null
      ? lerp(prevVo2Val ?? vo2.current, vo2.current, clamp01(shiftT))
      : null;

  const prevAcclim =
    vo2.acclimPct != null && vo2.delta7dAcclimPct != null
      ? Math.max(0, vo2.acclimPct - vo2.delta7dAcclimPct)
      : vo2.acclimPct ?? 0;
  const targetAcclim = vo2.acclimPct ?? 0;
  const acclimAnimPct = prevAcclim * introT + (targetAcclim - prevAcclim) * shiftT;

  const deltaBadgePop = clamp01((elapsed - 1.12) / 0.42);
  const deltaBadgeScale = deltaBadgePop > 0 ? easeOutBack(deltaBadgePop) : 0;
  const formatDelta = (v: number | null) =>
    v == null ? null : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;

  // Build zoomed/full SVG geometry per frame
  const chartGeom = useMemo(() => {
    if (!series) return null;
    const W = 680;
    const H = 205;
    const padL = 40;
    const padR = 18;
    const padT = 26;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const startIdxF = lerp(series.zoomStartIdx, 0, zoomOutT);
    const endIdxF = Math.max(1, series.slice.length - 1);
    const spanIdx = Math.max(1, endIdxF - startIdxF);

    const yMin = lerp(series.zMin, series.fMin, zoomOutT);
    const yMax = lerp(series.zMax, series.fMax, zoomOutT);
    const ySpan = Math.max(0.5, yMax - yMin);

    const xOf = (idx: number) => padL + ((idx - startIdxF) / spanIdx) * plotW;
    const yOf = (v: number) => padT + (1 - (v - yMin) / ySpan) * plotH;

    const buildT = easeOutCubic(elapsed / 1.05);
    const pts = series.linePts;
    const lastIdx = pts.length - 1;
    const headF = lerp(0, lastIdx, buildT);
    const fullCnt = Math.floor(headF);
    const drawn: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(lastIdx - 1, fullCnt); i++) {
      drawn.push({ x: xOf(pts[i].idx), y: yOf(pts[i].val) });
    }
    if (fullCnt < lastIdx) {
      const a = pts[Math.max(0, fullCnt)];
      const b = pts[Math.min(lastIdx, fullCnt + 1)];
      const frac = headF - fullCnt;
      drawn.push({
        x: lerp(xOf(a.idx), xOf(b.idx), frac),
        y: lerp(yOf(a.val), yOf(b.val), frac),
      });
    }

    const pathD = drawn
      .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(" ");
    const baseY = padT + plotH;
    const areaD =
      drawn.length >= 2
        ? `${pathD} L${drawn[drawn.length - 1].x.toFixed(1)},${baseY.toFixed(1)} L${drawn[0].x.toFixed(1)},${baseY.toFixed(1)} Z`
        : "";

    const prevLine = pts[Math.max(0, lastIdx - 1)];
    const lastLine = pts[lastIdx];
    const surgeRaw = clamp01((elapsed - 1.08) / 0.52);
    const surgeT = easeOutBack(surgeRaw);
    const surgeX = lerp(xOf(prevLine.idx), xOf(lastLine.idx), clamp01(surgeT));
    const surgeY = lerp(yOf(prevLine.val), yOf(lastLine.val), surgeT);

    const firstDate = series.slice[Math.max(0, Math.round(startIdxF))]?.dateIso.slice(0, 7) ?? "";
    const lastDate = series.slice[series.slice.length - 1]?.dateIso.slice(0, 7) ?? "";
    const ticks = [yMin, (yMin + yMax) / 2, yMax].map((v) => ({ v, y: yOf(v) }));

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      baseY,
      pathD,
      areaD,
      surgeRaw,
      surgeX,
      surgeY,
      prevX: xOf(prevLine.idx),
      prevY: yOf(prevLine.val),
      lastX: xOf(lastLine.idx),
      lastY: yOf(lastLine.val),
      dots: series.dots.map((d) => ({ x: xOf(d.idx), y: yOf(d.val), isCurrent: d.isCurrent })),
      ticks,
      firstDate,
      lastDate,
    };
  }, [series, zoomOutT, elapsed]);

  const burst1 = clamp01((elapsed - 1.5) / 0.85);
  const burst2 = clamp01((elapsed - 1.68) / 0.85);

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(0.95rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto select-none">
      <div className="h-full flex flex-col justify-between gap-2.5 sm:gap-3.5 min-h-0">
        {/* Header + Change Callout + Timeframe & Replay */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: WRAPPED_EASE }}
          className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2"
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 font-mono-tech text-[11px] font-bold uppercase tracking-[0.14em] text-[#0a0a0a]/60">
              <span>Your VO2 max</span>
              {vo2.isDemo && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#f8521e]">Demo history</span>
                </>
              )}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-display font-extrabold text-[clamp(2.4rem,6.5vw,3.9rem)] leading-none tracking-tight text-[#0a0a0a] tabular-nums">
                {vo2DisplayNum != null ? vo2DisplayNum.toFixed(1) : "--"}
              </span>
              {vo2.current != null && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-display text-base sm:text-xl font-extrabold text-[#f8521e]">
                    {vo2.category}
                  </span>
                  {vo2.delta30d != null && (
                    <span
                      className="px-2 py-0.5 font-mono-tech text-xs font-extrabold tabular-nums"
                      style={{
                        backgroundColor: vo2.delta30d >= 0 ? "#f8521e" : "#0a0a0a",
                        color: "#f7f5f0",
                        transform: `scale(${deltaBadgeScale})`,
                        opacity: deltaBadgePop > 0 ? 1 : 0,
                        transformOrigin: "left center",
                      }}
                    >
                      {formatDelta(vo2.delta30d)} (30d)
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setReplayKey((k) => k + 1);
              }}
              className="inline-flex items-center gap-1.5 min-h-[34px] px-2.5 border-2 border-[#0a0a0a] bg-white hover:bg-[#0a0a0a]/5 font-mono-tech text-[11px] font-extrabold text-[#0a0a0a] cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Replay</span>
            </button>

            <div
              className="inline-flex border-2 border-[#0a0a0a] bg-white"
              role="tablist"
              aria-label="VO2 max timeframe"
            >
              {WINDOW_OPTIONS.map((opt) => {
                const active = win === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={(e) => {
                      e.stopPropagation();
                      setWin(opt.id);
                    }}
                    className={`min-h-[34px] px-2.5 sm:px-3 font-mono-tech text-xs font-extrabold cursor-pointer transition-colors ${
                      active
                        ? "bg-[#0a0a0a] text-[#f5f5f3]"
                        : "text-[#0a0a0a] hover:bg-[#0a0a0a]/10"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </motion.div>

        {/* ANIMATED VO2 & HEAT FITNESS LEVERS (with ghost before-markers & overshoot!) */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, delay: 0.05, ease: WRAPPED_EASE }}
          className="shrink-0 grid grid-cols-2 gap-4 sm:gap-8 pb-2.5 border-b-2 border-[#0a0a0a]"
        >
          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-display text-xs sm:text-sm font-bold text-[#0a0a0a]/70">
                VO2 max scale
              </span>
              {landed && prevVo2Val != null && vo2.current != null && Math.abs(vo2.current - prevVo2Val) >= 0.1 && (
                <span className="font-mono-tech text-[11px] font-extrabold text-[#f8521e] tabular-nums">
                  {prevVo2Val.toFixed(1)} → {vo2.current.toFixed(1)}
                </span>
              )}
            </div>
            <Vo2LeverBar
              background={VO2_SCALE_BG}
              pct={vo2AnimPct}
              prevPct={vo2.delta30d != null ? vo2PrevPct : null}
              showTravel={shiftRaw > 0.05}
              ticks={[25, 45, 62.5, 80]}
              glow={hitGlow}
              labels={
                <div className="mt-1 flex justify-between text-[9px] sm:text-[10px] font-mono-tech font-bold text-[#0a0a0a]/60 tabular-nums">
                  <span>30</span>
                  <span>50</span>
                  <span>70</span>
                </div>
              }
            />
          </div>

          <div className="min-w-0">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-display text-xs sm:text-sm font-bold text-[#0a0a0a]/70">
                Heat fitness
              </span>
              <span className="font-mono-tech text-[11px] sm:text-xs font-extrabold text-[#f8521e] tabular-nums">
                {vo2.acclimPct != null ? `${Math.round(acclimAnimPct)}%` : "--"}
                {vo2.delta7dAcclimPct != null && vo2.delta7dAcclimPct !== 0
                  ? ` (${vo2.delta7dAcclimPct > 0 ? "+" : ""}${vo2.delta7dAcclimPct}%)`
                  : ""}
              </span>
            </div>
            <Vo2LeverBar
              background={ACCLIM_SCALE_BG}
              pct={acclimAnimPct}
              prevPct={vo2.delta7dAcclimPct != null ? prevAcclim : null}
              showTravel={shiftRaw > 0.05}
              ticks={[33, 66]}
              glow={hitGlow && Boolean(vo2.delta7dAcclimPct)}
              labels={
                <div className="mt-1 flex justify-between text-[9px] sm:text-[10px] font-mono-tech font-bold text-[#0a0a0a]/60 tabular-nums">
                  <span>Low</span>
                  <span>Building</span>
                  <span>Ready</span>
                </div>
              }
            />
          </div>
        </motion.div>

        {/* DYNAMIC ZOOM-IN → SURGE → ZOOM-OUT VO2 MAX CHART */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.42, delay: 0.08, ease: WRAPPED_EASE }}
          className="flex-1 min-h-[140px] w-full border-2 border-[#0a0a0a] bg-white p-2.5 sm:p-4 flex flex-col"
        >
          {chartGeom ? (
            <svg viewBox={`0 0 ${chartGeom.W} ${chartGeom.H}`} className="w-full flex-1 min-h-0 block">
              <defs>
                <clipPath id="vo2ZoomClip">
                  <rect x={chartGeom.padL - 4} y={0} width={chartGeom.plotW + 10} height={chartGeom.H} />
                </clipPath>
                <linearGradient id="wrappedVo2FillZ" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f8521e" stopOpacity="0.28" />
                  <stop offset="100%" stopColor="#f8521e" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {chartGeom.ticks.map((t, idx) => (
                <g key={idx}>
                  <line
                    x1={chartGeom.padL}
                    x2={chartGeom.W - chartGeom.padR}
                    y1={t.y}
                    y2={t.y}
                    stroke="rgba(10,10,10,0.12)"
                    strokeDasharray="3 4"
                  />
                  <text
                    x={chartGeom.padL - 8}
                    y={t.y + 4}
                    textAnchor="end"
                    className="fill-[#0a0a0a]/55 font-mono-tech text-[11px] font-bold tabular-nums"
                  >
                    {zoomOutT < 0.5 ? t.v.toFixed(1) : Math.round(t.v)}
                  </text>
                </g>
              ))}

              <text
                x={chartGeom.padL + 4}
                y={15}
                className="fill-[#0a0a0a]/45 font-mono-tech text-[10px] font-bold uppercase tracking-[0.08em]"
              >
                {zoomOutT < 0.35 ? "Recent runs (zoomed)" : `${win === "90" ? "90-day" : win === "180" ? "6-month" : win === "365" ? "1-year" : "2-year"} context`}
              </text>

              <g clipPath="url(#vo2ZoomClip)">
                {chartGeom.areaD && <path d={chartGeom.areaD} fill="url(#wrappedVo2FillZ)" />}

                {chartGeom.dots.map((dot, idx) =>
                  dot.isCurrent ? (
                    <circle
                      key={idx}
                      cx={dot.x}
                      cy={dot.y}
                      r={5}
                      fill="#f8521e"
                      stroke="#0a0a0a"
                      strokeWidth={2}
                    />
                  ) : (
                    <circle
                      key={idx}
                      cx={dot.x}
                      cy={dot.y}
                      r={3}
                      fill="#0a0a0a"
                      fillOpacity={0.22}
                    />
                  )
                )}

                {chartGeom.pathD && (
                  <path
                    d={chartGeom.pathD}
                    fill="none"
                    stroke="#0a0a0a"
                    strokeWidth={zoomOutT < 0.5 ? 2.8 : 2.2}
                    strokeOpacity={0.35}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {chartGeom.pathD && (
                  <path
                    d={chartGeom.pathD}
                    fill="none"
                    stroke="#f8521e"
                    strokeWidth={zoomOutT < 0.5 ? 3.8 : 3.0}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                )}

                {chartGeom.surgeRaw > 0 && (
                  <line
                    x1={chartGeom.prevX}
                    y1={chartGeom.prevY}
                    x2={chartGeom.surgeX}
                    y2={chartGeom.surgeY}
                    stroke="#f8521e"
                    strokeWidth={5.5}
                    strokeLinecap="round"
                  />
                )}

                {burst1 > 0 && burst1 < 1 && (
                  <circle
                    cx={chartGeom.lastX}
                    cy={chartGeom.lastY}
                    r={24}
                    fill="none"
                    stroke="#f8521e"
                    strokeWidth={2.4}
                    style={{
                      transformBox: "fill-box",
                      transformOrigin: "center",
                      transform: `scale(${0.22 + burst1 * 1.25})`,
                      opacity: (1 - burst1) * 0.9,
                    }}
                  />
                )}
                {burst2 > 0 && burst2 < 1 && (
                  <circle
                    cx={chartGeom.lastX}
                    cy={chartGeom.lastY}
                    r={24}
                    fill="none"
                    stroke="#0a0a0a"
                    strokeWidth={1.6}
                    style={{
                      transformBox: "fill-box",
                      transformOrigin: "center",
                      transform: `scale(${0.2 + burst2 * 0.95})`,
                      opacity: (1 - burst2) * 0.6,
                    }}
                  />
                )}

                <circle
                  cx={chartGeom.lastX}
                  cy={chartGeom.lastY}
                  r={5.5}
                  fill="#f8521e"
                  stroke="#0a0a0a"
                  strokeWidth={2.2}
                />
              </g>

              <text
                x={chartGeom.padL}
                y={chartGeom.H - 4}
                className="fill-[#0a0a0a]/60 font-mono-tech text-[11px] font-bold"
              >
                {chartGeom.firstDate}
              </text>
              <text
                x={chartGeom.W - chartGeom.padR}
                y={chartGeom.H - 4}
                textAnchor="end"
                className="fill-[#f8521e] font-mono-tech text-[11px] font-extrabold"
              >
                {chartGeom.lastDate}
              </text>
            </svg>
          ) : (
            <div className="h-[160px] flex items-center justify-center font-mono-tech text-sm font-bold text-[#0a0a0a]/60">
              Not enough VO2 history yet for this timeframe.
            </div>
          )}
        </motion.div>

        {/* Bottom concise summary strip */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32, delay: 0.2, ease: WRAPPED_EASE }}
          className="shrink-0 grid grid-cols-3 gap-2.5 sm:gap-5 border-t-2 border-[#0a0a0a] pt-2.5"
        >
          <div>
            <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
              Blood plasma
            </span>
            <span className="mt-0.5 block font-display font-extrabold text-xl sm:text-3xl text-[#0a0a0a] tabular-nums leading-none">
              {vo2.plasmaExpansionPct != null ? `+${vo2.plasmaExpansionPct.toFixed(1)}%` : "--"}
            </span>
          </div>
          <div>
            <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
              Peak VO2 max
            </span>
            <span className="mt-0.5 block font-display font-extrabold text-xl sm:text-3xl text-[#0a0a0a] tabular-nums leading-none">
              {vo2.peak != null ? vo2.peak.toFixed(1) : "--"}
            </span>
          </div>
          <div>
            <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
              6-month change
            </span>
            <span className="mt-0.5 block font-display font-extrabold text-xl sm:text-3xl text-[#f8521e] tabular-nums leading-none">
              {vo2.delta6m != null ? formatDelta(vo2.delta6m) : "--"}
            </span>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
