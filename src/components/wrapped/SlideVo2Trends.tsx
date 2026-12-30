import React, { useMemo, useState } from "react";
import { motion } from "motion/react";
import type { HeatAcclimatizationReport } from "../../types/telemetry";
import { computeVo2Axis } from "../../utils/vo2max";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { useKineticNumber, WRAPPED_EASE } from "./WrappedUI";

interface SlideVo2TrendsProps {
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
  onInteractChange: (interacting: boolean) => void;
}

type Vo2Window = "90" | "180" | "365" | "730";

const WINDOW_OPTIONS: Array<{ id: Vo2Window; label: string }> = [
  { id: "90", label: "90D" },
  { id: "180", label: "6M" },
  { id: "365", label: "1Y" },
  { id: "730", label: "2Y" },
];

export const SlideVo2Trends: React.FC<SlideVo2TrendsProps> = ({
  data,
  acclimReport,
  onInteractChange,
}) => {
  const [win, setWin] = useState<Vo2Window>("180");
  const { vo2 } = data;
  const animCurrent = useKineticNumber(vo2.current ?? 0, 820, vo2.current != null);

  const chart = useMemo(() => {
    const tl = acclimReport?.fitness?.timeline ?? [];
    if (tl.length === 0) return null;
    const daysCount = Number(win);
    const slice = tl.slice(-daysCount);

    const vals: number[] = [];
    const dots: Array<{ idx: number; val: number; isCurrent: boolean }> = [];
    const linePts: Array<{ idx: number; val: number }> = [];

    for (let i = 0; i < slice.length; i++) {
      const d = slice[i];
      if (d.vo2Max != null && Number.isFinite(d.vo2Max)) {
        linePts.push({ idx: i, val: d.vo2Max });
        vals.push(d.vo2Max);
      }
      for (const act of d.activities) {
        if (act.runVo2Est != null && Number.isFinite(act.runVo2Est)) {
          const isCurrent =
            vo2.currentRunDateIso != null &&
            d.dateIso === vo2.currentRunDateIso &&
            vo2.currentRunVo2 != null &&
            Math.abs(act.runVo2Est - vo2.currentRunVo2) < 0.25;
          dots.push({ idx: i, val: act.runVo2Est, isCurrent });
          vals.push(act.runVo2Est);
        }
      }
    }

    if (linePts.length < 2) return null;
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const axis = computeVo2Axis(minV, maxV);

    const W = 680;
    const H = 215;
    const padL = 36;
    const padR = 14;
    const padT = 16;
    const padB = 26;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const n = Math.max(2, slice.length - 1);

    const xOf = (idx: number) => padL + (idx / n) * plotW;
    const yOf = (v: number) =>
      padT + (1 - (v - axis.min) / Math.max(1, axis.max - axis.min)) * plotH;

    const pathD = linePts
      .map((p, i) => `${i === 0 ? "M" : "L"}${xOf(p.idx).toFixed(1)},${yOf(p.val).toFixed(1)}`)
      .join(" ");
    const areaD = `${pathD} L${xOf(linePts[linePts.length - 1].idx).toFixed(1)},${padT + plotH} L${xOf(linePts[0].idx).toFixed(1)},${padT + plotH} Z`;

    const lastLine = linePts[linePts.length - 1];
    const startLabel = slice[0]?.dateIso.slice(0, 7) ?? "";
    const endLabel = slice[slice.length - 1]?.dateIso.slice(0, 7) ?? "";

    return {
      W,
      H,
      padL,
      padR,
      padT,
      plotW,
      plotH,
      axis,
      pathD,
      areaD,
      dots: dots.map((pt) => ({
        x: xOf(pt.idx),
        y: yOf(pt.val),
        isCurrent: pt.isCurrent,
      })),
      lastPt: { x: xOf(lastLine.idx), y: yOf(lastLine.val) },
      yOf,
      startLabel,
      endLabel,
    };
  }, [acclimReport, win, vo2.currentRunDateIso, vo2.currentRunVo2]);

  const formatDelta = (v: number | null) =>
    v == null ? null : `${v >= 0 ? "+" : ""}${v.toFixed(1)}`;

  return (
    <div className="h-full w-full overflow-hidden px-4 sm:px-8 lg:px-14 pt-[calc(4.4rem+env(safe-area-inset-top,0px))] pb-[calc(1rem+env(safe-area-inset-bottom,0px))] max-w-6xl mx-auto select-none">
      <div className="h-full flex flex-col justify-between gap-3 sm:gap-4 min-h-0">
        {/* Header + Window Switcher */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: WRAPPED_EASE }}
        className="shrink-0 flex flex-col sm:flex-row sm:items-end justify-between gap-2"
      >
        <div>
          <div className="flex flex-wrap items-center gap-x-2.5 font-mono-tech text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#0a0a0a]/65">
            <span>Your VO2 max</span>
            {vo2.isDemo && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#f8521e]">Demo history</span>
              </>
            )}
          </div>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-display font-extrabold text-[clamp(2.8rem,8vw,4.5rem)] leading-none tracking-tight text-[#0a0a0a] tabular-nums">
              {vo2.current != null ? animCurrent.toFixed(1) : "--"}
            </span>
            {vo2.current != null && (
              <div className="flex items-baseline gap-2.5">
                <span className="font-display text-lg sm:text-xl font-extrabold text-[#f8521e]">
                  {vo2.category}
                </span>
                {vo2.delta30d != null && (
                  <span className="font-mono-tech text-xs font-bold text-[#0a0a0a]/70 tabular-nums">
                    {formatDelta(vo2.delta30d)} (30d)
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        <div
          className="inline-flex border-2 border-[#0a0a0a] bg-white self-start sm:self-auto"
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
                className={`min-h-[40px] sm:min-h-[34px] px-3 font-mono-tech text-xs font-extrabold cursor-pointer transition-colors ${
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
      </motion.div>

      {/* Center Animated VO2 Max Scatter + Smooth Curve */}
      <motion.div
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, delay: 0.08, ease: WRAPPED_EASE }}
        className="flex-1 min-h-[140px] max-h-[320px] w-full border-2 border-[#0a0a0a] bg-white p-2.5 sm:p-4 flex flex-col"
      >
        {chart ? (
          <>
            <svg viewBox={`0 0 ${chart.W} ${chart.H}`} className="w-full flex-1 min-h-0 block">
              <defs>
                <linearGradient id="wrappedVo2Fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f8521e" stopOpacity="0.24" />
                  <stop offset="100%" stopColor="#f8521e" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {chart.axis.ticks.map((tick) => {
                const y = chart.yOf(tick);
                return (
                  <g key={tick}>
                    <line
                      x1={chart.padL}
                      x2={chart.W - chart.padR}
                      y1={y}
                      y2={y}
                      stroke="rgba(10,10,10,0.12)"
                      strokeDasharray="3 4"
                    />
                    <text
                      x={chart.padL - 8}
                      y={y + 4}
                      textAnchor="end"
                      className="fill-[#0a0a0a]/55 font-mono-tech text-[11px] font-bold"
                    >
                      {tick}
                    </text>
                  </g>
                );
              })}

              <motion.path
                d={chart.areaD}
                fill="url(#wrappedVo2Fill)"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.5, delay: 0.35 }}
              />

              {/* Individual run scatter dots */}
              {chart.dots.map((dot, idx) =>
                dot.isCurrent ? (
                  <g key={idx}>
                    <motion.circle
                      cx={dot.x}
                      cy={dot.y}
                      r={10}
                      fill="none"
                      stroke="#f8521e"
                      strokeWidth={2}
                      style={{ transformBox: "fill-box", transformOrigin: "center" }}
                      animate={{ scale: [0.8, 1.55, 0.8], opacity: [0.9, 0.08, 0.9] }}
                      transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
                    />
                    <circle
                      cx={dot.x}
                      cy={dot.y}
                      r={5.5}
                      fill="#f8521e"
                      stroke="#0a0a0a"
                      strokeWidth={2}
                    />
                  </g>
                ) : (
                  <circle
                    key={idx}
                    cx={dot.x}
                    cy={dot.y}
                    r={3.2}
                    fill="#0a0a0a"
                    fillOpacity={0.28}
                  />
                )
              )}

              {/* Smooth VO2 max trendline */}
              <motion.path
                d={chart.pathD}
                fill="none"
                stroke="#f8521e"
                strokeWidth={3.2}
                strokeLinecap="round"
                strokeLinejoin="round"
                initial={{ pathLength: 0 }}
                animate={{ pathLength: 1 }}
                transition={{ duration: 1.1, delay: 0.12, ease: WRAPPED_EASE }}
              />

              <circle
                cx={chart.lastPt.x}
                cy={chart.lastPt.y}
                r={4.5}
                fill="#0a0a0a"
                stroke="#ffffff"
                strokeWidth={2}
              />

              <text
                x={chart.padL}
                y={chart.H - 4}
                className="fill-[#0a0a0a]/60 font-mono-tech text-[11px] font-bold"
              >
                {chart.startLabel}
              </text>
              <text
                x={chart.W - chart.padR}
                y={chart.H - 4}
                textAnchor="end"
                className="fill-[#0a0a0a]/60 font-mono-tech text-[11px] font-bold"
              >
                {chart.endLabel}
              </text>
            </svg>
          </>
        ) : (
          <div className="h-[180px] flex items-center justify-center font-mono-tech text-sm font-bold text-[#0a0a0a]/60">
            Not enough VO2 history yet for this timeframe.
          </div>
        )}
      </motion.div>

      {/* Bottom Heat Acclimatization + Blood Plasma Trend Micro-Strip */}
      <motion.div
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, delay: 0.25, ease: WRAPPED_EASE }}
        className="shrink-0 grid grid-cols-3 gap-2.5 sm:gap-5 border-t-2 border-[#0a0a0a] pt-3"
      >
        <div>
          <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
            Heat fitness
          </span>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
            <span className="font-display font-extrabold text-2xl sm:text-4xl text-[#0a0a0a] tabular-nums leading-none">
              {vo2.acclimPct != null ? `${vo2.acclimPct}%` : "--"}
            </span>
            {vo2.delta7dAcclimPct != null && vo2.delta7dAcclimPct !== 0 && (
              <span className="font-mono-tech text-[10px] sm:text-xs font-extrabold text-[#f8521e] tabular-nums">
                {vo2.delta7dAcclimPct > 0 ? "+" : ""}
                {vo2.delta7dAcclimPct}%
              </span>
            )}
          </div>
        </div>

        <div>
          <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
            Blood plasma
          </span>
          <span className="mt-1 block font-display font-extrabold text-2xl sm:text-4xl text-[#0a0a0a] tabular-nums leading-none">
            {vo2.plasmaExpansionPct != null ? `+${vo2.plasmaExpansionPct.toFixed(1)}%` : "--"}
          </span>
        </div>

        <div>
          <span className="block font-mono-tech text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.06em] text-[#0a0a0a]/60 truncate">
            Peak VO2 max
          </span>
          <span className="mt-1 block font-display font-extrabold text-2xl sm:text-4xl text-[#0a0a0a] tabular-nums leading-none">
            {vo2.peak != null ? vo2.peak.toFixed(1) : "--"}
          </span>
        </div>
      </motion.div>
      </div>
    </div>
  );
};
