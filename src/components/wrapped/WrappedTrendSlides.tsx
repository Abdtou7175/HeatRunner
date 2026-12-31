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

/* CARDIO SCORE (VO2 max) — Warm Paper #f5f2eb (ONE stat + ONE smooth frameless curve) */
export const SlideCardio: React.FC<{
  data: WrappedInsightsData;
  acclimReport: HeatAcclimatizationReport | null;
}> = ({ data, acclimReport }) => {
  const { vo2 } = data;
  const uid = useId().replace(/:/g, "");
  const drawT = useSelfDraw(acclimReport, 1.45);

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
    const W = 800;
    const H = 180;
    const padX = 28;
    const padY = 24;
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
        ? `${d} L${vis[vis.length - 1].x.toFixed(1)},${curve.H} L${vis[0].x.toFixed(1)},${curve.H} Z`
        : "";
    return { d, areaD, tip: vis[vis.length - 1] };
  })();

  const scoreInt = Math.round(vo2.current);
  const sentence =
    vo2.delta6m != null && vo2.delta6m >= 0.4
      ? "Climbing over the last six months."
      : vo2.peak != null && vo2.current >= vo2.peak - 0.8
        ? "Right near your best."
        : "Holding strong.";

  return (
    <div className="relative h-full w-full overflow-hidden flex flex-col justify-between pt-[calc(5.5rem+env(safe-area-inset-top,0px))]">
      <div className="px-7 sm:px-14 flex-1 flex flex-col items-center justify-center text-center gap-3 sm:gap-4">
        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-semibold text-[#090909]/60"
        >
          Your cardio score
        </motion.p>

        <motion.h2
          initial={{ opacity: 0, y: 24, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ ...WRAPPED_SPRING, delay: 0.08 }}
          className="font-display font-extrabold text-[clamp(5.6rem,26vw,13.5rem)] leading-[0.82] tracking-[-0.055em] text-[#090909] tabular-nums"
        >
          {scoreInt}
        </motion.h2>

        <motion.p
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45, delay: 0.24, ease: WRAPPED_EASE }}
          className="text-lg sm:text-2xl font-bold text-[#f15007]"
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
              <linearGradient id={`vo2Grad_${uid}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#090909" stopOpacity="0.14" />
                <stop offset="100%" stopColor="#090909" stopOpacity="0" />
              </linearGradient>
            </defs>
            {path.areaD && <path d={path.areaD} fill={`url(#vo2Grad_${uid})`} />}
            {path.d && (
              <path
                d={path.d}
                fill="none"
                stroke="#090909"
                strokeWidth="4.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>
          {curve.scatterPts.map((sp, idx) => (
            <motion.span
              key={idx}
              initial={{ opacity: 0, scale: 0.4 }}
              animate={{ opacity: 0.24, scale: 1 }}
              transition={{ duration: 0.35, delay: Math.min(0.85, idx * 0.012) }}
              className="absolute w-1.5 h-1.5 rounded-full bg-[#090909] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
              style={{
                left: `${(sp.x / curve.W) * 100}%`,
                top: `${Math.max(4, Math.min(96, (sp.y / curve.H) * 100))}%`,
              }}
            />
          ))}
          {path.tip && (
            <span
              className="absolute w-3.5 h-3.5 rounded-full bg-[#f15007] border-2 border-[#f5f2eb] -translate-x-1/2 -translate-y-1/2 pointer-events-none"
              style={{
                left: `${(path.tip.x / curve.W) * 100}%`,
                top: `${(path.tip.y / curve.H) * 100}%`,
              }}
            />
          )}
        </div>
      )}
    </div>
  );
};
