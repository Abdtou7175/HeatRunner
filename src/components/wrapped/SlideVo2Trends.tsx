import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { HeatAcclimatizationReport } from "../../types/telemetry";
import { computeVo2Axis } from "../../utils/vo2max";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE } from "./WrappedUI";

interface SlideVo2TrendsProps {
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
  paused?: boolean;
}

const TOTAL_DRAW_SEC = 2.6;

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

function formatMonth(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
}

export const SlideVo2Trends: React.FC<SlideVo2TrendsProps> = ({
  data,
  acclimReport,
  paused = false,
}) => {
  const { vo2 } = data;
  const uid = useId().replace(/:/g, "");
  const fillId = `minVo2Fill_${uid}`;

  const [elapsed, setElapsed] = useState(0);
  const elapsedRef = useRef(0);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      elapsedRef.current = TOTAL_DRAW_SEC;
      setElapsed(TOTAL_DRAW_SEC);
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
        elapsedRef.current = Math.min(TOTAL_DRAW_SEC, elapsedRef.current + dt);
        setElapsed(elapsedRef.current);
      }
      if (elapsedRef.current < TOTAL_DRAW_SEC) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [acclimReport]);

  // Clean 6-month VO2 trend line
  const chart = useMemo(() => {
    const tl = acclimReport?.fitness?.timeline ?? [];
    if (tl.length === 0) return null;
    const slice = tl.slice(-180);

    const pts: Array<{ idx: number; val: number; dateIso: string }> = [];
    for (let i = 0; i < slice.length; i++) {
      const v = slice[i].vo2Max;
      if (v != null && Number.isFinite(v)) {
        pts.push({ idx: i, val: v, dateIso: slice[i].dateIso });
      }
    }
    if (pts.length < 2) return null;

    const vals = pts.map((p) => p.val);
    const axis = computeVo2Axis(Math.min(...vals), Math.max(...vals));
    const W = 820;
    const H = 210;
    const padL = 16;
    const padR = 20;
    const padT = 22;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const spanX = Math.max(1, slice.length - 1);
    const spanY = Math.max(1, axis.max - axis.min);

    const mapped = pts.map((p) => ({
      x: padL + (p.idx / spanX) * plotW,
      y: padT + (1 - (p.val - axis.min) / spanY) * plotH,
      dateIso: p.dateIso,
    }));

    return {
      W,
      H,
      padL,
      padR,
      baseY: padT + plotH,
      mapped,
      startLabel: formatMonth(slice[0]?.dateIso ?? ""),
      endLabel: "Today",
    };
  }, [acclimReport]);

  const drawT = easeOutCubic(elapsed / 1.55);
  const drawnPath = useMemo(() => {
    if (!chart) return null;
    const m = chart.mapped;
    const lastIdx = m.length - 1;
    const headF = lerp(0, lastIdx, drawT);
    const whole = Math.floor(headF);
    const pts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(lastIdx, whole); i++) pts.push(m[i]);
    if (whole < lastIdx) {
      const frac = headF - whole;
      pts.push({
        x: lerp(m[whole].x, m[whole + 1].x, frac),
        y: lerp(m[whole].y, m[whole + 1].y, frac),
      });
    }
    const d = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD =
      pts.length >= 2
        ? `${d} L${pts[pts.length - 1].x.toFixed(1)},${chart.baseY.toFixed(1)} L${pts[0].x.toFixed(1)},${chart.baseY.toFixed(1)} Z`
        : "";
    const tip = pts[pts.length - 1];
    return { d, areaD, tip };
  }, [chart, drawT]);

  const prevVal =
    vo2.current != null && vo2.delta6m != null ? vo2.current - vo2.delta6m : vo2.current;
  const displayVo2 =
    vo2.current != null ? lerp(prevVal ?? vo2.current, vo2.current, drawT) : null;

  const summaryLine = (() => {
    const parts: string[] = [];
    if (vo2.delta6m != null && Math.abs(vo2.delta6m) >= 0.2) {
      parts.push(
        vo2.delta6m > 0
          ? `Up +${vo2.delta6m.toFixed(1)} over the last 6 months`
          : `${vo2.delta6m.toFixed(1)} over the last 6 months`
      );
    } else if (vo2.peak != null) {
      parts.push(`All-time peak ${vo2.peak.toFixed(1)}`);
    }
    if (vo2.acclimPct != null && vo2.acclimPct > 0) {
      parts.push(`Heat readiness at ${vo2.acclimPct}%`);
    }
    return parts.join(" · ") || "Consistent aerobic conditioning.";
  })();

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 lg:px-16 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.2rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-4xl mx-auto flex flex-col items-center text-center gap-5 sm:gap-7">
        {/* Unmistakable VO2 max headline + hero score */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: WRAPPED_EASE }}
          className="flex flex-col items-center gap-2 sm:gap-3"
        >
          <p className="font-display text-2xl sm:text-4xl font-extrabold uppercase tracking-[-0.02em] text-[#f8521e]">
            VO2 max
            {vo2.isDemo && (
              <span className="ml-2 font-mono-tech text-xs font-bold uppercase tracking-[0.1em] text-[#0a0a0a]/45 align-middle">
                Demo
              </span>
            )}
          </p>
          <div className="flex items-baseline justify-center gap-3 sm:gap-4 flex-wrap">
            <h2 className="font-display font-extrabold text-[clamp(4rem,14vw,8.5rem)] leading-[0.86] tracking-[-0.045em] text-[#0a0a0a] tabular-nums">
              {displayVo2 != null ? displayVo2.toFixed(1) : "--"}
            </h2>
            {vo2.current != null && (
              <div className="flex flex-col items-start text-left">
                <span className="font-display font-extrabold text-2xl sm:text-4xl leading-none text-[#0a0a0a]">
                  {vo2.category}
                </span>
                <span className="mt-1 font-mono-tech text-xs sm:text-sm font-bold text-[#0a0a0a]/55">
                  mL/kg/min
                </span>
              </div>
            )}
          </div>
        </motion.div>

        {/* Clean, frameless 6-month trend curve */}
        {chart && drawnPath && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.12 }}
            className="w-full max-w-3xl h-[24vh] sm:h-[28vh] min-h-[120px] max-h-[220px]"
          >
            <svg viewBox={`0 0 ${chart.W} ${chart.H}`} className="w-full h-full block">
              <defs>
                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#f8521e" stopOpacity="0.2" />
                  <stop offset="100%" stopColor="#f8521e" stopOpacity="0" />
                </linearGradient>
              </defs>

              {drawnPath.areaD && <path d={drawnPath.areaD} fill={`url(#${fillId})`} />}
              {drawnPath.d && (
                <path
                  d={drawnPath.d}
                  fill="none"
                  stroke="#f8521e"
                  strokeWidth={4}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              )}
              {drawnPath.tip && (
                <circle
                  cx={drawnPath.tip.x}
                  cy={drawnPath.tip.y}
                  r={6.5}
                  fill="#f8521e"
                  stroke="#0a0a0a"
                  strokeWidth={2.5}
                />
              )}

              <text
                x={chart.padL}
                y={chart.H - 6}
                className="fill-[#0a0a0a]/45 font-mono-tech text-[13px] font-semibold"
              >
                {chart.startLabel}
              </text>
              <text
                x={chart.W - chart.padR}
                y={chart.H - 6}
                textAnchor="end"
                className="fill-[#f8521e] font-mono-tech text-[13px] font-bold"
              >
                {chart.endLabel}
              </text>
            </svg>
          </motion.div>
        )}

        {/* ONE concise takeaway sentence */}
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.3, ease: WRAPPED_EASE }}
          className="text-base sm:text-xl font-semibold text-[#0a0a0a]/75 max-w-lg text-balance"
        >
          {summaryLine}
        </motion.p>
      </div>
    </div>
  );
};
