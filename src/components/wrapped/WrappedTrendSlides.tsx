import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { HeatAcclimatizationReport } from "../../types/telemetry";
import { computeVo2Axis } from "../../utils/vo2max";
import type { WrappedInsightsData } from "../../utils/wrappedInsights";
import { WRAPPED_EASE, WRAPPED_SPRING } from "./WrappedUI";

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

function smoothVals(vals: number[], passes = 2): number[] {
  let cur = vals.slice();
  for (let p = 0; p < passes; p++) {
    const next = cur.slice();
    for (let i = 1; i < cur.length - 1; i++) {
      next[i] = 0.25 * cur[i - 1] + 0.5 * cur[i] + 0.25 * cur[i + 1];
    }
    cur = next;
  }
  return cur;
}

function useSelfDraw(key: unknown, durationSec = 1.45): number {
  const [drawT, setDrawT] = useState(0);
  const rafRef = useRef(0);

  useEffect(() => {
    const prefersReduced =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (prefersReduced) {
      setDrawT(1);
      return;
    }

    setDrawT(0);
    let elapsed = 0;
    let lastTs = performance.now();

    const tick = (ts: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000));
      lastTs = ts;
      elapsed = Math.min(durationSec, elapsed + dt);
      setDrawT(easeOutCubic(elapsed / durationSec));
      if (elapsed < durationSec) {
        rafRef.current = window.requestAnimationFrame(tick);
      }
    };
    rafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) window.cancelAnimationFrame(rafRef.current);
    };
  }, [key, durationSec]);

  return drawT;
}

/* FITNESS — Deep Ink #0a0b0e (ONE stat + ONE frameless curve) */
export const SlideFitness: React.FC<{ data: WrappedInsightsData }> = ({ data }) => {
  const fit = data.fitness;
  const uid = useId().replace(/:/g, "");
  const drawT = useSelfDraw(fit, 1.5);

  const curve = useMemo(() => {
    const hist = fit?.history30d ?? [];
    if (hist.length < 2) return null;
    const vals = hist.map((d) => d.ctl);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = Math.max(1.2, max - min);
    const yMin = min - span * 0.2;
    const yMax = max + span * 0.2;
    const ySpan = Math.max(0.5, yMax - yMin);
    const W = 800;
    const H = 180;
    const padX = 28;
    const padY = 22;
    return {
      W,
      H,
      pts: hist.map((d, i) => ({
        x: padX + (i / (hist.length - 1)) * (W - padX * 2),
        y: padY + (1 - (d.ctl - yMin) / ySpan) * (H - padY * 2),
      })),
    };
  }, [fit]);

  if (!fit) return null;

  const path = (() => {
    if (!curve) return null;
    const m = curve.pts;
    const head = lerp(0, m.length - 1, drawT);
    const whole = Math.floor(head);
    const vis: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(m.length - 1, whole); i++) vis.push(m[i]);
    if (whole < m.length - 1) {
      const f = head - whole;
      vis.push({ x: lerp(m[whole].x, m[whole + 1].x, f), y: lerp(m[whole].y, m[whole + 1].y, f) });
    }
    const d = vis.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD =
      vis.length >= 2
        ? `${d} L${vis[vis.length - 1].x.toFixed(1)},${curve.H} L${vis[0].x.toFixed(1)},${curve.H} Z`
        : "";
    return { d, areaD, tip: vis[vis.length - 1] };
  })();

  const isSteady = Math.abs(fit.ctlDelta) < 0.05;
  const hero = isSteady
    ? "Steady"
    : `${fit.ctlDelta > 0 ? "+" : ""}${fit.ctlDelta.toFixed(1)}`;
  const sentence = fit.isNewPeak
    ? "You hit a new 30-day high."
    : fit.ctlDelta >= 0.4
      ? "A solid push forward."
      : fit.ctlDelta <= -0.3
        ? "A lighter recovery step."
        : "Easy miles kept you moving.";

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.5rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col justify-center items-start max-w-4xl mx-auto w-full gap-3 sm:gap-4">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-xl sm:text-3xl font-semibold text-[#f4efe2]/65"
        >
          Your fitness
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 24, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(4.6rem,22vw,11.5rem)] leading-[0.84] tracking-[-0.055em] text-[#ff5a1f] tabular-nums"
        >
          {hero}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.24, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#f4efe2]/85"
        >
          {sentence}
        </motion.p>
      </div>

      {curve && path && (
        <div className="relative w-full h-[20vh] sm:h-[24vh] shrink-0" aria-hidden="true">
          <svg
            viewBox={`0 0 ${curve.W} ${curve.H}`}
            preserveAspectRatio="none"
            className="w-full h-full block"
          >
            <defs>
              <linearGradient id={`fitGrad_${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#ff5a1f" stopOpacity="0.28" />
                <stop offset="100%" stopColor="#ff5a1f" stopOpacity="0" />
              </linearGradient>
            </defs>
            {path.areaD && <path d={path.areaD} fill={`url(#fitGrad_${uid})`} />}
            {path.d && (
              <path
                d={path.d}
                fill="none"
                stroke="#ff5a1f"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {path.tip && (
            <>
              {drawT >= 0.92 && (
                <motion.span
                  className="absolute w-4 h-4 rounded-full border-2 border-[#f4efe2] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                  style={{
                    left: `${(path.tip.x / curve.W) * 100}%`,
                    top: `${(path.tip.y / curve.H) * 100}%`,
                  }}
                  animate={{ scale: [1, 2.5], opacity: [0.7, 0] }}
                  transition={{ duration: 1.3, repeat: Infinity, ease: "easeOut" }}
                />
              )}
              <span
                className="absolute w-3.5 h-3.5 rounded-full bg-[#f4efe2] border-2 border-[#0a0b0e] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                style={{
                  left: `${(path.tip.x / curve.W) * 100}%`,
                  top: `${(path.tip.y / curve.H) * 100}%`,
                }}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
};

function formatMonthShort(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  const d = new Date(`${iso}T12:00:00`);
  if (!Number.isFinite(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
}

/* VO2 MAX — Hybrid Poster (#f7f5f0): old iconic editorial layout + smooth scatter & pulsing tip */
export const SlideCardio: React.FC<{
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
}> = ({ data, acclimReport }) => {
  const { vo2 } = data;
  const uid = useId().replace(/:/g, "");
  const drawT = useSelfDraw(acclimReport, 1.55);

  const curve = useMemo(() => {
    const tl = acclimReport?.fitness?.timeline ?? [];
    const slice = tl.slice(-180);
    const pts: Array<{ i: number; v: number }> = [];
    for (let i = 0; i < slice.length; i++) {
      const v = slice[i].vo2Max;
      if (v != null && Number.isFinite(v)) pts.push({ i, v });
    }
    if (pts.length < 2) return null;
    const smoothed = smoothVals(
      pts.map((p) => p.v),
      3
    );
    const axis = computeVo2Axis(Math.min(...smoothed), Math.max(...smoothed));
    const W = 820;
    const H = 200;
    const padX = 24;
    const padY = 26;
    const spanX = Math.max(1, slice.length - 1);
    const spanY = Math.max(1, axis.max - axis.min);
    const scatterPts: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < slice.length; i++) {
      for (const act of slice[i].activities) {
        if (act.runVo2Est != null && Number.isFinite(act.runVo2Est)) {
          scatterPts.push({
            x: padX + (i / spanX) * (W - padX * 2),
            y: padY + (1 - (act.runVo2Est - axis.min) / spanY) * (H - padY * 2),
          });
        }
      }
    }
    return {
      W,
      H,
      padX,
      baseY: H - 6,
      startLabel: formatMonthShort(slice[0]?.dateIso ?? ""),
      endLabel: "Today",
      startVal: smoothed[0],
      scatterPts,
      pts: pts.map((p, k) => ({
        x: padX + (p.i / spanX) * (W - padX * 2),
        y: padY + (1 - (smoothed[k] - axis.min) / spanY) * (H - padY * 2),
      })),
    };
  }, [acclimReport]);

  if (vo2.current == null) return null;

  const path = (() => {
    if (!curve) return null;
    const m = curve.pts;
    const head = lerp(0, m.length - 1, drawT);
    const whole = Math.floor(head);
    const vis: Array<{ x: number; y: number }> = [];
    for (let i = 0; i <= Math.min(m.length - 1, whole); i++) vis.push(m[i]);
    if (whole < m.length - 1) {
      const f = head - whole;
      vis.push({ x: lerp(m[whole].x, m[whole + 1].x, f), y: lerp(m[whole].y, m[whole + 1].y, f) });
    }
    const d = vis.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const areaD =
      vis.length >= 2
        ? `${d} L${vis[vis.length - 1].x.toFixed(1)},${curve.baseY.toFixed(1)} L${vis[0].x.toFixed(1)},${curve.baseY.toFixed(1)} Z`
        : "";
    return { d, areaD, tip: vis[vis.length - 1] };
  })();

  const startNum = curve?.startVal ?? (vo2.delta6m != null ? vo2.current - vo2.delta6m : vo2.current);
  const displayVo2 = lerp(startNum, vo2.current, drawT);

  const primaryLine =
    vo2.delta6m != null && Math.abs(vo2.delta6m) >= 0.2
      ? vo2.delta6m > 0
        ? `Up +${vo2.delta6m.toFixed(1)} over the last 6 months`
        : `${vo2.delta6m.toFixed(1)} over the last 6 months`
      : vo2.peak != null && vo2.current >= vo2.peak - 0.8
        ? "Right near your all-time peak"
        : "Holding strong over the last 6 months";
  const secondaryLine =
    vo2.acclimPct != null && vo2.acclimPct >= 10
      ? `Heat readiness at ${vo2.acclimPct}%`
      : null;

  return (
    <div className="h-full w-full overflow-hidden px-6 sm:px-12 lg:px-16 pt-[calc(5.2rem+env(safe-area-inset-top,0px))] pb-[calc(2.6rem+env(safe-area-inset-bottom,0px))] flex items-center justify-center">
      <div className="w-full max-w-3xl mx-auto flex flex-col items-center text-center gap-6 sm:gap-9">
        {/* Iconic VO2 MAX Hero Block */}
        <motion.div
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, ease: WRAPPED_EASE }}
          className="flex flex-col items-center gap-2 sm:gap-3"
        >
          <p className="font-display text-2xl sm:text-4xl font-extrabold uppercase tracking-[-0.02em] text-[#f15007]">
            VO2 max
            {vo2.isDemo && (
              <span className="ml-2.5 font-mono-tech text-xs font-bold uppercase tracking-[0.1em] text-[#090909]/40 align-middle">
                Demo
              </span>
            )}
          </p>

          <div className="flex items-baseline justify-center gap-3 sm:gap-4 flex-wrap">
            <motion.h2
              initial={{ opacity: 0, scale: 0.94, y: 14 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ ...WRAPPED_SPRING, delay: 0.06 }}
              className="font-display font-extrabold text-[clamp(4.2rem,16vw,8.8rem)] leading-[0.86] tracking-[-0.045em] text-[#090909] tabular-nums"
            >
              {displayVo2.toFixed(1)}
            </motion.h2>

            <div className="flex flex-col items-start text-left">
              <span className="font-display font-extrabold text-2xl sm:text-4xl leading-none text-[#090909]">
                {vo2.category}
              </span>
              <span className="mt-1 font-mono-tech text-xs sm:text-sm font-bold text-[#090909]/50">
                mL/kg/min
              </span>
            </div>
          </div>
        </motion.div>

        {/* Centered floating smooth upper-envelope curve + translucent scatter dots */}
        {curve && path && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.4, delay: 0.1 }}
            className="w-full flex flex-col gap-2"
          >
            <div className="relative w-full h-[20vh] sm:h-[26vh] min-h-[120px] max-h-[210px]">
              <svg
                viewBox={`0 0 ${curve.W} ${curve.H}`}
                preserveAspectRatio="none"
                className="w-full h-full block"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id={`vo2Grad_${uid}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="#f15007" stopOpacity="0.22" />
                    <stop offset="100%" stopColor="#f15007" stopOpacity="0" />
                  </linearGradient>
                </defs>
                {path.areaD && <path d={path.areaD} fill={`url(#vo2Grad_${uid})`} />}
                {path.d && (
                  <path
                    d={path.d}
                    fill="none"
                    stroke="#f15007"
                    strokeWidth="4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </svg>

              {curve.scatterPts
                .filter((sp) => {
                  const pctY = (sp.y / curve.H) * 100;
                  return pctY >= 4 && pctY <= 92;
                })
                .map((sp, idx) => (
                  <motion.span
                    key={idx}
                    initial={{ opacity: 0, scale: 0.4 }}
                    animate={{ opacity: 0.16, scale: 1 }}
                    transition={{ duration: 0.35, delay: Math.min(0.85, idx * 0.012) }}
                    className="absolute w-1.5 h-1.5 rounded-full bg-[#090909] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                    style={{
                      left: `${(sp.x / curve.W) * 100}%`,
                      top: `${(sp.y / curve.H) * 100}%`,
                    }}
                  />
                ))}

              {path.tip && (
                <>
                  {drawT >= 0.92 && (
                    <motion.span
                      className="absolute w-4 h-4 rounded-full border-2 border-[#f15007] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                      style={{
                        left: `${(path.tip.x / curve.W) * 100}%`,
                        top: `${(path.tip.y / curve.H) * 100}%`,
                      }}
                      animate={{ scale: [1, 2.4], opacity: [0.65, 0] }}
                      transition={{ duration: 1.4, repeat: Infinity, ease: "easeOut" }}
                    />
                  )}
                  <span
                    className="absolute w-3.5 h-3.5 rounded-full bg-[#f15007] border-[2.5px] border-[#090909] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
                    style={{
                      left: `${(path.tip.x / curve.W) * 100}%`,
                      top: `${(path.tip.y / curve.H) * 100}%`,
                    }}
                  />
                </>
              )}
            </div>

            <div className="flex items-center justify-between px-1 sm:px-2 font-mono-tech text-xs font-semibold">
              <span className="text-[#090909]/45">{curve.startLabel}</span>
              <span className="text-[#f15007] font-bold">{curve.endLabel}</span>
            </div>
          </motion.div>
        )}

        {/* Crisp balanced summary line (no orphan bullet on mobile) */}
        <motion.p
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.3, ease: WRAPPED_EASE }}
          className="text-base sm:text-xl font-bold text-[#090909]/78 max-w-xl text-balance"
        >
          <span>{primaryLine}</span>
          {secondaryLine && (
            <>
              <span className="hidden sm:inline"> · </span>
              <br className="sm:hidden" />
              <span>{secondaryLine}</span>
            </>
          )}
        </motion.p>
      </div>
    </div>
  );
};
